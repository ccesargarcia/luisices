/**
 * Parser/planner dinâmico de consultas de catálogo e lojinha
 * (fase 3A dinâmica).
 *
 * Consultas de preço e existência sobre produtos internos, insumos e
 * modelos de precificação ("quanto custa X?", "tem X?") e sobre a
 * vitrine ("quanto custa X na lojinha?", "o que tem na lojinha?")
 * caíam no Gemini mesmo sendo consulta estruturada sobre dado que os
 * executores existentes já sabem buscar — com o risco de o modelo
 * responder preço de memória/amostra em vez do cadastro.
 *
 * Escopo conservador, somente leitura e determinístico:
 * - item nomeado: preço/existência com a FONTE rotulada na resposta
 *   (catálogo interno × insumo × modelo de precificação × lojinha);
 * - resolução de nome em camadas (exata > prefixo > substring), com
 *   esclarecimento quando há 2+ candidatos plausíveis — nunca escolhe
 *   um item por substring silenciosamente;
 * - lista da vitrine (só produtos ativos) e lista curta por termo/
 *   categoria com total honesto e parcialidade declarada;
 * - preço é lido no ato pelos executores (listProducts/listSupplies/
 *   listPricingModels/listStoreProducts leem o Firestore a cada
 *   chamada): esta rota NÃO usa o cache de 60s de getCatalogKnowledge,
 *   que só alimenta o contexto do Gemini;
 * - estoque da lojinha NÃO existe como campo confiável no executor/
 *   modelo de storeProducts — fora de escopo, nada é inventado;
 * - orçamentos, custeio por composição, escrita/cadastro e comparação
 *   interpretativa ("qual compensa mais") retornam null e seguem no
 *   fluxo Gemini.
 */

const { normalizeMessage } = require('./deterministicRoutes');

// Análise, comparação interpretativa, custeio/orçamento e escrita: Gemini.
const GEMINI_ONLY = /\b(risco|prioriz\w*|recomend\w*|analis\w*|compar\w*|compensa|por ?que|orcamento|orcamentos|quanto cobrar|simula\w*|simulacao|margem|lucro|mais barato|mais cara?o|melhor preco|vale a pena|tendencia|diagnostico)\b/;
const MUTATION = /\b(cadastr\w*|cria|criar|crie|registra|registrar|altera|alterar|atualiza|atualizar|exclu\w*|apaga\w*|remove\w*|deleta\w*|publica\w*|anuncia\w*|muda o preco|mudar o preco|troca o preco)\b/;
// Intenção mista com outro domínio não é representável por esta consulta.
const MIXED_OPERATIONAL = /\b(pedidos?|encomendas?|clientes?|financeiro|resumo do dia|galeria|e-?mails?|e tambem|alem disso)\b/;
// Pergunta de manual ("como...") é FAQ/Gemini, nunca consulta de preço.
const MANUAL_START = /^(como|onde|me ensina|me explica|qual o passo)\b/;
// "quanto custa pra fazer X" é estimativa de produção (precificação), não
// preço de catálogo.
const ESTIMATE_PHRASE = /\b(pra|para) fazer\b/;

const ITEM_STOPWORDS = new Set([
  'produto', 'produtos', 'item', 'itens', 'coisa', 'coisas',
  'pedido', 'pedidos', 'encomenda', 'encomendas', 'cliente', 'clientes',
  'entrega', 'entregas', 'hoje', 'amanha', 'ontem', 'semana', 'mes',
  'favor', 'gentileza', 'agora', 'aqui', 'estoque',
  'faturamento', 'saldo', 'vendas', 'receita', 'despesas',
  'pagamento', 'pagamentos', 'resumo', 'alguem', 'ninguem', 'algo',
  'tudo', 'nada', 'novidade', 'novidades',
]);

const SOURCE_LABELS = {
  catalog: 'no catálogo',
  supply: 'insumo',
  pricing_model: 'modelo de precificação',
  store: 'na lojinha',
};

function cleanItemQuery(raw) {
  if (typeof raw !== 'string') return null;
  let name = raw.replace(/[?.!,;:]+$/g, '').trim();
  name = name.replace(/^(?:produtos?\s+|itens?\s+)/, '').trim();
  // "produtos do catálogo" sem o prefixo vira "do catalogo": frase
  // genérica sobre o catálogo inteiro, não um item — rejeita.
  if (/^(?:do|da|dos|das|de)\s/.test(name)) return null;
  name = name.replace(/\s+(?:por favor|hoje|agora)$/, '').trim();
  if (!name) return null;
  if (name.length < 2 || name.length > 70) return null;
  const words = name.split(/\s+/);
  if (words.length > 8) return null;
  for (const word of words) {
    if (ITEM_STOPWORDS.has(word)) return null;
    // Barra e ponto fazem parte de nome de item ("Caixa 15/15",
    // "Papel 0.5mm") — o saneamento da referência (sanitizeCatalogText)
    // já os aceitava, mas esta validação os rejeitava e o nome com
    // barra era inconsultável na consulta direta (regressão revisor
    // interno PR #377). A palavra continua precisando começar e
    // terminar em alfanumérico: separador solto não vira nome.
    if (!/^[a-z0-9](?:[a-z0-9./-]*[a-z0-9])?$/.test(word)) return null;
  }
  if (words.length === 1 && ITEM_STOPWORDS.has(words[0])) return null;
  return name;
}

const STORE_MARKER = /\b(?:na|da|do|pra|para a) (?:lojinha|vitrine|loja)\b/;

// Troca de fonte no follow-up: a mensagem é SÓ o marcador, com ou sem
// o "e" inicial ("na lojinha?" é a forma curta natural — exigir o "e"
// mandava a frase ao Gemini), ou o marcador aparece depois do "e" numa
// frase maior. "loja" sem diminutivo é marcador da lojinha como em
// STORE_MARKER: sem reconhecê-la aqui, "e na loja?" caía na troca
// genérica de item e buscava "na loja" como NOME de item no catálogo
// (regressões revisor interno PR #377).
const STORE_SOURCE_SWAP = /^(?:e )?(?:na|da) (?:lojinha|vitrine|loja)$/;
const STORE_SOURCE_SWAP_IN_TEXT = /\be (?:na|da) (?:lojinha|vitrine|loja)\b/;
const CATALOG_SOURCE_SWAP = /^(?:e )?no catalogo$/;
// Troca de fonte para INSUMOS só existe a partir de LISTA ("e nos
// insumos?" depois de uma lista escopa a lista aos insumos). Para
// item não há troca para insumos — como nas demais trocas, a forma é
// ancorada: marcador solto no meio de frase nova não é troca.
const SUPPLY_SOURCE_SWAP = /^(?:e )?(?:nos|dos|das|de) insumos?$/;
// "Internamente" é o marcador coloquial do catálogo interno, na forma
// pura de troca ("e internamente?") — ver detectListSourceSwap.
const CATALOG_INTERNALLY_SWAP = /^(?:e )?internamente$/;

/**
 * Fonte de uma lista (plano ou referência restaurada): a vitrine é
 * 'store'; a lista interna carrega a fonte no próprio plano ('supply',
 * 'catalog' ou 'auto' — a soma das fontes internas).
 */
function listPlanSource(plan) {
  if (!plan) return null;
  if (plan.kind === 'store_list' || plan.source === 'store') return 'store';
  if (plan.kind === 'search_list') {
    return plan.source === 'supply' || plan.source === 'catalog' ? plan.source : 'auto';
  }
  return null;
}

/**
 * Troca explícita de fonte a partir de LISTA: gera a lista equivalente
 * na fonte nova, preservando o termo e RESETANDO a paginação para a
 * primeira página da fonte nova (a página exibida era da outra
 * fonte). O escopo explícito da troca manda, como nas trocas de item:
 * destino 'catalog'/'supply' é search_list escopada; destino 'store'
 * é a lista da vitrine. Troca para a MESMA fonte (ou destino inválido)
 * devolve null — comportamento seguro que já existia quando a troca a
 * partir de lista não era suportada. Sem esta troca, "O que tem na
 * lojinha?" → "e no catálogo?" caía no Gemini (lento, com timeout de
 * provedor na validação logada em dev de 2026-12-20).
 */
