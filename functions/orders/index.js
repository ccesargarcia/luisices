/**
 * Módulo de Pedidos e Catálogo Público (Cloud Functions v2).
 */

const moduleInitializationStartedAt = process.hrtime.bigint();
const { Timestamp, FieldValue, FieldPath, getFirestore } = require('firebase-admin/firestore');
const { HttpsError } = require('../common/runtimeCompat');
let onCall;
try {
  ({ onCall } = require('../common/sentryFunctions'));
} catch {
  onCall = (_opts, handler) => handler;
}
let withFirstInvocationSpan;
try {
  ({ withFirstInvocationSpan } = require('../common/sentry'));
} catch {
  withFirstInvocationSpan = (_name, handler) => handler;
}
const crypto = require('crypto');
const getPublicCatalogOrderLimiter = () => require('../common/rateLimiters').publicCatalogOrderLimiter;
const { getTrustedClientIp } = require('../originProtection');

function canonicalStringify(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((entry) => canonicalStringify(entry ?? null)).join(',') + ']';
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalStringify(value[key])).join(',') + '}';
}

function computePayloadHash(data) {
  return crypto.createHash('sha256').update(canonicalStringify(data)).digest('hex');
}

const COMPLEX_ORDER_UPDATE_FIELDS = new Set([
  'customerName', 'customerPhone', 'customerId', 'productName', 'quantity', 'price',
  'items', 'unitPrice', 'pricingMode', 'status', 'deliveryDate', 'notes', 'tags',
  'payment', 'isExchange', 'exchangeNotes', 'exchangeItems', 'cardColor',
]);
const PAYMENT_METHODS = new Set(['pix', 'cash', 'credit', 'debit', 'transfer']);
const MAX_EMBEDDED_PAYMENT_HISTORY = 50;

/**
 * Compacta o histórico embutido para não ultrapassar MAX_EMBEDDED_PAYMENT_HISTORY entradas,
 * consolidando os eventos mais antigos por forma de pagamento. Isso preserva a exatidão
 * dos relatórios e métricas que leem payment.history sem inflar o tamanho do documento Firestore.
 */
function compressPaymentHistory(history, maxEntries = MAX_EMBEDDED_PAYMENT_HISTORY) {
  if (!Array.isArray(history) || history.length <= maxEntries) return history;

  const maxRecent = Math.max(1, maxEntries - PAYMENT_METHODS.size);
  const overflowCount = Math.max(0, history.length - maxRecent);
  const overflowEntries = history.slice(0, overflowCount);
  const recentEntries = history.slice(overflowCount);

  const methodTotals = new Map();
  const oldestDate = overflowEntries[0]?.date || new Date().toISOString();

  for (const entry of overflowEntries) {
    const amount = Number(entry?.amount);
    if (!Number.isFinite(amount)) continue;
    const method = PAYMENT_METHODS.has(entry?.method) ? entry.method : 'pix';
    const current = methodTotals.get(method) || { totalCents: 0, count: 0 };
    // Preserva contagens já consolidadas (inclusive quando o saldo for 0 por estorno) e conta 1 para novos pagamentos positivos
    const hasExplicitCount = Number(entry?.count) > 0;
    const entryCount = hasExplicitCount
      ? Number(entry.count)
      : (amount > 0 ? 1 : 0);
    methodTotals.set(method, {
      totalCents: current.totalCents + Math.round(amount * 100),
      count: current.count + entryCount,
    });
  }

  const consolidated = [];
  for (const [method, data] of methodTotals) {
    if (data.totalCents <= 0 && data.count === 0) continue;
    consolidated.push({
      amount: Math.max(0, data.totalCents) / 100,
      count: data.count,
      date: oldestDate,
      method,
      notes: `Consolidação de pagamentos anteriores (${method})`,
    });
  }

  return [...consolidated, ...recentEntries];
}

/**
 * Mantém o histórico financeiro anterior e cria ajustes de redução no servidor.
 * O cliente pode enviar a estrutura completa de payment, mas nunca é a fonte
 * confiável para adicionar, remover ou reescrever eventos do histórico.
 * O histórico embutido no documento é limitado a MAX_EMBEDDED_PAYMENT_HISTORY
 * eventos mais recentes para manter o documento leve; a subcoleção paymentEvents
 * preserva a trilha completa de auditoria de forma ilimitada.
 */
function buildAuthoritativePaymentHistory(previousPayment, nextPayment, now) {
  const previous = previousPayment && typeof previousPayment === 'object' ? previousPayment : {};
  const history = Array.isArray(previous.history) ? previous.history.map((entry) => ({ ...entry })) : [];
  const previousPaid = Number.isFinite(previous.paidAmount) ? Math.max(0, previous.paidAmount) : 0;
  const previousMethod = PAYMENT_METHODS.has(previous.method)
    ? previous.method
    : (PAYMENT_METHODS.has(nextPayment.method) ? nextPayment.method : 'pix');
  const incomingMethod = PAYMENT_METHODS.has(nextPayment.method)
    ? nextPayment.method
    : (PAYMENT_METHODS.has(previous.method) ? previous.method : 'pix');

  if (history.length === 0 && previousPaid > 0) {
    history.push({
      amount: previousPaid,
      date: typeof previous.paymentDate === 'string' ? previous.paymentDate : now,
      method: previousMethod,
      notes: 'Pagamento inicial registrado',
    });
  }

  const historyTotalCents = history.reduce((total, entry) => {
    const amount = Number(entry?.amount);
    return total + (Number.isFinite(amount) ? Math.round(amount * 100) : 0);
  }, 0);
  const baselineCents = Number.isFinite(previous.paidAmount) ? Math.round(previousPaid * 100) : historyTotalCents;
  let amountToReduceCents = baselineCents - Math.round(nextPayment.paidAmount * 100);
  const appendedEntries = [];
  if (amountToReduceCents < 0) {
    const amount = -amountToReduceCents / 100;
    const entry = {
      amount,
      date: now,
      method: incomingMethod,
      notes: `Pagamento registrado na atualização do pedido. Forma ${incomingMethod}: R$ ${amount.toFixed(2)}.`,
    };
    history.push(entry);
    appendedEntries.push(entry);
    const finalHistory = compressPaymentHistory(history, MAX_EMBEDDED_PAYMENT_HISTORY);
    return { history: finalHistory, appendedEntries };
  }
  if (amountToReduceCents === 0) {
    const finalHistory = compressPaymentHistory(history, MAX_EMBEDDED_PAYMENT_HISTORY);
    return { history: finalHistory.length ? finalHistory : null, appendedEntries };
  }

  const reductions = new Map();
  for (let index = history.length - 1; index >= 0 && amountToReduceCents > 0; index -= 1) {
    const amount = Number(history[index]?.amount);
    const positiveCents = Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100)) : 0;
    if (positiveCents === 0) continue;
    const reductionCents = Math.min(positiveCents, amountToReduceCents);
    const method = PAYMENT_METHODS.has(history[index]?.method) ? history[index].method : previousMethod;
    reductions.set(method, (reductions.get(method) || 0) + reductionCents);
    amountToReduceCents -= reductionCents;
  }
  if (amountToReduceCents > 0) {
    reductions.set(previousMethod, (reductions.get(previousMethod) || 0) + amountToReduceCents);
  }

  for (const [method, reductionCents] of reductions) {
    const reduction = reductionCents / 100;
    const entry = {
      amount: -reduction,
      date: now,
      method,
      notes: `Ajuste automático após alteração do total do pedido. Forma ${method}: R$ ${reduction.toFixed(2)}.`,
    };
    history.push(entry);
    appendedEntries.push(entry);
  }
  const finalHistory = compressPaymentHistory(history, MAX_EMBEDDED_PAYMENT_HISTORY);
  return { history: finalHistory, appendedEntries };
}

function normalizeComplexOrderPayment(paymentUpdate, previousPayment, price, isExchange, now) {
  if (!paymentUpdate || typeof paymentUpdate !== 'object' || Array.isArray(paymentUpdate)) {
    throw new HttpsError('invalid-argument', 'Dados do pagamento inválidos.');
  }
  const allowedFields = new Set(['status', 'method', 'totalAmount', 'paidAmount', 'remainingAmount', 'paymentDate', 'notes', 'history']);
  if (Object.keys(paymentUpdate).some((key) => !allowedFields.has(key))) {
    throw new HttpsError('invalid-argument', 'O pagamento contém campos não permitidos.');
  }
  const existing = previousPayment && typeof previousPayment === 'object' ? previousPayment : {};
  const totalAmount = isExchange ? 0 : price;
  const requestedPaid = paymentUpdate.paidAmount ?? existing.paidAmount ?? 0;
  if (typeof requestedPaid !== 'number' || !Number.isFinite(requestedPaid) || requestedPaid < 0) {
    throw new HttpsError('invalid-argument', 'Valor pago inválido.');
  }
  if (requestedPaid > totalAmount) {
    throw new HttpsError('invalid-argument', 'O valor pago não pode exceder o total do pedido.');
  }
  const paidAmount = requestedPaid;
  const status = paidAmount === totalAmount ? 'paid' : paidAmount > 0 ? 'partial' : 'pending';
  const method = Object.prototype.hasOwnProperty.call(paymentUpdate, 'method')
    ? paymentUpdate.method
    : (existing.method ?? null);
  const paymentDate = paidAmount === 0 ? null
    : (paymentUpdate.paymentDate ?? existing.paymentDate ?? now);
  const notes = Object.prototype.hasOwnProperty.call(paymentUpdate, 'notes')
    ? paymentUpdate.notes
    : (existing.notes ?? null);
  return {
    status,
    method,
    totalAmount,
    paidAmount,
    remainingAmount: Math.round((totalAmount - paidAmount) * 100) / 100,
    paymentDate,
    notes,
    // Never accept client history. The server rebuilds it from the stored order.
    history: null,
  };
}

function assertComplexOrderItems(items, quantity, price, options = {}) {
  const { MAX_ORDER_ITEMS } = getQuoteRepositories();
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ORDER_ITEMS) {
    throw new HttpsError('invalid-argument', `O pedido deve ter de 1 a ${MAX_ORDER_ITEMS} itens.`);
  }
  let itemQuantity = 0;
  let totalItemsCents = 0;
  const normalizedItems = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some((key) => !['id', 'name', 'quantity', 'unitPrice', 'price', 'isGift'].includes(key))
      || (item.id !== undefined && (typeof item.id !== 'string' || item.id.length > 100))
      || (item.isGift !== undefined && typeof item.isGift !== 'boolean')
      || typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 300
      || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000
      || typeof item.unitPrice !== 'number' || !Number.isFinite(item.unitPrice)
      || item.unitPrice < 0 || item.unitPrice > 1000000) {
      throw new HttpsError('invalid-argument', 'Um ou mais itens do pedido são inválidos.');
    }
    const unitPriceCents = Math.round(item.unitPrice * 100);
    if (Math.abs(item.unitPrice * 100 - unitPriceCents) > 0.001) {
      throw new HttpsError('invalid-argument', 'O preço unitário deve usar centavos inteiros.');
    }
    let lineTotalCents = item.quantity * unitPriceCents;
    if (item.price !== undefined) {
      if (typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price < 0
        || item.price > 1000000
        || Math.abs(item.price * 100 - Math.round(item.price * 100)) > 0.001) {
        throw new HttpsError('invalid-argument', 'O subtotal de um item deve ser um valor monetário válido em centavos.');
      }
      lineTotalCents = Math.round(item.price * 100);
      const roundedUnitPriceCents = Math.round(lineTotalCents / item.quantity);
      if (unitPriceCents !== roundedUnitPriceCents) {
        throw new HttpsError('invalid-argument', 'O preço unitário deve corresponder ao subtotal do item, arredondado para centavos.');
      }
    }
    if (item.isGift === true && (unitPriceCents !== 0 || lineTotalCents !== 0)) {
      throw new HttpsError('invalid-argument', 'Itens marcados como brinde não podem ter valor monetário.');
    }
    itemQuantity += item.quantity;
    totalItemsCents += lineTotalCents;
    const itemWithoutTransient = Object.fromEntries(
      Object.entries(item).filter(([key]) => key !== 'id' && key !== 'isGift'),
    );
    normalizedItems.push({
      ...itemWithoutTransient,
      name: item.name.trim(),
      unitPrice: unitPriceCents / 100,
      price: lineTotalCents / 100,
      ...(item.isGift === true ? { isGift: true } : {}),
    });
  }
  if (
    options.allowAllGifts !== true
    && normalizedItems.some((item) => item.isGift === true)
    && !normalizedItems.some((item) => !item.isGift && item.unitPrice > 0)
  ) {
    throw new HttpsError('invalid-argument', 'Pedidos com brinde devem ter pelo menos um item cobrado.');
  }
  if (!Number.isSafeInteger(quantity) || quantity !== itemQuantity
    || typeof price !== 'number' || !Number.isFinite(price)
    || Math.abs(price * 100 - totalItemsCents) > 5) {
    throw new HttpsError('invalid-argument', 'A quantidade e o total do pedido devem corresponder à soma dos itens.');
  }
  return normalizedItems;
}

