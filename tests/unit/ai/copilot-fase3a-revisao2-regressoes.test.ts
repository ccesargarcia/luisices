/**
 * REGRESSÕES DA REVISÃO INTERNA — SEGUNDA PASSADA (PR #377, fase 3A).
 *
 * Arquivo nascido como as variações do revisor independente sobre os
 * 11 achados da primeira revisão interna: mesmos mecanismos,
 * frases/nomes/posições/perfis diferentes, para caçar regressão ou
 * meia-correção. A segunda passada confirmou os 11 corrigidos e
 * achou 1 resíduo novo (P3: formas naturais de seleção ordinal —
 * "quero a segunda opção", "opção 2" — caíam no Gemini), corrigido
 * junto de 3 melhorias preventivas aprovadas (completude uniforme de
 * truncamento em modelos/lojinha, guarda de paginação além do fim e
 * constantes de teto compartilhadas). Incorporado à suíte permanente
 * de regressões da revisão interna, ao lado de
 * copilot-fase3a-auditoria-revisor.test.ts — nenhum teste pode ser
 * apagado sem reabrir o achado correspondente.
 */
import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseCatalogQuery,
  parseCatalogFollowUp,
  formatSearchList,
  formatStoreList,
} = require('../../../functions/ai/dynamicCatalogQueries');
const { AiToolsExecutor } = require('../../../functions/ai/tools');
const { AiDataRepositories } = require('../../../functions/ai/repositories');

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});
const employeeRequest = (message: string, permissions: any, extra: any = {}) => ({
  auth: { uid: 'func-1' },
  authProfile: { role: 'funcionario', active: true, permissions: { aiCopilot: true, ...permissions } },
  data: { message, ...extra },
});
const ownerRequest = (message: string, permissions: any, extra: any = {}) => ({
  auth: { uid: 'dono-1' },
  authProfile: { role: 'user', active: true, permissions },
  data: { message, ...extra },
});

const catalogProducts = [
  { id: 'prod-caixa-kraft', name: 'Caixa Kraft 15x15', unitPrice: 12.5, category: 'Embalagens', leadTimeDays: 3 },
  { id: 'prod-caixa-branca', name: 'Caixa Branca 20x20', unitPrice: 18, category: 'Embalagens', leadTimeDays: 5 },
  { id: 'prod-caixa-barra', name: 'Caixa 15/15', unitPrice: 9.9, category: 'Embalagens', leadTimeDays: 3 },
  { id: 'prod-papel-ponto', name: 'Papel 0.5mm', unitPrice: 2.75, category: 'Papéis', leadTimeDays: 2 },
];
const supplies = [
  { id: 'ins-papel-kraft', name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42 },
  { id: 'ins-papel-couche', name: 'Papel Couché 250g', category: 'Papéis', unit: 'un', unitCost: 1.2, currentStock: 300 },
];
const pricingModels = [
  { id: 'mod-caixa', productName: 'Caixa Personalizada', category: 'papelaria_festa', suggestedUnitPrice: 22 },
];
const storeProducts = [
  { id: 'loja-caixa-kraft', name: 'Caixa Kraft 15x15', price: 15.9, category: 'Embalagens', status: 'active', leadTimeDays: 3 },
  { id: 'loja-caneca', name: 'Caneca Personalizada', price: 32, category: 'Presentes', status: 'active', leadTimeDays: 4 },
];

const byTerm = (items: any[], term: string, fields: (i: any) => string) => {
  const t = String(term || '').toLowerCase();
  if (!t) return items;
  return items.filter((i) => fields(i).toLowerCase().includes(t));
};

