/**
 * REVISOR INDEPENDENTE — bateria adversarial sobre a frente Gemma 4 na lojinha.
 * Cada teste afirma o comportamento exigido pelas premissas do desenho
 * aprovado; teste vermelho aqui é prova de achado, não ruído.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

const { GemmaVisionClient } = require('../../../functions/ai/gemmaClient');
const { createStoreVisionProvider } = require('../../../functions/ai/storeVisionProvider');
const { createEnrichStoreProductHandler } = require('../../../functions/ai/handlers');
const { createAiEnrichmentServices } = require('../../../functions/ai/enrichmentServices');
const { isGemmaStoreVisionFlagOn } = require('../../../functions/ai/config');

const FULL_JSON = JSON.stringify({
  name: 'Caixa Milk Safari Luxo',
  category: 'Papelaria de Festa',
  description: 'Caixa em papel offset 240g.',
  leadTimeDays: 7,
  badge: 'Destaque',
  suggestedTags: ['Safari'],
});

function gemmaFetchReturning(text: string, extra: Record<string, unknown> = {}) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
      ...extra,
    }),
  }));
}

function geminiOk() {
  return {
    data: { candidates: [{ content: { parts: [{ text: FULL_JSON }] }, finishReason: 'STOP' }] },
    modelUsed: 'gemini-3.8-flash',
    durationMs: 10,
    tokens: { promptTokens: 200, cachedContentTokens: 0, candidatesTokens: 100, reasoningTokens: 0, totalTokens: 300 },
    attempts: [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 10, usageKnown: true }],
    finishReason: 'STOP',
    isTruncated: false,
  };
}

function providerWithGemmaText(text: string, extra?: Record<string, unknown>) {
  const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: gemmaFetchReturning(text, extra) });
  const gemini = { generateContent: vi.fn(async () => geminiOk()) };
  const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
  return { provider, gemini };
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

describe('REVISOR — contrato do STORE_PRODUCT_VISION_PROMPT como gatilho de fallback (premissa 2)', () => {
  it('Gemma devolve {} (objeto parseável, ZERO campos do contrato): deve cair no Gemini', async () => {
    const { provider, gemini } = providerWithGemmaText('{}');
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('Gemma devolve JSON parcial (só name): deve cair no Gemini', async () => {
    const { provider, gemini } = providerWithGemmaText(JSON.stringify({ name: 'Caixa X' }));
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('Gemma devolve campos com tipos errados (leadTimeDays string, suggestedTags string): deve cair no Gemini', async () => {
    const wrong = JSON.stringify({
      name: 'Caixa X', category: 'Festa', description: 'Desc',
      leadTimeDays: 'sete', badge: 'Destaque', suggestedTags: 'Safari',
    });
    const { provider, gemini } = providerWithGemmaText(wrong);
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('Gemma devolve name numérico: o handler NÃO pode entregar name como número ao formulário', async () => {
    const wrong = JSON.stringify({
      name: 123, category: 'Festa', description: 'Desc',
      leadTimeDays: 7, badge: 'Destaque', suggestedTags: ['Safari'],
    });
    const { provider, gemini } = providerWithGemmaText(wrong);
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'r', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });
    const res = await handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD', currentName: 'Atual' },
    });
    // Ou caiu no Gemini (name string do FULL_JSON), ou o handler sanitizou.
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(typeof res.name).toBe('string');
  });

  it('JSON completo com campo EXTRA além do contrato: aceita o Gemma (superset não é violação)', async () => {
    const extra = JSON.stringify({ ...JSON.parse(FULL_JSON), extraField: 'ok' });
    const { provider, gemini } = providerWithGemmaText(extra);
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).not.toHaveBeenCalled();
    expect(res.modelUsed).toBe('@cf/google/gemma-4-26b-a4b-it');
  });
});

describe('REVISOR — formatos de resposta do Gemma (matriz de fallback)', () => {
  it.each([
    ['array no lugar de objeto', '[{"name":"x"}]'],
    ['prosa antes do JSON', 'Claro! Aqui está o cadastro:\n' + FULL_JSON],
    ['prosa depois do JSON', FULL_JSON + '\nEspero ter ajudado!'],
    ['cerca com espaços/quebra antes', ' \n```json\n' + FULL_JSON + '\n```'],
  ])('%s: cai no Gemini', async (_label, text) => {
    const { provider, gemini } = providerWithGemmaText(text);
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('HTTP 200 com corpo não-JSON (resp.json lança): cai no Gemini com attempt invalid_api_json', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token < in JSON'); },
    }));
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });
    const gemini = { generateContent: vi.fn(async () => geminiOk()) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'invalid_api_json' });
  });

  it('HTTP 200 com JSON sem choices (formato nativo/inesperado): cai no Gemini', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, result: { response: FULL_JSON } }),
    }));
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });
    const gemini = { generateContent: vi.fn(async () => geminiOk()) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
    expect(res.attempts[0].status).toBe('empty_response');
  });

  it('content como array de partes (formato multimodal de resposta): cai no Gemini, não quebra', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: [{ type: 'text', text: FULL_JSON }] }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    }));
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });
    const gemini = { generateContent: vi.fn(async () => geminiOk()) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('finish_reason=length com JSON COMPLETO e parseável: cai no Gemini (conservador, sem entregar truncado)', async () => {
    const { provider, gemini } = providerWithGemmaText(FULL_JSON, {
      choices: [{ message: { content: FULL_JSON }, finish_reason: 'length' }],
    });
    const res = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(res.modelUsed).toBe('gemini-3.8-flash');
  });

  it('payload sem imagem (extract null): delega ao Gemini com as options ORIGINAIS intocadas', async () => {
    const { provider, gemini } = providerWithGemmaText(FULL_JSON);
    const textOnly = { contents: [{ role: 'user', parts: [{ text: 'só texto' }] }] };
    await provider.generateContent(textOnly, { totalTimeoutMs: 60000 });
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
    expect(gemini.generateContent.mock.calls[0][1]).toEqual({ totalTimeoutMs: 60000 });
  });
});

describe('REVISOR — janela de tempo (premissa 3)', () => {
  it('Gemma consome quase toda a janela: o Gemini recebe o piso de 1000ms, nunca valor negativo', async () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const gemmaStub = {
        isConfigured: () => true,
        generateVisionText: vi.fn(async () => {
          now += 59_500;
          const e: any = new Error('lento demais');
          e.attempts = [{ model: '@cf/google/gemma-4-26b-a4b-it', provider: 'cloudflare-workers-ai', status: 'timeout', durationMs: 59_500, usageKnown: false }];
          throw e;
        }),
      };
      const gemini = { generateContent: vi.fn(async () => geminiOk()) };
      const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient: gemmaStub, enabled: true });

      await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 });
      expect(gemini.generateContent.mock.calls[0][1].totalTimeoutMs).toBe(1000);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('REVISOR — falha dupla e orçamento (premissa 6)', () => {
  it('erro do Gemini SEM attempts próprios: a falha final preserva o attempt do Gemma e providerAttempted', async () => {
    const gemmaClient = new GemmaVisionClient({
      apiToken: 't', accountId: 'a',
      fetchFn: vi.fn(async () => ({ ok: false, status: 500, text: async () => 'boom' })),
    });
    const bareGeminiError = new Error('circuit aberto');
    const gemini = { generateContent: vi.fn(async () => { throw bareGeminiError; }) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });

    const err = await provider.generateContent(PAYLOAD, { totalTimeoutMs: 60000 }).catch((e) => e);
    expect(err.providerAttempted).toBe(true);
    expect(err.attempts).toHaveLength(1);
    expect(err.attempts[0].provider).toBe('cloudflare-workers-ai');
  });

  it('falha dupla via handler: settle reconcilia a reserva (2000), NÃO libera — custo conservador', async () => {
    const gemmaClient = new GemmaVisionClient({
      apiToken: 't', accountId: 'a',
      fetchFn: vi.fn(async () => ({ ok: false, status: 429, text: async () => 'cota' })),
    });
    const geminiErr: any = new Error('Gemini caiu');
    geminiErr.attempts = [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_500', durationMs: 5, usageKnown: false }];
    geminiErr.providerAttempted = true;
    const gemini = { generateContent: vi.fn(async () => { throw geminiErr; }) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'r', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    await expect(handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD' },
    })).rejects.toThrow('Gemini caiu');
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'r' }), 2000);
    expect(budget.releaseBudget).not.toHaveBeenCalled();
  });

  it('flag DESLIGADA + erro fail-fast do Gemini (attempts vazios, providerAttempted=false): settle LIBERA a reserva, igual ao atual', async () => {
    const geminiErr: any = new Error('Copiloto temporariamente indisponível');
    geminiErr.attempts = [];
    geminiErr.providerAttempted = false;
    const gemini = { generateContent: vi.fn(async () => { throw geminiErr; }) };
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn: vi.fn() });
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: false });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'r', reservedTokens: 2000 })),
      reconcileBudget: vi.fn(async () => {}),
      releaseBudget: vi.fn(async () => {}),
    };
    const handler = createEnrichStoreProductHandler({ geminiClient: provider, db: null, budgetManager: budget });

    await expect(handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { imageBase64: 'data:image/png;base64,QUJD' },
    })).rejects.toThrow('Copiloto temporariamente indisponível');
    expect(budget.releaseBudget).toHaveBeenCalledTimes(1);
    expect(budget.reconcileBudget).not.toHaveBeenCalled();
  });

  it('Gemma responde SEM usage: tokens reconciliados = reserva de 2000 (decisão T1: sucesso sem uso conhecido reconcilia a reserva, não zero)', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: FULL_JSON }, finish_reason: 'stop' }] }),
    }));
    const gemmaClient = new GemmaVisionClient({ apiToken: 't', accountId: 'a', fetchFn });
    const gemini = { generateContent: vi.fn(async () => geminiOk()) };
    const provider = createStoreVisionProvider({ geminiClient: gemini, gemmaClient, enabled: true });
    const budget = {
      reserveBudget: vi.fn(async () => ({ id: 'r', reservedTokens: 2000 })),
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
    expect(budget.reconcileBudget).toHaveBeenCalledWith(expect.objectContaining({ id: 'r' }), 2000);
  });
});

describe('REVISOR — flag e secret (premissas 4 e 5)', () => {
  it.each([
    ['true', true], [' TRUE ', true], ['1', true],
    ['yes', false], ['on', false], ['', false], ['false', false],
  ])('isGemmaStoreVisionFlagOn(%j) === %s', (raw, expected) => {
    expect(isGemmaStoreVisionFlagOn({ GEMMA_VISION_STORE_ENABLED: raw } as NodeJS.ProcessEnv)).toBe(expected);
  });

  // A forma do objeto depende de GCLOUD_PROJECT na CARGA do módulo; o
  // registro de módulos do vitest não reavalia o CJS de forma confiável,
  // então a prova roda em node puro, processo filho, um por projeto.
  function secretNameInProject(project: string) {
    const { execFileSync } = require('node:child_process');
    const path = require('node:path');
    return execFileSync(process.execPath, ['-e',
      "const s=require('./common/secrets'); process.stdout.write(String(s.CLOUDFLARE_WORKERS_AI_TOKEN.name))",
    ], {
      cwd: path.resolve(__dirname, '../../../functions'),
      env: { ...process.env, GCLOUD_PROJECT: project },
    }).toString();
  }

  it('secret: em PRODUÇÃO (papelaria-dashboard) o objeto NÃO tem name (não entra no array de secrets da callable)', () => {
    expect(secretNameInProject('papelaria-dashboard')).toBe('undefined');
  });

  it('secret: em DEV (luisices-dev) o objeto é defineSecret de verdade (name presente)', () => {
    expect(secretNameInProject('luisices-dev')).toBe('CLOUDFLARE_WORKERS_AI_TOKEN');
  });
});

describe('REVISOR — escopo: galeria NÃO pode tocar o Gemma (premissa 7)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fábrica com Gemma ativo: a GALERIA responde pelo Gemini e nunca chama api.cloudflare.com', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url);
      calls.push(u);
      if (new URL(u).hostname === 'api.cloudflare.com') {
        return {
          ok: true, status: 200,
          json: async () => ({
            choices: [{ message: { content: FULL_JSON }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      }
      if (new URL(u).hostname === 'generativelanguage.googleapis.com') {
        return {
          ok: true, status: 200,
          json: async () => ({
            candidates: [{
              content: { parts: [{ text: JSON.stringify({
                titleSuggested: 'Título Gemini', aiDescription: 'Descrição Gemini',
                productType: 'Caixinha', colors: ['Rosa'], suggestedTags: ['festa'],
              }) }] },
              finishReason: 'STOP',
            }],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100, totalTokenCount: 300 },
          }),
        };
      }
      throw new Error(`URL inesperada: ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const galleryItem = { userId: 'admin-1', imagePath: 'users/admin-1/gallery/foto.png', title: 'Foto' };
    const fakeDb = {
      doc: (path: string) => ({
        __path: path,
        get: async () => (path.startsWith('gallery/')
          ? { exists: true, data: () => galleryItem }
          : { exists: false, data: () => undefined }),
        update: async () => {},
        set: async () => {},
      }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        get: async (ref: { __path: string }) => (ref.__path.startsWith('ai_budget_reservations/')
          ? { exists: true, data: () => ({ status: 'RESERVED' }) }
          : { exists: false, data: () => undefined }),
        set: () => {},
        update: () => {},
      }),
    };
    const fakeStorage = {
      bucket: () => ({
        file: () => ({
          getMetadata: async () => [{ contentType: 'image/png', size: 4 }],
          download: async () => [Buffer.from('QUJD', 'base64')],
        }),
      }),
    };

    const services = createAiEnrichmentServices(
      { firestore: () => fakeDb, storage: () => fakeStorage },
      'gemini-key',
      { gemma: { apiToken: 'cf-token', accountId: 'acc-1', enabled: true } },
    );
    const res = await services.handlers.enrichGalleryItemWithAi({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: { itemId: 'item-1' },
    });

    expect(res.success).toBe(true);
    expect(res.aiDescription).toBe('Descrição Gemini');
    expect(calls.some((u) => new URL(u).hostname === 'generativelanguage.googleapis.com')).toBe(true);
    expect(calls.some((u) => new URL(u).hostname === 'api.cloudflare.com')).toBe(false);
  });
});
