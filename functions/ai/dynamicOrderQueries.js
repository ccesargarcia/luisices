/**
 * Parser/planner dinâmico de consultas de pedidos (fase 1 dinâmica).
 *
 * Não é lista de frases decoradas: extrai intenção e parâmetros (status,
 * pagamento, janela de entrega, ordenação, limite) de variações naturais e
 * monta o plano para os executores existentes. Ambiguidade resolvível vira
 * pergunta de esclarecimento; intenção mista, escrita, análise ou filtro
 * fora do escopo retorna null e segue no fluxo Gemini.
 */

const { normalizeMessage } = require('./deterministicRoutes');

const STATUS_FILTERS = [
  { key: 'overdue', label: 'atrasados', pattern: /\batrasad[oa]s?\b|\bem atraso\b|\bvencid[oa]s?\b/ },
  { key: 'in-progress', label: 'em produção', pattern: /\bem producao\b|\bproduzindo\b|\bem andamento\b/ },
  { key: 'pending', label: 'pendentes', pattern: /\bpendentes?\b|\baguardando producao\b|\bna fila\b/ },
  { key: 'completed', label: 'concluídos', pattern: /\bconcluid[oa]s?\b|\bentregues\b|\bfinalizad[oa]s?\b/ },
  { key: 'cancelled', label: 'cancelados', pattern: /\bcancelad[oa]s?\b/ },
];

const PAYMENT_FILTERS = [
  { key: 'partial', label: 'pagamento parcial', pattern: /\bpagamento parcial\b|\bparcialmente pagos?\b|\bpagos? parcialmente\b|\bparciais\b/ },
  { key: 'pending', label: 'sem sinal/sem pagamento', pattern: /\bsem sinal\b|\bsem pagamento\b|\bnao pagos?\b|\baguardando (?:sinal|pagamento)\b|\bsem entrada\b|\bpendentes? de pagamento\b|\bpagamento pendente\b/ },
  { key: 'paid', label: 'pagos/quitados', pattern: /\bquitad[oa]s?\b|\btotalmente pagos?\b|\bpagos?\b/ },
];

// Análise, criação de texto, escrita e risco/prioridade são do Gemini:
// o banco calcula, mas a interpretação não é uma lista simples.
const GEMINI_ONLY = /\b(risco|prioriz\w*|recomend\w*|analis\w*|compar\w*|por ?que|tendencia|diagnostico|cria|criar|crie|cadastrar|registra|registrar|envia|enviar|manda|mandar|cobranca|cobrar|mensagem|whatsapp|orcamento|preco|quanto cobrar)\b/;
// Verbos de mutação nunca viram lista: "cancele os pedidos em produção"
// precisa da confirmação do fluxo normal, não de uma lista silenciosa.
// Intenção operacional mista não é representável por uma lista só:
// "pedidos em produção e resumo do financeiro" segue no Gemini.
const MIXED_OPERATIONAL = /\b(financeiro|resumo do dia|agenda|clientes|estoque|galeria|whatsapp|e-?mails?|orcamentos?|e tambem|alem disso)\b/;
const MUTATION = /\b(cancele|cancelar|exclua|excluir|apague|apagar|remova|remover|arquive|arquivar|conclua|finalize|marque|mude|mudar|altere|alterar|atualize|atualizar|edite|editar|delete|deletar)\b/;
// Filtros que esta fase não executa: deixar o Gemini tentar com as
// ferramentas dele em vez de fingir uma lista filtrada.
const UNSUPPORTED_FILTER = /\b(equipe|atribuid\w*|responsavel|sem responsavel|tema|cor|cliente|clientes)\b/;

function extractLimit(normalized) {
  const match = normalized.match(/\b(?:top|primeir[oa]s?|mostra(?:r)?|lista(?:r)?|limite de|so|apenas)\s+(\d{1,3})\b/)
    || normalized.match(/\b(\d{1,3})\s+(?:pedidos|entregas|encomendas)\b/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 1) return null;
  return Math.min(value, 50);
}