function makeDeps(overrides: any = {}, fixtures: any = {}) {
  const products = fixtures.products || catalogProducts;
  const store = fixtures.store || storeProducts;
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
      const filtered = byTerm(products, args?.searchTerm, (p) => `${p.name} ${p.category}`);
      const limit = Math.min(100, Math.max(1, Number(args?.limit) || 50));
      return { success: true, totalCount: filtered.length, products: filtered.slice(0, limit) };
    }),
    executeListSupplies: vi.fn(async (args: any) => {
      const filtered = byTerm(supplies, args?.searchTerm, (s) => `${s.name} ${s.category}`);
      const limit = Math.min(100, Math.max(1, Number(args?.limit) || 50));
      return { success: true, totalCount: filtered.length, supplies: filtered.slice(0, limit) };
    }),
    executeListPricingModels: vi.fn(async (args: any) => {
      const filtered = byTerm(pricingModels, args?.searchTerm, (m) => `${m.productName} ${m.category}`);
      return { success: true, totalCount: filtered.length, models: filtered };
    }),
    executeListStoreProducts: vi.fn(async (args: any) => {
      const filtered = byTerm(store, args?.searchTerm, (p) => `${p.name} ${p.category}`);
      const limit = Math.min(50, Math.max(1, Number(args?.limit) || 20));
      return { success: true, totalCount: filtered.length, products: filtered.slice(0, limit) };
    }),
    ...overrides,
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
    toolsExecutor,
  };
}

// Executor + repositórios REAIS sobre um Firestore falso que respeita
// limit() e where() com operador (== e !=).
function makeRealDeps(collections: Record<string, any[]>) {
  const fakeDb = {
    collection: (name: string) => {
      const docs = collections[name] || [];
      const applyWhere = (list: any[], field: string, op: string, value: any) => list.filter((d) => {
        const v = d.data()[field];
        return op === '!=' ? v !== value : v === value;
      });
      return {
        limit: (n: number) => ({ get: async () => ({ docs: docs.slice(0, n) }) }),
        where: (field: string, op: string, value: any) => ({
          limit: (n: number) => ({ get: async () => ({ docs: applyWhere(docs, field, op, value).slice(0, n) }) }),
          get: async () => ({ docs: applyWhere(docs, field, op, value) }),
        }),
        get: async () => ({ docs }),
      };
    },
  };
  const repos: any = new AiDataRepositories(fakeDb);
  const realExecutor: any = new AiToolsExecutor(repos);
  realExecutor.executeDailyBriefing = vi.fn(async () => ({}));
  realExecutor.executeFinancialSummary = vi.fn(async () => ({}));
  realExecutor.executeQueryOrdersView = vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false }));
  realExecutor.executeQueryDeliverySchedule = vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false }));
  realExecutor.executeQueryCustomers = vi.fn(async () => ({ customers: [], totalScoped: 0, totalFiltered: 0, hasMore: false }));
  realExecutor.executeGetCustomerHistory = vi.fn(async () => ({ customer: {}, orders: [], totalFound: 0, hasMore: false }));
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
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor: realExecutor },
    generateContent,
  };
}

const doc = (id: string, data: any) => ({ id, data: () => data });
const supplyFiller = (prefix: string, i: number, userId = 'dono-1') => doc(`${prefix}-${i}`, {
  name: `Insumo Genérico ${prefix} ${i}`, category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 1, active: true, userId,
});