function swapListPlanSource(seedPlan, target) {
  const current = listPlanSource(seedPlan);
  if (!current || !target || target === current) return null;
  const limit = seedPlan.limit || 10;
  const term = seedPlan.term || '';
  if (target === 'store') {
    const plan = { kind: 'store_list', source: 'store', limit, offset: 0 };
    if (term) plan.term = term;
    return plan;
  }
  if (target === 'catalog' || target === 'supply') {
    return { kind: 'search_list', source: target, term, limit, offset: 0 };
  }
  return null;
}

/**
 * Frase puramente referencial de troca: consome UMA cortesia final do
 * vocabulário fechado do módulo ("por favor"/"por gentileza"/"pfv" —
 * o mesmo do reconhecedor de seleção, SELECTION_COURTESY_*) e devolve
 * o restante. Cortesia em outra posição, ou repetida, não é consumida
 * e a frase deixa de ser pura.
 */
function stripSwapCourtesy(normalized) {
  const tokens = String(normalized || '').split(' ').filter(Boolean);
  if (tokens.length >= 2
    && SELECTION_COURTESY_SUFFIXES.some(
      ([first, second]) => tokens[tokens.length - 2] === first
        && tokens[tokens.length - 1] === second,
    )) {
    tokens.length -= 2;
  } else if (SELECTION_COURTESY_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.length -= 1;
  }
  return tokens.join(' ');
}

/**
 * Destino de uma troca explícita de fonte a partir de LISTA — só com
 * a mensagem PURAMENTE referencial: a frase inteira é a troca
 * (marcador ancorado, com a cortesia final opcional), o mesmo rigor
 * da troca de item. Os testes NÃO ancorados ("e no catalogo" em
 * qualquer ponto da frase) capturavam mensagem nova: depois de uma
 * lista da lojinha, "e no catálogo, mostra os convites?" devolvia a
 * lista anterior trocada e DESCARTAVA "mostra os convites" — e a
 * guarda de consulta nova não pegava, porque o parser direto devolve
 * null para essa redação (regressão Codex PR #379). Texto adicional
 * que o planner não representa → null: o parser direto/Gemini decide
 * sem descartar o pedido do usuário.
 */
function detectListSourceSwap(normalized) {
  const pure = stripSwapCourtesy(normalized);
  if (STORE_SOURCE_SWAP.test(pure)) return 'store';
  if (CATALOG_SOURCE_SWAP.test(pure) || CATALOG_INTERNALLY_SWAP.test(pure)) return 'catalog';
  if (SUPPLY_SOURCE_SWAP.test(pure)) return 'supply';
  return null;
}

/**
 * Paginação de lista ("mostra mais", "mostra mais 5"): devolve o
 * limite pedido na mensagem ou null quando não há número. O offset
 * avança pela página EXIBIDA (limite anterior); o número, quando
 * existe, é o limite da próxima página (regressão revisor interno
 * PR #377: "mostra mais 5" repetia o limite anterior).
 */
function matchListMore(normalized) {
  const isMore = /^(mostra|mostrar|ver|lista|listar)? ?(mais|outros|proximos|continuar|continua)( \d{1,3})?$/.test(normalized)
    || /^ver mais$/.test(normalized);
  if (!isMore) return null;
  const requested = normalized.match(/(\d{1,3})$/);
  return {
    requestedLimit: requested ? Math.min(Math.max(Number(requested[1]), 1), 50) : null,
  };
}

// Marcador explícito do catálogo interno ("... no catálogo") é FONTE,
// não parte do nome do item. Só a construção posicional no FIM da frase
// é marcador: "catálogo" dentro do nome ("catálogo de amostras",
// "caixa do catálogo de ofertas") NÃO é tocado, porque o marcador
// seguido de mais texto não casa o fim da frase.
const CATALOG_TRAILING_MARKER = /\s+(?:no|do|da|na) catalogo(?:\s+interno)?$/;
// O mesmo marcador no INÍCIO da frase ("no catálogo, quanto custa a
// caixa kraft 15x15?") também é fonte pedida: sem reconhecê-lo, a
// consulta caía no escopo amplo 'auto' e o "no catalogo" inicial ainda
// contaminava a extração do nome (regressão revisor interno PR #377).
// Ancorado no início e seguido do restante da pergunta — "catálogo"
// como primeira palavra de um nome continua impossível aqui porque o
// marcador exige a preposição e um espaço depois dele.
const CATALOG_LEADING_MARKER = /^(?:no|do|da|na) catalogo(?:\s+interno)?\s+/;

function extractLimit(normalized, fallback = 10) {
  const match = normalized.match(/\b(?:top|primeir[oa]s?|mostra(?:r)?|lista(?:r)?|limite de|so|apenas)\s+(\d{1,3})\b/);
  if (!match) return fallback;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(value, 50);
}

// Gatilhos de item nomeado. A ordem importa: preço explícito antes de
// existência; marcador de lojinha é extraído antes e define a fonte.
const PRICE_TRIGGERS = [
  /\bquanto custa (?:o |a |os |as )?(.+)$/,
  /\bquanto (?:e|vale) (?:o |a )?(.+)$/,
  /\bqual (?:e )?o preco (?:d(?:o|a|os|as) )?(.+)$/,
  /\bpreco (?:d(?:o|a|os|as) )?(.+)$/,
  /\bcusta quanto (?:o |a )?(.+)$/,
];
const EXISTENCE_TRIGGERS = [
  /\b(?:voces )?(?:tem|vende[mn]?|trabalha[mn]? com|fazem|faz) (?:o |a |os |as )?(.+)$/,
  /\bexiste (?:o |a )?(.+)$/,
];

const STORE_LIST_PATTERNS = [
  /\b(quais|o que|lista(?:r)?|mostra(?:r)?|ver)\b[^?]*\b(produtos? )?(na|da) (lojinha|vitrine)\b/,
  /\bprodutos (da|na) (lojinha|vitrine)\b/,
  /^(o que|quais produtos) tem (na|da) (lojinha|vitrine)\b/,
];

const SEARCH_LIST_PATTERNS = [
  /\b(?:quais|lista(?:r)?|mostra(?:r)?|me mostra) (?:os |as )?(?:precos|valores) (?:de|dos|das|do|da) (.+)$/,
  /\bprecos (?:de|dos|das|do|da) (.+)$/,
];