function hasOrderPermission(profile, action) {
  const permission = profile.permissions?.orders;
  return permission === true || permission?.[action] === true;
}

function hasModulePermission(profile, module, action) {
  const permission = profile.permissions?.[module];
  return permission === true || permission?.[action] === true;
}

function canConvertCatalogOrder(profile) {
  return profile.role === 'admin' || profile.permissions?.store === true;
}

function canConvertQuote(profile, quote, uid) {
  return profile.role === 'admin'
    || (typeof quote.userId === 'string'
      && (quote.userId === uid || profile.role === 'funcionario')
      && hasModulePermission(profile, 'quotes', 'edit'));
}

function buildQuoteConversionProjection(quote, suggestedCustomerId) {
  const quoteItems = Array.isArray(quote.items) ? quote.items : [];
  const { MAX_ORDER_ITEMS } = getQuoteRepositories();
  if (quoteItems.length < 1 || quoteItems.length > MAX_ORDER_ITEMS) {
    throw new HttpsError('failed-precondition', 'O orçamento não possui uma lista de itens válida. Atualize-o antes de converter.');
  }
  const lineCents = quoteItems.map((item) => Math.round(Number(item.unitPrice) * Number(item.quantity) * 100));
  const subtotalCents = lineCents.reduce((sum, value) => sum + value, 0);
  const totalCents = Math.round(Number(quote.totalPrice) * 100);
  if (!Number.isSafeInteger(totalCents) || totalCents < 0 || totalCents > subtotalCents) {
    throw new HttpsError('failed-precondition', 'Os valores do orçamento estão inconsistentes e não podem ser convertidos.');
  }
  const allocated = [...lineCents];
  if (subtotalCents > 0 && totalCents !== subtotalCents) {
    const shares = lineCents.map((cents, index) => ({
      index,
      cents: Number((BigInt(cents) * BigInt(totalCents)) / BigInt(subtotalCents)),
      remainder: (BigInt(cents) * BigInt(totalCents)) % BigInt(subtotalCents),
    }));
    shares.forEach((share) => { allocated[share.index] = share.cents; });
    let remaining = totalCents - allocated.reduce((sum, value) => sum + value, 0);
    shares.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : (a.remainder > b.remainder ? -1 : 1));
    for (let i = 0; i < remaining; i += 1) allocated[shares[i].index] += 1;
  }
  const items = quoteItems.map((item, index) => ({
    name: String(item.name).trim(),
    quantity: item.quantity,
    unitPrice: allocated[index] / 100 / item.quantity,
    price: allocated[index] / 100,
  }));
  const quantity = quoteItems.reduce((sum, item) => sum + item.quantity, 0);
  const projection = {
    customerName: String(quote.customerName || '').trim(),
    customerPhone: String(quote.customerPhone || '').trim(),
    customerId: quote.customerId || quote.convertedCustomerId || suggestedCustomerId || null,
    productName: quoteItems.map((item) => item.quantity > 1 ? `${item.name} (${item.quantity}x)` : item.name).join(', '),
    quantity,
    price: totalCents / 100,
    items,
    pricingMode: items.length === 1 ? 'unit' : 'items',
    unitPrice: items.length === 1 ? items[0].unitPrice : null,
    status: 'pending',
    deliveryDate: quote.deliveryDate,
    notes: [`Gerado do orçamento ${quote.quoteNumber}`, ...(quote.notes ? [quote.notes] : [])].join('\n'),
    tags: quote.tags ?? null,
    cardColor: quote.cardColor ?? null,
    isExchange: quote.isExchange === true,
    exchangeNotes: quote.exchangeNotes ?? null,
  };
  return projection;
}

function normalizeQuoteProjectionForCallable(projection) {
  const items = projection.items.map((item) => {
    const unitPrice = Math.round(item.unitPrice * 100) / 100;
    return {
      ...item,
      unitPrice,
      // The rounded unit price is display/transport data. Keep the exact line
      // subtotal allocated by the server so discounted items remain verifiable.
      price: item.price,
    };
  });
  return {
    ...projection,
    items,
    // Unlike item.unitPrice, this top-level field is passed through by
    // FirebaseOrderService.createOrder without sanitizeOrderItems rounding it.
    unitPrice: projection.unitPrice,
  };
}

function assertQuoteProjectionMatches(submitted, projection) {
  const callableProjection = normalizeQuoteProjectionForCallable(projection);
  const fields = ['customerName', 'customerPhone', 'productName', 'quantity', 'price', 'items', 'pricingMode',
    'unitPrice', 'status', 'deliveryDate', 'notes', 'tags', 'cardColor', 'isExchange', 'exchangeNotes'];
  const mismatch = fields.some((field) => {
    const incoming = field === 'isExchange' ? submitted[field] === true : (submitted[field] ?? null);
    return canonicalStringify(incoming) !== canonicalStringify(callableProjection[field] ?? null);
  });
  if (mismatch) {
    throw new HttpsError('failed-precondition', 'O orçamento mudou desde que foi aberto. Atualize e revise os dados antes de aprovar.', {
      operationState: 'not-applied', reason: 'quote-changed',
    });
  }
}

