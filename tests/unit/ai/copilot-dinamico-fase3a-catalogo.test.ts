import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseCatalogQuery,
  parseCatalogFollowUp,
  resolveCatalogItem,
  serializeCatalogPlan,
  catalogPlanFromSerialized,
} = require('../../../functions/ai/dynamicCatalogQueries');
const { classifyIntent } = require('../../../functions/ai/telemetryIntent');
const { sanitizeClientContext } = require('../../../functions/ai/conversationContext');
const { AiToolsExecutor } = require('../../../functions/ai/tools');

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

// ---------- Fixtures fictícias de catálogo/insumos/modelos/lojinha ----------
const catalogProducts = [
  { id: 'prod-caixa-kraft', name: 'Caixa Kraft 15x15', unitPrice: 12.5, category: 'Embalagens', leadTimeDays: 3 },
  { id: 'prod-caixa-branca', name: 'Caixa Branca 20x20', unitPrice: 18, category: 'Embalagens', leadTimeDays: 5 },
  { id: 'prod-convite', name: 'Convite de Casamento', unitPrice: 8.9, category: 'Convites', leadTimeDays: 7 },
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
  { id: 'loja-quadro', name: 'Quadro Decorativo', price: 89, category: 'Decoração', status: 'paused', leadTimeDays: 6 },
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
      const sliced = filtered.slice(0, limit);
      return { success: true, totalCount: sliced.length, products: sliced };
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

describe('Copiloto dinâmico fase 3A: parser de catálogo/lojinha', () => {
  it('casa preço e existência de item nomeado, com fonte certa', () => {
    expect(parseCatalogQuery('Quanto custa a caixa kraft 15x15?')).toMatchObject({
      kind: 'item_lookup', source: 'auto', nameQuery: 'caixa kraft 15x15', intent: 'price',
    });
    expect(parseCatalogQuery('Qual o preço do convite de casamento?')).toMatchObject({
      kind: 'item_lookup', nameQuery: 'convite de casamento', intent: 'price',
    });
    expect(parseCatalogQuery('quanto custa o insumo papel kraft 180g?')).toMatchObject({
      kind: 'item_lookup', source: 'supply', nameQuery: 'papel kraft 180g',
    });
    expect(parseCatalogQuery('quanto custa a caixa kraft 15x15 na lojinha?')).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'caixa kraft 15x15',
    });
    expect(parseCatalogQuery('tem papel kraft?')).toMatchObject({
      kind: 'item_lookup', intent: 'existence', nameQuery: 'papel kraft',
    });
    expect(parseCatalogQuery('vocês fazem convite de casamento?')).toMatchObject({
      kind: 'item_lookup', intent: 'existence', nameQuery: 'convite de casamento',
    });
    expect(parseCatalogQuery('quais produtos estão na lojinha?')).toMatchObject({ kind: 'store_list', source: 'store' });
    expect(parseCatalogQuery('o que tem na vitrine?')).toMatchObject({ kind: 'store_list', source: 'store' });
    expect(parseCatalogQuery('quais os preços dos papéis?')).toMatchObject({
      kind: 'search_list', term: 'papeis',
    });
  });

  it('marcador “insumos” não vira termo de busca na lista (regressão Codex PR #377)', () => {
    // O branch de lista mantinha "insumos" como termo e o filtro por
    // nome/categoria excluía itens existentes ("Papel Kraft"),
    // respondendo "nenhum item encontrado".
    expect(parseCatalogQuery('quais os preços dos insumos?')).toMatchObject({
      kind: 'search_list', source: 'supply', term: '',
    });
    expect(parseCatalogQuery('quais os preços dos insumos papel kraft?')).toMatchObject({
      kind: 'search_list', source: 'supply', term: 'papel kraft',
    });
    // Marcador + resto que não é termo válido não vira lista genérica.
    expect(parseCatalogQuery('quais os preços dos insumos de festa?')).toBeNull();
  });

  it('marcador “no catálogo” não vira parte do nome do item (regressão Codex PR #377)', () => {
    // Só os marcadores de lojinha eram removidos: o planner buscava o
    // nome literal "caixa kraft 15x15 no catalogo" e respondia "Não
    // encontrei" com o produto existindo.
    expect(parseCatalogQuery('quanto custa a caixa kraft 15x15 no catálogo?')).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft 15x15',
    });
    expect(parseCatalogQuery('quanto custa a caixa kraft 15x15 do catálogo?')).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft 15x15',
    });
    expect(parseCatalogQuery('tem caixa kraft no catálogo?')).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft', intent: 'existence',
    });
    // "Catálogo" DENTRO do nome não é marcador: só a construção
    // posicional no fim da frase é removida — o nome sai inteiro.
    expect(parseCatalogQuery('quanto custa o catálogo de amostras?')).toMatchObject({
      kind: 'item_lookup', source: 'auto', nameQuery: 'catalogo de amostras',
    });
    expect(parseCatalogQuery('quanto custa a caixa do catálogo de ofertas?')).toMatchObject({
      kind: 'item_lookup', source: 'auto', nameQuery: 'caixa do catalogo de ofertas',
    });
  });

  it('lista da lojinha retém o termo pedido (regressão Codex PR #377)', () => {
    // O branch retornava store_list sem filtro antes de extrair o
    // termo: a resposta listava a vitrine inteira.
    expect(parseCatalogQuery('quais os preços das caixas na lojinha?')).toMatchObject({
      kind: 'store_list', source: 'store', term: 'caixas',
    });
    // Sem termo pedido, a lista continua sendo a vitrine sem filtro.
    const unfiltered = parseCatalogQuery('o que tem na lojinha?');
    expect(unfiltered).toMatchObject({ kind: 'store_list', source: 'store' });
    expect((unfiltered as any).term).toBeUndefined();
    // O termo sobrevive à serialização da referência: o "mostra mais"
    // pagina a busca filtrada, não a vitrine inteira.
    const plan = parseCatalogQuery('quais os preços das caixas na lojinha?');
    expect(catalogPlanFromSerialized(serializeCatalogPlan(plan))).toMatchObject({
      kind: 'store_list', source: 'store', term: 'caixas',
    });
  });

  it('follow-up com item novo explícito não é capturado pela troca de fonte (regressão Codex PR #377)', () => {
    const seed = {
      kind: 'item', source: 'catalog', itemId: 'prod-caixa-kraft',
      itemName: 'Caixa Kraft 15x15', intent: 'price',
    };
    // "e na lojinha, quanto custa a caneca?" pergunta pela CANECA: o
    // follow-up devolve null e quem responde é o parser direto.
    expect(parseCatalogFollowUp('e na lojinha, quanto custa a caneca?', [], seed)).toBeNull();
    expect(parseCatalogQuery('e na lojinha, quanto custa a caneca?')).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'caneca',
    });
    // Troca de fonte pura continua mantendo o item atual.
    expect(parseCatalogFollowUp('e na lojinha?', [], seed)).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'Caixa Kraft 15x15',
    });
  });

  it('follow-up genérico não captura pedido de lista novo (regressão Codex PR #377)', () => {
    const seed = {
      kind: 'item', source: 'catalog', itemId: 'prod-caixa-kraft',
      itemName: 'Caixa Kraft 15x15', intent: 'price',
    };
    // "e quais os preços das caixas na lojinha?" é uma LISTA nova que
    // se resolve sozinha: o follow-up devolve null e o parser direto
    // produz o store_list filtrado. Sem a guarda, o ramo genérico de
    // troca de item procurava a frase inteira como nome de item na
    // fonte anterior e respondia "Não encontrei" — a guarda existente
    // só contemplava planos item_lookup.
    expect(parseCatalogFollowUp('e quais os preços das caixas na lojinha?', [], seed)).toBeNull();
    expect(parseCatalogQuery('e quais os preços das caixas na lojinha?')).toMatchObject({
      kind: 'store_list', source: 'store', term: 'caixas',
    });
    // Lista interna nova (search_list com termo) também escapa.
    expect(parseCatalogFollowUp('e quais os preços dos papéis?', [], seed)).toBeNull();
    expect(parseCatalogQuery('e quais os preços dos papéis?')).toMatchObject({
      kind: 'search_list', term: 'papeis',
    });
    // Follow-ups referenciais verdadeiros continuam no follow-up:
    // troca de fonte pura mantém o item; preço pronominal relê por id.
    expect(parseCatalogFollowUp('e na lojinha?', [], seed)).toMatchObject({
      kind: 'item_lookup', source: 'store', nameQuery: 'Caixa Kraft 15x15',
    });
    expect(parseCatalogFollowUp('e quanto custa ele?', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-kraft',
    });
  });

  it('follow-up “e no catálogo?” preserva o escopo catalog na troca de fonte (regressão Codex PR #377)', () => {
    const seed = {
      kind: 'item', source: 'store', itemId: 'loja-caixa-kraft',
      itemName: 'Caixa Kraft 15x15', intent: 'price',
    };
    // Com seed: a consulta direta "...no catálogo" produz source
    // 'catalog', mas a troca de fonte do follow-up degradava para
    // 'auto' — o handler somava insumos e modelos à busca.
    expect(parseCatalogFollowUp('e no catálogo?', [], seed)).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'Caixa Kraft 15x15',
    });
    expect(parseCatalogFollowUp('e internamente?', [], seed)).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'Caixa Kraft 15x15',
    });
    // Sem seed (reconstrução do histórico): o mesmo escopo explícito.
    const history = [
      { role: 'user', text: 'quanto custa a caixa kraft 15x15 na lojinha?' },
      { role: 'assistant', text: 'resposta anterior' },
    ];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'caixa kraft 15x15',
    });
    // A troca para a lojinha já era fonte única e continua 'store'.
    const catalogSeed = {
      kind: 'item', source: 'catalog', itemId: 'prod-caixa-kraft',
      itemName: 'Caixa Kraft 15x15', intent: 'price',
    };
    expect(parseCatalogFollowUp('e na lojinha?', [], catalogSeed)).toMatchObject({
      kind: 'item_lookup', source: 'store',
    });
  });

  it('troca de item retém o escopo explícito gravado na referência (regressão Codex PR #377)', () => {
    // A referência serializada gravava só a fonte do item RESOLVIDO:
    // "consulta ampla que achou um produto" e "consulta explicitamente
    // escopada ao catálogo que achou o mesmo produto" viravam a mesma
    // referência, e a troca de item degradava qualquer seed
    // não-lojinha para 'auto' — "e o papel kraft?" depois de "...no
    // catálogo?" respondia o custo do INSUMO, que não existe como
    // produto. A referência agora grava o escopo PEDIDO (scope),
    // distinto da fonte do item.
    const catalogSeed = catalogPlanFromSerialized(serializeCatalogPlan({
      kind: 'item_lookup', itemId: 'prod-caixa-kraft', itemName: 'Caixa Kraft 15x15',
      source: 'catalog', scope: 'catalog', intent: 'price',
    }));
    expect(catalogSeed).toMatchObject({ kind: 'item', source: 'catalog', scope: 'catalog' });
    expect(parseCatalogFollowUp('e o papel kraft?', [], catalogSeed)).toMatchObject({
      kind: 'item_lookup', source: 'catalog', nameQuery: 'papel kraft',
    });
    // Espelho: escopo explícito de insumos também é retido na troca.
    const supplySeed = catalogPlanFromSerialized(serializeCatalogPlan({
      kind: 'item_lookup', itemId: 'ins-papel-kraft', itemName: 'Papel Kraft 180g',
      source: 'supply', scope: 'supply', intent: 'price',
    }));
    expect(parseCatalogFollowUp('e a caixa branca?', [], supplySeed)).toMatchObject({
      kind: 'item_lookup', source: 'supply', nameQuery: 'caixa branca',
    });
    // Guarda: consulta genuinamente ampla continua ampla na troca — o
    // item resolvido era do catálogo, mas o escopo pedido era 'auto'.
    const autoSeed = catalogPlanFromSerialized(serializeCatalogPlan({
      kind: 'item_lookup', itemId: 'prod-caixa-kraft', itemName: 'Caixa Kraft 15x15',
      source: 'catalog', scope: 'auto', intent: 'price',
    }));
    expect(autoSeed).toMatchObject({ kind: 'item', source: 'catalog', scope: 'auto' });
    expect(parseCatalogFollowUp('e o papel kraft?', [], autoSeed)).toMatchObject({
      kind: 'item_lookup', source: 'auto', nameQuery: 'papel kraft',
    });
    // Referência legada (sem o campo scope) mantém o comportamento
    // anterior na troca: lojinha fica lojinha; o resto é amplo.
    const legacySeed = catalogPlanFromSerialized({
      mode: 'item', source: 'catalog', itemId: 'prod-caixa-kraft', name: 'caixa kraft 15x15', intent: 'price',
    });
    expect(parseCatalogFollowUp('e o papel kraft?', [], legacySeed)).toMatchObject({
      kind: 'item_lookup', source: 'auto',
    });
    // A seleção pós-esclarecimento herda o escopo da referência
    // ambígua, para a troca de item seguinte não alargar a consulta.
    const ambiguousSeed = catalogPlanFromSerialized(serializeCatalogPlan({
      kind: 'ambiguous',
      candidates: [{ source: 'catalog', id: 'prod-caixa-kraft', name: 'Caixa Kraft 15x15' }],
      nameQuery: 'caixa',
      scope: 'catalog',
    }));
    expect(parseCatalogFollowUp('a primeira', [], ambiguousSeed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-kraft', scope: 'catalog',
    });
  });

  it('lista com marcador “no catálogo” preserva a fonte catalog no plano e na referência (regressão Codex PR #377)', () => {
    // O marcador final era removido do termo, mas o plano ficava
    // source 'auto' e a execução misturava catálogo, insumos e
    // modelos na mesma lista.
    expect(parseCatalogQuery('quais os preços das caixas no catálogo?')).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas',
    });
    // O escopo sobrevive à serialização/restauração da referência:
    // o "mostra mais" pagina a mesma lista, só do catálogo.
    const plan = parseCatalogQuery('quais os preços das caixas no catálogo?');
    expect(catalogPlanFromSerialized(serializeCatalogPlan(plan))).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas',
    });
    // Sem o marcador, a lista continua 'auto' (fontes internas somadas).
    expect(parseCatalogQuery('quais os preços das caixas?')).toMatchObject({
      kind: 'search_list', source: 'auto', term: 'caixas',
    });
  });

  it('não casa manual, escrita, análise, estimativa nem outros domínios', () => {
    expect(parseCatalogQuery('Como publicar produtos em lote por fotos na lojinha?')).toBeNull();
    expect(parseCatalogQuery('Como criar pedidos e vincular minha voz pela Alexa?')).toBeNull();
    expect(parseCatalogQuery('cadastre um produto novo no catálogo')).toBeNull();
    expect(parseCatalogQuery('qual produto compensa mais?')).toBeNull();
    expect(parseCatalogQuery('quanto cobrar por uma caixa personalizada?')).toBeNull();
    expect(parseCatalogQuery('quanto custa pra fazer um convite?')).toBeNull();
    expect(parseCatalogQuery('quanto custa um topo shaker?')).toBeNull();
    expect(parseCatalogQuery('quanto custa o pedido da Maria Silva?')).toBeNull();
    expect(parseCatalogQuery('quais são os pedidos da lojinha?')).toBeNull();
    expect(parseCatalogQuery('resumo do dia')).toBeNull();
    expect(parseCatalogQuery('quem está devendo?')).toBeNull();
    expect(parseCatalogQuery('qual o preço dos produtos do catálogo?')).toBeNull();
  });
});