function extractSort(normalized) {
  if (/\bmaior(?:es)? saldo\b|\bmais devem\b|\bdevendo mais\b|\bsaldo (?:maior|decrescente)\b/.test(normalized)) {
    return { sortBy: 'remainingAmount', sortDirection: 'desc', label: 'maior saldo primeiro' };
  }
  if (/\bmenor(?:es)? saldo\b|\bsaldo (?:menor|crescente)\b/.test(normalized)) {
    return { sortBy: 'remainingAmount', sortDirection: 'asc', label: 'menor saldo primeiro' };
  }
  if (/\bmaior(?:es)? valor\b|\bmais caros?\b|\bvalor (?:maior|decrescente)\b/.test(normalized)) {
    return { sortBy: 'totalPrice', sortDirection: 'desc', label: 'maior valor primeiro' };
  }
  if (/\bprazo\b|\bentrega mais (?:perto|proxima)\b|\bmais urgentes?\b|\borden\w* por (?:prazo|entrega|data)\b/.test(normalized)) {
    return { sortBy: 'deliveryDate', sortDirection: 'asc', label: 'prazo de entrega mais próximo primeiro' };
  }
  if (/\borden\w* por saldo\b/.test(normalized)) {
    return { sortBy: 'remainingAmount', sortDirection: 'desc', label: 'maior saldo primeiro' };
  }
  return null;
}

function daysUntilNextMonday() {
  // Dia da semana no fuso do negócio, sem depender do relógio do servidor.
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', weekday: 'short',
  }).format(new Date());
  const index = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[weekday] ?? 1;
  const offset = (8 - index) % 7;
  return offset === 0 ? 7 : offset;
}

function extractDeliveryWindow(normalized) {
  if (/\b(entregas|pedidos|encomendas)\b/.test(normalized)
    && /\bproxima semana\b/.test(normalized)) {
    return {
      days: 7,
      offsetDays: daysUntilNextMonday(),
      label: 'entregas da próxima semana (segunda a domingo)',
    };
  }
  if (/\b(entregas|pedidos|encomendas)\b/.test(normalized)
    && /\b(da semana|esta semana|nessa semana|na semana|proximos 7 dias)\b/.test(normalized)) {
    return { days: 7, offsetDays: 0, label: 'entregas dos próximos 7 dias' };
  }
  const match = normalized.match(/\bproximos (\d{1,2}) dias\b/);
  if (match && /\b(entregas|pedidos|encomendas)\b/.test(normalized)) {
    const days = Math.min(Math.max(Number(match[1]), 1), 31);
    return { days, offsetDays: 0, label: `entregas dos próximos ${days} dias` };
  }
  return null;
}

function isOrderListIntent(normalized) {
  if (/\b(pedidos|entregas|encomendas)\b/.test(normalized)) return true;
  // "quantos atrasados?" / "quantos em produção?" sem a palavra pedidos.
  if (/^quant[oa]s\b/.test(normalized)
    && STATUS_FILTERS.some((filter) => filter.pattern.test(normalized))) return true;
  return false;
}

/**
 * Retorna plano { kind:'orders'|'schedule', args, labels, limit, offset }
 * ou { kind:'clarify', reply } ou null (Gemini).
 */
