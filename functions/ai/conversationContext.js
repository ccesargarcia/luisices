/**
 * Contexto estruturado da conversa do Copiloto (PR 2).
 *
 * O cliente envia apenas chaves de tela (allowlist), IDs de entidade e
 * referências recentes enxutas. Nenhum texto livre do cliente é tratado como
 * verdade: nomes, status e valores exibidos ao modelo são resolvidos aqui, no
 * backend, a partir de documentos validados por tenant/papel/permissões.
 * Entidade fora do escopo, expirada ou malformada é descartada em silêncio
 * (fail closed), sem vazar existência nem dado de outro escopo.
 */

const SCREEN_LABELS = Object.freeze({
  dashboard: 'Painel',
  orders: 'Pedidos',
  archived_orders: 'Pedidos arquivados',
  agenda: 'Agenda',
  customers: 'Clientes',
  whatsapp: 'Atendimento WhatsApp',
  reports: 'Relatórios',
  quotes: 'Orçamentos',
  products: 'Produtos',
  pricing: 'Precificação',
  supplies: 'Estoque de insumos',
  gallery: 'Galeria',
  storefront: 'Lojinha',
  settings: 'Configurações',
  users: 'Usuários e equipe',
  emails: 'E-mails',
  help: 'Ajuda',
});

const FINANCIAL_PERIODS = new Set([
  'today', 'yesterday', 'two_days_ago', 'week', 'last_7_days', 'previous_7_days',
  'seven_days_before_previous', 'month', 'last_month', 'last_month_same_period',
  'year', 'last_year', 'previous_year_same_period', 'all',
]);

const ENTITY_KINDS = new Set(['customer', 'order', 'quote']);
const REFERENCE_KINDS = new Set(['customer', 'order', 'quote', 'draft', 'period', 'order_query', 'customer_query', 'catalog_query', 'team_query']);
const { planFromSerialized, serializeOrderPlan } = require('./dynamicOrderQueries');
const { customerPlanFromSerialized, serializeCustomerPlan } = require('./dynamicCustomerQueries');
const { catalogPlanFromSerialized, serializeCatalogPlan } = require('./dynamicCatalogQueries');
const { teamPlanFromSerialized, serializeTeamPlan } = require('./dynamicTeamQueries');
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_REFERENCES = 8;
const REFERENCE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function sanitizeLabel(value, maxLength = 80) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function isValidPeriod(period) {
  if (typeof period !== 'string') return false;
  if (FINANCIAL_PERIODS.has(period)) return true;
  const match = period.match(/^(\d{4})(?:-(\d{2}))?$/);
  if (!match) return false;
  if (match[2]) {
    const month = Number(match[2]);
    if (month < 1 || month > 12) return false;
  }
  return true;
}

function sanitizeEntityRef(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = String(raw.kind || '');
  const id = String(raw.id || '').trim();
  if (!ENTITY_KINDS.has(kind) || !ID_PATTERN.test(id)) return null;
  return { kind, id };
}

