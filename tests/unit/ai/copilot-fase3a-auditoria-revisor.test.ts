/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3A (PR #377).
 *
 * Arquivo nascido da auditoria do revisor independente, que NÃO
 * participou da implementação: cada teste afirma o comportamento
 * CORRETO de uma célula da matriz de combinações (fontes/escopos ×
 * tipos de consulta × truncamento × permissões × marcadores). Os 11
 * achados confirmados da revisão (1 P1 de truncamento de insumos,
 * 5 P2 e 5 P3 de parser/follow-up) viraram os testes que falhavam
 * aqui; com as correções aplicadas, o arquivo inteiro é a suíte
 * permanente de regressões nomeadas da revisão interna — nenhum
 * teste pode ser apagado sem reabrir o achado correspondente.
 */
import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseCatalogQuery,
  parseCatalogFollowUp,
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
  { id: 'prod-papel-ponto', name: 'Papel 0.5mm', unitPrice: 2.75, category: 'Papéis', leadTimeDays: 2 },
  { id: 'prod-caixa-barra', name: 'Caixa 15/15', unitPrice: 9.9, category: 'Embalagens', leadTimeDays: 3 },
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

function makeDeps(overrides: any = {}) {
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
      const filtered = byTerm(storeProducts, args?.searchTerm, (p) => `${p.name} ${p.category}`);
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

// ---------------------------------------------------------------------------
// 1) Esclarecimento: a própria resposta da rota promete "responda com o
//    número OU O NOME COMPLETO do item" — o nome completo tem que resolver.
// ---------------------------------------------------------------------------
describe('revisor: esclarecimento de ambiguidade', () => {
  it('seleção pelo NOME COMPLETO resolve o item (a resposta promete esse caminho)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa?'));
    expect(first.deterministicRoute).toBe('catalog_query_clarification');
    expect(first.reply).toContain('nome completo');

    const second = await handler(adminRequest('Caixa Branca 20x20', {
      history: [
        { role: 'user', text: 'quanto custa caixa?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Caixa Branca 20x20');
    expect(second.reply).toContain('18,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('seleção "a segunda opção" (ordinal + substantivo) resolve o item', () => {
    const seed = {
      kind: 'ambiguous',
      candidates: [
        { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
        { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
      ],
      nameQuery: 'caixa',
      scope: 'auto',
    };
    expect(parseCatalogFollowUp('a segunda opção', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });
});

// ---------------------------------------------------------------------------
// 2) Nomes de item com "." e "/" — o saneamento da referência os aceita
//    explicitamente ("Papel 0.5mm", "Caixa 15/15"); a consulta direta
//    pelo nome também tem que aceitar.
// ---------------------------------------------------------------------------
describe('revisor: nomes com ponto e barra', () => {
  it('parser aceita nome com ponto decimal ("papel 0.5mm")', () => {
    // A normalização compartilhada (normalizeMessage) troca "." por
    // espaço DOS DOIS lados — na consulta e no nome do cadastro —,
    // então a consulta sai na forma normalizada "papel 0 5mm" e a
    // resolução casa com o item "Papel 0.5mm", como o teste de
    // handler abaixo prova de ponta a ponta. A expectativa literal
    // original do revisor ("papel 0.5mm") era inalcançável sem mudar
    // a normalização global de todas as rotas; o comportamento
    // correto e permanente é o simétrico, registrado aqui.
    expect(parseCatalogQuery('quanto custa o papel 0.5mm?')).toMatchObject({
      kind: 'item_lookup', nameQuery: 'papel 0 5mm',
    });
  });

  it('parser aceita nome com barra ("caixa 15/15")', () => {
    expect(parseCatalogQuery('quanto custa a caixa 15/15?')).toMatchObject({
      kind: 'item_lookup', nameQuery: 'caixa 15/15',
    });
  });

  it('handler responde o preço do item com ponto no nome, sem Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa o papel 0.5mm?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Papel 0.5mm');
    expect(result.reply).toContain('2,75');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3) Follow-ups de troca de fonte em formas naturais variadas.
// ---------------------------------------------------------------------------
describe('revisor: troca de fonte no follow-up', () => {
  const seedCatalogItem = {
    kind: 'item', source: 'catalog', scope: 'catalog',
    itemId: 'prod-caixa-kraft', itemName: 'Caixa Kraft 15x15', intent: 'price',
  };

  it('"na lojinha?" sem o "e" inicial troca a fonte mantendo o item', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    const second = await handler(adminRequest('na lojinha?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('15,90');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('"e na loja?" (loja sem diminutivo) troca a fonte no parser', () => {
    expect(parseCatalogFollowUp('e na loja?', [], seedCatalogItem)).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'Caixa Kraft 15x15',
    });
  });

  it('"e no catálogo?" a partir de item de INSUMO troca para o catálogo', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o insumo papel kraft 180g?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    const second = await handler(adminRequest('e no catálogo?', {
      history: [
        { role: 'user', text: 'quanto custa o insumo papel kraft 180g?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    // Papel Kraft 180g NÃO é produto do catálogo: a resposta certa é o
    // "não encontrei no catálogo" determinístico, não o Gemini.
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).toContain('no catálogo');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('reconstrução sem seed após troca de item usa o ÚLTIMO item, não o primeiro', () => {
    const history = [
      { role: 'user', text: 'quanto custa a caixa kraft 15x15?' },
      { role: 'assistant', text: 'resposta' },
      { role: 'user', text: 'e o papel kraft?' },
      { role: 'assistant', text: 'resposta' },
    ];
    expect(parseCatalogFollowUp('e na lojinha?', history)).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'papel kraft',
    });
  });
});

// ---------------------------------------------------------------------------
// 4) Marcadores de fonte em outras posições.
// ---------------------------------------------------------------------------
describe('revisor: marcadores em outras posições', () => {
  it('marcador de catálogo no INÍCIO da frase define o escopo catalog', () => {
    expect(parseCatalogQuery('no catálogo, quanto custa a caixa kraft 15x15?')).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft 15x15',
    });
  });

  it('guarda: marcador "no catálogo interno" no fim segue catalog', () => {
    expect(parseCatalogQuery('quanto custa a caixa kraft 15x15 no catálogo interno?')).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft 15x15',
    });
  });

  it('guarda: existência com "da lojinha" resolve na lojinha', () => {
    expect(parseCatalogQuery('tem caneca da lojinha?')).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'caneca', intent: 'existence',
    });
  });

  it('lista geral do catálogo ("quais os preços dos produtos do catálogo?") vira search_list escopada', () => {
    expect(parseCatalogQuery('quais os preços dos produtos do catálogo?')).toMatchObject({
      kind: 'search_list', source: 'catalog',
    });
  });
});

// ---------------------------------------------------------------------------
// 5) Paginação: "mostra mais N" deve honrar a quantidade pedida.
// ---------------------------------------------------------------------------
describe('revisor: paginação', () => {
  it('"mostra mais 5" pagina com limite 5, não com o limite anterior', () => {
    const seed = { kind: 'search_list', source: 'auto', term: 'caixa', limit: 10, offset: 0 };
    const next = parseCatalogFollowUp('mostra mais 5', [], seed);
    expect(next).toMatchObject({ kind: 'search_list', limit: 5, offset: 10 });
  });
});

// ---------------------------------------------------------------------------
// 6) Guardas de permissão/truncamento que devem PASSAR (células cobertas).
// ---------------------------------------------------------------------------
describe('revisor: guardas esperadas', () => {
  it('funcionário só com products.view: insumos são pulados e a exclusão é declarada', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      employeeRequest('quanto custa papel kraft?', { products: { view: true } }),
    );
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Não encontrei');
    expect(result.reply).toContain('Não consultei');
    expect(result.reply).toContain('insumos');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('modelos no teto de leitura (100) geram refinamento, não conclusão sobre a amostra', async () => {
    const manyModels = Array.from({ length: 100 }, (_, i) => ({
      id: `mod-${i}`, productName: `Modelo Genérico ${i}`, category: 'papelaria_festa', suggestedUnitPrice: 10,
    }));
    const { deps, generateContent } = makeDeps({
      executeListPricingModels: vi.fn(async () => ({ success: true, totalCount: manyModels.length, models: manyModels })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a agenda planner 2027?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 7) TRUNCAMENTO REAL DE INSUMOS — repositório e executor REAIS.
//    getSupplies aplica .limit(100|50) e filtra active/escopo DEPOIS:
//    inativos dentro da janela encolhem o retorno abaixo do teto e a
//    detecção por "retornados >= teto" não acusa o corte — item ativo
//    fora da janela fica invisível sem sinal de truncamento.
// ---------------------------------------------------------------------------
function makeRealSuppliesDeps(supplyDocs: any[], extraCollections: any = {}) {
  const collections: Record<string, any[]> = {
    supplies: supplyDocs,
    products: [],
    pricingRecipes: [],
    storeProducts: [],
    ...extraCollections,
  };
  const fakeDb = {
    collection: (name: string) => {
      const docs = collections[name] || [];
      return {
        limit: (n: number) => ({ get: async () => ({ docs: docs.slice(0, n) }) }),
        where: (field: string, _op: string, value: any) => ({
          limit: (n: number) => ({
            get: async () => ({ docs: docs.filter((d) => d.data()[field] === value).slice(0, n) }),
          }),
        }),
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

const supplyDoc = (id: string, data: any) => ({ id, data: () => data });

describe('revisor: truncamento de insumos com repositório real', () => {
  it('admin: match único dentro da janela NÃO é aceito quando inativo na janela esconde homônimo ativo fora dela', async () => {
    const fillers = Array.from({ length: 98 }, (_, i) => supplyDoc(`ins-fill-${i}`, {
      name: `Insumo Genérico ${i}`, category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 1, active: true, userId: 'dono-1',
    }));
    const inWindow = supplyDoc('ins-kraft-180', {
      name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42, active: true, userId: 'dono-1',
    });
    const inactive = supplyDoc('ins-inativo', {
      name: 'Insumo Inativo', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'dono-1',
    });
    const outsideWindow = supplyDoc('ins-kraft-250', {
      name: 'Papel Kraft 250g', category: 'Papéis', unit: 'm', unitCost: 4.2, currentStock: 10, active: true, userId: 'dono-1',
    });
    // Janela de 100 do admin: 98 genéricos + Kraft 180g + 1 inativo.
    // O Kraft 250g (ativo) é o doc 101: fora da janela.
    const { deps, generateContent } = makeRealSuppliesDeps([...fillers, inWindow, inactive, outsideWindow]);
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(adminRequest('quanto custa papel kraft?'));
    // Com a janela possivelmente truncada, o comportamento seguro é o
    // refinamento — nunca o preço do único match da amostra.
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('3,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('proprietário: item ativo fora da janela de 50 (encolhida por inativos) NÃO vira "não encontrei" confiante', async () => {
    const fillers = Array.from({ length: 49 }, (_, i) => supplyDoc(`ins-own-${i}`, {
      name: `Insumo Próprio ${i}`, category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 1, active: true, userId: 'dono-1',
    }));
    const inactive = supplyDoc('ins-own-inativo', {
      name: 'Insumo Próprio Inativo', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 0, active: false, userId: 'dono-1',
    });
    const outsideWindow = supplyDoc('ins-especial', {
      name: 'Papel Especial 300g', category: 'Papéis', unit: 'un', unitCost: 7.9, currentStock: 5, active: true, userId: 'dono-1',
    });
    const otherUser = supplyDoc('ins-alheio', {
      name: 'Insumo Alheio', category: 'Diversos', unit: 'un', unitCost: 1, currentStock: 1, active: true, userId: 'outro-1',
    });
    // Janela do proprietário (where userId + limit 50): 49 ativos +
    // 1 inativo = 50 docs; o Papel Especial é o 51º do próprio dono.
    const { deps, generateContent } = makeRealSuppliesDeps([otherUser, ...fillers, inactive, outsideWindow]);
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(ownerRequest('quanto custa o papel especial 300g?', { pricing: { view: true } }));
    // O item EXISTE e é do dono: "Não encontrei" confiante é a
    // resposta errada — o esperado é refinamento/parcialidade.
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });
});
