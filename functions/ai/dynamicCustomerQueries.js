/**
 * Parser/planner dinâmico de consultas de clientes (fase 2 dinâmica).
 *
 * Promoção do grupo 2 da triagem da Fase C (feedback promovido
 * 1GRYZQaaeQtaDqABC3zB): perguntas sobre uma cliente nomeada e sobre
 * devedores caíam no Gemini mesmo sendo consulta estruturada sobre dado
 * que os executores existentes já sabem buscar.
 *
 * Escopo conservador, somente leitura e determinístico:
 * - cliente nomeada: detalhe (pedidos abertos, saldo, próximo passo
 *   factual), contato e total já pago;
 * - devedores: agregação por cliente sobre pedidos com saldo em aberto;
 * - resolução de nome em camadas (exata > prefixo > substring), com
 *   esclarecimento quando há 2+ candidatas plausíveis — nunca escolhe
 *   uma pessoa por substring silenciosamente;
 * - escrita, análise, orçamentos e síntese interpretativa retornam null
 *   e seguem no fluxo Gemini.
 */

const { normalizeMessage } = require('./deterministicRoutes');

// Análise, criação de texto, escrita e temas fora do escopo: Gemini.
const GEMINI_ONLY = /\b(risco|prioriz\w*|recomend\w*|analis\w*|compar\w*|por ?que|tendencia|diagnostico|cria|criar|crie|cadastrar|registra|registrar|envia|enviar|manda|mandar|cobranca|cobrar|mensagem|whatsapp dela|orcamento|preco|quanto cobrar|melhor cliente|mais importante|mais compra|maior comprador)\b/;
const MUTATION = /\b(cancele|cancelar|exclua|excluir|apague|apagar|remova|remover|arquive|arquivar|conclua|finalize|marque|mude|mudar|altere|alterar|atualize|atualizar|edite|editar|delete|deletar)\b/;
// Intenção mista com outro domínio não é representável por esta consulta.
const MIXED_OPERATIONAL = /\b(financeiro|resumo do dia|estoque|galeria|e-?mails?|orcamentos|e tambem|alem disso)\b/;

const NAME_STOPWORDS = new Set([
  'pedido', 'pedidos', 'encomenda', 'encomendas', 'cliente', 'clientes',
  'saldo', 'telefone', 'contato', 'historico', 'hoje', 'amanha', 'ontem',
  'semana', 'mes', 'favor', 'gentileza', 'agora', 'aqui', 'ali',
  'dela', 'dele', 'ela', 'ele', 'essa', 'esse', 'esta', 'este',
  'aquela', 'aquele', 'dessa', 'desse', 'nela', 'nele',
]);

function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  let name = raw.replace(/[?.!,;:]+$/g, '').trim();
  name = name.replace(/^(?:a\s+|o\s+)?(?:cliente\s+)?/, '').trim();
  name = name.replace(/\s+(?:por favor|hoje|agora)$/, '').trim();
  if (!name) return null;
  const words = name.split(/\s+/);
  if (words.length < 1 || words.length > 5) return null;
  if (name.length < 2 || name.length > 60) return null;
  if (/\d/.test(name)) return null;
  for (const word of words) {
    if (NAME_STOPWORDS.has(word)) return null;
    if (!/^[a-z]+$/.test(word)) return null;
    if (word.length < 2 && !['de', 'da', 'do', 'das', 'dos', 'e'].includes(word)) return null;
  }
  if (NAME_STOPWORDS.has(words[0])) return null;
  return name;
}

