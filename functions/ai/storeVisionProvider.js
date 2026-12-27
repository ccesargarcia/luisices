/**
 * Orquestração de provedores de visão dos enriquecimentos por IA
 * (lojinha, ponto 3, e galeria).
 *
 * Expõe o mesmo contrato de `GeminiClient.generateContent` para os
 * handlers de enriquecimento não mudarem: tenta o Gemma 4 (Workers AI)
 * primeiro e cai automaticamente para o caminho Gemini atual — sem
 * tocar no GeminiClient — em erro HTTP, timeout, 429/cota, resposta
 * vazia ou JSON fora do contrato do ponto. O contrato é o único insumo
 * que muda por ponto, injetado no factory `createVisionProvider`:
 * - lojinha: os seis campos do STORE_PRODUCT_VISION_PROMPT presentes e
 *   com os tipos certos (name, category, description e badge strings;
 *   leadTimeDays número; suggestedTags array — campo extra é superset
 *   aceitável);
 * - galeria: os campos do GALLERY_VISION_PROMPT (titleSuggested,
 *   aiDescription e productType strings; colors e suggestedTags
 *   arrays) e o título sugerido dentro do teto de 200 caracteres que a
 *   gravação do item impõe (isValidGalleryItem nas Rules).
 * O chat NÃO passa por aqui.
 *
 * Com a flag do ponto desligada ou o Gemma não configurado, o provider
 * delega direto ao GeminiClient: comportamento idêntico ao anterior a
 * esta frente.
 */

const { TIMEOUTS, GEMMA_CONFIG } = require('./config');
const { GemmaVisionClient } = require('./gemmaClient');

// Espelha o essencial de cleanAiOutput (handlers.js) sem criar ciclo de
// dependência entre módulos: remove as cercas de código para validar o
// JSON do Gemma antes de aceitar a resposta. O handler reaplica a limpeza
// completa sobre o mesmo texto, então a validação aqui nunca aceita algo
// que o handler rejeitaria por cerca de código.
function stripCodeFences(text) {
  return String(text || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

// Extrai imagem + prompt do payload no formato Gemini que o handler monta
// (parts com inlineData e text). Retorna null quando o payload não é uma
// chamada de visão nesse formato — nesse caso quem responde é o Gemini.
function extractGeminiVisionInput(payload) {
  const parts = payload?.contents?.[0]?.parts || [];
  let image = null;
  let promptText = '';
  for (const part of parts) {
    if (part?.inlineData?.data) {
      image = {
        imageBase64: part.inlineData.data,
        mimeType: part.inlineData.mimeType || 'image/jpeg',
      };
    } else if (typeof part?.text === 'string' && part.text) {
      promptText += (promptText ? '\n' : '') + part.text;
    }
  }
  return image && promptText ? { ...image, promptText } : null;
}

// Contrato do STORE_PRODUCT_VISION_PROMPT (schemas.js) conferido campo a
// campo ANTES de aceitar a resposta do Gemma. "Objeto parseável" não
// basta: o handler não valida tipos — preenche defaults em silêncio para
// campo ausente e deixaria tipo errado atravessar até o formulário (um
// `name` numérico chegaria como número). Qualquer desvio do contrato cai
// no mesmo caminho do JSON não-parseável: tentativa invalid_json e
// fallback pro Gemini.
const CONTRACT_STRING_FIELDS = ['name', 'category', 'description', 'badge'];

function isContractJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(stripCodeFences(text));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  for (const field of CONTRACT_STRING_FIELDS) {
    if (typeof parsed[field] !== 'string') return false;
  }
  // JSON.parse aceita expoentes fora da faixa (1e999 → Infinity): o prazo
  // precisa ser um número finito, não só `typeof number`.
  if (typeof parsed.leadTimeDays !== 'number' || !Number.isFinite(parsed.leadTimeDays)) return false;
  if (!Array.isArray(parsed.suggestedTags)) return false;
  return true;
}

// Contrato do GALLERY_VISION_PROMPT (schemas.js), conferido campo a
// campo antes de aceitar a resposta do Gemma — mesmo raciocínio do
// contrato da lojinha: o handler da galeria não valida tipos e deixaria
// tipo errado atravessar até o item. O título tem teto próprio: o
// `titleSuggested` vira o `title` do item na gravação seguinte e
// isValidGalleryItem (firestore.rules) rejeita título acima de 200
// caracteres — título longo do Gemma cai no mesmo caminho do JSON
// não-parseável (tentativa invalid_json e fallback pro Gemini), nunca
// no item.
const GALLERY_CONTRACT_STRING_FIELDS = ['titleSuggested', 'aiDescription', 'productType'];
const GALLERY_TITLE_MAX_LENGTH = 200;

function isGalleryContractJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(stripCodeFences(text));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  for (const field of GALLERY_CONTRACT_STRING_FIELDS) {
    if (typeof parsed[field] !== 'string') return false;
  }
  if (parsed.titleSuggested.length > GALLERY_TITLE_MAX_LENGTH) return false;
  if (!Array.isArray(parsed.colors)) return false;
  if (!Array.isArray(parsed.suggestedTags)) return false;
  return true;
}