function parseNormalized(normalized) {
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized)) return null;
  if (MANUAL_START.test(normalized) || ESTIMATE_PHRASE.test(normalized)) return null;

  const hasStoreMarker = STORE_MARKER.test(normalized);
  const withoutMarker = normalized.replace(STORE_MARKER, ' ').replace(/\s+/g, ' ').trim();

  // Marcador de catálogo no fim da frase sai do texto e vira a fonte
  // pedida: sem remover, "quanto custa a caixa kraft 15x15 no
  // catálogo?" buscava o nome literal "caixa kraft 15x15 no catalogo"
  // e respondia "não encontrei" com o produto existindo — só os
  // marcadores de lojinha eram removidos (regressão Codex PR #377).
  // O marcador no INÍCIO da frase ("no catálogo, quanto custa...?")
  // sai do texto e vira a fonte do mesmo jeito (regressão revisor
  // interno PR #377).
  const withoutLeadingCatalogMarker = withoutMarker.replace(CATALOG_LEADING_MARKER, '');
  const hasCatalogMarker = withoutLeadingCatalogMarker !== withoutMarker
    || CATALOG_TRAILING_MARKER.test(withoutLeadingCatalogMarker);
  const withoutCatalogMarker = hasCatalogMarker
    ? withoutLeadingCatalogMarker.replace(CATALOG_TRAILING_MARKER, '').trim()
    : withoutMarker;

  // Lista da vitrine: pergunta de lista ancorada na lojinha.
  if (hasStoreMarker && STORE_LIST_PATTERNS.some((pattern) => pattern.test(normalized))) {
    // O termo pedido ("quais os preços das CAIXAS na lojinha?") não
    // pode ser descartado: sem ele o handler chamava a busca com termo
    // vazio e listava a vitrine inteira, com produtos sem relação na
    // resposta (Caneca junto da Caixa Kraft — regressão Codex PR
    // #377). O termo sai do texto já sem o marcador de lojinha, pelos
    // mesmos padrões de lista por termo das fontes internas; sem termo
    // válido ("o que tem na lojinha?"), a lista é a vitrine sem
    // filtro, como antes.
    let term = '';
    for (const pattern of SEARCH_LIST_PATTERNS) {
      const match = withoutMarker.match(pattern);
      if (!match) continue;
      const candidate = cleanItemQuery(match[1]);
      if (candidate) {
        term = candidate;
        break;
      }
    }
    const plan = { kind: 'store_list', source: 'store', limit: extractLimit(normalized), offset: 0 };
    if (term) plan.term = term;
    return plan;
  }

  // Insumo nomeado explicitamente: fonte é a de insumos.
  const supplyMarker = /\binsumos?\b/.test(withoutMarker);

  // Lista curta por termo/categoria ("quais os preços dos azulejos?").
  if (!hasStoreMarker) {
    for (const pattern of SEARCH_LIST_PATTERNS) {
      const match = withoutCatalogMarker.match(pattern);
      if (!match) continue;
      // O marcador de fonte ("insumos") NÃO é termo de busca: sem
      // removê-lo antes de extrair o termo, "quais os preços dos
      // insumos?" procuraria a palavra "insumos" no nome/categoria de
      // cada insumo e excluiria itens existentes ("Papel Kraft"),
      // respondendo "nenhum item encontrado" à toa — e o nomeado
      // "insumos papel kraft" falharia pelo mesmo motivo (regressão
      // Codex PR #377). O branch de item nomeado já remove o marcador
      // do texto; a lista passa a fazer o mesmo.
      const withoutSupplyMarker = match[1].replace(/\binsumos?\b/g, ' ').replace(/\s+/g, ' ').trim();
      const term = cleanItemQuery(withoutSupplyMarker);
      if (!term) {
        // O marcador era o "termo" inteiro: lista de insumos SEM
        // filtro. Se sobrou texto que não é termo válido ("insumos de
        // festa"), não é lista genérica — segue o fluxo.
        if (supplyMarker && !withoutSupplyMarker) {
          return {
            kind: 'search_list',
            source: 'supply',
            term: '',
            limit: extractLimit(normalized),
            offset: 0,
          };
        }
        // Espelho para o catálogo: em "quais os preços dos produtos
        // do catálogo?", o marcador de catálogo era a fonte e o
        // restante é só o genérico "produtos" — lista de produtos SEM
        // filtro, escopada ao catálogo. Sem este ramo, a pergunta
        // caía no Gemini mesmo com a lista de insumos sem filtro
        // existindo (regressão revisor interno PR #377). Texto
        // restante além do genérico ("produtos de festa do
        // catálogo") não é lista geral — segue o fluxo.
        if (hasCatalogMarker && /^(?:produtos?|itens?)?$/.test(withoutSupplyMarker)) {
          return {
            kind: 'search_list',
            source: 'catalog',
            term: '',
            limit: extractLimit(normalized),
            offset: 0,
          };
        }
        continue;
      }
      // Marcador explícito de catálogo limita a lista à fonte pedida:
      // remover o marcador do termo mas manter source 'auto' fazia a
      // execução somar produtos, insumos e modelos na mesma resposta
      // ("Caixa Kraft" do catálogo junto de item de outra fonte) —
      // o escopo nomeado é preservado no plano, na execução e na
      // referência serializada (regressão Codex PR #377).
      return {
        kind: 'search_list',
        source: supplyMarker ? 'supply' : hasCatalogMarker ? 'catalog' : 'auto',
        term,
        limit: extractLimit(normalized),
        offset: 0,
      };
    }
  }

  // Item nomeado: preço ou existência.
  const source = hasStoreMarker
    ? 'store'
    : supplyMarker
      ? 'supply'
      : hasCatalogMarker
        ? 'catalog'
        : 'auto';
  const text = withoutCatalogMarker
    .replace(/\binsumos?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Artigo indefinido ("quanto custa UM topo shaker?") é pedido de
  // estimativa de produção, não referência a item cadastrado: segue no
  // fluxo de precificação/Gemini, como hoje.
  const INDEFINITE = /^u(?:m|ma)\s/;
  for (const pattern of PRICE_TRIGGERS) {
    const match = text.match(pattern);
    if (!match || INDEFINITE.test(match[1])) continue;
    const nameQuery = cleanItemQuery(match[1]);
    if (!nameQuery) continue;
    return { kind: 'item_lookup', source, nameQuery, intent: 'price' };
  }
  for (const pattern of EXISTENCE_TRIGGERS) {
    const match = text.match(pattern);
    if (!match || INDEFINITE.test(match[1])) continue;
    const nameQuery = cleanItemQuery(match[1]);
    if (!nameQuery) continue;
    return { kind: 'item_lookup', source, nameQuery, intent: 'existence' };
  }
  return null;
}

/**
 * Retorna plano { kind:'item_lookup'|'store_list'|'search_list', ... }
 * ou null (segue no Gemini). Esclarecimento de nome acontece no handler,
 * depois da resolução contra o cadastro.
 */
function parseCatalogQuery(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 140) return null;
  // "Pedidos da lojinha" são pedidos de catálogo (catalogOrders), domínio
  // fora desta fase — não confundir com produtos da vitrine.
  if (STORE_MARKER.test(normalized) && /\bpedidos?\b/.test(normalized)) return null;
  if (MIXED_OPERATIONAL.test(normalized) && !STORE_MARKER.test(normalized)) return null;
  return parseNormalized(normalized);
}

function normalizeName(value) {
  return normalizeMessage(String(value || '')).replace(/\s+/g, ' ').trim();
}

/**
 * Resolução de nome em camadas sobre os candidatos já buscados (todas as
 * fontes consultadas juntas; a fonte faz parte da identidade do item):
 * exata (nome completo) > prefixo do nome completo > substring. A
 * primeira camada com resultado decide; 2+ itens distintos nela viram
 * ambiguidade — nunca escolhe um item por substring silenciosamente.
 */
function resolveCatalogItem(nameQuery, candidates = []) {
  const query = normalizeName(nameQuery);
  if (!query) return { status: 'not_found', candidates: [] };
  const byKey = new Map();
  for (const item of candidates || []) {
    if (!item || !item.id || !item.name || !item.source) continue;
    const key = `${item.source}:${item.id}`;
    if (!byKey.has(key)) byKey.set(key, item);
  }
  const all = [...byKey.values()];
  const tiers = [
    (name) => name === query,
    (name) => name.startsWith(query),
    (name) => name.includes(query),
  ];
  for (const inTier of tiers) {
    const matched = all.filter((item) => inTier(normalizeName(item.name)));
    if (matched.length === 1) return { status: 'found', item: matched[0], candidates: matched };
    if (matched.length > 1) return { status: 'ambiguous', candidates: matched.slice(0, 5) };
  }
  return { status: 'not_found', candidates: [] };
}