// Gatilhos com captura do nome. A ordem importa: padrões mais específicos
// (contato, já pagou, o que falta) vêm antes dos genéricos (pedidos da X).
const NAME_TRIGGERS = [
  { intent: 'detail', pattern: /\bo que falta (?:para|pra) concluir o pedido d(?:a|o|e) (.+)$/ },
  { intent: 'detail', pattern: /\bo que falta (?:para|pra) (?:a|o) (.+?) concluir\b/ },
  { intent: 'contact', pattern: /\b(?:qual (?:e )?o )?(?:telefone|contato|whatsapp|celular) d(?:a|o) (.+)$/ },
  { intent: 'contact', pattern: /\bcontato d(?:a|o) (.+)$/ },
  { intent: 'paid', pattern: /\bquanto (?:a |o )?(.+?) ja pagou\b/ },
  { intent: 'paid', pattern: /\bquanto ja pagou (?:a |o )?(.+)$/ },
  { intent: 'detail', pattern: /\bqual (?:e )?o saldo d(?:a|o) (.+)$/ },
  { intent: 'detail', pattern: /\bsaldo d(?:a|o) (?:cliente )?(.+)$/ },
  { intent: 'detail', pattern: /\bquanto (?:a |o )?(.+?) (?:esta devendo|ta devendo|deve)\b/ },
  { intent: 'detail', pattern: /\bhistorico d(?:a|o) (?:cliente )?(.+)$/ },
  { intent: 'detail', pattern: /\bultimos pedidos d(?:a|o) (?:cliente )?(.+)$/ },
  { intent: 'detail', pattern: /\bpedidos d(?:a|o) (?:cliente )?(.+)$/ },
  { intent: 'detail', pattern: /\bcomo (?:esta|anda) (?:a |o )?(.+)$/ },
];

const DEBTOR_PATTERNS = [
  /\bquem (?:esta|ta|estao|ainda)? ?(?:devendo|deve|nao pagou)\b/,
  /\bquem tem saldo (?:em aberto|a receber|pendente)\b/,
  /\bquais clientes (?:estao devendo|tem saldo|tem pagamento|devem)\b/,
  /\bclientes? (?:com|que tem|que estao com) (?:saldo|pagamento) (?:em aberto|pendente|a receber)\b/,
  /\bclientes? devedor\w*\b/,
  /\blista de devedor\w*\b/,
  /\bquem (?:sao )?os devedor\w*\b/,
];

function extractLimit(normalized, fallback = 10) {
  const match = normalized.match(/\b(?:top|primeir[oa]s?|mostra(?:r)?|lista(?:r)?|limite de|so|apenas)\s+(\d{1,3})\b/)
    || normalized.match(/\b(\d{1,3})\s+(?:clientes|devedores)\b/);
  if (!match) return fallback;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(value, 50);
}

function isDebtorIntent(normalized) {
  return DEBTOR_PATTERNS.some((pattern) => pattern.test(normalized));
}

