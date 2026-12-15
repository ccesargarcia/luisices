import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler, needsCatalogContext } = require('../../../functions/ai/handlers');
const { AiDataRepositories } = require('../../../functions/ai/repositories');
const { GeminiClient } = require('../../../functions/ai/geminiClient');
const { calculateTokenCost } = require('../../../functions/ai/usage');
const { MODEL_CONFIG, isSupportedGeminiModel } = require('../../../functions/ai/config');

const request = (message: string) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message },
});

describe('Copiloto fase 1: modelos e preços', () => {
  it('mantém somente Flash 3.x utilizável, sem Lite nem pré-3', () => {
    expect(MODEL_CONFIG.PRIMARY_CHAT_MODEL).toBe('gemini-3.8-flash');
    expect(MODEL_CONFIG.FALLBACK_CHAT_MODELS).toEqual(['gemini-3.6-flash']);
    expect(isSupportedGeminiModel('gemini-3.8-flash')).toBe(true);
    expect(isSupportedGeminiModel('gemini-3.5-flash-lite')).toBe(false);
    expect(isSupportedGeminiModel('gemini-2.5-flash')).toBe(false);
  });

  it('aplica virada de preço em 2027 e tarifa menor só aos tokens em cache', () => {
    expect(calculateTokenCost('gemini-3.8-flash', 1_000_000, 0, 0, 0, new Date('2026-12-31T23:59:59Z'))).toBeCloseTo(0.75);
    expect(calculateTokenCost('gemini-3.8-flash', 1_000_000, 0, 0, 0, new Date('2027-01-01T00:00:00Z'))).toBeCloseTo(1.5);
    expect(calculateTokenCost('gemini-3.8-flash', 1_000_000, 0, 0, 400_000, new Date('2027-01-01T00:00:00Z'))).toBeCloseTo(0.96);
  });

  it('captura cachedContentTokenCount e rejeita Flash-Lite antes da rede', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 110 },
      }),
    }));
    const client = new GeminiClient({ apiKey: 'test-key', primaryModel: 'gemini-3.8-flash', fallbackModels: ['gemini-3.6-flash'], fetchFn });
    const result = await client.generateContent({ contents: [] });
    expect(result.tokens.cachedContentTokens).toBe(40);
    expect(result.attempts[0].cachedContentTokens).toBe(40);

    const liteFetch = vi.fn();
    const liteClient = new GeminiClient({ apiKey: 'test-key', primaryModel: 'gemini-3.5-flash-lite', fallbackModels: [], fetchFn: liteFetch });
    await expect(liteClient.generateContent({ contents: [] })).rejects.toThrow('sem Flash-Lite');
    expect(liteFetch).not.toHaveBeenCalled();
  });
});

describe('Copiloto fase 1: catálogo sob demanda', () => {
  it('só pede catálogo para preço/produto/insumo/pedido novo', () => {
    expect(needsCatalogContext('resumo financeiro do mês')).toBe(false);
    expect(needsCatalogContext('pedidos atrasados')).toBe(false);
    expect(needsCatalogContext('simular preço de uma caixa')).toBe(true);
    expect(needsCatalogContext('quais insumos estão acabando?')).toBe(true);
    expect(needsCatalogContext('criar novo pedido para Maria')).toBe(true);
    expect(needsCatalogContext('Quais são os preços das caixas?')).toBe(true);
    expect(needsCatalogContext('Quanto custa a caixa explosão?')).toBe(true);
  });

  it('não carrega catálogo em consulta financeira', async () => {
    const repositories = { getCatalogKnowledge: vi.fn(async () => 'catálogo') };
    const generateContent = vi.fn(async () => ({
      modelUsed: 'gemini-3.8-flash',
      attempts: [],
      tokens: { totalTokens: 10, cachedContentTokens: 0 },
      data: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] },
    }));
    const handler = createAiAgentChatHandler({ repositories, toolsExecutor: {}, geminiClient: { generateContent } });
    const result = await handler(request('detalha o financeiro por categoria'));
    expect(repositories.getCatalogKnowledge).not.toHaveBeenCalled();
    expect(result).toMatchObject({ catalogLoaded: false, cachedContentTokens: 0 });
  });

  it('reserva orçamento e carrega catálogo em paralelo quando necessário', async () => {
    let resolveBudget!: (value: any) => void;
    let resolveCatalog!: (value: string) => void;
    const budgetManager = {
      reserveBudget: vi.fn(() => new Promise((resolve) => { resolveBudget = resolve; })),
      releaseBudget: vi.fn(),
      reconcileBudget: vi.fn(),
    };
    const repositories = {
      getCatalogKnowledge: vi.fn(() => new Promise<string>((resolve) => { resolveCatalog = resolve; })),
    };
    const payloads: any[] = [];
    const generateContent = vi.fn(async (payload: any) => {
      payloads.push(payload);
      return {
        modelUsed: 'gemini-3.8-flash',
        attempts: [],
        tokens: { totalTokens: 10, cachedContentTokens: 3 },
        data: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] },
      };
    });
    const handler = createAiAgentChatHandler({ repositories, toolsExecutor: {}, geminiClient: { generateContent }, budgetManager });
    const pending = handler(request('simular preço de uma caixa'));
    await vi.waitFor(() => {
      expect(budgetManager.reserveBudget).toHaveBeenCalledTimes(1);
      expect(repositories.getCatalogKnowledge).toHaveBeenCalledTimes(1);
    });
    resolveCatalog('Produto sintético');
    resolveBudget({ reservedTokens: 2000 });
    const result = await pending;
    expect(result).toMatchObject({ catalogLoaded: true, cachedContentTokens: 3 });
    expect(payloads[0].system_instruction.parts[0].text).not.toContain('Produto sintético');
    expect(payloads[0].contents.at(-1).parts.map((part: any) => part.text).join('\n')).toContain('Produto sintético');
  });
});