function parseOrderQuery(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 140) return null;
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized) || MIXED_OPERATIONAL.test(normalized)) return null;
  // Filtro negado ("não atrasados", "sem atraso") inverteria o sentido da
  // lista; nesta fase ele segue no Gemini em vez de executar o oposto.
  if (/\b(nao|sem|exceto|menos)\s+(?:os\s+|as\s+)?(atrasad\w*|pendentes?|concluid\w*|cancelad\w*|em producao|atraso)\b/.test(normalized)) {
    return null;
  }
  if (!isOrderListIntent(normalized)) return null;
  if (UNSUPPORTED_FILTER.test(normalized)) return null;

  // "pendentes de pagamento" / "pagamento pendente" não é status
  // operacional: remove a expressão antes de extrair o status.
  const normalizedForStatus = normalized
    .replace(/\bpendentes? de pagamento\b/g, 'pagamento')
    .replace(/\bpagamento pendente\b/g, 'pagamento');
  const statuses = STATUS_FILTERS.filter((filter) => filter.pattern.test(normalizedForStatus));
  // "aguardando pagamento" é filtro de pagamento, não status pendente.
  let payments = PAYMENT_FILTERS.filter((filter) => filter.pattern.test(normalized));
  // "não pagos" contém "pagos": a negação vence, não é ambiguidade.
  if (payments.some((p) => p.key === 'pending')) {
    payments = payments.filter((p) => p.key !== 'paid');
  }
  if (payments.some((p) => p.key === 'partial')) {
    payments = payments.filter((p) => p.key !== 'paid');
  }
  const sort = extractSort(normalized);
  const limit = extractLimit(normalized) || 10;
  const window = extractDeliveryWindow(normalized);
  // Restrição temporal explícita nunca é descartada em silêncio: hoje e
  // amanhã viram janela de 1 dia; ontem, semana/mês passado e dia da
  // semana não são representáveis nesta fase e seguem no Gemini.
  if (/\b(ontem|anteontem|semana passada|mes passado|mes anterior|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/.test(normalized)) {
    return null;
  }
  const dayOffset = /\bamanha\b/.test(normalized) ? 1 : /\bhoje\b/.test(normalized) ? 0 : null;
  const wantsBalanceRanking = Boolean(sort && sort.sortBy === 'remainingAmount');

  if (statuses.length > 1) {
    return {
      kind: 'clarify',
      reply: [
        'Você pediu mais de um status de uma vez e eu não quero misturar as listas.',
        `Qual você quer ver primeiro: ${statuses.map((s) => `**${s.label}**`).join(' ou ')}?`,
        'Exemplo: “pedidos atrasados” ou “pedidos em produção”.',
      ].join('\n'),
    };
  }
  if (payments.length > 1) {
    return {
      kind: 'clarify',
      reply: [
        'Você pediu mais de uma situação de pagamento de uma vez.',
        `Qual você quer ver primeiro: ${payments.map((p) => `**${p.label}**`).join(' ou ')}?`,
      ].join('\n'),
    };
  }

  const labels = [];
  if (window && !statuses.length && !payments.length && !wantsBalanceRanking) {
    labels.push(window.label);
    // Agenda sem status explícito exclui cancelados por padrão, como o
    // daily_briefing e o dashboard: entrega de pedido cancelado não é
    // entrega. Concluídos continuam visíveis, com o status na lista.
    // A exclusão é opt-in do plano (excludeStatuses); o executor mantém
    // o default 'all' para MCP/Gemini.
    labels.push('sem cancelados');
    if (sort) labels.push(sort.label);
    return {
      kind: 'schedule',
      days: window.days,
      args: sort
        ? { limit, sortBy: sort.sortBy, sortDirection: sort.sortDirection, excludeStatuses: ['cancelled'] }
        : { limit, excludeStatuses: ['cancelled'] },
      labels,
      limit,
      offset: 0,
      sort,
      windowOffsetDays: window.offsetDays || 0,
    };
  }

  if (!statuses.length && !payments.length && !wantsBalanceRanking && !window && dayOffset === null) {
    return {
      kind: 'clarify',
      reply: [
        'Posso listar direto do banco, sem esperar a IA. Qual filtro você quer?',
        '• **pedidos atrasados**',
        '• **pedidos em produção**',
        '• **pedidos sem sinal** ou **com pagamento parcial**',
        '• **entregas da semana**',
        '• **pedidos com maior saldo**',
      ].join('\n'),
    };
  }

  const args = { limit };
  if (statuses.length) {
    args.status = statuses[0].key === 'overdue' ? 'atrasado' : statuses[0].key;
    labels.push(`status: ${statuses[0].label}`);
  }
  if (payments.length) {
    args.paymentStatus = payments[0].key;
    labels.push(`pagamento: ${payments[0].label}`);
  } else if (wantsBalanceRanking && !statuses.length) {
    // Ranking de saldo sem outro filtro: só saldo em aberto. Com status,
    // ordena dentro do status sem esconder quem já pagou.
    args.paymentStatus = 'unpaid';
    labels.push('pagamento: com saldo em aberto');
  }
  if (sort) {
    args.sortBy = sort.sortBy;
    args.sortDirection = sort.sortDirection;
    labels.push(sort.label);
  }
  if (window) labels.push(window.label);
  else if (dayOffset !== null) labels.push(dayOffset === 1 ? 'entrega amanhã' : 'entrega hoje');

  return {
    kind: 'orders',
    args,
    labels,
    limit,
    offset: 0,
    sort,
    windowDays: window ? window.days : (dayOffset !== null ? 1 : null),
    windowOffsetDays: window ? (window.offsetDays || 0) : (dayOffset || 0),
  };
}