function formatBrl(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function priceText(item) {
  const price = Number(item.price);
  if (!Number.isFinite(price) || price <= 0) return 'cadastrado sem preço definido';
  if (item.source === 'supply') return `${formatBrl(price)}/${item.unit || 'un'}`;
  if (item.source === 'pricing_model') return `preço sugerido de ${formatBrl(price)}`;
  return formatBrl(price);
}

function formatItemDetail(item, { intent = 'price' } = {}) {
  const icons = { catalog: '🏷️', supply: '🧱', pricing_model: '📐', store: '🛍️' };
  const lines = [];
  const lead = intent === 'existence' ? 'Tem sim: ' : '';
  lines.push(`${lead}${icons[item.source] || '🏷️'} **${item.name}** — **${priceText(item)}** (${SOURCE_LABELS[item.source] || 'no catálogo'})`);
  const details = [];
  if (item.category) details.push(`categoria: ${item.category}`);
  if (item.source === 'supply' && Number.isFinite(Number(item.currentStock))) {
    details.push(`estoque atual: ${Number(item.currentStock)} ${item.unit || 'un'}`);
  }
  if (Number.isFinite(Number(item.leadTimeDays)) && item.source !== 'supply') {
    details.push(`prazo de produção: ${Number(item.leadTimeDays)} dia(s)`);
  }
  if (details.length) lines.push(details.join(' · '));
  if (item.source === 'store' && item.status && item.status !== 'active') {
    lines.push(`⚠️ Este produto **não está ativo na vitrine** agora (status: ${item.status === 'paused' ? 'pausado' : 'oculto'}).`);
  }
  if (item.source !== 'store') {
    lines.push('Se quiser o preço **na lojinha**, diga **“e na lojinha?”**.');
  } else {
    lines.push('Se quiser o preço **no catálogo interno**, diga **“e no catálogo?”**.');
  }
  return lines.join('\n');
}

function formatItemClarification(nameQuery, candidates) {
  const options = candidates
    .map((item, index) => `${index + 1}. **${item.name}** — ${priceText(item)} (${SOURCE_LABELS[item.source] || 'no catálogo'})`)
    .join('\n');
  return [
    `Encontrei mais de um item parecido com “${nameQuery}” e não vou escolher por palpite:`,
    options,
    'Responda com o número ou o nome completo do item.',
  ].join('\n');
}

function formatItemNotFound(nameQuery, { source = 'auto', skippedSources = [] } = {}) {
  const where = source === 'store'
    ? 'na lojinha'
    : source === 'supply'
      ? 'nos insumos'
      : source === 'catalog'
        ? 'no catálogo'
        : 'no catálogo (produtos, insumos e modelos de precificação)';
  const lines = [`Não encontrei “${nameQuery}” ${where} no seu escopo.`];
  if (skippedSources.length) {
    lines.push(`⚠️ Não consultei ${skippedSources.join(' e ')} por falta de permissão de leitura — o item pode estar lá.`);
  }
  lines.push('Confira a grafia ou tente um termo mais específico — não vou prometer que o item existe nem sugerir cadastro por aqui.');
  return lines.join('\n');
}

function formatStoreList(items, plan, meta = {}) {
  const total = Number.isFinite(meta.totalActive) ? meta.totalActive : items.length;
  const offset = plan.offset || 0;
  // Lista com termo ("preços das caixas na lojinha") nomeia o termo no
  // cabeçalho e no vazio: a resposta é da busca filtrada, não da
  // vitrine inteira.
  const header = plan.term
    ? `🛍️ **Produtos na lojinha — “${plan.term}”** (ativos na vitrine)`
    : '🛍️ **Produtos na lojinha** (ativos na vitrine)';
  if (total === 0) {
    if (meta.isPartial) {
      return plan.term
        ? `${header}\n\nNão encontrei produto ativo com esse termo **na parte lida** da vitrine — a leitura atingiu o limite e pode haver mais produtos fora desta amostra.`
        : `${header}\n\nNão encontrei produto ativo **na parte lida** da vitrine — a leitura atingiu o limite e pode haver mais produtos fora desta amostra.`;
    }
    return plan.term
      ? `${header}\n\nNenhum produto ativo com “${plan.term}” na vitrine no seu escopo.`
      : `${header}\n\nNenhum produto ativo na vitrine no seu escopo.`;
  }
  if (items.length === 0) {
    // Fatia vazia com total > 0 é paginação ALÉM DO FIM ("mostra mais"
    // repetido depois da última página): sem esta guarda, a faixa
    // exibida era impossível ("Mostrando 21–20 de 15"). A resposta
    // coerente é dizer que a lista acabou (regressão revisor interno
    // PR #377).
    const partial = meta.isPartial
      ? '\n⚠️ A leitura da vitrine atingiu o limite: pode haver mais produtos fora desta lista.'
      : '';
    return `${header}\nVocê já viu todos os ${total} produto(s) ativo(s) desta lista — não há mais produtos para mostrar.${partial}`;
  }
  const lines = items.map((item) => {
    const parts = [`• **${item.name}** — ${priceText(item)}`];
    if (item.category) parts.push(item.category);
    return parts.join(' | ');
  });
  const showing = offset > 0
    ? `Mostrando ${offset + 1}–${offset + items.length} de ${total} produto(s) ativo(s).`
    : `Encontrei ${total} produto(s) ativo(s); mostrando ${items.length}.`;
  const partial = meta.isPartial
    ? '\n⚠️ A leitura da vitrine atingiu o limite: pode haver mais produtos fora desta lista.'
    : '';
  const more = meta.hasMore
    ? '\nDiga **“mostra mais”** para continuar.'
    : '';
  return `${header}\n${showing}${partial}\n\n${lines.join('\n')}${more}`;
}

function formatSearchList(items, plan, meta = {}) {
  const total = Number.isFinite(meta.totalFound) ? meta.totalFound : items.length;
  const offset = plan.offset || 0;
  // term '' é a lista sem filtro de uma fonte ("quais os preços dos
  // insumos?" / "quais os preços dos produtos do catálogo?"): o
  // cabeçalho e os textos de vazio nomeiam a FONTE da lista, não um
  // termo vazio — lista geral do catálogo com rótulo de insumos
  // mentiria a origem dos itens. Lista com termo e escopo explícito
  // de catálogo também nomeia a fonte: a resposta é só dos produtos,
  // não da soma das fontes internas.
  const emptyNoun = plan.source === 'catalog' ? 'produto' : 'insumo';
  const header = plan.term
    ? (plan.source === 'catalog'
      ? `🏷️ **Preços no catálogo — “${plan.term}”**`
      : `🏷️ **Preços — “${plan.term}”**`)
    : plan.source === 'catalog'
      ? '🏷️ **Preços — catálogo**'
      : '🧱 **Preços — insumos**';
  if (total === 0) {
    if (meta.isPartial) {
      return plan.term
        ? `${header}\n\nNão encontrei item com esse termo **na parte lida** — a leitura atingiu o limite e pode haver item fora desta amostra.`
        : `${header}\n\nNão encontrei ${emptyNoun} **na parte lida** — a leitura atingiu o limite e pode haver ${emptyNoun} fora desta amostra.`;
    }
    return plan.term
      ? `${header}\n\nNenhum item encontrado com “${plan.term}” no seu escopo.`
      : `${header}\n\nNenhum ${emptyNoun} cadastrado no seu escopo.`;
  }
  if (items.length === 0) {
    // Fatia vazia com total > 0 é paginação ALÉM DO FIM ("mostra mais"
    // repetido depois da última página): sem esta guarda, a faixa
    // exibida era impossível ("Mostrando 21–20 de 15"). A resposta
    // coerente é dizer que a lista acabou (regressão revisor interno
    // PR #377).
    const partial = meta.isPartial
      ? '\n⚠️ A leitura atingiu o limite: o total pode ser maior que o exibido.'
      : '';
    return `${header}\nVocê já viu todos os ${total} item(ns) desta lista — não há mais itens para mostrar.${partial}`;
  }
  const lines = items.map((item) => `• **${item.name}** — ${priceText(item)} (${SOURCE_LABELS[item.source] || 'no catálogo'})`);
  const showing = offset > 0
    ? `Mostrando ${offset + 1}–${offset + items.length} de ${total} item(ns).`
    : `Encontrei ${total} item(ns); mostrando ${items.length}.`;
  const partial = meta.isPartial
    ? '\n⚠️ A leitura atingiu o limite: o total pode ser maior que o exibido.'
    : '';
  const more = meta.hasMore
    ? '\nDiga **“mostra mais”** para continuar.'
    : '';
  return `${header}\n${showing}${partial}\n\n${lines.join('\n')}${more}`;
}

// ---------------------------------------------------------------------------
// Referência estruturada (catalog_query): modo, fonte (enum), escopo
// pedido (enum), ids validados e NOMES DE ITEM saneados. Nome de
// produto/insumo é dado do catálogo do próprio tenant (não é dado
// pessoal de cliente), e é ele que permite os follow-ups "e na
// lojinha?" / "e o Y?" sem reabrir a busca inteira. Nenhum preço é
// carregado: preço é resolvido de novo no backend a cada follow-up, a
// partir do id validado. Fonte (source) é a do item resolvido; escopo
// (scope) é o da consulta que originou a referência — a distinção é o
// que permite à troca de item reter uma fonte explicitamente pedida
// sem estreitar uma consulta ampla.
// ---------------------------------------------------------------------------

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PLAN_SOURCES = new Set(['auto', 'catalog', 'supply', 'pricing_model', 'store']);
const PLAN_INTENTS = new Set(['price', 'existence']);
const PLAN_MODES = new Set(['item', 'ambiguous', 'list']);

function sanitizeCatalogText(value) {
  const normalized = normalizeName(value);
  if (!normalized || normalized.length > 70) return null;
  // Barra e ponto são comuns em nome de item ("Caixa 15/15", "Papel
  // 0.5mm") e seguros aqui: o nome saneado só volta como termo de busca
  // e rótulo, nunca como id/comando.
  if (!/^[a-z0-9][a-z0-9\s/.-]*$/.test(normalized)) return null;
  return normalized;
}

function validCandidate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = String(raw.source || '');
  const id = String(raw.id || '');
  const name = sanitizeCatalogText(raw.name);
  if (!PLAN_SOURCES.has(source) || source === 'auto') return null;
  if (!ID_PATTERN.test(id) || !name) return null;
  return { source, id, name };
}