function sanitizeReference(raw, nowMs) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = String(raw.kind || '');
  if (!REFERENCE_KINDS.has(kind)) return null;
  const capturedAtMs = Date.parse(String(raw.capturedAt || ''));
  if (!Number.isFinite(capturedAtMs)) return null;
  if (capturedAtMs > nowMs + MAX_CLOCK_SKEW_MS) return null;
  if (nowMs - capturedAtMs > REFERENCE_TTL_MS) return null;
  const capturedAt = new Date(capturedAtMs).toISOString();
  if (kind === 'period') {
    return isValidPeriod(raw.period) ? { kind, period: raw.period, capturedAt } : null;
  }
  if (kind === 'order_query') {
    // Plano de consulta de pedidos (filtros/ordenação/paginação, sem dado
    // pessoal): validado por enum/range; inválido é descartado.
    const plan = planFromSerialized(raw.query);
    return plan ? { kind, query: serializeOrderPlan(plan), capturedAt } : null;
  }
  if (kind === 'customer_query') {
    // Plano de consulta de clientes (modo/id/paginação, sem nome nem
    // telefone): validado por enum/pattern; inválido é descartado.
    const plan = customerPlanFromSerialized(raw.query);
    return plan ? { kind, query: serializeCustomerPlan(plan), capturedAt } : null;
  }
  if (kind === 'catalog_query') {
    // Plano de consulta de catálogo/lojinha (modo/fonte/id/paginação e
    // nome de item saneado — dado do catálogo do tenant, não dado
    // pessoal): validado por enum/pattern; inválido é descartado.
    const plan = catalogPlanFromSerialized(raw.query);
    return plan ? { kind, query: serializeCatalogPlan(plan), capturedAt } : null;
  }
  if (kind === 'team_query') {
    // Plano de consulta de equipe (filtro/papel/paginação, sem nome,
    // e-mail ou uid): validado por enum/range; inválido é descartado.
    const plan = teamPlanFromSerialized(raw.query);
    return plan ? { kind, query: serializeTeamPlan(plan), capturedAt } : null;
  }
  if (kind === 'draft') {
    // Rascunho não tem documento persistido: só a presença é referência,
    // sem nome/telefone/texto do cliente.
    return { kind, capturedAt };
  }
  const entity = sanitizeEntityRef(raw);
  return entity ? { ...entity, capturedAt } : null;
}

