/**
 * Repositórios de Acesso aos Dados do Ateliê com Blindagem de Escopo - Luisices
 */

const { filterOrdersByScope, filterCustomersByScope, filterGalleryByScope } = require('./authorization');
const { TOOL_LIMITS, CACHE_CONFIG } = require('./config');
const {
  SUPPLIES_RAW_LIMIT_PRIVILEGED,
  SUPPLIES_RAW_LIMIT_OWNER,
  STORE_PRODUCTS_RAW_LIMIT,
  PRICING_RECIPES_DEFAULT_LIMIT,
} = require('./catalogLimits');
let traceMcpStep = (_phase, work) => work();
try {
  ({ traceMcpStep } = require('../mcp/tracing'));
} catch {
  // Ambiente sem @sentry/node (ex.: Vercel Functions) executa sem span do Sentry.
}
const { resolvePaymentAmounts, normalizePaymentMethod } = require('./financialMath');
const { calculateRecipePricing } = require('./pricing/pricingCalculator');

let FirestoreTimestamp = null;
try {
  ({ Timestamp: FirestoreTimestamp } = require('firebase-admin/firestore'));
} catch {
  // Ambiente sem firebase-admin/firestore usa fallback compatível com Timestamp.
}

function toFirestoreTimestamp(date) {
  if (FirestoreTimestamp && typeof FirestoreTimestamp.fromDate === 'function') {
    return FirestoreTimestamp.fromDate(date);
  }
  const ms = date.getTime();
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1000000,
    toDate: () => new Date(ms),
  };
}

function isFailedPreconditionError(err) {
  if (!err) return false;
  const code = String(err.code || '').toLowerCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'failed-precondition' ||
    code === 'failed_precondition' ||
    err.code === 9 ||
    msg.includes('failed_precondition') ||
    msg.includes('failed-precondition') ||
    msg.includes('requires an index')
  );
}

function normalizeTimestamp(val) {
  if (!val) return '';
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object' && val._seconds !== undefined) {
    return new Date(val._seconds * 1000).toISOString();
  }
  return String(val);
}

function sanitizeGalleryImagePath(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    if (url.hostname === 'firebasestorage.googleapis.com') {
      const match = url.pathname.match(/\/o\/(.+)$/);
      return match ? decodeURIComponent(match[1]) : '';
    }
    if (url.hostname === 'cdn.luisices.com.br' || url.hostname === 'cdn-dev.luisices.com.br') {
      return decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    }
    return '';
  } catch {
    return value.split('?')[0].replace(/^\/+/, '');
  }
}

function orderOrdersByCreationDate(query) {
  return query && typeof query.orderBy === 'function'
    ? query.orderBy('createdAt', 'desc')
    : query;
}

/** Normalização de busca: minúsculas sem acentos, aplicada aos dois lados. */
function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function sanitizeCustomerForAi(id, data = {}) {
  return {
    id,
    name: data.name || data.fullName || 'Cliente',
    phone: data.phone || data.whatsapp || '',
    email: data.email || '',
    city: data.city || '',
    state: data.state || '',
    country: data.country || '',
    birthday: data.birthday || '',
    status: data.status || 'active',
    totalOrders: Number(data.totalOrders) || 0,
    totalSpent: Number(data.totalSpent) || 0,
    userId: String(data.userId || ''),
    createdBy: String(data.createdBy || ''),
    assignedTo: String(data.assignedTo || ''),
    deletedAt: data.deletedAt || null,
  };
}

function sanitizeOrderForAi(id, data = {}) {
  const pName = data.productName || data.productSummary || data.itemsSummary || data.description || 'Personalizado Luisices';

  // Extrai preço total do pedido considerando todas as variações de campos do schema (price, totalPrice, payment.totalAmount, etc.)
  const rawPrice = data.price !== undefined && data.price !== null
    ? data.price
    : (data.totalPrice !== undefined && data.totalPrice !== null
      ? data.totalPrice
      : (data.payment?.totalAmount !== undefined && data.payment?.totalAmount !== null
        ? data.payment.totalAmount
        : (data.totalAmount !== undefined && data.totalAmount !== null
          ? data.totalAmount
          : (data.value !== undefined && data.value !== null
            ? data.value
            : (data.amount !== undefined && data.amount !== null ? data.amount : 0)))));
  const parsedPrice = Number(rawPrice);
  const totalPrice = Number.isFinite(parsedPrice) ? parsedPrice : 0;

  // Extrai valor já pago considerando payment.paidAmount, paidAmount, signalAmount
  const rawPaid = data.payment?.paidAmount !== undefined && data.payment?.paidAmount !== null
    ? data.payment.paidAmount
    : (data.paidAmount !== undefined && data.paidAmount !== null
      ? data.paidAmount
      : (data.signalAmount !== undefined && data.signalAmount !== null
        ? data.signalAmount
        : 0));
  const parsedPaidAmount = Number(rawPaid);
  const storedPaidAmount = Number.isFinite(parsedPaidAmount) ? parsedPaidAmount : 0;

  // Normaliza status do pagamento
  const isExchange = Boolean(data.isExchange);
  const rawPaymentStatus = data.payment?.status || data.paymentStatus || (isExchange ? 'paid' : storedPaidAmount >= totalPrice && totalPrice > 0 ? 'paid' : (storedPaidAmount > 0 ? 'partial' : 'pending'));
  const paymentStatus = String(rawPaymentStatus).toLowerCase();
  const paymentAmounts = resolvePaymentAmounts({ totalPrice, paidAmount: storedPaidAmount, paymentStatus, isExchange });
  const paidAmount = paymentAmounts.paidAmount;
  const remainingAmount = paymentAmounts.remainingAmount;

  // Normaliza status do pedido
  const rawStatus = String(data.status || 'pending').toLowerCase().trim();
  let normalizedStatus = 'pending';
  if (['completed', 'concluido', 'concluído', 'delivered', 'entregue', 'finalizado', 'pronto'].includes(rawStatus)) {
    normalizedStatus = 'completed';
  } else if (['in-progress', 'in_progress', 'em-andamento', 'em_andamento', 'producao', 'produção', 'em producao', 'em produção', 'recebido', 'received', 'in_contact'].includes(rawStatus)) {
    normalizedStatus = 'in-progress';
  } else if (['cancelled', 'canceled', 'cancelado', 'cancelada'].includes(rawStatus)) {
    normalizedStatus = 'cancelled';
  } else {
    normalizedStatus = 'pending';
  }

  return {
    orderId: id,
    orderNumber: data.orderNumber || (id ? `#${id.slice(-5)}` : 'S/N'),
    customerId: String(data.customerId || ''),
    customerName: data.customerName || data.clientName || 'Cliente não informado',
    customerPhone: data.customerPhone || data.phone || '',
    productName: pName,
    productSummary: pName,
    quantity: Number(data.quantity) || 1,
    totalPrice,
    paidAmount,
    remainingAmount,
    status: normalizedStatus,
    rawStatus,
    paymentStatus,
    deliveryDate: normalizeTimestamp(data.deliveryDate || data.deadline).split('T')[0] || '',
    createdAt: normalizeTimestamp(data.createdAt || data.creationDate),
    theme: data.theme || '',
    notes: data.notes || '',
    userId: String(data.userId || ''),
    createdBy: String(data.createdBy || ''),
    createdByName: String(data.createdByName || ''),
    assignedTo: String(data.assignedTo || ''),
    assignedToName: String(data.assignedToName || ''),
    version: Number.isSafeInteger(data.version) && data.version > 0 ? data.version : 1,
    isArchived: Boolean(data.isArchived),
    isExchange: Boolean(data.isExchange),
    exchangeItems: Array.isArray(data.exchangeItems) ? data.exchangeItems : null,
    exchangeNotes: typeof data.exchangeNotes === 'string' && data.exchangeNotes.trim() ? data.exchangeNotes : null,
    tags: Array.isArray(data.tags) ? data.tags : null,
    isDeleted: Boolean(data.deletedAt || data.isDeleted),
  };
}

/** Lê páginas completas até o fim ou falha claramente ao atingir o teto operacional. */
async function readAllPages(queryFactory, { pageSize = 250, maxDocs = 5000, allowPartial = false } = {}) {
  const docs = [];
  let cursor = null;
  while (true) {
    // Lê no máximo um registro além do teto para diferenciar conjunto completo
    // exatamente no limite de um resultado truncado (quando allowPartial é false).
    const requested = Math.min(pageSize, maxDocs - docs.length + (allowPartial ? 0 : 1));
    if (requested <= 0) return docs;
    let query = queryFactory().limit(requested);
    if (cursor) {
      if (typeof query.startAfter !== 'function') {
        throw new Error('A consulta não oferece paginação segura; resultado incompleto recusado.');
      }
      query = query.startAfter(cursor);
    }
    const page = await query.get();
    const pageDocs = page?.docs || [];
    if (!pageDocs.length) return docs;
    docs.push(...pageDocs);
    if (docs.length > maxDocs) {
      if (allowPartial) {
        return docs.slice(0, maxDocs);
      }
      throw new Error(`Consulta excedeu o limite operacional de ${maxDocs} registros; resultado parcial recusado.`);
    }
    if (pageDocs.length < requested) return docs;
    if (docs.length >= maxDocs) {
      if (allowPartial) return docs.slice(0, maxDocs);
      if (typeof query.startAfter !== 'function') {
        throw new Error('A consulta não oferece paginação segura; resultado incompleto recusado.');
      }
      const nextPage = await queryFactory().limit(1).startAfter(pageDocs[pageDocs.length - 1]).get();
      if ((nextPage?.docs || []).length) {
        throw new Error(`Consulta excedeu o limite operacional de ${maxDocs} registros; resultado parcial recusado.`);
      }
      return docs;
    }
    cursor = pageDocs[pageDocs.length - 1];
  }
}