describe('Copiloto dinâmico fase 3A: resolução de nome em camadas', () => {
  const candidates = [
    { source: 'catalog', id: 'prod-caixa-kraft', name: 'Caixa Kraft 15x15', price: 12.5 },
    { source: 'catalog', id: 'prod-caixa-branca', name: 'Caixa Branca 20x20', price: 18 },
    { source: 'pricing_model', id: 'mod-caixa', name: 'Caixa Personalizada', price: 22 },
    { source: 'supply', id: 'ins-papel-kraft', name: 'Papel Kraft 180g', price: 3.5 },
    { source: 'supply', id: 'ins-papel-couche', name: 'Papel Couché 250g', price: 1.2 },
  ];

  it('exata vence; prefixo único resolve; substring é último recurso', () => {
    expect(resolveCatalogItem('caixa kraft 15x15', candidates)).toMatchObject({ status: 'found', item: { id: 'prod-caixa-kraft' } });
    expect(resolveCatalogItem('convite', [
      { source: 'catalog', id: 'prod-convite', name: 'Convite de Casamento', price: 8.9 },
    ])).toMatchObject({ status: 'found' });
    expect(resolveCatalogItem('couche', candidates)).toMatchObject({ status: 'found', item: { id: 'ins-papel-couche' } });
  });

  it('2+ candidatos plausíveis viram ambiguidade, nunca escolha silenciosa', () => {
    const caixa = resolveCatalogItem('caixa', candidates);
    expect(caixa.status).toBe('ambiguous');
    expect(caixa.candidates).toHaveLength(3);
    const papel = resolveCatalogItem('papel', candidates);
    expect(papel.status).toBe('ambiguous');
    expect(papel.candidates.map((c: any) => c.id)).toEqual(['ins-papel-kraft', 'ins-papel-couche']);
    const kraft = resolveCatalogItem('kraft', candidates);
    expect(kraft.status).toBe('ambiguous');
    expect(kraft.candidates.map((c: any) => c.id).sort()).toEqual(['ins-papel-kraft', 'prod-caixa-kraft']);
  });

  it('inexistente declara não encontrado', () => {
    expect(resolveCatalogItem('agenda planner', candidates).status).toBe('not_found');
  });
});