/**
 * Follow-ups mínimos sobre a última consulta de pedidos da conversa.
 * O plano anterior é re-derivado das mensagens do usuário no histórico
 * (nunca de texto livre do assistente) e o modificador é aplicado.
 */
function applyFollowUpModifier(plan, normalized) {
  const isMore = /^(mostra|mostrar|ver|lista|listar)? ?(mais|outros|proximos|continuar|continua)( \d{1,3})?$/.test(normalized)
    || /^ver mais$/.test(normalized);
  const sort = extractSort(normalized);
  const statusOnly = STATUS_FILTERS.filter((filter) => filter.pattern.test(normalized));
  const statusPhrase = '(?:so |somente |apenas )?(?:os |as )?(?:atrasad\\w*|em producao|pendentes?|concluid\\w*|cancelad\\w*|em atraso)';
  const sortPhrase = '(?:ordena|ordenar|ordenado|classifica|classificar)(?: por)? (?:saldo|valor|prazo|entrega|data|maior saldo|menor saldo|maior valor)';
  // A frase inteira precisa ser representável: ordenação e status podem
  // vir juntos ("ordena por saldo só os atrasados") e são aplicados
  // juntos; qualquer resto não representado segue no Gemini.
  const isSortOnly = Boolean(sort)
    && new RegExp(`^(?:e )?${sortPhrase}$`).test(normalized);
  const isStatusOnly = statusOnly.length === 1
    && new RegExp(`^(?:e )?(?:filtra |filtrar )?${statusPhrase}$`).test(normalized);
  const isSortAndStatus = Boolean(sort) && statusOnly.length === 1
    && (new RegExp(`^(?:e )?${sortPhrase} ${statusPhrase}$`).test(normalized)
      || new RegExp(`^(?:e )?${statusPhrase} ${sortPhrase}$`).test(normalized));
  if (!isMore && !isSortOnly && !isStatusOnly && !isSortAndStatus) return null;

  const next = {
    ...plan,
    args: { ...plan.args },
    labels: [...plan.labels],
  };
  if (isMore) {
    next.offset = (plan.offset || 0) + plan.limit;
    next.args.offset = next.offset;
    next.labels = next.labels.filter((label) => !label.startsWith('continuando a partir'));
    next.labels.push(`continuando a partir do item ${next.offset + 1}`);
  }
  if (isSortOnly || isSortAndStatus) {
    next.offset = 0;
    next.args.offset = 0;
    next.args.sortBy = sort.sortBy;
    next.args.sortDirection = sort.sortDirection;
    next.sort = sort;
    next.labels = next.labels.filter((label) => !/primeiro$/.test(label));
    next.labels.push(sort.label);
  }
  if (isStatusOnly || isSortAndStatus) {
    next.offset = 0;
    next.args.offset = 0;
    next.kind = 'orders';
    if (plan.kind === 'schedule') next.windowDays = plan.days;
    // Status explícito substitui a exclusão padrão da agenda: quem pede
    // "só os cancelados" depois de "entregas da semana" precisa enxergar
    // os cancelados.
    delete next.args.excludeStatuses;
    next.labels = next.labels.filter((label) => label !== 'sem cancelados');
    next.args.status = statusOnly[0].key === 'overdue' ? 'atrasado' : statusOnly[0].key;
    next.labels = next.labels.filter((label) => !label.startsWith('status:'));
    next.labels.push(`status: ${statusOnly[0].label}`);
  }
  return next;
}

