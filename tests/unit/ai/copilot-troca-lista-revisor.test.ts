import { describe, expect, it, vi } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — TROCA DE FONTE A PARTIR DE LISTA
 * (branch feat/copiloto-troca-fonte-lista, pós-#377).
 *
 * Arquivo nascido como os ataques do revisor independente sobre a
 * troca de fonte a partir de lista em parseCatalogFollowUp
 * (dynamicCatalogQueries.js): pares e cadeias de troca com seed,
 * troca que não pode capturar consulta nova com item/termo
 * explícito, reconstrução sem seed pelo contexto mais recente e
 * permissão da fonte destino no handler. Cada bloco declara a
 * célula da matriz e o comportamento esperado.
 *
 * A rodada confirmou 1 achado P3, corrigido pelo implementador: na
 * reconstrução sem seed, uma troca de ITEM intermediária após uma
 * lista atualizava lastLookup mas não limpava lastWasList — a
 * troca de fonte final mirava a lista velha (item → lista → "e o
 * papel kraft?" → "e no catálogo?" devolvia a lista trocada, e
 * "e na lojinha?" devolvia null). Os dois casos estão no bloco de
 * reconstrução sem seed. NÃO apagar nem enfraquecer testes deste
 * arquivo: ele é a rede de regressão permanente desta revisão.
 */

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

const ownerRequest = (message: string, permissions: any, extra: any = {}) => ({
  auth: { uid: 'dono-1' },
  authProfile: { role: 'user', active: true, permissions },
  data: { message, ...extra },
});

const catalogProducts = [
  { id: 'prod-caixa-kraft', name: 'Caixa Kraft 15x15', unitPrice: 12.5, category: 'Embalagens', leadTimeDays: 3 },
  { id: 'prod-convite', name: 'Convite de Casamento', unitPrice: 8.9, category: 'Convites', leadTimeDays: 7 },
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
    toolsExecutor,
  };
}

describe('REVISOR: troca de fonte a partir de lista — pares e cadeias com seed', () => {
  it('store → supply direto (par não coberto pelo implementador)', () => {
    const seed = { kind: 'store_list', source: 'store', term: 'caixas', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e nos insumos?', [], seed)).toMatchObject({
      kind: 'search_list', source: 'supply', term: 'caixas', offset: 0,
    });
  });

  it('cadeia de trocas com seed: store → catálogo → insumos, termo preservado', () => {
    const seed = { kind: 'store_list', source: 'store', term: 'caixas', limit: 10, offset: 0 };
    const step1 = parseCatalogFollowUp('e no catálogo?', [], seed);
    expect(step1).toMatchObject({ kind: 'search_list', source: 'catalog', term: 'caixas', offset: 0 });
    const step2 = parseCatalogFollowUp('e nos insumos?', [], step1);
    expect(step2).toMatchObject({ kind: 'search_list', source: 'supply', term: 'caixas', offset: 0 });
    const step3 = parseCatalogFollowUp('e na lojinha?', [], step2);
    expect(step3).toMatchObject({ kind: 'store_list', source: 'store', term: 'caixas', offset: 0 });
  });

  it('round-trip da lista trocada PARA a lojinha preserva o termo', () => {
    const seed = { kind: 'search_list', source: 'catalog', term: 'caixas', limit: 10, offset: 10 };
    const swapped = parseCatalogFollowUp('e na lojinha?', [], seed);
    expect(swapped).toMatchObject({ kind: 'store_list', source: 'store', term: 'caixas', offset: 0 });
    const restored = catalogPlanFromSerialized(serializeCatalogPlan(swapped));
    expect(restored).toMatchObject({ kind: 'store_list', source: 'store', term: 'caixas', offset: 0 });
    // E pagina na fonte nova.
    expect(parseCatalogFollowUp('mostra mais', [], restored)).toMatchObject({
      kind: 'store_list', source: 'store', offset: 10,
    });
  });

  it('"mostra mais 5" DEPOIS da troca usa o limite pedido na fonte nova', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    const swapped = parseCatalogFollowUp('e no catálogo?', [], seed);
    expect(parseCatalogFollowUp('mostra mais 5', [], swapped)).toMatchObject({
      kind: 'search_list', source: 'catalog', limit: 5, offset: 10,
    });
  });
});

