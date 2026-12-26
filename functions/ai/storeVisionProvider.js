/**
 * Orquestração de provedores de visão SOMENTE do enriquecimento de produto
 * da lojinha (ponto 3 do subsistema de IA).
 *
 * Expõe o mesmo contrato de `GeminiClient.generateContent` para o
 * `createEnrichStoreProductHandler` não mudar: tenta o Gemma 4 (Workers
 * AI) primeiro e cai automaticamente para o caminho Gemini atual — sem
 * tocar no GeminiClient — em erro HTTP, timeout, 429/cota, resposta vazia
 * ou JSON fora do contrato do cadastro: os seis campos do
 * STORE_PRODUCT_VISION_PROMPT presentes e com os tipos certos (name,
 * category, description e badge strings; leadTimeDays número;
 * suggestedTags array — campo extra é superset aceitável). A galeria e o
 * chat NÃO passam por aqui.
 *
 * Com a flag desligada ou o Gemma não configurado, delega direto ao
 * GeminiClient: comportamento idêntico ao anterior a esta frente.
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

function createStoreVisionProvider({ geminiClient, gemmaClient, enabled = false } = {}) {
  if (!geminiClient || typeof geminiClient.generateContent !== 'function') {
    throw new Error('createStoreVisionProvider exige um geminiClient com generateContent.');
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
      if (!isContractJson(rawText)) {
        // O cliente aceitou a resposta, mas ela não serve ao contrato do
        // cadastro: marca a tentativa como invalid_json e cai no Gemini.
        const err = new Error('Resposta do Gemma fora do contrato JSON esperado para o produto da lojinha.');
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
      // A tentativa do Gemma consome parte da janela total: o Gemini
      // recebe só o restante, preservando o orçamento de tempo de ponta a
      // ponta que o handler já tinha (60s) antes desta frente.
      const remainingMs = Math.max(1000, totalTimeoutMs - (Date.now() - startedAt));
      try {
        const geminiResp = await geminiClient.generateContent(payload, {
          ...options,
          totalTimeoutMs: remainingMs,
        });
        return {
          ...geminiResp,
          attempts: [...gemmaAttempts, ...(geminiResp.attempts || [])],
          visionFallback: {
            from: GEMMA_CONFIG.PROVIDER,
            reason: gemmaAttempts[gemmaAttempts.length - 1]?.status || 'error',
          },
        };
      } catch (geminiErr) {
        geminiErr.attempts = [...gemmaAttempts, ...(geminiErr?.attempts || [])];
        geminiErr.providerAttempted = true;
        throw geminiErr;
      }
    }
  }

  return { generateContent, gemmaActive };
}

module.exports = {
  createStoreVisionProvider,
  extractGeminiVisionInput,
  stripCodeFences,
  isContractJson,
};
