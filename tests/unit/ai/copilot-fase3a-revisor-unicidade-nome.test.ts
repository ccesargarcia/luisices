import { describe, expect, it, vi } from 'vitest';

// REVISOR INDEPENDENTE — classe nova do Codex: unicidade na seleção por
// nome completo no esclarecimento. Homônimos entre fontes NÃO podem ser
// selecionados pelo nome; só o número distingue.

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseCatalogFollowUp,
  serializeCatalogPlan,
  catalogPlanFromSerialized,
} = require('../../../functions/ai/dynamicCatalogQueries');

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

const catalogProducts = [
  { id: 'prod-ck', name: 'Caixa Kraft', unitPrice: 20, category: 'Embalagens', leadTimeDays: 3 },
  { id: 'prod-cb', name: 'Caixa Branca 20x20', unitPrice: 18, category: 'Embalagens', leadTimeDays: 5 },
];
const supplies = [
  { id: 'ins-ck', name: 'Caixa Kraft', category: 'Embalagens', unit: 'un', unitCost: 4, currentStock: 10 },
  { id: 'ins-pk', name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42 },
];
const pricingModels = [
  { id: 'mod-ck', productName: 'Caixa Kraft', category: 'papelaria_festa', suggestedUnitPrice: 30 },
];
const storeProducts = [
  { id: 'loja-ck', name: 'Caixa Kraft', price: 25, category: 'Embalagens', status: 'active', leadTimeDays: 3 },
  { id: 'loja-caneca', name: 'Caneca Personalizada', price: 32, category: 'Presentes', status: 'active', leadTimeDays: 4 },
];

const byTerm = (items: any[], term: string, fields: (i: any) => string) => {
  const t = String(term || '').toLowerCase();
  if (!t) return items;
  return items.filter((i) => fields(i).toLowerCase().includes(t));
};

function makeDeps() {
  const generateContent = vi.fn(async () => ({
    modelUsed: 'gemini-3.8-flash',
    attempts: [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 12 }],
    tokens: { totalTokens: 10, cachedContentTokens: 0 },
    data: { candidates: [{ content: { parts: [{ text: 'resposta do modelo' }] } }] },
  }));
  const budgetManager = {
    reserveBudget: vi.fn(async () => ({ reservedTokens: 2000 })),
    releaseBudget: vi.fn(async () => {}),
    reconcileBudget: vi.fn(async () => {}),
  };
  const repositories = { getCatalogKnowledge: vi.fn(async () => 'catálogo') };
  const toolsExecutor = {
    executeDailyBriefing: vi.fn(async () => ({})),
    executeFinancialSummary: vi.fn(async () => ({})),
    executeQueryOrdersView: vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false })),
    executeQueryDeliverySchedule: vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false })),
    executeQueryCustomers: vi.fn(async () => ({ customers: [], totalScoped: 0, totalFiltered: 0, hasMore: false })),
    executeGetCustomerHistory: vi.fn(async () => ({ customer: {}, orders: [], totalFound: 0, hasMore: false })),
    executeListProducts: vi.fn(async (args: any) => {
      const filtered = byTerm(catalogProducts, args?.searchTerm, (p) => `${p.name} ${p.category}`);
      return { success: true, totalCount: filtered.length, products: filtered };
    }),
    executeListSupplies: vi.fn(async (args: any) => {
      const filtered = byTerm(supplies, args?.searchTerm, (s) => `${s.name} ${s.category}`);
      return { success: true, totalCount: filtered.length, supplies: filtered };
    }),
    executeListPricingModels: vi.fn(async (args: any) => {
      const filtered = byTerm(pricingModels, args?.searchTerm, (m) => `${m.productName} ${m.category}`);
      return { success: true, totalCount: filtered.length, models: filtered };
    }),
    executeListStoreProducts: vi.fn(async (args: any) => {
      const filtered = byTerm(storeProducts, args?.searchTerm, (p) => `${p.name} ${p.category}`);
      return { success: true, totalCount: filtered.length, products: filtered };
    }),
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
  };
}

const ambiguousSeed = (candidates: any[], scope = 'auto') => catalogPlanFromSerialized(serializeCatalogPlan({
  kind: 'ambiguous', nameQuery: 'caixa kraft', candidates, scope,
} as any));