/**
 * Candidatos que sobrevivem ao saneamento da referência, na ordem
 * original. O esclarecimento exibido e a referência serializada DEVEM
 * sair desta mesma sequência: numerar a lista crua e serializar a
 * filtrada desloca os ordinais ("a primeira" selecionaria o segundo
 * item exibido e devolveria o preço errado).
 */
function serializableCatalogCandidates(candidates = []) {
  return (Array.isArray(candidates) ? candidates : []).filter((candidate) => validCandidate(candidate));
}

function serializeCatalogPlan(plan) {
  if (!plan) return null;
  if (plan.kind === 'item_lookup' || plan.kind === 'item') {
    const itemId = plan.itemId ? String(plan.itemId) : null;
    const name = sanitizeCatalogText(plan.itemName || plan.nameQuery);
    if (!itemId || !ID_PATTERN.test(itemId) || !name) return null;
    const source = PLAN_SOURCES.has(plan.source) && plan.source !== 'auto' ? plan.source : 'catalog';
    // Escopo PEDIDO na consulta que originou a referência (scope),
    // distinto da fonte do item resolvido (source): sem ele, "consulta
    // ampla que achou um produto" e "consulta explicitamente escopada
    // ao catálogo que achou o mesmo produto" viravam a mesma
    // referência, e a troca de item do follow-up alargava o escopo
    // explícito para 'auto', respondendo o custo de um insumo como se
    // fosse o item do catálogo (regressão Codex PR #377). Sem escopo
    // conhecido, deriva da fonte do item: item da lojinha só nasce de
    // escopo 'store'; o resto é tratado como consulta ampla, que é o
    // comportamento que a troca de item tinha antes do campo existir.
    const scope = PLAN_SOURCES.has(plan.scope)
      ? plan.scope
      : source === 'store'
        ? 'store'
        : 'auto';
    return {
      mode: 'item',
      source,
      scope,
      itemId,
      name,
      intent: PLAN_INTENTS.has(plan.intent) ? plan.intent : 'price',
    };
  }
  if (plan.kind === 'ambiguous') {
    // Posições preservadas (null no lugar do candidato inválido): filtrar
    // aqui deslocaria a numeração que o usuário viu no esclarecimento.
    const candidates = (plan.candidates || []).map(validCandidate).slice(0, 5);
    if (!candidates.some(Boolean)) return null;
    // Mesmo escopo pedido do modo item: a seleção pós-esclarecimento o
    // herda, para a troca de item seguinte não alargar uma consulta
    // explicitamente escopada (regressão Codex PR #377).
    const scope = PLAN_SOURCES.has(plan.scope) ? plan.scope : 'auto';
    return { mode: 'ambiguous', candidates, nameQuery: sanitizeCatalogText(plan.nameQuery), scope };
  }
  if (plan.kind === 'store_list' || plan.kind === 'search_list' || plan.kind === 'list') {
    const isStore = plan.kind === 'store_list' || plan.source === 'store';
    const serialized = {
      mode: 'list',
      listSource: isStore ? 'store' : 'internal',
      limit: Math.min(Math.max(Number(plan.limit) || 10, 1), 50),
      offset: Math.min(Math.max(Number(plan.offset) || 0, 0), 5000),
    };
    if (isStore) {
      // Lista da lojinha COM termo preserva o termo na referência:
      // sem ele, o "mostra mais" paginaria a vitrine inteira em vez da
      // busca filtrada que o usuário pediu.
      const term = sanitizeCatalogText(plan.term);
      if (term) serialized.term = term;
    } else {
      const term = sanitizeCatalogText(plan.term);
      // Lista sem filtro (term '') só é serializável com uma fonte
      // única explícita (supply ou catalog): sem termo e sem fonte, a
      // referência não diria o que listar na paginação.
      if (!term && plan.source !== 'supply' && plan.source !== 'catalog') return null;
      if (term) serialized.term = term;
      // Escopo explícito de catálogo também é preservado: sem ele, a
      // restauração voltava 'auto' e o "mostra mais" paginaria a soma
      // das fontes internas em vez da lista só do catálogo pedida.
      serialized.source = plan.source === 'supply'
        ? 'supply'
        : plan.source === 'catalog'
          ? 'catalog'
          : 'auto';
    }
    return serialized;
  }
  return null;
}

function catalogPlanFromSerialized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!PLAN_MODES.has(raw.mode)) return null;
  if (raw.mode === 'item') {
    const itemId = String(raw.itemId || '');
    const name = sanitizeCatalogText(raw.name);
    const source = String(raw.source || '');
    if (!ID_PATTERN.test(itemId) || !name || !PLAN_SOURCES.has(source) || source === 'auto') return null;
    // Escopo pedido restaurado junto (ver serializeCatalogPlan):
    // referência legada sem o campo deriva da fonte do item, que é o
    // comportamento que a troca de item tinha antes dele existir.
    const scope = PLAN_SOURCES.has(raw.scope)
      ? raw.scope
      : source === 'store'
        ? 'store'
        : 'auto';
    return {
      kind: 'item',
      source,
      scope,
      itemId,
      itemName: name,
      intent: PLAN_INTENTS.has(raw.intent) ? raw.intent : 'price',
    };
  }
  if (raw.mode === 'ambiguous') {
    // Mesma preservação de posições da serialização: candidato inválido
    // vira null no seu índice, nunca some deslocando os ordinais.
    const candidates = Array.isArray(raw.candidates)
      ? raw.candidates.map(validCandidate).slice(0, 5)
      : [];
    if (!candidates.some(Boolean)) return null;
    return {
      kind: 'ambiguous',
      candidates,
      nameQuery: sanitizeCatalogText(raw.nameQuery),
      scope: PLAN_SOURCES.has(raw.scope) ? raw.scope : 'auto',
    };
  }
  const limit = Math.min(Math.max(Number(raw.limit) || 10, 1), 50);
  const offset = Math.min(Math.max(Number(raw.offset) || 0, 0), 5000);
  if (raw.listSource === 'store') {
    const plan = { kind: 'store_list', source: 'store', limit, offset };
    const term = sanitizeCatalogText(raw.term);
    if (term) plan.term = term;
    return plan;
  }
  if (raw.listSource === 'internal') {
    const term = sanitizeCatalogText(raw.term);
    // Espelho da serialização: term ausente só é válido como lista
    // sem filtro de fonte única explícita (supply ou catalog).
    if (!term && raw.source !== 'supply' && raw.source !== 'catalog') return null;
    return {
      kind: 'search_list',
      // Espelho da serialização: 'catalog' explícito volta 'catalog'
      // (a paginação mantém o escopo); qualquer outro valor é 'auto'.
      source: raw.source === 'supply' ? 'supply' : raw.source === 'catalog' ? 'catalog' : 'auto',
      term: term || '',
      limit,
      offset,
    };
  }
  return null;
}