/** Sanitiza o contexto bruto do cliente. Nunca lança; descarta o inválido. */
function sanitizeClientContext(raw, now = new Date()) {
  const empty = { screen: null, focusedEntity: null, references: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const nowMs = now.getTime();
  const screen = Object.prototype.hasOwnProperty.call(SCREEN_LABELS, raw.screen)
    ? raw.screen
    : null;
  const focusedEntity = sanitizeEntityRef(raw.focusedEntity);
  const seen = new Set();
  const references = [];
  const rawReferences = Array.isArray(raw.references) ? raw.references.slice(0, 32) : [];
  for (const item of rawReferences) {
    const reference = sanitizeReference(item, nowMs);
    if (!reference) continue;
    const key = `${reference.kind}:${reference.id || reference.period || (reference.query ? JSON.stringify(reference.query) : '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push(reference);
    if (references.length >= MAX_REFERENCES) break;
  }
  return { screen, focusedEntity, references };
}

/**
 * Espelha requireMcpModuleReadPermission de tools.js, como gate booleano
 * (sem lançar): admin passa; não-funcionário sem permissão explícita do
 * módulo passa (restrito ao próprio escopo); senão exige
 * permissions[modulo] === true ou .view === true.
 */
function canReadModule(scope, module) {
  if (!scope?.uid) return false;
  if (scope.isAdmin) return true;
  const hasExplicitModulePerm = Boolean(
    scope.permissions && Object.prototype.hasOwnProperty.call(scope.permissions, module),
  );
  if (!scope.isEmployee && !hasExplicitModulePerm) return true;
  const permission = scope.permissions?.[module];
  return permission === true
    || (permission && typeof permission === 'object' && permission.view === true);
}

function canReadQuotes(scope) {
  return canReadModule(scope, 'quotes');
}

async function resolveEntity(entity, scope, repositories) {
  if (!entity || !repositories) return null;
  try {
    if (entity.kind === 'order') {
      // Posse/escopo não basta: sem leitura do módulo de pedidos, o
      // resumo (cliente, total, saldo, entrega) não pode ser resolvido —
      // nem como foco, nem como referência/desambiguação.
      if (!canReadModule(scope, 'orders')) return null;
      if (typeof repositories.getScopedOrderSummary !== 'function') return null;
      const order = await repositories.getScopedOrderSummary(scope, entity.id);
      if (!order) return null;
      return {
        kind: 'order',
        id: String(order.orderId || entity.id),
        orderNumber: sanitizeLabel(order.orderNumber, 32),
        customerName: sanitizeLabel(order.customerName),
        status: sanitizeLabel(order.status, 32),
        totalPrice: Number(order.totalPrice) || 0,
        remainingAmount: Number(order.remainingAmount) || 0,
        deliveryDate: sanitizeLabel(order.deliveryDate, 16),
      };
    }
    if (entity.kind === 'customer') {
      // Mesmo gate no módulo de clientes: o nome do cliente resolvido
      // aqui alimenta contexto e desambiguação.
      if (!canReadModule(scope, 'customers')) return null;
      if (typeof repositories.getScopedCustomerDocument !== 'function') return null;
      const customer = await repositories.getScopedCustomerDocument(scope, entity.id);
      if (!customer) return null;
      const data = customer.data || {};
      return {
        kind: 'customer',
        id: String(customer.id || entity.id),
        name: sanitizeLabel(data.name || data.fullName || 'Cliente'),
      };
    }
    if (entity.kind === 'quote') {
      // getQuoteDocument aceita dono/participante; a leitura de orçamentos
      // também exige a permissão do módulo, como executeQueryQuotes.
      if (!canReadQuotes(scope)) return null;
      if (typeof repositories.getQuoteDocument !== 'function') return null;
      const quote = await repositories.getQuoteDocument(scope, entity.id, 'view');
      if (!quote) return null;
      const data = quote.data || {};
      if (data.deletedAt || data.isDeleted) return null;
      return {
        kind: 'quote',
        id: String(quote.id || entity.id),
        quoteNumber: sanitizeLabel(data.quoteNumber, 32),
        customerName: sanitizeLabel(data.customerName),
        status: sanitizeLabel(data.status, 32),
        totalPrice: Number(data.totalPrice) || 0,
      };
    }
  } catch {
    // Fora de escopo/inexistente/ambíguo: descarta sem revelar o motivo.
    return null;
  }
  return null;
}

/**
 * Sanitiza e valida o contexto contra o escopo do solicitante.
 * Retorna somente entidades confirmadas no backend.
 */
async function resolveClientContext(raw, scope, repositories, now = new Date()) {
  const sanitized = sanitizeClientContext(raw, now);
  const [focusedEntity, ...resolvedReferences] = await Promise.all([
    resolveEntity(sanitized.focusedEntity, scope, repositories),
    ...sanitized.references.map(async (reference) => {
      if (reference.kind === 'period' || reference.kind === 'draft' || reference.kind === 'order_query' || reference.kind === 'customer_query' || reference.kind === 'catalog_query' || reference.kind === 'team_query') return reference;
      const resolved = await resolveEntity(reference, scope, repositories);
      return resolved ? { ...resolved, capturedAt: reference.capturedAt } : null;
    }),
  ]);
  return {
    screen: sanitized.screen,
    screenLabel: sanitized.screen ? SCREEN_LABELS[sanitized.screen] : null,
    focusedEntity,
    references: resolvedReferences.filter(Boolean),
  };
}

function describeEntity(entity) {
  if (!entity) return '';
  if (entity.kind === 'order') {
    const parts = [
      `pedido ${entity.orderNumber || entity.id}`,
      entity.customerName ? `cliente ${entity.customerName}` : null,
      entity.status ? `status ${entity.status}` : null,
      `total R$ ${entity.totalPrice.toFixed(2)}`,
      `falta receber R$ ${entity.remainingAmount.toFixed(2)}`,
      entity.deliveryDate ? `entrega ${entity.deliveryDate}` : null,
      `id ${entity.id}`,
    ].filter(Boolean);
    return parts.join(', ');
  }
  if (entity.kind === 'customer') return `cliente ${entity.name}, id ${entity.id}`;
  if (entity.kind === 'quote') {
    const parts = [
      `orçamento ${entity.quoteNumber || entity.id}`,
      entity.customerName ? `cliente ${entity.customerName}` : null,
      entity.status ? `status ${entity.status}` : null,
      `total R$ ${entity.totalPrice.toFixed(2)}`,
      `id ${entity.id}`,
    ].filter(Boolean);
    return parts.join(', ');
  }
  return '';
}

function describeReference(reference) {
  if (reference.kind === 'period') return `período financeiro recente: ${reference.period}`;
  if (reference.kind === 'draft') return 'rascunho de pedido preparado nesta conversa (não salvo)';
  if (reference.kind === 'order_query') return 'última lista de pedidos consultada nesta conversa';
  if (reference.kind === 'customer_query') return 'última consulta de clientes consultada nesta conversa';
  if (reference.kind === 'catalog_query') return 'última consulta de catálogo/lojinha consultada nesta conversa';
  if (reference.kind === 'team_query') return 'última lista da equipe consultada nesta conversa';
  return describeEntity(reference);
}

/** Linhas de contexto validadas para o bloco operacional (ou []). */
function buildContextLines(resolved) {
  if (!resolved) return [];
  const lines = [];
  if (resolved.screenLabel) lines.push(`- Tela atual: ${resolved.screenLabel}.`);
  if (resolved.focusedEntity) {
    lines.push(`- Entidade em foco (validada no backend): ${describeEntity(resolved.focusedEntity)}.`);
  }
  if (resolved.references.length > 0) {
    const listed = resolved.references.map((reference, index) => `${index + 1}) ${describeReference(reference)}`);
    lines.push(`- Referências recentes validadas: ${listed.join('; ')}.`);
    lines.push('- Use essas referências para resolver "esse pedido", "ela/ele" e "e no mês passado?". Se houver mais de uma referência plausível do mesmo tipo e nenhuma entidade em foco, pergunte qual antes de agir; nunca escolha cliente ou pedido por palpite.');
  }
  return lines;
}

function normalizeMessage(message = '') {
  return String(message).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * Detecta follow-up referencial ambíguo que exige desambiguação determinística
 * antes de qualquer chamada ao modelo. Retorna { kind, candidates } ou null.
 */
function findAmbiguousReference(message, resolved) {
  if (!resolved || resolved.focusedEntity) return null;
  const normalized = normalizeMessage(message);
  const byKind = (kind) => resolved.references.filter((reference) => reference.kind === kind);
  const orders = byKind('order');
  const customers = byKind('customer');
  const quotes = byKind('quote');

  if (/\b(esse|essa|este|esta|aquele|aquela)\s+(pedido|encomenda)\b/.test(normalized) && orders.length > 1) {
    return { kind: 'order', candidates: orders };
  }
  if (/\b(esse|essa|este|esta|aquele|aquela)\s+(orcamento)\b/.test(normalized) && quotes.length > 1) {
    return { kind: 'quote', candidates: quotes };
  }
  if (/\b(esse|essa|este|esta|aquele|aquela)\s+(cliente)\b/.test(normalized) && customers.length > 1) {
    return { kind: 'customer', candidates: customers };
  }
  // "manda para ela/ele": destinatário pode ser cliente ou o cliente de um
  // pedido recente. Com mais de um candidato distinto, perguntar.
  if (/\b(manda|mande|envia|envie|prepara|prepare)\b[^.?!]*\b(para|pra)\s+(ela|ele)\b/.test(normalized)) {
    const candidates = [...customers, ...orders];
    const distinct = new Map(candidates.map((candidate) => [
      candidate.kind === 'customer' ? `customer:${candidate.id}` : `order:${candidate.id}`,
      candidate,
    ]));
    if (distinct.size > 1) return { kind: 'recipient', candidates: [...distinct.values()] };
  }
  return null;
}

function formatDisambiguation(ambiguous) {
  const options = ambiguous.candidates
    .slice(0, 4)
    .map((candidate, index) => `${index + 1}. ${describeEntity(candidate)}`)
    .join('\n');
  const subject = ambiguous.kind === 'recipient'
    ? 'Para quem devo preparar?'
    : 'Qual deles você quer dizer?';
  return `${subject} Tenho mais de uma referência recente e não vou escolher por palpite:\n${options}\nResponda com o número, o nome ou o número do pedido.`;
}

module.exports = {
  SCREEN_LABELS,
  MAX_REFERENCES,
  REFERENCE_TTL_MS,
  isValidPeriod,
  sanitizeClientContext,
  resolveClientContext,
  buildContextLines,
  findAmbiguousReference,
  canReadQuotes,
  canReadModule,
  formatDisambiguation,
};