// Cache volátil em memória para evitar leituras repetidas do Firestore em interações contínuas.
// Pedidos/status/pagamento mantêm somente a janela curta já existente (20s);
// nenhum cache novo é aplicado a financeiro ou status neste módulo.
const SCOPED_ORDERS_CACHE = new Map();
const SCOPED_ORDERS_TTL_MS = 20 * 1000; // 20 segundos

function repositoryScopeKey(scope = {}) {
  return JSON.stringify({
    uid: scope.uid || 'anon',
    role: scope.role || '',
    isAdmin: scope.isAdmin === true,
    isEmployee: scope.isEmployee === true,
    canViewPricing: scope.canViewPricing === true,
    tenantId: scope.tenantId || scope.ownerId || '',
  });
}

function cloneCacheValue(value) {
  if (!value || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

// Os entrypoints criam AiDataRepositories por requisição. O cache precisa
// sobreviver entre requisições do mesmo processo, mas nunca cruzar Firestore/
// ambiente: WeakMap pela identidade do db + chave de escopo dentro dele.
const REPOSITORY_CACHES_BY_DB = new WeakMap();

function repositoryCachesFor(db) {
  if (!db || (typeof db !== 'object' && typeof db !== 'function')) {
    return { catalogKnowledgeCache: new Map(), pricingSettingsCache: new Map() };
  }
  let caches = REPOSITORY_CACHES_BY_DB.get(db);
  if (!caches) {
    caches = { catalogKnowledgeCache: new Map(), pricingSettingsCache: new Map() };
    REPOSITORY_CACHES_BY_DB.set(db, caches);
  }
  return caches;
}

function pruneBoundedCache(cache, maxEntries) {
  const now = Date.now();
  for (const [key, entry] of cache.entries()) {
    if (!entry || entry.expiresAt <= now) cache.delete(key);
  }
  while (cache.size >= maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

class AiDataRepositories {
  constructor(firestoreInstance, authInstance = null) {
    this.db = firestoreInstance;
    this.auth = authInstance;
    const caches = repositoryCachesFor(firestoreInstance);
    this.catalogKnowledgeCache = caches.catalogKnowledgeCache;
    this.pricingSettingsCache = caches.pricingSettingsCache;
  }

  clearCopilotCaches(scope = null) {
    if (!scope) {
      this.catalogKnowledgeCache.clear();
      this.pricingSettingsCache.clear();
      return;
    }
    const scopeKey = repositoryScopeKey(scope);
    this.catalogKnowledgeCache.delete(scopeKey);
    this.pricingSettingsCache.delete(scopeKey);
  }

  /**
   * Busca pedidos autorizados no escopo do usuário com suporte a paginação e recuperação completa para agregações
   */
  async getScopedOrders(scope, options = {}) {
    if (!this.db) return [];

    const rangeStart = options.createdAtRange?.start instanceof Date
      ? options.createdAtRange.start
      : (options.createdAtRange?.start ? new Date(options.createdAtRange.start) : null);
    const rangeEnd = options.createdAtRange?.end instanceof Date
      ? options.createdAtRange.end
      : (options.createdAtRange?.end ? new Date(options.createdAtRange.end) : null);
    const hasCreatedAtRange = Boolean(
      rangeStart && rangeEnd &&
      !Number.isNaN(rangeStart.getTime()) &&
      !Number.isNaN(rangeEnd.getTime())
    );

    const includeMissingCreatedAt = Boolean(hasCreatedAtRange && options.includeMissingCreatedAt);
    const isPartialAllowed = options.allowPartial ?? (options.maxLimit ? true : false);
    const useCache = options.skipCache !== true;
    const rangeKey = hasCreatedAtRange ? `:${rangeStart.toISOString()}..${rangeEnd.toISOString()}` : '';
    const missingKey = includeMissingCreatedAt ? ':with-missing' : '';
    const cacheKey = `${repositoryScopeKey(scope)}:${options.maxLimit || 'full'}:${isPartialAllowed ? 'partial' : 'complete'}${rangeKey}${missingKey}`;
    const cached = SCOPED_ORDERS_CACHE.get(cacheKey);
    if (useCache && cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    let rawDocs = [];
    const maxSafetyCeiling = options.maxLimit || 5000;
    const linkedQueryCeiling = Math.ceil(maxSafetyCeiling / 3);

    const buildRangeQuery = (baseQuery, startVal, endVal) => {
      if (typeof baseQuery.where !== 'function') return orderOrdersByCreationDate(baseQuery);
      return orderOrdersByCreationDate(
        baseQuery.where('createdAt', '>=', startVal).where('createdAt', '<=', endVal)
      );
    };

    const buildMissingCreatedAtQuery = (baseQuery, missingVal) => {
      if (typeof baseQuery.where !== 'function') return baseQuery;
      return baseQuery.where('createdAt', '==', missingVal);
    };

    try {
      if (hasCreatedAtRange) {
        const tsStart = toFirestoreTimestamp(rangeStart);
        const tsEnd = toFirestoreTimestamp(rangeEnd);
        const isoStart = rangeStart.toISOString();
        const isoEnd = rangeEnd.toISOString();

        const runDualPartition = (partitionName, baseFactory, maxDocs) => Promise.all([
          traceMcpStep('firestore.orders_read', () => readAllPages(
            () => buildRangeQuery(baseFactory(), tsStart, tsEnd),
            { maxDocs, allowPartial: isPartialAllowed },
          ), {
            'db.system': 'firestore',
            'mcp.query.partition': `${partitionName}:timestamp`,
            'mcp.query.max_documents': maxDocs,
          }),
          traceMcpStep('firestore.orders_read', () => readAllPages(
            () => buildRangeQuery(baseFactory(), isoStart, isoEnd),
            { maxDocs, allowPartial: isPartialAllowed },
          ), {
            'db.system': 'firestore',
            'mcp.query.partition': `${partitionName}:iso`,
            'mcp.query.max_documents': maxDocs,
          }),
        ]);

        const runMissingPartition = (partitionName, baseFactory, maxDocs) => {
          if (!includeMissingCreatedAt) return Promise.resolve([[], []]);
          return Promise.all([
            traceMcpStep('firestore.orders_read', () => readAllPages(
              () => buildMissingCreatedAtQuery(baseFactory(), null),
              { maxDocs, allowPartial: isPartialAllowed },
            ), {
              'db.system': 'firestore',
              'mcp.query.partition': `${partitionName}:missing_null`,
              'mcp.query.max_documents': maxDocs,
            }),
            traceMcpStep('firestore.orders_read', () => readAllPages(
              () => buildMissingCreatedAtQuery(baseFactory(), ''),
              { maxDocs, allowPartial: isPartialAllowed },
            ), {
              'db.system': 'firestore',
              'mcp.query.partition': `${partitionName}:missing_empty`,
              'mcp.query.max_documents': maxDocs,
            }),
          ]);
        };

        let rangeSnapshots;
        let missingSnapshots;
        if (scope.isAdmin) {
          const adminFactory = () => this.db.collection('orders').where('deletedAt', '==', null);
          const [[tsDocs, isoDocs], [nullDocs, emptyDocs]] = await Promise.all([
            runDualPartition('admin', adminFactory, maxSafetyCeiling),
            runMissingPartition('admin', adminFactory, maxSafetyCeiling),
          ]);
          rangeSnapshots = [...tsDocs, ...isoDocs];
          missingSnapshots = [...nullDocs, ...emptyDocs];
        } else {
          const ownerFactory = () => this.db.collection('orders').where('userId', '==', scope.uid).where('deletedAt', '==', null);
          const assigneeFactory = () => this.db.collection('orders').where('assignedTo', '==', scope.uid).where('deletedAt', '==', null);
          const creatorFactory = () => this.db.collection('orders').where('createdBy', '==', scope.uid).where('deletedAt', '==', null);
          const [
            ownerPair,
            assignedPair,
            createdPair,
            ownerMissing,
            assignedMissing,
            createdMissing,
          ] = await Promise.all([
            runDualPartition('owner', ownerFactory, linkedQueryCeiling),
            runDualPartition('assignee', assigneeFactory, linkedQueryCeiling),
            runDualPartition('creator', creatorFactory, linkedQueryCeiling),
            runMissingPartition('owner', ownerFactory, linkedQueryCeiling),
            runMissingPartition('assignee', assigneeFactory, linkedQueryCeiling),
            runMissingPartition('creator', creatorFactory, linkedQueryCeiling),
          ]);
          rangeSnapshots = [...ownerPair.flat(), ...assignedPair.flat(), ...createdPair.flat()];
          missingSnapshots = [...ownerMissing.flat(), ...assignedMissing.flat(), ...createdMissing.flat()];
        }

        const map = new Map();
        rangeSnapshots.forEach((d) => {
          if (!map.has(d.id)) {
            map.set(d.id, sanitizeOrderForAi(d.id, d.data()));
          }
        });
        missingSnapshots.forEach((d) => {
          if (!map.has(d.id)) {
            const sanitized = sanitizeOrderForAi(d.id, d.data());
            if (sanitized.status !== 'cancelled') {
              map.set(d.id, sanitized);
            }
          }
        });
        rawDocs = Array.from(map.values());
      } else if (scope.isAdmin) {
        const docs = await traceMcpStep('firestore.orders_read', () => readAllPages(
          () => orderOrdersByCreationDate(this.db.collection('orders').where('deletedAt', '==', null)),
          { maxDocs: maxSafetyCeiling, allowPartial: isPartialAllowed },
        ), {
          'db.system': 'firestore',
          'mcp.query.partition': 'admin',
          'mcp.query.max_documents': maxSafetyCeiling,
        });
        rawDocs = docs.map((d) => sanitizeOrderForAi(d.id, d.data()));
      } else {
        const [userDocs, assignedDocs, createdDocs] = await Promise.all([
          traceMcpStep('firestore.orders_read', () => readAllPages(() => orderOrdersByCreationDate(this.db.collection('orders').where('userId', '==', scope.uid).where('deletedAt', '==', null)), { maxDocs: linkedQueryCeiling, allowPartial: isPartialAllowed }), { 'db.system': 'firestore', 'mcp.query.partition': 'owner', 'mcp.query.max_documents': linkedQueryCeiling }),
          traceMcpStep('firestore.orders_read', () => readAllPages(() => orderOrdersByCreationDate(this.db.collection('orders').where('assignedTo', '==', scope.uid).where('deletedAt', '==', null)), { maxDocs: linkedQueryCeiling, allowPartial: isPartialAllowed }), { 'db.system': 'firestore', 'mcp.query.partition': 'assignee', 'mcp.query.max_documents': linkedQueryCeiling }),
          traceMcpStep('firestore.orders_read', () => readAllPages(() => orderOrdersByCreationDate(this.db.collection('orders').where('createdBy', '==', scope.uid).where('deletedAt', '==', null)), { maxDocs: linkedQueryCeiling, allowPartial: isPartialAllowed }), { 'db.system': 'firestore', 'mcp.query.partition': 'creator', 'mcp.query.max_documents': linkedQueryCeiling }),
        ]);

        const map = new Map();
        [...userDocs, ...assignedDocs, ...createdDocs].forEach((d) => {
          if (!map.has(d.id)) {
            map.set(d.id, sanitizeOrderForAi(d.id, d.data()));
          }
        });

        rawDocs = Array.from(map.values());
      }
    } catch (err) {
      if (hasCreatedAtRange && isFailedPreconditionError(err)) {
        console.warn('[getScopedOrders] Índice composto indisponível (FAILED_PRECONDITION); aplicando fallback em memória:', err.message);
        const fallbackOrders = await this.getScopedOrders(scope, { ...options, createdAtRange: undefined, includeMissingCreatedAt: false });
        const startMs = rangeStart.getTime();
        const endMs = rangeEnd.getTime();
        const filteredFallback = fallbackOrders.filter((o) => {
          const t = o.createdAt ? new Date(o.createdAt).getTime() : NaN;
          if (Number.isFinite(t)) {
            return t >= startMs && t <= endMs;
          }
          return includeMissingCreatedAt && o.status !== 'cancelled';
        });
        if (useCache) {
          pruneBoundedCache(SCOPED_ORDERS_CACHE, CACHE_CONFIG.REPOSITORY_MAX_ENTRIES);
          SCOPED_ORDERS_CACHE.set(cacheKey, {
            data: filteredFallback,
            expiresAt: Date.now() + SCOPED_ORDERS_TTL_MS,
          });
        }
        return filteredFallback;
      }
      console.warn('[getScopedOrders] Erro ao consultar orders:', err.message);
      throw new Error(`Falha ao acessar o banco de pedidos: ${err.message}`);
    }

    const filtered = filterOrdersByScope(rawDocs, scope);
    // Ordena do mais recente para o mais antigo tratando timestamps
    filtered.sort((a, b) => {
      const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return (isNaN(tB) ? 0 : tB) - (isNaN(tA) ? 0 : tA);
    });

    if (useCache) {
      pruneBoundedCache(SCOPED_ORDERS_CACHE, CACHE_CONFIG.REPOSITORY_MAX_ENTRIES);
      SCOPED_ORDERS_CACHE.set(cacheKey, {
        data: filtered,
        expiresAt: Date.now() + SCOPED_ORDERS_TTL_MS,
      });
    }

    return filtered;
  }

  /**
   * Busca pedidos por janela de deliveryDate usando os índices compostos (deletedAt, deliveryDate),
   * com fallback automático em FAILED_PRECONDITION para getScopedOrders + filtro em memória.
   */
  async getScopedOrdersByDeliveryDate(scope, { startDate, endDate, limit } = {}) {
    if (!this.db) return [];

    const queryLimit = Math.min(Math.max(Number(limit) || 100, 1), 5000);
    const sortOrders = (list) => list.sort((a, b) =>
      String(a.deliveryDate || '').localeCompare(String(b.deliveryDate || '')) ||
      String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''))
    );

    const buildDeliveryQuery = (baseQuery) => baseQuery
      .where('deletedAt', '==', null)
      .where('deliveryDate', '>=', startDate)
      .where('deliveryDate', '<=', endDate)
      .orderBy('deliveryDate', 'asc')
      // Desempate na própria consulta, antes do limite: sem ele, páginas
      // seguintes recortam uma sequência diferente quando muitos pedidos
      // compartilham a mesma data. Índices compostos em firestore.indexes.json;
      // enquanto não estiverem prontos, o fallback em memória mantém a ordem.
      .orderBy('orderNumber', 'asc')
      .limit(queryLimit);

    try {
      const ordersCol = this.db.collection('orders');
      let snapshots;
      if (scope.isAdmin) {
        snapshots = [await traceMcpStep('firestore.orders_delivery_read', () => buildDeliveryQuery(ordersCol).get(), {
          'db.system': 'firestore',
          'mcp.query.partition': 'admin',
          'mcp.query.limit': queryLimit,
        })];
      } else {
        snapshots = await Promise.all([
          traceMcpStep('firestore.orders_delivery_read', () => buildDeliveryQuery(ordersCol.where('userId', '==', scope.uid)).get(), { 'db.system': 'firestore', 'mcp.query.partition': 'owner', 'mcp.query.limit': queryLimit }),
          traceMcpStep('firestore.orders_delivery_read', () => buildDeliveryQuery(ordersCol.where('assignedTo', '==', scope.uid)).get(), { 'db.system': 'firestore', 'mcp.query.partition': 'assignee', 'mcp.query.limit': queryLimit }),
          traceMcpStep('firestore.orders_delivery_read', () => buildDeliveryQuery(ordersCol.where('createdBy', '==', scope.uid)).get(), { 'db.system': 'firestore', 'mcp.query.partition': 'creator', 'mcp.query.limit': queryLimit }),
        ]);
      }

      const docsById = new Map();
      snapshots.flatMap((snap) => snap?.docs || []).forEach((doc) => {
        if (!docsById.has(doc.id)) {
          docsById.set(doc.id, sanitizeOrderForAi(doc.id, doc.data()));
        }
      });

      const scoped = filterOrdersByScope(Array.from(docsById.values()), scope)
        .filter((o) => !o.isDeleted && o.deliveryDate && o.deliveryDate >= startDate && o.deliveryDate <= endDate);

      return sortOrders(scoped);
    } catch (err) {
      if (isFailedPreconditionError(err)) {
        console.warn('[getScopedOrdersByDeliveryDate] Índice composto indisponível (FAILED_PRECONDITION); aplicando fallback em memória:', err.message);
        const allOrders = await this.getScopedOrders(scope, { skipCache: true });
        const filtered = filterOrdersByScope(allOrders, scope)
          .filter((o) => !o.isDeleted && o.deliveryDate && o.deliveryDate >= startDate && o.deliveryDate <= endDate);
        return sortOrders(filtered).slice(0, queryLimit);
      }
      console.warn('[getScopedOrdersByDeliveryDate] Erro ao consultar agenda:', err.message);
      throw new Error(`Falha ao consultar agenda de entregas: ${err.message}`);
    }
  }

  /** Busca um pedido por ID ou número e valida a posse antes de devolvê-lo. */
  async getScopedOrderDocument(scope, identifier) {
    if (!this.db || typeof identifier !== 'string' || !identifier.trim()) return null;
    const value = identifier.trim();
    const orderNumber = value.replace(/^#\s*/, '').trim();
    const orderNumberCandidates = [...new Set([value, orderNumber, `#${orderNumber}`].filter(Boolean))];
    const candidates = [];
    if (!value.includes('/')) {
      const direct = await this.db.collection('orders').doc(value).get();
      if (direct.exists) candidates.push(direct);
    }
    if (!candidates.length && orderNumberCandidates.length) {
      // O ChatGPT pode omitir o # do número apresentado ao usuário. Busque as
      // formas com e sem prefixo em paralelo, mantendo a autorização e a checagem
      // de ambiguidade abaixo como fonte final da decisão.
      const snapshots = await Promise.all(
        orderNumberCandidates.map((candidate) =>
          this.db.collection('orders').where('orderNumber', '==', candidate).limit(50).get()
        )
      );
      for (const matches of snapshots) {
        candidates.push(...(matches?.docs || []));
      }
    }
    const uniqueCandidates = [...new Map(candidates.map((doc) => [doc.id, doc])).values()];
    const scoped = uniqueCandidates.filter((doc) => {
      const data = doc.data() || {};
      return filterOrdersByScope([{ ...data, id: doc.id }], scope).length > 0;
    });
    if (scoped.length !== 1) return null;
    const doc = scoped[0];
    return { id: doc.id, ref: doc.ref, data: doc.data() || {} };
  }

  /** Busca e normaliza um único pedido para ferramentas que já receberam seu identificador. */
  async getScopedOrderSummary(scope, identifier) {
    const order = await this.getScopedOrderDocument(scope, identifier);
    if (!order) return null;
    const sanitized = sanitizeOrderForAi(order.id, order.data);
    return sanitized.isDeleted ? null : sanitized;
  }

  /**
   * Busca clientes autorizados no escopo do usuário com paginação e suporte a agregações completas
   */
  async getScopedCustomers(scope, options = {}) {
    if (!this.db) return { customers: [], totalScoped: 0, totalFiltered: 0, isFiltered: false, hasMore: false, isPartial: false };

    let rawList = [];
    const maxSafetyCeiling = options.maxLimit || 5000;
    const linkedQueryCeiling = Math.ceil(maxSafetyCeiling / 3);

    try {
      if (scope.isAdmin) {
        const docs = await readAllPages(() => this.db.collection('customers'), { maxDocs: maxSafetyCeiling });
        for (const d of docs) {
            const data = d.data() || {};
            rawList.push(sanitizeCustomerForAi(d.id, data));
        }
      } else {
        const [userDocs, createdDocs, assignedDocs] = await Promise.all([
          readAllPages(() => this.db.collection('customers').where('userId', '==', scope.uid), { maxDocs: linkedQueryCeiling }),
          readAllPages(() => this.db.collection('customers').where('createdBy', '==', scope.uid), { maxDocs: linkedQueryCeiling }),
          readAllPages(() => this.db.collection('customers').where('assignedTo', '==', scope.uid), { maxDocs: linkedQueryCeiling }),
        ]);

        const map = new Map();
        [...userDocs, ...createdDocs, ...assignedDocs].forEach((d) => {
          if (!map.has(d.id)) {
            const data = d.data() || {};
            map.set(d.id, sanitizeCustomerForAi(d.id, data));
          }
        });
        rawList = Array.from(map.values());
      }
    } catch (err) {
      console.warn('[getScopedCustomers] Erro ao consultar customers:', err.message);
      throw new Error(`Falha ao acessar o banco de clientes: ${err.message}`);
    }

    const scoped = filterCustomersByScope(rawList, scope);
    const totalScoped = scoped.length;

    let filtered = scoped;
    const searchTerm = normalizeSearchText((options.searchTerm || '').trim());
    const isFiltered = Boolean(searchTerm);

    if (isFiltered) {
      const cleanPhoneSearch = searchTerm.replace(/\D/g, '');
      filtered = scoped.filter((c) => {
        // Acentos normalizados dos dois lados: buscar "jose" encontra
        // "José" e a grafia exata "josé" não some no filtro antes da
        // resolução de nome do chamador.
        const nameMatch = c.name && normalizeSearchText(c.name).includes(searchTerm);
        const cityMatch = c.city && normalizeSearchText(c.city).includes(searchTerm);
        const emailMatch = c.email && normalizeSearchText(c.email).includes(searchTerm);
        const phoneMatch = cleanPhoneSearch && c.phone && c.phone.replace(/\D/g, '').includes(cleanPhoneSearch);
        return nameMatch || cityMatch || emailMatch || phoneMatch;
      });
    }

    const limit = Math.min(Math.max(Number(options.limit) || TOOL_LIMITS.CUSTOMERS_PAGE_LIMIT, 1), 50);
    const returned = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;

    return {
      customers: returned,
      totalScoped,
      totalFiltered: filtered.length,
      isFiltered,
      hasMore,
      isPartial: rawList.length >= maxSafetyCeiling,
    };
  }

  /** Busca um cliente por ID e valida o escopo de acesso antes de devolvê-lo. */
  async getScopedCustomerDocument(scope, customerId) {
    if (!this.db || typeof customerId !== 'string' || !customerId.trim() || customerId.includes('/')) return null;
    const snap = await this.db.collection('customers').doc(customerId.trim()).get();
    if (!snap.exists) return null;
    const data = snap.data() || {};
    if (!filterCustomersByScope([{ ...data, id: snap.id }], scope).length) return null;
    return { id: snap.id, ref: snap.ref, data };
  }

  /**
   * Busca insumos cadastrados na coleção real 'supplies' com blindagem de escopo (R05)
   */
  async getSupplies(scope) {
    const { supplies } = await this.getSuppliesWithMeta(scope);
    return supplies;
  }

  /**
   * Variante de getSupplies com o metadado de completude da query
   * BRUTA: queryTruncated diz se a janela da query (limit 100 p/
   * admin/precificação, 50 p/ proprietário) saturou ANTES do filtro
   * de active/escopo. Sem esse sinal, insumos inativos dentro da
   * janela encolhem o retorno abaixo do teto e o consumidor conclui
   * "não truncado" sobre uma amostra cortada — item ativo fora da
   * janela some sem rastro e a rota responde match único errado ou
   * "não encontrei" confiante (mesma classe do queryTruncated de
   * listProducts; regressão revisor interno PR #377). getSupplies
   * segue devolvendo o array puro de sempre: esta variante é o canal
   * ADITIVO para quem precisa do metadado (executeListSupplies), e
   * nenhum consumidor atual muda de contrato.
   */
  async getSuppliesWithMeta(scope) {
    if (!this.db) return { supplies: [], queryTruncated: false };
    try {
      // Coleção oficial: 'supplies'
      const privileged = scope.isAdmin || scope.canViewPricing;
      const rawLimit = privileged ? SUPPLIES_RAW_LIMIT_PRIVILEGED : SUPPLIES_RAW_LIMIT_OWNER;
      let snap;
      if (privileged) {
        snap = await this.db.collection('supplies').limit(rawLimit).get();
      } else {
        snap = await this.db.collection('supplies').where('userId', '==', scope.uid).limit(rawLimit).get();
      }

      const supplies = snap.docs.map((d) => {
        const data = d.data() || {};
        return {
          id: d.id,
          name: data.name || 'Insumo',
          category: data.category || '',
          unit: data.unit || 'un',
          unitCost: data.unitCost !== undefined ? Number(data.unitCost) : 0,
          currentStock: data.currentStock !== undefined ? Number(data.currentStock) : 0,
          supplier: data.supplier || null,
          packageQuantity: data.packageQuantity !== undefined ? Number(data.packageQuantity) : 0,
          purchasePrice: data.purchasePrice !== undefined ? Number(data.purchasePrice) : 0,
          minStock: data.minStock !== undefined ? Number(data.minStock) : 0,
          needsReorder: data.needsReorder === true,
          active: data.active !== false,
          userId: String(data.userId || ''),
        };
      }).filter((s) => s.active && (scope.isAdmin || scope.canViewPricing || s.userId === scope.uid));
      return { supplies, queryTruncated: snap.docs.length >= rawLimit };
    } catch (err) {
      console.warn('[getSupplies] Erro ao consultar supplies:', err.message);
      throw new Error(`Falha ao consultar insumos: ${err.message}`);
    }
  }

  /**
   * Busca produtos da lojinha
   */
  async getStoreProducts(options = {}) {
    const { products } = await this.getStoreProductsWithMeta(options);
    return products;
  }

  /**
   * Variante de getStoreProducts com o metadado de completude da query
   * BRUTA: queryTruncated diz se a janela da query (limit
   * STORE_PRODUCTS_RAW_LIMIT) saturou. A query já filtra `active` no
   * Firestore quando includeInactive é falso, mas o consumidor da rota
   * (listStoreProducts com includeInactive: true) recebe a coleção
   * inteira sem filtro nenhum — saturação da janela é o único sinal de
   * que pode haver produto fora da amostra, e inferir do array
   * retornado falha quando o executor fatia/filtra depois (mesma
   * classe dos queryTruncated de produtos e insumos). getStoreProducts
   * segue devolvendo o array puro de sempre: esta variante é o canal
   * ADITIVO para quem precisa do metadado (listStoreProducts).
   */
  async getStoreProductsWithMeta({ includeInactive = false } = {}) {
    if (!this.db) return { products: [], queryTruncated: false };
    try {
      const collection = this.db.collection('storeProducts');
      const query = includeInactive ? collection : collection.where('active', '!=', false);
      const snap = await query.limit(STORE_PRODUCTS_RAW_LIMIT).get();
      const products = snap.docs.map((d) => {
        const data = d.data() || {};
        return {
          id: d.id,
          name: data.name || 'Produto',
          category: data.category || '',
          price: Number(data.price ?? data.unitPrice ?? 0),
          materials: Array.isArray(data.materials) ? data.materials : [],
          description: typeof data.description === "string" ? data.description : "",
          leadTimeDays: Number(data.leadTimeDays ?? 5),
          badge: typeof data.badge === "string" ? data.badge : null,
          isCustomizable: data.isCustomizable !== false,
          status: data.status || (data.active === false ? "hidden" : "active"),
          internalProductId: typeof data.internalProductId === "string" ? data.internalProductId : null,
        };
      });
      return { products, queryTruncated: snap.docs.length >= STORE_PRODUCTS_RAW_LIMIT };
    } catch (err) {
      console.warn('[getStoreProducts] Erro ao consultar storeProducts:', err.message);
      throw new Error(`Falha ao consultar produtos: ${err.message}`);
    }
  }

  /**
   * Busca itens da galeria com filtro de escopo
   */
  async getGalleryItems(scope, options = {}) {
    if (!this.db) return [];
    try {
      let raw = [];
      if (scope.isAdmin) {
        const docs = options.fetchAll
          ? await readAllPages(() => this.db.collection('gallery'), { maxDocs: options.maxLimit || 5000 })
          : (await this.db.collection('gallery').limit(options.sampleLimit || 100).get()).docs;
        raw = docs.map((d) => {
          const data = d.data() || {};
          return {
            id: d.id,
            title: data.title || data.theme || 'Projeto',
            category: data.category || '',
            papers: Array.isArray(data.papers) ? data.papers : [],
            tags: Array.isArray(data.tags) ? data.tags.map((t) => typeof t === 'string' ? t : t?.name).filter((tag) => typeof tag === 'string') : [],
            imageUrl: sanitizeGalleryImagePath(data.imagePath || data.imageUrl),
            userId: String(data.userId || ''),
            createdBy: String(data.createdBy || ''),
            ownerUid: String(data.ownerUid || ''),
            deletedAt: data.deletedAt || null,
          };
        });
      } else {
        const [userDocs, createdDocs, ownerDocs] = await Promise.all([
          options.fetchAll
            ? readAllPages(() => this.db.collection('gallery').where('userId', '==', scope.uid), { maxDocs: Math.ceil((options.maxLimit || 5000) / 3) })
            : this.db.collection('gallery').where('userId', '==', scope.uid).limit(options.sampleLimit || 50).get().then((s) => s.docs),
          options.fetchAll
            ? readAllPages(() => this.db.collection('gallery').where('createdBy', '==', scope.uid), { maxDocs: Math.ceil((options.maxLimit || 5000) / 3) })
            : this.db.collection('gallery').where('createdBy', '==', scope.uid).limit(options.sampleLimit || 50).get().then((s) => s.docs),
          options.fetchAll
            ? readAllPages(() => this.db.collection('gallery').where('ownerUid', '==', scope.uid), { maxDocs: Math.ceil((options.maxLimit || 5000) / 3) })
            : this.db.collection('gallery').where('ownerUid', '==', scope.uid).limit(options.sampleLimit || 50).get().then((s) => s.docs),
        ]);

        const map = new Map();
        [...userDocs, ...createdDocs, ...ownerDocs].forEach((d) => {
          if (!map.has(d.id)) {
            const data = d.data() || {};
            map.set(d.id, {
              id: d.id,
              title: data.title || data.theme || 'Projeto',
              category: data.category || '',
              papers: Array.isArray(data.papers) ? data.papers : [],
              tags: Array.isArray(data.tags) ? data.tags.map((t) => typeof t === 'string' ? t : t?.name).filter((tag) => typeof tag === 'string') : [],
              imageUrl: sanitizeGalleryImagePath(data.imagePath || data.imageUrl),
              userId: String(data.userId || ''),
              createdBy: String(data.createdBy || ''),
              ownerUid: String(data.ownerUid || ''),
              deletedAt: data.deletedAt || null,
            });
          }
        });
        raw = Array.from(map.values());
      }

      const scoped = filterGalleryByScope(raw, scope);
      const term = (options.searchTerm || '').trim().toLowerCase();
      const matches = !term ? scoped : scoped.filter((item) => {
        return (item.title && item.title.toLowerCase().includes(term)) ||
          (item.category && item.category.toLowerCase().includes(term)) ||
          (item.tags && item.tags.some((t) => t.toLowerCase().includes(term)));
      });
      const limit = Math.min(Math.max(Number(options.limit) || TOOL_LIMITS.GALLERY_PAGE_LIMIT, 1), 50);
      if (!options.returnPage) return matches.slice(0, limit);
      return { items: matches.slice(0, limit), totalFound: matches.length, hasMore: matches.length > limit };
    } catch (err) {
      console.warn('[getGalleryItems] Erro ao consultar gallery:', err.message);
      throw new Error(`Falha ao consultar a galeria: ${err.message}`);
    }
  }

  /**
   * Obtém membros da equipe conhecidos
   */
  async getTeamMembers(options = {}) {
    if (!this.db) return [];
    const membersMap = new Map();
    const parsedLimit = Number(options.limit);
    const hasExplicitLimit = options.limit !== undefined && options.limit !== null && Number.isFinite(parsedLimit) && parsedLimit > 0;
    try {
      const collectionRef = this.db.collection('userProfiles');
      let docs = [];
      if (hasExplicitLimit) {
        const limit = Math.min(Math.max(parsedLimit, 1), 500);
        const query = typeof collectionRef.limit === 'function' ? collectionRef.limit(limit) : collectionRef;
        const snap = await query.get();
        docs = snap?.docs || [];
      } else if (typeof collectionRef.limit === 'function') {
        docs = await readAllPages(() => collectionRef, { pageSize: 200, maxDocs: 5000, allowPartial: true });
      } else {
        const snap = await collectionRef.get();
        docs = snap?.docs || [];
      }
      docs.forEach((d) => {
        const data = d.data() || {};
        membersMap.set(d.id, {
          uid: d.id,
          name: data.displayName || data.name || (data.email ? data.email.split('@')[0] : 'Colaborador'),
          email: data.email || '',
          role: data.role || 'user',
          active: data.active !== false,
        });
      });
    } catch (err) {
      console.warn('[getTeamMembers] Erro ao ler userProfiles:', err.message);
    }
    return Array.from(membersMap.values());
  }

  /**
   * Carrega configurações do ateliê
   */
  async getPricingSettings(scope) {
    if (!this.db || !scope || scope.isEmployee === true || scope.role === 'funcionario') return null;
    const cacheKey = repositoryScopeKey(scope);
    const cached = this.pricingSettingsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cloneCacheValue(cached.data);
    try {
      const doc = await this.db.doc(`pricingSettings/${scope.uid}`).get();
      if (doc.exists) {
        const data = doc.data();
        pruneBoundedCache(this.pricingSettingsCache, CACHE_CONFIG.REPOSITORY_MAX_ENTRIES);
        this.pricingSettingsCache.set(cacheKey, {
          data: cloneCacheValue(data),
          expiresAt: Date.now() + CACHE_CONFIG.PRICING_SETTINGS_TTL_MS,
        });
        return data;
      }
    } catch (err) {
      console.warn('[getPricingSettings] Erro ao ler pricingSettings:', err.message);
    }
    return null;
  }

  /**
   * Carrega contexto resumido autorizado do catálogo (R05)
   */
  async getCatalogKnowledge(scope) {
    const cacheKey = repositoryScopeKey(scope);
    const cached = this.catalogKnowledgeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    try {
      // A galeria tem ferramenta de busca sob demanda. Carregar uma amostra em
      // toda conversa acrescentava até três consultas sem melhorar perguntas
      // que não tratam do acervo.
      const [products, supplies] = await Promise.all([
        this.getStoreProducts(),
        this.getSupplies(scope),
      ]);

      const lines = [];
      if (products.length > 0) {
        lines.push('AMOSTRA LIMITADA DE PRODUTOS ATIVOS (não é uma busca completa):');
        products.slice(0, 20).forEach((p) => {
          const price = p.price ? ` | R$ ${p.price.toFixed(2)}` : '';
          const cat = p.category ? ` [${p.category}]` : '';
          lines.push(`• ${p.name}${cat}${price}`);
        });
      }

      if (supplies.length > 0) {
        lines.push('AMOSTRA LIMITADA DE INSUMOS & CUSTOS (não é uma lista completa):');
        supplies.slice(0, 15).forEach((s) => {
          lines.push(`• ${s.name}${s.category ? ` [${s.category}]` : ''} | R$ ${s.unitCost.toFixed(2)}/${s.unit}`);
        });
      }

      const catalogKnowledge = lines.length > 0 ? `\n\n--- DADOS DE CATÁLOGO & INSUMOS AUTORIZADOS ---\n${lines.join('\n')}\n--- FIM DOS DADOS ---` : '';
      if (catalogKnowledge) {
        pruneBoundedCache(this.catalogKnowledgeCache, CACHE_CONFIG.REPOSITORY_MAX_ENTRIES);
        this.catalogKnowledgeCache.set(cacheKey, {
          data: catalogKnowledge,
          expiresAt: Date.now() + CACHE_CONFIG.CATALOG_TTL_MS,
        });
      }
      return catalogKnowledge;
    } catch (err) {
      console.warn('[getCatalogKnowledge] Erro ao compilar resumo:', err.message);
      return '\n\n[AVISO DE DADOS] Não foi possível consultar todo o contexto de catálogo/insumos/galeria. Não afirme que uma busca foi completa nem que um item inexiste; peça nova tentativa ou confirmação manual.\n';
    }
  }

  /**
   * Busca receitas/modelos de precificação salvos
   */
  async getPricingRecipes(scope, options = {}) {
    const { recipes } = await this.getPricingRecipesWithMeta(scope, options);
    return recipes;
  }

  /**
   * Variante de getPricingRecipes com o metadado de completude da
   * query BRUTA: queryTruncated diz se a janela da query (o limit
   * pedido, ou PRICING_RECIPES_DEFAULT_LIMIT) saturou ANTES do filtro
   * de escopo em memória. Sem esse sinal, o consumidor só enxerga o
   * array pós-filtro/pós-fatia e conclui "não truncado" sobre uma
   * amostra cortada — modelo acessível fora da janela some sem rastro
   * (mesma classe dos queryTruncated de produtos, insumos e lojinha).
   * getPricingRecipes segue devolvendo o array puro de sempre: esta
   * variante é o canal ADITIVO para quem precisa do metadado
   * (executeListPricingModels).
   */
  async getPricingRecipesWithMeta(scope, options = {}) {
    if (!this.db) return { recipes: [], queryTruncated: false };
    try {
      const rawLimit = options.limit || PRICING_RECIPES_DEFAULT_LIMIT;
      let snap;
      if (scope.isAdmin || scope.canViewPricing) {
        snap = await this.db.collection('pricingRecipes').limit(rawLimit).get();
      } else {
        snap = await this.db.collection('pricingRecipes').where('userId', '==', scope.uid).limit(rawLimit).get();
      }
      const recipes = snap.docs.map((d) => {
        const data = d.data() || {};
        return {
          id: d.id,
          productName: data.productName || 'Modelo Salvo',
          category: data.category || 'papelaria_festa',
          pricingMethod: data.pricingMethod || 'markup_on_cost',
          profitMarginPercent: data.profitMarginPercent !== undefined ? Number(data.profitMarginPercent) : 100,
          laborMode: data.laborMode || 'time',
          proportionalPercent: data.proportionalPercent !== undefined ? Number(data.proportionalPercent) : 100,
          suggestedUnitPrice: data.suggestedUnitPrice !== undefined ? Number(data.suggestedUnitPrice) : 0,
          items: Array.isArray(data.items) ? data.items : [],
          createdAt: normalizeTimestamp(data.createdAt),
          userId: String(data.userId || ''),
        };
      }).filter((r) => scope.isAdmin || scope.canViewPricing || r.userId === scope.uid);
      return { recipes, queryTruncated: snap.docs.length >= rawLimit };
    } catch (err) {
      console.warn('[getPricingRecipes] Erro ao consultar modelos:', err.message);
      return { recipes: [], queryTruncated: false };
    }
  }

  /**
   * Obtém os detalhes de um modelo/receita de precificação por ID
   */
  async getPricingRecipeById(scope, modelId) {
    if (!this.db || !modelId) return null;
    try {
      const docSnap = await this.db.collection('pricingRecipes').doc(modelId).get();
      if (!docSnap.exists) return null;
      const data = docSnap.data() || {};
      if (!scope.isAdmin && !scope.canViewPricing && data.userId !== scope.uid) {
        return null;
      }
      return {
        id: docSnap.id,
        productName: data.productName || 'Modelo Salvo',
        category: data.category || 'papelaria_festa',
        pricingMethod: data.pricingMethod || 'markup_on_cost',
        profitMarginPercent: data.profitMarginPercent !== undefined ? Number(data.profitMarginPercent) : 100,
        laborMode: data.laborMode || 'time',
        proportionalPercent: data.proportionalPercent !== undefined ? Number(data.proportionalPercent) : 100,
        suggestedUnitPrice: data.suggestedUnitPrice !== undefined ? Number(data.suggestedUnitPrice) : 0,
        items: Array.isArray(data.items) ? data.items : [],
        wasteMarginPercent: Number(data.wasteMarginPercent) || 0,
        laborMode: data.laborMode || 'time',
        productionTimeMinutes: Number(data.productionTimeMinutes) || 0,
        setupTimeMinutes: Number(data.setupTimeMinutes) || 0,
        paymentFeePercent: Number(data.paymentFeePercent) || 0,
        isKit: data.isKit === true,
        kitComponents: Array.isArray(data.kitComponents) ? data.kitComponents : [],
        createdAt: normalizeTimestamp(data.createdAt),
        userId: String(data.userId || ''),
      };
    } catch (err) {
      console.warn('[getPricingRecipeById] Erro ao buscar modelo:', err.message);
      return null;
    }
  }

  /**
   * Salva ou atualiza um modelo de precificação
   */
  async savePricingRecipe(scope, data, options = {}) {
    if (!this.db) throw new Error('Banco de dados não disponível.');
    if (!scope?.uid) {
      const error = new Error('Usuário não autenticado.');
      error.code = 'unauthenticated';
      throw error;
    }
    const transaction = options?.transaction || null;
    const recipeData = {
      productName: String(data.productName || 'Composição').trim(),
      category: String(data.category || 'papelaria_festa').trim(),
      pricingMethod: data.pricingMethod === 'margin_on_sale' ? 'margin_on_sale' : 'markup_on_cost',
      profitMarginPercent: data.profitMarginPercent === undefined ? 100 : Number(data.profitMarginPercent),
      suggestedUnitPrice: Number(data.suggestedUnitPrice) || 0,
      items: Array.isArray(data.items) ? data.items.map((item) => {
        const quantityUsed = Number(item.quantityUsed ?? item.quantity);
        const unitCost = Number(item.unitCost);
        const name = String(item.name ?? item.supplyName ?? "").trim();
        const scaledQty = Math.round(quantityUsed * 10000);
        const scaledCost = Math.round(unitCost * 10000);
        if (!name || !Number.isSafeInteger(scaledQty) || scaledQty <= 0 || !Number.isSafeInteger(scaledCost) || scaledCost < 0 || !Number.isSafeInteger(scaledQty * scaledCost)) {
          const error = new Error("Insumo de precificação inválido ou fora dos limites.");
          error.code = "invalid-argument";
          throw error;
        }
        return { supplyId: item.supplyId || null, name, unit: item.unit || "unidade", quantityUsed, unitCost, totalCost: Math.round(scaledQty * scaledCost / 10000) / 10000, piecesPerSheet: item.piecesPerSheet == null ? null : Number(item.piecesPerSheet) };
      }) : [],
      updatedAt: new Date(),
      userId: scope.uid || 'system',
    };

    for (const field of ["wasteMarginPercent", "laborMode", "proportionalPercent", "productionTimeMinutes", "setupTimeMinutes", "paymentFeePercent", "isKit", "kitComponents"]) {
      if (data[field] !== undefined) recipeData[field] = data[field];
    }

    const recalculate = async (previous = {}) => {
      for (const field of ['productName', 'category', 'pricingMethod', 'profitMarginPercent', 'items', 'wasteMarginPercent', 'laborMode', 'proportionalPercent', 'productionTimeMinutes', 'setupTimeMinutes', 'paymentFeePercent', 'isKit', 'kitComponents']) {
        if (data[field] === undefined && previous[field] !== undefined) recipeData[field] = previous[field];
      }
      if (data.items === undefined && Array.isArray(previous.items)) {
        recipeData.items = previous.items.map((item) => {
          const quantityUsed = Number(item.quantityUsed ?? item.quantity);
          const unitCost = Number(item.unitCost);
          const name = String(item.name ?? item.supplyName ?? '').trim();
          const scaledQuantity = Math.round(quantityUsed * 10000);
          const scaledUnitCost = Math.round(unitCost * 10000);
          const totalCost = item.totalCost == null
            ? Math.round(scaledQuantity * scaledUnitCost / 10000) / 10000
            : Number(item.totalCost);
          if (!name || !Number.isSafeInteger(scaledQuantity) || scaledQuantity <= 0 || !Number.isSafeInteger(scaledUnitCost) || scaledUnitCost < 0 || !Number.isSafeInteger(scaledQuantity * scaledUnitCost) || !Number.isFinite(totalCost) || totalCost < 0) {
            const error = new Error('Itens salvos na receita estão inválidos e não podem ser recalculados.');
            error.code = 'failed-precondition';
            throw error;
          }
          return { ...item, supplyId: item.supplyId || null, name, unit: item.unit || 'unidade', quantityUsed, unitCost, totalCost };
        });
      }
      let settings;
      const canReadPrivateSettings = scope?.isEmployee !== true && scope?.role !== 'funcionario';
      if (!canReadPrivateSettings) {
        settings = null;
      } else if (transaction && typeof this.db.doc === 'function') {
        const settingsSnapshot = await transaction.get(this.db.doc(`pricingSettings/${recipeData.userId}`));
        settings = settingsSnapshot.exists ? settingsSnapshot.data() : null;
      } else {
        settings = await this.getPricingSettings({ ...scope, uid: recipeData.userId });
      }
      const calc = calculateRecipePricing({
        items: recipeData.items,
        ...(recipeData.wasteMarginPercent !== undefined ? { wasteMarginPercent: recipeData.wasteMarginPercent } : {}),
        laborMode: recipeData.laborMode ?? previous.laborMode ?? 'time',
        proportionalPercent: recipeData.proportionalPercent ?? previous.proportionalPercent ?? 100,
        productionTimeMinutes: recipeData.productionTimeMinutes ?? previous.productionTimeMinutes ?? 0,
        setupTimeMinutes: recipeData.setupTimeMinutes ?? previous.setupTimeMinutes ?? 0,
        ...(recipeData.paymentFeePercent !== undefined ? { paymentFeePercent: recipeData.paymentFeePercent } : {}),
        profitMarginPercent: recipeData.profitMarginPercent,
        pricingMethod: recipeData.pricingMethod,
        settings: settings || {},
      });
      for (const field of ['materialsCost', 'wasteMarginPercent', 'materialsCostWithWaste', 'hourlyRateApplied', 'proportionalPercent', 'laborCost', 'fixedCostsShare', 'totalUnitCost', 'paymentFeePercent', 'breakevenPrice', 'suggestedUnitPrice', 'batchTiers']) {
        if (calc[field] !== undefined) recipeData[field] = calc[field];
      }
    };

    if (data.modelId) {
      if (typeof data.modelId !== 'string' || data.modelId.includes('/') || !data.modelId.trim()) {
        const error = new Error('Identificador do modelo inválido.');
        error.code = 'invalid-argument';
        throw error;
      }
      const docRef = this.db.collection('pricingRecipes').doc(data.modelId);
      const existing = transaction ? await transaction.get(docRef) : await docRef.get();
      if (!existing.exists) {
        const error = new Error('Modelo de precificação não encontrado.');
        error.code = 'not-found';
        throw error;
      }
      const existingData = existing.data() || {};
      if (!scope.isAdmin && existingData.userId !== scope.uid) {
        const error = new Error('Permissão negada para editar este modelo de precificação.');
        error.code = 'permission-denied';
        throw error;
      }
      // Edições administrativas preservam o proprietário original do modelo.
      recipeData.userId = String(existingData.userId || scope.uid);
      await recalculate(existingData);
      if (transaction) {
        transaction.set(docRef, recipeData, { merge: true });
      } else {
        await docRef.set(recipeData, { merge: true });
      }
      return { id: data.modelId, ...recipeData };
    } else {
      recipeData.createdAt = new Date();
      await recalculate();
      if (transaction) {
        const docRef = this.db.collection('pricingRecipes').doc();
        transaction.set(docRef, recipeData);
        return { id: docRef.id, ...recipeData };
      }
      const docRef = await this.db.collection('pricingRecipes').add(recipeData);
      return { id: docRef.id, ...recipeData };
    }
  }

  /**
   * Busca orçamentos
   */
  async getQuotes(scope, options = {}) {
    if (!this.db) return [];
    try {
      let snap;
      if (scope.isAdmin) {
        snap = await this.db.collection('quotes').limit(options.limit || 50).get();
      } else {
        snap = await this.db.collection('quotes').where('userId', '==', scope.uid).limit(options.limit || 50).get();
      }
      return snap.docs.map((d) => {
        const data = d.data() || {};
        return {
          id: d.id,
          quoteNumber: data.quoteNumber || `#ORC-${d.id.slice(-4)}`,
          customerName: data.customerName || 'Cliente',
          customerPhone: data.customerPhone || '',
          customerId: data.customerId || null,
          productName: data.items?.[0]?.name || data.productName || 'Encomenda',
          items: Array.isArray(data.items) ? data.items : [],
          totalPrice: Number(data.totalPrice) || 0,
          discount: data.discount ?? null,
          discountType: data.discountType || null,
          depositPercentage: Number(data.depositPercentage) || 50,
          paymentCondition: data.paymentCondition || null,
          paymentMethod: data.paymentCondition || data.paymentMethod || 'pix',
          deliveryDate: data.deliveryDate || null,
          deliveryType: data.deliveryType || null,
          deliveryAddress: data.deliveryAddress || null,
          isExchange: data.isExchange === true,
          exchangeNotes: data.exchangeNotes || null,
          tags: Array.isArray(data.tags) ? data.tags : null,
          notes: data.notes || '',
          status: data.status || 'pending',
          validUntil: normalizeTimestamp(data.validUntil).split('T')[0] || '',
          orderId: data.orderId || data.convertedOrderId || null,
          orderNumber: data.orderNumber || data.convertedOrderNumber || null,
          sentAt: normalizeTimestamp(data.sentAt) || null,
          approvedAt: normalizeTimestamp(data.approvedAt) || null,
          rejectedAt: normalizeTimestamp(data.rejectedAt) || null,
          expiredAt: normalizeTimestamp(data.expiredAt) || null,
          createdAt: normalizeTimestamp(data.createdAt),
          userId: String(data.userId || ''),
        };
      }).filter((q) => scope.isAdmin || q.userId === scope.uid);
    } catch (err) {
      console.warn('[getQuotes] Erro ao consultar orçamentos:', err.message);
      return [];
    }
  }

  /**
   * Busca um documento de orçamento por número (#ORC-...) ou ID, validando permissão de edição
   */
  async getQuoteDocument(scope, quoteIdentifier, action = 'edit') {
    if (!this.db) throw new Error('Banco de dados não disponível.');
    const identifier = String(quoteIdentifier || '').trim();
    if (!identifier) {
      const err = new Error('Identificador do orçamento é obrigatório.');
      err.code = 'invalid-argument';
      throw err;
    }

    const canAccessQuote = (data) => {
      const permObj = scope.permissions?.quotes;
      const hasPerm = permObj === true || (permObj && typeof permObj === 'object' && permObj[action] === true);
      const ownerId = String(data?.userId || '');
      const createdBy = String(data?.createdBy || '');
      const assignedTo = String(data?.assignedTo || '');
      const isOwnerOrParticipant = Boolean(scope.uid) && (
        ownerId === scope.uid || createdBy === scope.uid || assignedTo === scope.uid
      );
      return Boolean(scope.isAdmin || isOwnerOrParticipant || (scope.isEmployee && hasPerm));
    };

    const candidates = [];
    if (identifier.startsWith('#ORC-') || identifier.startsWith('ORC-')) {
      const num = identifier.replace(/^#/, '');
      const docs = await readAllPages(
        () => this.db.collection('quotes').where('quoteNumber', '==', num),
        { pageSize: 50, maxDocs: 5000, allowPartial: true }
      );
      if (docs.length > 0) {
        candidates.push(...docs);
      }
    }

    if (candidates.length === 0 && !identifier.includes('/')) {
      const directRef = this.db.collection('quotes').doc(identifier);
      const directSnap = await directRef.get();
      if (directSnap.exists) {
        candidates.push(directSnap);
      }
    }

    if (candidates.length === 0) {
      const err = new Error('Orçamento não encontrado.');
      err.code = 'not-found';
      throw err;
    }

    const accessible = candidates.filter((doc) => canAccessQuote(doc.data() || {}));
    if (accessible.length === 0) {
      const err = new Error('Permissão negada para acessar este orçamento.');
      err.code = 'permission-denied';
      throw err;
    }

    if (accessible.length > 1) {
      const err = new Error('Mais de um orçamento encontrado com este número. Informe o ID do documento para desambiguar.');
      err.code = 'failed-precondition';
      throw err;
    }

    const chosen = accessible[0];
    return { id: chosen.id, ref: chosen.ref, data: chosen.data() || {} };
  }

  /**
   * Cria um novo orçamento (suporta items[] multi-item ou formato legado de item único)
   */
  async createQuote(scope, data) {
    if (!this.db) throw new Error('Banco de dados não disponível.');
    const now = new Date();
    const counterRef = this.db.collection('users').doc(scope.uid || 'system').collection('metadata').doc('quoteCounters');
    let quoteNum = 'ORC-0001';
    try {
      const snap = await counterRef.get();
      const curr = snap.exists ? (snap.data().quoteCount || 0) : 0;
      const next = curr + 1;
      await counterRef.set({ quoteCount: next }, { merge: true });
      quoteNum = `ORC-${String(next).padStart(4, '0')}`;
    } catch {
      quoteNum = `ORC-${Math.floor(1000 + Math.random() * 9000)}`;
    }

    const payload = buildQuoteDocumentPayload(scope, data, quoteNum, now);
    const docRef = await this.db.collection('quotes').add(payload);
    const nowIso = now.toISOString();
    return { id: docRef.id, ...payload, createdAt: nowIso, updatedAt: nowIso };
  }

  /**
   * Edita um orçamento existente (bloqueando orçamentos convertidos/aprovados/cancelados)
   */
  async updateQuote(scope, quoteIdentifier, updates = {}) {
    if (!this.db) throw new Error('Banco de dados não disponível.');
    const { id, ref, data } = await this.getQuoteDocument(scope, quoteIdentifier, 'edit');
    assertQuoteEditable(data);

    const now = new Date();
    const updatePayload = buildQuoteUpdatePayload(data, updates, now);
    await ref.update(updatePayload);

    const quoteNumber = data.quoteNumber || `#ORC-${id.slice(-4)}`;
    return {
      id,
      quoteNumber,
      ...data,
      ...updatePayload,
      updatedAt: now.toISOString(),
    };
  }

  /**
   * Atualiza status do orçamento gravando timestamps correspondentes
   */
  async updateQuoteStatus(scope, quoteIdentifier, newStatus) {
    if (!this.db) throw new Error('Banco de dados não disponível.');
    const normalizedStatus = String(newStatus || '').toLowerCase().trim() === 'cancelled' ? 'rejected' : newStatus;
    const allowedStatuses = new Set(['draft', 'sent', 'approved', 'rejected', 'expired']);
    if (!allowedStatuses.has(normalizedStatus)) {
      const err = new Error('Status do orçamento inválido.');
      err.code = 'invalid-argument';
      throw err;
    }

    const { id, ref: docRef, data } = await this.getQuoteDocument(scope, quoteIdentifier, 'edit');
    const now = new Date();
    const timestampFieldMap = {
      sent: 'sentAt',
      approved: 'approvedAt',
      rejected: 'rejectedAt',
      expired: 'expiredAt',
    };
    const extraTimestamp = timestampFieldMap[normalizedStatus] ? { [timestampFieldMap[normalizedStatus]]: now } : {};
    await docRef.update({
      status: normalizedStatus,
      updatedAt: now,
      ...extraTimestamp,
    });

    const quoteNumber = data.quoteNumber || `#ORC-${id.slice(-4)}`;
    return {
      id,
      quoteNumber,
      status: normalizedStatus,
      previousStatus: data.status,
      updatedAt: now.toISOString(),
      quote: {
        id,
        ...data,
        quoteNumber,
        status: normalizedStatus,
        ...extraTimestamp,
        updatedAt: now.toISOString(),
      },
    };
  }
}

const MAX_ORDER_ITEMS = 20;

function validateAndComputeQuoteMath(rawItems, rawDiscount = 0, rawDiscountType = 'percent', isExchange = false) {
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > MAX_ORDER_ITEMS) {
    const err = new Error(`O orçamento deve ter entre 1 e ${MAX_ORDER_ITEMS} itens.`);
    err.code = 'invalid-argument';
    throw err;
  }

  const items = rawItems.map((item) => {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const quantity = Number(item?.quantity);
    if (item?.isGift !== undefined && typeof item.isGift !== 'boolean') {
      const err = new Error('O campo isGift de um item deve ser verdadeiro ou falso.');
      err.code = 'invalid-argument';
      throw err;
    }
    const isGift = item?.isGift === true;
    const rawPrice = isGift
      ? (item?.unitPrice === undefined || item?.unitPrice === null ? 0 : Number(item.unitPrice))
      : Number(item?.unitPrice);
    if (isGift && (!Number.isFinite(rawPrice) || Math.round(rawPrice * 100) !== 0)) {
      const err = new Error('Itens marcados como brinde não podem ter valor monetário.');
      err.code = 'invalid-argument';
      throw err;
    }
    if (
      !name || name.length > 300
      || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000
      || !Number.isFinite(rawPrice) || rawPrice < 0 || rawPrice > 1000000
      || Math.abs(rawPrice * 100 - Math.round(rawPrice * 100)) > 0.001
    ) {
      const err = new Error('Revise os itens do orçamento: nome (até 300 caracteres), quantidade inteira (1 a 10000) e preço unitário válido em centavos são obrigatórios.');
      err.code = 'invalid-argument';
      throw err;
    }
    const unitPrice = isGift ? 0 : Math.round(rawPrice * 100) / 100;
    return {
      name,
      quantity,
      unitPrice,
      ...(isGift ? { isGift: true } : {}),
    };
  });

  if (
    !isExchange
    && items.some((item) => item.isGift === true)
    && !items.some((item) => !item.isGift && item.unitPrice > 0)
  ) {
    const err = new Error('Orçamentos com brinde devem ter pelo menos um item cobrado, exceto em permutas.');
    err.code = 'invalid-argument';
    throw err;
  }

  const discountVal = rawDiscount === null || rawDiscount === undefined ? 0 : Number(rawDiscount);
  const discountType = rawDiscountType === null || rawDiscountType === undefined ? 'percent' : String(rawDiscountType).trim();
  if (
    !Number.isFinite(discountVal) || discountVal < 0
    || Math.abs(discountVal * 100 - Math.round(discountVal * 100)) > 0.001
    || !['percent', 'fixed'].includes(discountType)
    || (discountType === 'percent' && discountVal > 100)
  ) {
    const err = new Error('Desconto inválido. Informe valor não negativo em centavos e tipo "fixed" ou "percent" (até 100%).');
    err.code = 'invalid-argument';
    throw err;
  }

  const subtotalCents = items.reduce((sum, item) => sum + Math.round(item.unitPrice * 100) * item.quantity, 0);
  const discountBasis = Math.round(discountVal * 100);
  const discountCents = discountType === 'percent'
    ? Math.round((subtotalCents * discountBasis) / 10000)
    : discountBasis;

  if (discountCents > subtotalCents) {
    const err = new Error('O desconto não pode ser maior que o subtotal do orçamento.');
    err.code = 'invalid-argument';
    throw err;
  }

  const totalCents = subtotalCents - discountCents;
  const normalizedDiscount = Math.round(discountVal * 100) / 100;
  return {
    items,
    subtotal: subtotalCents / 100,
    discount: normalizedDiscount > 0 ? normalizedDiscount : null,
    discountType: normalizedDiscount > 0 ? discountType : null,
    discountAmount: discountCents / 100,
    totalPrice: totalCents / 100,
  };
}

const DEFAULT_QUOTE_TAG_COLOR = '#6366f1';

function normalizeQuoteTags(rawTags) {
  if (!Array.isArray(rawTags)) return null;
  const normalized = [];
  for (const rawTag of rawTags) {
    if (typeof rawTag === 'string') {
      const name = rawTag.trim().slice(0, 50);
      if (name) {
        normalized.push({ name, color: DEFAULT_QUOTE_TAG_COLOR });
      }
    } else if (rawTag && typeof rawTag === 'object') {
      const name = String(rawTag.name || '').trim().slice(0, 50);
      if (name) {
        const color = typeof rawTag.color === 'string' && rawTag.color.trim()
          ? rawTag.color.trim()
          : DEFAULT_QUOTE_TAG_COLOR;
        normalized.push({ name, color });
      }
    }
    if (normalized.length >= 20) break;
  }
  return normalized.length > 0 ? normalized : null;
}

function buildQuoteDocumentPayload(scope, data, quoteNum, now = new Date()) {
  const isExchange = data.isExchange === true;
  const validStatuses = new Set(['draft', 'sent']);
  const initialStatus = validStatuses.has(data.status) ? data.status : 'draft';

  let items;
  let subtotal;
  let discount;
  let discountType;
  let discountAmount;
  let totalPrice;
  let productName;

  if (Array.isArray(data.items) && data.items.length > 0) {
    const math = validateAndComputeQuoteMath(
      data.items,
      data.discount ?? 0,
      data.discountType ?? 'percent',
      isExchange
    );
    if (data.totalPrice !== undefined && data.totalPrice !== null) {
      const providedTotal = Number(data.totalPrice);
      if (!Number.isFinite(providedTotal) || Math.abs(providedTotal - math.totalPrice) >= 0.005) {
        const err = new Error('O total informado não confere com os itens e o desconto.');
        err.code = 'invalid-argument';
        throw err;
      }
    }
    ({ items, subtotal, discount, discountType, discountAmount, totalPrice } = math);
    productName = items.map((i) => (i.quantity > 1 ? `${i.name} (${i.quantity}x)` : i.name)).join(', ').slice(0, 300);
  } else {
    const quantity = Math.max(1, Math.round(Number(data.quantity) || 1));
    const totalPriceCents = Math.max(0, Math.round(((Number(data.totalPrice) || 0) + Number.EPSILON) * 100));
    totalPrice = totalPriceCents / 100;
    const unitPriceCents = Math.ceil(totalPriceCents / quantity);
    const unitPrice = unitPriceCents / 100;
    const subtotalCents = quantity * unitPriceCents;
    subtotal = subtotalCents / 100;
    const roundingDiscountCents = subtotalCents - totalPriceCents;
    discountAmount = roundingDiscountCents / 100;
    discount = roundingDiscountCents > 0 ? discountAmount : null;
    discountType = roundingDiscountCents > 0 ? 'fixed' : null;
    productName = String(data.productName || 'Encomenda').trim();
    items = [{
      name: productName,
      quantity,
      unitPrice,
    }];
  }

  const cleanTags = normalizeQuoteTags(data.tags);

  return {
    quoteNumber: quoteNum,
    customerName: String(data.customerName || 'Cliente').trim(),
    customerPhone: String(data.customerPhone || '').trim(),
    customerId: data.customerId ? String(data.customerId).trim() : null,
    productName,
    items,
    subtotal,
    discount,
    discountType,
    discountAmount,
    deliveryFee: 0,
    totalPrice,
    depositPercentage: Number(data.depositPercentage) || 50,
    paymentCondition: data.paymentCondition ? String(data.paymentCondition).trim() : null,
    // Schema MCP aceita aliases pt-BR (cartao/dinheiro); persiste sempre o enum canônico.
    paymentMethod: normalizePaymentMethod(data.paymentMethod) || 'pix',
    deliveryDate: data.deliveryDate ? String(data.deliveryDate).trim() : null,
    deliveryType: data.deliveryType === 'pickup' || data.deliveryType === 'delivery' ? data.deliveryType : null,
    deliveryAddress: data.deliveryAddress ? String(data.deliveryAddress).trim() : null,
    isExchange,
    exchangeNotes: data.exchangeNotes ? String(data.exchangeNotes).trim() : null,
    tags: cleanTags,
    status: initialStatus,
    ...(initialStatus === 'sent' ? { sentAt: now } : {}),
    validUntil: data.validUntil ? String(data.validUntil).trim() : '',
    notes: data.notes ? String(data.notes).trim() : '',
    orderId: null,
    orderNumber: null,
    createdAt: now,
    updatedAt: now,
    userId: scope.uid || 'system',
  };
}

function assertQuoteEditable(quoteData) {
  const status = String(quoteData?.status || '').toLowerCase();
  if (status === 'approved' || quoteData?.orderId || quoteData?.convertedOrderId) {
    const err = new Error('Não é possível editar um orçamento que já foi aprovado ou convertido em pedido.');
    err.code = 'failed-precondition';
    throw err;
  }
  if (status === 'rejected' || status === 'cancelled') {
    const err = new Error('Não é possível editar um orçamento cancelado ou rejeitado.');
    err.code = 'failed-precondition';
    throw err;
  }
}

function buildQuoteUpdatePayload(existing, updates = {}, now = new Date()) {
  const nextIsExchange = updates.isExchange !== undefined ? Boolean(updates.isExchange) : Boolean(existing.isExchange);
  const mathTouched = updates.items !== undefined
    || updates.discount !== undefined
    || updates.discountType !== undefined
    || updates.isExchange !== undefined
    || updates.totalPrice !== undefined;

  const payload = { updatedAt: now };

  if (updates.customerName !== undefined) {
    const cleanName = String(updates.customerName || '').trim();
    if (!cleanName || cleanName.length > 200) {
      const err = new Error('Nome do cliente inválido (1 a 200 caracteres).');
      err.code = 'invalid-argument';
      throw err;
    }
    payload.customerName = cleanName;
  }
  if (updates.customerPhone !== undefined) {
    payload.customerPhone = updates.customerPhone === null ? '' : String(updates.customerPhone).trim();
  }
  if (updates.customerId !== undefined) {
    payload.customerId = updates.customerId ? String(updates.customerId).trim() : null;
  }
  if (updates.deliveryDate !== undefined) {
    payload.deliveryDate = updates.deliveryDate ? String(updates.deliveryDate).trim() : null;
  }
  if (updates.deliveryType !== undefined) {
    if (updates.deliveryType !== null && updates.deliveryType !== 'pickup' && updates.deliveryType !== 'delivery') {
      const err = new Error('Tipo de entrega inválido. Use "pickup" ou "delivery".');
      err.code = 'invalid-argument';
      throw err;
    }
    payload.deliveryType = updates.deliveryType;
  }
  if (updates.deliveryAddress !== undefined) {
    payload.deliveryAddress = updates.deliveryAddress ? String(updates.deliveryAddress).trim() : null;
  }
  if (updates.paymentCondition !== undefined) {
    payload.paymentCondition = updates.paymentCondition ? String(updates.paymentCondition).trim() : null;
  }
  if (updates.isExchange !== undefined) {
    payload.isExchange = nextIsExchange;
  }
  if (updates.exchangeNotes !== undefined) {
    payload.exchangeNotes = updates.exchangeNotes ? String(updates.exchangeNotes).trim() : null;
  }
  if (updates.tags !== undefined) {
    payload.tags = normalizeQuoteTags(updates.tags);
  }
  if (updates.validUntil !== undefined) {
    payload.validUntil = updates.validUntil ? String(updates.validUntil).trim() : null;
  }
  if (updates.notes !== undefined) {
    payload.notes = updates.notes ? String(updates.notes).trim() : '';
  }

  if (mathTouched) {
    const targetItems = updates.items !== undefined ? updates.items : (Array.isArray(existing.items) ? existing.items : []);
    const targetDiscount = updates.discount !== undefined ? (updates.discount ?? 0) : (existing.discount ?? 0);
    const targetDiscountType = updates.discountType !== undefined
      ? (updates.discountType ?? 'percent')
      : (existing.discountType ?? 'percent');

    const math = validateAndComputeQuoteMath(targetItems, targetDiscount, targetDiscountType, nextIsExchange);
    if (updates.totalPrice !== undefined && updates.totalPrice !== null) {
      const providedTotal = Number(updates.totalPrice);
      if (!Number.isFinite(providedTotal) || Math.abs(providedTotal - math.totalPrice) >= 0.005) {
        const err = new Error('O total informado não confere com os itens e o desconto.');
        err.code = 'invalid-argument';
        throw err;
      }
    }
    payload.items = math.items;
    payload.subtotal = math.subtotal;
    payload.discount = math.discount;
    payload.discountType = math.discountType;
    payload.discountAmount = math.discountAmount;
    payload.totalPrice = math.totalPrice;
    payload.productName = math.items.map((i) => (i.quantity > 1 ? `${i.name} (${i.quantity}x)` : i.name)).join(', ').slice(0, 300);
  }

  return payload;
}

module.exports = {
  AiDataRepositories,
  sanitizeOrderForAi,
  sanitizeCustomerForAi,
  normalizeTimestamp,
  validateAndComputeQuoteMath,
  MAX_ORDER_ITEMS,
  normalizeQuoteTags,
  buildQuoteDocumentPayload,
  assertQuoteEditable,
  buildQuoteUpdatePayload,
};