function parseAmountToken(token) {
  // Formato pt-BR sobre a mensagem ORIGINAL: "1.000,50" → 1000.50.
  const value = Number(String(token).replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : null;
}

const AMOUNT_PATTERN = '(\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:,\\d{1,2})?)';

/**
 * Qualificadores de valor na pergunta de devedores. Sem qualificador,
 * retorna {} (consulta genérica). Com qualificador representável
 * (acima de / pelo menos / abaixo de ...), retorna o filtro. Com
 * qualificador NÃO representável (atrasados, vencidos, há N dias),
 * retorna null: a pergunta não pode ser respondida com outro conjunto
 * financeiro — segue no Gemini.
 */
function parseDebtorAmountFilters(normalized, rawSearch = '') {
  const hasQualifier = /\b(acima|abaixo|mais de|menos de|maior|maiores|menor|menores|pelo menos|no minimo|minimo|superior|inferior|vencid\w*|atrasad\w*)\b/.test(normalized);
  if (!hasQualifier) return {};
  if (/\b(vencid\w*|atrasad\w*)\b/.test(normalized)) return null;
  // "mais de 30 dias" é tempo, não valor: qualificador não representável.
  if (/\b\d+\s*(dias?|meses|mes|semanas?|anos?)\b/.test(normalized)) return null;
  // O valor é extraído da mensagem original (rawSearch): a normalização
  // de intenção apaga '.' e ',' e destruiria "1.000,50" antes da leitura.
  const source = rawSearch || normalized;
  const minMatch = source.match(new RegExp(`\\b(acima de|mais de|maior(?:es)? (?:que|de)|superior a)\\s*(?:r\\$\\s*)?${AMOUNT_PATTERN}`))
    || source.match(new RegExp(`\\b(pelo menos|no minimo|minimo de)\\s*(?:r\\$\\s*)?${AMOUNT_PATTERN}`));
  const maxMatch = source.match(new RegExp(`\\b(?:abaixo de|menos de|menor(?:es)? (?:que|de)|inferior a)\\s*(?:r\\$\\s*)?${AMOUNT_PATTERN}`));
  const filters = {};
  if (minMatch) {
    const value = parseAmountToken(minMatch[2]);
    if (value == null) return null;
    filters.minRemaining = value;
    filters.minExclusive = !/^(pelo menos|no minimo|minimo de)$/.test(minMatch[1]);
  }
  if (maxMatch) {
    const value = parseAmountToken(maxMatch[1]);
    if (value == null) return null;
    filters.maxRemaining = value;
  }
  if (filters.minRemaining == null && filters.maxRemaining == null) return null;
  return filters;
}

/**
 * Remove contexto passado que não é a intenção atual — o caso real da
 * triagem: "A cliente Ana Teste, do telefone 11 98888-7777, pediu um
 * orçamento de R$ 350,00. O que falta para concluir o pedido dela?".
 * Telefone e o orçamento já pedido são cenário; a pergunta é a última
 * parte. Sem remover, o parser rejeitaria a frase inteira por causa da
 * palavra "orçamento" ou tentaria resolver "dela" como nome.
 */
function stripPastContext(normalized) {
  return normalized
    .replace(/\bdo telefone [\d\s-]+/, ' ')
    .replace(/\bpediu (?:um |o )?orcamento(?: de r? ?[\d ]+)?/, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Qualificador temporal que o total "já pagou" (soma do histórico
// listado, sem período) não representa: "este mês", "mês passado" etc.
const TEMPORAL_QUALIFIER = /\b((este|nesse|neste|deste|desse) (mes|ano)|(mes|ano|semana) (passad\w*|anterior)|ultim\w* (mes|ano|semana|dias|meses)|nos ultimos|no mes de|ontem|anteontem)\b/;

function parseNormalized(normalized, rawSearch = '') {
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized) || MIXED_OPERATIONAL.test(normalized)) return null;

  if (isDebtorIntent(normalized)) {
    const amountFilters = parseDebtorAmountFilters(normalized, rawSearch);
    if (amountFilters === null) return null;
    return {
      kind: 'debtors',
      limit: extractLimit(normalized),
      offset: 0,
      sortBy: 'remaining',
      labels: ['clientes com saldo em aberto'],
      ...amountFilters,
    };
  }

  for (const trigger of NAME_TRIGGERS) {
    const match = normalized.match(trigger.pattern);
    if (!match) continue;
    const nameQuery = cleanName(match[1]);
    if (!nameQuery) continue;
    if (trigger.intent === 'paid') {
      // Qualquer restrição depois de "já pagou" (período, pedido
      // específico) muda o escopo do total e o plano não a representa:
      // não casa — segue no Gemini. Só preenchimento ("no total",
      // "por favor") é tolerado.
      const remainder = normalized
        .slice(match.index + match[0].length)
        .replace(/\b(por favor|no total|ao todo|no geral)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (remainder) return null;
    }
    return {
      kind: 'customer_lookup',
      nameQuery,
      intent: trigger.intent,
      limit: 20,
    };
  }

  // Cliente nomeada em qualquer ponto da frase + pergunta referencial
  // ("o que falta ... pedido dela?"): o nome vem da menção explícita
  // "cliente X", nunca do pronome.
  const named = normalized.match(/(?:^|\s)(?:a\s+)?cliente\s+([a-z][a-z\s]*?)(?=\s+(?:o que falta|qual|quanto|tem|esta|pediu|quer|vai)\b|\s*$)/);
  if (named && /\b(o que falta|saldo|historico|pedidos|telefone|contato|ja pagou|quanto)\b/.test(normalized)) {
    const nameQuery = cleanName(named[1]);
    if (nameQuery) {
      const intent = /\b(telefone|contato)\b/.test(normalized)
        ? 'contact'
        : /\bja pagou\b/.test(normalized) ? 'paid' : 'detail';
      if (intent === 'paid' && TEMPORAL_QUALIFIER.test(normalized)) return null;
      return { kind: 'customer_lookup', nameQuery, intent, limit: 20 };
    }
  }
  return null;
}

/**
 * Retorna plano { kind:'debtors'|'customer_lookup', ... },
 * ou null (segue no Gemini). Esclarecimento de nome acontece no handler,
 * depois da resolução contra o banco.
 */
function parseCustomerQuery(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 140) return null;
  // Versão crua (minúsculas sem acentos, pontuação preservada) só para
  // extrair valores monetários com separadores pt-BR intactos.
  const rawSearch = String(message || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const direct = parseNormalized(normalized, rawSearch);
  if (direct) return direct;
  const stripped = stripPastContext(normalized);
  if (stripped !== normalized) return parseNormalized(stripped, stripPastContext(rawSearch));
  return null;
}

function normalizeName(value) {
  return normalizeMessage(String(value || '')).replace(/\s+/g, ' ').trim();
}

/**
 * Resolução de nome em camadas sobre as candidatas já filtradas pelo
 * escopo: exata (nome completo) > prefixo do nome completo > substring.
 * A primeira camada com resultado decide; 2+ nomes distintos nela viram
 * ambiguidade. Candidatas que casam só por cidade/e-mail/telefone (a
 * busca do repositório também filtra por esses campos) são ignoradas.
 */
function resolveCustomerByName(nameQuery, customers = []) {
  const query = normalizeName(nameQuery);
  if (!query) return { status: 'not_found', candidates: [] };
  const byId = new Map();
  for (const customer of customers || []) {
    if (!customer || !customer.id || !customer.name) continue;
    if (String(customer.id).startsWith('cust-')) continue; // derivados de equipe, não cadastro
    if (!byId.has(customer.id)) byId.set(customer.id, customer);
  }
  const all = [...byId.values()];
  const tiers = [
    (name) => name === query,
    (name) => name.startsWith(query),
    (name) => name.includes(query),
  ];
  for (const inTier of tiers) {
    const matched = all.filter((customer) => inTier(normalizeName(customer.name)));
    if (matched.length === 1) return { status: 'found', customer: matched[0], candidates: matched };
    if (matched.length > 1) return { status: 'ambiguous', candidates: matched.slice(0, 5) };
  }
  return { status: 'not_found', candidates: [] };
}

function formatNameClarification(nameQuery, candidates) {
  const options = candidates
    .map((customer, index) => `${index + 1}. **${customer.name}**${customer.city ? ` (${customer.city})` : ''}`)
    .join('\n');
  return [
    `Encontrei mais de uma cliente parecida com “${nameQuery}” e não vou escolher por palpite:`,
    options,
    'Responda com o número, o nome completo ou diga **“a outra”** quando forem só duas.',
  ].join('\n');
}

function formatCustomerNotFound(nameQuery) {
  return [
    `Não encontrei nenhuma cliente com o nome “${nameQuery}” no seu escopo.`,
    'Confira a grafia ou tente o nome completo — posso buscar de novo com outra grafia.',
  ].join('\n');
}

const STATUS_LABELS = {
  pending: 'pendente',
  'in-progress': 'em produção',
  completed: 'concluído',
  cancelled: 'cancelado',
  overdue: 'atrasado',
  unknown: 'status desconhecido',
};

// O histórico (executeGetCustomerHistory) devolve o status persistido
// SEM normalizar: legado usa "cancelado"/"cancelada"/"concluido"/
// "entregue". Sem este espelho dos aliases de sanitizeOrderForAi, um
// pedido cancelado legado entrava como aberto e o saldo virava cobrança
// indevida.
function normalizeOrderStatus(status) {
  const raw = String(status || 'pending').toLowerCase().trim();
  if (['completed', 'concluido', 'concluído', 'delivered', 'entregue', 'finalizado', 'pronto'].includes(raw)) return 'completed';
  if (['cancelled', 'canceled', 'cancelado', 'cancelada'].includes(raw)) return 'cancelled';
  if (['in-progress', 'in_progress', 'em-andamento', 'em_andamento', 'producao', 'produção', 'em producao', 'em produção', 'recebido', 'received', 'in_contact'].includes(raw)) return 'in-progress';
  return 'pending';
}

function formatBrl(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDateBr(value) {
  const dateOnly = String(value || '').slice(0, 10);
  const match = dateOnly.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : 'sem prazo';
}

function isOpenOrder(order) {
  return order.status !== 'completed' && order.status !== 'cancelled';
}

/** Próximo passo estritamente factual a partir de status e saldo. */
function nextStepsForOrder(order) {
  // Cancelado nunca gera passo de cobrança, mesmo com saldo persistido.
  if (order.status === 'cancelled') return ['pedido cancelado'];
  const steps = [];
  const remaining = Number(order.remainingAmount);
  const hasAmounts = Number.isFinite(Number(order.remainingAmount)) && order.remainingAmount !== undefined;
  if (hasAmounts && remaining > 0) steps.push(`receber ${formatBrl(remaining)}`);
  if (order.status === 'pending') steps.push('aguardando produção');
  else if (order.status === 'in-progress') steps.push(`em produção, entrega prevista ${formatDateBr(order.deliveryDate)}`);
  else if (order.status === 'completed') steps.push('pedido concluído');
  return steps;
}

/**
 * Detalhe da cliente a partir do histórico (executeGetCustomerHistory).
 * Valores só aparecem quando o executor os expôs (permissão de
 * pagamentos); sem eles, a resposta declara a ausência em vez de omitir
 * em silêncio.
 */
function formatCustomerDetail(history, { intent = 'detail' } = {}) {
  const customer = history?.customer || {};
  const orders = (Array.isArray(history?.orders) ? history.orders : [])
    .map((order) => ({ ...order, status: normalizeOrderStatus(order?.status) }));
  const name = customer.name || 'Cliente';
  const headerParts = [`👤 **${name}**`];
  if (customer.phone) headerParts.push(`📱 ${customer.phone}`);
  if (customer.city) headerParts.push(customer.city);
  const header = headerParts.join(' · ');

  if (history?.ordersPermissionRequired) {
    return `${header}\n\nEncontrei o cadastro, mas os pedidos dela exigem a permissão de leitura de pedidos (orders:read) — sem ela eu não consigo dizer o que falta concluir.`;
  }

  const hasAmounts = orders.some((order) => order.remainingAmount !== undefined || order.paidAmount !== undefined);
  const openOrders = orders.filter(isOpenOrder);
  // Saldo a receber soma pedidos NÃO cancelados, concluídos inclusive:
  // produção concluída com saldo positivo continua sendo dívida — a
  // agregação de devedores já trata assim.
  const totalRemaining = hasAmounts
    ? orders
      .filter((order) => order.status !== 'cancelled')
      .reduce((sum, order) => sum + (Number(order.remainingAmount) || 0), 0)
    : null;
  const totalPaid = hasAmounts
    ? orders.reduce((sum, order) => sum + (Number(order.paidAmount) || 0), 0)
    : null;

  if (intent === 'paid') {
    if (!hasAmounts) {
      return `${header}\n\nNão consigo mostrar quanto ela já pagou: os valores ficam ocultos pela sua permissão de pagamentos.`;
    }
    const lines = [
      header,
      '',
      `💰 **${name}** já pagou **${formatBrl(totalPaid)}** em ${orders.length} pedido(s) listado(s).`,
      totalRemaining > 0
        ? `Ainda falta receber **${formatBrl(totalRemaining)}** (pedidos não cancelados).`
        : 'Nenhum saldo em aberto nos pedidos listados.',
    ];
    if (history.hasMore) lines.push('⚠️ A lista de pedidos foi truncada: os totais consideram só os pedidos exibidos.');
    return lines.join('\n');
  }

  if (intent === 'contact') {
    const contact = [
      header,
      '',
      customer.phone
        ? `Telefone/WhatsApp de **${name}**: ${customer.phone}`
        : `Não há telefone/WhatsApp cadastrado para **${name}**.`,
    ];
    if (customer.city) contact.push(`Cidade: ${customer.city}`);
    return contact.join('\n');
  }

  const lines = [header, ''];
  if (orders.length === 0) {
    lines.push(`Nenhum pedido encontrado para **${name}** no seu escopo.`);
    return lines.join('\n');
  }
  if (hasAmounts) {
    lines.push(`Pedidos em aberto: **${openOrders.length}** · Saldo a receber: **${formatBrl(totalRemaining)}** · Já pago (nos listados): **${formatBrl(totalPaid)}**`);
  } else {
    lines.push(`Pedidos em aberto: **${openOrders.length}** · ⚠️ Valores ocultos pela sua permissão de pagamentos.`);
  }
  lines.push('');
  const shown = openOrders.length > 0 ? openOrders : orders.slice(0, 3);
  if (openOrders.length === 0) lines.push('Nenhum pedido em aberto. Últimos pedidos:');
  for (const order of shown) {
    const parts = [
      `• **${order.orderNumber}** — ${order.productName || 'produto'}`,
      STATUS_LABELS[order.status] || order.status || 'sem status',
      `entrega ${formatDateBr(order.deliveryDate)}`,
    ];
    if (hasAmounts && order.remainingAmount !== undefined) {
      parts.push(`saldo ${formatBrl(order.remainingAmount)}`);
    }
    const steps = nextStepsForOrder(order);
    lines.push(parts.join(' | ') + (steps.length ? `\n  → falta: ${steps.join(' · ')}` : ''));
  }
  if (history.hasMore) {
    lines.push(`\n⚠️ Mostrando ${orders.length} de ${history.totalFound} pedido(s): a lista foi truncada e os totais são parciais.`);
  }
  return lines.join('\n');
}

/**
 * Agrega pedidos com saldo em aberto por cliente. Ordena ANTES de
 * qualquer corte (o chamador pagina a lista agregada, não os pedidos).
 */
function aggregateDebtors(orders = []) {
  const map = new Map();
  for (const order of orders || []) {
    if (!order || normalizeOrderStatus(order.status) === 'cancelled') continue;
    const remaining = Number(order.remainingAmount ?? order?.payment?.remainingAmount ?? 0) || 0;
    if (!(remaining > 0)) continue;
    const key = order.customerId
      ? `id:${order.customerId}`
      : `name:${normalizeName(order.customerName || 'cliente')}`;
    const existing = map.get(key) || {
      key,
      customerId: order.customerId || null,
      name: order.customerName || 'Cliente',
      totalRemaining: 0,
      ordersCount: 0,
      nextDeliveryDate: null,
    };
    existing.totalRemaining += remaining;
    existing.ordersCount += 1;
    const date = String(order.deliveryDate || '').slice(0, 10);
    if (date && (!existing.nextDeliveryDate || date < existing.nextDeliveryDate)) {
      existing.nextDeliveryDate = date;
    }
    map.set(key, existing);
  }
  return [...map.values()].sort((a, b) => b.totalRemaining - a.totalRemaining
    || a.name.localeCompare(b.name));
}

function formatDebtorsList(debtors, plan, meta = {}) {
  const total = Number.isFinite(meta.totalDebtors) ? meta.totalDebtors : debtors.length;
  const offset = plan.offset || 0;
  const header = '💰 **Clientes com saldo em aberto**';
  const filterParts = [];
  if (Number.isFinite(plan.minRemaining)) {
    filterParts.push(plan.minExclusive
      ? `saldo acima de ${formatBrl(plan.minRemaining)}`
      : `saldo de pelo menos ${formatBrl(plan.minRemaining)}`);
  }
  if (Number.isFinite(plan.maxRemaining)) {
    filterParts.push(`saldo abaixo de ${formatBrl(plan.maxRemaining)}`);
  }
  const filterLine = filterParts.length ? `\nFiltro aplicado: ${filterParts.join(' e ')}.` : '';
  if (total === 0) {
    // Leitura truncada não prova inexistência: fora da amostra pode
    // haver devedora que passaria no filtro.
    if (meta.isPartial) {
      return `${header}${filterLine}\n\nNão encontrei nenhuma cliente com saldo em aberto **na parte lida** — a leitura de pedidos atingiu o limite e foi truncada, então pode haver devedores fora desta amostra.`;
    }
    return `${header}${filterLine}\n\nNenhuma cliente com saldo em aberto no seu escopo. 🎉`;
  }
  const lines = debtors.map((debtor) => {
    const parts = [
      `• **${debtor.name}** — ${formatBrl(debtor.totalRemaining)}`,
      `${debtor.ordersCount} pedido(s) em aberto`,
    ];
    if (debtor.nextDeliveryDate) parts.push(`próxima entrega ${formatDateBr(debtor.nextDeliveryDate)}`);
    return parts.join(' | ');
  });
  const showing = offset > 0
    ? `Mostrando ${offset + 1}–${offset + debtors.length} de ${total} cliente(s) com saldo.`
    : `Encontrei ${total} cliente(s) com saldo; mostrando ${debtors.length}.`;
  const grandTotal = Number.isFinite(meta.totalRemaining)
    ? `\nTotal em aberto (todas as listadas): **${formatBrl(meta.totalRemaining)}**.`
    : '';
  const partial = meta.isPartial
    ? '\n⚠️ A leitura de pedidos atingiu o limite: pode haver mais saldo fora desta lista.'
    : '';
  const more = meta.hasMore
    ? '\nDiga **“mostra mais”** para continuar, ou **“ordena por nome”** para ordenar alfabeticamente.'
    : '';
  return `${header}${filterLine}\n${showing}${grandTotal}${partial}\n\n${lines.join('\n')}${more}`;
}

// ---------------------------------------------------------------------------
// Referência estruturada (customer_query): sem nome nem telefone — só o id
// da cliente resolvida, o modo e a paginação. Nome é resolvido de novo no
// backend a cada follow-up, a partir do id validado.
// ---------------------------------------------------------------------------

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PLAN_MODES = new Set(['customer', 'debtors', 'ambiguous']);
const PLAN_INTENTS = new Set(['detail', 'contact', 'paid']);

function validAmountFilter(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 10000000 ? number : null;
}

function serializeCustomerPlan(plan) {
  if (!plan) return null;
  if (plan.kind === 'debtors') {
    const serialized = {
      mode: 'debtors',
      limit: plan.limit || 10,
      offset: plan.offset || 0,
      sortBy: plan.sortBy === 'name' ? 'name' : 'remaining',
    };
    const minRemaining = validAmountFilter(plan.minRemaining);
    if (minRemaining != null) {
      serialized.minRemaining = minRemaining;
      serialized.minExclusive = plan.minExclusive !== false;
    }
    const maxRemaining = validAmountFilter(plan.maxRemaining);
    if (maxRemaining != null) serialized.maxRemaining = maxRemaining;
    return serialized;
  }
  if (plan.kind === 'ambiguous') {
    const candidateIds = (plan.candidateIds || []).filter((id) => ID_PATTERN.test(String(id || ''))).slice(0, 5);
    if (!candidateIds.length) return null;
    return { mode: 'ambiguous', candidateIds };
  }
  if (plan.kind === 'customer_lookup' || plan.kind === 'customer') {
    const customerId = plan.customerId ? String(plan.customerId) : null;
    if (!customerId || !ID_PATTERN.test(customerId)) return null;
    return {
      mode: 'customer',
      customerId,
      intent: PLAN_INTENTS.has(plan.intent) ? plan.intent : 'detail',
    };
  }
  return null;
}

function customerPlanFromSerialized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!PLAN_MODES.has(raw.mode)) return null;
  if (raw.mode === 'debtors') {
    const plan = {
      kind: 'debtors',
      limit: Math.min(Math.max(Number(raw.limit) || 10, 1), 50),
      offset: Math.min(Math.max(Number(raw.offset) || 0, 0), 5000),
      sortBy: raw.sortBy === 'name' ? 'name' : 'remaining',
      labels: ['clientes com saldo em aberto'],
    };
    const minRemaining = validAmountFilter(raw.minRemaining);
    if (minRemaining != null) {
      plan.minRemaining = minRemaining;
      plan.minExclusive = raw.minExclusive !== false;
    }
    const maxRemaining = validAmountFilter(raw.maxRemaining);
    if (maxRemaining != null) plan.maxRemaining = maxRemaining;
    return plan;
  }
  if (raw.mode === 'ambiguous') {
    const candidateIds = Array.isArray(raw.candidateIds)
      ? raw.candidateIds.filter((id) => ID_PATTERN.test(String(id || ''))).slice(0, 5)
      : [];
    if (!candidateIds.length) return null;
    return { kind: 'ambiguous', candidateIds };
  }
  const customerId = String(raw.customerId || '');
  if (!ID_PATTERN.test(customerId)) return null;
  return {
    kind: 'customer',
    customerId,
    intent: PLAN_INTENTS.has(raw.intent) ? raw.intent : 'detail',
  };
}

// Seleção pós-esclarecimento precisa ser a mensagem INTEIRA: procurar
// ordinal/número em qualquer posição desviava consulta nova ("top 2
// clientes devedores" virava "escolhe a segunda candidata").
const SELECTION_ONLY = /^(?:a |o |numero |n )?(primeir[oa]|segund[oa]|terceir[oa]|outr[oa]|1|2|3)$/;

/**
 * Follow-ups sobre a última consulta de clientes da conversa.
 * Com seed (referência estruturada validada) aplica só o modificador
 * atual; sem seed, reconstrói a consulta das mensagens do usuário no
 * histórico (a resolução de nome acontece de novo no handler).
 */
function parseCustomerFollowUp(message = '', history = [], seedPlan = null) {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 60) return null;
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized)) return null;

  // Follow-up "quanto ela já pagou" com restrição (período, pedido)
  // também não é representável: mesma regra do parser direto — qualquer
  // sobra além da frase referencial e de preenchimento recusa o atalho.
  if (/\bquanto (ela|ele)( ja)? pagou\b/.test(normalized)) {
    const remainder = normalized
      .replace(/\b(e )?quanto (ela|ele)( ja)? pagou\b/, ' ')
      .replace(/\b(por favor|no total|ao todo|no geral)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (remainder) return null;
  }

  if (seedPlan?.kind === 'ambiguous') {
    const selection = normalized.match(SELECTION_ONLY);
    if (!selection) return null;
    const token = selection[1];
    let index = null;
    if (/^(?:primeir|1)/.test(token)) index = 0;
    else if (/^(?:segund|2)/.test(token)) index = 1;
    else if (/^(?:terceir|3)/.test(token)) index = 2;
    else if (/^outr/.test(token) && seedPlan.candidateIds.length === 2) index = 1;
    if (index == null) return null;
    const customerId = seedPlan.candidateIds[index];
    if (!customerId) return null;
    return { kind: 'customer', customerId, intent: 'detail' };
  }

  if (seedPlan?.kind === 'customer') {
    if (/\bquanto (ela|ele) ja pagou\b/.test(normalized) || /^e quanto (ela|ele) pagou\b/.test(normalized)) {
      return { ...seedPlan, intent: 'paid' };
    }
    if (/\b(pedidos dela|pedidos dele|historico dela|historico dele)\b/.test(normalized)) {
      return { ...seedPlan, intent: 'detail' };
    }
    if (/\b(telefone|contato) (dela|dele)\b/.test(normalized)) {
      return { ...seedPlan, intent: 'contact' };
    }
    return null;
  }

  if (seedPlan?.kind === 'debtors') {
    const isMore = /^(mostra|mostrar|ver|lista|listar)? ?(mais|outros|proximos|continuar|continua)( \d{1,3})?$/.test(normalized)
      || /^ver mais$/.test(normalized);
    if (isMore) {
      return { ...seedPlan, offset: (seedPlan.offset || 0) + (seedPlan.limit || 10) };
    }
    if (/\bordena\w* por nome\b/.test(normalized) || /\bem ordem alfabetica\b/.test(normalized)) {
      return { ...seedPlan, sortBy: 'name', offset: 0 };
    }
    if (/\bordena\w* por saldo\b/.test(normalized) || /\bmaior saldo\b/.test(normalized)) {
      return { ...seedPlan, sortBy: 'remaining', offset: 0 };
    }
    return null;
  }

  // Sem seed: só follow-up referencial ("quanto ela já pagou?") sobre uma
  // consulta nomeada reconstruível do histórico do usuário.
  if (!Array.isArray(history)) history = [];
  const isReferential = /\b(quanto (ela|ele) ja pagou|pedidos dela|pedidos dele|telefone dela|telefone dele|contato dela|contato dele)\b/.test(normalized);
  if (!isReferential) return null;
  let lastLookup = null;
  for (const entry of history) {
    if (!entry || entry.role !== 'user' || typeof entry.text !== 'string') continue;
    const parsed = parseCustomerQuery(entry.text);
    if (parsed && parsed.kind === 'customer_lookup') lastLookup = parsed;
  }
  if (!lastLookup) return null;
  const intent = /\bquanto (ela|ele) ja pagou\b/.test(normalized)
    ? 'paid'
    : /\b(telefone|contato) (dela|dele)\b/.test(normalized) ? 'contact' : 'detail';
  return { ...lastLookup, intent };
}

module.exports = {
  parseCustomerQuery,
  parseCustomerFollowUp,
  resolveCustomerByName,
  formatNameClarification,
  formatCustomerNotFound,
  formatCustomerDetail,
  aggregateDebtors,
  formatDebtorsList,
  serializeCustomerPlan,
  customerPlanFromSerialized,
};