describe('REVISOR: troca NÃO pode capturar consulta nova com item/termo explícito', () => {
  // Mesma classe corrigida para ITEM na rodada 2 do PR #377: a troca
  // de fonte só vale para a frase referencial pura. Se a mensagem traz
  // um item novo explícito, quem manda é a consulta nova — não a lista
  // antiga com o termo antigo.
  it('seed de lista + "e na lojinha, quanto custa a caneca?" NÃO devolve a lista trocada', () => {
    const seed = { kind: 'search_list', source: 'catalog', term: 'caixas', limit: 10, offset: 0 };
    const plan = parseCatalogFollowUp('e na lojinha, quanto custa a caneca?', [], seed);
    // Esperado: null (o parser direto resolve item_lookup da caneca na
    // lojinha) — nunca a store_list com o termo antigo 'caixas'.
    expect(plan).toBeNull();
  });

  it('seed de lista + "e no catálogo, quais os preços dos papéis?" NÃO troca com o termo antigo', () => {
    const seed = { kind: 'store_list', source: 'store', term: 'caixas', limit: 10, offset: 0 };
    const plan = parseCatalogFollowUp('e no catálogo, quais os preços dos papéis?', [], seed);
    expect(plan).toBeNull();
  });

  it('handler: após lista do catálogo, "e na lojinha, quanto custa a caneca?" responde a CANECA', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais os preços dos produtos do catálogo?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    const second = await handler(adminRequest('e na lojinha, quanto custa a caneca?', {
      history: [
        { role: 'user', text: 'quais os preços dos produtos do catálogo?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'catalog', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Caneca Personalizada');
    expect(second.reply).toContain('32,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('REVISOR: reconstrução sem seed — contexto mais recente', () => {
  it('item DEPOIS de lista: a troca se aplica ao ITEM, não à lista antiga', () => {
    const history = [
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'quanto custa a caixa kraft 15x15?' },
    ];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft 15x15',
    });
  });

  it('lista DEPOIS de item: a troca se aplica à LISTA, não ao item antigo', () => {
    const history = [
      { role: 'user', text: 'quanto custa o convite de casamento?' },
      { role: 'user', text: 'quais os preços das caixas na lojinha?' },
    ];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas', offset: 0,
    });
  });

  it('troca de item intermediária após lista: o contexto mais recente é o ITEM trocado', () => {
    // Sequência real: item → lista → "e o papel kraft?" (troca de item,
    // respondida com o item) → "e no catálogo?" deve mirar o papel
    // kraft no catálogo, não a lista da lojinha de dois turnos atrás.
    const history = [
      { role: 'user', text: 'quanto custa a caixa kraft 15x15?' },
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'e o papel kraft?' },
    ];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'papel kraft',
    });
  });

  it('variante do mesmo defeito: troca de item após lista e a mensagem pede a LOJINHA (fonte da lista)', () => {
    // Com a lista da lojinha "ativa" para sempre, a troca final cai em
    // swapListPlanSource(store→store) = null e a conversa perde a rota
    // determinística — quando o esperado é o item trocado na lojinha.
    const history = [
      { role: 'user', text: 'quanto custa a caixa kraft 15x15?' },
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'e o papel kraft?' },
    ];
    expect(parseCatalogFollowUp('e na lojinha?', history)).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'papel kraft',
    });
  });

  it('duas trocas intermediárias: lojinha → catálogo → (mensagem) insumos', () => {
    const history = [
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'e no catálogo?' },
    ];
    expect(parseCatalogFollowUp('e nos insumos?', history)).toMatchObject({
      kind: 'search_list', source: 'supply', offset: 0,
    });
  });

  it('troca intermediária para a MESMA fonte não corrompe a lista ativa', () => {
    const history = [
      { role: 'user', text: 'quais os preços das caixas na lojinha?' },
      { role: 'user', text: 'e na lojinha?' },
    ];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas', offset: 0,
    });
  });

  it('"e nos insumos?" sem seed com item por cima de lista antiga segue no item (null)', () => {
    const history = [
      { role: 'user', text: 'o que tem na lojinha?' },
      { role: 'user', text: 'quanto custa a caixa kraft 15x15?' },
    ];
    expect(parseCatalogFollowUp('e nos insumos?', history)).toBeNull();
  });
});

describe('REVISOR: permissão da fonte destino na troca (handler)', () => {
  it('troca catálogo → lojinha SEM permissão de lojinha não vaza a vitrine', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    // Dono com concessão explícita de produtos, SEM store/storeProducts.
    const perms = { products: { view: true } };
    const first = await handler(ownerRequest('quais os preços dos produtos do catálogo?', perms));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    // Contrato da rota (igual ao da consulta direta, suíte 3A): a
    // recusa é um reject permission-denied ANTES de chamar o executor
    // da fonte — nada da vitrine é lido nem vazado.
    await expect(handler(ownerRequest('e na lojinha?', perms, {
      history: [
        { role: 'user', text: 'quais os preços dos produtos do catálogo?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'catalog', references: first.references },
    }))).rejects.toMatchObject({ code: 'permission-denied', message: expect.stringContaining('lojinha') });
    expect(toolsExecutor.executeListStoreProducts).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('troca lojinha → insumos equivale à consulta DIRETA de insumos no mesmo perfil', async () => {
    // Semântica herdada da 3A (espelho do executor): a leitura do
    // módulo pricing é concedida por padrão ao perfil comum sem a
    // chave — a troca não pode ser NEM mais permissiva NEM mais
    // restritiva que a consulta direta equivalente.
    const { deps, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const perms = { storeProducts: { view: true } };
    const first = await handler(ownerRequest('o que tem na lojinha?', perms));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    const direct = await handler(ownerRequest('quais os preços dos insumos?', perms));
    const directCalls = (toolsExecutor.executeListSupplies as any).mock.calls.length;
    const second = await handler(ownerRequest('e nos insumos?', perms, {
      history: [
        { role: 'user', text: 'o que tem na lojinha?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'storefront', references: first.references },
    }));
    const swapCalls = (toolsExecutor.executeListSupplies as any).mock.calls.length;
    // A troca chama o executor de insumos exatamente como a direta
    // chamou (1×) — nenhum acesso novo criado pela troca.
    expect(directCalls).toBe(1);
    expect(swapCalls - directCalls).toBe(1);
    expect(second).toMatchObject({ success: true, deterministicRoute: direct.deterministicRoute });
  });
});
