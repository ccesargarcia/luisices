import { describe, it, expect, vi, afterEach } from 'vitest';

const { GemmaVisionClient } = require('../../../functions/ai/gemmaClient');
const { createStoreVisionProvider, isContractJson } = require('../../../functions/ai/storeVisionProvider');
const { createEnrichStoreProductHandler } = require('../../../functions/ai/handlers');
const { createAiEnrichmentServices } = require('../../../functions/ai/enrichmentServices');
const { GEMMA_CONFIG } = require('../../../functions/ai/config');
const { STORE_PRODUCT_VISION_PROMPT } = require('../../../functions/ai/schemas');

const PRODUCT_JSON = JSON.stringify({
  name: 'Caixa Milk Safari Luxo',
  category: 'Papelaria de Festa',
  description: 'Caixa confeccionada em papel offset 240g com laço duplo.',
  leadTimeDays: 7,
  badge: 'Destaque',
  suggestedTags: ['Safari', 'Caixa Milk', 'Festa'],
});

function gemmaOkFetch(text: string = PRODUCT_JSON, usage: unknown = { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 }) {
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

function geminiOkResult(text: string = PRODUCT_JSON) {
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

const PAYLOAD = {
  contents: [{
    role: 'user',
    parts: [
      { inlineData: { mimeType: 'image/png', data: 'QUJD' } },
      { text: 'Analise a foto do produto e gere o cadastro em JSON.' },
    ],
  }],
  generationConfig: { responseMimeType: 'application/json' },
};

describe('GemmaVisionClient (Workers AI, Gemma 4)', () => {
  it('monta o payload com thinking DESLIGADO, data-URI e max_tokens enxuto', async () => {
    const fetchFn = gemmaOkFetch();
    const client = new GemmaVisionClient({ apiToken: 'token-teste', accountId: 'conta-teste', fetchFn });

    await client.generateVisionText({ promptText: 'Analise a foto', imageBase64: 'QUJD', mimeType: 'image/png' });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchFn.mock.calls[0];
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/conta-teste/ai/v1/chat/completions');
    expect(opts.headers.Authorization).toBe('Bearer token-teste');
    const body = JSON.parse(opts.body);
    expect(body.model).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(body.max_tokens).toBe(GEMMA_CONFIG.MAX_TOKENS);
    const content = body.messages[0].content;
    expect(content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } });
    expect(content[1]).toEqual({ type: 'text', text: 'Analise a foto' });
  });

  it('devolve o texto no contrato do GeminiClient, com tokens do usage e attempt do provedor', async () => {
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });

    const res = await client.generateVisionText({ promptText: 'p', imageBase64: 'QUJD', mimeType: 'image/jpeg' });

    expect(res.data.candidates[0].content.parts[0].text).toBe(PRODUCT_JSON);
    expect(res.modelUsed).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(res.provider).toBe('cloudflare-workers-ai');
    expect(res.tokens).toEqual({
      promptTokens: 900,
      cachedContentTokens: 0,
      candidatesTokens: 120,
      reasoningTokens: 0,
      totalTokens: 1020,
    });
    expect(res.attempts).toHaveLength(1);
    expect(res.attempts[0]).toMatchObject({
      model: '@cf/google/gemma-4-26b-a4b-it',
      provider: 'cloudflare-workers-ai',
      status: 'success',
      usageKnown: true,
      totalTokens: 1020,
    });
  });

  it('sem token ou account id, falha como failed-precondition sem chamar a rede', async () => {
    const fetchFn = vi.fn();
    const client = new GemmaVisionClient({ apiToken: '', accountId: '', fetchFn });

    await expect(client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }))
      .rejects.toMatchObject({ code: 'failed-precondition', providerAttempted: true });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([429, 500, 401])('erro HTTP %s lança com status e attempt http_%s', async (status) => {
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(status) });

    const err = await client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }).catch((e) => e);
    expect(err.status).toBe(status);
    expect(err.providerAttempted).toBe(true);
    expect(err.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: `http_${status}` });
  });

  it('timeout do sub-orçamento vira deadline-exceeded com attempt timeout', async () => {
    const hangingFetch = vi.fn((_url: string, opts: any) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const e: any = new Error('The operation was aborted');
        e.name = 'AbortError';
        reject(e);
      });
    }));
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: hangingFetch, timeoutMs: 25 });

    const err = await client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }).catch((e) => e);
    expect(err.code).toBe('deadline-exceeded');
    expect(err.attempts[0].status).toBe('timeout');
  });

  it('resposta vazia e resposta truncada (finish_reason=length) são falhas com attempt próprio', async () => {
    const emptyClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('   ') });
    await expect(emptyClient.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }))
      .rejects.toMatchObject({ attempts: [expect.objectContaining({ status: 'empty_response' })] });

    const truncatedFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"name": "Cai' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    }));
    const truncatedClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch });
    await expect(truncatedClient.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }))
      .rejects.toMatchObject({ attempts: [expect.objectContaining({ status: 'truncated' })] });
  });

  // Rodada 2 do Codex (PR #428): o usage reportado NÃO pode ser
  // descartado quando o corpo é rejeitado — a chamada foi faturada.
  it('resposta truncada COM usage reportado: o erro carrega a attempt com o uso faturado', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"name": "Cai' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 5904, completion_tokens: 120, total_tokens: 6024 },
      }),
    }));
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });

    const err = await client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }).catch((e) => e);
    expect(err.attempts[0]).toMatchObject({
      status: 'truncated',
      usageKnown: true,
      promptTokens: 5904,
      candidatesTokens: 120,
      totalTokens: 6024,
    });
  });

  it('resposta vazia COM usage reportado: a attempt do erro preserva o uso', async () => {
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('   ') });

    const err = await client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }).catch((e) => e);
    expect(err.attempts[0]).toMatchObject({ status: 'empty_response', usageKnown: true, totalTokens: 1020 });
  });

  it('resposta sem choices mas COM usage: empty_response também preserva o uso', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ usage: { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100 } }),
    }));
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });

    const err = await client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }).catch((e) => e);
    expect(err.attempts[0]).toMatchObject({ status: 'empty_response', usageKnown: true, totalTokens: 100 });
  });

  it('resposta truncada SEM usage: a attempt segue usageKnown=false (reserva no agregador, comportamento preservado)', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"name": "Cai' }, finish_reason: 'length' }] }),
    }));
    const client = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });

    const err = await client.generateVisionText({ promptText: 'p', imageBase64: 'AA', mimeType: 'image/png' }).catch((e) => e);
    expect(err.attempts[0]).toMatchObject({ status: 'truncated', usageKnown: false, totalTokens: 0 });
  });
});