describe('Revisor: unicidade na seleção por nome (homônimos)', () => {
  it('parser: 3 homônimos (catálogo × insumo × modelo) — nome NÃO seleciona', () => {
    const seed = ambiguousSeed([
      { id: 'prod-ck', name: 'Caixa Kraft', source: 'catalog', price: 20 },
      { id: 'ins-ck', name: 'Caixa Kraft', source: 'supply', price: 4 },
      { id: 'mod-ck', name: 'Caixa Kraft', source: 'pricing_model', price: 30 },
    ]);
    const plan = parseCatalogFollowUp('Caixa Kraft', [], seed);
    expect(plan?.kind).not.toBe('item_by_id');
    expect(plan?.kind).toBe('item_lookup');
  });

  it('parser: homônimos lojinha × catálogo — nome NÃO seleciona', () => {
    const seed = ambiguousSeed([
      { id: 'prod-ck', name: 'Caixa Kraft', source: 'catalog', price: 20 },
      { id: 'loja-ck', name: 'Caixa Kraft', source: 'store', price: 25 },
    ]);
    const plan = parseCatalogFollowUp('caixa kraft', [], seed);
    expect(plan?.kind).toBe('item_lookup');
  });

  it('parser: homônimos com null no meio — nome NÃO seleciona nem desloca', () => {
    const seed = ambiguousSeed([
      { id: 'prod-ck', name: 'Caixa Kraft', source: 'catalog', price: 20 },
      null,
      { id: 'ins-ck', name: 'Caixa Kraft', source: 'supply', price: 4 },
    ] as any);
    const plan = parseCatalogFollowUp('Caixa Kraft', [], seed);
    expect(plan?.kind).toBe('item_lookup');
    // e o ordinal da terceira posição continua selecionando o insumo certo
    const byOrdinal = parseCatalogFollowUp('a terceira', [], seed);
    expect(byOrdinal).toMatchObject({ kind: 'item_by_id', itemId: 'ins-ck' });
  });

  it('parser: nome em caixa diferente (CAIXA KRAFT) com homônimos — NÃO seleciona', () => {
    const seed = ambiguousSeed([
      { id: 'prod-ck', name: 'Caixa Kraft', source: 'catalog', price: 20 },
      { id: 'ins-ck', name: 'Caixa Kraft', source: 'supply', price: 4 },
    ]);
    const plan = parseCatalogFollowUp('CAIXA KRAFT', [], seed);
    expect(plan?.kind).toBe('item_lookup');
  });

  it('parser: nome parcial com homônimos — NÃO seleciona ninguém', () => {
    const seed = ambiguousSeed([
      { id: 'prod-ck', name: 'Caixa Kraft', source: 'catalog', price: 20 },
      { id: 'ins-ck', name: 'Caixa Kraft', source: 'supply', price: 4 },
      { id: 'prod-cb', name: 'Caixa Branca 20x20', source: 'catalog', price: 18 },
    ]);
    const plan = parseCatalogFollowUp('caixa', [], seed);
    expect(plan?.kind).not.toBe('item_by_id');
  });

  it('parser: guarda — nome único entre nomes diferentes continua selecionando direto', () => {
    const seed = ambiguousSeed([
      { id: 'prod-ck', name: 'Caixa Kraft', source: 'catalog', price: 20 },
      { id: 'prod-cb', name: 'Caixa Branca 20x20', source: 'catalog', price: 18 },
    ]);
    const plan = parseCatalogFollowUp('Caixa Branca 20x20', [], seed);
    expect(plan).toMatchObject({ kind: 'item_by_id', itemId: 'prod-cb' });
  });

  it('handler: esclarecimento → nome homônimo → re-esclarecimento → ordinal acerta o preço, sem Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);

    const first = await handler(adminRequest('quanto custa caixa kraft?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(generateContent).not.toHaveBeenCalled();

    const second = await handler(adminRequest('Caixa Kraft', {
      history: [
        { role: 'user', text: 'quanto custa caixa kraft?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    // NÃO pode responder preço: tem que pedir o número de novo
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(second.reply).not.toContain('resposta do modelo');
    expect(generateContent).not.toHaveBeenCalled();

    // repetir o nome continua sem selecionar (sem loop silencioso p/ preço)
    const third = await handler(adminRequest('Caixa Kraft', {
      history: [
        { role: 'user', text: 'quanto custa caixa kraft?' },
        { role: 'assistant', text: first.reply },
        { role: 'user', text: 'Caixa Kraft' },
        { role: 'assistant', text: second.reply },
      ],
      context: { screen: 'products', references: second.references },
    }));
    expect(third).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(generateContent).not.toHaveBeenCalled();

    // o número, enfim, distingue: a primeira opção do esclarecimento
    const fourth = await handler(adminRequest('a primeira', {
      history: [
        { role: 'user', text: 'quanto custa caixa kraft?' },
        { role: 'assistant', text: first.reply },
        { role: 'user', text: 'Caixa Kraft' },
        { role: 'assistant', text: second.reply },
      ],
      context: { screen: 'products', references: second.references },
    }));
    expect(fourth).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(fourth.reply).toContain('Caixa Kraft');
    // a primeira opção exibida é o produto do catálogo (R$ 20,00)
    expect(second.reply.indexOf('20,00')).toBeGreaterThan(-1);
    expect(fourth.reply).toContain('20,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});
