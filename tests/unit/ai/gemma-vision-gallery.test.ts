import { describe, it, expect, vi, afterEach } from 'vitest';

const { GemmaVisionClient } = require('../../../functions/ai/gemmaClient');
const {
  createVisionProvider,
  createStoreVisionProvider,
  createGalleryVisionProvider,
  isGalleryContractJson,
} = require('../../../functions/ai/storeVisionProvider');
const { createEnrichGalleryItemHandler } = require('../../../functions/ai/handlers');
const { createAiEnrichmentServices } = require('../../../functions/ai/enrichmentServices');
const { GEMMA_CONFIG, isGemmaGalleryVisionFlagOn, isGemmaStoreVisionFlagOn } = require('../../../functions/ai/config');
const { GALLERY_VISION_PROMPT } = require('../../../functions/ai/schemas');

const GALLERY_JSON = JSON.stringify({
  titleSuggested: 'Topo de Bolo Safari Luxo',
  aiDescription: 'Topo de bolo em camadas de papel offset 240g com detalhes dourados, ideal para festas de aniversário infantil.',
  productType: 'Topo de Bolo',
  colors: ['Dourado', 'Verde'],
  suggestedTags: ['Safari', 'Aniversário', 'Topo de Bolo'],
});

function gemmaOkFetch(text: string = GALLERY_JSON, usage: unknown = { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 }) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: text }, finish_reason: 'stop' }],
      usage,
    }),
  }));
}

function httpErrorFetch(status: number) {
  return vi.fn(async () => ({
    ok: false,
    status,
    text: async () => `erro ${status}`,
  }));
}

function geminiOkResult(text: string = GALLERY_JSON) {
  return {
    data: { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] },
    modelUsed: 'gemini-3.8-flash',
    durationMs: 10,
    tokens: { promptTokens: 200, cachedContentTokens: 0, candidatesTokens: 100, reasoningTokens: 0, totalTokens: 300 },
    attempts: [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 10, usageKnown: true }],
    finishReason: 'STOP',
    isTruncated: false,
  };
}

function geminiStub(result: unknown = geminiOkResult()) {
  return { generateContent: vi.fn(async () => result) };
}

function geminiErrorWith(attempts: any[], providerAttempted?: boolean) {
  const err: any = new Error('Gemini indisponível');
  err.attempts = attempts;
  err.providerAttempted = providerAttempted ?? attempts.length > 0;
  return err;
}

function geminiFailing(err: any) {
  return { generateContent: vi.fn(async () => { throw err; }) };
}

const PAYLOAD = {
  contents: [{
    role: 'user',
    parts: [
      { inlineData: { mimeType: 'image/png', data: 'QUJD' } },
      { text: 'Analise a imagem da arte e retorne o JSON do item da galeria.' },
    ],
  }],
  generationConfig: { responseMimeType: 'application/json' },
};

describe('isGemmaGalleryVisionFlagOn (flag própria da galeria)', () => {
  it('aceita true/1 com espaços e caixa mista; o resto é desligado', () => {
    expect(isGemmaGalleryVisionFlagOn({ GEMMA_VISION_GALLERY_ENABLED: 'true' })).toBe(true);
    expect(isGemmaGalleryVisionFlagOn({ GEMMA_VISION_GALLERY_ENABLED: '1' })).toBe(true);
    expect(isGemmaGalleryVisionFlagOn({ GEMMA_VISION_GALLERY_ENABLED: ' TRUE ' })).toBe(true);
    expect(isGemmaGalleryVisionFlagOn({ GEMMA_VISION_GALLERY_ENABLED: 'false' })).toBe(false);
    expect(isGemmaGalleryVisionFlagOn({ GEMMA_VISION_GALLERY_ENABLED: 'yes' })).toBe(false);
    expect(isGemmaGalleryVisionFlagOn({})).toBe(false);
  });

  it('é independente da flag da lojinha: uma não liga a outra', () => {
    expect(isGemmaGalleryVisionFlagOn({ GEMMA_VISION_STORE_ENABLED: 'true' })).toBe(false);
    expect(isGemmaStoreVisionFlagOn({ GEMMA_VISION_GALLERY_ENABLED: 'true' })).toBe(false);
    expect(GEMMA_CONFIG.GALLERY_ENABLED_ENV).toBe('GEMMA_VISION_GALLERY_ENABLED');
  });
});