// ---------------------------------------------------------------------------
// A) TRUNCAMENTO DE INSUMOS — variações com executor REAL.
// ---------------------------------------------------------------------------
describe('revisor2: truncamento de insumos, variações', () => {
  it('A1 admin: nome EXATO do item fora da janela não vira "não encontrei" confiante', async () => {
    const docs = [
      ...Array.from({ length: 97 }, (_, i) => supplyFiller('adm', i)),
      doc('ins-kraft-180', { name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42, active: true, userId: 'dono-1' }),
      doc('ins-inativo-1', { name: 'Cola Inativa', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'dono-1' }),
      doc('ins-inativo-2', { name: 'Fita Inativa', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'dono-1' }),
      // Doc 101: fora da janela de 100 do admin.
      doc('ins-kraft-250', { name: 'Papel Kraft 250g', category: 'Papéis', unit: 'm', unitCost: 4.2, currentStock: 10, active: true, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: docs, products: [], pricingRecipes: [], storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa o papel kraft 250g?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('A2 proprietário: match único na amostra com homônimo ativo fora da janela de 50 vira refinamento', async () => {
    const docs = [
      ...Array.from({ length: 48 }, (_, i) => supplyFiller('own', i)),
      doc('ins-own-inativo', { name: 'Insumo Próprio Inativo', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'dono-1' }),
      doc('ins-couche-250', { name: 'Papel Couché 250g', category: 'Papéis', unit: 'un', unitCost: 1.2, currentStock: 300, active: true, userId: 'dono-1' }),
      // 51º doc do dono (where userId + limit 50): fora da janela.
      doc('ins-couche-300', { name: 'Papel Couché 300g', category: 'Papéis', unit: 'un', unitCost: 1.6, currentStock: 120, active: true, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: docs, products: [], pricingRecipes: [], storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(
      ownerRequest('quanto custa papel couché?', { pricing: { view: true } }),
    );
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('1,20');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('A3 funcionário com pricing.view: janela privilegiada saturada por inativos de outro dono não aceita match único', async () => {
    const docs = [
      ...Array.from({ length: 96 }, (_, i) => supplyFiller('staff', i, i % 2 ? 'dono-1' : 'outro-1')),
      doc('ins-fita-10', { name: 'Fita Cetim 10mm', category: 'Fitas', unit: 'm', unitCost: 0.9, currentStock: 80, active: true, userId: 'dono-1' }),
      doc('ins-inat-a', { name: 'Inativo A', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'outro-1' }),
      doc('ins-inat-b', { name: 'Inativo B', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'outro-1' }),
      doc('ins-inat-c', { name: 'Inativo C', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'outro-1' }),
      // Doc 101: fora da janela privilegiada de 100.
      doc('ins-fita-20', { name: 'Fita Cetim 20mm', category: 'Fitas', unit: 'm', unitCost: 1.4, currentStock: 60, active: true, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: docs, products: [], pricingRecipes: [], storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(
      employeeRequest('quanto custa fita cetim?', { pricing: { view: true } }),
    );
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).not.toContain('0,90');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('A4 guarda: janela de insumos NÃO saturada segue respondendo o match único', async () => {
    const docs = [
      ...Array.from({ length: 59 }, (_, i) => supplyFiller('grd', i)),
      doc('ins-kraft-180', { name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42, active: true, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: docs, products: [], pricingRecipes: [], storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa papel kraft?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Papel Kraft 180g');
    expect(result.reply).toContain('3,50');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B) TRUNCAMENTO DE PRODUTOS — variação com executor REAL, perfil dono.
// ---------------------------------------------------------------------------
describe('revisor2: truncamento de produtos, variação', () => {
  it('B1 proprietário: janela bruta de 500 saturada por privados alheios não aceita match único da amostra', async () => {
    const docs = [
      ...Array.from({ length: 499 }, (_, i) => doc(`prod-alheio-${i}`, {
        name: `Produto Alheio ${i}`, category: 'Diversos', unitPrice: 5, userId: 'outro-1', isPublic: false,
      })),
      doc('prod-caixa-azul', { name: 'Caixa Azul', category: 'Embalagens', unitPrice: 10, userId: 'dono-1', isPublic: false }),
      // Doc 501: público do próprio dono, fora da janela bruta.
      doc('prod-caixa-verde', { name: 'Caixa Verde', category: 'Embalagens', unitPrice: 20, userId: 'dono-1', isPublic: true }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: [], products: docs, pricingRecipes: [], storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(
      ownerRequest('quanto custa caixa?', { products: { view: true }, pricing: { view: true } }),
    );
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('10,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// C) SELEÇÃO PELO NOME COMPLETO — variações com nomes parecidos.
// ---------------------------------------------------------------------------
describe('revisor2: seleção pelo nome completo, variações', () => {
  const similarProducts = [
    { id: 'prod-kraft-15', name: 'Caixa Kraft 15x15', unitPrice: 12.5, category: 'Embalagens', leadTimeDays: 3 },
    { id: 'prod-kraft-20', name: 'Caixa Kraft 20x20', unitPrice: 18, category: 'Embalagens', leadTimeDays: 5 },
    { id: 'prod-branca-20', name: 'Caixa Branca 20x20', unitPrice: 21, category: 'Embalagens', leadTimeDays: 5 },
  ];

  async function clarifyKraft(handlerDeps: any) {
    const handler = createAiAgentChatHandler(handlerDeps);
    const first = await handler(adminRequest('quanto custa caixa kraft?'));
    expect(first.deterministicRoute).toBe('catalog_query_clarification');
    return { handler, first };
  }
  const followUpCtx = (first: any, firstText: string) => ({
    history: [
      { role: 'user', text: firstText },
      { role: 'assistant', text: first.reply },
    ],
    context: { screen: 'products', references: first.references },
  });

  it('C1 nomes com prefixo comum: "Caixa Kraft 20x20" escolhe a de 20x20, não a primeira da lista', async () => {
    const { deps, generateContent } = makeDeps({}, { products: similarProducts });
    const { handler, first } = await clarifyKraft(deps);
    const second = await handler(adminRequest('Caixa Kraft 20x20', followUpCtx(first, 'quanto custa caixa kraft?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Caixa Kraft 20x20');
    expect(second.reply).toContain('18,00');
    expect(second.reply).not.toContain('12,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('C2 nome completo em minúsculas resolve igual', async () => {
    const { deps, generateContent } = makeDeps({}, { products: similarProducts });
    const { handler, first } = await clarifyKraft(deps);
    const second = await handler(adminRequest('caixa kraft 15x15', followUpCtx(first, 'quanto custa caixa kraft?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('12,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('C3 nome que é PREFIXO de outro candidato: match exato vence', async () => {
    // Nota do revisor: a consulta direta "quanto custa caixa kraft?"
    // resolve SEM esclarecimento quando existe produto com esse nome
    // exato (match exato direto — comportamento correto, conferido
    // nesta passada). O cenário de seleção por nome exige a ambiguidade
    // de verdade: a consulta por "caixa" lista os dois candidatos e a
    // resposta "Caixa Kraft" tem que escolher o exato, não o primeiro.
    const prefixProducts = [
      { id: 'prod-kraft-curta', name: 'Caixa Kraft', unitPrice: 9, category: 'Embalagens', leadTimeDays: 2 },
      { id: 'prod-kraft-15', name: 'Caixa Kraft 15x15', unitPrice: 12.5, category: 'Embalagens', leadTimeDays: 3 },
    ];
    const { deps, generateContent } = makeDeps({}, { products: prefixProducts });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa?'));
    expect(first.deterministicRoute).toBe('catalog_query_clarification');
    const second = await handler(adminRequest('Caixa Kraft', followUpCtx(first, 'quanto custa caixa?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('9,00');
    expect(second.reply).not.toContain('12,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('C4 seleção pelo nome de candidato com BARRA ("Caixa 15/15")', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa?'));
    expect(first.deterministicRoute).toBe('catalog_query_clarification');
    const second = await handler(adminRequest('Caixa 15/15', followUpCtx(first, 'quanto custa caixa?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Caixa 15/15');
    expect(second.reply).toContain('9,90');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('C5 parser: buraco null na lista serializada não desloca a seleção por nome nem a ordinal', () => {
    const seed = {
      kind: 'ambiguous',
      candidates: [
        null,
        { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
      ],
      nameQuery: 'caixa',
      scope: 'auto',
    };
    expect(parseCatalogFollowUp('Caixa Branca 20x20', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
    // Ordinal sobre posição inválida (null) não seleciona nada.
    expect(parseCatalogFollowUp('a primeira', [], seed)).toBeNull();
  });

  it('C6a forma natural de ordinal: "quero a segunda opção" seleciona', () => {
    const seed = {
      kind: 'ambiguous',
      candidates: [
        { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
        { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
      ],
      nameQuery: 'caixa',
      scope: 'auto',
    };
    expect(parseCatalogFollowUp('quero a segunda opção', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('C6b forma natural de ordinal: "opção 2" (substantivo antes do número) seleciona', () => {
    const seed = {
      kind: 'ambiguous',
      candidates: [
        { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
        { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
      ],
      nameQuery: 'caixa',
      scope: 'auto',
    };
    expect(parseCatalogFollowUp('opção 2', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });
});

// ---------------------------------------------------------------------------
// D) TROCA DE FONTE — variações (supply→catálogo, "e na loja?" + item).
// ---------------------------------------------------------------------------
describe('revisor2: troca de fonte, variações', () => {
  const ctx = (first: any, firstText: string) => ({
    history: [
      { role: 'user', text: firstText },
      { role: 'assistant', text: first.reply },
    ],
    context: { screen: 'products', references: first.references },
  });

  it('D1 supply → "e no catálogo interno?" troca a fonte (variante com "interno")', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o insumo papel kraft 180g?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    const second = await handler(adminRequest('e no catálogo interno?', ctx(first, 'quanto custa o insumo papel kraft 180g?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).toContain('no catálogo');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D2 supply → "e internamente?" troca a fonte', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o insumo papel kraft 180g?'));
    const second = await handler(adminRequest('e internamente?', ctx(first, 'quanto custa o insumo papel kraft 180g?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D3 catálogo → "e na loja, quanto custa a caneca?" responde a CANECA da lojinha (item explícito vence a troca)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    const second = await handler(adminRequest('e na loja, quanto custa a caneca?', ctx(first, 'Quanto custa a caixa kraft 15x15?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Caneca Personalizada');
    expect(second.reply).toContain('32,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D4 supply → "e na loja, quanto custa a caneca?" responde a CANECA da lojinha', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o insumo papel kraft 180g?'));
    const second = await handler(adminRequest('e na loja, quanto custa a caneca?', ctx(first, 'quanto custa o insumo papel kraft 180g?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Caneca Personalizada');
    expect(second.reply).toContain('32,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D5 catálogo → "e na loja?" (handler) troca para a lojinha com o preço dela', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    const second = await handler(adminRequest('e na loja?', ctx(first, 'Quanto custa a caixa kraft 15x15?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('15,90');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D6 reconstrução sem seed: "na loja?" (sem "e") após item de catálogo troca a fonte', () => {
    const history = [
      { role: 'user', text: 'quanto custa a caixa kraft 15x15?' },
      { role: 'assistant', text: 'resposta' },
    ];
    expect(parseCatalogFollowUp('na loja?', history)).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'caixa kraft 15x15',
    });
  });

  it('D7 "e nos insumos?" após item de CATÁLOGO faz a troca para insumos (simetria das trocas explícitas)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    const second = await handler(adminRequest('e nos insumos?', ctx(first, 'Quanto custa a caixa kraft 15x15?')));
    // Caixa Kraft 15x15 NÃO é insumo: o determinístico certo é o
    // "não encontrei nos insumos" — não Gemini, não preço de catálogo.
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).toContain('insumos');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D8 troca de item retém escopo de INSUMOS (handler, itens novos): item só de catálogo não vaza', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o insumo papel couché?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    const second = await handler(adminRequest('e a caixa branca 20x20?', ctx(first, 'quanto custa o insumo papel couché?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).not.toContain('18,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('D9 item da lojinha → "e a caixa branca?" mantém a lojinha (não vaza preço do catálogo)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa a caixa kraft 15x15 na lojinha?'));
    expect(first.deterministicRoute).toBe('store_query');
    const second = await handler(adminRequest('e a caixa branca?', ctx(first, 'quanto custa a caixa kraft 15x15 na lojinha?')));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).not.toContain('18,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// E) MARCADOR DE CATÁLOGO NO INÍCIO — variações (lista, outra preposição,
//    marcadores de lojinha/insumos no início).
// ---------------------------------------------------------------------------
describe('revisor2: marcadores no início, variações', () => {
  it('E1 parser: "no catálogo, quais os preços das caixas?" é search_list escopada ao catálogo', () => {
    expect(parseCatalogQuery('no catálogo, quais os preços das caixas?')).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas',
    });
  });

  it('E2 handler: lista com marcador no início NÃO mistura insumos', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('no catálogo, quais os preços de papel?'),
    );
    expect(result.success).toBe(true);
    expect(result.deterministicRoute).toMatch(/^catalog/);
    expect(result.reply).toContain('Papel 0.5mm');
    expect(result.reply).not.toContain('180g');
    expect(result.reply).not.toContain('Couché');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('E3 parser: "do catálogo, quanto custa a caixa branca 20x20?" é item_lookup escopado', () => {
    expect(parseCatalogQuery('do catálogo, quanto custa a caixa branca 20x20?')).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa branca 20x20',
    });
  });

  it('E4 parser: "na lojinha, quanto custa a caneca?" resolve na lojinha', () => {
    expect(parseCatalogQuery('na lojinha, quanto custa a caneca?')).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'caneca',
    });
  });

  it('E5 parser: "nos insumos, quanto custa o papel kraft?" resolve em insumos', () => {
    expect(parseCatalogQuery('nos insumos, quanto custa o papel kraft?')).toMatchObject({
      kind: 'item_lookup', source: 'supply', nameQuery: 'papel kraft',
    });
  });
});

// ---------------------------------------------------------------------------
// F) PAGINAÇÃO "mostra mais N" ENCADEADA — parser e handler com referências.
// ---------------------------------------------------------------------------
describe('revisor2: paginação encadeada, variações', () => {
  it('F1 parser: cadeia mais 5 → mais 3 → mais (sem número) avança offset pela página exibida', () => {
    const seed = parseCatalogQuery('quais os preços das caixas?');
    expect(seed).toMatchObject({ kind: 'search_list', limit: 10, offset: 0 });
    const page2 = parseCatalogFollowUp('mostra mais 5', [], seed);
    expect(page2).toMatchObject({ kind: 'search_list', limit: 5, offset: 10 });
    const page3 = parseCatalogFollowUp('mostra mais 3', [], page2);
    expect(page3).toMatchObject({ kind: 'search_list', limit: 3, offset: 15 });
    const page4 = parseCatalogFollowUp('mostra mais', [], page3);
    expect(page4).toMatchObject({ kind: 'search_list', limit: 3, offset: 18 });
  });

  it('F2 handler: cadeia com referências reais não repete nem pula itens', async () => {
    const manyProducts = Array.from({ length: 30 }, (_, i) => ({
      id: `prod-modelo-${i + 1}`,
      name: `Caixa Modelo ${String(i + 1).padStart(2, '0')}`,
      unitPrice: 10 + i, category: 'Embalagens', leadTimeDays: 3,
    }));
    const { deps, generateContent } = makeDeps({}, { products: manyProducts });
    const handler = createAiAgentChatHandler(deps);
    const page1 = await handler(adminRequest('quais os preços das caixas?'));
    expect(page1.reply).toContain('Caixa Modelo 01');
    expect(page1.reply).toContain('Caixa Modelo 10');
    expect(page1.reply).not.toContain('Caixa Modelo 11');

    const ctx = (prev: any, prevText: string, acc: any[] = []) => ({
      history: [...acc, { role: 'user', text: prevText }, { role: 'assistant', text: prev.reply }],
      context: { screen: 'products', references: prev.references },
    });
    const page2 = await handler(adminRequest('mostra mais 5', ctx(page1, 'quais os preços das caixas?')));
    expect(page2.reply).toContain('Caixa Modelo 11');
    expect(page2.reply).toContain('Caixa Modelo 15');
    expect(page2.reply).not.toContain('Caixa Modelo 10');
    expect(page2.reply).not.toContain('Caixa Modelo 16');

    const page3 = await handler(adminRequest('mostra mais 3', {
      history: [
        { role: 'user', text: 'quais os preços das caixas?' },
        { role: 'assistant', text: page1.reply },
        { role: 'user', text: 'mostra mais 5' },
        { role: 'assistant', text: page2.reply },
      ],
      context: { screen: 'products', references: page2.references },
    }));
    expect(page3.reply).toContain('Caixa Modelo 16');
    expect(page3.reply).toContain('Caixa Modelo 18');
    expect(page3.reply).not.toContain('Caixa Modelo 15');
    expect(page3.reply).not.toContain('Caixa Modelo 19');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('F3 parser: "mostra mais 2" na lista da LOJINHA preserva o termo filtrado', () => {
    const seed = parseCatalogQuery('quais os preços das caixas na lojinha?');
    expect(seed).toMatchObject({ kind: 'store_list', term: 'caixas', limit: 10, offset: 0 });
    const next = parseCatalogFollowUp('mostra mais 2', [], seed);
    expect(next).toMatchObject({ kind: 'store_list', term: 'caixas', limit: 2, offset: 10 });
  });
});

// ---------------------------------------------------------------------------
// G) COMPLETUDE UNIFORME — modelos e lojinha propagam queryTruncated da
//    query BRUTA, como produtos e insumos já faziam. Antes, as duas
//    fontes detectavam truncamento só pela heurística de teto sobre o
//    array pós-filtro/pós-fatia: janela bruta saturada com retorno
//    curto passava por "não truncado" e a rota concluía sobre a
//    amostra (preço de match único ou "não encontrei" confiante).
// ---------------------------------------------------------------------------
describe('revisao2: completude uniforme (modelos e lojinha)', () => {
  const adminScope: any = { uid: 'admin-1', active: true, isAdmin: true, canViewPricing: true, permissions: {} };

  it('G1 handler: match único de MODELO com queryTruncated do executor vira refinamento, não preço', async () => {
    const { deps, generateContent } = makeDeps({
      executeListPricingModels: vi.fn(async () => ({
        success: true,
        totalCount: 1,
        models: pricingModels,
        queryTruncated: true,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa personalizada?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('22,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('G2 handler: ausência na LOJINHA com queryTruncated do executor vira refinamento, não "não encontrei"', async () => {
    const { deps, generateContent } = makeDeps({
      executeListStoreProducts: vi.fn(async () => ({
        success: true,
        totalCount: 1,
        products: [storeProducts[0]],
        queryTruncated: true,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caneca na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('G3 executor REAL: queryTruncated de modelos reflete a janela bruta (101 docs) e não satura sem corte (3 docs)', async () => {
    const many = Array.from({ length: 101 }, (_, i) => doc(`mod-${i}`, {
      productName: `Modelo Genérico ${i}`, category: 'papelaria_festa', suggestedUnitPrice: 10, userId: 'dono-1',
    }));
    const saturated = makeRealDeps({ supplies: [], products: [], pricingRecipes: many, storeProducts: [] });
    const resultSaturated: any = await saturated.deps.toolsExecutor.executeListPricingModels({ searchTerm: '', limit: 100 }, adminScope);
    expect(resultSaturated.queryTruncated).toBe(true);
    expect(resultSaturated.models).toHaveLength(100);

    const few = Array.from({ length: 3 }, (_, i) => doc(`mod-pouco-${i}`, {
      productName: `Modelo Raro ${i}`, category: 'papelaria_festa', suggestedUnitPrice: 10, userId: 'dono-1',
    }));
    const open = makeRealDeps({ supplies: [], products: [], pricingRecipes: few, storeProducts: [] });
    const resultOpen: any = await open.deps.toolsExecutor.executeListPricingModels({ searchTerm: '', limit: 100 }, adminScope);
    expect(resultOpen.queryTruncated).toBe(false);
    expect(resultOpen.models).toHaveLength(3);
  });

  it('G4 executor REAL: queryTruncated da lojinha reflete a janela bruta de 50 (51 docs) e o contrato de array segue intacto', async () => {
    const many = Array.from({ length: 51 }, (_, i) => doc(`loja-${i}`, {
      name: `Produto Vitrine ${i}`, category: 'Diversos', price: 10, active: true, status: 'active',
    }));
    const { deps } = makeRealDeps({ supplies: [], products: [], pricingRecipes: [], storeProducts: many });
    const result: any = await deps.toolsExecutor.executeListStoreProducts({ searchTerm: '', limit: 50 }, adminScope);
    expect(result.queryTruncated).toBe(true);
    expect(result.products).toHaveLength(50);

    const repos: any = new AiDataRepositories({
      collection: () => ({
        limit: (n: number) => ({ get: async () => ({ docs: many.slice(0, n) }) }),
        where: () => ({ limit: (n: number) => ({ get: async () => ({ docs: many.slice(0, n) }) }) }),
      }),
    });
    const meta = await repos.getStoreProductsWithMeta({ includeInactive: true });
    expect(meta.queryTruncated).toBe(true);
    const plain = await repos.getStoreProducts({ includeInactive: true });
    expect(Array.isArray(plain)).toBe(true);
    expect(plain).toHaveLength(50);
    const recipesMeta = await repos.getPricingRecipesWithMeta(adminScope, { limit: 100 });
    expect(recipesMeta.queryTruncated).toBe(false);
    expect(Array.isArray(await repos.getPricingRecipes(adminScope, { limit: 100 }))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// H) PAGINAÇÃO ALÉM DO FIM — "mostra mais" depois da última página não
//    pode exibir faixa impossível ("Mostrando 21–20 de 15"): a fatia
//    vazia com total > 0 responde que a lista acabou.
// ---------------------------------------------------------------------------
describe('revisao2: paginação além do fim', () => {
  it('H1 formatSearchList: fatia vazia além do fim não exibe faixa impossível', () => {
    const reply = formatSearchList([], { kind: 'search_list', source: 'supply', term: '', limit: 10, offset: 20 }, { totalFound: 15 });
    expect(reply).toContain('já viu todos os 15');
    expect(reply).not.toContain('Mostrando');
    expect(reply).not.toContain('21–20');
  });

  it('H2 formatStoreList: fatia vazia além do fim não exibe faixa impossível', () => {
    const reply = formatStoreList([], { kind: 'store_list', source: 'store', limit: 10, offset: 20 }, { totalActive: 15 });
    expect(reply).toContain('já viu todos os 15');
    expect(reply).not.toContain('Mostrando');
    expect(reply).not.toContain('21–20');
  });

  it('H3 handler: terceiro "mostra mais" (offset além dos 12 itens) responde que a lista acabou', async () => {
    const manySupplies = Array.from({ length: 12 }, (_, i) => ({
      id: `ins-generico-${i}`, name: `Insumo Genérico ${String(i + 1).padStart(2, '0')}`,
      category: 'Vários', unit: 'un', unitCost: 1 + i, currentStock: 10,
    }));
    const { deps, generateContent } = makeDeps({
      executeListSupplies: vi.fn(async () => ({ success: true, totalCount: manySupplies.length, supplies: manySupplies })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais os preços dos insumos?'));
    expect(first.reply).toContain('Encontrei 12 item(ns); mostrando 10');
    const ctx = (prev: any, prevText: string, history: any[]) => ({
      history,
      context: { screen: 'products', references: prev.references },
    });
    const second = await handler(adminRequest('mostra mais', ctx(first, 'quais os preços dos insumos?', [
      { role: 'user', text: 'quais os preços dos insumos?' },
      { role: 'assistant', text: first.reply },
    ])));
    expect(second.reply).toContain('Mostrando 11–12 de 12');
    const third = await handler(adminRequest('mostra mais', ctx(second, 'mostra mais', [
      { role: 'user', text: 'quais os preços dos insumos?' },
      { role: 'assistant', text: first.reply },
      { role: 'user', text: 'mostra mais' },
      { role: 'assistant', text: second.reply },
    ])));
    expect(third).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(third.reply).toContain('já viu todos os 12');
    expect(third.reply).not.toContain('Mostrando 21');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// I) SELEÇÃO ORDINAL — formas naturais vizinhas das auditadas (resíduo
//    P3 da segunda passada): a âncora é a mensagem INTEIRA, mas verbo
//    de escolha, ordinal com ª/º, substantivo antes do número e número
//    por extenso nessa ordem são seleção, não consulta nova.
// ---------------------------------------------------------------------------
describe('revisao2: seleção ordinal em formas naturais', () => {
  const seed = {
    kind: 'ambiguous',
    candidates: [
      { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
      { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
    ],
    nameQuery: 'caixa',
    scope: 'auto',
  };

  it('I1 "quero a segunda" (verbo + ordinal, sem substantivo) seleciona', () => {
    expect(parseCatalogFollowUp('quero a segunda', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('I2 "a 2ª opção" (ordinal com ª) seleciona', () => {
    expect(parseCatalogFollowUp('a 2ª opção', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('I3 "opção dois" (substantivo + número por extenso) seleciona', () => {
    expect(parseCatalogFollowUp('opção dois', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('I4 "opção segunda" (substantivo + ordinal por extenso) seleciona', () => {
    expect(parseCatalogFollowUp('opção segunda', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('I5 "vai de primeira" e "fica com o primeiro item" selecionam a primeira', () => {
    expect(parseCatalogFollowUp('vai de primeira', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-kraft',
    });
    expect(parseCatalogFollowUp('fica com o primeiro item', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-kraft',
    });
  });

  it('I6 guardas: frase com item depois do ordinal NÃO é seleção', () => {
    expect(parseCatalogFollowUp('quero a segunda caixa', [], seed)).toBeNull();
    expect(parseCatalogFollowUp('quero ver a segunda opção', [], seed)).toBeNull();
    expect(parseCatalogFollowUp('a segunda opção é de papel', [], seed)).toBeNull();
  });
});