describe('Copiloto fase 1: cache simples por escopo', () => {
  it('cacheia catálogo por uid/permissões, expira e invalida sem cruzar escopos', async () => {
    const db = {};
    const repos = new AiDataRepositories(db);
    let productReads = 0;
    const supplyReads: string[] = [];
    repos.getStoreProducts = async () => {
      productReads += 1;
      return [{ name: `Produto ${productReads}`, category: 'Teste', price: 10 }];
    };
    repos.getSupplies = async (scope: any) => {
      supplyReads.push(scope.uid);
      return [{ name: `Insumo ${scope.uid}`, category: 'Teste', unitCost: 2, unit: 'un' }];
    };
    const admin = { uid: 'admin-1', role: 'admin', isAdmin: true, canViewPricing: true };
    const employee = { uid: 'employee-1', role: 'funcionario', isAdmin: false, isEmployee: true, canViewPricing: false };

    const firstAdmin = await repos.getCatalogKnowledge(admin);
    expect(await repos.getCatalogKnowledge(admin)).toBe(firstAdmin);
    const employeeCatalog = await repos.getCatalogKnowledge(employee);
    expect(employeeCatalog).toContain('Insumo employee-1');
    expect(employeeCatalog).not.toContain('Insumo admin-1');
    expect(productReads).toBe(2);
    expect(supplyReads).toEqual(['admin-1', 'employee-1']);

    // Entrypoints criam um repositório por requisição: mesmo db, mesmo cache.
    const nextRequestRepos = new AiDataRepositories(db);
    nextRequestRepos.getStoreProducts = repos.getStoreProducts;
    nextRequestRepos.getSupplies = repos.getSupplies;
    expect(await nextRequestRepos.getCatalogKnowledge(admin)).toBe(firstAdmin);
    expect(productReads).toBe(2);

    repos.clearCopilotCaches(admin);
    await repos.getCatalogKnowledge(admin);
    expect(productReads).toBe(3);
    for (const entry of repos.catalogKnowledgeCache.values()) entry.expiresAt = Date.now() - 1;
    await repos.getCatalogKnowledge(admin);
    expect(productReads).toBe(4);
  });

  it('cacheia pricingSettings por escopo com cópia defensiva e não lê para funcionário', async () => {
    let reads = 0;
    const db = {
      doc: () => ({
        get: async () => {
          reads += 1;
          return { exists: true, data: () => ({ defaultProfitMarginPercent: 20, nested: { value: reads } }) };
        },
      }),
    };
    const repos = new AiDataRepositories(db);
    const scope = { uid: 'owner-1', role: 'admin', isAdmin: true, canViewPricing: true };
    const first = await repos.getPricingSettings(scope);
    first.nested.value = 999;
    expect((await repos.getPricingSettings(scope)).nested.value).toBe(1);
    expect(reads).toBe(1);
    await expect(repos.getPricingSettings({ uid: 'employee-1', role: 'funcionario', isEmployee: true })).resolves.toBeNull();
    expect(reads).toBe(1);
  });
});

describe('Copiloto fase 1: frontend sem espera artificial', () => {
  it('remove cooldown e etapas fictícias, mantendo status honesto', () => {
    const source = readFileSync(new URL('../../../src/app/components/AiCopilotSheet.tsx', import.meta.url), 'utf8');
    expect(source).not.toContain('cooldownSeconds');
    expect(source).not.toContain('PROGRESS_STEPS');
    expect(source).toContain('Consultando o Copiloto');
    expect(source).toContain('backend ainda não transmite a etapa real');
  });
});