// Seleção pós-esclarecimento precisa ser a mensagem INTEIRA (mesma regra
// do planner de clientes): ordinal solto no meio de frase nova não é
// seleção. O reconhecimento é ESTRUTURAL, por tokens — não uma lista de
// regexes por ordem de palavras. Três rodadas de revisão (Codex e
// revisor interno, PR #377) mostraram que enumerar ordens sempre deixa
// a combinação vizinha de fora: a correção cobria "verbo + ordinal",
// "ordinal ± substantivo" e "substantivo + número", e escapavam
// "quero a opção 2", "a opção 2" e "número dois". Aqui a gramática é
// uma só: a mensagem inteira precisa ser consumida por
//
//   [verbo de escolha opcional] [artigo opcional]
//   valor e/ou substantivo, em qualquer ordem natural
//
// onde valor = ordinal por extenso (primeira…quinta, outra), dígito
// 1–5 (com ª/º opcional) ou cardinal por extenso (um…cinco), e
// substantivo = opção/item/número. Sobrou token sem papel, faltou
// valor, ou há dois valores/substantivos → NÃO é seleção (null).
// Cardinal por extenso solto ("dois") não é seleção: só vale
// acompanhado do substantivo ("opção dois", "número dois"), onde a
// intenção é inequívoca. Quem valida a faixa (índice dentro dos
// candidatos exibidos) é o handler, como sempre foi.
//
// Extensões léxicas fechadas (revisor interno, conferência do
// reconhecedor estrutural): a gramática por papéis estava certa, mas
// quatro conjuntos de vocabulário natural ficavam fora dela —
// (1) o substantivo COMPOSTO "opção número"/"item número" (a forma
// mais comum em pt-BR) conta como UM substantivo, só nos compostos
// da lista fechada abaixo; (2) a abreviação "nº" é o substantivo "n"
// (sobrevive à normalização como token próprio; o mapeamento é só
// deste reconhecedor, sem tocar na normalização global); (3) "vai
// na" é locução verbal de escolha e o "na" é o artigo dela — "vai"
// solto continua fora da gramática; (4) o sufixo de cortesia
// "por favor" é consumido só no fim da mensagem e uma única vez —
// em qualquer outra posição, os tokens ficam sem papel e a frase é
// rejeitada como sempre.
//
// Cluster léxico final (revisor interno, bloco M da conferência das
// extensões): cinco vizinhos naturais da mesma família, todos de
// vocabulário, nenhum de estrutura — (5) "vai no" é a contrapartida
// masculina de "vai na" ("vai no segundo", pensando em "o item/o
// produto") e entra como locução, com o "no" como artigo dela;
// (6) "vou" (forma de "ir" coerente com "vai de"/"vai na"/"vai no")
// e "manda" entram no conjunto fechado de verbos de escolha — e,
// para "vou na segunda" consumir o "na", as contrações "na"/"no"
// (em + a / em + o) têm o mesmo papel de artigo que "a"/"o": token
// seguinte sem papel continua rejeitando ("vou na caixa" e "manda
// a caixa" NÃO são seleção); (7) as cortesias finais ganham as
// formas fechadas "por gentileza" (equivalente a "por favor") e
// "pfv" (abreviação de chat, token único) — consumidas uma única
// vez e só no fim, como a original.
const SELECTION_VERB_PHRASES = [
  ['vai', 'de'],
  ['vai', 'na'],
  ['vai', 'no'],
  ['fica', 'com'],
  ['da', 'me'],
  ['me', 'da'],
];
const SELECTION_VERBS = new Set(['quero', 'escolho', 'prefiro', 'pego', 'vou', 'manda']);
const SELECTION_NOUNS = new Set(['opcao', 'item', 'numero', 'n']);
const SELECTION_NOUN_COMPOUNDS = new Set([
  'opcao numero',
  'item numero',
  // Com a abreviação mapeada para "n": "opção nº", "item nº".
  'opcao n',
  'item n',
]);
// "na"/"no" são as contrações de em + a / em + o: mesmo papel de
// artigo ("vou na segunda", "quero no segundo").
const SELECTION_ARTICLES = new Set(['a', 'o', 'na', 'no']);
// Cortesias finais fechadas: consumidas uma única vez e só no fim
// da mensagem ("a segunda por favor", "…por gentileza", "…pfv").
const SELECTION_COURTESY_SUFFIXES = [
  ['por', 'favor'],
  ['por', 'gentileza'],
];
const SELECTION_COURTESY_TOKENS = new Set(['pfv']);
const SELECTION_ORDINAL = /^(?:primeir|segund|terceir|quart|quint|outr)[oa]$/;
const SELECTION_DIGIT = /^[1-5](?:[ºª]|[oa])?$/;
const SELECTION_CARDINAL_WORDS = new Set(['um', 'uma', 'dois', 'tres', 'quatro', 'cinco']);

function matchSelectionOrdinal(normalized) {
  const tokens = String(normalized || '')
    .split(' ')
    .filter(Boolean)
    // "nº"/"n°" são o substantivo "n" (abreviação de número).
    .map((token) => (token === 'nº' || token === 'n°' ? 'n' : token));
  // Cortesia final: uma das formas fechadas, consumida uma única
  // vez e só no fim ("por favor"/"por gentileza", ou o token "pfv").
  if (tokens.length >= 2
    && SELECTION_COURTESY_SUFFIXES.some(
      ([first, second]) => tokens[tokens.length - 2] === first
        && tokens[tokens.length - 1] === second,
    )) {
    tokens.length -= 2;
  } else if (SELECTION_COURTESY_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.length -= 1;
  }
  let i = 0;

  // Verbo de escolha opcional no início ("quero", "vai de", "fica com"…).
  const phrase = SELECTION_VERB_PHRASES.find(
    ([first, second]) => tokens[0] === first && tokens[1] === second,
  );
  if (phrase) i = 2;
  else if (SELECTION_VERBS.has(tokens[0])) i = 1;

  let value = null;
  let valueIsCardinalWord = false;
  let nounSeen = false;
  for (; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (SELECTION_ARTICLES.has(token)) continue;
    if (SELECTION_NOUNS.has(token)) {
      if (nounSeen) return null;
      nounSeen = true;
      // Substantivo composto da lista fechada ("opção número",
      // "item número", "opção nº"): o segundo substantivo é parte
      // do mesmo substantivo, não um segundo. Fora da lista, dois
      // substantivos seguem rejeitados no próximo token.
      if (SELECTION_NOUN_COMPOUNDS.has(`${token} ${tokens[i + 1] || ''}`)) i += 1;
      continue;
    }
    const isValue = SELECTION_ORDINAL.test(token)
      || SELECTION_DIGIT.test(token)
      || SELECTION_CARDINAL_WORDS.has(token);
    if (!isValue || value !== null) return null;
    value = token;
    valueIsCardinalWord = SELECTION_CARDINAL_WORDS.has(token);
  }
  if (value === null) return null;
  if (valueIsCardinalWord && !nounSeen) return null;
  return value;
}

/**
 * Follow-ups sobre a última consulta de catálogo/lojinha da conversa.
 * Com seed (referência estruturada validada): troca de fonte mantendo o
 * item ("e na lojinha?" / "e no catálogo?"), troca de item mantendo a
 * fonte ("e o Y?"), seleção pós-esclarecimento, paginação de lista
 * ("mostra mais") e troca de fonte a partir de LISTA (a lista
 * equivalente na fonte nova, termo preservado e paginação resetada).
 * Sem seed, reconstrói a consulta das mensagens do usuário no
 * histórico — de item e de lista, valendo o contexto mais recente.
 */