describe('createStoreVisionProvider (Gemma primário, Gemini fallback)', () => {
  it('flag desligada: nem chama o Gemma e devolve a resposta do Gemini intacta', async () => {
    const gemmaFetch = gemmaOkFetch();
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaFetch });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: false });

    expect(provider.gemmaActive).toBe(false);
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemmaFetch).not.toHaveBeenCalled();
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('flag ligada mas Gemma sem configuração: delega direto ao Gemini', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: '', accountId: '', fetchFn: vi.fn() });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    expect(provider.gemmaActive).toBe(false);
    await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
  });

  it('Gemma responde JSON válido: usa o Gemma e NÃO chama o Gemini', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.modelUsed).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(res.tokens.totalTokens).toBe(1020);
    expect(res.attempts[0].provider).toBe('cloudflare-workers-ai');
  });

  it('Gemma responde JSON dentro de cerca de código: aceita (o handler limpa igual)', async () => {
    const fenced = '```json\n' + PRODUCT_JSON + '\n```';
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch(fenced) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.data.candidates[0].content.parts[0].text).toBe(fenced);
  });

  // Totais esperados após o P2-1 (Codex, PR #428): o retorno do fallback
  // SOMA o consumo dos dois provedores. Erro HTTP não traz usage do
  // Gemma → vale a reserva conservadora (2000) + 300 do Gemini = 2300.
  // JSON inválido e resposta vazia vieram de um 200 COM usage reportado
  // (1020) → somam o uso conhecido: 1020 + 300 = 1320 (rodada 2 do
  // Codex: o usage reportado sobrevive à rejeição do corpo).
  it.each([
    ['erro HTTP 500', () => new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(500) }), 'http_500', 2300],
    ['cota 429', () => new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(429) }), 'http_429', 2300],
    ['JSON inválido', () => new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('não é json') }), 'invalid_json', 1320],
    ['resposta vazia', () => new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('') }), 'empty_response', 1320],
  ])('Gemma falha (%s): cai no Gemini, attempts mostram os dois provedores', async (_label, makeGemma, expectedStatus, expectedTotal) => {
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient: makeGemma(), enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(expectedTotal);
    expect(res.attempts).toHaveLength(2);
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: expectedStatus });
    expect(res.attempts[1]).toMatchObject({ provider: 'gemini-api', status: 'success' });
    expect(res.visionFallback).toMatchObject({ from: 'cloudflare-workers-ai', reason: expectedStatus });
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
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'timeout' });
  });

  it('a tentativa do Gemma consome o ORÇAMENTO DE PROVEDOR: o Gemini recebe o restante dos ~45s, não dos 60s (P2-2)', async () => {
    const slowGemmaFetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 60));
      return { ok: false, status: 503, text: async () => 'indisponível' };
    });
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: slowGemmaFetch });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    const geminiOptions = gemini.generateContent.mock.calls[0][1];
    expect(geminiOptions.totalTimeoutMs).toBeLessThan(45000);
    expect(geminiOptions.totalTimeoutMs).toBeGreaterThan(44000);
  });

  it('Gemma e Gemini falham: o erro final carrega attempts dos dois e providerAttempted', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(500) });
    const geminiError: any = new Error('Gemini indisponível');
    geminiError.attempts = [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_500', durationMs: 5 }];
    const gemini = { generateContent: vi.fn(async () => { throw geminiError; }) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const err = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 }).catch((e) => e);
    expect(err).toBe(geminiError);
    expect(err.providerAttempted).toBe(true);
    expect(err.attempts).toHaveLength(2);
    expect(err.attempts[0].provider).toBe('cloudflare-workers-ai');
    expect(err.attempts[1].provider).toBe('gemini-api');
  });
});

