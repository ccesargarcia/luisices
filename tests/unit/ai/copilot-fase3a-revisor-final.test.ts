/**
 * REGRESSÕES DA REVISÃO INTERNA — PASSADA FINAL (PR #377, fase 3A).
 *
 * Arquivo nascido como os ataques do revisor independente sobre as 4
 * mudanças da rodada anterior (P3 de seleção ordinal + completude
 * uniforme em modelos/lojinha + guarda de paginação além do fim +
 * constantes compartilhadas) e células residuais da matriz. As 3
 * melhorias preventivas se sustentaram; a passada achou 1 resíduo
 * novo, do mesmo mecanismo do P3: as COMBINAÇÕES das ordens de
 * seleção ("quero a opção 2", "a opção 2", "número dois") ainda
 * caíam no Gemini, porque o reconhecimento enumerava ordens em
 * regexes. A correção foi estrutural: reconhecedor por tokens com
 * gramática única (verbo opcional + artigo opcional + valor e/ou
 * substantivo em qualquer ordem natural, sem token sobrando), em
 * dynamicCatalogQueries.js. Incorporado à suíte permanente de
 * regressões da revisão interna, ao lado de
 * copilot-fase3a-auditoria-revisor.test.ts e
 * copilot-fase3a-revisao2-regressoes.test.ts — nenhum teste pode ser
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
const catalogLimits = require('../../../functions/ai/catalogLimits');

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
];
const supplies = [
  { id: 'ins-papel-kraft', name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42 },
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

// Executor + repositórios REAIS sobre Firestore falso que respeita
// limit() e where() (== e !=).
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

// ---------------------------------------------------------------------------
// S) SELEÇÃO ORDINAL — falsos positivos (frase que NÃO é seleção não pode
//    virar item_by_id) e vizinhos naturais ainda não cobertos.
// ---------------------------------------------------------------------------
describe('revisor-final: seleção ordinal, falsos positivos e vizinhos', () => {
  const seed2 = {
    kind: 'ambiguous',
    candidates: [
      { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
      { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
    ],
    nameQuery: 'caixa',
    scope: 'auto',
  };
  const seed5 = {
    kind: 'ambiguous',
    candidates: [1, 2, 3, 4, 5].map((i) => ({ source: 'catalog', id: `prod-${i}`, name: `item ${i}` })),
    nameQuery: 'item',
    scope: 'auto',
  };

  it('S1 "me mostra a segunda opção de novo" NÃO é seleção (frase com pedido novo)', () => {
    expect(parseCatalogFollowUp('me mostra a segunda opção de novo', [], seed2)).toBeNull();
  });

  it('S2 "quero a segunda opção e a terceira" NÃO é seleção (duas escolhas)', () => {
    expect(parseCatalogFollowUp('quero a segunda opção e a terceira', [], seed2)).toBeNull();
  });

  it('S3 "quero a segunda opção de caixa" NÃO é seleção (complemento depois do ordinal)', () => {
    expect(parseCatalogFollowUp('quero a segunda opção de caixa', [], seed2)).toBeNull();
  });

  it('S4 "a segunda opção é a branca" NÃO é seleção (predicado depois)', () => {
    expect(parseCatalogFollowUp('a segunda opção é a branca', [], seed2)).toBeNull();
  });

  it('S5 ordinal fora da faixa (5ª com só 2 candidatos) NÃO seleciona nada', () => {
    expect(parseCatalogFollowUp('quero a quinta opção', [], seed2)).toBeNull();
  });

  it('S6 guarda positiva: "quero a quinta opção" com 5 candidatos seleciona a 5ª', () => {
    expect(parseCatalogFollowUp('quero a quinta opção', [], seed5)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-5',
    });
  });

  it('S7 vizinho natural: "número dois" (substantivo número + extenso) seleciona', () => {
    expect(parseCatalogFollowUp('número dois', [], seed2)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('S8 vizinho natural: "quero a opção 2" (verbo + substantivo + número) seleciona', () => {
    expect(parseCatalogFollowUp('quero a opção 2', [], seed2)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('S9 vizinho natural: "a opção 2" (artigo + substantivo + número) seleciona', () => {
    expect(parseCatalogFollowUp('a opção 2', [], seed2)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('S10 guarda positiva: "escolho a 2ª opção" seleciona', () => {
    expect(parseCatalogFollowUp('escolho a 2ª opção', [], seed2)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });
});

// ---------------------------------------------------------------------------
// T) COMPLETUDE UNIFORME — modelos e lojinha com executor REAL, janela
//    saturada, via HANDLER (G1/G2 usaram mock; G3/G4 só executor).
// ---------------------------------------------------------------------------
describe('revisor-final: completude de modelos/lojinha via handler com executor real', () => {
  it('T1 modelos, admin: janela bruta de 100 saturada, match único dentro + homônimo fora → refinamento', async () => {
    const docs = [
      ...Array.from({ length: 99 }, (_, i) => doc(`mod-gen-${i}`, {
        productName: `Modelo Genérico ${i}`, category: 'papelaria_festa', suggestedUnitPrice: 10, userId: 'dono-1',
      })),
      doc('mod-caixa', { productName: 'Caixa Personalizada', category: 'papelaria_festa', suggestedUnitPrice: 22, userId: 'dono-1' }),
      // Doc 101: fora da janela bruta de 100.
      doc('mod-caixa-luxo', { productName: 'Caixa Personalizada Luxo', category: 'papelaria_festa', suggestedUnitPrice: 35, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: [], products: [], pricingRecipes: docs, storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa personalizada?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('22,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('T2 modelos, funcionário com pricing.view: janela saturada não aceita match único da amostra', async () => {
    const docs = [
      ...Array.from({ length: 99 }, (_, i) => doc(`mod-func-${i}`, {
        productName: `Modelo Diverso ${i}`, category: 'papelaria_festa', suggestedUnitPrice: 10, userId: 'outro-1',
      })),
      doc('mod-quadro', { productName: 'Quadro Personalizado', category: 'decoracao', suggestedUnitPrice: 45, userId: 'dono-1' }),
      // Doc 101: fora da janela bruta.
      doc('mod-quadro-grande', { productName: 'Quadro Personalizado Grande', category: 'decoracao', suggestedUnitPrice: 60, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: [], products: [], pricingRecipes: docs, storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(
      employeeRequest('quanto custa o quadro personalizado?', { pricing: { view: true } }),
    );
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).not.toContain('45,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('T3 lojinha, admin: janela de 50 saturada, match único dentro + homônimo fora → refinamento', async () => {
    const docs = [
      ...Array.from({ length: 48 }, (_, i) => doc(`loja-gen-${i}`, {
        name: `Produto Vitrine ${i}`, category: 'Diversos', price: 10, active: true, status: 'active',
      })),
      doc('loja-caneca', { name: 'Caneca Personalizada', category: 'Presentes', price: 32, active: true, status: 'active' }),
      doc('loja-gen-48', { name: 'Produto Vitrine 48', category: 'Diversos', price: 10, active: true, status: 'active' }),
      // Doc 51: fora da janela bruta de 50.
      doc('loja-caneca-grande', { name: 'Caneca Personalizada Grande', category: 'Presentes', price: 40, active: true, status: 'active' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: [], products: [], pricingRecipes: [], storeProducts: docs });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caneca na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('32,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('T4 lojinha, admin: ausência dentro da janela saturada com match FORA dela → refinamento, não "não encontrei"', async () => {
    const docs = [
      ...Array.from({ length: 50 }, (_, i) => doc(`loja-cheia-${i}`, {
        name: `Produto Vitrine ${i}`, category: 'Diversos', price: 10, active: true, status: 'active',
      })),
      // Doc 51: o único "quadro" da vitrine, fora da janela.
      doc('loja-quadro', { name: 'Quadro Decorativo', category: 'Decoração', price: 55, active: true, status: 'active' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: [], products: [], pricingRecipes: [], storeProducts: docs });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa o quadro decorativo na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query_clarification' });
    expect(result.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('T5 guarda modelos: janela NÃO saturada segue respondendo o match único pelo executor real', async () => {
    const docs = [
      doc('mod-caixa', { productName: 'Caixa Personalizada', category: 'papelaria_festa', suggestedUnitPrice: 22, userId: 'dono-1' }),
      doc('mod-convite', { productName: 'Convite Clássico', category: 'papelaria_festa', suggestedUnitPrice: 8, userId: 'dono-1' }),
    ];
    const { deps, generateContent } = makeRealDeps({ supplies: [], products: [], pricingRecipes: docs, storeProducts: [] });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa personalizada?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('22,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// U) PAGINAÇÃO ALÉM DO FIM — lista da LOJINHA via handler (H3 foi insumos)
//    e fronteiras dos formatadores.
// ---------------------------------------------------------------------------
describe('revisor-final: paginação além do fim, lojinha e fronteiras', () => {
  it('U1 handler: terceiro "mostra mais" na lista da LOJINHA responde que a lista acabou', async () => {
    const store12 = Array.from({ length: 12 }, (_, i) => ({
      id: `loja-caixa-${i}`, name: `Caixa Vitrine ${String(i + 1).padStart(2, '0')}`,
      price: 10 + i, category: 'Embalagens', status: 'active', leadTimeDays: 3,
    }));
    const { deps, generateContent } = makeDeps({}, { store: store12 });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais os preços das caixas na lojinha?'));
    expect(first.reply).toContain('Encontrei 12 produto(s) ativo(s); mostrando 10');
    const ctx = (prev: any, history: any[]) => ({
      history,
      context: { screen: 'products', references: prev.references },
    });
    const second = await handler(adminRequest('mostra mais', ctx(first, [
      { role: 'user', text: 'quais os preços das caixas na lojinha?' },
      { role: 'assistant', text: first.reply },
    ])));
    expect(second.reply).toContain('Mostrando 11–12 de 12');
    const third = await handler(adminRequest('mostra mais', ctx(second, [
      { role: 'user', text: 'quais os preços das caixas na lojinha?' },
      { role: 'assistant', text: first.reply },
      { role: 'user', text: 'mostra mais' },
      { role: 'assistant', text: second.reply },
    ])));
    expect(third.reply).toContain('já viu todos os 12');
    expect(third.reply).not.toContain('Mostrando 21');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('U2 formatStoreList: fatia vazia além do fim COM leitura parcial mantém o aviso de limite', () => {
    const reply = formatStoreList([], { kind: 'store_list', source: 'store', limit: 10, offset: 20 }, { totalActive: 15, isPartial: true });
    expect(reply).toContain('já viu todos os 15');
    expect(reply).toContain('atingiu o limite');
    expect(reply).not.toContain('Mostrando');
  });

  it('U3 formatSearchList: offset EXATAMENTE no total (fronteira) responde que acabou', () => {
    const reply = formatSearchList([], { kind: 'search_list', source: 'supply', term: '', limit: 10, offset: 15 }, { totalFound: 15 });
    expect(reply).toContain('já viu todos os 15');
    expect(reply).not.toContain('Mostrando 16');
  });
});

// ---------------------------------------------------------------------------
// V) CONSTANTES COMPARTILHADAS — valores idênticos aos literais históricos
//    (conferidos também por diff: 100/500, 100/50, 50, 50).
// ---------------------------------------------------------------------------
describe('revisor-final: constantes de teto compartilhadas', () => {
  it('V0 valores preservados', () => {
    expect(catalogLimits.CATALOG_PRODUCTS_RAW_LIMIT).toBe(500);
    expect(catalogLimits.CATALOG_LIST_LIMIT).toBe(100);
    expect(catalogLimits.SUPPLIES_RAW_LIMIT_PRIVILEGED).toBe(100);
    expect(catalogLimits.SUPPLIES_RAW_LIMIT_OWNER).toBe(50);
    expect(catalogLimits.STORE_PRODUCTS_RAW_LIMIT).toBe(50);
    expect(catalogLimits.PRICING_RECIPES_DEFAULT_LIMIT).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// W) MATRIZ RESIDUAL — células ainda não exercitadas nas passadas.
// ---------------------------------------------------------------------------
describe('revisor-final: matriz residual', () => {
  it('W1 sondagem: troca de fonte a partir de seed de LISTA não devolve preço do item anterior', () => {
    const listSeed = { kind: 'search_list', source: 'supply', term: 'papel', limit: 10, offset: 0 };
    const result = parseCatalogFollowUp('e na lojinha?', [], listSeed);
    // Aceitável: null (cai no parser/Gemini) ou store_list. Inaceitável:
    // item_lookup do item anterior (preço errado determinístico).
    expect(result === null || result.kind === 'store_list').toBe(true);
  });

  it('W2 proprietário SEM nenhuma concessão perguntando preço não cai no Gemini nem inventa preço', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(ownerRequest('quanto custa a caixa kraft 15x15?', {}));
    expect(generateContent).not.toHaveBeenCalled();
    expect(result.reply).not.toContain('12,50');
  });

  it('W3 esclarecimento com 3 candidatos: "quero a terceira opção" seleciona a 3ª', () => {
    const seed3 = {
      kind: 'ambiguous',
      candidates: [
        { source: 'catalog', id: 'prod-1', name: 'caixa um' },
        { source: 'catalog', id: 'prod-2', name: 'caixa dois' },
        { source: 'catalog', id: 'prod-3', name: 'caixa tres' },
      ],
      nameQuery: 'caixa',
      scope: 'auto',
    };
    expect(parseCatalogFollowUp('quero a terceira opção', [], seed3)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-3',
    });
  });
});