function parseOrderFollowUp(message = '', history = [], seedPlan = null) {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 60) return null;
  if (!Array.isArray(history)) history = [];

  // Reconstrói o plano efetivo replayando, em ordem, a consulta inicial e
  // cada modificador seguinte do usuário. Sem isso, "só os atrasados" ->
  // "mostra mais" voltava à consulta original e paginar repetia a página.
  // A UI envia só as últimas 6 mensagens: o plano efetivo também viaja
  // como referência estruturada validada (sem dado pessoal), para a
  // paginação sobreviver além da janela de histórico. Com seed, ele já
  // inclui os modificadores do histórico — replayá-los contaria duas
  // vezes, então só o modificador atual é aplicado sobre o seed.
  if (seedPlan && seedPlan.kind !== 'clarify') {
    return applyFollowUpModifier(seedPlan, normalized);
  }
  let plan = null;
  for (const entry of history) {
    if (!entry || entry.role !== 'user' || typeof entry.text !== 'string') continue;
    const entryNormalized = normalizeMessage(entry.text);
    if (plan) {
      const modified = applyFollowUpModifier(plan, entryNormalized);
      if (modified) {
        plan = modified;
        continue;
      }
    }
    const parsed = parseOrderQuery(entry.text);
    if (parsed && parsed.kind !== 'clarify') plan = parsed;
  }
  if (!plan) return null;
  return applyFollowUpModifier(plan, normalized);
}

const PLAN_STATUSES = new Set(['atrasado', 'pending', 'in-progress', 'completed', 'cancelled']);
const PLAN_PAYMENTS = new Set(['pending', 'partial', 'paid', 'unpaid']);
const PLAN_SORTS = new Set(['remainingAmount', 'totalPrice', 'deliveryDate']);

/** Serializa o plano efetivo para referência estruturada (sem PII). */
function serializeOrderPlan(plan) {
  if (!plan || plan.kind === 'clarify') return null;
  return {
    kind: plan.kind,
    status: plan.args?.status || null,
    paymentStatus: plan.args?.paymentStatus || null,
    sortBy: plan.args?.sortBy || null,
    sortDirection: plan.args?.sortDirection || null,
    limit: plan.limit || 10,
    offset: plan.offset || 0,
    days: plan.days || null,
    windowDays: plan.windowDays || null,
    windowOffsetDays: plan.windowOffsetDays || 0,
    excludeStatuses: plan.kind === 'schedule' && Array.isArray(plan.args?.excludeStatuses)
      ? plan.args.excludeStatuses
      : null,
  };
}