// Sucesso do Gemma sem metadados de uso (resposta sem `usage`: attempt
// com usageKnown=false e total 0): sem este ajuste o handler reconcilia
// 0 tokens e a chamada some do orçamento. Espelha a regra conservadora
// do settleFailedReservation (handlers.js) — chamada que aconteceu sem
// uso conhecido reconcilia a RESERVA da operação
// (GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS). O attempt mantém
// usageKnown=false: a telemetria segue marcando o uso como desconhecido
// (sem custo estimado em USD); só o total reconciliado muda.
function applyUnknownUsageReserve(resp) {
  const attempts = Array.isArray(resp?.attempts) ? resp.attempts : [];
  const lastAttempt = attempts[attempts.length - 1];
  const usageKnown = lastAttempt
    ? Boolean(lastAttempt.usageKnown)
    : (resp?.tokens?.totalTokens || 0) > 0;
  if (usageKnown || (resp?.tokens?.totalTokens || 0) > 0) return resp;
  const reserveTokens = GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS;
  return {
    ...resp,
    tokens: { ...resp.tokens, totalTokens: reserveTokens },
    attempts: attempts.map((a) => (
      a && a.status === 'success' ? { ...a, totalTokens: reserveTokens } : a
    )),
  };
}

// Uso do Gemma a somar no caminho de fallback (achado P2-1 do Codex no
// PR #428): a tentativa que falhou também consumiu tokens quando o
// provedor reportou `usage` (ex.: respondeu 200 com JSON fora do
// contrato) — preservar só os tokens do Gemini subconta os orçamentos
// diários do usuário e do projeto, porque o handler reconcilia a reserva
// exclusivamente contra `resp.tokens.totalTokens`. Soma os campos
// conhecidos das tentativas do Gemma; quando NENHUMA tentativa dele traz
// uso conhecido (erro HTTP, timeout, corpo inválido), vale a regra
// conservadora da T1: a reserva da operação
// (UNKNOWN_USAGE_RESERVE_TOKENS) substitui a perna Gemma, nunca zero —
// é a mesma regra do caminho de erro (aggregateErrorTokens), para o
// preço da perna não depender do desfecho do outro provedor. Sem
// inventar breakdown nem custo em USD: só o total recebe a reserva, os
// campos de detalhe ficam com os do provedor que respondeu.
// Soma campo a campo SOMENTE as attempts com uso reportado
// (usageKnown). Attempts sem uso não contribuem — quem chama decide a
// regra conservadora para o "nada conhecido" (reserva).
function sumKnownUsage(attempts) {
  const totals = {
    promptTokens: 0,
    cachedContentTokens: 0,
    candidatesTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
  let anyKnown = false;
  for (const a of Array.isArray(attempts) ? attempts : []) {
    if (!a || !a.usageKnown) continue;
    anyKnown = true;
    totals.promptTokens += Number(a.promptTokens || 0) || 0;
    totals.cachedContentTokens += Number(a.cachedContentTokens || 0) || 0;
    totals.candidatesTokens += Number(a.candidatesTokens || 0) || 0;
    totals.reasoningTokens += Number(a.reasoningTokens || 0) || 0;
    totals.totalTokens += Number(a.totalTokens || 0) || 0;
  }
  return { totals, anyKnown };
}

function gemmaUsageTotals(attempts) {
  const { totals, anyKnown } = sumKnownUsage(attempts);
  if (!anyKnown) {
    return { ...totals, totalTokens: GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS };
  }
  return totals;
}

// Agregado de uso para o caminho de ERRO (rodadas 4/4b do Codex no
// PR #428): na falha dupla (Gemma rejeitado/falho E Gemini também
// falhou), o uso já faturado não pode sumir — sem isto o handler fica
// com totalTokens = 0 e o settle reconcilia só a reserva, subcontando
// os orçamentos diários. A regra é a MESMA da perna Gemma no caminho
// de sucesso/fallback (gemmaUsageTotals), aplicada às duas pernas:
// - usos conhecidos são somados campo a campo (dos dois provedores);
// - a reserva (UNKNOWN_USAGE_RESERVE_TOKENS) substitui a perna Gemma
//   sempre que houve tentativa do Gemma e NENHUMA tentativa dele tem
//   uso conhecido — o preço de um fato não depende do desfecho do
//   outro provedor (a perna Gemma de M7 e de M11 é a mesma chamada
//   falhada sem uso reportado e vale a reserva nas duas células); se
//   ao menos uma tentativa do Gemma é conhecida, somam-se só os
//   conhecidos, sem reserva (cauda C-A);
// - a perna Gemini conta só o uso conhecido das tentativas dela.
// Quando nada é conhecido em lugar nenhum, o agregado é a reserva
// única (M12 = 2000, não 4000) — anexá-lo ou não dá no mesmo, porque
// o settle reconcilia a reserva uma única vez. Retorna null quando o
// agregado é 0 (nenhuma tentativa com uso nem perna Gemma a
// precificar — ex.: erro legado sem esta frente): o erro segue sem
// `tokens` e vale o comportamento anterior do settleFailedReservation
// (ramo da reserva ou release, conforme as attempts).
function aggregateErrorTokens(gemmaAttempts, geminiAttempts) {
  const gemma = sumKnownUsage(gemmaAttempts);
  const gemini = sumKnownUsage(geminiAttempts);
  const totals = {
    promptTokens: gemma.totals.promptTokens + gemini.totals.promptTokens,
    cachedContentTokens: gemma.totals.cachedContentTokens + gemini.totals.cachedContentTokens,
    candidatesTokens: gemma.totals.candidatesTokens + gemini.totals.candidatesTokens,
    reasoningTokens: gemma.totals.reasoningTokens + gemini.totals.reasoningTokens,
    totalTokens: gemma.totals.totalTokens + gemini.totals.totalTokens,
  };
  const gemmaAttempted = Array.isArray(gemmaAttempts) && gemmaAttempts.length > 0;
  if (gemmaAttempted && !gemma.anyKnown) {
    // Só o total recebe a reserva — sem inventar breakdown da perna.
    totals.totalTokens += GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS;
  }
  return totals.totalTokens > 0 ? totals : null;
}

function aggregateFallbackTokens(gemmaAttempts, geminiResp) {
  const gemma = gemmaUsageTotals(gemmaAttempts);
  const g = geminiResp?.tokens || {};
  return {
    promptTokens: (Number(g.promptTokens || 0) || 0) + gemma.promptTokens,
    cachedContentTokens: (Number(g.cachedContentTokens || 0) || 0) + gemma.cachedContentTokens,
    candidatesTokens: (Number(g.candidatesTokens || 0) || 0) + gemma.candidatesTokens,
    reasoningTokens: (Number(g.reasoningTokens || 0) || 0) + gemma.reasoningTokens,
    totalTokens: (Number(g.totalTokens || 0) || 0) + gemma.totalTokens,
  };
}

// Factory único dos providers de visão: a contabilidade (reserva da
// operação, fallback somando o uso dos dois provedores, agregado de
// erro via `error.tokens`) é UMA só, compartilhada pelos pontos; o que
// muda por ponto é o validador de contrato e o rótulo da mensagem de
// contrato, injetados aqui.
function createVisionProvider({ geminiClient, gemmaClient, enabled = false, isContractJson: validateContractJson, contractErrorLabel } = {}) {
  if (!geminiClient || typeof geminiClient.generateContent !== 'function') {
    throw new Error('createVisionProvider exige um geminiClient com generateContent.');
  }
  if (typeof validateContractJson !== 'function') {
    throw new Error('createVisionProvider exige o validador de contrato do ponto (isContractJson).');
  }
  const gemma = gemmaClient || new GemmaVisionClient({});
  const gemmaActive = Boolean(
    enabled
    && typeof gemma.generateVisionText === 'function'
    && typeof gemma.isConfigured === 'function'
    && gemma.isConfigured(),
  );

  async function generateContent(payload, options = {}) {
    if (!gemmaActive) {
      return geminiClient.generateContent(payload, options);
    }
    const input = extractGeminiVisionInput(payload);
    if (!input) {
      return geminiClient.generateContent(payload, options);
    }

    const totalTimeoutMs = options.totalTimeoutMs || TIMEOUTS.VISION_TOTAL_MS;
    const startedAt = Date.now();
    let gemmaAttempts = [];
    try {
      const gemmaResp = await gemma.generateVisionText(input);
      gemmaAttempts = gemmaResp.attempts || [];
      const rawText = gemmaResp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!validateContractJson(rawText)) {
        // O cliente aceitou a resposta, mas ela não serve ao contrato
        // do ponto: marca a tentativa como invalid_json e cai no Gemini.
        const err = new Error(`Resposta do Gemma fora do contrato JSON esperado para ${contractErrorLabel}.`);
        err.code = 'invalid-response';
        err.attempts = gemmaAttempts.map((a) => (
          a && a.status === 'success' ? { ...a, status: 'invalid_json' } : a
        ));
        err.providerAttempted = true;
        throw err;
      }
      return applyUnknownUsageReserve(gemmaResp);
    } catch (gemmaErr) {
      gemmaAttempts = gemmaErr?.attempts || gemmaAttempts;
      const elapsedMs = Date.now() - startedAt;
      // Teto externo inalterado: a janela total da operação (60s).
      const remainingMs = Math.max(1000, totalTimeoutMs - elapsedMs);
      // Invariante do achado P2-2 do Codex (PR #428): a SOMA das
      // tentativas dos provedores fica em VISION_PROVIDER_BUDGET_MS
      // (~45s), como era antes desta frente com o Gemini sozinho
      // (23s + 250ms + 22s). O Gemini recebe o MENOR entre o restante da
      // janela total e o restante do orçamento de provedor — com o Gemma
      // instantâneo, são ~45s (as janelas por tentativa de 23s/22s do
      // GeminiClient não mudam); com o Gemma consumindo os 30s dele,
      // restam ~15s de tentativas do Gemini. Assim a folga de ~15s da
      // janela de 60s continua existindo para auth, download da imagem,
      // reserva e reconciliação, e a rota Vercel (maxDuration=60) não
      // mata um fallback recuperável antes da resposta.
      const providerRemainingMs = TIMEOUTS.VISION_PROVIDER_BUDGET_MS - elapsedMs;
      const geminiWindowMs = Math.max(1000, Math.min(remainingMs, providerRemainingMs));
      try {
        const geminiResp = await geminiClient.generateContent(payload, {
          ...options,
          totalTimeoutMs: geminiWindowMs,
        });
        return {
          ...geminiResp,
          // P2-1: os tokens reconciliados somam o consumo dos DOIS
          // provedores — a tentativa do Gemma também foi cobrada.
          tokens: aggregateFallbackTokens(gemmaAttempts, geminiResp),
          attempts: [...gemmaAttempts, ...(geminiResp.attempts || [])],
          visionFallback: {
            from: GEMMA_CONFIG.PROVIDER,
            reason: gemmaAttempts[gemmaAttempts.length - 1]?.status || 'error',
          },
        };
      } catch (geminiErr) {
        const geminiAttempts = geminiErr?.attempts || [];
        const allAttempts = [...gemmaAttempts, ...geminiAttempts];
        geminiErr.attempts = allAttempts;
        geminiErr.providerAttempted = true;
        // Rodadas 4/4b do Codex (PR #428): o agregado de uso das duas
        // pernas vai em `error.tokens`, no mesmo formato de
        // `resp.tokens` do caminho de sucesso, e o handler o promove a
        // knownTokens do settle — ver aggregateErrorTokens para a
        // regra (conhecidos somados; reserva no lugar da perna Gemma
        // sem uso conhecido). Agregado 0 não anexa nada.
        const errorTokens = aggregateErrorTokens(gemmaAttempts, geminiAttempts);
        if (errorTokens && geminiErr && typeof geminiErr === 'object') {
          geminiErr.tokens = errorTokens;
        }
        throw geminiErr;
      }
    }
  }

  return { generateContent, gemmaActive };
}

function createStoreVisionProvider({ geminiClient, gemmaClient, enabled = false } = {}) {
  return createVisionProvider({
    geminiClient,
    gemmaClient,
    enabled,
    isContractJson,
    contractErrorLabel: 'o produto da lojinha',
  });
}

function createGalleryVisionProvider({ geminiClient, gemmaClient, enabled = false } = {}) {
  return createVisionProvider({
    geminiClient,
    gemmaClient,
    enabled,
    isContractJson: isGalleryContractJson,
    contractErrorLabel: 'o item da galeria',
  });
}

module.exports = {
  createVisionProvider,
  createStoreVisionProvider,
  createGalleryVisionProvider,
  extractGeminiVisionInput,
  stripCodeFences,
  isContractJson,
  isGalleryContractJson,
};