describe('Handler da lojinha com o provider (ponta a ponta, sem rede)', () => {
  function fakeBudget() {
    return {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
  }

  const request = {
    auth: { uid: 'admin-1' },
    authProfile: { role: 'admin', active: true },
    data: {
      currentName: 'Caixa Safari',
      currentCategory: 'Festa',
      imageBase64: 'data:image/png;base64,QUJD',
    },
  };

  it('Gemma primário: devolve a sugestão do Gemma e reconcilia o orçamento com os tokens dele', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = fakeBudget();
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const res = await handler(request);
    expect(res.success).toBe(true);
    expect(res.name).toBe('Caixa Milk Safari Luxo');
    expect(res.leadTimeDays).toBe(7);
    expect(res.badge).toBe('Destaque');
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1020);
  });

  it('Gemma falha sem usage conhecido (HTTP 429) e Gemini assume: sugestão do Gemini e orçamento soma reserva do Gemma + tokens do Gemini (P2-1)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(429) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = fakeBudget();
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const res = await handler(request);
    expect(res.success).toBe(true);
    expect(res.name).toBe('Caixa Milk Safari Luxo');
    // 2000 (reserva conservadora da chamada do Gemma sem usage) + 300 (Gemini).
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 2300);
  });

  it('flag desligada no handler: comportamento atual (Gemini direto, Gemma nem é chamado)', async () => {
    const gemmaFetch = gemmaOkFetch();
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaFetch });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: false });
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: fakeBudget() });

    const res = await handler(request);
    expect(res.success).toBe(true);
    expect(gemmaFetch).not.toHaveBeenCalled();
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
  });
});