describe('Contrato da galeria (isGalleryContractJson)', () => {
  it('aceita o JSON completo do GALLERY_VISION_PROMPT, inclusive dentro de cerca de código', () => {
    expect(isGalleryContractJson(GALLERY_JSON)).toBe(true);
    expect(isGalleryContractJson('```json\n' + GALLERY_JSON + '\n```')).toBe(true);
  });

  it('tolera campos extras (superset do contrato)', () => {
    const extra = JSON.stringify({ ...JSON.parse(GALLERY_JSON), extraField: 'ok' });
    expect(isGalleryContractJson(extra)).toBe(true);
  });

  it('título no teto do destino (200 caracteres) passa; acima dele cai fora do contrato', () => {
    const at200 = JSON.stringify({ ...JSON.parse(GALLERY_JSON), titleSuggested: 'T'.repeat(200) });
    const at201 = JSON.stringify({ ...JSON.parse(GALLERY_JSON), titleSuggested: 'T'.repeat(201) });
    expect(isGalleryContractJson(at200)).toBe(true);
    expect(isGalleryContractJson(at201)).toBe(false);
  });

  it.each([
    ['objeto vazio {}', '{}'],
    ['sem aiDescription', JSON.stringify({ titleSuggested: 'X', productType: 'Topo de Bolo', colors: [], suggestedTags: [] })],
    ['productType numérico', JSON.stringify({ titleSuggested: 'X', aiDescription: 'D', productType: 3, colors: [], suggestedTags: [] })],
    ['colors como string', JSON.stringify({ titleSuggested: 'X', aiDescription: 'D', productType: 'Topo de Bolo', colors: 'Dourado', suggestedTags: [] })],
    ['sem suggestedTags', JSON.stringify({ titleSuggested: 'X', aiDescription: 'D', productType: 'Topo de Bolo', colors: [] })],
    ['array no lugar do objeto', '[]'],
    ['texto puro', 'não é json'],
  ])('rejeita %s', (_label, text) => {
    expect(isGalleryContractJson(text)).toBe(false);
  });
});