describe('Copiloto dinâmico fase 3A: handler', () => {
  it('preço de item nomeado responde do catálogo, sem Gemini, com fonte rotulada', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('12,50');
    expect(result.reply).toContain('no catálogo');
    expect(generateContent).not.toHaveBeenCalled();
    const ref = result.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'item', source: 'catalog', itemId: 'prod-caixa-kraft' });
  });

  it('preço de insumo sai com unidade e estoque do executor', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa o insumo papel kraft 180g?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('3,50/m');
    expect(result.reply).toContain('insumo');
    expect(result.reply).toContain('estoque atual: 42 m');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('mesmo item na lojinha tem preço e rota próprios (fonte distinta)', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa kraft 15x15 na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('15,90');
    expect(result.reply).toContain('na lojinha');
  });

  it('item inexistente declara que não achou, sem Gemini e sem prometer cadastro', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a agenda planner 2027?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('ambiguidade vira esclarecimento com candidatos e preços; seleção resolve', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(first.reply).toContain('Caixa Kraft 15x15');
    expect(first.reply).toContain('Caixa Branca 20x20');
    expect(first.reply).toContain('Caixa Personalizada');
    expect(generateContent).not.toHaveBeenCalled();

    const second = await handler(adminRequest('a primeira', {
      history: [
        { role: 'user', text: 'quanto custa caixa?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Caixa Kraft 15x15');
    expect(second.reply).toContain('12,50');
  });

  it('lista da lojinha mostra só ativos, com total honesto', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quais produtos estão na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('Encontrei 2 produto(s) ativo(s)');
    expect(result.reply).toContain('Caneca Personalizada');
    expect(result.reply).not.toContain('Quadro Decorativo');
  });

  it('produto pausado na lojinha é encontrado, mas declarado fora da vitrine', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa o quadro decorativo na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('89,00');
    expect(result.reply).toContain('não está ativo na vitrine');
  });

  it('lista por termo soma as fontes internas com preços rotulados', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quais os preços dos papéis?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Papel Kraft 180g');
    expect(result.reply).toContain('Papel Couché 250g');
    expect(result.reply).toContain('3,50/m');
  });

  it('busca truncada pede refinamento em vez de concluir sobre a amostra', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({
      id: `prod-generico-${i}`, name: `Genérico ${i}`, unitPrice: 1, category: 'Vários', leadTimeDays: 1,
    }));
    const { deps, generateContent } = makeDeps({
      executeListProducts: vi.fn(async () => ({ success: true, totalCount: many.length, products: many })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a agenda planner 2027?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up “e na lojinha?” troca a fonte mantendo o item (com referência)', async () => {
    const { deps } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    const second = await handler(adminRequest('e na lojinha?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('15,90');
    expect(second.reply).toContain('na lojinha');
  });

  it('follow-up “e na lojinha?” sem referência reconstrói do histórico', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('e na lojinha?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: 'resposta anterior' },
      ],
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('15,90');
  });

  it('follow-up “e no catálogo?” após a lojinha NÃO responde o insumo homônimo (regressão Codex PR #377)', async () => {
    // "Papel Kraft 180g" é vendido na lojinha e existe como INSUMO,
    // mas NÃO é produto do catálogo. Com a troca de fonte degradada
    // para 'auto', o handler somava os insumos e respondia o custo do
    // insumo (R$ 3,50/m) como se o item estivesse no catálogo.
    const storeWithSupplyName = [
      ...storeProducts,
      { id: 'loja-papel-kraft', name: 'Papel Kraft 180g', price: 6.9, category: 'Papéis', status: 'active', leadTimeDays: 2 },
    ];
    const { deps, generateContent } = makeDeps({
      executeListStoreProducts: vi.fn(async (args: any) => {
        const filtered = byTerm(storeWithSupplyName, args?.searchTerm, (p) => `${p.name} ${p.category}`);
        const limit = Math.min(50, Math.max(1, Number(args?.limit) || 20));
        return { success: true, totalCount: filtered.length, products: filtered.slice(0, limit) };
      }),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o papel kraft 180g na lojinha?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(first.reply).toContain('6,90');
    const second = await handler(adminRequest('e no catálogo?', {
      history: [
        { role: 'user', text: 'quanto custa o papel kraft 180g na lojinha?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).toContain('no catálogo');
    expect(second.reply).not.toContain('3,50');
    expect(second.reply).not.toContain('insumo');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up “e no catálogo?” sem referência mantém o escopo catalog (regressão Codex PR #377)', async () => {
    const storeWithSupplyName = [
      ...storeProducts,
      { id: 'loja-papel-kraft', name: 'Papel Kraft 180g', price: 6.9, category: 'Papéis', status: 'active', leadTimeDays: 2 },
    ];
    const { deps, generateContent } = makeDeps({
      executeListStoreProducts: vi.fn(async (args: any) => {
        const filtered = byTerm(storeWithSupplyName, args?.searchTerm, (p) => `${p.name} ${p.category}`);
        const limit = Math.min(50, Math.max(1, Number(args?.limit) || 20));
        return { success: true, totalCount: filtered.length, products: filtered.slice(0, limit) };
      }),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('e no catálogo?', {
      history: [
        { role: 'user', text: 'quanto custa o papel kraft 180g na lojinha?' },
        { role: 'assistant', text: 'resposta anterior' },
      ],
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Não encontrei');
    expect(result.reply).toContain('no catálogo');
    expect(result.reply).not.toContain('3,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up “e a caneca?” troca o item mantendo a fonte lojinha', async () => {
    const { deps } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa a caixa kraft 15x15 na lojinha?'));
    const second = await handler(adminRequest('e a caneca personalizada?', {
      history: [
        { role: 'user', text: 'quanto custa a caixa kraft 15x15 na lojinha?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'storefront', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('32,00');
  });

  it('troca de item após consulta escopada ao catálogo NÃO responde o insumo homônimo (regressão Codex PR #377)', async () => {
    // Caso do Codex: "quanto custa a caixa kraft no catálogo?" resolve
    // o produto; a referência gravava só a fonte do item resolvido e a
    // troca de item degradava o seed para 'auto' — "e o papel kraft?"
    // somava os insumos e respondia o custo do Papel Kraft
    // (R$ 3,50/m), que NÃO existe como produto do catálogo.
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa a caixa kraft 15x15 no catálogo?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(first.reply).toContain('12,50');
    const ref = first.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'item', source: 'catalog', scope: 'catalog' });

    const second = await handler(adminRequest('e o papel kraft?', {
      history: [
        { role: 'user', text: 'quanto custa a caixa kraft 15x15 no catálogo?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).toContain('no catálogo');
    expect(second.reply).not.toContain('3,50');
    expect(second.reply).not.toContain('insumo');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('troca de item após consulta escopada a insumos NÃO responde o produto do catálogo (regressão Codex PR #377)', async () => {
    // Espelho do caso do Codex: o escopo explícito de insumos também
    // era perdido na troca de item, que voltava 'auto' e respondia o
    // preço do produto do catálogo.
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa o insumo papel kraft 180g?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(first.reply).toContain('3,50/m');
    const ref = first.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'item', source: 'supply', scope: 'supply' });

    const second = await handler(adminRequest('e a caixa branca 20x20?', {
      history: [
        { role: 'user', text: 'quanto custa o insumo papel kraft 180g?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Não encontrei');
    expect(second.reply).toContain('nos insumos');
    expect(second.reply).not.toContain('18,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('troca de item após consulta ampla continua ampla (guarda da regressão Codex PR #377)', async () => {
    // A consulta sem fonte nomeada resolveu um produto do catálogo,
    // mas o escopo pedido era 'auto': a troca de item NÃO pode
    // estreitar para a fonte do item resolvido — o insumo continua
    // achável na troca.
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    const ref = first.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'item', source: 'catalog', scope: 'auto' });

    const second = await handler(adminRequest('e o papel kraft 180g?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Papel Kraft 180g');
    expect(second.reply).toContain('3,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('escopo explícito sobrevive ao esclarecimento: seleção e troca seguinte mantêm o catálogo (regressão Codex PR #377)', async () => {
    // A ambiguidade nasceu de consulta escopada ao catálogo: a
    // referência ambígua grava o escopo, a seleção o herda no plano
    // por id e a referência de item resultante mantém 'catalog' — a
    // troca de item seguinte não alarga para os insumos.
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa no catálogo?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(first.reply).toContain('Caixa Kraft 15x15');
    expect(first.reply).toContain('Caixa Branca 20x20');
    expect(first.reply).not.toContain('Caixa Personalizada');

    const second = await handler(adminRequest('a primeira', {
      history: [
        { role: 'user', text: 'quanto custa caixa no catálogo?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('12,50');
    const ref = second.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'item', scope: 'catalog' });

    const third = await handler(adminRequest('e o papel kraft?', {
      history: [
        { role: 'user', text: 'quanto custa caixa no catálogo?' },
        { role: 'assistant', text: first.reply },
        { role: 'user', text: 'a primeira' },
        { role: 'assistant', text: second.reply },
      ],
      context: { screen: 'products', references: second.references },
    }));
    expect(third).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(third.reply).toContain('Não encontrei');
    expect(third.reply).not.toContain('3,50');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('match único por nome sobre amostra truncada NÃO é aceito: pede refinamento (regressão Codex)', async () => {
    const many = [
      { id: 'prod-caixa-azul', name: 'Caixa Azul', unitPrice: 9.9, category: 'Embalagens', leadTimeDays: 2 },
      ...Array.from({ length: 99 }, (_, i) => ({
        id: `prod-generico-${i}`, name: `Genérico ${i}`, unitPrice: 1, category: 'Vários', leadTimeDays: 1,
      })),
    ];
    const { deps, generateContent } = makeDeps({
      executeListProducts: vi.fn(async () => ({ success: true, totalCount: many.length, products: many })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa azul?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('9,90');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('modelos de preço no teto de leitura (100) contam como janela truncada (regressão Codex)', async () => {
    const manyModels = Array.from({ length: 100 }, (_, i) => ({
      id: `mod-generico-${i}`, productName: `Modelo Genérico ${i}`, category: 'outros', suggestedUnitPrice: 5,
    }));
    const { deps } = makeDeps({
      executeListPricingModels: vi.fn(async () => ({ success: true, totalCount: manyModels.length, models: manyModels })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a agenda planner 2027?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('Não encontrei');
  });

  it('follow-up referencial “e quanto custa ele?” relê o preço do item atual (regressão Codex)', async () => {
    const { deps } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    for (const followUp of ['e quanto custa ele?', 'e qual o preço dele?']) {
      const second = await handler(adminRequest(followUp, {
        history: [
          { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
          { role: 'assistant', text: first.reply },
        ],
        context: { screen: 'products', references: first.references },
      }));
      expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
      expect(second.reply).toContain('Caixa Kraft 15x15');
      expect(second.reply).toContain('12,50');
    }
  });

  it('permissão negada em todas as fontes: erro claro, sem vazar preço', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    await expect(handler(employeeRequest('quanto custa a caixa kraft 15x15?', {
      products: { view: false }, pricing: { view: false }, storeProducts: { view: false }, store: false,
    }))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('fonte sem permissão é excluída e a exclusão é declarada no não-encontrado', async () => {
    const { deps } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(employeeRequest('quanto custa o papel kraft 180g?', {
      products: { view: true }, pricing: { view: false }, storeProducts: { view: false }, store: false,
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Não encontrei');
    expect(result.reply).toContain('Não consultei');
    expect(result.reply).toContain('insumos');
    expect(result.reply).not.toContain('3,50');
  });

  it('pergunta de manual da lojinha continua na FAQ, não no planner', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Como publicar produtos em lote por fotos na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_help' });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('referência catalog_query sobrevive à sanitização do contexto', () => {
    const now = new Date();
    const sanitized = sanitizeClientContext({
      screen: 'products',
      references: [{
        kind: 'catalog_query',
        query: serializeCatalogPlan({
          kind: 'item_lookup', itemId: 'prod-caixa-kraft', itemName: 'Caixa Kraft 15x15', source: 'catalog', intent: 'price',
        }),
        capturedAt: now.toISOString(),
      }],
    }, now);
    expect(sanitized.references).toHaveLength(1);
    expect(sanitized.references[0].query).toMatchObject({ mode: 'item', itemId: 'prod-caixa-kraft' });
    const roundTrip = catalogPlanFromSerialized(sanitized.references[0].query);
    expect(roundTrip).toMatchObject({ kind: 'item', source: 'catalog', itemId: 'prod-caixa-kraft' });
  });

  it('serialização rejeita fonte/id inválidos e plano forjado', () => {
    expect(catalogPlanFromSerialized({ mode: 'item', source: 'orders', itemId: 'x1', name: 'caixa' })).toBeNull();
    expect(catalogPlanFromSerialized({ mode: 'item', source: 'catalog', itemId: '../etc', name: 'caixa' })).toBeNull();
    expect(catalogPlanFromSerialized({ mode: 'lista-livre', term: 'caixa' })).toBeNull();
    expect(serializeCatalogPlan({ kind: 'item_lookup', itemId: 'bad id!', itemName: 'caixa', source: 'catalog' })).toBeNull();
  });

  it('follow-up de lista pagina com “mostra mais”', async () => {
    const manyStore = Array.from({ length: 12 }, (_, i) => ({
      id: `loja-item-${i}`, name: `Item Vitrine ${String(i + 1).padStart(2, '0')}`, price: 10 + i, category: 'Vários', status: 'active', leadTimeDays: 2,
    }));
    const { deps } = makeDeps({
      executeListStoreProducts: vi.fn(async (args: any) => {
        const limit = Math.min(50, Math.max(1, Number(args?.limit) || 20));
        return { success: true, totalCount: manyStore.length, products: manyStore.slice(0, limit) };
      }),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais produtos estão na lojinha?'));
    expect(first.reply).toContain('Encontrei 12 produto(s) ativo(s); mostrando 10');
    const second = await handler(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'quais produtos estão na lojinha?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'storefront', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Mostrando 11–12 de 12');
  });

  it('insumos no teto do repositório (100) contam como janela truncada (regressão Codex)', async () => {
    // getSupplies limita a leitura a 100 (admin) e o totalCount do
    // executor conta só essa amostra: total === retornados NÃO prova
    // conjunto completo.
    const manySupplies = [
      { id: 'ins-papel-kraft', name: 'Papel Kraft 180g', category: 'Papéis', unit: 'm', unitCost: 3.5, currentStock: 42 },
      ...Array.from({ length: 99 }, (_, i) => ({
        id: `ins-generico-${i}`, name: `Insumo Genérico ${i}`, category: 'Vários', unit: 'un', unitCost: 1, currentStock: 1,
      })),
    ];
    const { deps, generateContent } = makeDeps({
      executeListSupplies: vi.fn(async () => ({ success: true, totalCount: manySupplies.length, supplies: manySupplies })),
    });
    const handler = createAiAgentChatHandler(deps);
    // Match único dentro da amostra truncada não é aceito.
    const unique = await handler(adminRequest('quanto custa o insumo papel kraft 180g?'));
    expect(unique).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(unique.reply).toContain('termo mais específico');
    expect(unique.reply).not.toContain('3,50');
    // Ausência sobre a amostra truncada também não é concluída.
    const absent = await handler(adminRequest('quanto custa o insumo agenda planner?'));
    expect(absent).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(absent.reply).toContain('termo mais específico');
    expect(absent.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('lojinha no teto do repositório (50) declara parcialidade e não conclui ausência (regressão Codex)', async () => {
    // getStoreProducts limita a leitura a 50 e o totalCount conta só a
    // amostra: lista sai com aviso e item fora da janela não vira
    // "não encontrei" definitivo.
    const manyStore = Array.from({ length: 50 }, (_, i) => ({
      id: `loja-item-${i}`, name: `Item Vitrine ${String(i + 1).padStart(2, '0')}`, price: 10 + i, category: 'Vários', status: 'active', leadTimeDays: 2,
    }));
    const { deps, generateContent } = makeDeps({
      executeListStoreProducts: vi.fn(async () => ({ success: true, totalCount: manyStore.length, products: manyStore })),
    });
    const handler = createAiAgentChatHandler(deps);
    const list = await handler(adminRequest('quais produtos estão na lojinha?'));
    expect(list).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(list.reply).toContain('pode haver mais produtos fora desta lista');
    const absent = await handler(adminRequest('quanto custa a agenda planner na lojinha?'));
    expect(absent).toMatchObject({ success: true, deterministicRoute: 'store_query_clarification' });
    expect(absent.reply).toContain('termo mais específico');
    expect(absent.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('esclarecimento com nome com barra: “a primeira” é o primeiro exibido (regressão Codex)', async () => {
    const { deps } = makeDeps({
      executeListProducts: vi.fn(async () => ({
        success: true,
        totalCount: 2,
        products: [
          { id: 'prod-caixa-1515', name: 'Caixa 15/15', unitPrice: 10, category: 'Embalagens', leadTimeDays: 2 },
          { id: 'prod-caixa-azul', name: 'Caixa Azul', unitPrice: 9.9, category: 'Embalagens', leadTimeDays: 2 },
        ],
      })),
      executeListSupplies: vi.fn(async () => ({ success: true, totalCount: 0, supplies: [] })),
      executeListPricingModels: vi.fn(async () => ({ success: true, totalCount: 0, models: [] })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(first.reply).toContain('1. **Caixa 15/15**');
    expect(first.reply).toContain('2. **Caixa Azul**');
    const second = await handler(adminRequest('a primeira', {
      history: [
        { role: 'user', text: 'quanto custa caixa?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Caixa 15/15');
    expect(second.reply).toContain('10,00');
    expect(second.reply).not.toContain('9,90');
  });

  it('candidato não serializável não desloca a numeração exibida (regressão Codex)', async () => {
    const { deps } = makeDeps({
      executeListProducts: vi.fn(async () => ({
        success: true,
        totalCount: 2,
        products: [
          { id: 'prod-caixa-grande', name: 'Caixa Personalizada de Papel Kraft Reciclado com Tampa Articulada e Visor Transparente', unitPrice: 30, category: 'Embalagens', leadTimeDays: 2 },
          { id: 'prod-caixa-azul', name: 'Caixa Azul', unitPrice: 9.9, category: 'Embalagens', leadTimeDays: 2 },
        ],
      })),
      executeListSupplies: vi.fn(async () => ({ success: true, totalCount: 0, supplies: [] })),
      executeListPricingModels: vi.fn(async () => ({ success: true, totalCount: 0, models: [] })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa caixa?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    // Exibido e serializado saem da mesma sequência: o item que não
    // sobrevive ao saneamento não aparece numerado.
    expect(first.reply).toContain('1. **Caixa Azul**');
    expect(first.reply).not.toContain('Visor Transparente');
    const second = await handler(adminRequest('a primeira', {
      history: [
        { role: 'user', text: 'quanto custa caixa?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Caixa Azul');
    expect(second.reply).toContain('9,90');
  });

  it('seleção por nome com homônimos exibidos NÃO seleciona: mantém o esclarecimento (regressão Codex PR #377)', () => {
    // Dois candidatos exibidos com o MESMO nome, de fontes diferentes:
    // a seleção por nome completo exige unicidade — com 2+ homônimos,
    // responder o nome não pode virar item_by_id do primeiro.
    const seed = {
      kind: 'ambiguous',
      candidates: [
        { source: 'catalog', id: 'prod-caixa-kraft-dup', name: 'caixa kraft' },
        { source: 'supply', id: 'ins-caixa-kraft-dup', name: 'caixa kraft' },
      ],
      nameQuery: 'caixa kraft',
      scope: 'auto',
    };
    const plan = parseCatalogFollowUp('caixa kraft', [], seed);
    expect(plan).not.toMatchObject({ kind: 'item_by_id' });
    expect(plan).toMatchObject({ kind: 'item_lookup', nameQuery: 'caixa kraft' });
    // O ordinal continua selecionando normalmente sobre a mesma lista.
    expect(parseCatalogFollowUp('a segunda', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'ins-caixa-kraft-dup',
    });
    expect(parseCatalogFollowUp('2', [], seed)).toMatchObject({
      kind: 'item_by_id', itemId: 'ins-caixa-kraft-dup',
    });
    // Guarda: nome ÚNICO entre os exibidos continua selecionando direto.
    const uniqueSeed = {
      kind: 'ambiguous',
      candidates: [
        { source: 'catalog', id: 'prod-caixa-kraft', name: 'caixa kraft 15x15' },
        { source: 'catalog', id: 'prod-caixa-branca', name: 'caixa branca 20x20' },
      ],
      nameQuery: 'caixa',
      scope: 'auto',
    };
    expect(parseCatalogFollowUp('caixa branca 20x20', [], uniqueSeed)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-branca',
    });
  });

  it('homônimos de fontes diferentes: responder o nome mantém o esclarecimento e “a segunda” seleciona o insumo (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps({
      executeListProducts: vi.fn(async () => ({
        success: true,
        totalCount: 1,
        products: [
          { id: 'prod-caixa-kraft-dup', name: 'Caixa Kraft', unitPrice: 20, category: 'Embalagens', leadTimeDays: 3 },
        ],
      })),
      executeListSupplies: vi.fn(async () => ({
        success: true,
        totalCount: 1,
        supplies: [
          { id: 'ins-caixa-kraft-dup', name: 'Caixa Kraft', category: 'Embalagens', unit: 'un', unitCost: 4, currentStock: 10 },
        ],
      })),
      executeListPricingModels: vi.fn(async () => ({ success: true, totalCount: 0, models: [] })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quanto custa a caixa kraft?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(first.reply).toContain('1. **Caixa Kraft**');
    expect(first.reply).toContain('20,00');
    expect(first.reply).toContain('2. **Caixa Kraft**');
    expect(first.reply).toContain('4,00');

    // Responder o nome compartilhado NÃO devolve o preço de nenhum dos
    // dois: o esclarecimento se mantém, pedindo o número da opção.
    const second = await handler(adminRequest('Caixa Kraft', {
      history: [
        { role: 'user', text: 'quanto custa a caixa kraft?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(second.reply).toContain('1. **Caixa Kraft**');
    expect(second.reply).toContain('2. **Caixa Kraft**');
    expect(second.reply).toContain('Responda com o número');
    expect(generateContent).not.toHaveBeenCalled();

    // Aí sim o número seleciona o item certo: a 2ª opção é o insumo.
    const third = await handler(adminRequest('a segunda', {
      history: [
        { role: 'user', text: 'quanto custa a caixa kraft?' },
        { role: 'assistant', text: first.reply },
        { role: 'user', text: 'Caixa Kraft' },
        { role: 'assistant', text: second.reply },
      ],
      context: { screen: 'products', references: second.references },
    }));
    expect(third).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(third.reply).toContain('Caixa Kraft');
    expect(third.reply).toContain('4,00');
    expect(third.reply).not.toContain('20,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('serialização de candidatos preserva posições (inválido vira null no índice)', () => {
    const serialized = serializeCatalogPlan({
      kind: 'ambiguous',
      nameQuery: 'caixa',
      candidates: [
        { source: 'catalog', id: 'prod-caixa-grande', name: 'Caixa Personalizada de Papel Kraft Reciclado com Tampa Articulada e Visor Transparente' },
        { source: 'catalog', id: 'prod-caixa-azul', name: 'Caixa Azul' },
      ],
    });
    expect(serialized.candidates).toHaveLength(2);
    expect(serialized.candidates[0]).toBeNull();
    expect(serialized.candidates[1]).toMatchObject({ id: 'prod-caixa-azul' });
    const plan = catalogPlanFromSerialized(serialized);
    expect(plan.candidates).toHaveLength(2);
    expect(plan.candidates[0]).toBeNull();
    // Selecionar o índice inválido não redireciona para o próximo item.
    expect(parseCatalogFollowUp('a primeira', [], plan)).toBeNull();
    expect(parseCatalogFollowUp('a segunda', [], plan)).toMatchObject({
      kind: 'item_by_id', itemId: 'prod-caixa-azul',
    });
  });

  it('telemetria classifica as rotas novas nos domínios catalogo/lojinha', () => {
    expect(classifyIntent('quanto custa a caixa?', { deterministicRoute: 'catalog_query' }))
      .toMatchObject({ intentDomain: 'catalogo', routeTaken: 'planner' });
    expect(classifyIntent('quanto custa a caixa na lojinha?', { deterministicRoute: 'store_query' }))
      .toMatchObject({ intentDomain: 'lojinha', routeTaken: 'planner' });
    expect(classifyIntent('quanto custa caixa?', { deterministicRoute: 'catalog_query_clarification' }))
      .toMatchObject({ intentDomain: 'catalogo', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo' });
  });

  it('parseCatalogFollowUp sem seed nem histórico não inventa follow-up', () => {
    expect(parseCatalogFollowUp('e na lojinha?', [], null)).toBeNull();
    expect(parseCatalogFollowUp('mostra mais', [], null)).toBeNull();
  });

  it('“quais os preços dos insumos?” lista os insumos de verdade, sem filtrar pelo marcador (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quais os preços dos insumos?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Papel Kraft 180g');
    expect(result.reply).toContain('3,50/m');
    expect(result.reply).toContain('Papel Couché 250g');
    expect(result.reply).not.toContain('Nenhum item encontrado');
    expect(result.reply).not.toContain('Nenhum insumo cadastrado');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('“quais os preços dos insumos papel kraft?” acha o Papel Kraft (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quais os preços dos insumos papel kraft?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Papel Kraft 180g');
    expect(result.reply).not.toContain('Papel Couché');
    expect(result.reply).not.toContain('Nenhum item encontrado');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('lista de insumos sem filtro pagina com “mostra mais” pela referência serializada (regressão Codex PR #377)', async () => {
    const manySupplies = Array.from({ length: 12 }, (_, i) => ({
      id: `ins-generico-${i}`, name: `Insumo Genérico ${String(i + 1).padStart(2, '0')}`,
      category: 'Vários', unit: 'un', unitCost: 1 + i, currentStock: 10,
    }));
    const { deps } = makeDeps({
      executeListSupplies: vi.fn(async () => ({ success: true, totalCount: manySupplies.length, supplies: manySupplies })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais os preços dos insumos?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    expect(first.reply).toContain('Encontrei 12 item(ns); mostrando 10');
    const ref = first.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'list', listSource: 'internal', source: 'supply' });
    const second = await handler(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'quais os preços dos insumos?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Mostrando 11–12 de 12');
  });

  it('follow-up “e na lojinha, quanto custa a caneca?” responde a caneca, não o item anterior (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    const second = await handler(adminRequest('e na lojinha, quanto custa a caneca?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Caneca Personalizada');
    expect(second.reply).toContain('32,00');
    expect(second.reply).not.toContain('15,90');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('“quanto custa a caixa kraft 15x15 no catálogo?” acha o produto e responde o preço (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa kraft 15x15 no catálogo?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Caixa Kraft 15x15');
    expect(result.reply).toContain('12,50');
    expect(result.reply).toContain('no catálogo');
    expect(result.reply).not.toContain('Não encontrei');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('“quais os preços das caixas na lojinha?” lista só caixas, sem Caneca (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(adminRequest('quais os preços das caixas na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('Caixa Kraft 15x15');
    expect(result.reply).toContain('15,90');
    expect(result.reply).toContain('Encontrei 1 produto(s) ativo(s)');
    expect(result.reply).not.toContain('Caneca');
    expect(result.reply).not.toContain('Quadro Decorativo');
    expect(generateContent).not.toHaveBeenCalled();
    // A referência guarda o termo: paginação segue na busca filtrada.
    const ref = result.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'list', listSource: 'store', term: 'caixas' });
  });

  it('lista da lojinha sem termo continua sendo a vitrine inteira (guarda da regressão Codex PR #377)', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('o que tem na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('Encontrei 2 produto(s) ativo(s)');
    expect(result.reply).toContain('Caneca Personalizada');
    expect(result.reply).toContain('Caixa Kraft 15x15');
  });

  it('sequência item → “e quais os preços das caixas na lojinha?” lista a lojinha filtrada (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    // Com a referência do item na conversa, o pedido de lista novo NÃO
    // pode cair na troca genérica de item (que buscaria a frase inteira
    // como nome e responderia "Não encontrei"): é o store_list do
    // parser direto, filtrado pelo termo.
    const second = await handler(adminRequest('e quais os preços das caixas na lojinha?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Caixa Kraft 15x15');
    expect(second.reply).toContain('15,90');
    expect(second.reply).toContain('Encontrei 1 produto(s) ativo(s)');
    expect(second.reply).not.toContain('Não encontrei');
    expect(second.reply).not.toContain('Caneca');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('“quais os preços das caixas no catálogo?” lista SÓ o catálogo, sem modelo nem insumo (regressão Codex PR #377)', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quais os preços das caixas no catálogo?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Caixa Kraft 15x15');
    expect(result.reply).toContain('Caixa Branca 20x20');
    // O modelo de precificação "Caixa Personalizada" NÃO entra: o
    // marcador explícito limita a lista aos produtos do catálogo —
    // com source 'auto' ele aparecia misturado na mesma resposta.
    expect(result.reply).not.toContain('Caixa Personalizada');
    expect(result.reply).not.toContain('Papel');
    expect(generateContent).not.toHaveBeenCalled();
    // A referência guarda o escopo para a paginação manter a fonte.
    const ref = result.references.find((r: any) => r.kind === 'catalog_query');
    expect(ref.query).toMatchObject({ mode: 'list', listSource: 'internal', source: 'catalog', term: 'caixas' });
  });

  it('“mostra mais” da lista “no catálogo” mantém o escopo só do catálogo (regressão Codex PR #377)', async () => {
    const manyBoxes = Array.from({ length: 12 }, (_, i) => ({
      id: `prod-caixa-${i}`, name: `Caixa Modelo ${String(i + 1).padStart(2, '0')}`,
      unitPrice: 10 + i, category: 'Embalagens', leadTimeDays: 2,
    }));
    const { deps } = makeDeps({
      executeListProducts: vi.fn(async () => ({ success: true, totalCount: manyBoxes.length, products: manyBoxes })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais os preços das caixas no catálogo?'));
    expect(first.deterministicRoute).toBe('catalog_query');
    expect(first.reply).toContain('Encontrei 12 item(ns); mostrando 10');
    expect(first.reply).not.toContain('Caixa Personalizada');
    const second = await handler(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'quais os preços das caixas no catálogo?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(second.reply).toContain('Mostrando 11–12 de 12');
    // A página seguinte continua só com produtos: o modelo
    // "Caixa Personalizada" não entra em nenhuma das páginas.
    expect(second.reply).not.toContain('Caixa Personalizada');
    expect(second.reply).not.toContain('Papel');
  });
});

// Executor REAL (AiToolsExecutor de tools.js + catalogTools.js) sobre
// repositórios falsos: as quatro leituras da rota 3A passam pela checagem
// de permissão de verdade dos executores. Os mocks de makeDeps não negam
// nada, então não reproduzem divergência entre pré-checagem e executor —
// foi assim que o Codex reproduziu o achado (thread PRRT_kwDORTbd5s7GuUL3).
function makeRealExecutorDeps() {
  const productDocs = catalogProducts.map((p) => ({
    id: p.id,
    data: () => ({ ...p, userId: 'dono-1' }),
  }));
  const fakeDb = {
    collection: (name: string) => {
      if (name !== 'products') throw new Error(`coleção inesperada: ${name}`);
      return { limit: () => ({ get: async () => ({ docs: productDocs }) }) };
    },
  };
  const realExecutor: any = new AiToolsExecutor({
    db: fakeDb,
    getSupplies: async () => supplies,
    getPricingRecipes: async () => pricingModels,
    getStoreProducts: async () => storeProducts,
  });
  const calls = { listProducts: 0, listStoreProducts: 0 };
  const realListProducts = realExecutor.executeListProducts.bind(realExecutor);
  realExecutor.executeListProducts = async (...args: any[]) => {
    calls.listProducts += 1;
    return realListProducts(...args);
  };
  const realListStoreProducts = realExecutor.executeListStoreProducts.bind(realExecutor);
  realExecutor.executeListStoreProducts = async (...args: any[]) => {
    calls.listStoreProducts += 1;
    return realListStoreProducts(...args);
  };
  // Ferramentas fora da rota 3A: inertes, como nos mocks de makeDeps.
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
    calls,
  };
}

describe('Copiloto dinâmico fase 3A: pré-checagem espelha o executor real (regressão Codex PR #377)', () => {
  it('usuário sem concessão explícita de products mas com pricing.view acha o insumo, sem abortar no catálogo', async () => {
    const { deps, generateContent, calls } = makeRealExecutorDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(ownerRequest('quanto custa papel kraft?', { pricing: { view: true } }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Papel Kraft 180g');
    expect(result.reply).toContain('3,50');
    // A fonte catálogo é PULADA pela pré-checagem — não é tentada para o
    // executor negar no meio e abortar a consulta inteira.
    expect(calls.listProducts).toBe(0);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('espelho lojinha: consulta explícita à lojinha sem concessão recebe a recusa da rota, sem abortar no executor', async () => {
    const { deps, generateContent, calls } = makeRealExecutorDeps();
    const handler = createAiAgentChatHandler(deps);
    await expect(handler(ownerRequest('quanto custa a caneca personalizada na lojinha?', { pricing: { view: true } })))
      .rejects.toMatchObject({ code: 'permission-denied', message: expect.stringContaining('lojinha') });
    expect(calls.listStoreProducts).toBe(0);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('concessão explícita preservada: products.view acha o produto do catálogo pelo executor real', async () => {
    const { deps, calls } = makeRealExecutorDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(ownerRequest('quanto custa a caixa kraft 15x15?', {
      products: { view: true }, pricing: { view: true },
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Caixa Kraft 15x15');
    expect(result.reply).toContain('12,50');
    expect(calls.listProducts).toBe(1);
  });

  it('concessão explícita preservada: storeProducts.view acha o item da lojinha pelo executor real', async () => {
    const { deps, calls } = makeRealExecutorDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(ownerRequest('quanto custa a caneca personalizada na lojinha?', {
      storeProducts: { view: true },
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('Caneca Personalizada');
    expect(result.reply).toContain('32,00');
    expect(calls.listStoreProducts).toBe(1);
  });
});

// Executor REAL com db falso que RESPEITA o .limit(n) da query: reproduz
// a coleção com mais de 500 produtos em que a janela bruta do
// listProducts satura ANTES do filtro de visibilidade (thread
// PRRT_kwDORTbd5s7GuzDq). Os mocks anteriores ignoravam o limite e
// devolviam todos os docs, então a perda de completude não aparecia.
function makeRawWindowDeps(docs: any[]) {
  const fakeDb = {
    collection: (name: string) => {
      if (name !== 'products') throw new Error(`coleção inesperada: ${name}`);
      return { limit: (n: number) => ({ get: async () => ({ docs: docs.slice(0, n) }) }) };
    },
  };
  const realExecutor: any = new AiToolsExecutor({
    db: fakeDb,
    getSupplies: async () => [],
    getPricingRecipes: async () => [],
    getStoreProducts: async () => [],
  });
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
    realExecutor,
    generateContent,
  };
}

const docProduto = (id: string, data: any) => ({ id, data: () => data });
// 499 produtos privados de outro usuário: ocupam a janela bruta sem
// serem visíveis ao dono que consulta.
const fillerDocs = Array.from({ length: 499 }, (_, i) => docProduto(`prod-alheio-${i + 1}`, {
  name: `Produto Alheio ${i + 1}`, unitPrice: 1, category: 'Diversos', leadTimeDays: 5, userId: 'outro-1', isPublic: false,
}));
const caixaAzulDoc = docProduto('prod-caixa-azul', {
  name: 'Caixa Azul', unitPrice: 10, category: 'Embalagens', leadTimeDays: 3, userId: 'dono-1', isPublic: false,
});
const caixaVerdeDoc = docProduto('prod-caixa-verde', {
  name: 'Caixa Verde', unitPrice: 20, category: 'Embalagens', leadTimeDays: 4, userId: 'outro-1', isPublic: true,
});
// 501 docs: Caixa Azul dentro da janela (posição 251), Caixa Verde
// acessível (pública) FORA dela (posição 501).
const crowdedDocs = [...fillerDocs.slice(0, 250), caixaAzulDoc, ...fillerDocs.slice(250), caixaVerdeDoc];

describe('Copiloto dinâmico fase 3A: truncamento da query bruta de produtos (regressão Codex PR #377)', () => {
  it('executor propaga queryTruncated quando a janela bruta de 500 satura, mesmo com 1 item visível', async () => {
    const { realExecutor } = makeRawWindowDeps(crowdedDocs);
    const result = await realExecutor.executeListProducts(
      { searchTerm: '', limit: 100 },
      { uid: 'dono-1', active: true, permissions: { products: { view: true } } },
    );
    // Contrato antigo intacto: só a Caixa Azul é visível na janela.
    expect(result.products.map((p: any) => p.name)).toEqual(['Caixa Azul']);
    expect(result.totalCount).toBe(1);
    // Metadado novo: a query bruta estourou a janela de 500.
    expect(result.queryTruncated).toBe(true);
  });

  it('executor NÃO marca queryTruncated quando a janela bruta não satura (guarda)', async () => {
    const { realExecutor } = makeRawWindowDeps([caixaAzulDoc, ...fillerDocs.slice(0, 2)]);
    const result = await realExecutor.executeListProducts(
      { searchTerm: '', limit: 100 },
      { uid: 'dono-1', active: true, permissions: { products: { view: true } } },
    );
    expect(result.products.map((p: any) => p.name)).toEqual(['Caixa Azul']);
    expect(result.queryTruncated).toBe(false);
  });

  it('match único dentro da janela saturada NÃO é aceito: cai no refinamento, sem responder o preço da amostra', async () => {
    const { deps, generateContent } = makeRawWindowDeps(crowdedDocs);
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(ownerRequest('quanto custa a caixa?', {
      products: { view: true }, pricing: { view: true },
    }));
    // A Caixa Verde (pública, R$ 20) existe fora da janela: aceitar a
    // Caixa Azul como única responderia o preço do item errado.
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('termo mais específico');
    expect(result.reply).not.toContain('Caixa Azul');
    expect(result.reply).not.toContain('10,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('janela não saturada continua aceitando o match único (guarda)', async () => {
    const { deps, generateContent } = makeRawWindowDeps([caixaAzulDoc, ...fillerDocs.slice(0, 2)]);
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(ownerRequest('quanto custa a caixa?', {
      products: { view: true }, pricing: { view: true },
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('Caixa Azul');
    expect(result.reply).toContain('10,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Copiloto dinâmico: troca de fonte a partir de LISTA (regressão validação dev 2026-12-20)', () => {
  // A troca de fonte determinística só funcionava a partir de
  // referência de ITEM. Depois de uma LISTA da lojinha, "e no
  // catálogo?" retornava null no follow-up e caía no Gemini (lento,
  // com timeout de provedor na validação logada em dev). A troca a
  // partir de lista gera a lista equivalente na fonte nova, com o
  // termo preservado e a paginação resetada para a primeira página.
  it('parser: lista da lojinha → "e no catálogo?" gera a lista do catálogo', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e no catálogo?', [], seed)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0,
    });
  });

  it('parser: lista do catálogo → "e na lojinha?" gera a lista da vitrine', () => {
    const seed = { kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha?', [], seed)).toMatchObject({
      kind: 'store_list', source: 'store', limit: 10, offset: 0,
    });
  });

  it('parser: troca a partir de lista COM termo mantém o termo filtrado', () => {
    const storeSeed = { kind: 'store_list', source: 'store', term: 'caixas', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e no catálogo?', [], storeSeed)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas', offset: 0,
    });
    const catalogSeed = { kind: 'search_list', source: 'catalog', term: 'caixas', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha?', [], catalogSeed)).toMatchObject({
      kind: 'store_list', source: 'store', term: 'caixas', offset: 0,
    });
  });

  it('parser: lista de insumos troca para lojinha e para o catálogo mantendo o termo', () => {
    const seed = { kind: 'search_list', source: 'supply', term: 'papel', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha?', [], seed)).toMatchObject({
      kind: 'store_list', source: 'store', term: 'papel', offset: 0,
    });
    expect(parseCatalogFollowUp('e no catálogo?', [], seed)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'papel', offset: 0,
    });
  });

  it('parser: lista ampla (auto) → "e nos insumos?" escopa a lista aos insumos com o termo', () => {
    const seed = { kind: 'search_list', source: 'auto', term: 'caixas', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e nos insumos?', [], seed)).toMatchObject({
      kind: 'search_list', source: 'supply', term: 'caixas', offset: 0,
    });
    const catalogSeed = { kind: 'search_list', source: 'catalog', term: 'caixas', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e nos insumos?', [], catalogSeed)).toMatchObject({
      kind: 'search_list', source: 'supply', term: 'caixas', offset: 0,
    });
  });

  it('parser: troca reseta a paginação (seed na página 2 volta ao offset 0) e a referência faz round-trip', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 10 };
    const swapped = parseCatalogFollowUp('e no catálogo?', [], seed);
    expect(swapped).toMatchObject({ kind: 'search_list', source: 'catalog', offset: 0 });
    const restored = catalogPlanFromSerialized(serializeCatalogPlan(swapped));
    expect(restored).toMatchObject({ kind: 'search_list', source: 'catalog', offset: 0 });
    // E a lista trocada pagina a partir da nova fonte.
    expect(parseCatalogFollowUp('mostra mais', [], restored)).toMatchObject({
      kind: 'search_list', source: 'catalog', offset: 10,
    });
  });

  it('parser: troca para a MESMA fonte a partir de lista segue null (comportamento seguro)', () => {
    expect(parseCatalogFollowUp('e na lojinha?', [], { kind: 'store_list', source: 'store', limit: 10, offset: 0 })).toBeNull();
    expect(parseCatalogFollowUp('e no catálogo?', [], { kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0 })).toBeNull();
    expect(parseCatalogFollowUp('e nos insumos?', [], { kind: 'search_list', source: 'supply', term: '', limit: 10, offset: 0 })).toBeNull();
  });

  it('parser: follow-up não relacionado a partir de lista segue como está (null)', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e o papel kraft?', [], seed)).toBeNull();
    expect(parseCatalogFollowUp('bom dia', [], seed)).toBeNull();
  });

  it('reconstrução sem seed: histórico com lista da lojinha → "e no catálogo?" gera a lista do catálogo', () => {
    const history = [{ role: 'user', text: 'o que tem na lojinha?' }];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: '', offset: 0,
    });
  });

  it('reconstrução sem seed: lista com termo + "mostra mais" intermediário → troca mantém termo e reseta offset', () => {
    const history = [
      { role: 'user', text: 'quais os preços das caixas na lojinha?' },
      { role: 'user', text: 'mostra mais' },
    ];
    expect(parseCatalogFollowUp('e no catálogo?', history)).toMatchObject({
      kind: 'search_list', source: 'catalog', term: 'caixas', offset: 0,
    });
  });

  it('reconstrução sem seed: guarda — "e nos insumos?" após lookup de ITEM segue null (troca de item p/ insumos não existe)', () => {
    const history = [{ role: 'user', text: 'quanto custa a caixa kraft 15x15?' }];
    expect(parseCatalogFollowUp('e nos insumos?', history)).toBeNull();
  });

  it('handler: "o que tem na lojinha?" → "e no catálogo?" responde a lista do catálogo sem Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('o que tem na lojinha?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    const second = await handler(adminRequest('e no catálogo?', {
      history: [
        { role: 'user', text: 'o que tem na lojinha?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'storefront', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    // Item que só existe no catálogo interno (não está na vitrine).
    expect(second.reply).toContain('Convite de Casamento');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('handler: lista do catálogo → "e na lojinha?" responde a vitrine sem Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('quais os preços dos produtos do catálogo?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'catalog_query' });
    const second = await handler(adminRequest('e na lojinha?', {
      history: [
        { role: 'user', text: 'quais os preços dos produtos do catálogo?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'storefront', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('Caneca Personalizada');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Copiloto dinâmico: troca de fonte a partir de LISTA exige frase puramente referencial (regressão Codex PR #379)', () => {
  // A detecção de troca de fonte de LISTA casava o marcador NÃO
  // ancorado no meio da frase: depois de uma lista da lojinha, a
  // mensagem NOVA "e no catálogo, mostra os convites?" devolvia a
  // lista anterior trocada e DESCARTAVA "mostra os convites" — a
  // guarda de consulta nova não pegava porque o parser direto devolve
  // null para essa redação. A troca a partir de lista agora exige a
  // frase inteira referencial (só a troca, com a cortesia final do
  // vocabulário do módulo), como a troca de item: texto adicional que
  // o planner não representa → null (parser direto/Gemini decidem,
  // sem descartar o pedido do usuário).
  it('parser: seed da lojinha + "e no catálogo, mostra os convites?" NÃO troca a lista (frase do Codex)', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e no catálogo, mostra os convites?', [], seed)).toBeNull();
  });

  it('parser: seed do catálogo + "e na lojinha, mostra os convites?" NÃO troca a lista (frase do Codex)', () => {
    const seed = { kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha, mostra os convites?', [], seed)).toBeNull();
  });

  it('parser: variante SEM vírgula — "e no catálogo mostra os convites" NÃO troca a lista', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e no catálogo mostra os convites', [], seed)).toBeNull();
    const catalogSeed = { kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha mostra os convites', [], catalogSeed)).toBeNull();
  });

  it('parser: "e na lojinha, quais os preços dos papéis?" segue null (consulta nova, já coberta — manter)', () => {
    const seed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha, quais os preços dos papéis?', [], seed)).toBeNull();
  });

  it('parser: trocas PURAS a partir de lista seguem funcionando, inclusive com cortesia final', () => {
    const storeSeed = { kind: 'store_list', source: 'store', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e no catálogo?', [], storeSeed)).toMatchObject({
      kind: 'search_list', source: 'catalog', offset: 0,
    });
    expect(parseCatalogFollowUp('e no catálogo, por favor?', [], storeSeed)).toMatchObject({
      kind: 'search_list', source: 'catalog', offset: 0,
    });
    const catalogSeed = { kind: 'search_list', source: 'catalog', term: '', limit: 10, offset: 0 };
    expect(parseCatalogFollowUp('e na lojinha?', [], catalogSeed)).toMatchObject({
      kind: 'store_list', source: 'store', offset: 0,
    });
    expect(parseCatalogFollowUp('e na lojinha, por gentileza?', [], catalogSeed)).toMatchObject({
      kind: 'store_list', source: 'store', offset: 0,
    });
    expect(parseCatalogFollowUp('e nos insumos?', [], catalogSeed)).toMatchObject({
      kind: 'search_list', source: 'supply', offset: 0,
    });
  });

  it('reconstrução sem seed: lista no histórico + "e no catálogo, mostra os convites?" NÃO troca a lista', () => {
    const history = [{ role: 'user', text: 'o que tem na lojinha?' }];
    expect(parseCatalogFollowUp('e no catálogo, mostra os convites?', history)).toBeNull();
    expect(parseCatalogFollowUp('e no catálogo mostra os convites', history)).toBeNull();
  });

  it('handler: após lista da lojinha, "e no catálogo, mostra os convites?" NÃO responde a lista trocada (cai no Gemini)', async () => {
    const { deps, generateContent } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('o que tem na lojinha?'));
    expect(first).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    const second = await handler(adminRequest('e no catálogo, mostra os convites?', {
      history: [
        { role: 'user', text: 'o que tem na lojinha?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'storefront', references: first.references },
    }));
    // O pedido novo ("mostra os convites") não pode ser descartado
    // pela troca determinística: sem plano de follow-up, o turno segue
    // o fluxo do modelo com a mensagem inteira.
    expect(second.deterministicRoute).not.toBe('catalog_query');
    expect(generateContent).toHaveBeenCalled();
  });
});