describe('Contrato do cadastro — regressão do Achado 1 (JSON parseável fora do contrato cai no Gemini)', () => {
  it.each([
    ['objeto vazio {}', '{}'],
    ['JSON parcial (só name)', JSON.stringify({ name: 'Caixa X' })],
    ['tipos errados (leadTimeDays string, suggestedTags string)', JSON.stringify({
      name: 'Caixa X', category: 'Festa', description: 'Desc',
      leadTimeDays: 'sete', badge: 'Destaque', suggestedTags: 'Safari',
    })],
    ['name numérico', JSON.stringify({
      name: 123, category: 'Festa', description: 'Desc',
      leadTimeDays: 7, badge: 'Destaque', suggestedTags: ['Safari'],
    })],
  ])('Gemma devolve %s: cai no Gemini com attempt invalid_json', async (_label, text) => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch(text) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'invalid_json' });
    expect(res.visionFallback).toMatchObject({ from: 'cloudflare-workers-ai', reason: 'invalid_json' });
  });

  it('name numérico via handler: a sugestão entregue ao formulário vem do Gemini (name string)', async () => {
    const wrong = JSON.stringify({
      name: 123, category: 'Festa', description: 'Desc',
      leadTimeDays: 7, badge: 'Destaque', suggestedTags: ['Safari'],
    });
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch(wrong) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const res = await handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD', currentName: 'Atual' },
    });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(typeof res.name).toBe('string');
    expect(res.name).toBe('Caixa Milk Safari Luxo');
  });

  it('JSON completo com campo EXTRA (superset do contrato): aceita o Gemma', async () => {
    const extra = JSON.stringify({ ...JSON.parse(PRODUCT_JSON), extraField: 'ok' });
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch(extra) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.modelUsed).toBe('@cf/google/gemma-4-26b-a4b-it');
  });

  it('isContractJson: leadTimeDays fora da faixa (1e999 → Infinity) não é contrato', () => {
    const overflow = '{"name":"X","category":"Festa","description":"D","leadTimeDays":1e999,"badge":"B","suggestedTags":[]}';
    expect(isContractJson(overflow)).toBe(false);
    expect(isContractJson(PRODUCT_JSON)).toBe(true);
  });
});

describe('Cauda T1 — sucesso do Gemma sem usage reconcilia a reserva, não zero', () => {
  function gemmaNoUsageFetch(text: string = PRODUCT_JSON) {
    return vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }),
    }));
  }

  it('provider: tokens devolvidos são a reserva e o attempt segue usageKnown=false', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaNoUsageFetch() });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.modelUsed).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(res.tokens.totalTokens).toBe(GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS);
    expect(res.attempts[0]).toMatchObject({
      status: 'success',
      usageKnown: false,
      totalTokens: GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS,
    });
  });

  it('handler: reconcileBudget recebe a reserva (2000), sem release', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaNoUsageFetch() });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const res = await handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD' },
    });
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 2000);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });
});