describe('createGalleryVisionProvider (factory parametrizado pelo contrato da galeria)', () => {
  it('flag desligada: nem chama o Gemma e devolve a resposta do Gemini intacta', async () => {
    const gemmaFetch = gemmaOkFetch();
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaFetch });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: false });

    expect(provider.gemmaActive).toBe(false);
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemmaFetch).not.toHaveBeenCalled();
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('flag ligada mas Gemma sem configuração: delega direto ao Gemini', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: '', accountId: '', fetchFn: vi.fn() });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    expect(provider.gemmaActive).toBe(false);
    await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
  });

  it('Gemma responde dentro do contrato: usa o Gemma e NÃO chama o Gemini', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.modelUsed).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(res.tokens.totalTokens).toBe(1020);
  });

  it('Gemma devolve título acima do teto (250 caracteres): cai no Gemini com invalid_json e soma o uso conhecido (1320)', async () => {
    const longTitle = JSON.stringify({ ...JSON.parse(GALLERY_JSON), titleSuggested: 'Topo de Bolo ' + 'x'.repeat(240) });
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch(longTitle) });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(1320);
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'invalid_json' });
    expect(res.visionFallback).toMatchObject({ from: 'cloudflare-workers-ai', reason: 'invalid_json' });
  });

  it('Gemma falha HTTP 500 (sem uso conhecido): cai no Gemini e soma reserva + 300 = 2300', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(500) });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(2300);
  });

  it('Gemma devolve resposta vazia COM uso conhecido (1020): cai no Gemini e soma 1020 + 300 = 1320', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('') });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(1320);
    expect(res.attempts).toHaveLength(2);
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'empty_response', usageKnown: true, totalTokens: 1020 });
    expect(res.attempts[1]).toMatchObject({ provider: 'gemini-api', status: 'success' });
    expect(res.visionFallback).toMatchObject({ from: 'cloudflare-workers-ai', reason: 'empty_response' });
  });

  it('Gemma devolve resposta vazia SEM uso conhecido: cai no Gemini e soma reserva + 300 = 2300', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('', null) });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(2300);
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'empty_response', usageKnown: false });
    expect(res.visionFallback).toMatchObject({ from: 'cloudflare-workers-ai', reason: 'empty_response' });
  });

  it('Gemma em timeout: cai no Gemini', async () => {
    const hangingFetch = vi.fn((_url: string, opts: any) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const e: any = new Error('The operation was aborted');
        e.name = 'AbortError';
        reject(e);
      });
    }));
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: hangingFetch, timeoutMs: 25 });
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'timeout' });
  });

  it('a tentativa do Gemma consome o mesmo orçamento de provedor (P2-2): Gemma em 30s → Gemini recebe ~15s', async () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const gemmaStub = {
      isConfigured: () => true,
      generateVisionText: vi.fn(async () => {
        now += 30_000;
        const e: any = new Error('falhou');
        e.attempts = [{ model: '@cf/google/gemma-4-26b-a4b-it', provider: 'cloudflare-workers-ai', status: 'http_500', durationMs: 30_000, usageKnown: false }];
        throw e;
      }),
    };
    const gemini = geminiStub();
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient: gemmaStub, enabled: true });
    try {
      await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
      expect(gemini.generateContent.mock.calls[0][1].totalTimeoutMs).toBe(15000);
    } finally {
      spy.mockRestore();
    }
  });

  it('o factory é parametrizado de verdade: validador customizado decide o fallback (createVisionProvider direto)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const provider = createVisionProvider({
      geminiClient: gemini,
      gemmaClient,
      enabled: true,
      isContractJson: () => false,
      contractErrorLabel: 'o ponto customizado',
    });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'invalid_json' });
  });

  it('createVisionProvider sem validador de contrato: lança erro de configuração', () => {
    expect(() => createVisionProvider({ geminiClient: geminiStub(), gemmaClient: null, enabled: true }))
      .toThrow(/validador de contrato/i);
  });

  it('compatibilidade: createStoreVisionProvider continua exportado e ativo com o contrato da lojinha', async () => {
    // O JSON da galeria NÃO satisfaz o contrato da lojinha (faltam os
    // campos do cadastro): o provider da lojinha cai no Gemini, provando
    // que cada ponto usa o seu validador.
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'invalid_json' });
  });
});