function assertComplexOrderData(next, isExchange, options = {}) {
  const validateExchangeItemStatus = options.validateExchangeItemStatus !== false;
  if (typeof next.price !== 'number' || !Number.isFinite(next.price) || next.price < 0 || next.price > 1000000
    || !Number.isSafeInteger(next.quantity) || next.quantity < 1 || next.quantity > 10000) {
    throw new HttpsError('invalid-argument', 'Preço ou quantidade do pedido inválidos.');
  }
  if (next.payment != null) {
    const payment = next.payment;
    const paid = payment.paidAmount ?? 0;
    const remaining = payment.remainingAmount ?? next.price - paid;
    const paymentTotal = isExchange === true ? 0 : next.price;
    if (payment.totalAmount !== paymentTotal || typeof paid !== 'number' || !Number.isFinite(paid)
      || paid < 0 || paid > paymentTotal || typeof remaining !== 'number'
      || Math.abs(remaining - (paymentTotal - paid)) > 0.005
      || !(['paid', 'partial', 'pending'].includes(payment.status))
      || (payment.status === 'paid' && paid !== paymentTotal)
      || (payment.status === 'partial' && !(paymentTotal > 0 && paid > 0 && paid < paymentTotal))
      || (payment.status === 'pending' && paid !== 0)) {
      throw new HttpsError('invalid-argument', 'Os valores de pagamento não correspondem ao pedido.');
    }
    if (Object.keys(payment).some((key) => !['status', 'method', 'totalAmount', 'paidAmount', 'remainingAmount', 'paymentDate', 'notes', 'history'].includes(key))) {
      throw new HttpsError('invalid-argument', 'O pagamento contém campos não permitidos.');
    }
    if (payment.method != null && !PAYMENT_METHODS.has(payment.method)) {
      throw new HttpsError('invalid-argument', 'Forma de pagamento inválida.');
    }
    if (payment.paymentDate != null && (typeof payment.paymentDate !== 'string'
      || payment.paymentDate.length > 64 || Number.isNaN(Date.parse(payment.paymentDate)))) {
      throw new HttpsError('invalid-argument', 'Data do pagamento inválida.');
    }
    if (payment.notes != null && (typeof payment.notes !== 'string' || payment.notes.length > 1000)) {
      throw new HttpsError('invalid-argument', 'Observações do pagamento inválidas.');
    }
    if (payment.history != null && (!Array.isArray(payment.history) || payment.history.length > 100
      || payment.history.some((entry) => !entry || typeof entry.amount !== 'number'
        || !Number.isFinite(entry.amount) || Math.abs(entry.amount) > 1000000
        || Math.abs(entry.amount * 100 - Math.round(entry.amount * 100)) > 0.001
        || typeof entry.date !== 'string' || entry.date.length > 64 || Number.isNaN(Date.parse(entry.date))
        || !PAYMENT_METHODS.has(entry.method)
        || Object.keys(entry).some((key) => !['amount', 'date', 'method', 'notes', 'count'].includes(key))
        || (entry.count != null && (!Number.isInteger(entry.count) || entry.count < 1 || entry.count > 100000))
        || (entry.notes != null && (typeof entry.notes !== 'string' || entry.notes.length > 1000))))) {
      throw new HttpsError('invalid-argument', 'Histórico de pagamento inválido.');
    }
  }
  if (next.status != null && !['pending', 'in-progress', 'completed', 'cancelled'].includes(next.status)) {
    throw new HttpsError('invalid-argument', 'Status do pedido inválido.');
  }
  if (next.customerName != null && (typeof next.customerName !== 'string' || !next.customerName.trim() || next.customerName.length > 200)) {
    throw new HttpsError('invalid-argument', 'Nome do cliente inválido.');
  }
  if (next.productName != null && (typeof next.productName !== 'string' || !next.productName.trim() || next.productName.length > 300)) {
    throw new HttpsError('invalid-argument', 'Nome dos produtos inválido.');
  }
  if (next.customerPhone != null && (typeof next.customerPhone !== 'string' || next.customerPhone.length > 50)) {
    throw new HttpsError('invalid-argument', 'Telefone do cliente inválido.');
  }
  if (next.notes != null && (typeof next.notes !== 'string' || next.notes.length > 1000)) {
    throw new HttpsError('invalid-argument', 'Observações inválidas.');
  }
  if (next.tags != null && (!Array.isArray(next.tags) || next.tags.length > 20
    || next.tags.some((tag) => !tag || typeof tag.name !== 'string' || !tag.name.trim()
      || Object.keys(tag).length !== 2 || !('name' in tag) || !('color' in tag)
      || tag.name !== tag.name.trim() || tag.name.includes('\0') || tag.name.length > 80
      || typeof tag.color !== 'string' || tag.color.includes('\0')
      || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(tag.color)))) {
    throw new HttpsError('invalid-argument', 'As etiquetas do pedido são inválidas.');
  }
  if (next.deliveryDate != null && (typeof next.deliveryDate !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(next.deliveryDate)
    || Number.isNaN(Date.parse(`${next.deliveryDate}T00:00:00Z`))
    || new Date(`${next.deliveryDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== next.deliveryDate)) {
    throw new HttpsError('invalid-argument', 'Data de entrega inválida.');
  }
  if (next.customerId != null && (typeof next.customerId !== 'string'
    || !/^[A-Za-z0-9_-]{1,128}$/.test(next.customerId))) {
    throw new HttpsError('invalid-argument', 'Cliente vinculado inválido.');
  }
  if (next.pricingMode != null && !['unit', 'total', 'items'].includes(next.pricingMode)) {
    throw new HttpsError('invalid-argument', 'Tipo de preço inválido.');
  }
  if (next.unitPrice != null && (typeof next.unitPrice !== 'number' || !Number.isFinite(next.unitPrice)
    || next.unitPrice < 0 || next.unitPrice > 1000000)) {
    throw new HttpsError('invalid-argument', 'Preço unitário inválido.');
  }
  if (next.isExchange != null && typeof next.isExchange !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Indicador de permuta inválido.');
  }
  if (next.exchangeNotes != null && (typeof next.exchangeNotes !== 'string' || next.exchangeNotes.length > 1000)) {
    throw new HttpsError('invalid-argument', 'Observações da permuta inválidas.');
  }
  const { MAX_ORDER_ITEMS } = getQuoteRepositories();
  if (next.exchangeItems != null && (!Array.isArray(next.exchangeItems) || next.exchangeItems.length > MAX_ORDER_ITEMS
    || next.exchangeItems.some((item) => !item || typeof item.name !== 'string' || !item.name.trim()
      || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000
      || (item.value != null && (typeof item.value !== 'number' || !Number.isFinite(item.value)
        || item.value < 0 || item.value > 1000000))
      || (validateExchangeItemStatus && item.status !== undefined && item.status !== 'promised' && item.status !== 'received')))) {
    throw new HttpsError('invalid-argument', 'Itens recebidos na permuta são inválidos.');
  }
  if (next.cardColor != null && (typeof next.cardColor !== 'string' || next.cardColor.length > 50)) {
    throw new HttpsError('invalid-argument', 'Cor do pedido inválida.');
  }
  return next;
}

function validateComplexOrderUpdate(updates, order, uid, profile) {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw new HttpsError('invalid-argument', 'Dados da edição inválidos.');
  }
  const keys = Object.keys(updates);
  if (!keys.length || keys.some((key) => !COMPLEX_ORDER_UPDATE_FIELDS.has(key))) {
    throw new HttpsError('invalid-argument', 'A edição contém campos não permitidos.');
  }
  const admin = profile.role === 'admin';
  const owner = order.userId === uid;
  const assignedEmployee = profile.role === 'funcionario' && order.assignedTo === uid;
  if (profile.active === false || (!admin && !(owner || assignedEmployee))
    || (!admin && !hasOrderPermission(profile, 'edit'))) {
    throw new HttpsError('permission-denied', 'Você não tem permissão para editar este pedido.');
  }

  const next = { ...order, ...updates };
  const changesItemTotals = ['items', 'price', 'quantity', 'pricingMode', 'unitPrice']
    .some((key) => Object.prototype.hasOwnProperty.call(updates, key));
  if (changesItemTotals && Array.isArray(next.items)) {
    next.items = assertComplexOrderItems(next.items, next.quantity, next.price, { allowAllGifts: next.isExchange === true });
  } else if (changesItemTotals && updates.items === null && Array.isArray(order.items)) {
    throw new HttpsError('invalid-argument', 'Não é permitido remover os itens estruturados do pedido.');
  }
  const writesExchangeItems = Object.prototype.hasOwnProperty.call(updates, 'exchangeItems');
  return assertComplexOrderData(next, next.isExchange, {
    validateExchangeItemStatus: writesExchangeItems,
  });
}

/**
 * Edição de pedidos com 5–20 itens: valida fora das regras CEL e espelha o
 * ledger atomicamente. A Function repete a autorização e valida a versão para
 * não confiar nos dados ou permissões verificados pelo frontend. Mantenha esta
 * exportação nos alvos seletivos de pedidos em deploy-dev.yml.
 */
async function handleUpdateComplexOrder(request, firestore = getFirestore()) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre na sua conta para editar pedidos.');
  const { orderId, expectedVersion, updates, operationId, archive, productionStep } = request.data || {};
  if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orderId)
    || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new HttpsError('invalid-argument', 'Pedido ou versão inválidos.');
  }
  if (operationId !== undefined && operationId !== null) {
    if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)) {
      throw new HttpsError('invalid-argument', 'Identificador de operação inválido.');
    }
  }
  if (archive !== undefined && typeof archive !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Comando de arquivamento inválido.');
  }
  if (productionStep !== undefined) {
    const allowedSteps = ['design', 'approval', 'printing', 'cutting', 'assembly', 'quality-check', 'packaging'];
    if (!productionStep || typeof productionStep !== 'object' || Array.isArray(productionStep)
      || Object.keys(productionStep).some((key) => !['step', 'completed', 'notes'].includes(key))
      || !allowedSteps.includes(productionStep.step)
      || typeof productionStep.completed !== 'boolean'
      || (productionStep.notes !== undefined && (typeof productionStep.notes !== 'string' || productionStep.notes.length > 1000))) {
      throw new HttpsError('invalid-argument', 'Atualização da etapa de produção inválida.');
    }
  }
  if (typeof updates?.customerId === 'string' && !/^[A-Za-z0-9_-]{1,128}$/.test(updates.customerId)) {
    throw new HttpsError('invalid-argument', 'Cliente vinculado inválido.');
  }
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)
    || (!Object.keys(updates).length && productionStep === undefined)
    || Object.keys(updates).some((key) => !COMPLEX_ORDER_UPDATE_FIELDS.has(key))) {
    throw new HttpsError('invalid-argument', 'A edição contém campos não permitidos.');
  }
  // Hash the command, never its effects on the current order or server-generated dates.
  // Otherwise a retry after another edit can no longer match its original receipt.
  const updatePayloadHash = computePayloadHash({
    expectedVersion,
    updates,
    ...(archive !== undefined ? { archive } : {}),
    ...(productionStep !== undefined ? { productionStep } : {}),
  });
  const db = firestore;
  const orderRef = db.doc(`orders/${orderId}`);
  const saleRef = db.doc(`salesLedger/${orderId}`);
  const profileRef = db.doc(`userProfiles/${uid}`);
  return db.runTransaction(async (transaction) => {
    const receiptRef = operationId ? db.doc(`orders/${orderId}/operationReceipts/${operationId}`) : null;
    const requestedCustomerRef = typeof updates?.customerId === 'string'
      ? db.doc(`customers/${updates.customerId}`)
      : null;
    const [orderSnap, saleSnap, profileSnap, requestedCustomerSnap, receiptSnap] = await Promise.all([
      transaction.get(orderRef), transaction.get(saleRef), transaction.get(profileRef),
      requestedCustomerRef ? transaction.get(requestedCustomerRef) : null,
      receiptRef ? transaction.get(receiptRef) : null,
    ]);
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Pedido não encontrado.');
    if (!profileSnap.exists) throw new HttpsError('permission-denied', 'Perfil de usuário não encontrado.');
    const order = orderSnap.data() || {};
    const profile = profileSnap.data() || {};
    if (profile.tokensValidAfterTime != null
      && (!Number.isFinite(request.auth.token.auth_time) || request.auth.token.auth_time <= profile.tokensValidAfterTime)) {
      throw new HttpsError('unauthenticated', 'Sua sessão expirou. Entre novamente.');
    }
    const admin = profile.role === 'admin';
    const owner = order.userId === uid;
    const assignedEmployee = profile.role === 'funcionario' && order.assignedTo === uid;
    if (profile.active === false || (!admin && !(owner || assignedEmployee))
      || (!admin && !hasOrderPermission(profile, 'edit'))) {
      throw new HttpsError('permission-denied', 'Você não tem permissão para editar este pedido.');
    }
    const currentVersion = order.version === undefined ? 1 : order.version;
    // Authorization above applies to every replay, including administrators.
    if (receiptSnap?.exists) {
      const receipt = receiptSnap.data() || {};
      if (receipt.userId !== uid || receipt.orderId !== orderId) {
        throw new HttpsError('permission-denied', 'Identificador de operação pertence a outro usuário ou pedido.');
      }
      if (receipt.hashVersion !== 2 || receipt.payloadHash !== updatePayloadHash) {
        throw new HttpsError('failed-precondition', 'Este identificador de operação já foi utilizado com alterações diferentes.');
      }
      return { success: true, orderId, version: receipt.version, alreadyApplied: true };
    }
    if (!Number.isSafeInteger(currentVersion) || currentVersion !== expectedVersion) {
      throw new HttpsError('failed-precondition', 'O pedido foi alterado. Atualize a tela e tente novamente.', {
        operationState: 'not-applied', orderId, operationId: operationId ?? null,
      });
    }
    const normalizedUpdates = { ...updates };
    const now = new Date().toISOString();
    let productionWorkflowUpdate = null;
    if (productionStep !== undefined) {
      const defaultWorkflow = {
        currentStep: 'design',
        steps: {
          design: { completed: false },
          approval: { completed: false },
          printing: { completed: false },
          cutting: { completed: false },
          assembly: { completed: false },
          'quality-check': { completed: false },
          packaging: { completed: false },
        },
        startedAt: now,
      };
      const currentWorkflow = order.productionWorkflow && typeof order.productionWorkflow === 'object'
        ? order.productionWorkflow
        : defaultWorkflow;
      const steps = Object.fromEntries(Object.entries(defaultWorkflow.steps).map(([stepName, initialStep]) => [
        stepName,
        { ...initialStep, ...(currentWorkflow.steps?.[stepName] || {}) },
      ]));
      const stepUpdate = { completed: productionStep.completed };
      if (productionStep.completed) {
        stepUpdate.completedAt = now;
        stepUpdate.completedBy = profile.displayName || request.auth.token.name || request.auth.token.email || uid;
      }
      const normalizedNotes = typeof productionStep.notes === 'string' ? productionStep.notes.trim() : '';
      if (normalizedNotes) stepUpdate.notes = normalizedNotes;
      steps[productionStep.step] = { ...steps[productionStep.step], ...stepUpdate };

      const stepOrder = Object.keys(defaultWorkflow.steps);
      const nextIncompleteStep = stepOrder.find((stepName) => !steps[stepName].completed);
      const allCompleted = stepOrder.every((stepName) => steps[stepName].completed);
      productionWorkflowUpdate = {
        ...currentWorkflow,
        currentStep: nextIncompleteStep || currentWorkflow.currentStep || 'design',
        steps,
      };
      if (allCompleted) normalizedUpdates.status = 'completed';
      else if (productionStep.completed && order.status === 'pending') normalizedUpdates.status = 'in-progress';
    }
    const resolvedPrice = typeof normalizedUpdates.price === 'number' ? normalizedUpdates.price : order.price;
    if (normalizedUpdates.payment === undefined && normalizedUpdates.price !== undefined && order.payment) {
      const previousPayment = order.payment;
      const previousPaid = Math.max(0, Number(previousPayment.paidAmount) || 0);
      const paidAmount = Math.min(previousPaid, resolvedPrice);
      const paymentTotal = (normalizedUpdates.isExchange ?? order.isExchange) ? 0 : resolvedPrice;
      const normalizedPaid = Math.min(paidAmount, paymentTotal);
      const history = Array.isArray(previousPayment.history) ? [...previousPayment.history] : [];
      if (previousPaid > normalizedPaid) {
        history.push({
          amount: Math.round((normalizedPaid - previousPaid) * 100) / 100,
          date: now,
          method: previousPayment.method || 'pix',
          notes: 'Ajuste automático após alteração do total do pedido.',
        });
      }
      normalizedUpdates.payment = {
        ...previousPayment,
        totalAmount: paymentTotal,
        paidAmount: normalizedPaid,
        remainingAmount: Math.round((paymentTotal - normalizedPaid) * 100) / 100,
        status: paymentTotal === normalizedPaid ? 'paid' : normalizedPaid > 0 ? 'partial' : 'pending',
        history: history.length ? history : null,
      };
    }
    if (normalizedUpdates.isExchange !== undefined
      && Boolean(normalizedUpdates.isExchange) !== Boolean(order.isExchange)
      && normalizedUpdates.payment === undefined) {
      const totalAmount = normalizedUpdates.isExchange ? 0 : resolvedPrice;
      const paidAmount = Math.min(Math.max(0, Number(order.payment?.paidAmount) || 0), totalAmount);
      normalizedUpdates.payment = {
        status: paidAmount === totalAmount ? 'paid' : paidAmount > 0 ? 'partial' : 'pending',
        totalAmount,
        paidAmount,
        remainingAmount: Math.round((totalAmount - paidAmount) * 100) / 100,
        method: order.payment?.method ?? null,
        paymentDate: paidAmount === 0 ? null : (order.payment?.paymentDate ?? now),
        notes: order.payment?.notes ?? null,
        history: null,
      };
    }
    if (normalizedUpdates.payment !== undefined) {
      normalizedUpdates.payment = normalizeComplexOrderPayment(
        normalizedUpdates.payment, order.payment, resolvedPrice, Boolean(normalizedUpdates.isExchange ?? order.isExchange), now,
      );
    }
    const next = Object.keys(normalizedUpdates).length
      ? validateComplexOrderUpdate(normalizedUpdates, order, uid, profile)
      : { ...order };
    const resultingStatus = next.status ?? order.status;
    const resultingPaymentStatus = next.payment?.status ?? order.payment?.status;
    const isArchiving = archive === true
      && resultingStatus === 'completed'
      && resultingPaymentStatus === 'paid'
      && order.isArchived !== true;
    const isUnarchiving = order.isArchived === true
      && (resultingStatus !== 'completed' || resultingPaymentStatus !== 'paid');
    if (!admin && (isArchiving || isUnarchiving)) {
      const archivedPermission = profile.permissions?.archivedOrders;
      const action = isArchiving ? 'create' : 'edit';
      const hasArchivePermission = archivedPermission == null
        ? hasOrderPermission(profile, 'edit')
        : hasModulePermission(profile, 'archivedOrders', action);
      if (!hasArchivePermission) {
        throw new HttpsError('permission-denied', 'Você não tem permissão para alterar o arquivamento deste pedido.');
      }
    }
    let appendedPaymentEvents = [];
    if (normalizedUpdates.payment !== undefined && next.payment) {
      const paymentHistory = buildAuthoritativePaymentHistory(order.payment, next.payment, now);
      const history = paymentHistory.history;
      appendedPaymentEvents = paymentHistory.appendedEntries;
      normalizedUpdates.payment = { ...normalizedUpdates.payment, history };
      next.payment.history = history;
    }
    const previousCustomerId = typeof order.customerId === 'string' ? order.customerId : null;
    const nextCustomerId = typeof next.customerId === 'string' ? next.customerId : null;
    const customerIds = [...new Set([previousCustomerId, nextCustomerId].filter(Boolean))];
    const customerRefs = new Map(customerIds.map((id) => [id, db.doc(`customers/${id}`)]));
    const customerSnapshots = new Map();
    for (const customerId of customerIds) {
      const customerRef = customerRefs.get(customerId);
      const customerSnap = requestedCustomerRef && customerId === normalizedUpdates.customerId
        ? requestedCustomerSnap
        : await transaction.get(customerRef);
      customerSnapshots.set(customerId, customerSnap);
    }
    const nextCustomerSnap = nextCustomerId ? customerSnapshots.get(nextCustomerId) : null;
    if (normalizedUpdates.customerId != null
      && (!nextCustomerSnap?.exists || nextCustomerSnap.data()?.userId !== order.userId)) {
      throw new HttpsError('permission-denied', 'O cliente vinculado não pertence a esta conta.');
    }
    const customerDeltas = new Map();
    const addCustomerDelta = (customerId, orderDelta, spentCentsDelta) => {
      if (!customerId) return;
      const delta = customerDeltas.get(customerId) || { orders: 0, spentCents: 0 };
      delta.orders += orderDelta;
      delta.spentCents += spentCentsDelta;
      customerDeltas.set(customerId, delta);
    };
    if (!order.isExchange) {
      addCustomerDelta(previousCustomerId, -1, -Math.round(Number(order.price || 0) * 100));
    }
    if (!next.isExchange) {
      addCustomerDelta(nextCustomerId, 1, Math.round(Number(next.price || 0) * 100));
    }
    const orderUpdate = {
      ...normalizedUpdates,
      ...(productionWorkflowUpdate ? { productionWorkflow: productionWorkflowUpdate } : {}),
      version: currentVersion + 1,
      updatedAt: now,
      ...(operationId ? { lastOperationId: operationId, lastOperationPayloadHash: updatePayloadHash } : {}),
    };
    if (isArchiving) {
      orderUpdate.isArchived = true;
      orderUpdate.archivedAt = now;
      orderUpdate.archivedBy = uid;
    } else if (isUnarchiving) {
      orderUpdate.isArchived = false;
      orderUpdate.archivedAt = null;
      orderUpdate.archivedBy = null;
    }
    const changesItemTotals = ['items', 'price', 'quantity', 'pricingMode', 'unitPrice']
      .some((key) => Object.prototype.hasOwnProperty.call(normalizedUpdates, key));
    if (changesItemTotals && Array.isArray(next.items)) orderUpdate.items = next.items;
    transaction.update(orderRef, orderUpdate);

    if (receiptRef) {
      transaction.set(receiptRef, {
        operationId,
        userId: uid,
        orderId,
        payloadHash: updatePayloadHash,
        hashVersion: 2,
        version: currentVersion + 1,
        createdAt: now,
      });
    }

    // A subcoleção fornece uma trilha append-only gravada pelo Admin SDK. O
    // array payment.history permanece como espelho para relatórios existentes.
    for (const event of appendedPaymentEvents) {
      const eventRef = orderRef.collection('paymentEvents').doc();
      transaction.create(eventRef, {
        type: event.amount < 0 ? 'adjustment' : 'payment',
        amount: event.amount,
        method: event.method,
        notes: event.notes || null,
        occurredAt: event.date,
        actorUid: uid,
        source: 'updateComplexOrder',
        createdAt: now,
      });
    }

    const sale = saleSnap.data() || {};
    if (saleSnap.exists && sale.userId && sale.userId !== order.userId) {
      throw new HttpsError('failed-precondition', 'O registro financeiro não corresponde ao pedido.');
    }
    const saleUpdate = {
      updatedAt: now,
      amount: next.isExchange ? 0 : next.price,
      quantity: next.quantity,
      paymentStatus: next.payment?.status || 'pending',
      paidAmount: next.isExchange ? 0 : (next.payment?.paidAmount || 0),
      paymentMethod: next.isExchange ? null : (next.payment?.method || null),
    };
    for (const key of ['status', 'customerName', 'customerPhone', 'customerId', 'productName', 'deliveryDate', 'items', 'pricingMode', 'unitPrice', 'notes', 'tags']) {
      if (normalizedUpdates[key] !== undefined) saleUpdate[key] = normalizedUpdates[key];
    }
    if (normalizedUpdates.isExchange !== undefined) saleUpdate.isExchange = Boolean(normalizedUpdates.isExchange);
    if (saleSnap.exists) {
      if (!sale.userId && order.userId) saleUpdate.userId = order.userId;
      // The order is the source of truth for employee access. Repair both
      // missing and divergent denormalized fields on every trusted ledger write.
      saleUpdate.assignedTo = order.assignedTo || null;
      saleUpdate.assignedToName = order.assignedToName || null;
      transaction.set(saleRef, saleUpdate, { merge: true });
    } else {
      transaction.set(saleRef, {
        id: orderId, orderId, orderNumber: order.orderNumber || '',
        userId: order.userId || uid, assignedTo: order.assignedTo || null,
        assignedToName: order.assignedToName || null, customerId: next.customerId || null,
        customerName: next.customerName || 'Cliente não informado', customerPhone: next.customerPhone || null,
        productName: next.productName || 'Produto', quantity: next.quantity,
        items: next.items || [], pricingMode: next.pricingMode || 'unit', unitPrice: next.unitPrice ?? null,
        amount: next.isExchange ? 0 : next.price,
        isExchange: Boolean(next.isExchange), paymentStatus: next.payment?.status || 'pending',
        paidAmount: next.isExchange ? 0 : (next.payment?.paidAmount || 0),
        paymentMethod: next.isExchange ? null : (next.payment?.method || null),
        date: order.createdAt || now, deliveryDate: next.deliveryDate || null,
        status: next.status || 'pending', notes: next.notes || null, tags: next.tags || null,
        createdAt: order.createdAt || now, updatedAt: now, isDeletedFromOrders: order.deletedAt != null,
      });
    }
    for (const [customerId, delta] of customerDeltas) {
      if (delta.orders === 0 && delta.spentCents === 0) continue;
      const customerSnap = customerSnapshots.get(customerId);
      if (!customerSnap?.exists) continue;
      const customer = customerSnap.data() || {};
      if (customer.userId !== order.userId) {
        throw new HttpsError('permission-denied', 'O cliente vinculado não pertence a esta conta.');
      }
      const currentOrders = Number.isFinite(customer.totalOrders) ? customer.totalOrders : 0;
      const currentSpent = Number.isFinite(customer.totalSpent) ? customer.totalSpent : 0;
      transaction.update(customerRefs.get(customerId), {
        totalOrders: Math.max(0, currentOrders + delta.orders),
        totalSpent: Math.max(0, Math.round(currentSpent * 100) + delta.spentCents) / 100,
      });
    }
    return { success: true };
  });
}

const updateComplexOrder = onCall(
  { cors: true, maxInstances: 10 },
  withFirstInvocationSpan('updateComplexOrder', handleUpdateComplexOrder, () => moduleInitializationMs),
);

// ─── Orçamentos (Alternativa B): matemática validada em Function/Admin SDK ──
// O núcleo de matemática é único: functions/ai/repositories.js. O require é
// preguiçoso (lazy), dentro dos handlers, para não acoplar o cold start de
// pedidos ao módulo de IA (precedente: getPublicCatalogOrderLimiter acima).
function getQuoteRepositories() {
  return require('../ai/repositories');
}

const QUOTE_STATUSES = ['draft', 'sent', 'approved', 'rejected', 'expired'];
const QUOTE_UPDATE_FIELDS = new Set([
  'customerName', 'customerPhone', 'customerId', 'items', 'discount', 'discountType',
  'totalPrice', 'paymentCondition', 'deliveryType', 'deliveryAddress', 'deliveryDate',
  'validUntil', 'notes', 'tags', 'cardColor', 'isExchange', 'exchangeNotes',
]);
const QUOTE_MATH_FIELDS = ['items', 'discount', 'discountType', 'totalPrice', 'isExchange'];

// No documento, createdAt/updatedAt de orçamentos são Timestamp do
// Firestore (como os legados gravados pelo frontend): misturar string ISO
// quebraria o orderBy('createdAt','desc') de getQuotes(), porque o
// Firestore ordena tipos mistos por tipo antes do valor. A resposta das
// callables, porém, mantém o contrato atual do frontend (ISO) — a
// conversão acontece só nesta serialização da resposta.
function serializeQuoteDatesForResponse(quote) {
  if (!quote || typeof quote !== 'object') return quote;
  const out = { ...quote };
  for (const key of ['createdAt', 'updatedAt']) {
    const value = out[key];
    if (value instanceof Date) out[key] = value.toISOString();
    else if (value && typeof value.toDate === 'function') out[key] = value.toDate().toISOString();
  }
  return out;
}

function toQuoteHttpsError(err) {
  if (err instanceof HttpsError) return err;
  const code = ['invalid-argument', 'failed-precondition', 'permission-denied', 'unauthenticated', 'not-found'].includes(err?.code)
    ? err.code
    : 'invalid-argument';
  return new HttpsError(code, err?.message || 'Dados do orçamento inválidos.');
}

function assertQuoteSessionValid(request, profile) {
  if (profile.tokensValidAfterTime != null
    && (!Number.isFinite(request.auth?.token?.auth_time) || request.auth.token.auth_time <= profile.tokensValidAfterTime)) {
    throw new HttpsError('unauthenticated', 'Sua sessão expirou. Entre novamente.');
  }
}

function validateQuoteScalarFields(data) {
  if (data.customerPhone != null && (typeof data.customerPhone !== 'string' || data.customerPhone.length > 50)) {
    throw new HttpsError('invalid-argument', 'Telefone do cliente inválido.');
  }
  if (data.customerId != null && (typeof data.customerId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.customerId))) {
    throw new HttpsError('invalid-argument', 'Cliente vinculado inválido.');
  }
  if (data.paymentCondition != null && (typeof data.paymentCondition !== 'string' || data.paymentCondition.length > 200)) {
    throw new HttpsError('invalid-argument', 'Condição de pagamento inválida.');
  }
  if (data.deliveryType != null && !['pickup', 'delivery'].includes(data.deliveryType)) {
    throw new HttpsError('invalid-argument', 'Tipo de entrega inválido.');
  }
  if (data.deliveryAddress != null && (typeof data.deliveryAddress !== 'string' || data.deliveryAddress.length > 1000)) {
    throw new HttpsError('invalid-argument', 'Endereço de entrega inválido.');
  }
  if (data.deliveryDate != null && (typeof data.deliveryDate !== 'string' || data.deliveryDate.length > 64)) {
    throw new HttpsError('invalid-argument', 'Data de entrega inválida.');
  }
  if (data.validUntil != null && (typeof data.validUntil !== 'string' || data.validUntil.length > 64)) {
    throw new HttpsError('invalid-argument', 'Data de validade inválida.');
  }
  if (data.notes != null && (typeof data.notes !== 'string' || data.notes.length > 1000)) {
    throw new HttpsError('invalid-argument', 'Observações inválidas.');
  }
  if (data.exchangeNotes != null && (typeof data.exchangeNotes !== 'string' || data.exchangeNotes.length > 1000)) {
    throw new HttpsError('invalid-argument', 'Observações da permuta inválidas.');
  }
  if (data.cardColor != null && (typeof data.cardColor !== 'string' || data.cardColor.length > 50)) {
    throw new HttpsError('invalid-argument', 'Cor do orçamento inválida.');
  }
  if (data.isExchange != null && typeof data.isExchange !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Indicador de permuta inválido.');
  }
  // tags NÃO são validadas aqui: §2.2 manda reusar normalizeQuoteTags do
  // núcleo (aceita strings e objetos, trima e aplica a cor padrão), aplicado
  // pelos handlers no mesmo ponto em que o caminho MCP o aplica.
}

async function handleCreateQuote(request, firestore = getFirestore()) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre na sua conta para criar orçamentos.');
  const { quoteData, idempotencyKey } = request.data || {};
  if (!quoteData || typeof quoteData !== 'object' || Array.isArray(quoteData)) {
    throw new HttpsError('invalid-argument', 'Dados do orçamento inválidos.');
  }
  if (idempotencyKey !== undefined && idempotencyKey !== null) {
    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey)) {
      throw new HttpsError('invalid-argument', 'Chave de idempotência inválida.');
    }
  }
  const userId = typeof quoteData.userId === 'string' && quoteData.userId ? quoteData.userId : uid;
  const payloadHash = computePayloadHash(quoteData);
  const db = firestore;
  const { validateAndComputeQuoteMath, normalizeQuoteTags } = getQuoteRepositories();

  // §2.4: a sequência TODA roda dentro da transação — perfil/sessão/
  // autorização (passos 2–3) ANTES da validação (passos 4–5). Validar fora
  // inverteria a precedência (ex.: perfil inexistente + 21 itens deve ser
  // permission-denied, não invalid-argument).
  return db.runTransaction(async (transaction) => {
    const profileRef = db.doc(`userProfiles/${uid}`);
    const profileSnap = await transaction.get(profileRef);
    if (!profileSnap.exists) throw new HttpsError('permission-denied', 'Perfil de usuário não encontrado.');
    const profile = profileSnap.data() || {};
    if (profile.active === false) throw new HttpsError('permission-denied', 'Conta inativa.');
    assertQuoteSessionValid(request, profile);
    const admin = profile.role === 'admin';
    if (!admin && !(userId === uid && hasModulePermission(profile, 'quotes', 'create'))) {
      throw new HttpsError('permission-denied', 'Você não tem permissão para criar orçamentos.');
    }

    if (typeof quoteData.customerName !== 'string' || !quoteData.customerName.trim() || quoteData.customerName.trim().length > 200) {
      throw new HttpsError('invalid-argument', 'Nome do cliente inválido.');
    }
    if (quoteData.status != null && !QUOTE_STATUSES.includes(quoteData.status)) {
      throw new HttpsError('invalid-argument', 'Status do orçamento inválido.');
    }
    validateQuoteScalarFields(quoteData);
    let math;
    try {
      math = validateAndComputeQuoteMath(
        quoteData.items, quoteData.discount ?? 0, quoteData.discountType ?? 'percent', quoteData.isExchange === true,
      );
    } catch (err) {
      throw toQuoteHttpsError(err);
    }
    if (quoteData.totalPrice !== undefined && quoteData.totalPrice !== null) {
      const providedTotal = Number(quoteData.totalPrice);
      if (!Number.isFinite(providedTotal) || Math.abs(providedTotal - math.totalPrice) >= 0.005) {
        throw new HttpsError('invalid-argument', 'O total informado não confere com os itens e o desconto.');
      }
    }
    const normalizedTags = normalizeQuoteTags(quoteData.tags);

    const quoteRef = idempotencyKey ? db.doc(`quotes/${idempotencyKey}`) : db.collection('quotes').doc();
    const quoteId = quoteRef.id;
    if (idempotencyKey) {
      const existingSnap = await transaction.get(quoteRef);
      if (existingSnap.exists) {
        const existing = existingSnap.data() || {};
        if (existing.userId !== userId) {
          throw new HttpsError('permission-denied', 'Identificador de orçamento já utilizado por outro usuário.');
        }
        if (existing.creationHashVersion !== 2 || existing.payloadHash !== payloadHash) {
          throw new HttpsError('failed-precondition', 'Esta chave de idempotência já foi utilizada com dados diferentes.');
        }
        return { success: true, quoteId, quote: serializeQuoteDatesForResponse(existing), alreadyExisted: true };
      }
    }

    if (quoteData.customerId) {
      const customerSnap = await transaction.get(db.doc(`customers/${quoteData.customerId}`));
      if (!customerSnap.exists || customerSnap.data()?.userId !== userId) {
        throw new HttpsError('permission-denied', 'O cliente vinculado não pertence a esta conta.');
      }
    }

    const counterRef = db.doc(`users/${userId}/metadata/quoteCounters`);
    const counterSnap = await transaction.get(counterRef);
    const nextCount = (counterSnap.data()?.quoteCount || 0) + 1;
    const quoteNumber = `ORC-${String(nextCount).padStart(4, '0')}`;
    const now = new Date();
    const quoteDoc = {
      userId,
      quoteNumber,
      customerName: quoteData.customerName.trim(),
      customerPhone: quoteData.customerPhone ?? null,
      customerId: quoteData.customerId || null,
      items: math.items,
      totalPrice: math.totalPrice,
      discount: math.discount,
      discountType: math.discountType,
      paymentCondition: quoteData.paymentCondition ?? null,
      deliveryType: quoteData.deliveryType ?? null,
      deliveryAddress: quoteData.deliveryAddress ?? null,
      status: quoteData.status || 'draft',
      deliveryDate: quoteData.deliveryDate ?? null,
      validUntil: quoteData.validUntil ?? null,
      notes: quoteData.notes ?? null,
      tags: normalizedTags,
      cardColor: quoteData.cardColor ?? null,
      isExchange: quoteData.isExchange === true,
      exchangeNotes: quoteData.exchangeNotes ?? null,
      orderId: null,
      orderNumber: null,
      version: 1,
      ...(idempotencyKey ? { payloadHash, creationHashVersion: 2, idempotencyKey } : {}),
      createdAt: now,
      updatedAt: now,
    };
    transaction.set(counterRef, { quoteCount: nextCount }, { merge: true });
    transaction.set(quoteRef, quoteDoc);
    return { success: true, quoteId, quote: serializeQuoteDatesForResponse(quoteDoc), alreadyExisted: false };
  });
}

const createQuote = onCall(
  { cors: true, maxInstances: 10 },
  withFirstInvocationSpan('createQuote', handleCreateQuote, () => moduleInitializationMs),
);

async function handleUpdateQuote(request, firestore = getFirestore()) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre na sua conta para editar orçamentos.');
  const { quoteId, expectedVersion, updates } = request.data || {};
  if (typeof quoteId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(quoteId)
    || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new HttpsError('invalid-argument', 'Orçamento ou versão inválidos.');
  }
  const db = firestore;
  const { validateAndComputeQuoteMath, assertQuoteEditable, normalizeQuoteTags } = getQuoteRepositories();

  // §2.5 + precedência de §2.4: whitelist/escalares são validação — rodam
  // DENTRO da transação, depois de perfil/sessão/autorização (passos 2–4),
  // nunca antes dela. Fora ficam só auth e quoteId/expectedVersion (passo 1).
  return db.runTransaction(async (transaction) => {
    const quoteRef = db.doc(`quotes/${quoteId}`);
    const profileRef = db.doc(`userProfiles/${uid}`);
    const requestedCustomerRef = updates && typeof updates === 'object' && typeof updates.customerId === 'string'
      ? db.doc(`customers/${updates.customerId}`) : null;
    const [quoteSnap, profileSnap, requestedCustomerSnap] = await Promise.all([
      transaction.get(quoteRef),
      transaction.get(profileRef),
      requestedCustomerRef ? transaction.get(requestedCustomerRef) : null,
    ]);
    if (!quoteSnap.exists) throw new HttpsError('not-found', 'Orçamento não encontrado.');
    if (!profileSnap.exists) throw new HttpsError('permission-denied', 'Perfil de usuário não encontrado.');
    const quote = quoteSnap.data() || {};
    const profile = profileSnap.data() || {};
    if (profile.active === false) throw new HttpsError('permission-denied', 'Conta inativa.');
    assertQuoteSessionValid(request, profile);
    // Semântica de canUpdateOwnedQuote: admin, dono, ou funcionário do tenant
    // do dono — quotes não têm assignedTo, logo não há regra de atribuído.
    const admin = profile.role === 'admin';
    const owner = quote.userId === uid;
    // Semântica de presença de chave das Rules (profile.get('createdBy',
    // profile.get('invitedBy', ''))): createdBy PRESENTE — mesmo '' ou null —
    // vence e invitedBy é ignorado; padrão de galleryCore.js/userPermissions.ts.
    const employeeTenantUid = Object.prototype.hasOwnProperty.call(profile, 'createdBy')
      ? profile.createdBy : profile.invitedBy;
    const tenantEmployee = profile.role === 'funcionario' && employeeTenantUid != null && employeeTenantUid !== '' && employeeTenantUid === quote.userId;
    if (!admin && !(owner || tenantEmployee)) {
      throw new HttpsError('permission-denied', 'Você não tem permissão para editar este orçamento.');
    }
    if (!admin && !hasModulePermission(profile, 'quotes', 'edit')) {
      throw new HttpsError('permission-denied', 'Você não tem permissão para editar este orçamento.');
    }
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)
      || !Object.keys(updates).length
      || Object.keys(updates).some((key) => !QUOTE_UPDATE_FIELDS.has(key))) {
      throw new HttpsError('invalid-argument', 'A edição contém campos não permitidos.');
    }
    validateQuoteScalarFields(updates);
    if (updates.customerName !== undefined
      && (typeof updates.customerName !== 'string' || !updates.customerName.trim() || updates.customerName.trim().length > 200)) {
      throw new HttpsError('invalid-argument', 'Nome do cliente inválido.');
    }
    try {
      assertQuoteEditable(quote);
    } catch (err) {
      throw toQuoteHttpsError(err);
    }
    const currentVersion = quote.version === undefined ? 1 : quote.version;
    if (!Number.isSafeInteger(currentVersion) || currentVersion !== expectedVersion) {
      throw new HttpsError('failed-precondition', 'O orçamento foi alterado. Atualize a tela e tente novamente.', {
        operationState: 'not-applied', quoteId,
      });
    }
    if (updates.customerId != null
      && (!requestedCustomerSnap?.exists || requestedCustomerSnap.data()?.userId !== quote.userId)) {
      throw new HttpsError('permission-denied', 'O cliente vinculado não pertence a esta conta.');
    }

    const validated = {};
    for (const key of Object.keys(updates)) {
      if (key === 'customerName') validated[key] = updates[key].trim();
      // §2.2: tags passam por normalizeQuoteTags do núcleo, como no caminho
      // MCP (buildQuoteUpdatePayload) — strings e objetos, trim + cor padrão.
      else if (key === 'tags') validated[key] = normalizeQuoteTags(updates[key]);
      else validated[key] = updates[key] === undefined ? null : updates[key];
    }
    const mathTouched = QUOTE_MATH_FIELDS.some((key) => Object.prototype.hasOwnProperty.call(updates, key));
    if (mathTouched) {
      const resulting = { ...quote, ...validated };
      let math;
      try {
        math = validateAndComputeQuoteMath(
          resulting.items, resulting.discount ?? 0, resulting.discountType ?? 'percent', resulting.isExchange === true,
        );
      } catch (err) {
        throw toQuoteHttpsError(err);
      }
      if (updates.totalPrice !== undefined && updates.totalPrice !== null) {
        const providedTotal = Number(updates.totalPrice);
        if (!Number.isFinite(providedTotal) || Math.abs(providedTotal - math.totalPrice) >= 0.005) {
          throw new HttpsError('invalid-argument', 'O total informado não confere com os itens e o desconto.');
        }
      }
      validated.items = math.items;
      validated.totalPrice = math.totalPrice;
      validated.discount = math.discount;
      validated.discountType = math.discountType;
    }
    const now = new Date();
    transaction.update(quoteRef, { ...validated, version: currentVersion + 1, updatedAt: now });
    return { success: true, quoteId, version: currentVersion + 1 };
  });
}

const updateQuote = onCall(
  { cors: true, maxInstances: 10 },
  withFirstInvocationSpan('updateQuote', handleUpdateQuote, () => moduleInitializationMs),
);

function mapOrderToLedgerBackfillRecord(orderId, order, fallbackUserId, now) {
  const createdAt = order.createdAt?.toDate
    ? order.createdAt.toDate().toISOString()
    : (typeof order.createdAt === 'string' ? order.createdAt : now);
  const isExchange = order.isExchange === true;
  const rawPrice = Number(order.price);
  const price = !isExchange && Number.isFinite(rawPrice) ? Math.max(0, rawPrice) : 0;
  const rawPaidAmount = Number(order.payment?.paidAmount);
  const paidAmount = !isExchange && Number.isFinite(rawPaidAmount) ? Math.max(0, rawPaidAmount) : 0;
  const rawQuantity = Number(order.quantity);

  return {
    id: orderId,
    orderId,
    orderNumber: typeof order.orderNumber === 'string' ? order.orderNumber : '',
    userId: typeof order.userId === 'string' && order.userId ? order.userId : fallbackUserId,
    assignedTo: typeof order.assignedTo === 'string' && order.assignedTo ? order.assignedTo : null,
    assignedToName: typeof order.assignedToName === 'string' && order.assignedToName ? order.assignedToName : null,
    customerId: typeof order.customerId === 'string' && order.customerId ? order.customerId : null,
    customerName: typeof order.customerName === 'string' && order.customerName ? order.customerName : 'Cliente não informado',
    customerPhone: typeof order.customerPhone === 'string' && order.customerPhone ? order.customerPhone : null,
    productName: typeof order.productName === 'string' && order.productName ? order.productName : 'Produto',
    quantity: Number.isFinite(rawQuantity) && rawQuantity > 0 ? rawQuantity : 1,
    amount: price,
    isExchange,
    paymentStatus: typeof order.payment?.status === 'string' ? order.payment.status : 'pending',
    paidAmount,
    paymentMethod: typeof order.payment?.method === 'string' ? order.payment.method : null,
    date: createdAt,
    deliveryDate: typeof order.deliveryDate === 'string' ? order.deliveryDate : null,
    status: typeof order.status === 'string' ? order.status : 'pending',
    isDeletedFromOrders: order.deletedAt != null,
    notes: typeof order.notes === 'string' ? order.notes : null,
    tags: Array.isArray(order.tags) ? order.tags : null,
    createdAt,
    updatedAt: now,
  };
}

async function handleBackfillSalesLedger(request, firestore = getFirestore()) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre na sua conta para sincronizar o histórico financeiro.');
  const cursor = request.data?.cursor;
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(cursor))) {
    throw new HttpsError('invalid-argument', 'Cursor de sincronização inválido.');
  }

  const profileSnap = await firestore.doc(`userProfiles/${uid}`).get();
  if (!profileSnap.exists) throw new HttpsError('permission-denied', 'Perfil de usuário não encontrado.');
  const profile = profileSnap.data() || {};
  if (profile.active === false) throw new HttpsError('permission-denied', 'A conta está desativada.');
  if (profile.tokensValidAfterTime != null
    && (!Number.isFinite(request.auth.token.auth_time) || request.auth.token.auth_time <= profile.tokensValidAfterTime)) {
    throw new HttpsError('unauthenticated', 'Sua sessão expirou. Entre novamente.');
  }
  if (profile.role !== 'admin' && !hasOrderPermission(profile, 'view')) {
    throw new HttpsError('permission-denied', 'Você não tem permissão para consultar o histórico financeiro.');
  }

  // O backfill existente consulta apenas pedidos próprios para não administradores.
  // Funcionários não recebem escrita sobre o ledger por essa rotina.
  if (profile.role === 'funcionario') return { synced: 0, skipped: 0, nextCursor: null };
  const isAdmin = profile.role === 'admin';
  const pageSize = 200;
  let ordersQuery = firestore.collection('orders')
    .orderBy(FieldPath.documentId())
    .limit(pageSize);
  if (!isAdmin) ordersQuery = ordersQuery.where('userId', '==', uid);
  if (cursor) ordersQuery = ordersQuery.startAfter(cursor);
  const page = await ordersQuery.get();
  if (page.empty) return { synced: 0, skipped: 0, nextCursor: null };

  let synced = 0;
  let skipped = 0;
  const now = new Date().toISOString();
  await firestore.runTransaction(async (transaction) => {
    const currentOrders = await Promise.all(page.docs.map((snapshot) => transaction.get(snapshot.ref)));
    const saleRefs = page.docs.map((snapshot) => firestore.doc(`salesLedger/${snapshot.id}`));
    const currentSales = await Promise.all(saleRefs.map((ref) => transaction.get(ref)));
    for (let index = 0; index < page.docs.length; index += 1) {
      const orderSnap = currentOrders[index];
      const saleSnap = currentSales[index];
      if (!orderSnap.exists || saleSnap.exists) continue;
      const order = orderSnap.data() || {};
      if (!isAdmin && order.userId !== uid) {
        skipped += 1;
        continue;
      }
      if (typeof order.userId !== 'string' || !order.userId) {
        skipped += 1;
        continue;
      }
      transaction.create(saleRefs[index], mapOrderToLedgerBackfillRecord(orderSnap.id, order, uid, now));
      synced += 1;
    }
  });

  return {
    synced,
    skipped,
    nextCursor: page.size === pageSize ? page.docs[page.docs.length - 1].id : null,
  };
}

const backfillSalesLedger = onCall(
  { cors: true, maxInstances: 10 },
  withFirstInvocationSpan('backfillSalesLedger', handleBackfillSalesLedger, () => moduleInitializationMs),
);

/**
 * Criação atômica de pedidos com itens, salesLedger, contadores e estatísticas de cliente.
 * Substitui a transação iniciada pelo cliente para eliminar a dependência das regras CEL do Firestore.
 */
async function handleCreateOrder(request, firestore = getFirestore()) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre na sua conta para criar pedidos.');

  const { orderData, catalogOrderId, quoteId, idempotencyKey } = request.data || {};
  if (!orderData || typeof orderData !== 'object' || Array.isArray(orderData)) {
    throw new HttpsError('invalid-argument', 'Dados do pedido inválidos.');
  }
  if (idempotencyKey !== undefined && idempotencyKey !== null) {
    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey)) {
      throw new HttpsError('invalid-argument', 'Chave de idempotência inválida.');
    }
  }
  if (quoteId !== undefined && quoteId !== null
    && (typeof quoteId !== 'string' || quoteId.length > 200)) {
    throw new HttpsError('invalid-argument', 'Identificador de orçamento inválido.');
  }

  const db = firestore;
  const profileSnap = await db.doc(`userProfiles/${uid}`).get();
  if (!profileSnap.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuário não encontrado.');
  }
  const profile = profileSnap.data() || {};
  if (profile.active === false) {
    throw new HttpsError('permission-denied', 'Conta inativa.');
  }
  if (profile.tokensValidAfterTime != null
    && (!Number.isFinite(request.auth?.token?.auth_time) || request.auth.token.auth_time <= profile.tokensValidAfterTime)) {
    throw new HttpsError('permission-denied', 'Sessão expirada. Faça login novamente.');
  }
  const admin = profile.role === 'admin';
  if (!admin && !hasOrderPermission(profile, 'create')) {
    throw new HttpsError('permission-denied', 'Você não tem permissão para criar pedidos.');
  }

  const now = new Date().toISOString();
  if (orderData.isExchange !== undefined && orderData.isExchange !== null) {
    if (typeof orderData.isExchange !== 'boolean') {
      throw new HttpsError('invalid-argument', 'Indicador de permuta inválido.');
    }
  }
  const isExchange = orderData.isExchange === true;

  let quantity = orderData.quantity;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
    throw new HttpsError('invalid-argument', 'A quantidade deve ser um número inteiro entre 1 e 10.000.');
  }

  if (typeof orderData.price !== 'number' || !Number.isFinite(orderData.price) || orderData.price < 0 || orderData.price > 1000000) {
    throw new HttpsError('invalid-argument', 'O preço deve ser um número válido de até 1.000.000.');
  }
  const priceCents = Math.round(orderData.price * 100);
  if (Math.abs(orderData.price * 100 - priceCents) > 0.001) {
    throw new HttpsError('invalid-argument', 'O preço deve usar centavos inteiros.');
  }
  let price = priceCents / 100;

  if (!orderData.customerName || typeof orderData.customerName !== 'string' || !orderData.customerName.trim()) {
    throw new HttpsError('invalid-argument', 'O nome do cliente é obrigatório.');
  }
  if (!orderData.productName || typeof orderData.productName !== 'string' || !orderData.productName.trim()) {
    throw new HttpsError('invalid-argument', 'O nome do produto é obrigatório.');
  }
  if (!orderData.deliveryDate || typeof orderData.deliveryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(orderData.deliveryDate)) {
    throw new HttpsError('invalid-argument', 'Data de entrega inválida.');
  }

  if (orderData.items !== undefined && orderData.items !== null && !Array.isArray(orderData.items)) {
    throw new HttpsError('invalid-argument', 'A lista de itens deve ser um array válido.');
  }
  let items = quoteId ? null : (Array.isArray(orderData.items)
    ? assertComplexOrderItems(orderData.items, quantity, price, { allowAllGifts: isExchange })
    : null);

  if (!quoteId && orderData.pricingMode !== undefined && orderData.pricingMode !== null) {
    if (typeof orderData.pricingMode !== 'string' || !['unit', 'total', 'items'].includes(orderData.pricingMode)) {
      throw new HttpsError('invalid-argument', 'Tipo de preço inválido.');
    }
  }

  if (orderData.unitPrice !== undefined && orderData.unitPrice !== null) {
    if (typeof orderData.unitPrice !== 'number' || !Number.isFinite(orderData.unitPrice)
      || orderData.unitPrice < 0 || orderData.unitPrice > 1000000) {
      throw new HttpsError('invalid-argument', 'Preço unitário inválido.');
    }
    const unitPriceCents = Math.round(orderData.unitPrice * 100);
    if (!quoteId && Math.abs(orderData.unitPrice * 100 - unitPriceCents) > 0.001) {
      throw new HttpsError('invalid-argument', 'O preço unitário deve usar centavos inteiros.');
    }
  }

  let resolvedUnitPrice = null;
  let resolvedPricingMode = null;

  if (!quoteId && items && items.length > 1) {
    if (orderData.pricingMode !== undefined && orderData.pricingMode !== null && orderData.pricingMode !== 'items') {
      throw new HttpsError('invalid-argument', 'Pedidos com múltiplos itens devem usar o tipo de preço "items".');
    }
    if (orderData.unitPrice !== undefined && orderData.unitPrice !== null) {
      throw new HttpsError('invalid-argument', 'Pedidos com múltiplos itens não devem ter unitPrice no pedido.');
    }
    resolvedPricingMode = 'items';
    resolvedUnitPrice = null;
  } else if (!quoteId && items && items.length === 1) {
    const itemUnitPrice = items[0].unitPrice;
    if (orderData.unitPrice !== undefined && orderData.unitPrice !== null) {
      if (Math.abs(orderData.unitPrice - itemUnitPrice) > 0.001) {
        throw new HttpsError('invalid-argument', 'O preço unitário do pedido não corresponde ao item.');
      }
      resolvedUnitPrice = itemUnitPrice;
    } else {
      resolvedUnitPrice = itemUnitPrice;
    }

    if (orderData.pricingMode === 'items') {
      resolvedPricingMode = 'items';
      resolvedUnitPrice = orderData.unitPrice != null ? itemUnitPrice : null;
    } else if (orderData.pricingMode === 'total') {
      resolvedPricingMode = 'total';
      resolvedUnitPrice = orderData.unitPrice != null ? itemUnitPrice : null;
    } else {
      resolvedPricingMode = 'unit';
      resolvedUnitPrice = itemUnitPrice;
    }
  } else if (!quoteId) {
    // Pedido simples sem lista de itens (items == null)
    if (orderData.pricingMode === 'items') {
      throw new HttpsError('invalid-argument', 'O tipo de preço "items" exige uma lista de itens estruturados.');
    }
    if (orderData.unitPrice !== undefined && orderData.unitPrice !== null) {
      resolvedUnitPrice = Math.round(orderData.unitPrice * 100) / 100;
    } else {
      resolvedUnitPrice = null;
    }

    if (orderData.pricingMode === 'unit') {
      if (resolvedUnitPrice === null) {
        throw new HttpsError('invalid-argument', 'O modo de preço unitário exige o preço unitário do pedido.');
      }
      if (Math.abs(price - Math.round(quantity * resolvedUnitPrice * 100) / 100) > 0.05) {
        throw new HttpsError('invalid-argument', 'O preço total não corresponde à quantidade e ao preço unitário.');
      }
      resolvedPricingMode = 'unit';
    } else if (orderData.pricingMode === 'total') {
      resolvedPricingMode = 'total';
    } else {
      if (resolvedUnitPrice !== null) {
        if (Math.abs(price - Math.round(quantity * resolvedUnitPrice * 100) / 100) > 0.05) {
          throw new HttpsError('invalid-argument', 'O preço total não corresponde à quantidade e ao preço unitário.');
        }
        resolvedPricingMode = 'unit';
      } else {
        resolvedPricingMode = 'total';
      }
    }
  }

  // Normalização do pagamento na criação
  const totalPaymentAmount = isExchange ? 0 : price;
  let normalizedPayment = null;
  let initialHistory = null;
  let initialPaymentEvent = null;

  if (orderData.payment && typeof orderData.payment === 'object') {
    const rawPaid = Number(orderData.payment.paidAmount);
    const paidAmount = Number.isFinite(rawPaid) ? Math.min(Math.max(0, Math.round(rawPaid * 100) / 100), totalPaymentAmount) : 0;
    const remainingAmount = Math.round(Math.max(0, totalPaymentAmount - paidAmount) * 100) / 100;
    const resolvedStatus = totalPaymentAmount === 0
      ? (orderData.payment.status === 'pending' ? 'pending' : 'paid')
      : (paidAmount >= totalPaymentAmount ? 'paid' : (paidAmount > 0 ? 'partial' : 'pending'));
    const method = PAYMENT_METHODS.has(orderData.payment.method) ? orderData.payment.method : null;
    const paymentDate = paidAmount > 0 ? (orderData.payment.paymentDate || now) : null;
    const paymentNotes = typeof orderData.payment.notes === 'string' ? orderData.payment.notes.slice(0, 1000) : null;

    if (paidAmount > 0) {
      initialPaymentEvent = {
        amount: paidAmount,
        date: paymentDate,
        method: method || 'pix',
        notes: 'Pagamento inicial registrado',
      };
      initialHistory = [initialPaymentEvent];
    }

    normalizedPayment = {
      status: resolvedStatus,
      method,
      totalAmount: totalPaymentAmount,
      paidAmount,
      remainingAmount,
      paymentDate,
      notes: paymentNotes,
      history: initialHistory,
    };
  } else {
    normalizedPayment = {
      status: 'pending',
      method: null,
      totalAmount: totalPaymentAmount,
      paidAmount: 0,
      remainingAmount: totalPaymentAmount,
      paymentDate: null,
      notes: null,
      history: null,
    };
  }

  const orderToValidate = {
    ...orderData,
    isExchange,
    price,
    quantity,
    pricingMode: resolvedPricingMode,
    unitPrice: resolvedUnitPrice,
    items,
    payment: normalizedPayment,
  };
  if (!quoteId) assertComplexOrderData(orderToValidate, isExchange);

  // Include the entire submitted command (tags, assignment and card color included).
  // Exclude transport identity and never hash a payment date defaulted to `now`.
  const payloadToHash = {
    orderData: { ...orderData, id: undefined, idempotencyKey: undefined },
    catalogOrderId: catalogOrderId ?? null,
    quoteId: quoteId ?? null,
  };
  const payloadHash = computePayloadHash(payloadToHash);

  // Execução atômica no Firestore
  return db.runTransaction(async (transaction) => {
    // Orçamento e autorização são lidos antes de qualquer caminho de replay.
    let quoteRef = null;
    let quote = null;
    let conversionData = orderData;
    let conversionHash = payloadHash;
    let ownerUid = uid;
    if (quoteId && typeof quoteId === 'string') {
      quoteRef = db.doc(`quotes/${quoteId}`);
      const quoteSnap = await transaction.get(quoteRef);
      if (!quoteSnap.exists) throw new HttpsError('not-found', 'Orçamento não encontrado.');
      quote = quoteSnap.data() || {};
      if (!canConvertQuote(profile, quote, uid)) {
        throw new HttpsError('permission-denied', 'Você não tem permissão para aprovar este orçamento.');
      }
      if (typeof quote.userId !== 'string' || !quote.userId) {
        throw new HttpsError('failed-precondition', 'O orçamento não possui um titular válido.');
      }
      if (!admin && (!hasOrderPermission(profile, 'create') || !hasModulePermission(profile, 'quotes', 'edit'))) {
        throw new HttpsError('permission-denied', 'Você não tem permissão para converter este orçamento.');
      }
      ownerUid = quote.userId;
      const projection = buildQuoteConversionProjection(quote, orderData.customerId);
      assertQuoteProjectionMatches(orderData, projection);
      if (orderData.payment && Number(orderData.payment.paidAmount || 0) !== 0) {
        throw new HttpsError('failed-precondition', 'A aprovação do orçamento não pode registrar pagamento recebido.');
      }
      conversionData = projection;
      conversionHash = computePayloadHash({ orderData: projection, quoteId, catalogOrderId: catalogOrderId ?? null });
      quantity = projection.quantity;
      price = projection.price;
      // Preserve each exact line total; unit prices are display values and must stay cent-safe.
      items = projection.items.map((item) => ({ ...item, unitPrice: Math.round(item.unitPrice * 100) / 100 }));
      resolvedPricingMode = projection.pricingMode;
      resolvedUnitPrice = projection.unitPrice == null ? null : Math.round(projection.unitPrice * 100) / 100;
      initialPaymentEvent = null;
      initialHistory = null;
      normalizedPayment = {
        status: 'pending', method: null, totalAmount: projection.isExchange ? 0 : projection.price,
        paidAmount: 0, remainingAmount: projection.isExchange ? 0 : projection.price,
        paymentDate: null, notes: null, history: null,
      };
      // Quote values become authoritative only after projection matching. Run the same
      // server-side validation used by ordinary orders against the final normalized data.
      items = assertComplexOrderItems(items, quantity, price, { allowAllGifts: projection.isExchange === true });
      assertComplexOrderData({
        ...conversionData,
        isExchange: projection.isExchange === true,
        price,
        quantity,
        pricingMode: resolvedPricingMode,
        unitPrice: resolvedUnitPrice,
        items,
        payment: normalizedPayment,
      }, projection.isExchange === true);
      const linkedId = quote.convertedOrderId || quote.orderId;
      if (linkedId) {
        const linkedRef = db.doc(`orders/${String(linkedId)}`);
        const linkedSnap = await transaction.get(linkedRef);
        const linkedOrder = linkedSnap.data() || {};
        if (!linkedSnap.exists || linkedOrder.userId !== ownerUid || linkedOrder.quoteId !== quoteId
          || linkedOrder.creationHashVersion !== 2 || linkedOrder.payloadHash !== conversionHash
          || quote.conversionPayloadHash !== linkedOrder.payloadHash) {
          throw new HttpsError('failed-precondition', 'O vínculo deste orçamento não corresponde a um pedido válido.');
        }
        return { success: true, orderId: String(linkedId), orderNumber: linkedOrder.orderNumber, alreadyExisted: true };
      }
      if (quote.status === 'approved') throw new HttpsError('failed-precondition', 'Este orçamento já foi aprovado anteriormente.');
      if (quote.status !== 'draft' && quote.status !== 'sent') {
        throw new HttpsError('failed-precondition', 'Apenas orçamentos em rascunho ou enviados podem ser aprovados.');
      }
      if (quote.validUntil) {
        const expiration = new Date(quote.validUntil);
        expiration.setHours(23, 59, 59, 999);
        if (expiration < new Date()) throw new HttpsError('failed-precondition', 'Este orçamento expirou e não pode ser aprovado.');
      }
    }

    // 1. Idempotência por identificador, depois da autorização do orçamento.
    const candidateOrderId = (idempotencyKey && typeof idempotencyKey === 'string')
      ? idempotencyKey
      : null;
    const orderRef = candidateOrderId ? db.doc(`orders/${candidateOrderId}`) : db.collection('orders').doc();
    const orderId = orderRef.id;

    if (candidateOrderId) {
      const existingSnap = await transaction.get(orderRef);
      if (existingSnap.exists) {
        const existingData = existingSnap.data() || {};
        if (existingData.userId !== ownerUid) {
          throw new HttpsError('permission-denied', 'Identificador de pedido já utilizado por outro usuário.');
        }
        if (quoteId && (quote.convertedOrderId !== orderId && quote.orderId !== orderId
          || existingData.quoteId !== quoteId)) {
          throw new HttpsError('failed-precondition', 'Esta chave não está vinculada à conversão deste orçamento.');
        }
        if (existingData.creationHashVersion !== 2 || existingData.payloadHash !== (quoteId ? conversionHash : payloadHash)) {
          throw new HttpsError('failed-precondition', 'Esta chave de idempotência já foi utilizada com dados diferentes.');
        }
        return {
          success: true,
          orderId,
          orderNumber: existingData.orderNumber,
          alreadyExisted: true,
        };
      }
    }

    // 2. Validação e Idempotência de catálogo
    let catalogRef = null;
    if (catalogOrderId && typeof catalogOrderId === 'string') {
      if (!canConvertCatalogOrder(profile)) {
        throw new HttpsError('permission-denied', 'Você não tem permissão para gerenciar pedidos da lojinha.');
      }
      catalogRef = db.doc(`catalogOrders/${catalogOrderId}`);
      const catalogSnap = await transaction.get(catalogRef);
      if (!catalogSnap.exists) throw new HttpsError('not-found', 'Pedido da lojinha não encontrado.');
      const catalog = catalogSnap.data() || {};
      if (catalog.convertedOrderId) {
        return { success: true, orderId: String(catalog.convertedOrderId), alreadyExisted: true };
      }
      if (catalog.status === 'converted') {
        throw new HttpsError('failed-precondition', 'Este pedido da lojinha já foi convertido em pedido de produção anteriormente.');
      }
    }

    // 4. Validação de cliente vinculado
    const effectiveOrderData = conversionData;
    let customerRef = null;
    let customerData = null;
    if (effectiveOrderData.customerId && typeof effectiveOrderData.customerId === 'string') {
      customerRef = db.doc(`customers/${effectiveOrderData.customerId}`);
      const customerSnap = await transaction.get(customerRef);
      if (!customerSnap.exists || customerSnap.data()?.userId !== ownerUid) {
        throw new HttpsError('permission-denied', 'O cliente vinculado não pertence a esta conta.');
      }
      customerData = customerSnap.data() || {};
    }

    // 5. Contador de pedidos
    const counterRef = db.doc(`users/${ownerUid}/metadata/counters`);
    const counterSnap = await transaction.get(counterRef);
    const nextCount = ((counterSnap.data()?.orderCounter) || 0) + 1;
    const year = new Date().getFullYear();
    const orderNumber = `#${year}-${String(nextCount).padStart(4, '0')}`;

    // 6. Montagem dos payloads
    const createdOrderData = {
      userId: ownerUid,
      ...(quoteId ? { quoteId, createdByUid: uid } : {}),
      // Origem lojinha: derivada do vínculo catalogOrderId validado na
      // transação (nunca do `source` enviado pelo cliente). Persiste
      // source + catalogOrderId para o frontend distinguir a origem.
      ...(catalogOrderId && typeof catalogOrderId === 'string'
        ? { source: 'store', catalogOrderId }
        : {}),
      createdByName: profile.displayName || profile.email || uid,
      orderNumber,
      customerName: effectiveOrderData.customerName.trim(),
      customerPhone: effectiveOrderData.customerPhone ?? null,
      productName: effectiveOrderData.productName.trim(),
      quantity,
      price,
      pricingMode: resolvedPricingMode,
      unitPrice: resolvedUnitPrice,
      items,
      status: effectiveOrderData.status || 'pending',
      deliveryDate: effectiveOrderData.deliveryDate,
      notes: effectiveOrderData.notes ?? null,
      tags: effectiveOrderData.tags ?? null,
      customerId: effectiveOrderData.customerId ?? null,
      assignedTo: effectiveOrderData.assignedTo ?? null,
      assignedToName: effectiveOrderData.assignedToName ?? null,
      assignedAt: effectiveOrderData.assignedAt ?? null,
      assignedBy: effectiveOrderData.assignedBy ?? null,
      payment: normalizedPayment,
      isExchange,
      exchangeNotes: effectiveOrderData.exchangeNotes ?? null,
      exchangeItems: effectiveOrderData.exchangeItems ?? null,
      cardColor: effectiveOrderData.cardColor ?? null,
      productionWorkflow: {
        currentStep: 'design',
        steps: {
          design: { completed: false },
          approval: { completed: false },
          printing: { completed: false },
          cutting: { completed: false },
          assembly: { completed: false },
          'quality-check': { completed: false },
          packaging: { completed: false },
        },
        startedAt: now,
      },
      version: 1,
      payloadHash: quoteId ? conversionHash : payloadHash,
      creationHashVersion: 2,
      idempotencyKey: candidateOrderId ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      isArchived: Boolean(effectiveOrderData.isArchived),
      archivedAt: effectiveOrderData.archivedAt ?? null,
      archivedBy: effectiveOrderData.archivedBy ?? null,
    };

    const salePayload = {
      id: orderId,
      orderId,
      orderNumber,
      userId: ownerUid,
      assignedTo: createdOrderData.assignedTo,
      assignedToName: createdOrderData.assignedToName,
      customerId: createdOrderData.customerId,
      customerName: createdOrderData.customerName,
      customerPhone: createdOrderData.customerPhone,
      productName: createdOrderData.productName,
      quantity: createdOrderData.quantity,
      amount: createdOrderData.isExchange ? 0 : createdOrderData.price,
      isExchange: Boolean(createdOrderData.isExchange),
      paymentStatus: normalizedPayment?.status || 'pending',
      paidAmount: createdOrderData.isExchange ? 0 : (normalizedPayment?.paidAmount || 0),
      paymentMethod: normalizedPayment?.method ?? null,
      date: now,
      deliveryDate: createdOrderData.deliveryDate,
      status: createdOrderData.status,
      notes: createdOrderData.notes,
      tags: createdOrderData.tags,
      createdAt: now,
      updatedAt: now,
      isDeletedFromOrders: false,
    };

    // 7. Gravações atômicas
    transaction.set(counterRef, { orderCounter: nextCount }, { merge: true });
    transaction.set(orderRef, createdOrderData);
    transaction.set(db.doc(`salesLedger/${orderId}`), salePayload);

    if (initialPaymentEvent) {
      const eventRef = orderRef.collection('paymentEvents').doc();
      transaction.create(eventRef, {
        type: 'payment',
        amount: initialPaymentEvent.amount,
        method: initialPaymentEvent.method,
        notes: initialPaymentEvent.notes,
        occurredAt: initialPaymentEvent.date,
        actorUid: uid,
        source: 'createOrder',
        createdAt: now,
      });
    }

    if (catalogRef) {
      transaction.update(catalogRef, {
        status: 'converted',
        convertedOrderId: orderId,
        updatedAt: now,
      });
    }

    if (quoteRef) {
      transaction.update(quoteRef, {
        status: 'approved',
        orderId,
        orderNumber,
        convertedOrderId: orderId,
        convertedOrderNumber: orderNumber,
        conversionPayloadHash: conversionHash,
        convertedCustomerId: createdOrderData.customerId,
        approvedAt: now,
        updatedAt: now,
      });
    }

    if (customerRef && !isExchange && customerData) {
      const currentOrders = Number.isFinite(customerData.totalOrders) ? customerData.totalOrders : 0;
      const currentSpent = Number.isFinite(customerData.totalSpent) ? customerData.totalSpent : 0;
      transaction.update(customerRef, {
        totalOrders: currentOrders + 1,
        totalSpent: Math.round((currentSpent + price) * 100) / 100,
      });
    }

    return {
      success: true,
      orderId,
      orderNumber,
      alreadyExisted: false,
    };
  });
}

const createOrder = onCall(
  { cors: true, maxInstances: 10 },
  withFirstInvocationSpan('createOrder', handleCreateOrder, () => moduleInitializationMs),
);

/**
 * Checkout Público Confiável (Lojinha Online / Vitrine).
 * Valida produtos, preços oficiais e disponibilidade no servidor e grava de forma atômica e idempotente.
 */
async function handleSubmitPublicCatalogOrder(request, dependencies = {}) {
  const limiter = dependencies.publicCatalogOrderLimiter || getPublicCatalogOrderLimiter();
  const firestore = dependencies.getFirestore || getFirestore;
  const timestamp = dependencies.Timestamp || Timestamp;
  const getClientIp = dependencies.getTrustedClientIp || getTrustedClientIp;
  // 1. Rate Limiting por IP para conter abusos e automações não autorizadas
  const clientIp = getClientIp(request.rawRequest);

  try {
    await limiter.consume(clientIp);
  } catch (_limiterErr) {
    throw new HttpsError(
      'resource-exhausted',
      'Muitas tentativas de pedido em sequência. Por favor, aguarde alguns minutos antes de tentar novamente.'
    );
  }

  const data = request.data || {};
  const { handleSubmitPublicCatalogOrderCore } = require('./publicCatalogOrderCore');
  try {
    return await handleSubmitPublicCatalogOrderCore(data, {
      getFirestore: firestore,
      nowFn: () => timestamp.now(),
    });
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (err?.code) {
      throw new HttpsError(err.code, err.message, err.details);
    }
    throw err;
  }
}

const submitPublicCatalogOrder = onCall({ cors: true, maxInstances: 10 }, handleSubmitPublicCatalogOrder);

const moduleInitializationMs = Number(
  (Number(process.hrtime.bigint() - moduleInitializationStartedAt) / 1e6).toFixed(2),
);

module.exports = {
  submitPublicCatalogOrder,
  handleSubmitPublicCatalogOrder,
  updateComplexOrder,
  backfillSalesLedger,
  handleBackfillSalesLedger,
  validateComplexOrderUpdate,
  assertComplexOrderData,
  buildAuthoritativePaymentHistory,
  compressPaymentHistory,
  handleUpdateComplexOrder,
  createOrder,
  handleCreateOrder,
  assertComplexOrderItems,
  createQuote,
  updateQuote,
  handleCreateQuote,
  handleUpdateQuote,
};