describe('Rodada Codex PR #428 — P2-1 (tokens do Gemma no fallback) e P2-2 (teto somado de provedor)', () => {
  it('trava o sub-timeout do Gemma em 30s (latência real medida com o prompt da lojinha: 2,6–9,5s; 15s derrubava o primário à toa)', () => {
    expect(GEMMA_CONFIG.ATTEMPT_TIMEOUT_MS).toBe(30000);
  });

  it('P2-1, cenário do Codex: Gemma cobra 1020 tokens e devolve JSON fora do contrato; Gemini acerta com 300 → reconcilia 1320', async () => {
    // gemmaOkFetch com texto inválido usa o usage padrão (1020) num 200:
    // a tentativa foi cobrada e o usage é CONHECIDO — não pode sumir.
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('{"name": 123}') });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.tokens.totalTokens).toBe(1320);
    expect(res.tokens.promptTokens).toBe(1100); // 900 do Gemma + 200 do Gemini
    expect(res.tokens.candidatesTokens).toBe(220); // 120 do Gemma + 100 do Gemini
    expect(res.attempts).toHaveLength(2);

    const handlerRes = await handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD' },
    });
    expect(handlerRes.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1320);
  });

  it('P2-1, usage DESCONHECIDO no fallback (200 sem usage + JSON inválido): soma a reserva (2000) + tokens do Gemini (300)', async () => {
    const noUsageFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'não é json' }, finish_reason: 'stop' }] }),
    }));
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: noUsageFetch });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(2300);
    // Sem inventar breakdown: os campos de detalhe são só os do Gemini.
    expect(res.tokens.promptTokens).toBe(200);
    expect(res.tokens.candidatesTokens).toBe(100);
  });

  function providerWithTimedGemma(elapsedMs: number) {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const gemmaStub = {
      isConfigured: () => true,
      generateVisionText: vi.fn(async () => {
        now += elapsedMs;
        const e: any = new Error('falhou');
        e.attempts = [{ model: '@cf/google/gemma-4-26b-a4b-it', provider: 'cloudflare-workers-ai', status: 'http_500', durationMs: elapsedMs, usageKnown: false }];
        throw e;
      }),
    };
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient: gemmaStub, enabled: true });
    return { provider, gemini, restore: () => spy.mockRestore() };
  }

  it('P2-2: Gemma consumindo os 30s dele → o Gemini recebe ~15s de janela (soma de provedores ≈ 45s)', async () => {
    const { provider, gemini, restore } = providerWithTimedGemma(30_000);
    try {
      await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
      expect(gemini.generateContent.mock.calls[0][1].totalTimeoutMs).toBe(15000);
    } finally {
      restore();
    }
  });

  it('P2-2: Gemma instantâneo → Gemini recebe os ~45s inteiros e as janelas por tentativa (23s/22s) NÃO são sobrescritas', async () => {
    const { provider, gemini, restore } = providerWithTimedGemma(0);
    try {
      await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
      const opts = gemini.generateContent.mock.calls[0][1];
      expect(opts.totalTimeoutMs).toBe(45000);
      // Sem override: valem os defaults do GeminiClient (CHAT_ATTEMPT_MS /
      // CHAT_FALLBACK_ATTEMPT_MS = 23s/22s), como antes desta frente.
      expect(opts.primaryAttemptTimeoutMs).toBeUndefined();
      expect(opts.fallbackAttemptTimeoutMs).toBeUndefined();
    } finally {
      restore();
    }
  });

  it('P2-2: janela total menor que o teto de provedor não é inflada (teto externo manda)', async () => {
    const { provider, gemini, restore } = providerWithTimedGemma(5_000);
    try {
      await provider.generateContent(PAYLOAD, { totalTimeoutMs: 40000 });
      expect(gemini.generateContent.mock.calls[0][1].totalTimeoutMs).toBe(35000);
    } finally {
      restore();
    }
  });
});

describe('Rodada 3 Codex PR #428 — usage reportado sobrevive à rejeição do corpo (truncada/vazia)', () => {
  // Reprodução do Codex: a truncada reportou 6.024 tokens do Gemma.
  const USAGE_6024 = { prompt_tokens: 5904, completion_tokens: 120, total_tokens: 6024 };

  function truncatedFetch(usage?: unknown) {
    return vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"name": "Cai' }, finish_reason: 'length' }],
        ...(usage ? { usage } : {}),
      }),
    }));
  }

  it('(a) reprodução do Codex: truncada reportando 6024 do Gemma + 300 do Gemini → reconcilia 6324', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(6324);
    expect(res.tokens.promptTokens).toBe(6104); // 5904 do Gemma + 200 do Gemini
    expect(res.tokens.candidatesTokens).toBe(220); // 120 do Gemma + 100 do Gemini
    expect(res.attempts[0]).toMatchObject({ status: 'truncated', usageKnown: true, totalTokens: 6024 });
    expect(res.visionFallback).toMatchObject({ from: 'cloudflare-workers-ai', reason: 'truncated' });

    const handlerRes = await handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD' },
    });
    expect(handlerRes.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6324);
  });

  it('(b) vazia COM usage reportado (1020): soma o uso conhecido + Gemini (300) = 1320', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('') });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(1320);
    expect(res.attempts[0]).toMatchObject({ status: 'empty_response', usageKnown: true, totalTokens: 1020 });
  });

  it('(c) truncada SEM usage: comportamento atual preservado — reserva (2000) + Gemini (300) = 2300', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(undefined) });
    const gemini = geminiStub();
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.tokens.totalTokens).toBe(2300);
    // Sem inventar breakdown: os campos de detalhe são só os do Gemini.
    expect(res.tokens.promptTokens).toBe(200);
    expect(res.tokens.candidatesTokens).toBe(100);
    expect(res.attempts[0]).toMatchObject({ status: 'truncated', usageKnown: false });
  });
});