describe('Handler da galeria com o provider (matriz de reconciliação G-M1..G-M13)', () => {
  // Mesma regra de decisão da matriz M1–M13 da lojinha (rodada 4/4b do
  // Codex no PR #428), agora exercitada pelo handler da galeria:
  // - uso conhecido é SEMPRE somado (dos dois provedores);
  // - a reserva (UNKNOWN_USAGE_RESERVE_TOKENS = 2000) substitui a PERNA
  //   DO GEMMA sempre que nenhuma tentativa dele tem uso conhecido, nos
  //   dois caminhos (sucesso/fallback e erro);
  // - quando nada é conhecido em lugar nenhum, é essa mesma reserva
  //   única (2000, não 4000);
  // - Gemma nem chamado = caminho legado intacto;
  // - na falha dupla, o settle reconcilia o agregado via ponte
  //   `error.tokens` do catch do handler da galeria (emenda do portão:
  //   sem a ponte, G-M9/G-M10/G-M11 reconciliariam errado).
  const RESERVE = GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS;
  const USAGE_6024 = { prompt_tokens: 5904, completion_tokens: 120, total_tokens: 6024 };

  const request = {
    auth: { uid: 'admin-1' },
    authProfile: { role: 'admin', active: true },
    data: { itemId: 'item-1' },
  };

  function fakeBudget() {
    return {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: RESERVE })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
  }

  function fakeGalleryEnv() {
    const itemData = {
      userId: 'admin-1',
      title: 'Arte Safari',
      description: 'Descrição atual da arte',
      imagePath: 'users/admin-1/gallery/arte.png',
    };
    const update = vi.fn(async () => {});
    const itemRef = {
      get: vi.fn(async () => ({ exists: true, data: () => itemData })),
      update,
    };
    const db = { doc: vi.fn(() => itemRef) };
    const fileStub = {
      getMetadata: vi.fn(async () => [{ contentType: 'image/png', size: 1024 }]),
      download: vi.fn(async () => [Buffer.from('fake-image')]),
    };
    const storage = { bucket: vi.fn(() => ({ file: vi.fn(() => fileStub) })) };
    return { db, storage, itemRef, update, itemData };
  }

  function truncatedFetch(usage?: unknown) {
    return vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"titleSuggested": "Top' }, finish_reason: 'length' }],
        ...(usage ? { usage } : {}),
      }),
    }));
  }

  function noUsageFetch(text: string = GALLERY_JSON) {
    return vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }),
    }));
  }

  async function runHandler(gemmaClient: any, gemini: any, enabled = true) {
    const provider = createGalleryVisionProvider({ geminiClient: gemini, gemmaClient, enabled });
    const budget = fakeBudget();
    const env = fakeGalleryEnv();
    const handler = createEnrichGalleryItemHandler({
      geminiClient: provider,
      db: env.db,
      storage: env.storage,
      budgetManager: budget,
    });
    const outcome = await handler(request).then(
      (res: any) => ({ res, err: null as any }),
      (err: any) => ({ res: null as any, err }),
    );
    return { budget, env, ...outcome };
  }

  it('G-M1 — Gemma nem chamado (flag desligada) × Gemini sucesso → reconcilia 300 (legado) e grava a análise do Gemini', async () => {
    const gemmaFetch = gemmaOkFetch();
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaFetch });
    const { budget, env, res, err } = await runHandler(gemmaClient, geminiStub(), false);
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(gemmaFetch).not.toHaveBeenCalled();
    expect(res.titleSuggested).toBe('Topo de Bolo Safari Luxo');
    expect(env.update).toHaveBeenCalledWith(expect.objectContaining({
      aiDescription: JSON.parse(GALLERY_JSON).aiDescription,
      productType: 'Topo de Bolo',
      colors: ['Dourado', 'Verde'],
      aiTags: ['Safari', 'Aniversário', 'Topo de Bolo'],
    }));
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 300);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M2 — Gemma nem chamado × Gemini falha com tentativa (uso desconhecido) → reconcilia a reserva (legado)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_500', usageKnown: false },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini, false);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), RESERVE);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M3 — Gemma nem chamado × Gemini falha fail-fast (sem tentativa) → LIBERA a reserva (legado)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiFailing(geminiErrorWith([], false));
    const { budget, err } = await runHandler(gemmaClient, gemini, false);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.releaseBudget).toHaveBeenCalledTimes(1);
    expect(budget.reconcileBudget).not.toHaveBeenCalled();
  });

  it('G-M4 — Gemma sucesso × uso conhecido (1020) × Gemini nem chamado → reconcilia 1020 e grava a análise do Gemma', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const { budget, env, res, err } = await runHandler(gemmaClient, gemini);
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.titleSuggested).toBe('Topo de Bolo Safari Luxo');
    expect(env.update).toHaveBeenCalledWith(expect.objectContaining({ productType: 'Topo de Bolo' }));
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1020);
  });

  it('G-M5 — Gemma sucesso × uso desconhecido × Gemini nem chamado → reconcilia a reserva (2000)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: noUsageFetch() });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), RESERVE);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M6 — Gemma rejeitado (título de 250 caracteres) × uso conhecido (1020) × Gemini sucesso (300) → reconcilia 1320 e o título gravado é o do Gemini', async () => {
    const longTitle = JSON.stringify({ ...JSON.parse(GALLERY_JSON), titleSuggested: 'Topo de Bolo ' + 'x'.repeat(240) });
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch(longTitle) });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    // O título acima do teto das Rules nunca chega ao item: quem responde
    // é o Gemini, com título dentro do limite.
    expect(res.titleSuggested).toBe('Topo de Bolo Safari Luxo');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1320);
  });

  it('G-M7 — Gemma falha (HTTP 500) × uso desconhecido × Gemini sucesso (300) → reconcilia reserva + 300 = 2300', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(500) });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 2300);
  });

  it('G-M8 — Gemma rejeitado (truncada) × uso conhecido (6024) × Gemini sucesso (300) → reconcilia 6324', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6324);
  });

  it('G-M9 — FALHA DUPLA: Gemma truncada × uso conhecido (6024) × Gemini TAMBÉM falha → o settle reconcilia 6024 via ponte error.tokens, não a reserva', async () => {
    // Nível provider: o erro relançado carrega o agregado em error.tokens.
    const providerGemma = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const providerGemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_503', usageKnown: false },
    ]));
    const provider = createGalleryVisionProvider({ geminiClient: providerGemini, gemmaClient: providerGemma, enabled: true });
    const perr = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 }).catch((e: any) => e);
    expect(perr.message).toBe('Gemini indisponível');
    expect(perr.tokens).toEqual({
      promptTokens: 5904,
      cachedContentTokens: 0,
      candidatesTokens: 120,
      reasoningTokens: 0,
      totalTokens: 6024,
    });

    // Nível handler: sem a ponte error.tokens no catch da galeria, o
    // settle receberia knownTokens=0 e reconciliaria a reserva (2000),
    // descartando os 6024 já faturados.
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const gemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_503', usageKnown: false },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6024);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M9b — Gemma truncada × uso conhecido (6024) × erro do Gemini SEM attempts → reconcilia 6024', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const gemini = geminiFailing(new Error('Gemini indisponível'));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6024);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M10 — Gemma rejeitado × uso conhecido (1020) × Gemini falha COM uso conhecido (250) → reconcilia 1270 (soma dos conhecidos)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('{"titleSuggested": 123}') });
    const gemini = geminiFailing(geminiErrorWith([
      {
        model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'truncated', usageKnown: true,
        promptTokens: 200, cachedContentTokens: 0, candidatesTokens: 50, reasoningTokens: 0, totalTokens: 250,
      },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1270);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M11 — Gemma falha × uso desconhecido × Gemini falha COM uso conhecido (250) → reconcilia 2250 (reserva pela perna Gemma + conhecido do Gemini)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(500) });
    const gemini = geminiFailing(geminiErrorWith([
      {
        model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'truncated', usageKnown: true,
        promptTokens: 200, cachedContentTokens: 0, candidatesTokens: 50, reasoningTokens: 0, totalTokens: 250,
      },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 2250);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M12 — Gemma falha × uso desconhecido × Gemini falha × uso desconhecido → reconcilia a reserva UMA vez (2000, não 4000)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(429) });
    const gemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_500', usageKnown: false },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledTimes(1);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), RESERVE);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M13 — Gemma sucesso × uso conhecido (1020) × reconcile de dentro do try LANÇA → o settle retenta com o mesmo uso real (1020), sem release e sem lixo de error.tokens', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const provider = createGalleryVisionProvider({ geminiClient: geminiStub(), gemmaClient, enabled: true });
    const budget = fakeBudget();
    budget.reconcileBudget = vi.fn()
      .mockRejectedValueOnce(new Error('falha transitória ao reconciliar'))
      .mockResolvedValue(undefined);
    const env = fakeGalleryEnv();
    const handler = createEnrichGalleryItemHandler({
      geminiClient: provider,
      db: env.db,
      storage: env.storage,
      budgetManager: budget,
    });

    const err = await handler(request).catch((e: any) => e);
    expect(err.message).toBe('falha transitória ao reconciliar');
    expect(budget.reconcileBudget).toHaveBeenCalledTimes(2);
    expect(budget.reconcileBudget).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: 'res-1' }), 1020);
    expect(budget.reconcileBudget).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: 'res-1' }), 1020);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('G-M13b — Gemma sucesso × uso conhecido (1020) × update do item LANÇA → o settle reconcilia o uso real (1020), sem release', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const provider = createGalleryVisionProvider({ geminiClient: geminiStub(), gemmaClient, enabled: true });
    const budget = fakeBudget();
    const env = fakeGalleryEnv();
    env.update.mockRejectedValue(new Error('Firestore indisponível'));
    const handler = createEnrichGalleryItemHandler({
      geminiClient: provider,
      db: env.db,
      storage: env.storage,
      budgetManager: budget,
    });

    const err = await handler(request).catch((e: any) => e);
    expect(err.message).toBe('Firestore indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1020);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });
});