function parseCatalogFollowUp(message = '', history = [], seedPlan = null) {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 80) return null;
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized)) return null;

  // Consulta nova com item explícito NÃO é follow-up de fonte: depois
  // de consultar a Caixa Kraft, "e na lojinha, quanto custa a caneca?"
  // pergunta pela CANECA na lojinha. Sem esta guarda, o teste não
  // ancorado de troca de fonte ("e na lojinha" em qualquer ponto da
  // frase) capturava a mensagem e buscava o item ANTERIOR na fonte
  // nova, devolvendo o preço errado — e o parser direto, que extrai a
  // caneca corretamente, nunca era alcançado porque o handler tenta o
  // follow-up primeiro (regressão Codex PR #377). Se a mensagem se
  // resolve sozinha como lookup de um item novo (nome explícito, não
  // pronominal, diferente do item da referência), devolve null e o
  // parser direto assume. "e na lojinha?" puro não casa lookup nenhum
  // e continua sendo troca de fonte do item atual; nome pronominal
  // ("ele") é o follow-up referencial de preço, tratado abaixo.
  const freshLookup = parseNormalized(normalized);
  if (freshLookup && freshLookup.kind === 'item_lookup') {
    const freshName = normalizeName(freshLookup.nameQuery);
    const referentialName = /^(ele|ela|dele|dela|esse|essa|desse|dessa|isso)$/.test(freshName);
    const seedItemName = seedPlan?.kind === 'item' ? normalizeName(seedPlan.itemName) : null;
    if (freshName && !referentialName && freshName !== seedItemName) return null;
  }

  // Pedido de LISTA novo que se resolve sozinho também NÃO é follow-up:
  // depois de consultar um item, "e quais os preços das caixas na
  // lojinha?" é um store_list filtrado do parser direto. A guarda acima
  // só contemplava item_lookup, então a mensagem caía no ramo genérico
  // de troca de item da referência e a frase inteira virava nome de
  // item na fonte anterior, respondendo "Não encontrei" com a lista
  // existindo (regressão Codex PR #377). Lista com termo ou fonte
  // explícita escapa para o parser direto; os follow-ups referenciais
  // verdadeiros ("e na lojinha?", "e quanto custa ele?", "mostra
  // mais") não produzem plano de lista e seguem tratados abaixo.
  if (freshLookup && (freshLookup.kind === 'search_list' || freshLookup.kind === 'store_list')) {
    if (freshLookup.term || freshLookup.source !== 'auto') return null;
  }

  if (seedPlan?.kind === 'ambiguous') {
    const selectionToken = matchSelectionOrdinal(normalized);
    if (!selectionToken) {
      // Seleção pelo NOME COMPLETO: a própria resposta de
      // esclarecimento promete "responda com o número ou o nome
      // completo do item", mas só o ordinal era aceito e o nome
      // completo caía no Gemini (regressão revisor interno PR #377).
      // Match EXATO normalizado contra os candidatos exibidos —
      // substring continuaria sendo chute silencioso. Posições null
      // (candidato inválido na serialização) são ignoradas sem
      // deslocar nada: o match é pelo nome, não pelo índice exibido.
      const candidates = seedPlan.candidates || [];
      const matchIndexes = [];
      candidates.forEach((candidate, index) => {
        if (candidate && normalizeName(candidate.name) === normalized) matchIndexes.push(index);
      });
      if (matchIndexes.length > 1) {
        // Homônimos entre os exibidos ("Caixa Kraft" produto do
        // catálogo × "Caixa Kraft" insumo): a unicidade exigida na
        // resolução vale também para a seleção por nome — pegar o
        // primeiro por findIndex responderia um preço sem o usuário
        // ter distinguido os itens (achado Codex PR #377). NÃO
        // seleciona: devolve um item_lookup do nome no ESCOPO do
        // esclarecimento, e o handler resolve de novo — os 2+
        // homônimos viram esclarecimento outra vez, no mesmo formato
        // e fluxo existentes, com as opções numeradas lado a lado
        // (nome igual, fonte e preço distintos), onde só o número
        // distingue um do outro.
        return {
          kind: 'item_lookup',
          source: PLAN_SOURCES.has(seedPlan.scope) ? seedPlan.scope : 'auto',
          nameQuery: candidates[matchIndexes[0]].name,
          intent: 'price',
        };
      }
      if (matchIndexes.length < 1) return null;
      const candidate = candidates[matchIndexes[0]];
      return {
        kind: 'item_by_id',
        source: candidate.source,
        itemId: candidate.id,
        itemName: candidate.name,
        intent: 'price',
        scope: seedPlan.scope,
      };
    }
    const token = selectionToken;
    let index = null;
    if (/^(?:primeir|1|uma?$)/.test(token)) index = 0;
    else if (/^(?:segund|2|dois)/.test(token)) index = 1;
    else if (/^(?:terceir|3|tres)/.test(token)) index = 2;
    else if (/^(?:quart|4|quatro)/.test(token)) index = 3;
    else if (/^(?:quint|5|cinco)/.test(token)) index = 4;
    else if (/^outr/.test(token) && seedPlan.candidates.length === 2) index = 1;
    if (index == null) return null;
    const candidate = seedPlan.candidates[index];
    if (!candidate) return null;
    return {
      kind: 'item_by_id',
      source: candidate.source,
      itemId: candidate.id,
      itemName: candidate.name,
      intent: 'price',
      // Escopo da consulta que gerou o esclarecimento: a referência de
      // item que o handler gravar a partir deste plano o preserva.
      scope: seedPlan.scope,
    };
  }

  if (seedPlan?.kind === 'item') {
    if (STORE_SOURCE_SWAP.test(normalized) || STORE_SOURCE_SWAP_IN_TEXT.test(normalized)) {
      if (seedPlan.source === 'store') return null;
      return { kind: 'item_lookup', source: 'store', nameQuery: seedPlan.itemName, intent: 'price' };
    }
    if (CATALOG_SOURCE_SWAP.test(normalized) || /\be no catalogo\b/.test(normalized) || /\be internamente\b/.test(normalized)) {
      // A troca vale de QUALQUER fonte não-catálogo (lojinha E
      // insumos/modelos): exigir seed da lojinha deixava "e no
      // catálogo?" após consultar um insumo sem resposta
      // determinística, assimetria com as demais trocas explícitas
      // (regressão revisor interno PR #377). Já estando no catálogo,
      // não há troca.
      if (seedPlan.source === 'catalog') return null;
      // Troca EXPLÍCITA de fonte preserva o escopo pedido: "e no
      // catálogo?" é source 'catalog', igual à consulta direta "...no
      // catálogo". Com 'auto', o handler somava insumos e modelos e um
      // insumo homônimo era respondido como se fosse o produto, em vez
      // de dizer que o item não está no catálogo (regressão Codex
      // PR #377).
      return { kind: 'item_lookup', source: 'catalog', nameQuery: seedPlan.itemName, intent: 'price' };
    }
    // Preço referencial do item atual ("e quanto custa ele?", "e qual o
    // preço dele?") vem ANTES da troca genérica de item: sem essa ordem,
    // "quanto custa ele" viraria nome de item e a rota por id ficaria
    // inalcançável. Relê o preço pelo id (preço é fato vivo).
    if (/^(e )?quanto custa( ele| ela| esse| essa)?$/.test(normalized) || /^(e )?qual o preco( dele| dela| desse| dessa)?$/.test(normalized)) {
      return {
        kind: 'item_by_id',
        source: seedPlan.source,
        itemId: seedPlan.itemId,
        itemName: seedPlan.itemName,
        intent: 'price',
        scope: seedPlan.scope,
      };
    }
    const swap = normalized.match(/^e (?:o |a )?(.+)$/);
    if (swap && !/^(quanto|qual|quem|quando|onde)\b/.test(swap[1].trim())) {
      const nameQuery = cleanItemQuery(swap[1]);
      if (nameQuery) {
        // Troca de item retém o ESCOPO PEDIDO da consulta original,
        // não a fonte do item resolvido: consulta explicitamente
        // escopada ("...no catálogo", "...nos insumos") continua na
        // fonte pedida, e consulta genuinamente ampla ('auto')
        // continua ampla. Sem o escopo gravado na referência, todo
        // seed não-lojinha degradava para 'auto' e "e o papel kraft?"
        // após uma consulta escopada ao catálogo respondia o custo do
        // insumo homônimo, que não existe como produto (regressão
        // Codex PR #377). Seed sem escopo (legado ou montado à mão)
        // mantém o comportamento anterior: lojinha fica lojinha e o
        // resto é tratado como amplo.
        const source = PLAN_SOURCES.has(seedPlan.scope)
          ? seedPlan.scope
          : seedPlan.source === 'store'
            ? 'store'
            : 'auto';
        return {
          kind: 'item_lookup',
          source,
          nameQuery,
          intent: 'price',
        };
      }
    }
    return null;
  }

  if (seedPlan?.kind === 'store_list' || seedPlan?.kind === 'search_list') {
    const more = matchListMore(normalized);
    if (more) {
      return {
        ...seedPlan,
        limit: more.requestedLimit || seedPlan.limit || 10,
        offset: (seedPlan.offset || 0) + (seedPlan.limit || 10),
      };
    }
    // Troca explícita de fonte a partir de LISTA: a lista equivalente
    // na fonte nova, com o termo preservado e a paginação resetada
    // (ver swapListPlanSource). Troca para a mesma fonte devolve null
    // ali dentro — comportamento seguro, como já era. A detecção
    // exige a frase puramente referencial (ver detectListSourceSwap):
    // marcador acompanhado de texto novo não é troca de lista.
    const swapTarget = detectListSourceSwap(normalized);
    if (swapTarget) return swapListPlanSource(seedPlan, swapTarget);
    return null;
  }

  // Sem seed: follow-up referencial de fonte ("e na lojinha?") sobre uma
  // consulta reconstruível do histórico do usuário — de ITEM, como
  // sempre, e agora também de LISTA, de forma simétrica: a varredura
  // acompanha qual foi o contexto mais recente (item ou lista) e a
  // troca se aplica a ele.
  if (!Array.isArray(history)) history = [];
  // O gate precisa reconhecer TODO o vocabulário puro de
  // detectListSourceSwap — inclusive a cortesia final e o marcador
  // coloquial "internamente" — para não barrar, antes da reconstrução,
  // trocas legítimas que o ramo de lista aceitaria com seed. As formas
  // em texto seguem apenas como entrada legada das trocas de ITEM; se
  // o contexto reconstruído for uma LISTA, o ramo final volta a exigir
  // a frase puramente referencial e frases com texto novo devolvem
  // null, sem capturar a consulta.
  const pureSwapTarget = detectListSourceSwap(normalized);
  const wantsStore = pureSwapTarget === 'store' || STORE_SOURCE_SWAP_IN_TEXT.test(normalized);
  const wantsCatalog = pureSwapTarget === 'catalog' || /\be no catalogo\b/.test(normalized);
  const wantsSupply = pureSwapTarget === 'supply';
  if (!wantsStore && !wantsCatalog && !wantsSupply) return null;
  let lastLookup = null;
  let lastList = null;
  let lastWasList = false;
  for (const entry of history) {
    if (!entry || entry.role !== 'user' || typeof entry.text !== 'string') continue;
    const parsed = parseCatalogQuery(entry.text);
    if (parsed && parsed.kind === 'item_lookup') {
      lastLookup = parsed;
      lastWasList = false;
      continue;
    }
    if (parsed && (parsed.kind === 'search_list' || parsed.kind === 'store_list')) {
      lastList = parsed;
      lastWasList = true;
      continue;
    }
    const entryNormalized = normalizeMessage(entry.text);
    if (lastWasList && lastList) {
      // Follow-ups intermediários movem a LISTA ativa: a troca de
      // fonte troca a fonte dela e o "mostra mais" avança a página —
      // sem acompanhar, a troca final reconstruía a lista original,
      // não a que o usuário estava vendo.
      const intermediateSwap = detectListSourceSwap(entryNormalized);
      if (intermediateSwap) {
        const swapped = swapListPlanSource(lastList, intermediateSwap);
        if (swapped) lastList = swapped;
        continue;
      }
      const intermediateMore = matchListMore(entryNormalized);
      if (intermediateMore) {
        lastList = {
          ...lastList,
          limit: intermediateMore.requestedLimit || lastList.limit || 10,
          offset: (lastList.offset || 0) + (lastList.limit || 10),
        };
        continue;
      }
    }
    if (!lastLookup) continue;
    // Follow-ups intermediários também movem a consulta reconstruída:
    // a troca de item ("e o papel kraft?") muda o item atual e a troca
    // de fonte muda a fonte. Sem acompanhar os dois, a reconstrução
    // respondia sobre o PRIMEIRO lookup parseável da conversa —
    // "e na lojinha?" após uma troca de item buscava o item antigo na
    // lojinha (regressão revisor interno PR #377). Preço referencial
    // ("e quanto custa ele?") não é troca de item e não move nada.
    if (STORE_SOURCE_SWAP.test(entryNormalized) || STORE_SOURCE_SWAP_IN_TEXT.test(entryNormalized)) {
      lastLookup = { ...lastLookup, source: 'store' };
      continue;
    }
    if (CATALOG_SOURCE_SWAP.test(entryNormalized) || /\be no catalogo\b/.test(entryNormalized)) {
      lastLookup = { ...lastLookup, source: 'catalog' };
      continue;
    }
    const historySwap = entryNormalized.match(/^e (?:o |a )?(.+)$/);
    if (historySwap && !/^(quanto|qual|quem|quando|onde)\b/.test(historySwap[1].trim())) {
      const swappedName = cleanItemQuery(historySwap[1]);
      if (swappedName) {
        lastLookup = { ...lastLookup, nameQuery: swappedName };
        // A troca de item bem-sucedida devolve o contexto mais
        // recente ao ITEM, simétrico ao item_lookup parseado: sem
        // limpar a marca, uma lista de turnos atrás continuava
        // "ativa" para sempre e a troca de fonte final mirava a
        // lista velha, não o item trocado (regressão revisor interno
        // troca de fonte a partir de lista: item → lista → "e o
        // papel kraft?" → "e no catálogo?").
        lastWasList = false;
      }
    }
  }
  // O contexto mais recente manda: lista ativa troca como lista
  // (mesma fonte → null, via swapListPlanSource); senão, o caminho de
  // item de sempre. "e nos insumos?" sobre ITEM segue sem troca —
  // insumos só é destino a partir de lista. Com a lista como contexto
  // mais recente, a troca também exige a frase PURAMENTE referencial
  // (detectListSourceSwap): marcador com texto adicional NÃO cai no
  // caminho de item antigo — devolve null e o parser direto/Gemini
  // decide sobre a mensagem inteira (regressão Codex PR #379).
  if (lastWasList && lastList) {
    const target = detectListSourceSwap(normalized);
    if (!target) return null;
    return swapListPlanSource(lastList, target);
  }
  if (!lastLookup) return null;
  if (wantsStore && lastLookup.source !== 'store') {
    return { kind: 'item_lookup', source: 'store', nameQuery: lastLookup.nameQuery, intent: 'price' };
  }
  if (wantsCatalog && lastLookup.source !== 'catalog') {
    // Mesmo escopo explícito do caminho com seed: 'catalog', nunca
    // 'auto' (regressão Codex PR #377) — e de qualquer fonte, como no
    // caminho com seed (regressão revisor interno PR #377).
    return { kind: 'item_lookup', source: 'catalog', nameQuery: lastLookup.nameQuery, intent: 'price' };
  }
  return null;
}

module.exports = {
  parseCatalogQuery,
  parseCatalogFollowUp,
  resolveCatalogItem,
  formatItemDetail,
  formatItemClarification,
  formatItemNotFound,
  formatStoreList,
  formatSearchList,
  serializeCatalogPlan,
  catalogPlanFromSerialized,
  sanitizeCatalogText,
  serializableCatalogCandidates,
};