describe('Matriz de reconciliação de uso (rodada 4 — Codex PR #428)', () => {
  // Enumeração completa das células alcançáveis do caminho de visão da
  // lojinha: [Gemma: sucesso | rejeitado/falha | nem chamado] × [uso do
  // Gemma: conhecido | desconhecido] × [Gemini: sucesso | falha | nem
  // chamado]. Regra de reconciliação por célula (rodada 4b):
  // - uso conhecido é SEMPRE somado (dos dois provedores);
  // - a reserva (UNKNOWN_USAGE_RESERVE_TOKENS = 2000) substitui a PERNA
  //   DO GEMMA sempre que nenhuma tentativa do Gemma tem uso conhecido
  //   — nos DOIS caminhos (sucesso/fallback e erro): o preço de um fato
  //   não depende do desfecho do outro provedor, então a mesma perna
  //   Gemma falhada sem uso vale a reserva em M7 (Gemini acerta) e em
  //   M11 (Gemini também falha); as pernas do Gemini contam só o uso
  //   conhecido delas;
  // - quando nada é conhecido em lugar nenhum, é essa mesma reserva
  //   única (M12 = 2000, não 4000);
  // - Gemma nem chamado = caminho legado intacto (sucesso reconcilia os
  //   tokens do Gemini; falha com tentativa reconcilia a reserva pelo
  //   ramo do settle; falha sem tentativa nenhuma LIBERA a reserva).
  const RESERVE = GEMMA_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS;
  const USAGE_6024 = { prompt_tokens: 5904, completion_tokens: 120, total_tokens: 6024 };

  const request = {
    auth: { uid: 'admin-1' },
    authProfile: { role: 'admin', active: true },
    data: { imageBase64: 'data:image/png;base64,QUJD', currentName: 'Caixa Safari' },
  };

  function fakeBudget() {
    return {
      reserveBudget: vi.fn(async () => ({ id: 'res-1', reservedTokens: RESERVE })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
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

  function truncatedFetch(usage?: unknown) {
    return vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"name": "Cai' }, finish_reason: 'length' }],
        ...(usage ? { usage } : {}),
      }),
    }));
  }

  function noUsageFetch(text: string = PRODUCT_JSON) {
    return vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }),
    }));
  }

  async function runHandler(gemmaClient: any, gemini: any, enabled = true) {
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled });
    const budget = fakeBudget();
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });
    const outcome = await handler(request).then(
      (res: any) => ({ res, err: null as any }),
      (err: any) => ({ res: null as any, err }),
    );
    return { budget, ...outcome };
  }

  it('M1 — Gemma nem chamado (flag desligada) × Gemini sucesso → reconcilia os tokens do Gemini (300, legado)', async () => {
    const gemmaFetch = gemmaOkFetch();
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaFetch });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub(), false);
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(gemmaFetch).not.toHaveBeenCalled();
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 300);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('M2 — Gemma nem chamado × Gemini falha com tentativa (uso desconhecido) → reconcilia a reserva (2000, legado)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_500', usageKnown: false },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini, false);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), RESERVE);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('M3 — Gemma nem chamado × Gemini falha fail-fast (sem tentativa) → LIBERA a reserva (legado)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiFailing(geminiErrorWith([], false));
    const { budget, err } = await runHandler(gemmaClient, gemini, false);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.releaseBudget).toHaveBeenCalledTimes(1);
    expect(budget.reconcileBudget).not.toHaveBeenCalled();
  });

  it('M4 — Gemma sucesso × uso conhecido (1020) × Gemini nem chamado → reconcilia 1020', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const gemini = geminiStub();
    const { budget, res, err } = await runHandler(gemmaClient, gemini);
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1020);
  });

  it('M5 — Gemma sucesso × uso desconhecido × Gemini nem chamado → reconcilia a reserva (2000, T1)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: noUsageFetch() });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), RESERVE);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('M6 — Gemma rejeitado (fora do contrato) × uso conhecido (1020) × Gemini sucesso (300) → reconcilia 1320', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('{"name": 123}') });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 1320);
  });

  it('M7 — Gemma falha (HTTP 500) × uso desconhecido × Gemini sucesso (300) → reconcilia reserva + 300 = 2300', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: httpErrorFetch(500) });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 2300);
  });

  it('M8 — Gemma rejeitado (truncada) × uso conhecido (6024) × Gemini sucesso (300) → reconcilia 6324', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const { budget, res, err } = await runHandler(gemmaClient, geminiStub());
    expect(err).toBeNull();
    expect(res.success).toBe(true);
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6324);
  });

  it('M9 — REPRODUÇÃO DO CODEX: Gemma truncada × uso conhecido (6024) × Gemini TAMBÉM falha → reconcilia 6024, não a reserva', async () => {
    // Nível provider: o erro relançado carrega o uso agregado em
    // error.tokens (mesmo formato de resp.tokens) e as attempts dos dois.
    const providerGemma = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const providerGemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_503', usageKnown: false },
    ]));
    const provider = createStoreVisionProvider({ geminiClient: providerGemini, gemmaClient: providerGemma, enabled: true });
    const perr = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 }).catch((e: any) => e);
    expect(perr.message).toBe('Gemini indisponível');
    expect(perr.providerAttempted).toBe(true);
    expect(perr.attempts).toHaveLength(2);
    expect(perr.tokens).toEqual({
      promptTokens: 5904,
      cachedContentTokens: 0,
      candidatesTokens: 120,
      reasoningTokens: 0,
      totalTokens: 6024,
    });

    // Nível handler: o settle reconcilia o uso faturado do Gemma.
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const gemini = geminiFailing(geminiErrorWith([
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_503', usageKnown: false },
    ]));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6024);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('M9b — Gemma truncada × uso conhecido (6024) × erro do Gemini SEM attempts → reconcilia 6024', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: truncatedFetch(USAGE_6024) });
    const gemini = geminiFailing(new Error('Gemini indisponível'));
    const { budget, err } = await runHandler(gemmaClient, gemini);
    expect(err.message).toBe('Gemini indisponível');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'res-1' }), 6024);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('M10 — Gemma rejeitado × uso conhecido (1020) × Gemini falha COM uso conhecido (250) → reconcilia 1270 (soma dos conhecidos)', async () => {
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch('{"name": 123}') });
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

  it('M11 — Gemma falha × uso desconhecido × Gemini falha COM uso conhecido (250) → reconcilia 2250 (reserva pela perna Gemma + conhecido do Gemini)', async () => {
    // Regressão da rodada 4b: a perna Gemma é idêntica à de M7 (chamada
    // falhada, HTTP 500, sem uso reportado) e vale a reserva nas duas
    // células — com a fórmula antiga do caminho de erro (só somar
    // conhecidos), esta célula reconciliava 250 e o teste falhava.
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

  it('M12 — Gemma falha × uso desconhecido × Gemini falha × uso desconhecido → reconcilia a reserva UMA vez (2000, não 4000)', async () => {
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

  it('M13 — Gemma sucesso × uso conhecido (1020) × reconcile de dentro do try LANÇA → o settle retenta com o mesmo uso real (1020), sem release', async () => {
    // Sonda P-E do revisor dobrada na bateria: o sucesso do Gemma já
    // faturou 1020 conhecidos; se o reconcileBudget de dentro do try
    // lança, o catch mantém o total apurado da resposta (resp.tokens)
    // como knownTokens e o settleFailedReservation retenta reconciliar
    // com o MESMO uso real — sem liberar a reserva e sem promover
    // `tokens` do erro do reconcile, que não é erro de provedor e não
    // carrega uso nenhum (nada de lixo entra no total).
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaOkFetch() });
    const provider = createStoreVisionProvider({ geminiClient: geminiStub(), gemmaClient, enabled: true });
    const budget = fakeBudget();
    budget.reconcileBudget = vi.fn()
      .mockRejectedValueOnce(new Error('falha transitória ao reconciliar'))
      .mockResolvedValue(undefined);
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    const err = await handler(request).catch((e: any) => e);
    expect(err.message).toBe('falha transitória ao reconciliar');
    expect(budget.reconcileBudget).toHaveBeenCalledTimes(2);
    expect(budget.reconcileBudget).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: 'res-1' }), 1020);
    expect(budget.reconcileBudget).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: 'res-1' }), 1020);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });
});