/** Valida um plano vindo do cliente; qualquer campo fora do enum descarta. */
function planFromSerialized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = raw.kind === 'schedule' ? 'schedule' : raw.kind === 'orders' ? 'orders' : null;
  if (!kind) return null;
  const status = raw.status == null ? null : String(raw.status);
  const paymentStatus = raw.paymentStatus == null ? null : String(raw.paymentStatus);
  const sortBy = raw.sortBy == null ? null : String(raw.sortBy);
  if (status && !PLAN_STATUSES.has(status)) return null;
  if (paymentStatus && !PLAN_PAYMENTS.has(paymentStatus)) return null;
  if (sortBy && !PLAN_SORTS.has(sortBy)) return null;
  const excludeStatuses = raw.excludeStatuses == null ? null : raw.excludeStatuses;
  if (excludeStatuses != null
    && (!Array.isArray(excludeStatuses)
      || excludeStatuses.some((value) => !PLAN_STATUSES.has(String(value))))) return null;
  const limit = Math.min(Math.max(Number(raw.limit) || 10, 1), 50);
  const offset = Math.min(Math.max(Number(raw.offset) || 0, 0), 5000);
  const days = raw.days == null ? null : Math.min(Math.max(Number(raw.days) || 0, 1), 31);
  const windowDays = raw.windowDays == null ? null : Math.min(Math.max(Number(raw.windowDays) || 0, 1), 31);
  const windowOffsetDays = Math.min(Math.max(Number(raw.windowOffsetDays) || 0, 0), 31);
  if (kind === 'schedule' && !days) return null;
  if (kind === 'orders' && !status && !paymentStatus && !windowDays) return null;

  const args = { limit };
  const labels = [];
  if (status) {
    args.status = status;
    const found = STATUS_FILTERS.find((f) => (f.key === 'overdue' ? 'atrasado' : f.key) === status);
    labels.push(`status: ${found ? found.label : status}`);
  }
  if (paymentStatus) {
    args.paymentStatus = paymentStatus;
    labels.push(`pagamento: ${paymentStatus === 'unpaid' ? 'com saldo em aberto' : paymentStatus}`);
  }
  let sort = null;
  if (sortBy) {
    const sortDirection = raw.sortDirection === 'asc' ? 'asc' : 'desc';
    args.sortBy = sortBy;
    args.sortDirection = sortDirection;
    sort = { sortBy, sortDirection, label: 'ordenação anterior' };
  }
  if (offset) args.offset = offset;
  if (kind === 'schedule' && Array.isArray(excludeStatuses) && excludeStatuses.length) {
    args.excludeStatuses = [...excludeStatuses];
  }
  if (kind === 'schedule') {
    labels.unshift(windowOffsetDays > 0 && days === 7
      ? 'entregas da próxima semana (segunda a domingo)'
      : `entregas dos próximos ${days} dias`);
    if (args.excludeStatuses) labels.push('sem cancelados');
  }
  return {
    kind, args, labels, limit, offset, sort,
    days: days || undefined,
    windowDays,
    windowOffsetDays,
  };
}

const STATUS_LABELS = {
  pending: 'pendente',
  'in-progress': 'em produção',
  completed: 'concluído',
  cancelled: 'cancelado',
  overdue: 'atrasado',
  unknown: 'status desconhecido',
};

function formatBrl(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDateBr(value) {
  const dateOnly = String(value || '').slice(0, 10);
  const match = dateOnly.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : 'sem prazo';
}

/**
 * Lista com filtros, total e parcialidade visíveis. Nunca apresenta
 * amostra truncada como total completo.
 */
function formatOrderList(result, plan) {
  const orders = result.orders || [];
  const totalFound = Number.isFinite(result.totalFound) ? result.totalFound : orders.length;
  const offset = plan.offset || 0;
  const header = `📦 **Pedidos — ${plan.labels.join(' · ')}**`;
  if (orders.length === 0) {
    return `${header}\n\nNenhum pedido encontrado com esses filtros no seu escopo.`;
  }
  const lines = orders.map((order) => {
    const responsible = order.assignedToName || order.createdByName || null;
    const parts = [
      `• **${order.orderNumber}** — ${order.customerName || 'cliente'} (${order.productName || order.productSummary || 'produto'})`,
      `entrega ${formatDateBr(order.deliveryDate)}`,
      STATUS_LABELS[order.status] || order.status || 'sem status',
    ];
    if (Number.isFinite(Number(order.remainingAmount))) {
      parts.push(`saldo ${formatBrl(order.remainingAmount)}`);
    }
    if (responsible) parts.push(`resp. ${responsible}`);
    return parts.join(' | ');
  });
  const showing = offset > 0
    ? `Mostrando ${offset + 1}–${offset + orders.length} de ${totalFound} encontrado(s).`
    : `Encontrei ${totalFound} pedido(s); mostrando ${orders.length}.`;
  const partial = result.isPartial
    ? '\n⚠️ A busca atingiu o limite de leitura: o total pode ser maior que o exibido.'
    : '';
  const more = result.hasMore
    ? '\nDiga **“mostra mais”** para continuar, ou **“ordena por saldo”** para reordenar.'
    : '';
  return `${header}\n${showing}${partial}\n\n${lines.join('\n')}${more}`;
}

module.exports = {
  parseOrderQuery,
  parseOrderFollowUp,
  formatOrderList,
  serializeOrderPlan,
  planFromSerialized,
};