describe('createAiEnrichmentServices (fiação real da galeria, fetch global roteado)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function routeFetch(gemmaResponder: (url: string, opts: any) => Promise<any>) {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string, opts: any) => {
      const u = String(url);
      calls.push(u);
      if (new URL(u).hostname === 'api.cloudflare.com') return gemmaResponder(u, opts);
      if (new URL(u).hostname === 'generativelanguage.googleapis.com') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: GALLERY_JSON }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100, totalTokenCount: 300 },
          }),
        };
      }
      throw new Error(`URL inesperada: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return calls;
  }

  function fakeAdmin() {
    const docs = new Map<string, any>();
    docs.set('gallery/item-1', {
      userId: 'admin-1',
      title: 'Arte Safari',
      description: 'Descrição atual da arte',
      imagePath: 'users/admin-1/gallery/arte.png',
    });
    const updates: Array<{ path: string, data: any }> = [];
    const ref = (path: string) => ({
      path,
      get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
      update: async (data: any) => {
        updates.push({ path, data });
        docs.set(path, { ...(docs.get(path) || {}), ...data });
      },
      set: async (data: any) => { docs.set(path, data); },
    });
    const db: any = {
      doc: (path: string) => ref(path),
      runTransaction: async (fn: any) => fn({
        get: async (r: any) => ({ exists: docs.has(r.path), data: () => docs.get(r.path) }),
        set: (r: any, data: any) => { docs.set(r.path, data); },
        update: (r: any, data: any) => { docs.set(r.path, { ...(docs.get(r.path) || {}), ...data }); },
        delete: (r: any) => { docs.delete(r.path); },
      }),
    };
    const storage = {
      bucket: () => ({
        file: () => ({
          getMetadata: async () => [{ contentType: 'image/png', size: 1024 }],
          download: async () => [Buffer.from('fake-image')],
        }),
      }),
    };
    return { adminInstance: { firestore: () => db, storage: () => storage }, updates };
  }

  const galleryRequest = {
    auth: { uid: 'admin-1' },
    authProfile: { role: 'admin', active: true },
    data: { itemId: 'item-1' },
  };

  it('com a flag da galeria ligada e credenciais, a galeria responde pelo Gemma sem tocar o Gemini', async () => {
    const calls = routeFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: GALLERY_JSON }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
      }),
    }));
    const { adminInstance, updates } = fakeAdmin();

    const services = createAiEnrichmentServices(adminInstance, 'gemini-key', {
      gemma: { apiToken: 'cf-token', accountId: 'acc-1', galleryEnabled: true },
    });
    const res = await services.handlers.enrichGalleryItemWithAi(galleryRequest);

    expect(res.success).toBe(true);
    expect(res.titleSuggested).toBe('Topo de Bolo Safari Luxo');
    expect(updates.some((u) => u.path === 'gallery/item-1' && u.data.productType === 'Topo de Bolo')).toBe(true);
    expect(calls.some((u) => new URL(u).hostname === 'api.cloudflare.com')).toBe(true);
    expect(calls.some((u) => new URL(u).hostname === 'generativelanguage.googleapis.com')).toBe(false);
  });

  it('sem a flag da galeria, a galeria mantém o caminho atual (só Gemini), mesmo com a da lojinha ligada', async () => {
    const calls = routeFetch(async () => { throw new Error('Gemma não deveria ser chamado'); });
    const { adminInstance } = fakeAdmin();

    const services = createAiEnrichmentServices(adminInstance, 'gemini-key', {
      gemma: { apiToken: 'cf-token', accountId: 'acc-1', enabled: true },
    });
    const res = await services.handlers.enrichGalleryItemWithAi(galleryRequest);

    expect(res.success).toBe(true);
    expect(res.titleSuggested).toBe('Topo de Bolo Safari Luxo');
    expect(calls.some((u) => new URL(u).hostname === 'api.cloudflare.com')).toBe(false);
    expect(calls.some((u) => new URL(u).hostname === 'generativelanguage.googleapis.com')).toBe(true);
  });
});

describe('GALLERY_VISION_PROMPT — título curto (regressão do salvamento)', () => {
  // Mesma classe do bug da lojinha (PR #429): título gerado acima do teto
  // de 200 caracteres das Rules (isValidGalleryItem) bloqueia a gravação
  // do item. O prompt precisa exigir título curto na origem, com folga
  // do teto — e o contrato do provider rejeita título acima de 200 mesmo
  // se o modelo desobedecer.
  it('exige título comercial curto, com máximo de 60 caracteres', () => {
    expect(GALLERY_VISION_PROMPT).toContain('máximo 60 caracteres');
    expect(GALLERY_VISION_PROMPT).toMatch(/"titleSuggested": "[^"]*60 caracteres/);
  });
});