describe('createAiEnrichmentServices (fiação real, fetch global roteado)', () => {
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
            candidates: [{ content: { parts: [{ text: PRODUCT_JSON }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100, totalTokenCount: 300 },
          }),
        };
      }
      throw new Error(`URL inesperada: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return calls;
  }

  const adminStub = { firestore: () => null, storage: () => null };
  const request = {
    auth: { uid: 'admin-1' },
    authProfile: { role: 'admin', active: true },
    data: { imageBase64: 'data:image/png;base64,QUJD', currentName: 'Caixa Safari' },
  };

  it('com flag e credenciais do Gemma, a lojinha responde pelo Gemma sem tocar o Gemini', async () => {
    const calls = routeFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: PRODUCT_JSON }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
      }),
    }));

    const services = createAiEnrichmentServices(adminStub, 'gemini-key', {
      gemma: { apiToken: 'cf-token', accountId: 'acc-1', enabled: true },
    });
    const res = await services.handlers.enrichStoreProductWithAi(request);

    expect(res.success).toBe(true);
    expect(res.name).toBe('Caixa Milk Safari Luxo');
    expect(calls.some((u) => new URL(u).hostname === 'api.cloudflare.com')).toBe(true);
    expect(calls.some((u) => new URL(u).hostname === 'generativelanguage.googleapis.com')).toBe(false);
  });

  it('Gemma 500 na fábrica: a lojinha cai para o Gemini real e responde', async () => {
    const calls = routeFetch(async () => ({ ok: false, status: 500, text: async () => 'boom' }));

    const services = createAiEnrichmentServices(adminStub, 'gemini-key', {
      gemma: { apiToken: 'cf-token', accountId: 'acc-1', enabled: true },
    });
    const res = await services.handlers.enrichStoreProductWithAi(request);

    expect(res.success).toBe(true);
    expect(res.name).toBe('Caixa Milk Safari Luxo');
    expect(calls.some((u) => new URL(u).hostname === 'api.cloudflare.com')).toBe(true);
    expect(calls.some((u) => new URL(u).hostname === 'generativelanguage.googleapis.com')).toBe(true);
  });

  it('sem habilitar o Gemma, a fábrica mantém o caminho atual (só Gemini)', async () => {
    const calls = routeFetch(async () => { throw new Error('Gemma não deveria ser chamado'); });

    const services = createAiEnrichmentServices(adminStub, 'gemini-key', {});
    const res = await services.handlers.enrichStoreProductWithAi(request);

    expect(res.success).toBe(true);
    expect(calls.some((u) => new URL(u).hostname === 'api.cloudflare.com')).toBe(false);
    expect(calls.some((u) => new URL(u).hostname === 'generativelanguage.googleapis.com')).toBe(true);
  });
});

describe('STORE_PRODUCT_VISION_PROMPT — nome curto (regressão do salvamento)', () => {
  // Bug confirmado pelo Caio no dev em 2026-12-26: a IA gerou um nome com
  // mais de 200 caracteres; validateStoreProductPayload (e as Rules)
  // rejeitam nome acima de 200 e o produto não salvava. O prompt precisa
  // exigir nome curto na origem, com folga do teto de 200.
  it('exige nome comercial curto, com máximo de 60 caracteres', () => {
    expect(STORE_PRODUCT_VISION_PROMPT).toContain('máximo 60 caracteres');
    expect(STORE_PRODUCT_VISION_PROMPT).toMatch(/"name": "[^"]*60 caracteres/);
  });
});
