/**
 * Execução Segura e Validada das Ferramentas de Negócio do Copiloto - Luisices
 */

const { BUSINESS_TIMEZONE, TOOL_LIMITS } = require('./config');
const { calculateRecipePricing, calculateHourlyRate, DEFAULT_PRICING_SETTINGS } = require('./pricing/pricingCalculator');
const { sanitizeCollaboratorInfo, filterOrdersByScope, hasModuleReadPermission } = require('./authorization');
const { resolvePaymentAmounts, sumPaymentCents, normalizePaymentMethod } = require('./financialMath');
const { normalizeQuoteTags, buildQuoteDocumentPayload, assertQuoteEditable, buildQuoteUpdatePayload, MAX_ORDER_ITEMS } = require('./repositories');
const catalogTools = require('./catalogTools');
const { CATALOG_LIST_LIMIT } = require('./catalogLimits');

function getBusinessDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type) => parts.find((entry) => entry.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function normalizeMcpTimestamp(value) {
  if (!value) return '';
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && Number.isFinite(value._seconds)) return new Date(value._seconds * 1000).toISOString();
  return String(value);
}

function isValidDateOnly(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

function isConfirmed(value) {
  return value === true || value === 'true';
}

function normalizeExchangeItemStatusForEdit(status) {
  if (status === undefined) return undefined;
  return status === 'received' ? 'received' : 'promised';
}

function getStoredItemUnitPrice(item) {
  const unitPrice = Number(item?.unitPrice);
  if (Number.isFinite(unitPrice) && unitPrice > 0) return unitPrice;

  const quantity = Number(item?.quantity);
  const subtotal = Number(item?.price);
  if (unitPrice === 0 && Number.isSafeInteger(quantity) && quantity > 0
    && Number.isFinite(subtotal) && subtotal > 0) {
    const subtotalCents = Math.round(subtotal * 100);
    if (Math.abs(subtotal * 100 - subtotalCents) <= 0.001 && subtotalCents % quantity === 0) {
      return (subtotalCents / quantity) / 100;
    }
  }
  return Number.isFinite(unitPrice) ? unitPrice : 0;
}

/**
 * Calcula intervalos de data no fuso do negócio (America/Sao_Paulo - UTC-3)
 */
/**
 * Calcula intervalos de data no fuso do negócio (America/Sao_Paulo - UTC-3) com suporte a meses específicos e rótulos
 */
function getPeriodInterval(period = 'month', baseDate = new Date()) {
  const d = new Date(baseDate);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour12: false,
  });

  const parts = formatter.formatToParts(d);
  const getPart = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  const currentYear = getPart('year');
  const currentMonth = getPart('month'); // 1-12
  const currentDay = getPart('day');

  const spOffset = '-03:00';
  const pad = (n) => String(n).padStart(2, '0');
  const formatBr = (date) => {
    try {
      return new Intl.DateTimeFormat('pt-BR', { timeZone: BUSINESS_TIMEZONE }).format(date);
    } catch {
      return date.toISOString().split('T')[0];
    }
  };

  const MONTH_NAMES_PT = {
    janeiro: 1, jan: 1,
    fevereiro: 2, fev: 2,
    marco: 3, março: 3, mar: 3,
    abril: 4, abr: 4,
    maio: 5, mai: 5,
    junho: 6, jun: 6,
    julho: 7, jul: 7,
    agosto: 8, ago: 8,
    setembro: 9, set: 9,
    outubro: 10, out: 10,
    novembro: 11, nov: 11,
    dezembro: 12, dez: 12,
  };

  const cleanPeriod = String(period || 'month').toLowerCase().trim();

  // 1. Checa se é um mês específico por nome ou chave (ex: "setembro", "setembro 2026", "2026-09", "09/2026")
  let targetYear = currentYear;
  let targetMonth = null;

  const yyyyMmMatch = cleanPeriod.match(/^(\d{4})[-/](\d{1,2})$/);
  const mmYyyyMatch = cleanPeriod.match(/^(\d{1,2})[-/](\d{4})$/);

  if (yyyyMmMatch) {
    targetYear = Number(yyyyMmMatch[1]);
    targetMonth = Number(yyyyMmMatch[2]);
  } else if (mmYyyyMatch) {
    targetMonth = Number(mmYyyyMatch[1]);
    targetYear = Number(mmYyyyMatch[2]);
  } else {
    for (const [mName, mNum] of Object.entries(MONTH_NAMES_PT)) {
      if (cleanPeriod.includes(mName)) {
        targetMonth = mNum;
        const yearInStr = cleanPeriod.match(/\b(20\d{2})\b/);
        if (yearInStr) targetYear = Number(yearInStr[1]);
        break;
      }
    }
  }

  if (targetMonth && targetMonth >= 1 && targetMonth <= 12) {
    const isCurrentMonthAndYear = targetYear === currentYear && targetMonth === currentMonth;
    const lastDayOfMonth = new Date(targetYear, targetMonth, 0).getDate();
    const start = new Date(`${targetYear}-${pad(targetMonth)}-01T00:00:00.000${spOffset}`);
    const end = isCurrentMonthAndYear
      ? d
      : new Date(`${targetYear}-${pad(targetMonth)}-${pad(lastDayOfMonth)}T23:59:59.999${spOffset}`);
    
    const monthNameCapitalized = Object.keys(MONTH_NAMES_PT).find((k) => MONTH_NAMES_PT[k] === targetMonth && k.length > 3) || `Mês ${targetMonth}`;
    const formattedName = monthNameCapitalized.charAt(0).toUpperCase() + monthNameCapitalized.slice(1);

    return {
      startDate: start,
      endDate: end,
      periodLabel: `${formattedName} de ${targetYear} (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
      targetMonth,
      targetYear,
    };
  }

  if (cleanPeriod === 'today' || cleanPeriod === 'hoje') {
    const start = new Date(`${currentYear}-${pad(currentMonth)}-${pad(currentDay)}T00:00:00.000${spOffset}`);
    const end = new Date(`${currentYear}-${pad(currentMonth)}-${pad(currentDay)}T23:59:59.999${spOffset}`);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Hoje (${formatBr(start)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'two_days_ago' || cleanPeriod === 'anteontem') {
    const targetDate = new Date(d.getTime() - 2 * 24 * 60 * 60 * 1000);
    const tParts = formatter.formatToParts(targetDate);
    const tYear = Number(tParts.find((p) => p.type === 'year')?.value || currentYear);
    const tMonth = Number(tParts.find((p) => p.type === 'month')?.value || currentMonth);
    const tDay = Number(tParts.find((p) => p.type === 'day')?.value || currentDay);
    const start = new Date(`${tYear}-${pad(tMonth)}-${pad(tDay)}T00:00:00.000${spOffset}`);
    const end = new Date(`${tYear}-${pad(tMonth)}-${pad(tDay)}T23:59:59.999${spOffset}`);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Anteontem (${formatBr(start)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'yesterday' || cleanPeriod === 'ontem') {
    const yestDate = new Date(d.getTime() - 24 * 60 * 60 * 1000);
    const yParts = formatter.formatToParts(yestDate);
    const yYear = Number(yParts.find((p) => p.type === 'year')?.value || currentYear);
    const yMonth = Number(yParts.find((p) => p.type === 'month')?.value || currentMonth);
    const yDay = Number(yParts.find((p) => p.type === 'day')?.value || currentDay);

    const start = new Date(`${yYear}-${pad(yMonth)}-${pad(yDay)}T00:00:00.000${spOffset}`);
    const end = new Date(`${yYear}-${pad(yMonth)}-${pad(yDay)}T23:59:59.999${spOffset}`);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Ontem (${formatBr(start)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'week' || cleanPeriod === 'semana' || cleanPeriod === 'esta_semana' || cleanPeriod === 'ultimos_7_dias') {
    const start = new Date(d.getTime() - 7 * 24 * 60 * 60 * 1000);
    return {
      startDate: start,
      endDate: d,
      periodLabel: `Últimos 7 dias (${formatBr(start)} a ${formatBr(d)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(d),
    };
  }

  if (cleanPeriod === 'previous_7_days' || cleanPeriod === 'semana_anterior') {
    const end = new Date(d.getTime() - 7 * 24 * 60 * 60 * 1000);
    const start = new Date(d.getTime() - 14 * 24 * 60 * 60 * 1000);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `7 dias anteriores (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'seven_days_before_previous') {
    const end = new Date(d.getTime() - 14 * 24 * 60 * 60 * 1000);
    const start = new Date(d.getTime() - 21 * 24 * 60 * 60 * 1000);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `7 dias antes da semana passada (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'last_month_same_period' || cleanPeriod === 'mes_anterior_mesmo_periodo') {
    const prevMonth = currentMonth === 1 ? 12 : currentMonth - 1;
    const prevYear = currentMonth === 1 ? currentYear - 1 : currentYear;
    const lastDayOfPrevMonth = new Date(prevYear, prevMonth, 0).getDate();
    const comparableDay = Math.min(currentDay, lastDayOfPrevMonth);
    const start = new Date(`${prevYear}-${pad(prevMonth)}-01T00:00:00.000${spOffset}`);
    const timeParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: BUSINESS_TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(d);
    const timePart = (type) => timeParts.find((p) => p.type === type)?.value || '00';
    const end = comparableDay < currentDay
      ? new Date(`${prevYear}-${pad(prevMonth)}-${pad(comparableDay)}T23:59:59.999${spOffset}`)
      : new Date(`${prevYear}-${pad(prevMonth)}-${pad(comparableDay)}T${timePart('hour')}:${timePart('minute')}:${timePart('second')}.999${spOffset}`);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Mês Anterior, mesmo período (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'last_month' || cleanPeriod === 'previous_month' || cleanPeriod === 'mes_passado' || cleanPeriod === 'mes_anterior') {
    const prevMonth = currentMonth === 1 ? 12 : currentMonth - 1;
    const prevYear = currentMonth === 1 ? currentYear - 1 : currentYear;
    const lastDayOfPrevMonth = new Date(prevYear, prevMonth, 0).getDate();
    const start = new Date(`${prevYear}-${pad(prevMonth)}-01T00:00:00.000${spOffset}`);
    const end = new Date(`${prevYear}-${pad(prevMonth)}-${pad(lastDayOfPrevMonth)}T23:59:59.999${spOffset}`);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Mês Anterior (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'month' || cleanPeriod === 'mes' || cleanPeriod === 'este_mes' || cleanPeriod === 'mes_atual') {
    const start = new Date(`${currentYear}-${pad(currentMonth)}-01T00:00:00.000${spOffset}`);
    return {
      startDate: start,
      endDate: d,
      periodLabel: `Mês Atual (${formatBr(start)} a ${formatBr(d)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(d),
    };
  }

  if (cleanPeriod === 'previous_year_same_period' || cleanPeriod === 'ano_anterior_mesmo_periodo') {
    const start = new Date(`${currentYear - 1}-01-01T00:00:00.000${spOffset}`);
    const end = new Date(d.getTime());
    end.setUTCFullYear(end.getUTCFullYear() - 1);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Ano Anterior, mesmo período (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  const specificYearMatch = cleanPeriod.match(/^(20\d{2})$/);
  if (specificYearMatch) {
    const targetYear = Number(specificYearMatch[1]);
    const start = new Date(`${targetYear}-01-01T00:00:00.000${spOffset}`);
    const end = targetYear === currentYear
      ? d
      : new Date(`${targetYear}-12-31T23:59:59.999${spOffset}`);
    return {
      startDate: start,
      endDate: end,
      periodLabel: `Ano ${targetYear} (${formatBr(start)} a ${formatBr(end)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(end),
    };
  }

  if (cleanPeriod === 'year' || cleanPeriod === 'ano' || cleanPeriod === 'este_ano') {
    const start = new Date(`${currentYear}-01-01T00:00:00.000${spOffset}`);
    return {
      startDate: start,
      endDate: d,
      periodLabel: `Ano ${currentYear} (${formatBr(start)} a ${formatBr(d)})`,
      startFormatted: formatBr(start),
      endFormatted: formatBr(d),
    };
  }

  // 'all' / 'todos'
  const startAll = new Date('2020-01-01T00:00:00.000Z');
  return {
    startDate: startAll,
    endDate: new Date('2100-01-01T00:00:00.000Z'),
    periodLabel: 'Todo o Histórico',
    startFormatted: 'Início do sistema',
    endFormatted: formatBr(d),
  };
}

/**
 * Normaliza número de telefone para formato WhatsApp
 */
function normalizePhone(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('55') ? digits : `55${digits}`;
}

/**
 * Validação rigorosa de prazos de entrega no fuso horário do negócio (America/Sao_Paulo)
 */
function validateAndNormalizeDeliveryDate(rawDateString) {
  let rawDate = String(rawDateString || '').trim();
  if (!rawDate) {
    throw new Error('Data de entrega é obrigatória para registrar o pedido.');
  }

  // Normaliza DD/MM/AAAA ou DD-MM-AAAA para AAAA-MM-DD
  const brMatch = rawDate.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (brMatch) {
    const day = brMatch[1].padStart(2, '0');
    const month = brMatch[2].padStart(2, '0');
    const year = brMatch[3];
    rawDate = `${year}-${month}-${day}`;
  }

  const dateMatch = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) {
    throw new Error(`Formato de data de entrega inválido ("${rawDateString}"). Utilize o formato AAAA-MM-DD ou DD/MM/AAAA.`);
  }

  // Obter a data de hoje no fuso horário do negócio
  const todayParts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());

  const getP = (type) => todayParts.find((p) => p.type === type)?.value || '00';
  const todayStr = `${getP('year')}-${getP('month')}-${getP('day')}`;

  if (rawDate < todayStr) {
    throw new Error(
      `Data de entrega inválida (${rawDate}). A data de entrega não pode ser anterior à data de hoje (${todayStr} no horário de Brasília).`
    );
  }

  const isToday = rawDate === todayStr;
  const deliveryTime = new Date(`${rawDate}T12:00:00-03:00`).getTime();
  const todayTime = new Date(`${todayStr}T12:00:00-03:00`).getTime();
  const diffDays = Math.round((deliveryTime - todayTime) / (24 * 60 * 60 * 1000));
  const isUrgent = diffDays <= 1;

  return {
    deliveryDate: rawDate,
    todayStr,
    isToday,
    diffDays,
    isUrgent,
  };
}

function requireMcpModulePermission(scope, module, action, label) {
  if (!scope?.uid) {
    const error = new Error('Usuário não autenticado.');
    error.code = 'unauthenticated';
    throw error;
  }
  const permission = scope.permissions?.[module];
  const allowed = scope.isAdmin || permission === true || (permission && typeof permission === 'object' && permission[action] === true);
  if (!allowed) {
    const error = new Error(`Você não possui permissão para ${label}.`);
    error.code = 'permission-denied';
    throw error;
  }
}

function requireMcpModuleReadPermission(scope, module, label) {
  if (!scope?.uid) {
    const error = new Error('Usuário não autenticado.');
    error.code = 'unauthenticated';
    throw error;
  }
  if (scope.isAdmin) return;
  const hasExplicitModulePerm = Boolean(scope.permissions && Object.prototype.hasOwnProperty.call(scope.permissions, module));
  if (!scope.isEmployee && !hasExplicitModulePerm) return;
  const permission = scope.permissions?.[module];
  const allowed = permission === true || (permission && typeof permission === 'object' && permission.view === true);
  if (!allowed) {
    const error = new Error(`Você não possui permissão para ${label}.`);
    error.code = 'permission-denied';
    throw error;
  }
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function buildOrderPricingFromQuoteItems(rawItems, totalPrice) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return null;
  const items = rawItems.map((i) => ({
    name: String(i?.name || 'Item').trim() || 'Item',
    quantity: Math.max(1, Math.round(Number(i?.quantity) || 1)),
    unitPrice: i?.isGift === true ? 0 : Math.max(0, roundMoney(Number(i?.unitPrice) || 0)),
    isGift: i?.isGift === true,
  }));
  const lineTotalsCents = items.map((item) => (item.isGift ? 0 : Math.round(roundMoney(item.quantity * item.unitPrice) * 100)));
  const subtotalCents = lineTotalsCents.reduce((sum, cents) => sum + cents, 0);
  const totalCents = Math.round(roundMoney(totalPrice) * 100);
  const allocatedLineCents = [...lineTotalsCents];
  if (subtotalCents > 0 && subtotalCents !== totalCents) {
    const denominator = BigInt(subtotalCents);
    const shares = lineTotalsCents.map((lineCents) => {
      const numerator = BigInt(lineCents) * BigInt(totalCents);
      return {
        cents: Number(numerator / denominator),
        remainder: numerator % denominator,
      };
    });
    shares.forEach((share, index) => {
      allocatedLineCents[index] = share.cents;
    });
    const remainingCents = totalCents - allocatedLineCents.reduce((sum, cents) => sum + cents, 0);
    const largestRemainders = shares
      .map((share, index) => ({ index, remainder: share.remainder }))
      .sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
    for (let i = 0; i < remainingCents; i += 1) {
      allocatedLineCents[largestRemainders[i].index] += 1;
    }
  }
  const orderItems = items.map((item, index) => {
    const price = item.isGift ? 0 : allocatedLineCents[index] / 100;
    return {
      name: item.name,
      quantity: item.quantity,
      // Unit price is a cent-rounded display value. The line subtotal remains
      // authoritative so quantities such as 3 × R$ 33,33 can still total R$ 100,00.
      unitPrice: item.isGift ? 0 : Math.round((price / item.quantity + Number.EPSILON) * 100) / 100,
      price,
      ...(item.isGift ? { isGift: true } : {}),
    };
  });
  const singleItem = orderItems.length === 1;
  return {
    items: orderItems,
    unitPrice: singleItem ? orderItems[0].unitPrice : null,
    pricingMode: singleItem ? 'unit' : 'items',
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function getMcpIdempotencyContext(db, scope, toolName, key, args) {
  const idempotencyKey = typeof key === 'string' ? key.trim() : '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    const error = new Error('Informe uma chave de idempotência válida com 8 a 128 caracteres.');
    error.code = 'invalid-argument';
    throw error;
  }
  const crypto = require('crypto');
  const operationId = crypto.createHash('sha256').update(`${scope.uid}:${toolName}:${idempotencyKey}`).digest('hex');
  const payload = { ...args };
  delete payload.idempotencyKey;
  const payloadHash = crypto.createHash('sha256').update(canonicalJson(payload)).digest('hex');
  return { ref: db.collection('mcpIdempotency').doc(operationId), payloadHash };
}

function readIdempotentResult(snapshot, payloadHash) {
  if (!snapshot.exists) return null;
  const previous = snapshot.data() || {};
  if (previous.payloadHash !== payloadHash) {
    const error = new Error('Esta chave de idempotência já foi usada com outros dados. Gere uma nova chave para uma operação diferente.');
    error.code = 'already-exists';
    throw error;
  }
  if (!previous.completed || !previous.result) {
    const error = new Error('Esta operação ainda está sendo processada. Repita a chamada com a mesma chave em alguns instantes.');
    error.code = 'failed-precondition';
    throw error;
  }
  return previous.result;
}

class AiToolsExecutor {
  constructor(repositories) {
    this.repos = repositories;
  }

  /**
   * Resolução de telefone de cliente com tratamento de homônimos (R09)
   */
  async resolveCustomerIdentity(customerName, existingPhone, scope) {
    const phone = normalizePhone(existingPhone);
    // Telefone explícito já identifica o destinatário declarado do rascunho.
    if (phone.length >= 12 || !customerName || typeof customerName !== 'string') return { phone, ambiguous: false };
    const clean = customerName.trim().toLowerCase();
    const result = await this.repos.getScopedCustomers(scope, { searchTerm: clean });
    const matches = result.customers || [];
    const exact = matches.filter((customer) => String(customer.name || '').toLowerCase().trim() === clean);
    let candidates = exact.length ? exact : matches;
    if (phone) candidates = candidates.filter((customer) => normalizePhone(customer.phone) === phone);
    const ambiguous = candidates.length > 1 || Boolean(result.hasMore);
    return { phone: ambiguous ? '' : phone || normalizePhone(candidates[0]?.phone), ambiguous };
  }

  async resolveCustomerPhone(customerName, existingPhone, scope) {
    return (await this.resolveCustomerIdentity(customerName, existingPhone, scope)).phone;
  }

  /**
   * Ferramenta 1: Resumo Financeiro Exato (IA-02 & R13)
   */
  async executeFinancialSummary(args = {}, scope) {
    const validatedArgs = typeof args === 'object' && args !== null ? args : { period: String(args || 'month') };
    const period = validatedArgs.period || 'month';
    const interval = getPeriodInterval(period);
    const { startDate, endDate } = interval;
    const useCreatedAtRange = period !== 'all'
      && startDate instanceof Date && !Number.isNaN(startDate.getTime())
      && endDate instanceof Date && !Number.isNaN(endDate.getTime());
    const ordersOptions = useCreatedAtRange
      ? { skipCache: true, createdAtRange: { start: startDate, end: endDate }, includeMissingCreatedAt: true }
      : { skipCache: true };

    const needsTeamLookup = Boolean(scope.isAdmin && validatedArgs.userIdentifier);
    const [initialOrders, team] = await Promise.all([
      this.repos.getScopedOrders(scope, ordersOptions),
      needsTeamLookup ? this.repos.getTeamMembers() : Promise.resolve(null),
    ]);
    let orders = initialOrders;

    // Filtro por colaborador específico (apenas admin pode auditar outro colaborador)
    if (needsTeamLookup) {
      const term = String(validatedArgs.userIdentifier).trim().toLowerCase();
      let target = team.find(
        (m) =>
          m.name.toLowerCase().includes(term) ||
          m.email.toLowerCase().includes(term) ||
          m.uid.toLowerCase() === term ||
          term.includes(m.email.toLowerCase()) ||
          (m.email && term.includes(m.email.toLowerCase().split('@')[0]))
      );

      if (!target) {
        const matchingOrder = orders.find(
          (o) =>
            (o.userId && o.userId.toLowerCase() === term) ||
            (o.createdBy && o.createdBy.toLowerCase() === term) ||
            (o.assignedTo && o.assignedTo.toLowerCase() === term) ||
            (o.createdByName && o.createdByName.toLowerCase().includes(term)) ||
            (o.assignedToName && o.assignedToName.toLowerCase().includes(term))
        );
        if (matchingOrder) {
          const uid = matchingOrder.userId || matchingOrder.createdBy || matchingOrder.assignedTo;
          target = {
            uid,
            name: matchingOrder.createdByName || matchingOrder.assignedToName || term,
            email: term.includes('@') ? term : '',
          };
        }
      }

      if (target) {
        const uid = String(target.uid);
        orders = orders.filter((o) => o.userId === uid || o.createdBy === uid || o.assignedTo === uid);
      } else {
        return {
          period,
          userIdentifier: validatedArgs.userIdentifier,
          collaboratorNotFound: true,
          faturamentoRealizado: 0,
          volumeTotalEmitido: 0,
          totalRecebido: 0,
          totalPendenteReceber: 0,
          ticketMedio: 0,
          taxaConversao: 0,
          pedidosConcluidos: 0,
          pedidosEmProducao: 0,
          pedidosPendentes: 0,
          pedidosCancelados: 0,
          totalPedidosValidos: 0,
        };
      }
    }

    const filtered = orders.filter((o) => {
      if (o.isDeleted) return false;
      if (period === 'all') return true;
      const orderDate = new Date(o.createdAt || NaN);
      return orderDate >= startDate && orderDate <= endDate;
    });

    const validOrders = filtered.filter((o) => o.status !== 'cancelled');
    const completedOrders = filtered.filter((o) => o.status === 'completed');
    const inProgressOrders = filtered.filter((o) => o.status === 'in-progress');
    const pendingOrders = filtered.filter((o) => o.status === 'pending');
    const cancelledOrders = filtered.filter((o) => o.status === 'cancelled');

    const realizedRevenue = completedOrders.reduce((sum, o) => sum + (o.isExchange ? 0 : (Number(o.totalPrice) || 0)), 0);
    const grossIssuedVolume = validOrders.reduce((sum, o) => sum + (o.isExchange ? 0 : (Number(o.totalPrice) || 0)), 0);
    const totalReceived = sumPaymentCents(validOrders, 'paidCents') / 100;
    const pendingReceivables = sumPaymentCents(validOrders, 'remainingCents') / 100;

    const averageTicket = completedOrders.length > 0
      ? realizedRevenue / completedOrders.length
      : validOrders.length > 0
        ? grossIssuedVolume / validOrders.length
        : 0;
    const largestValidOrderValue = validOrders.reduce(
      (largest, order) => Math.max(largest, order.isExchange ? 0 : (Number(order.totalPrice) || 0)),
      0,
    );
    const cancelledVolume = cancelledOrders.reduce(
      (sum, order) => sum + (order.isExchange ? 0 : (Number(order.totalPrice) || 0)),
      0,
    );

    const conversionRate = validOrders.length > 0 ? (completedOrders.length / validOrders.length) * 100 : 0;

    return {
      period,
      periodLabel: interval.periodLabel,
      intervaloDatas: {
        inicio: interval.startFormatted,
        fim: interval.endFormatted,
      },
      criterioFiltro: period === 'all' ? 'Todo o histórico, sem filtro de datas' : 'Data de criação do pedido (createdAt); sem data válida excluído do intervalo',
      selectionDateField: period === 'all' ? null : 'createdAt',
      paymentDateBasis: 'not_available',
      paymentScopeNotice: 'Pagamentos acumulados nos pedidos selecionados, inclusive registrados depois do período. Esta consulta não apura entradas de caixa por data de recebimento.',
      excludedMissingCreationDate: period === 'all' ? 0 : orders.filter((o) => !o.isDeleted && o.status !== 'cancelled' && !Number.isFinite(new Date(o.createdAt || NaN).getTime())).length,
      faturamentoRealizado: Number(realizedRevenue.toFixed(2)),
      volumeTotalEmitido: Number(grossIssuedVolume.toFixed(2)),
      totalRecebido: Number(totalReceived.toFixed(2)),
      totalPendenteReceber: Number(pendingReceivables.toFixed(2)),
      ticketMedio: Number(averageTicket.toFixed(2)),
      taxaConversao: Number(conversionRate.toFixed(1)),
      pedidosCriadosNoPeriodo: filtered.length,
      pedidosConcluidos: completedOrders.length,
      pedidosEmProducao: inProgressOrders.length,
      pedidosPendentes: pendingOrders.length,
      pedidosCancelados: cancelledOrders.length,
      totalPedidosValidos: validOrders.length,
      maiorPedidoValido: Number(largestValidOrderValue.toFixed(2)),
      concentracaoMaiorPedidoPercent: grossIssuedVolume > 0
        ? Number(((largestValidOrderValue / grossIssuedVolume) * 100).toFixed(1))
        : 0,
      volumeCancelado: Number(cancelledVolume.toFixed(2)),
    };
  }

  /**
   * Ferramenta 2: Daily Briefing
   */
  async executeDailyBriefing(args, scope) {
    const orders = (await this.repos.getScopedOrders(scope, { skipCache: true })).filter((o) => !o.isDeleted);
    const todayDate = args?.date ? String(args.date).trim() : getBusinessDate();
    if (!isValidDateOnly(todayDate)) {
      const error = new Error('A data de referência deve usar o formato AAAA-MM-DD.');
      error.code = 'invalid-argument';
      throw error;
    }

    const delayedOrders = orders.filter(
      (o) =>
        o.deliveryDate &&
        o.deliveryDate < todayDate &&
        o.status !== 'completed' &&
        o.status !== 'cancelled'
    );
    const todayDeliveries = orders.filter(
      (o) => o.deliveryDate === todayDate && o.status !== 'completed' && o.status !== 'cancelled'
    );
    // Entregas previstas para todayDate que já estão com status 'completed'
    // (não representa necessariamente pedidos concluídos na data atual).
    const completedTodayDeliveries = orders.filter(
      (o) => o.deliveryDate === todayDate && o.status === 'completed'
    );
    const inProgressOrders = orders.filter((o) => o.status === 'in-progress');
    const completedOrders = orders.filter((o) => o.status === 'completed');
    const validOrders = orders.filter((o) => o.status !== 'cancelled');

    const pendingPaymentOrders = validOrders.filter((order) => resolvePaymentAmounts(order).remainingCents > 0);
    const pendingPaymentTotal = sumPaymentCents(validOrders, 'remainingCents') / 100;
    const realizedRevenue = completedOrders.reduce((acc, curr) => acc + (curr.isExchange ? 0 : (Number(curr.totalPrice) || 0)), 0);
    const totalReceived = sumPaymentCents(validOrders, 'paidCents') / 100;

    return {
      todayDate,
      delayedCount: delayedOrders.length,
      delayedOrders: delayedOrders.slice(0, 5),
      todayDeliveriesCount: todayDeliveries.length,
      todayDeliveries: todayDeliveries.slice(0, 5),
      completedTodayCount: completedTodayDeliveries.length,
      inProgressCount: inProgressOrders.length,
      completedCount: completedOrders.length,
      pendingPaymentCount: pendingPaymentOrders.length,
      pendingPaymentTotal: Number(pendingPaymentTotal.toFixed(2)),
      realizedRevenue: Number(realizedRevenue.toFixed(2)),
      totalReceived: Number(totalReceived.toFixed(2)),
    };
  }

  /**
   * Ferramenta 3: Consulta de Pedidos com Filtro e Paginação
   */
  async executeQueryOrdersView(args = {}, scope) {
    const limit = Math.min(Math.max(Number(args.limit) || TOOL_LIMITS.ORDERS_PAGE_LIMIT, 1), 50);
    const requestedPaymentStatus = args.paymentStatus == null
      ? 'all'
      : String(args.paymentStatus).toLowerCase().trim();
    if (!['all', 'paid', 'pending', 'partial', 'unpaid'].includes(requestedPaymentStatus)) {
      const error = new Error('Status de pagamento inválido para consulta de pedidos.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (requestedPaymentStatus !== 'all' && Array.isArray(scope?.mcpScopes)) {
      const canReadPaymentDetails = scope.mcpScopes.includes('*')
        || scope.mcpScopes.includes('payments:read')
        || scope.mcpScopes.includes('financial:read');
      if (!canReadPaymentDetails) {
        const error = new Error('Permissão insuficiente: filtrar por status de pagamento requer o escopo payments:read ou financial:read.');
        error.code = 'permission-denied';
        throw error;
      }
    }

    // Otimização de performance: busca apenas a janela necessária no Firestore
    const hasStatusFilter = args.status && !['all', 'todos'].includes(String(args.status).toLowerCase().trim());
    const hasPaymentStatusFilter = requestedPaymentStatus !== 'all';
    const hasHistoryFilter = Boolean(args.searchTerm || args.startDate || args.endDate || hasStatusFilter || hasPaymentStatusFilter);
    const searchTerm = String(args.searchTerm || '').trim();
    const exactOrderNumber = /^#[A-Za-z0-9][A-Za-z0-9-]*$/.test(searchTerm) && !args.startDate && !args.endDate;
    const maxLimit = hasHistoryFilter ? 5000 : Math.max(limit * 2, 50);
    let orders;
    if (exactOrderNumber && typeof this.repos.getScopedOrderSummary === 'function') {
      const order = await this.repos.getScopedOrderSummary(scope, searchTerm);
      orders = order ? [order] : [];
    } else {
      orders = await this.repos.getScopedOrders(scope, { maxLimit, allowPartial: !hasHistoryFilter, skipCache: true });
    }
    let filtered = orders;

    const statusAliases = {
      all: 'all',
      todos: 'all',
      pending: 'pending',
      pendente: 'pending',
      'in-progress': 'in-progress',
      in_progress: 'in-progress',
      em_producao: 'in-progress',
      'em produção': 'in-progress',
      'em producao': 'in-progress',
      completed: 'completed',
      concluido: 'completed',
      concluído: 'completed',
      entregue: 'completed',
      delivered: 'completed',
      cancelled: 'cancelled',
      canceled: 'cancelled',
      cancelado: 'cancelled',
      cancelada: 'cancelled',
      atrasado: 'overdue',
    };
    const requestedStatus = args.status == null ? 'all' : statusAliases[String(args.status).toLowerCase().trim()];
    if (!requestedStatus) {
      const error = new Error('Status inválido para consulta de pedidos.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (requestedStatus === 'overdue') {
      const today = getBusinessDate();
      filtered = filtered.filter((o) => o.deliveryDate && o.deliveryDate < today && !['completed', 'cancelled'].includes(o.status));
    } else if (requestedStatus !== 'all') {
      filtered = filtered.filter((o) => o.status === requestedStatus);
    }

    if (requestedPaymentStatus !== 'all') {
      const getNormalizedPaymentStatus = (order) => {
        const raw = order?.paymentStatus ?? order?.payment?.status;
        if (raw != null && String(raw).trim() !== '') {
          return String(raw).toLowerCase().trim();
        }
        const totalPrice = Number(order?.totalPrice ?? order?.price ?? order?.payment?.totalAmount ?? 0) || 0;
        const paidAmount = Number(order?.paidAmount ?? order?.payment?.paidAmount ?? 0) || 0;
        if (totalPrice > 0 && paidAmount >= totalPrice) return 'paid';
        if (paidAmount > 0) return 'partial';
        return 'pending';
      };

      if (requestedPaymentStatus === 'unpaid') {
        filtered = filtered.filter((o) => {
          const normalizedPayment = getNormalizedPaymentStatus(o);
          const remaining = Number(o?.remainingAmount ?? o?.payment?.remainingAmount ?? 0);
          return normalizedPayment === 'pending'
            || normalizedPayment === 'partial'
            || (Number.isFinite(remaining) && remaining > 0);
        });
      } else {
        filtered = filtered.filter((o) => getNormalizedPaymentStatus(o) === requestedPaymentStatus);
      }
    }

    const startDate = args.startDate ? String(args.startDate).trim() : '';
    const endDate = args.endDate ? String(args.endDate).trim() : '';
    if ((startDate && !isValidDateOnly(startDate)) || (endDate && !isValidDateOnly(endDate))) {
      const error = new Error('As datas devem usar o formato AAAA-MM-DD.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (startDate) filtered = filtered.filter((o) => o.deliveryDate && o.deliveryDate >= startDate);
    if (endDate) filtered = filtered.filter((o) => o.deliveryDate && o.deliveryDate <= endDate);
    if (args.searchTerm) {
      const term = String(args.searchTerm).toLowerCase().trim();
      const phoneDigits = term.replace(/\D/g, '');
      filtered = filtered.filter((o) => {
        const numMatch = String(o.orderNumber || '').toLowerCase().includes(term);
        const nameMatch = String(o.customerName || '').toLowerCase().includes(term);
        const prodMatch = String(o.productName || o.productSummary || '').toLowerCase().includes(term);
        const phoneMatch = phoneDigits && String(o.customerPhone || '').replace(/\D/g, '').includes(phoneDigits);
        return numMatch || nameMatch || prodMatch || phoneMatch;
      });
    }

    const sortBy = args.sortBy == null ? null : String(args.sortBy).trim();
    if (sortBy && !['remainingAmount', 'totalPrice', 'deliveryDate'].includes(sortBy)) {
      const error = new Error('Ordenação inválida para consulta de pedidos.');
      error.code = 'invalid-argument';
      throw error;
    }
    const sortDirection = args.sortDirection === 'asc' ? 1 : -1;
    if (sortBy) {
      const numericValue = (order) => {
        if (sortBy === 'remainingAmount') {
          return Number(order?.remainingAmount ?? order?.payment?.remainingAmount ?? 0) || 0;
        }
        return Number(order?.totalPrice ?? order?.price ?? order?.payment?.totalAmount ?? 0) || 0;
      };
      filtered = [...filtered].sort((a, b) => {
        if (sortBy === 'deliveryDate') {
          const aDate = String(a.deliveryDate || '9999-12-31');
          const bDate = String(b.deliveryDate || '9999-12-31');
          return sortDirection * aDate.localeCompare(bDate)
            || String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''));
        }
        return sortDirection * (numericValue(a) - numericValue(b))
          || String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''));
      });
    }
    const offset = Math.min(Math.max(Number(args.offset) || 0, 0), 5000);
    // Uso interno do Copiloto (fora do schema MCP): teto ampliado para
    // UMA leitura em lote (agregações), em vez de repetir a varredura
    // completa a cada página. O conjunto já passou pelos mesmos filtros
    // de escopo/pagamento; o corte continua declarado em hasMore.
    const bulkLimit = args.maxResults == null
      ? null
      : Math.min(Math.max(Number(args.maxResults) || 0, 0), 500);
    const sliceLimit = bulkLimit != null && bulkLimit > 0 ? bulkLimit : limit;
    return {
      orders: filtered.slice(offset, offset + sliceLimit),
      totalFound: filtered.length,
      hasMore: filtered.length > offset + sliceLimit,
      // Com filtro, a leitura vai até 5000 e estoura em vez de truncar;
      // sem filtro a janela pode ser parcial e isso precisa ser declarado.
      isPartial: !hasHistoryFilter && orders.length >= maxLimit,
    };
  }

  /** Agenda limitada por janela e por propriedade do pedido para reduzir leituras. */
  async executeQueryDeliverySchedule(args = {}, scope) {
    // Leitura: mesmo gate leniente das demais leituras (pricing/quotes).
    // No MCP, o escopo orders:read já exigiu o módulo; aqui o Copiloto
    // pré-checa a permissão e o isolamento por dono continua valendo.
    requireMcpModuleReadPermission(scope, 'orders', 'consultar a agenda de entregas');
    const startDate = String(args.startDate || '').trim();
    const endDate = String(args.endDate || '').trim();
    if (!isValidDateOnly(startDate) || !isValidDateOnly(endDate)) {
      const error = new Error('Informe as datas no formato AAAA-MM-DD.');
      error.code = 'invalid-argument';
      throw error;
    }
    const spanDays = (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000;
    if (spanDays < 0 || spanDays > 30) {
      const error = new Error('O período deve ser válido e ter no máximo 31 dias.');
      error.code = 'invalid-argument';
      throw error;
    }
    const status = args.status || 'all';
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
    const requestedOffset = Math.min(Math.max(Number(args.offset) || 0, 0), 5000);
    const statusAliases = { pending: 'pending', pendente: 'pending', received: 'pending', recebido: 'pending', in_contact: 'pending', 'in-progress': 'in-progress', in_progress: 'in-progress', em_producao: 'in-progress', 'em produção': 'in-progress', 'em producao': 'in-progress', 'em-andamento': 'in-progress', em_andamento: 'in-progress', producao: 'in-progress', produção: 'in-progress', completed: 'completed', concluido: 'completed', concluído: 'completed', delivered: 'completed', entregue: 'completed', pronto: 'completed', finished: 'completed', cancelled: 'cancelled', canceled: 'cancelled', cancelado: 'cancelled', cancelada: 'cancelled' };
    // Exclusão opt-in de status: só se aplica quando o chamador pede
    // (planner do Copiloto oculta cancelados em "entregas da semana",
    // como o daily_briefing). Sem o argumento, o comportamento é o de
    // sempre — o default 'all' do MCP/Gemini continua mostrando todos
    // os status, cancelados inclusive.
    const canonicalStatuses = new Set(['pending', 'in-progress', 'completed', 'cancelled']);
    const excludeStatuses = Array.isArray(args.excludeStatuses)
      ? [...new Set(args.excludeStatuses
        .map((value) => statusAliases[String(value ?? '').toLowerCase().trim()] || String(value ?? '').toLowerCase().trim())
        .filter((value) => canonicalStatuses.has(value)))]
      : [];
    // A leitura avança com a paginação: buscar sempre os primeiros 100
    // tornava itens além do 100 inalcançáveis via "mostra mais". Com
    // ordenação por valor/saldo, a janela completa (teto explícito de
    // 5000, declarado em isPartial) é buscada antes de ordenar, para a
    // sequência ser estável entre páginas. Com exclusão de status ativa
    // vale o mesmo: a janela completa é buscada até o teto, senão
    // registros excluídos ocupando as primeiras leituras esconderiam
    // entregas válidas além delas.
    const sortsByValue = args.sortBy === 'remainingAmount' || args.sortBy === 'totalPrice';
    const queryLimit = sortsByValue || excludeStatuses.length
      ? 5000
      : Math.min(5000, Math.max(100, requestedOffset + limit + 1));
    const fetched = await this.repos.getScopedOrdersByDeliveryDate(scope, {
      startDate,
      endDate,
      limit: queryLimit,
    });
    const authorized = filterOrdersByScope(fetched, scope)
      .filter((order) => !order.isDeleted)
      .filter((order) => String(order.deliveryDate || '').slice(0, 10) >= startDate && String(order.deliveryDate || '').slice(0, 10) <= endDate)
      .filter((order) => status === 'all' || statusAliases[String(order.rawStatus ?? order.status ?? 'pending').toLowerCase().trim()] === status)
      .filter((order) => !excludeStatuses.includes(statusAliases[String(order.rawStatus ?? order.status ?? 'pending').toLowerCase().trim()] || 'unknown'))
      .sort((a, b) => String(a.deliveryDate).localeCompare(String(b.deliveryDate)) || String(a.orderNumber).localeCompare(String(b.orderNumber)));
    // Chamador interno (Copiloto) já passou pelo gate estrito de
    // orders.view acima; no MCP, saldo exige escopo de pagamento.
    const canReadPayments = scope.mcpScopes?.includes('payments:read')
      || scope.mcpScopes?.includes('financial:read')
      || !Array.isArray(scope.mcpScopes);
    const sortBy = args.sortBy == null ? null : String(args.sortBy).trim();
    if (sortBy && !['remainingAmount', 'totalPrice', 'deliveryDate'].includes(sortBy)) {
      const error = new Error('Ordenação inválida para agenda de entregas.');
      error.code = 'invalid-argument';
      throw error;
    }
    const sortDirection = args.sortDirection === 'asc' ? 1 : -1;
    const sorted = sortBy && sortBy !== 'deliveryDate'
      ? [...authorized].sort((a, b) => {
        const value = (order) => (sortBy === 'remainingAmount'
          ? Number(order.remainingAmount ?? 0) || 0
          : Number(order.totalPrice ?? 0) || 0);
        return sortDirection * (value(a) - value(b))
          || String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''));
      })
      : authorized;
    const offset = requestedOffset;
    const orders = sorted.slice(offset, offset + limit).map((order) => ({
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      productName: order.productName,
      quantity: order.quantity,
      deliveryDate: String(order.deliveryDate || '').slice(0, 10),
      status: statusAliases[String(order.rawStatus ?? order.status ?? 'pending').toLowerCase().trim()] || 'unknown',
      ...(canReadPayments ? { totalPrice: order.totalPrice, paidAmount: order.paidAmount, remainingAmount: order.remainingAmount } : {}),
    }));
    return {
      startDate,
      endDate,
      orders,
      totalFound: authorized.length,
      hasMore: authorized.length > offset + limit || fetched.length >= queryLimit,
      isPartial: fetched.length >= queryLimit,
    };
  }

  /** Histórico restrito ao cliente autorizado e aos pedidos visíveis ao usuário. */
  async executeGetCustomerHistory(args = {}, scope) {
    // MCP: permissão estrita de módulo, como sempre. Interno (Copiloto):
    // a leitura leniente de módulo — proprietário (role user) sem a chave
    // do módulo consulta os próprios clientes (isolamento por dono segue
    // valendo); funcionário continua deny-by-default sem a permissão.
    if (Array.isArray(scope.mcpScopes)) {
      requireMcpModulePermission(scope, 'customers', 'view', 'consultar o histórico do cliente');
    } else if (!hasModuleReadPermission(scope, 'customers')) {
      const error = new Error('Você não possui permissão para consultar o histórico do cliente.');
      error.code = 'permission-denied';
      throw error;
    }
    const customer = await this.repos.getScopedCustomerDocument(scope, String(args.customerId || ''));
    if (!customer || customer.data.deletedAt || customer.data.isDeleted) {
      const error = new Error('Cliente não encontrado ou sem permissão para consultá-lo.');
      error.code = 'not-found';
      throw error;
    }
    const db = this.repos.db;
    const customerName = String(customer.data.name || customer.data.fullName || '').trim();
    const customerPhone = String(customer.data.phone || customer.data.whatsapp || '').replace(/\D/g, '');
    // Chamador MCP: autorização vem dos escopos OAuth. Chamador interno
    // (Copiloto) não tem mcpScopes: a autorização vem das permissões de
    // módulo do perfil, como nas demais rotas internas — sem isso, até o
    // admin recebia o histórico sem valores e o funcionário com
    // orders.view caía em ordersPermissionRequired.
    const isMcpCaller = Array.isArray(scope.mcpScopes);
    const canReadOrders = isMcpCaller
      ? scope.mcpScopes.includes('*') || scope.mcpScopes.includes('orders:read')
      : scope.isAdmin || hasModuleReadPermission(scope, 'orders');
    if (!canReadOrders) {
      return {
        customer: { id: customer.id, name: customerName, phone: customer.data.phone || customer.data.whatsapp || '', city: customer.data.city || '' },
        orders: [],
        totalFound: 0,
        hasMore: false,
        ordersPermissionRequired: 'orders:read',
      };
    }
    const queries = [db.collection('orders').where('customerId', '==', customer.id).limit(100).get()];
    // Compatibilidade com pedidos antigos sem customerId: fallback com nome e telefone exatos.
    if (customerName && customerPhone) {
      queries.push(db.collection('orders').where('customerName', '==', customerName).limit(100).get());
    }
    const snapshots = await Promise.all(queries);
    const unique = new Map();
    snapshots.flatMap((snapshot) => snapshot.docs || []).forEach((doc) => unique.set(doc.id, doc));
    const visible = filterOrdersByScope(Array.from(unique.values(), (doc) => ({ ...(doc.data() || {}), id: doc.id })), scope)
      .filter((order) => order.customerId === customer.id || (
        String(order.customerName || '').trim() === customerName &&
        (!customerPhone || String(order.customerPhone || '').replace(/\D/g, '') === customerPhone)
      ))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 20);
    const canReadPayments = isMcpCaller
      ? scope.mcpScopes.includes('*') || scope.mcpScopes.includes('payments:read') || scope.mcpScopes.includes('financial:read')
      : canReadOrders;
    return {
      customer: { id: customer.id, name: customerName, phone: customer.data.phone || customer.data.whatsapp || '', city: customer.data.city || '' },
      orders: visible.slice(0, limit).map((order) => ({
        orderNumber: order.orderNumber || order.id,
        productName: order.productName || order.productSummary || '',
        quantity: Number(order.quantity) || 1,
        deliveryDate: order.deliveryDate || null,
        status: order.status || 'pending',
        createdAt: normalizeMcpTimestamp(order.createdAt) || null,
        ...(canReadPayments ? {
          totalPrice: Number(order.price ?? order.totalPrice ?? order.payment?.totalAmount) || 0,
          paidAmount: Number(order.payment?.paidAmount ?? order.paidAmount) || 0,
          remainingAmount: Number(order.payment?.remainingAmount ?? order.remainingAmount) || 0,
        } : {}),
      })),
      totalFound: visible.length,
      hasMore: visible.length > limit || snapshots.some((snapshot) => (snapshot.docs || []).length === 100),
    };
  }

  /**
   * Ferramenta 4: Consulta de Clientes
   */
  async executeQueryCustomers(args = {}, scope) {
    const hasExplicitUserIdentifier = Boolean(args.userIdentifier);
    const [customersResult, prefetchedTeam, prefetchedOrders] = hasExplicitUserIdentifier
      ? await Promise.all([
          this.repos.getScopedCustomers(scope, args),
          this.repos.getTeamMembers(),
          this.repos.getScopedOrders(scope, { skipCache: true }),
        ])
      : [await this.repos.getScopedCustomers(scope, args), null, null];

    // Se a busca tradicional retornou vazio ou se foi explicitado um colaborador (userIdentifier),
    // verifica se o termo de busca refere-se a um membro da equipe para listar os clientes atendidos por ele através dos pedidos!
    const userIdentifier = args.userIdentifier || args.searchTerm;
    if (userIdentifier && (customersResult.customers.length === 0 || args.userIdentifier)) {
      const term = String(userIdentifier).trim().toLowerCase();
      const team = prefetchedTeam ?? await this.repos.getTeamMembers();
      const matchedMember = team.find((m) =>
        m.name.toLowerCase().includes(term) ||
        m.email.toLowerCase().includes(term) ||
        m.uid.toLowerCase() === term ||
        term.includes(m.email.toLowerCase()) ||
        (m.email && term.includes(m.email.toLowerCase().split('@')[0]))
      );

      if (matchedMember || args.userIdentifier) {
        const uid = matchedMember ? String(matchedMember.uid) : term;
        const allOrders = prefetchedOrders ?? await this.repos.getScopedOrders(scope, { skipCache: true });
        const collaboratorOrders = allOrders.filter((o) =>
          o.userId === uid ||
          o.createdBy === uid ||
          o.assignedTo === uid ||
          (o.createdByName && o.createdByName.toLowerCase().includes(term)) ||
          (o.assignedToName && o.assignedToName.toLowerCase().includes(term))
        );

        if (collaboratorOrders.length > 0) {
          const map = new Map();
          collaboratorOrders.forEach((o) => {
            const name = (o.customerName || '').trim();
            if (!name || name.toLowerCase() === 'cliente não informado') return;
            const key = name.toLowerCase();
            const existing = map.get(key) || {
              id: `cust-${key.replace(/[^a-z0-9]/g, '-')}`,
              name,
              phone: o.customerPhone || '',
              city: '',
              totalOrders: 0,
              totalSpent: 0,
              recentProducts: [],
              collaborator: matchedMember ? matchedMember.name : term,
            };
            existing.totalOrders += 1;
            existing.totalSpent += Number(o.totalPrice) || 0;
            if (!existing.phone && o.customerPhone) existing.phone = o.customerPhone;
            const pName = o.productSummary || o.productName;
            if (pName && !existing.recentProducts.includes(pName) && existing.recentProducts.length < 3) {
              existing.recentProducts.push(pName);
            }
            map.set(key, existing);
          });

          const derivedCustomers = Array.from(map.values())
            .sort((a, b) => b.totalOrders - a.totalOrders || b.totalSpent - a.totalSpent);

          if (derivedCustomers.length > 0) {
            const limit = Math.min(Math.max(Number(args.limit) || TOOL_LIMITS.CUSTOMERS_PAGE_LIMIT, 1), 50);
            return {
              customers: derivedCustomers.slice(0, limit),
              totalScoped: derivedCustomers.length,
              totalFiltered: derivedCustomers.length,
              isFiltered: true,
              hasMore: derivedCustomers.length > limit,
              collaboratorFound: matchedMember
                ? sanitizeCollaboratorInfo(matchedMember, scope)
                : { identifier: term },
            };
          }
        }
      }
    }

    return customersResult;
  }

  /**
   * Ferramenta 5: Estimativa de Precificação com Configurações Reais e Diluição de Setup (IA-04 & R08)
   */
  async executePricingEstimate(args = {}, scope) {
    // Ausência usa uma premissa identificada; valores presentes inválidos falham.
    const inputs = {};
    const labels = {
      quantity: 'Quantidade', rawMaterialsCost: 'Matéria-prima por unidade (R$)',
      customizationCost: 'Personalização por unidade (R$)', laborTimeMinutes: 'Montagem por unidade (min)',
      setupTimeMinutes: 'Setup do lote (min)', profitMarginPercent: 'Margem (%)',
      paymentFeePercent: 'Taxa de pagamento (%)', wasteMarginPercent: 'Perdas (%)',
      desiredSalary: 'Salário mensal (R$)', workingDaysPerMonth: 'Dias por mês', workingHoursPerDay: 'Horas por dia',
      defaultWasteMarginPercent: 'Perdas configuradas (%)', defaultPaymentFeePercent: 'Taxa configurada (%)', defaultProfitMarginPercent: 'Margem configurada (%)',
    };
    const invalid = (field) => {
      const error = new Error(`Valor inválido para ${field}: informe número finito não negativo dentro do intervalo permitido.`);
      error.code = 'invalid-argument';
      throw error;
    };
    const parse = (value, field, min = 0, max = Infinity) => {
      if ((typeof value !== 'number' && typeof value !== 'string') || value === null || (typeof value === 'string' && !value.trim())) invalid(field);
      const number = Number(value);
      if (!Number.isFinite(number) || number < min || number > max) invalid(field);
      return number;
    };
    const canReadPrivateSettings = scope
      && scope.isEmployee !== true
      && scope.role !== 'funcionario';
    const loaded = this.repos && typeof this.repos.getPricingSettings === 'function' && canReadPrivateSettings
      ? await this.repos.getPricingSettings(scope) : null;
    const studioSettings = {};
    // Configurações inválidas não viram custo zero: substituição explícita por padrão.
    for (const [field, fallback] of Object.entries(DEFAULT_PRICING_SETTINGS)) {
      if (field === 'monthlyFixedExpenses') continue;
      const value = loaded?.[field];
      const numeric = typeof value === 'number' || (typeof value === 'string' && value.trim());
      const max = field === 'defaultProfitMarginPercent' ? 95 : Infinity;
      const valid = numeric && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= max;
      studioSettings[field] = valid ? Number(value) : fallback;
      inputs[field] = { value: studioSettings[field], source: valid ? 'configuration' : 'default', label: labels[field] || field, invalidConfiguration: value !== undefined && !valid };
    }
    studioSettings.monthlyFixedExpenses = {};
    for (const [field, fallback] of Object.entries(DEFAULT_PRICING_SETTINGS.monthlyFixedExpenses)) {
      const value = loaded?.monthlyFixedExpenses?.[field];
      const valid = (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(Number(value)) && Number(value) >= 0;
      studioSettings.monthlyFixedExpenses[field] = valid ? Number(value) : fallback;
      inputs[`monthlyFixedExpenses.${field}`] = { value: studioSettings.monthlyFixedExpenses[field], source: valid ? 'configuration' : 'default', label: `Despesa fixa mensal: ${field} (R$)`, invalidConfiguration: value !== undefined && !valid };
    }
    if (args.hourlyRate !== undefined) {
      const requestedRate = parse(args.hourlyRate, 'hourlyRate', 0, 10000);
      const monthlyHours = Math.max(1, studioSettings.workingDaysPerMonth * studioSettings.workingHoursPerDay);
      const fixedPerHour = Object.values(studioSettings.monthlyFixedExpenses).reduce((sum, value) => sum + value, 0) / monthlyHours;
      // O valor informado substitui a parcela de salário; os custos fixos cadastrados continuam cobertos.
      studioSettings.desiredSalary = Math.max(0, (requestedRate - fixedPerHour) * monthlyHours);
      inputs.desiredSalary = {
        value: studioSettings.desiredSalary,
        source: 'argument',
        label: 'Salário mensal equivalente à hora informada (R$)',
      };
      inputs.hourlyRate = { value: Math.max(requestedRate, fixedPerHour), source: 'argument', label: 'Valor da hora solicitado (R$)', fixedCostFloor: fixedPerHour };
    }
    const read = (field, fallback, configField, min = 0, max = Infinity) => {
      const supplied = args[field] !== undefined;
      const value = supplied ? parse(args[field], field, min, max) : fallback;
      const source = supplied ? 'argument' : (configField ? inputs[configField].source : 'default');
      inputs[field] = { value, source, label: labels[field], ...(configField ? { configurationField: configField } : {}) };
      return value;
    };
    const qty = read('quantity', 1, null, 1, 100000);
    if (!Number.isSafeInteger(qty)) invalid('quantity');
    // Contrato legado: esses valores representam o lote inteiro; o motor calcula custo unitário.
    const batchMaterials = args.materialsCost !== undefined ? parse(args.materialsCost, 'materialsCost', 0, 10000000) / qty : undefined;
    const batchLaborMinutes = args.laborHours !== undefined ? parse(args.laborHours, 'laborHours', 0, 1000) * 60 / qty : undefined;
    const targetMargin = args.targetMarginPercent !== undefined ? parse(args.targetMarginPercent, 'targetMarginPercent', 0, 95) : undefined;
    if (batchMaterials !== undefined && args.rawMaterialsCost !== undefined && batchMaterials !== parse(args.rawMaterialsCost, 'rawMaterialsCost')) invalid('materialsCost/rawMaterialsCost (valores divergentes)');
    if (batchMaterials !== undefined && args.unitCostRaw !== undefined && batchMaterials !== parse(args.unitCostRaw, 'unitCostRaw')) invalid('materialsCost/unitCostRaw (valores divergentes)');
    if (batchLaborMinutes !== undefined && args.laborTimeMinutes !== undefined && batchLaborMinutes !== parse(args.laborTimeMinutes, 'laborTimeMinutes')) invalid('laborHours/laborTimeMinutes (valores divergentes)');
    if (targetMargin !== undefined && args.profitMarginPercent !== undefined && targetMargin !== parse(args.profitMarginPercent, 'profitMarginPercent', 0, 95)) invalid('targetMarginPercent/profitMarginPercent (valores divergentes)');
    const alias = args.unitCostRaw !== undefined ? parse(args.unitCostRaw, 'unitCostRaw', 0, 10000000) : undefined;
    const raw = args.rawMaterialsCost !== undefined ? parse(args.rawMaterialsCost, 'rawMaterialsCost', 0, 10000000) : undefined;
    if (alias !== undefined && raw !== undefined && alias !== raw) invalid('unitCostRaw/rawMaterialsCost (valores divergentes)');
    const rawCost = batchMaterials ?? raw ?? alias ?? 15;
    inputs.rawMaterialsCost = { value: rawCost, source: batchMaterials !== undefined || raw !== undefined || alias !== undefined ? 'argument' : 'default', label: labels.rawMaterialsCost, argumentFields: ['materialsCost', 'rawMaterialsCost', 'unitCostRaw'].filter((key) => args[key] !== undefined) };
    const customCost = read('customizationCost', 5, null, 0, 10000000);
    const laborTimeMinutes = batchLaborMinutes ?? read('laborTimeMinutes', 15, null, 0, 60000);
    inputs.laborTimeMinutes = { value: laborTimeMinutes, source: batchLaborMinutes !== undefined ? 'argument' : (args.laborTimeMinutes !== undefined ? 'argument' : 'default'), label: labels.laborTimeMinutes, argumentFields: ['laborHours', 'laborTimeMinutes'].filter((key) => args[key] !== undefined) };
    const setupTimeMinutes = read('setupTimeMinutes', 0, null, 0, 600000);
    const profitMarginPercent = targetMargin ?? read('profitMarginPercent', studioSettings.defaultProfitMarginPercent, 'defaultProfitMarginPercent', 0, args.pricingMode === 'markup' ? 1000 : 95);
    if (targetMargin !== undefined) inputs.profitMarginPercent = { value: targetMargin, source: 'argument', label: labels.profitMarginPercent, argumentFields: ['targetMarginPercent'] };
    const paymentFeePercent = read('paymentFeePercent', studioSettings.defaultPaymentFeePercent, 'defaultPaymentFeePercent', 0, 100);
    if (args.paymentMethod !== undefined) {
      const method = normalizePaymentMethod(args.paymentMethod);
      if (!method) { const error = new Error('Forma de pagamento inválida.'); error.code = 'invalid-argument'; throw error; }
      inputs.paymentMethod = { value: method, source: 'argument', label: 'Forma de pagamento prevista (não há taxas distintas cadastradas por método)' };
    }
    const wasteMarginPercent = read('wasteMarginPercent', studioSettings.defaultWasteMarginPercent, 'defaultWasteMarginPercent', 0, 1000);
    const sourceLabels = { argument: 'argumento recebido pela ferramenta (origem humana não comprovada)', configuration: 'configuração cadastrada', default: 'padrão assumido' };
    const assumptions = Object.values(inputs).map((input) => `${input.label}: ${input.value} — ${sourceLabels[input.source]}${input.invalidConfiguration ? ' (configuração inválida substituída)' : ''}.`);

    const items = [
      {
        name: 'Matéria-prima Direta',
        unit: 'unidade',
        unitCost: rawCost,
        quantityUsed: 1,
        totalCost: rawCost,
      },
    ];

    if (customCost > 0) {
      items.push({
        name: 'Personalização e Acabamentos Especiais',
        unit: 'unidade',
        unitCost: customCost,
        quantityUsed: 1,
        totalCost: customCost,
      });
    }

    const pricingMethod = args.pricingMode === 'markup' ? 'markup_on_cost' : 'margin_on_sale';
    const calcResult = calculateRecipePricing({
      items,
      wasteMarginPercent,
      laborMode: 'time',
      productionTimeMinutes: laborTimeMinutes,
      setupTimeMinutes,
      profitMarginPercent,
      paymentFeePercent,
      pricingMethod,
      settings: studioSettings,
    });

    // Usa a mesma composição do motor. A taxa já inclui despesas fixas.
    // A eficiência dos tiers existentes é preservada; quantidades fora dos tiers
    // continuam sem desconto por eficiência, com setup rateado pelo lote.
    const matchingTier = calcResult.batchTiers.find((tier) => tier.quantity === qty);
    const seriesEfficiency = matchingTier && qty !== 1 ? Math.max(0.8, 1 - Math.log10(qty) * 0.1) : 1;
    const effective = calculateRecipePricing({
      items, wasteMarginPercent, laborMode: 'time',
      productionTimeMinutes: laborTimeMinutes * seriesEfficiency,
      setupTimeMinutes: setupTimeMinutes / qty,
      profitMarginPercent, paymentFeePercent, pricingMethod, settings: studioSettings,
    });
    const rates = calculateHourlyRate(studioSettings);
    const setupLaborPerUnit = (setupTimeMinutes / qty) * rates.minuteRate;
    const directLaborPerUnit = laborTimeMinutes * seriesEfficiency * rates.minuteRate;
    const matWithWaste = (rawCost + customCost) * (1 + wasteMarginPercent / 100);
    inputs.seriesEfficiency = { value: seriesEfficiency, source: 'default', label: 'Fator de eficiência do motor para este lote' };
    assumptions.push(`Setup de ${setupTimeMinutes} min rateado em ${qty} unidade(s); fator de eficiência da montagem: ${seriesEfficiency}. Despesas fixas já incluídas na mão de obra; não somar novamente.`);
    const suggestedTotalPrice = matchingTier?.totalPrice ?? Math.round(effective.suggestedUnitPrice * qty * 100) / 100;
    if (![effective.totalUnitCost, effective.suggestedUnitPrice, suggestedTotalPrice, effective.breakevenPrice, ...calcResult.batchTiers.flatMap((tier) => [tier.unitCost, tier.unitPrice, tier.totalPrice])].every(Number.isFinite)) invalid('resultado fora da capacidade numérica');

    return {
      productName: args.productName || 'Personalizado Luisices',
      quantity: qty,
      unitCost: effective.totalUnitCost,
      suggestedUnitPrice: effective.suggestedUnitPrice,
      suggestedTotalPrice,
      profitMarginPercent,
      breakevenPrice: effective.breakevenPrice,
      maxDiscountPercent: effective.maxDiscountPercent,
      batchTiers: calcResult.batchTiers,
      contractVersion: 2,
      inputs,
      assumptions,
      requiresReview: true,
      isExplicitMaterialsCost: inputs.rawMaterialsCost.source === 'argument',
      isExplicitLaborTime: args.laborTimeMinutes !== undefined,
      breakdown: {
        rawMaterials: rawCost,
        customization: customCost,
        materialsBase: Number((rawCost + customCost).toFixed(2)),
        wasteMarginAmount: effective.wasteAmount,
        totalMaterialsWithWaste: Number(matWithWaste.toFixed(2)),
        directLaborPerUnit: Number(directLaborPerUnit.toFixed(2)),
        setupLaborPerUnit: Number(setupLaborPerUnit.toFixed(2)),
        specializedLabor: Number((directLaborPerUnit + setupLaborPerUnit).toFixed(2)),
        fixedCostsShare: effective.fixedCostsShare,
        fixedCostsIncludedInLabor: true,
      },
    };
  }

  /**
   * Ferramenta 6: Cobranças e WhatsApp com Contrato Totalmente Compatível (IA-03, R03, R09)
   */
  async executeGenerateWhatsAppMessage(args = {}, scope) {
    const { recipientName = 'Cliente', orderNumber, messageType = 'cobranca', customText } = args;

    // Normaliza tipo para os enums compatíveis com AiCopilotSheet.tsx (VARIANTS)
    let normalizedType = 'geral';
    if (messageType === 'cobranca' || messageType === 'cobranca_saldo') {
      normalizedType = 'cobranca';
    } else if (messageType === 'pronto_retirada' || messageType === 'pedido_pronto') {
      normalizedType = 'pronto_retirada';
    } else if (messageType === 'status_producao' || messageType === 'producao') {
      normalizedType = 'status_producao';
    } else if (messageType === 'confirmacao_pedido' || messageType === 'confirmacao') {
      normalizedType = 'confirmacao_pedido';
    }

    let phone = args.recipientPhone || '';
    let realOrder = null;

    const exactOrder = orderNumber && typeof this.repos.getScopedOrderSummary === 'function'
      ? await this.repos.getScopedOrderSummary(scope, String(orderNumber))
      : null;
    const orders = orderNumber && typeof this.repos.getScopedOrderSummary === 'function'
      ? (exactOrder ? [exactOrder] : [])
      : (await this.repos.getScopedOrders(scope, { skipCache: true })).filter((order) => !order.isDeleted);
    const cleanTarget = String(orderNumber || '').toLowerCase().replace('#', '').trim();
    const nameTarget = String(recipientName).trim().toLowerCase();
    const canReadPaymentDetails = !Array.isArray(scope?.mcpScopes)
      || scope.mcpScopes.includes('*')
      || scope.mcpScopes.includes('payments:read')
      || scope.mcpScopes.includes('financial:read');
    const matches = orders.filter((order) => cleanTarget
      ? String(order.orderId || '').toLowerCase() === cleanTarget || String(order.orderNumber || '').toLowerCase().replace('#', '').trim() === cleanTarget
      : String(order.customerName || '').trim().toLowerCase() === nameTarget)
      .filter((order) => orderNumber || !args.recipientPhone || normalizePhone(order.customerPhone) === normalizePhone(args.recipientPhone));
    const identificationRequired = matches.length > 1 || ((orderNumber || normalizedType !== 'geral') && matches.length === 0);
    if (identificationRequired) {
      return { preparationStatus: 'identification_required', requiresIdentification: true,
        preparationNotice: matches.length > 1 ? 'Há mais de um pedido ou cliente correspondente. Informe o número do pedido antes de preparar a mensagem.' : 'Pedido não localizado. Informe um identificador válido antes de preparar uma mensagem vinculada ao pedido.',
        recipientName, recipientPhone: '', type: normalizedType, messageText: '', text: '', orderDetails: null };
    }
    let nameIdentity = null;
    if (!orderNumber && matches.length === 1) {
      nameIdentity = await this.resolveCustomerIdentity(recipientName, args.recipientPhone, scope);
      if (nameIdentity.ambiguous) {
        return { preparationStatus: 'identification_required', requiresIdentification: true,
          preparationNotice: 'Nome ambíguo. Informe o número do pedido ou telefone do cliente antes de preparar a mensagem.',
          recipientName, recipientPhone: '', type: normalizedType, messageText: '', text: '', orderDetails: null };
      }
    }
    realOrder = matches[0] || null;
    if (!realOrder) {
      const result = await this.repos.getScopedCustomers(scope, { searchTerm: nameTarget });
      const customers = result.customers || [];
      const exact = customers.filter((customer) => String(customer.name || '').trim().toLowerCase() === nameTarget);
      let candidates = exact.length ? exact : customers;
      if (phone) candidates = candidates.filter((customer) => normalizePhone(customer.phone) === normalizePhone(phone));
      if (candidates.length > 1 || result.hasMore) {
        return { preparationStatus: 'identification_required', requiresIdentification: true,
          preparationNotice: 'Nome ambíguo. Identifique o cliente pelo telefone ou pedido antes de preparar a mensagem.',
          recipientName, recipientPhone: '', type: normalizedType, messageText: '', text: '', orderDetails: null };
      }
      phone = phone || candidates[0]?.phone || '';
    }

    if (realOrder) {
      if (realOrder.customerPhone) {
        phone = realOrder.customerPhone;
      }
    }

    if (!phone && realOrder?.customerName) {
      phone = nameIdentity ? nameIdentity.phone : await this.resolveCustomerPhone(realOrder.customerName, null, scope);
    }

    phone = normalizePhone(phone);

    let generatedText = '';
    let orderDetails = null;

    if (realOrder) {
      const remaining = Number(realOrder.remainingAmount ?? Math.max(0, Number(realOrder.totalPrice || 0) - Number(realOrder.paidAmount || 0)));
      const remainingFmt = remaining.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      const totalFmt = Number(realOrder.totalPrice || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      const dateFmt = realOrder.deliveryDate ? ` para entrega em ${realOrder.deliveryDate}` : '';

      orderDetails = {
        orderId: realOrder.orderId,
        orderNumber: realOrder.orderNumber,
        customerName: realOrder.customerName,
        status: realOrder.status,
        deliveryDate: realOrder.deliveryDate,
        ...(canReadPaymentDetails ? {
          totalPrice: realOrder.totalPrice,
          paidAmount: realOrder.paidAmount,
          remainingAmount: realOrder.remainingAmount,
          paymentStatus: realOrder.paymentStatus,
        } : {}),
      };

      if (realOrder.status === 'cancelled') {
        generatedText = `Olá, ${realOrder.customerName}! Consta em nosso sistema que o pedido ${realOrder.orderNumber} (${realOrder.productSummary}) foi cancelado. Se desejar reativar ou tiver dúvidas, estamos à disposição! ✨`;
      } else if (normalizedType === 'cobranca') {
        if (!canReadPaymentDetails) {
          generatedText = `Olá, ${realOrder.customerName}! Tudo bem? Seu pedido ${realOrder.orderNumber} (${realOrder.productSummary})${dateFmt} está registrado. Para consultar os valores e o saldo, fale conosco por aqui. ✨`;
        } else if (realOrder.paymentStatus === 'paid' || remaining <= 0) {
          generatedText = `Olá, ${realOrder.customerName}! Tudo bem? Passando para avisar que seu pedido ${realOrder.orderNumber} (${realOrder.productSummary}) já está com pagamento totalmente quitado! Qualquer dúvida estamos à disposição. ✨`;
        } else {
          // O saldo restante oficial SEMPRE prevalece sobre valores arbitrários
          generatedText = `Olá, ${realOrder.customerName}! Tudo bem? Seu pedido ${realOrder.orderNumber} (${realOrder.productSummary})${dateFmt} está registrado no sistema! O saldo restante oficial é de ${remainingFmt} (Total: ${totalFmt}). Quando puder, nos envie o comprovante para agendarmos a entrega com todo carinho! ✨`;
        }
      } else if (normalizedType === 'pronto_retirada') {
        generatedText = realOrder.status === 'completed'
          ? `Olá, ${realOrder.customerName}! Seu pedido ${realOrder.orderNumber} (${realOrder.productSummary}) consta como concluído no sistema. Vamos combinar os próximos passos? ✨`
          : `Olá, ${realOrder.customerName}! Seu pedido ${realOrder.orderNumber} (${realOrder.productSummary}) ainda não consta como concluído. Avisaremos quando houver atualização. ✨`;
      } else if (normalizedType === 'status_producao') {
        const statusLabel = { pending: 'pendente', 'in-progress': 'em produção', completed: 'concluído' }[realOrder.status] || 'com status a conferir';
        generatedText = `Olá, ${realOrder.customerName}! Seu pedido ${realOrder.orderNumber} (${realOrder.productSummary}) consta como ${statusLabel} no sistema. ✨`;
      } else {
        generatedText = `Olá, ${realOrder.customerName}! Confirmamos o recebimento dos detalhes do seu pedido ${realOrder.orderNumber} (${realOrder.productSummary}). Consulte-nos para combinar os próximos passos. ✨`;
      }
    } else {
      generatedText = customText || `Olá, ${recipientName}! Tudo bem? Entramos em contato para passar informações sobre seus personalizados Luisices. Estamos à disposição para qualquer dúvida! ✨`;
    }

    return {
      preparationStatus: 'draft_prepared',
      recipientName: realOrder?.customerName || recipientName,
      recipientPhone: phone,
      orderNumber: realOrder?.orderNumber || orderNumber || '',
      type: normalizedType,
      messageType: normalizedType,
      text: generatedText,
      messageText: generatedText,
      orderDetails,
    };
  }

  /**
   * Ferramenta 7: Auditoria de Colaborador (get_user_summary)
   */
  async executeUserSummary(args = {}, scope) {
    if (!scope.isAdmin) {
      return { authorized: false, message: 'Acesso restrito a administradores.' };
    }

    const identifier = String(args.userIdentifier || '').trim().toLowerCase();

    if (!identifier) {
      const team = await this.repos.getTeamMembers();
      return {
        authorized: true,
        isList: true,
        members: team,
      };
    }

    const [team, allScopedOrders, customersResult] = await Promise.all([
      this.repos.getTeamMembers(),
      this.repos.getScopedOrders(scope, { skipCache: true }),
      this.repos.getScopedCustomers(scope),
    ]);

    let target = team.find(
      (m) =>
        m.name.toLowerCase().includes(identifier) ||
        m.email.toLowerCase().includes(identifier) ||
        m.uid.toLowerCase() === identifier ||
        identifier.includes(m.email.toLowerCase()) ||
        (m.email && identifier.includes(m.email.toLowerCase().split('@')[0]))
    );

    if (!target) {
      const matchingOrder = allScopedOrders.find(
        (o) =>
          (o.userId && o.userId.toLowerCase() === identifier) ||
          (o.createdBy && o.createdBy.toLowerCase() === identifier) ||
          (o.assignedTo && o.assignedTo.toLowerCase() === identifier) ||
          (o.createdByName && o.createdByName.toLowerCase().includes(identifier)) ||
          (o.assignedToName && o.assignedToName.toLowerCase().includes(identifier))
      );
      if (matchingOrder) {
        const uid = matchingOrder.userId || matchingOrder.createdBy || matchingOrder.assignedTo;
        target = {
          uid,
          name: matchingOrder.createdByName || matchingOrder.assignedToName || identifier,
          email: identifier.includes('@') ? identifier : '',
          role: 'user',
        };
      }
    }

    if (!target) {
      return {
        authorized: true,
        found: false,
        availableMembers: team.map((m) => m.name),
      };
    }

    const uid = String(target.uid);
    const orders = allScopedOrders.filter((o) => o.userId === uid || o.createdBy === uid || o.assignedTo === uid);

    // Consolida clientes atendidos tanto pela coleção de clientes quanto diretamente pelos pedidos
    const customerMap = new Map();

    (customersResult.customers || []).forEach((c) => {
      if (c.userId === uid || c.createdBy === uid || c.assignedTo === uid) {
        const key = (c.name || '').toLowerCase().trim();
        if (key) {
          customerMap.set(key, {
            name: c.name,
            phone: c.phone || '',
            city: c.city || '',
            totalOrders: Number(c.totalOrders) || 0,
            totalSpent: Number(c.totalSpent) || 0,
            recentProducts: [],
          });
        }
      }
    });

    orders.forEach((o) => {
      const cName = (o.customerName || '').trim();
      if (!cName || cName.toLowerCase() === 'cliente não informado') return;
      const key = cName.toLowerCase();
      const existing = customerMap.get(key) || {
        name: cName,
        phone: o.customerPhone || '',
        city: '',
        totalOrders: 0,
        totalSpent: 0,
        recentProducts: [],
      };
      existing.totalOrders += 1;
      existing.totalSpent += Number(o.totalPrice) || 0;
      if (!existing.phone && o.customerPhone) existing.phone = o.customerPhone;
      const pName = o.productSummary || o.productName;
      if (pName && !existing.recentProducts.includes(pName) && existing.recentProducts.length < 3) {
        existing.recentProducts.push(pName);
      }
      customerMap.set(key, existing);
    });

    const attendedCustomers = Array.from(customerMap.values())
      .sort((a, b) => b.totalOrders - a.totalOrders || b.totalSpent - a.totalSpent);

    const validOrders = orders.filter((o) => o.status !== 'cancelled' && !o.isDeleted);
    const completedOrders = orders.filter((o) => o.status === 'completed' && !o.isDeleted);
    const inProgressOrders = orders.filter((o) => o.status === 'in-progress' && !o.isDeleted);
    const pendingOrders = orders.filter((o) => o.status === 'pending' && !o.isDeleted);
    const cancelledOrders = orders.filter((o) => o.status === 'cancelled' || o.isDeleted);

    const grossIssuedVolume = validOrders.reduce((sum, o) => sum + (o.isExchange ? 0 : (Number(o.totalPrice) || 0)), 0);
    const realizedRevenue = completedOrders.reduce((sum, o) => sum + (o.isExchange ? 0 : (Number(o.totalPrice) || 0)), 0);
    const totalReceived = sumPaymentCents(validOrders, 'paidCents') / 100;
    const pendingReceivables = sumPaymentCents(validOrders, 'remainingCents') / 100;

    const averageTicket = completedOrders.length > 0
      ? realizedRevenue / completedOrders.length
      : validOrders.length > 0
        ? grossIssuedVolume / validOrders.length
        : 0;

    const sampleOrders = orders.slice(0, 10).map((o) => {
      const payment = resolvePaymentAmounts(o);
      return {
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        productName: o.productName || o.productSummary,
        totalPrice: payment.totalPrice,
        paidAmount: payment.paidAmount,
        remainingAmount: payment.remainingAmount,
        status: o.status,
        deliveryDate: o.deliveryDate,
      };
    });

    return {
      authorized: true,
      found: true,
      user: target,
      customers: attendedCustomers.map((c) => ({
        name: c.name,
        phone: c.phone,
        totalOrders: c.totalOrders,
        totalSpent: Number(c.totalSpent.toFixed(2)),
        recentProducts: c.recentProducts,
      })),
      totalCustomers: attendedCustomers.length,
      sampleOrders,
      metrics: {
        totalCustomers: attendedCustomers.length,
        recentCustomers: attendedCustomers.slice(0, 5).map((c) => c.name),
        totalOrders: orders.length,
        totalValidOrders: validOrders.length,
        completedOrders: completedOrders.length,
        inProgressOrders: inProgressOrders.length,
        pendingOrders: pendingOrders.length,
        cancelledOrders: cancelledOrders.length,
        volumeTotalEmitido: Number(grossIssuedVolume.toFixed(2)),
        grossIssuedVolume: Number(grossIssuedVolume.toFixed(2)),
        faturamentoRealizado: Number(realizedRevenue.toFixed(2)),
        realizedRevenue: Number(realizedRevenue.toFixed(2)),
        totalReceived: Number(totalReceived.toFixed(2)),
        totalRecebido: Number(totalReceived.toFixed(2)),
        pendingReceivables: Number(pendingReceivables.toFixed(2)),
        totalPendenteReceber: Number(pendingReceivables.toFixed(2)),
        averageTicket: Number(averageTicket.toFixed(2)),
        ticketMedio: Number(averageTicket.toFixed(2)),
      },
    };
  }

  /**
   * Ferramenta 8: Busca na Galeria
   */
  async executeSearchGalleryPortfolio(args = {}, scope) {
    return this.repos.getGalleryItems(scope, { ...args, fetchAll: true, returnPage: true });
  }

  /**
   * Ferramenta de Formulário Estruturado de Pedido
   */
  async executeGetOrderForm(args = {}, scope) {
    const customerName = args.customerName ? String(args.customerName).trim() : '';
    const customerPhone = args.customerPhone ? String(args.customerPhone).trim() : '';
    const productCategory = args.productCategory ? String(args.productCategory).trim() : '';
    const deliveryDate = args.deliveryDate ? String(args.deliveryDate).trim() : '';
    const notes = args.notes ? String(args.notes).trim() : '';
    const prefill = {
      customerName,
      customerPhone,
      productCategory,
      deliveryDate,
      notes,
    };

    const cName = customerName ? ` para **${customerName}**` : '';
    const category = productCategory ? `\n**Categoria selecionada:** ${productCategory}` : '';
    const formMarkdown = [
      `📋 **Formulário de Pedido — Luisices Ateliê de Papelaria Personalizada**${cName}${category}`,
      `*Preencha ou responda os campos abaixo no chat (você pode responder tudo de uma vez, em lista, por partes ou enviar um áudio):*`,
      ``,
      `1. **Nome do Cliente:** ${customerName}`,
      `2. **Telefone / WhatsApp:** ${customerPhone}`,
      `3. **Produto / Kit Desejado:** *(ex: Kit Festinha, 30 Caixas Milk, Topo de Bolo, Convites)*`,
      `4. **Tema ou Paleta de Cores:** *(ex: Safari Baby, Sereia, Jardim Encantado, Dourado e Rosa)*`,
      `5. **Nome e Idade do Aniversariante:** *(ex: Bernardo, 5 anos)*`,
      `6. **Data de Entrega / Data da Festa:** ${deliveryDate || '*(no formato DD/MM/AAAA ou AAAA-MM-DD)*'}`,
      `7. **Quantidade de Peças:** `,
      `8. **Valor Total Combinado (R$):** *(se já orçado)*`,
      `9. **Sinal / Valor de Entrada (R$):** *(ex: 50% de entrada)*`,
      `10. **Forma de Pagamento:** *(PIX, Cartão, Dinheiro)*`,
      `11. **Observações & Acabamentos:** ${notes || '*(ex: Laço de cetim azul marinho, lamination fosca)*'}`,
      ``,
      `💡 *Após o preenchimento, a IA processará os dados com extract_order_draft para conferência e create_order para gravar o pedido oficial no sistema.*`,
    ].join('\n');

    return {
      success: true,
      templateTitle: 'Novo pedido',
      customerName,
      customerPhone,
      productCategory,
      deliveryDate,
      notes,
      prefill,
      formMarkdown,
      instructions: 'Apresente o formulário em Markdown acima para o usuário preencher no chat.',
    };
  }

  /** Carrega os dados autorizados de um pedido para o formulário MCP Apps. */
  async executeGetOrderEditForm(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'editar pedidos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão para editá-lo.');
      error.code = 'not-found';
      throw error;
    }
    const statusAliases = { pending: 'pending', pendente: 'pending', received: 'pending', recebido: 'pending', in_contact: 'pending', 'in-progress': 'in-progress', in_progress: 'in-progress', em_producao: 'in-progress', 'em produção': 'in-progress', 'em producao': 'in-progress', 'em-andamento': 'in-progress', em_andamento: 'in-progress', producao: 'in-progress', produção: 'in-progress', completed: 'completed', concluido: 'completed', concluído: 'completed', delivered: 'completed', entregue: 'completed', pronto: 'completed', finished: 'completed', cancelled: 'cancelled', canceled: 'cancelled', cancelado: 'cancelled', cancelada: 'cancelled' };
    const hasStoredItems = Array.isArray(order.data.items) && order.data.items.length > 0;
    const resolvedItems = hasStoredItems
      ? order.data.items.map((item, existingIndex) => ({
          existingIndex,
          name: String(item.name || item.productName || '').slice(0, 300),
          quantity: Number.isSafeInteger(Number(item.quantity)) && Number(item.quantity) > 0 ? Number(item.quantity) : 1,
          unitPrice: item.unitPrice !== null && item.unitPrice !== undefined && item.unitPrice !== '' && Number.isFinite(Number(item.unitPrice))
            ? getStoredItemUnitPrice(item)
            : (Number(item.quantity) > 0 ? Number(item.price || 0) / Number(item.quantity) : Number(item.price || 0)),
          ...(item.isGift === true ? { isGift: true } : {}),
        }))
      : (order.data.productName ? [{
          existingIndex: 0,
          name: String(order.data.productName).slice(0, 300),
          quantity: Number.isSafeInteger(Number(order.data.quantity)) && Number(order.data.quantity) > 0 ? Number(order.data.quantity) : 1,
          unitPrice: order.data.unitPrice !== null && order.data.unitPrice !== undefined && order.data.unitPrice !== '' && Number.isFinite(Number(order.data.unitPrice)) && Number(order.data.unitPrice) > 0
            ? Number(order.data.unitPrice)
            : (Number(order.data.quantity) > 0
                ? Math.round(((Number(order.data.price ?? order.data.totalPrice ?? 0)) / Number(order.data.quantity)) * 100) / 100
                : Number(order.data.price ?? order.data.totalPrice ?? 0)),
        }] : []);
    const isExchange = Boolean(order.data.isExchange);
    const totalAmount = Math.round(Number(order.data.price ?? order.data.totalPrice ?? order.data.payment?.totalAmount ?? 0) * 100) / 100;
    const paidAmount = Math.round(Math.max(0, Number(order.data.payment?.paidAmount ?? order.data.paidAmount ?? 0)) * 100) / 100;
    const remainingAmount = Math.round(Math.max(0, order.data.payment?.remainingAmount ?? (isExchange ? 0 : Math.max(0, totalAmount - paidAmount))) * 100) / 100;
    const paymentStatus = order.data.payment?.status
      || order.data.paymentStatus
      || (isExchange ? 'paid' : totalAmount === 0 ? 'paid' : paidAmount === 0 ? 'pending' : paidAmount >= totalAmount ? 'paid' : 'partial');
    const normalizedStatus = statusAliases[String(order.data.status || 'pending').toLowerCase().trim()] || 'unknown';
    const canArchive = normalizedStatus === 'completed' && (paymentStatus === 'paid' || isExchange);
    const canReadPayments = !Array.isArray(scope?.mcpScopes)
      || scope.mcpScopes.includes('*')
      || scope.mcpScopes.includes('payments:read')
      || scope.mcpScopes.includes('financial:read');
    return {
      state: 'editing',
      order: {
        orderNumber: order.data.orderNumber || identifier,
        customerName: order.data.customerName || '',
        customerPhone: order.data.customerPhone || '',
        productName: order.data.productName || '',
        items: resolvedItems,
        quantity: Number(order.data.quantity) > 0 ? Number(order.data.quantity) : 1,
        totalPrice: Number(order.data.price ?? order.data.totalPrice ?? order.data.payment?.totalAmount ?? 0),
        deliveryDate: order.data.deliveryDate || '',
        theme: order.data.theme || '',
        notes: order.data.notes || '',
        isExchange,
        exchangeItems: Array.isArray(order.data.exchangeItems)
          ? order.data.exchangeItems.map((exItem, existingIndex) => {
              const source = exItem && typeof exItem === 'object' ? exItem : {};
              const normalizedStatus = normalizeExchangeItemStatusForEdit(source.status);
              const exReceivedAt = typeof source.receivedAt === 'string' && source.receivedAt.trim()
                ? source.receivedAt.trim()
                : undefined;
              const base = { ...source, existingIndex };
              delete base.status;
              delete base.receivedAt;
              return {
                ...base,
                ...(normalizedStatus !== undefined ? { status: normalizedStatus } : {}),
                ...(exReceivedAt !== undefined ? { receivedAt: exReceivedAt } : {}),
              };
            })
          : null,
        exchangeNotes: typeof order.data.exchangeNotes === 'string' && order.data.exchangeNotes.trim() ? order.data.exchangeNotes : null,
        tags: Array.isArray(order.data.tags) ? order.data.tags : [],
        isArchived: Boolean(order.data.isArchived),
        status: normalizedStatus,
        paymentStatus,
        canArchive,
        payment: canReadPayments
          ? { status: paymentStatus, totalAmount, paidAmount, remainingAmount }
          : { status: paymentStatus },
        version: Number.isSafeInteger(order.data.version) && order.data.version > 0 ? order.data.version : 1,
      },
      editableOptions: [
        'Nome e telefone do cliente',
        `Produtos: nome, quantidade, preço unitário e brinde de cada item; adicionar ou remover itens (até ${MAX_ORDER_ITEMS})`,
        ...(!hasStoredItems ? ['Quantidade geral e valor total ou preço unitário do pedido'] : []),
        'Prazo de entrega',
        'Tema do pedido',
        'Observações',
        'Permuta / parceria e etiquetas',
        ...(normalizedStatus === 'pending' ? ['Etapa de produção: avançar para em produção ou cancelar'] : []),
        ...(normalizedStatus === 'in-progress' ? ['Etapa de produção: avançar para concluído ou cancelar'] : []),
        ...(normalizedStatus === 'completed' ? ['Etapa de produção: reabrir ou arquivar'] : []),
        ...(normalizedStatus === 'cancelled' ? ['Etapa de produção: reabrir'] : []),
      ],
      message: 'Você pode alterar um ou vários desses campos na mesma solicitação. As alterações serão apresentadas para conferência antes de salvar; pagamentos já registrados são preservados.',
    };
  }

  /** Atualiza dados operacionais e valor do pedido autorizado, preservando o histórico de pagamentos. */
  async executeUpdateOrder(args = {}, scope, options = {}) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'editar pedidos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const db = this.repos.db;
    let idempotency = options.idempotencyContext || null;
    if (isConfirmed(args.confirmed)) {
      if (!idempotency) {
        idempotency = getMcpIdempotencyContext(db, scope, options.toolName || 'update_order', args.idempotencyKey, options.idempotencyArgs || args);
      }
      if (typeof idempotency.ref?.get === 'function') {
        const previous = await idempotency.ref.get();
        const replay = readIdempotentResult(previous, idempotency.payloadHash);
        if (replay) return replay;
      }
    }
    const updates = {};
    const textFields = { customerName: 200, customerPhone: 50, productName: 300, theme: 200, notes: 1000 };
    for (const [field, maxLength] of Object.entries(textFields)) {
      if (args[field] === undefined) continue;
      if (typeof args[field] !== 'string' || args[field].length > maxLength || (field === 'customerName' || field === 'productName') && !args[field].trim()) {
        const error = new Error(`O campo ${field} é inválido ou excede ${maxLength} caracteres.`);
        error.code = 'invalid-argument';
        throw error;
      }
      updates[field] = args[field].trim() || null;
    }
    if (args.quantity !== undefined) {
      const quantity = Number(args.quantity);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
        const error = new Error('A quantidade deve ser um inteiro entre 1 e 10000.');
        error.code = 'invalid-argument';
        throw error;
      }
      updates.quantity = quantity;
    }
    if (args.totalPrice !== undefined && args.unitPrice !== undefined) {
      const error = new Error('Informe totalPrice ou unitPrice, nunca os dois.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (args.items !== undefined && (args.totalPrice !== undefined || args.unitPrice !== undefined || args.quantity !== undefined)) {
      const error = new Error('Ao editar os itens, não informe também quantidade geral, totalPrice ou unitPrice. A quantidade e o total serão calculados pelos itens.');
      error.code = 'invalid-argument';
      throw error;
    }
    let requestedPrice = args.totalPrice !== undefined ? args.totalPrice : args.unitPrice;
    let itemSourceIndexes = null;
    let itemChanges = null;
    if (args.items !== undefined) {
      if (!Array.isArray(args.items) || args.items.length < 1 || args.items.length > MAX_ORDER_ITEMS) {
        const error = new Error(`Informe de 1 a ${MAX_ORDER_ITEMS} itens para o pedido.`);
        error.code = 'invalid-argument';
        throw error;
      }
      let totalCents = 0;
      let totalQuantity = 0;
      const usedSourceIndexes = new Set();
      itemSourceIndexes = [];
      updates.items = args.items.map((item) => {
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        const quantity = Number(item?.quantity);
        if (item?.isGift !== undefined && typeof item.isGift !== 'boolean') {
          const error = new Error('O campo isGift de um item deve ser verdadeiro ou falso.');
          error.code = 'invalid-argument';
          throw error;
        }
        const isGift = item?.isGift === true;
        const unitPrice = isGift
          ? (item?.unitPrice === undefined || item?.unitPrice === null ? 0 : item.unitPrice)
          : item?.unitPrice;
        const existingIndex = item?.existingIndex;
        if (isGift && (typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || Math.round(unitPrice * 100) !== 0)) {
          const error = new Error('Itens marcados como brinde não podem ter valor monetário.');
          error.code = 'invalid-argument';
          throw error;
        }
        if (!name || name.length > 300 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000 || typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1000000) {
          const error = new Error('Cada item precisa de nome, quantidade inteira entre 1 e 10000 e preço unitário válido de até R$ 1.000.000,00.');
          error.code = 'invalid-argument';
          throw error;
        }
        if (existingIndex !== undefined && (!Number.isSafeInteger(existingIndex) || existingIndex < 0 || existingIndex > MAX_ORDER_ITEMS - 1 || usedSourceIndexes.has(existingIndex))) {
          const error = new Error('O índice de um item existente é inválido ou foi repetido. Consulte novamente os itens do pedido.');
          error.code = 'invalid-argument';
          throw error;
        }
        if (existingIndex !== undefined) usedSourceIndexes.add(existingIndex);
        itemSourceIndexes.push(existingIndex ?? null);
        const unitCents = isGift ? 0 : Math.round(unitPrice * 100);
        const lineCents = isGift
          ? 0
          : ((typeof item?.price === 'number' && Number.isFinite(item.price) && item.price >= 0)
            ? Math.round(item.price * 100)
            : unitCents * quantity);
        totalCents += lineCents;
        totalQuantity += quantity;
        if (!Number.isSafeInteger(totalCents) || totalCents > 1000000000 || totalQuantity > 100000) {
          const error = new Error('O total ou a quantidade somada dos itens excede o limite permitido.');
          error.code = 'invalid-argument';
          throw error;
        }
        return {
          name,
          quantity,
          unitPrice: unitCents / 100,
          price: lineCents / 100,
          ...(isGift ? { isGift: true } : {}),
        };
      });
      updates.quantity = totalQuantity;
      updates.productName = updates.items
        .map((item) => item.quantity > 1 ? `${item.name} (${item.quantity}x)` : item.name)
        .join(', ')
        .slice(0, 300);
      requestedPrice = totalCents / 100;
    }
    if (requestedPrice !== undefined) {
      if (typeof requestedPrice !== 'number' || !Number.isFinite(requestedPrice) || requestedPrice < 0) {
        const error = new Error('O valor informado deve ser um número não negativo em reais.');
        error.code = 'invalid-argument';
        throw error;
      }
      const cents = Math.round(requestedPrice * 100);
      const maxCents = args.totalPrice !== undefined || args.items !== undefined ? 1000000000 : 100000000;
      if (!Number.isSafeInteger(cents) || cents > maxCents) {
        const error = new Error('O valor informado excede o limite permitido.');
        error.code = 'invalid-argument';
        throw error;
      }
      updates.price = cents / 100;
    }
    if (args.isExchange !== undefined) {
      if (typeof args.isExchange !== 'boolean') {
        const error = new Error('O campo isExchange deve ser verdadeiro ou falso.');
        error.code = 'invalid-argument';
        throw error;
      }
      updates.isExchange = args.isExchange;
    }
    if (args.exchangeNotes !== undefined) {
      if (args.exchangeNotes !== null && (typeof args.exchangeNotes !== 'string' || args.exchangeNotes.length > 1000)) {
        const error = new Error('O campo exchangeNotes é inválido ou excede 1000 caracteres.');
        error.code = 'invalid-argument';
        throw error;
      }
      updates.exchangeNotes = typeof args.exchangeNotes === 'string' ? (args.exchangeNotes.trim() || null) : null;
    }
    let exchangeItemEntries = null;
    if (args.exchangeItems !== undefined) {
      if (args.exchangeItems === null) {
        updates.exchangeItems = null;
      } else {
        if (!Array.isArray(args.exchangeItems) || args.exchangeItems.length > MAX_ORDER_ITEMS) {
          const error = new Error(`Uma permuta pode ter no máximo ${MAX_ORDER_ITEMS} itens recebidos.`);
          error.code = 'invalid-argument';
          throw error;
        }
        const usedExchangeSourceIndexes = new Set();
        exchangeItemEntries = args.exchangeItems.map((exItem) => {
          const exName = typeof exItem?.name === 'string' ? exItem.name.trim() : '';
          const exQty = Number(exItem?.quantity);
          const hasValue = exItem?.value !== undefined && exItem?.value !== null;
          const exVal = hasValue ? Number(exItem.value) : undefined;
          const hasStatus = exItem?.status !== undefined && exItem?.status !== null && exItem?.status !== '';
          const exStatus = hasStatus ? String(exItem.status) : undefined;
          const exReceivedAt = typeof exItem?.receivedAt === 'string' && exItem.receivedAt.trim()
            ? exItem.receivedAt.trim()
            : undefined;
          const hasExistingIndex = exItem?.existingIndex !== undefined && exItem?.existingIndex !== null;
          const sourceIndex = hasExistingIndex ? Number(exItem.existingIndex) : null;
          if (hasExistingIndex && Number.isSafeInteger(sourceIndex) && usedExchangeSourceIndexes.has(sourceIndex)) {
            const error = new Error('Confira os itens recebidos na permuta: índice de item existente duplicado.');
            error.code = 'invalid-argument';
            throw error;
          }
          if (!exName || exName.length > 200 || !Number.isSafeInteger(exQty) || exQty < 1 || exQty > 10000
            || (hasValue && (!Number.isFinite(exVal) || exVal < 0 || exVal > 1000000))
            || (hasStatus && exStatus !== 'promised' && exStatus !== 'received')
            || (hasExistingIndex && (!Number.isSafeInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= MAX_ORDER_ITEMS))) {
            const error = new Error('Confira os itens recebidos na permuta: nome, quantidade e valor precisam ser válidos.');
            error.code = 'invalid-argument';
            throw error;
          }
          if (hasExistingIndex) usedExchangeSourceIndexes.add(sourceIndex);
          return {
            name: exName,
            quantity: exQty,
            hasValue,
            value: hasValue ? roundMoney(exVal) : undefined,
            explicitStatus: exStatus,
            explicitReceivedAt: exReceivedAt,
            sourceIndex,
          };
        });
        updates.exchangeItems = exchangeItemEntries.map((entry) => ({
          name: entry.name,
          quantity: entry.quantity,
          ...(entry.hasValue ? { value: entry.value } : {}),
          ...(entry.explicitStatus !== undefined ? { status: entry.explicitStatus } : {}),
          ...(entry.explicitReceivedAt !== undefined ? { receivedAt: entry.explicitReceivedAt } : {}),
        }));
      }
    }
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags) || args.tags.length > 20) {
        const error = new Error('Informe no máximo 20 etiquetas válidas.');
        error.code = 'invalid-argument';
        throw error;
      }
      updates.tags = args.tags
        .filter((t) => typeof t === 'string' && t.trim())
        .map((t) => ({ name: t.trim().slice(0, 50), color: '#6366f1' }));
    }
    if (args.deliveryDate !== undefined) {
      try {
        updates.deliveryDate = validateAndNormalizeDeliveryDate(args.deliveryDate).deliveryDate;
      } catch (cause) {
        const error = new Error(cause.message || 'A data de entrega informada é inválida.');
        error.code = 'invalid-argument';
        throw error;
      }
    }
    if (!Object.keys(updates).length) {
      return await this.executeGetOrderEditForm(args, scope);
    }
    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão para editá-lo.');
      error.code = 'not-found';
      throw error;
    }
    if (exchangeItemEntries) {
      const currentExchangeItems = Array.isArray(order.data.exchangeItems) ? order.data.exchangeItems : [];
      const staleExchangeIndex = exchangeItemEntries.find(
        (entry) => entry.sourceIndex !== null && entry.sourceIndex >= currentExchangeItems.length,
      );
      if (staleExchangeIndex) {
        const error = new Error('Os itens de permuta do pedido mudaram desde a consulta. Carregue novamente antes de editar.');
        error.code = 'failed-precondition';
        throw error;
      }
      updates.exchangeItems = exchangeItemEntries.map((entry) => {
        const orig = entry.sourceIndex !== null ? currentExchangeItems[entry.sourceIndex] : null;
        const finalStatus = entry.explicitStatus !== undefined
          ? entry.explicitStatus
          : (orig !== null ? normalizeExchangeItemStatusForEdit(orig?.status) : 'promised');
        const origReceivedAt = typeof orig?.receivedAt === 'string' && orig.receivedAt.trim()
          ? orig.receivedAt.trim()
          : undefined;
        const finalReceivedAt = finalStatus === 'received'
          ? (entry.explicitReceivedAt !== undefined ? entry.explicitReceivedAt : origReceivedAt)
          : undefined;
        return {
          name: entry.name,
          quantity: entry.quantity,
          ...(entry.hasValue ? { value: entry.value } : {}),
          ...(finalStatus !== undefined ? { status: finalStatus } : {}),
          ...(finalReceivedAt !== undefined ? { receivedAt: finalReceivedAt } : {}),
        };
      });
    }
    const effectiveIsExchange = updates.isExchange !== undefined ? Boolean(updates.isExchange) : Boolean(order.data.isExchange);
    const itemsToCheckForGifts = updates.items || (Array.isArray(order.data.items) ? order.data.items : null);
    if (
      !effectiveIsExchange
      && Array.isArray(itemsToCheckForGifts)
      && itemsToCheckForGifts.some((item) => item?.isGift === true)
      && !itemsToCheckForGifts.some((item) => !item?.isGift && Number(item?.unitPrice) > 0)
    ) {
      const error = new Error('Pedidos com brinde devem ter pelo menos um item cobrado.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (itemSourceIndexes) {
      const currentItems = Array.isArray(order.data.items) && order.data.items.length > 0
        ? order.data.items
        : (order.data.productName ? [{
            name: String(order.data.productName).slice(0, 300),
            quantity: Number.isSafeInteger(Number(order.data.quantity)) && Number(order.data.quantity) > 0 ? Number(order.data.quantity) : 1,
            unitPrice: order.data.unitPrice !== null && order.data.unitPrice !== undefined && order.data.unitPrice !== '' && Number.isFinite(Number(order.data.unitPrice)) && Number(order.data.unitPrice) > 0
              ? Number(order.data.unitPrice)
              : (Number(order.data.quantity) > 0
                  ? Math.round(((Number(order.data.price ?? order.data.totalPrice ?? 0)) / Number(order.data.quantity)) * 100) / 100
                  : Number(order.data.price ?? order.data.totalPrice ?? 0)),
            price: Number(order.data.price ?? order.data.totalPrice ?? 0),
          }] : []);
      const staleIndex = itemSourceIndexes.find((index) => index !== null && index >= currentItems.length);
      if (staleIndex !== undefined) {
        const error = new Error('Os itens do pedido mudaram desde a consulta. Carregue novamente antes de editar.');
        error.code = 'failed-precondition';
        throw error;
      }
      const retainedIndexes = new Set(itemSourceIndexes.filter((index) => index !== null));
      let reconciledTotalCents = 0;
      updates.items = updates.items.map((item, index) => {
        const sourceIndex = itemSourceIndexes[index];
        if (sourceIndex === null) {
          reconciledTotalCents += Math.round(item.price * 100);
          return item;
        }
        const orig = currentItems[sourceIndex];
        const preservedItemData = Object.fromEntries(
          Object.entries(orig || {}).filter(([key]) => !['existingIndex', 'price', 'isGift'].includes(key))
        );
        const merged = { ...preservedItemData, ...item };
        const origPrice = orig?.price !== undefined ? Number(orig.price) : (Number(orig?.quantity || 1) * getStoredItemUnitPrice(orig));
        if (!merged.isGift && orig && orig.quantity === merged.quantity && Number.isFinite(origPrice) && origPrice > 0 && typeof args.items[index]?.price !== 'number') {
          const calcCents = Math.round(merged.unitPrice * 100) * merged.quantity;
          const origCents = Math.round(origPrice * 100);
          if (Math.abs(calcCents - origCents) <= Math.max(merged.quantity, 50)) {
            merged.price = origCents / 100;
          }
        }
        reconciledTotalCents += Math.round(merged.price * 100);
        return merged;
      });
      updates.price = reconciledTotalCents / 100;
      itemChanges = {
        changed: updates.items.map((after, index) => {
          const sourceIndex = itemSourceIndexes[index];
          const before = sourceIndex === null ? null : currentItems[sourceIndex];
          const beforeQuantity = Number(before?.quantity) || 1;
          const beforeUnitPrice = before?.unitPrice !== null && before?.unitPrice !== undefined && Number.isFinite(Number(before.unitPrice))
            ? getStoredItemUnitPrice(before)
            : Number(before?.price || 0) / beforeQuantity;
          const same = before && before.name === after.name && beforeQuantity === after.quantity && Boolean(before.isGift) === Boolean(after.isGift) && (Math.round(beforeUnitPrice * 100) === Math.round(after.unitPrice * 100) || Math.round(Number(before.price ?? 0) * 100) === Math.round(after.price * 100));
          const metadataPreserved = Boolean(before && Object.keys(before).some((key) => !['name', 'quantity', 'unitPrice', 'price', 'isGift', 'existingIndex'].includes(key)));
          return {
            action: before ? (same ? 'unchanged' : 'updated') : 'added',
            metadataPreserved,
            ...(before ? { before: { name: before.name || before.productName || '', quantity: beforeQuantity, unitPrice: Math.round(beforeUnitPrice * 100) / 100, subtotal: Number(before.price !== undefined ? before.price : (beforeQuantity * beforeUnitPrice)), ...(before.isGift ? { isGift: true } : {}) } } : {}),
            after: { name: after.name, quantity: after.quantity, unitPrice: after.unitPrice, subtotal: after.price, ...(after.isGift ? { isGift: true } : {}) },
          };
        }),
        removed: currentItems
          .map((item, index) => ({ item, index }))
          .filter(({ index }) => !retainedIndexes.has(index))
          .map(({ item }) => {
            const quantity = Number(item.quantity) || 1;
            const unitPrice = Number(item.unitPrice) || 0;
            return { name: item.name || item.productName || '', quantity, unitPrice, subtotal: Number(item.price ?? quantity * unitPrice), ...(item.isGift ? { isGift: true } : {}) };
          }),
      };
    }
    if (requestedPrice !== undefined && args.unitPrice !== undefined) {
      const quantity = updates.quantity ?? (Number(order.data.quantity) > 0 ? Number(order.data.quantity) : 1);
      const totalCents = Math.round(requestedPrice * 100) * quantity;
      if (!Number.isSafeInteger(totalCents) || totalCents > 1000000000) {
        const error = new Error('O total calculado excede o limite permitido.');
        error.code = 'invalid-argument';
        throw error;
      }
      updates.price = totalCents / 100;
    }
    const getOrderPaidCents = (data = {}) => {
      const totalPrice = Number(data.price ?? data.totalPrice ?? data.payment?.totalAmount ?? data.totalAmount ?? data.value ?? data.amount ?? 0) || 0;
      const rawPaid = data.payment?.paidAmount !== undefined && data.payment?.paidAmount !== null
        ? data.payment.paidAmount
        : (data.paidAmount !== undefined && data.paidAmount !== null
          ? data.paidAmount
          : (data.signalAmount !== undefined && data.signalAmount !== null ? data.signalAmount : 0));
      const rawStatus = data.payment?.status || data.paymentStatus || '';
      const fromSummary = resolvePaymentAmounts({
        totalPrice,
        paidAmount: Number(rawPaid) || 0,
        paymentStatus: rawStatus,
        isExchange: Boolean(data.isExchange),
      }).paidCents;
      const directPaidCents = Math.round(Math.max(0, Number(rawPaid) || 0) * 100);
      return Math.max(fromSummary, directPaidCents);
    };
    if (!Boolean(order.data.isExchange) && updates.isExchange === true) {
      if (getOrderPaidCents(order.data) > 0) {
        const error = new Error('Não é possível converter o pedido para permuta enquanto houver pagamento registrado. Estorne ou zere o pagamento antes.');
        error.code = 'failed-precondition';
        throw error;
      }
    }
    if (requestedPrice !== undefined && !effectiveIsExchange) {
      const alreadyPaid = getOrderPaidCents(order.data) / 100;
      if (alreadyPaid > updates.price) {
        const error = new Error('O novo valor não pode ficar abaixo do total já recebido. Ajuste o valor recebido pelo fluxo financeiro autorizado.');
        error.code = 'failed-precondition';
        throw error;
      }
    }
    const version = Number.isSafeInteger(order.data.version) && order.data.version > 0 ? order.data.version : 1;
    if (!Number.isSafeInteger(Number(args.expectedVersion)) || Number(args.expectedVersion) !== version) {
      const error = new Error(`A versão do pedido mudou ou não foi informada. Consulte novamente antes de editar (versão atual: ${version}).`);
      error.code = 'failed-precondition';
      throw error;
    }

    const previewChanges = { ...updates };
    if (Array.isArray(updates.items)) {
      previewChanges.items = updates.items.map(({ name, quantity, unitPrice, price, isGift }) => ({ name, quantity, unitPrice, price, ...(isGift ? { isGift: true } : {}) }));
    }
    const summary = {
      orderNumber: order.data.orderNumber || identifier,
      customerName: order.data.customerName || '',
      changes: previewChanges,
      ...(itemChanges ? { itemChanges } : {}),
      ...(requestedPrice !== undefined ? {
        pricing: {
          mode: args.items !== undefined ? 'items' : args.unitPrice !== undefined ? 'unit' : 'total',
          totalPrice: updates.price,
          ...(args.items !== undefined ? { items: updates.items.map(({ name, quantity, unitPrice, price, isGift }) => ({ name, quantity, unitPrice, price, ...(isGift ? { isGift: true } : {}) })) } : {
            unitPrice: args.unitPrice !== undefined ? Math.round(Number(args.unitPrice) * 100) / 100 : Math.round((updates.price / (updates.quantity ?? (Number(order.data.quantity) || 1))) * 100) / 100,
          }),
        },
      } : {}),
      version,
    };
    if (!isConfirmed(args.confirmed)) return { success: true, status: 'preview', requiresConfirmation: true, preview: summary, message: 'Prévia pronta. Mostre as alterações ao usuário e só grave após confirmação explícita.' };

    if (!idempotency) {
      if (typeof args.idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(args.idempotencyKey)) {
        const error = new Error('Informe uma chave de idempotência válida para confirmar a alteração.');
        error.code = 'invalid-argument';
        throw error;
      }
      idempotency = getMcpIdempotencyContext(db, scope, options.toolName || 'update_order', args.idempotencyKey, options.idempotencyArgs || args);
    }
    const now = new Date().toISOString();
    const result = await db.runTransaction(async (transaction) => {
      const orderRef = db.collection('orders').doc(order.id);
      const saleRef = db.collection('salesLedger').doc(order.id);
      const [idempotencySnap, orderSnap, saleSnap] = await Promise.all([
        transaction.get(idempotency.ref), transaction.get(orderRef), transaction.get(saleRef),
      ]);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return replay;
      if (!orderSnap.exists) {
        const error = new Error('Pedido não encontrado.');
        error.code = 'not-found';
        throw error;
      }
      const current = orderSnap.data() || {};
      const { filterOrdersByScope } = require('./authorization');
      if (current.deletedAt || current.isDeleted || !filterOrdersByScope([{ ...current, id: order.id }], scope).length) {
        const error = new Error('Pedido não encontrado ou sem permissão para editá-lo.');
        error.code = 'not-found';
        throw error;
      }
      const currentVersion = Number.isSafeInteger(current.version) && current.version > 0 ? current.version : 1;
      if (currentVersion !== version) {
        const error = new Error(`O pedido foi alterado durante a operação. Consulte novamente e tente de novo (versão atual: ${currentVersion}).`);
        error.code = 'failed-precondition';
        throw error;
      }
      const prevPrice = Number(current.price ?? current.totalPrice) || 0;
      const nextPrice = requestedPrice !== undefined ? updates.price : prevPrice;
      const prevIsExchange = Boolean(current.isExchange);
      const nextIsExchange = updates.isExchange !== undefined ? Boolean(updates.isExchange) : prevIsExchange;
      const prevPaidCents = getOrderPaidCents(current);
      if (!prevIsExchange && nextIsExchange && prevPaidCents > 0) {
        const error = new Error('Não é possível converter o pedido para permuta enquanto houver pagamento registrado. Estorne ou zere o pagamento antes.');
        error.code = 'failed-precondition';
        throw error;
      }
      const prevCustomerContrib = !prevIsExchange ? prevPrice : 0;
      const nextCustomerContrib = !nextIsExchange ? nextPrice : 0;
      const priceDelta = Math.round((nextCustomerContrib - prevCustomerContrib) * 100) / 100;
      const ordersDelta = (prevIsExchange && !nextIsExchange) ? 1 : (!prevIsExchange && nextIsExchange) ? -1 : 0;
      const shouldUpdateCustomerStats = (priceDelta !== 0 || ordersDelta !== 0) && Boolean(current.customerId);
      const customerRef = shouldUpdateCustomerStats ? db.collection('customers').doc(current.customerId) : null;
      const customerSnap = customerRef ? await transaction.get(customerRef) : null;

      const orderUpdates = { ...updates, version: currentVersion + 1, updatedAt: now };
      if (args.items !== undefined) {
        orderUpdates.pricingMode = updates.items.length > 1 ? 'items' : 'unit';
        orderUpdates.unitPrice = updates.items.length === 1 ? updates.items[0].unitPrice : null;
      }
      const isExchangeChanged = updates.isExchange !== undefined && nextIsExchange !== prevIsExchange;
      const shouldRebuildPayment = requestedPrice !== undefined || isExchangeChanged;
      if (shouldRebuildPayment) {
        if (requestedPrice !== undefined) orderUpdates.totalPrice = updates.price;
        const payment = current.payment && typeof current.payment === 'object' ? current.payment : {};
        if (nextIsExchange) {
          orderUpdates.payment = {
            ...payment,
            status: 'paid',
            totalAmount: 0,
            paidAmount: 0,
            remainingAmount: 0,
            method: null,
            paymentDate: null,
          };
        } else {
          const paidAmount = prevPaidCents / 100;
          if (paidAmount > nextPrice) {
            const error = new Error('O novo valor não pode ficar abaixo do total já recebido. Ajuste o valor recebido pelo fluxo financeiro autorizado.');
            error.code = 'failed-precondition';
            throw error;
          }
          const remainingAmount = Math.round((nextPrice - paidAmount) * 100) / 100;
          const paymentStatus = nextPrice === 0 ? 'paid' : paidAmount === 0 ? 'pending' : paidAmount >= nextPrice ? 'paid' : 'partial';
          orderUpdates.payment = { ...payment, status: paymentStatus, totalAmount: nextPrice, paidAmount, remainingAmount };
        }
      }
      transaction.update(orderRef, orderUpdates);
      if (customerRef && customerSnap && customerSnap.exists) {
        const custData = customerSnap.data() || {};
        const nextTotalSpent = Math.max(0, Math.round(((Number(custData.totalSpent) || 0) + priceDelta) * 100) / 100);
        const currentTotalOrders = Number.isFinite(custData.totalOrders) ? custData.totalOrders : 0;
        const nextTotalOrders = Math.max(0, currentTotalOrders + ordersDelta);
        const customerStatsUpdate = {
          totalSpent: nextTotalSpent,
          ...(ordersDelta !== 0 ? { totalOrders: nextTotalOrders } : {}),
          updatedAt: now,
        };
        if (typeof transaction.update === 'function') {
          transaction.update(customerRef, customerStatsUpdate);
        } else {
          transaction.set(customerRef, { ...custData, ...customerStatsUpdate }, { merge: true });
        }
      }
      if (saleSnap.exists) {
        const saleUpdates = { updatedAt: now };
        for (const field of ['customerName', 'customerPhone', 'productName', 'quantity', 'deliveryDate', 'items', 'notes', 'tags', 'exchangeItems', 'exchangeNotes']) {
          if (updates[field] !== undefined) saleUpdates[field] = updates[field];
        }
        if (args.items !== undefined) {
          saleUpdates.pricingMode = orderUpdates.pricingMode;
          saleUpdates.unitPrice = orderUpdates.unitPrice;
        }
        if (shouldRebuildPayment) {
          saleUpdates.isExchange = nextIsExchange;
          saleUpdates.amount = nextIsExchange ? 0 : nextPrice;
          saleUpdates.paymentStatus = orderUpdates.payment.status;
          saleUpdates.paidAmount = nextIsExchange ? 0 : orderUpdates.payment.paidAmount;
          if (nextIsExchange) saleUpdates.paymentMethod = null;
        }
        transaction.update(saleRef, saleUpdates);
      } else if (shouldRebuildPayment) {
        const payment = orderUpdates.payment;
        transaction.set(saleRef, {
          id: order.id,
          orderId: order.id,
          orderNumber: current.orderNumber || identifier,
          userId: current.userId || scope.uid,
          assignedTo: current.assignedTo || null,
          assignedToName: current.assignedToName || null,
          customerId: current.customerId || null,
          customerName: updates.customerName ?? current.customerName ?? 'Cliente não informado',
          customerPhone: updates.customerPhone ?? current.customerPhone ?? null,
          productName: updates.productName ?? current.productName ?? 'Produto',
          quantity: updates.quantity ?? current.quantity ?? 1,
          items: updates.items ?? current.items ?? [],
          pricingMode: orderUpdates.pricingMode ?? current.pricingMode ?? 'unit',
          unitPrice: orderUpdates.unitPrice ?? current.unitPrice ?? null,
          amount: nextIsExchange ? 0 : nextPrice,
          isExchange: nextIsExchange,
          paymentStatus: payment.status,
          paidAmount: nextIsExchange ? 0 : payment.paidAmount,
          paymentMethod: nextIsExchange ? null : (payment.method || null),
          date: current.createdAt || now,
          deliveryDate: updates.deliveryDate ?? current.deliveryDate ?? null,
          status: current.status || 'pending',
          isDeletedFromOrders: false,
          notes: updates.notes ?? current.notes ?? null,
          tags: updates.tags ?? current.tags ?? null,
          createdAt: current.createdAt || now,
          updatedAt: now,
        });
      }
      const response = { success: true, orderNumber: order.data.orderNumber || identifier, version: version + 1, message: 'Pedido atualizado.' };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: now });
      return response;
    });
    return result;
  }

  /** Adiciona um novo item individualmente a um pedido existente, preservando todos os itens atuais e recalculando o total com precisão. */
  async executeAddOrderItem(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'editar pedidos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name || name.length > 300) {
      const error = new Error('Informe o nome do item com até 300 caracteres.');
      error.code = 'invalid-argument';
      throw error;
    }
    const quantity = Number(args.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
      const error = new Error('Informe uma quantidade inteira válida entre 1 e 10000.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (args.isGift !== undefined && typeof args.isGift !== 'boolean') {
      const error = new Error('O campo isGift deve ser verdadeiro ou falso.');
      error.code = 'invalid-argument';
      throw error;
    }
    const isGift = args.isGift === true;
    const unitPrice = isGift
      ? (args.unitPrice === undefined || args.unitPrice === null ? 0 : args.unitPrice)
      : args.unitPrice;
    if (isGift && (typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || Math.round(unitPrice * 100) !== 0)) {
      const error = new Error('Itens marcados como brinde não podem ter valor monetário.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1000000) {
      const error = new Error('Informe um preço unitário válido em reais de até R$ 1.000.000,00.');
      error.code = 'invalid-argument';
      throw error;
    }

    if (isConfirmed(args.confirmed)) {
      if (!Number.isSafeInteger(Number(args.expectedVersion)) || Number(args.expectedVersion) < 1) {
        const error = new Error('Informe a versão do pedido (expectedVersion) obtida na prévia para confirmar a alteração.');
        error.code = 'invalid-argument';
        throw error;
      }
    }

    const db = this.repos.db;
    let idempotency = null;
    if (isConfirmed(args.confirmed)) {
      idempotency = getMcpIdempotencyContext(db, scope, 'add_order_item', args.idempotencyKey, args);
      if (typeof idempotency.ref?.get === 'function') {
        const previous = await idempotency.ref.get();
        const replay = readIdempotentResult(previous, idempotency.payloadHash);
        if (replay) return replay;
      }
    }

    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão para editá-lo.');
      error.code = 'not-found';
      throw error;
    }

    const existingItems = Array.isArray(order.data.items) && order.data.items.length > 0
      ? order.data.items.map((item, index) => ({
          existingIndex: index,
          name: String(item.name || item.productName || '').slice(0, 300),
          quantity: Number.isSafeInteger(Number(item.quantity)) && Number(item.quantity) > 0 ? Number(item.quantity) : 1,
          unitPrice: item.unitPrice !== null && item.unitPrice !== undefined && item.unitPrice !== '' && Number.isFinite(Number(item.unitPrice))
            ? getStoredItemUnitPrice(item)
            : (Number(item.quantity) > 0 ? Number(item.price || 0) / Number(item.quantity) : Number(item.price || 0)),
          ...(item.price !== undefined ? { price: Number(item.price) } : {}),
          ...(item.isGift === true ? { isGift: true } : {}),
        }))
      : (order.data.productName ? [{
          existingIndex: 0,
          name: String(order.data.productName).slice(0, 300),
          quantity: Number.isSafeInteger(Number(order.data.quantity)) && Number(order.data.quantity) > 0 ? Number(order.data.quantity) : 1,
          unitPrice: order.data.unitPrice !== null && order.data.unitPrice !== undefined && order.data.unitPrice !== '' && Number.isFinite(Number(order.data.unitPrice)) && Number(order.data.unitPrice) > 0
            ? Number(order.data.unitPrice)
            : (Number(order.data.quantity) > 0
                ? Math.round(((Number(order.data.price ?? order.data.totalPrice ?? 0)) / Number(order.data.quantity)) * 100) / 100
                : Number(order.data.price ?? order.data.totalPrice ?? 0)),
          price: Number(order.data.price ?? order.data.totalPrice ?? 0),
        }] : []);

    if (existingItems.length >= MAX_ORDER_ITEMS) {
      const error = new Error(`O pedido já atingiu o limite máximo de ${MAX_ORDER_ITEMS} itens.`);
      error.code = 'failed-precondition';
      throw error;
    }

    const newItem = {
      name,
      quantity,
      unitPrice: isGift ? 0 : Math.round(unitPrice * 100) / 100,
      ...(isGift ? { isGift: true } : {}),
      ...(!isGift && typeof args.price === 'number' && Number.isFinite(args.price) && args.price >= 0 ? { price: Math.round(args.price * 100) / 100 } : {}),
    };

    const updatedItems = [...existingItems, newItem];

    return await this.executeUpdateOrder({
      orderNumber: identifier,
      items: updatedItems,
      expectedVersion: args.expectedVersion ?? (Number.isSafeInteger(order.data.version) && order.data.version > 0 ? order.data.version : 1),
      idempotencyKey: args.idempotencyKey,
      confirmed: args.confirmed,
    }, scope, {
      toolName: 'add_order_item',
      idempotencyArgs: args,
      idempotencyContext: idempotency,
    });
  }

  /** Atualização de etapa com suporte a avanço, cancelamento (cancelReason opcional) e reabertura. */
  async executeUpdateOrderStatus(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'atualizar a etapa de produção');
    const identifier = String(args.orderNumber || '').trim();
    const targetStatus = args.status;
    if (!identifier || !['pending', 'in-progress', 'completed', 'cancelled'].includes(targetStatus)) {
      const error = new Error('Informe o pedido e uma etapa de destino válida.');
      error.code = 'invalid-argument';
      throw error;
    }
    if (args.cancelReason !== undefined && args.cancelReason !== null && (typeof args.cancelReason !== 'string' || args.cancelReason.length > 500)) {
      const error = new Error('O motivo do cancelamento não pode exceder 500 caracteres.');
      error.code = 'invalid-argument';
      throw error;
    }
    const cleanCancelReason = typeof args.cancelReason === 'string' ? args.cancelReason.trim() : '';
    const db = this.repos.db;
    let idempotency = null;
    if (isConfirmed(args.confirmed)) {
      idempotency = getMcpIdempotencyContext(db, scope, 'update_order_status', args.idempotencyKey, args);
      const previous = await idempotency.ref.get();
      const replay = readIdempotentResult(previous, idempotency.payloadHash);
      if (replay) return replay;
    }
    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão para editá-lo.');
      error.code = 'not-found';
      throw error;
    }
    const statusAliases = {
      pending: 'pending', pendente: 'pending', received: 'pending', recebido: 'pending', in_contact: 'pending',
      'in-progress': 'in-progress', in_progress: 'in-progress', em_producao: 'in-progress', 'em produção': 'in-progress', 'em producao': 'in-progress', 'em-andamento': 'in-progress', em_andamento: 'in-progress', producao: 'in-progress', produção: 'in-progress',
      completed: 'completed', concluido: 'completed', concluído: 'completed', delivered: 'completed', entregue: 'completed', pronto: 'completed', finished: 'completed',
      cancelled: 'cancelled', canceled: 'cancelled', cancelado: 'cancelled', cancelada: 'cancelled',
    };
    const currentStatus = statusAliases[String(order.data.status || 'pending').toLowerCase().trim()];
    if (!currentStatus) {
      const error = new Error('O status atual do pedido não é reconhecido; nenhuma alteração foi feita.');
      error.code = 'failed-precondition';
      throw error;
    }
    const allowedNext = {
      pending: ['in-progress', 'completed', 'cancelled'],
      'in-progress': ['pending', 'completed', 'cancelled'],
      completed: ['pending', 'in-progress', 'cancelled'],
      cancelled: ['pending', 'in-progress'],
    };
    if (!allowedNext[currentStatus]?.includes(targetStatus)) {
      const error = new Error(`Transição não permitida: ${currentStatus} para ${targetStatus}.`);
      error.code = 'failed-precondition';
      throw error;
    }
    const version = Number.isSafeInteger(order.data.version) && order.data.version > 0 ? order.data.version : 1;
    if (!Number.isSafeInteger(args.expectedVersion) || args.expectedVersion !== version) {
      const error = new Error(`A versão do pedido mudou ou não foi informada. Consulte novamente antes de alterar (versão atual: ${version}).`);
      error.code = 'failed-precondition';
      throw error;
    }
    const preview = {
      orderNumber: order.data.orderNumber || identifier,
      customerName: order.data.customerName || '',
      fromStatus: currentStatus,
      toStatus: targetStatus,
      ...(targetStatus === 'cancelled' && cleanCancelReason ? { cancelReason: cleanCancelReason } : {}),
      version,
    };
    if (!isConfirmed(args.confirmed)) return { success: true, status: 'preview', requiresConfirmation: true, preview, message: 'Mostre a mudança de etapa e só grave após confirmação explícita.' };
    if (typeof db?.runTransaction !== 'function') {
      const error = new Error('Gravação segura indisponível; a etapa não foi alterada.');
      error.code = 'failed-precondition';
      throw error;
    }
    const now = new Date().toISOString();
    return db.runTransaction(async (transaction) => {
      const orderRef = db.collection('orders').doc(order.id);
      const saleRef = db.collection('salesLedger').doc(order.id);
      const [idempotencySnap, orderSnap, saleSnap] = await Promise.all([
        transaction.get(idempotency.ref), transaction.get(orderRef), transaction.get(saleRef),
      ]);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return replay;
      if (!orderSnap.exists) {
        const error = new Error('Pedido não encontrado.');
        error.code = 'not-found';
        throw error;
      }
      const current = orderSnap.data() || {};
      if (current.deletedAt || current.isDeleted || !filterOrdersByScope([{ ...current, id: order.id }], scope).length) {
        const error = new Error('Pedido não encontrado ou sem permissão para editá-lo.');
        error.code = 'not-found';
        throw error;
      }
      const currentVersion = Number.isSafeInteger(current.version) && current.version > 0 ? current.version : 1;
      const liveStatus = statusAliases[String(current.status || 'pending').toLowerCase().trim()];
      if (currentVersion !== version || !liveStatus || liveStatus !== currentStatus || !allowedNext[liveStatus]?.includes(targetStatus)) {
        const error = new Error('O pedido mudou durante a operação. Consulte novamente e tente outra vez.');
        error.code = 'failed-precondition';
        throw error;
      }
      const orderUpdates = { status: targetStatus, version: currentVersion + 1, updatedAt: now };
      if (targetStatus === 'cancelled') {
        orderUpdates.cancelReason = cleanCancelReason || null;
        orderUpdates.cancelledAt = now;
      } else if (liveStatus === 'cancelled') {
        orderUpdates.cancelReason = null;
        orderUpdates.cancelledAt = null;
      }
      if (targetStatus !== 'completed' && current.isArchived) {
        orderUpdates.isArchived = false;
        orderUpdates.archivedAt = null;
        orderUpdates.archivedBy = null;
      }
      transaction.update(orderRef, orderUpdates);
      if (saleSnap.exists) transaction.update(saleRef, { status: targetStatus, updatedAt: now });
      const response = {
        success: true,
        orderNumber: current.orderNumber || identifier,
        status: targetStatus,
        ...(targetStatus === 'cancelled' && cleanCancelReason ? { cancelReason: cleanCancelReason } : {}),
        version: currentVersion + 1,
        message: 'Etapa do pedido atualizada.',
      };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: now });
      return response;
    });
  }

  /** Arquiva um pedido concluído e integralmente pago (incluindo permutas), respeitando o gate de orderArchiveGate.ts. */
  async executeArchiveOrder(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'arquivar pedidos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const db = this.repos.db;
    let idempotency = null;
    if (isConfirmed(args.confirmed)) {
      idempotency = getMcpIdempotencyContext(db, scope, 'archive_order', args.idempotencyKey, args);
      const previous = await idempotency.ref.get();
      const replay = readIdempotentResult(previous, idempotency.payloadHash);
      if (replay) return replay;
    }
    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão para arquivá-lo.');
      error.code = 'not-found';
      throw error;
    }
    const assertArchiveEligible = (data) => {
      const status = String(data.status || 'pending').toLowerCase().trim();
      const isCompleted = ['completed', 'concluido', 'concluído', 'delivered', 'entregue', 'pronto', 'finished'].includes(status);
      const isPaid = data.payment?.status === 'paid';
      if (!isCompleted && !isPaid) {
        const error = new Error('Só é possível arquivar pedidos concluídos e pagos.');
        error.code = 'failed-precondition';
        throw error;
      }
      if (!isCompleted) {
        const error = new Error('Conclua o pedido antes de arquivar.');
        error.code = 'failed-precondition';
        throw error;
      }
      if (!isPaid) {
        const error = new Error('Pedido concluído, mas o pagamento ainda está pendente. Quite o pagamento para arquivar.');
        error.code = 'failed-precondition';
        throw error;
      }
    };
    assertArchiveEligible(order.data);
    const version = Number.isSafeInteger(order.data.version) && order.data.version > 0 ? order.data.version : 1;
    if (!Number.isSafeInteger(args.expectedVersion) || args.expectedVersion !== version) {
      const error = new Error(`A versão do pedido mudou ou não foi informada. Consulte novamente antes de arquivar (versão atual: ${version}).`);
      error.code = 'failed-precondition';
      throw error;
    }
    const preview = {
      orderNumber: order.data.orderNumber || identifier,
      customerName: order.data.customerName || '',
      isArchived: true,
      version,
    };
    if (!isConfirmed(args.confirmed)) {
      return { success: true, status: 'preview', requiresConfirmation: true, preview, message: 'Mostre a prévia do arquivamento e só grave após confirmação explícita.' };
    }
    if (typeof db?.runTransaction !== 'function') {
      const error = new Error('Gravação segura indisponível; o pedido não foi arquivado.');
      error.code = 'failed-precondition';
      throw error;
    }
    const now = new Date().toISOString();
    return db.runTransaction(async (transaction) => {
      const orderRef = db.collection('orders').doc(order.id);
      const [idempotencySnap, orderSnap] = await Promise.all([
        transaction.get(idempotency.ref), transaction.get(orderRef),
      ]);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return replay;
      if (!orderSnap.exists) {
        const error = new Error('Pedido não encontrado.');
        error.code = 'not-found';
        throw error;
      }
      const current = orderSnap.data() || {};
      if (current.deletedAt || current.isDeleted || !filterOrdersByScope([{ ...current, id: order.id }], scope).length) {
        const error = new Error('Pedido não encontrado ou sem permissão para arquivá-lo.');
        error.code = 'not-found';
        throw error;
      }
      const currentVersion = Number.isSafeInteger(current.version) && current.version > 0 ? current.version : 1;
      if (currentVersion !== version) {
        const error = new Error('O pedido mudou durante a operação. Consulte novamente e tente outra vez.');
        error.code = 'failed-precondition';
        throw error;
      }
      assertArchiveEligible(current);
      transaction.update(orderRef, {
        isArchived: true,
        archivedAt: now,
        archivedBy: scope.uid,
        version: currentVersion + 1,
        updatedAt: now,
      });
      const response = {
        success: true,
        orderNumber: current.orderNumber || identifier,
        isArchived: true,
        version: currentVersion + 1,
        message: 'Pedido arquivado.',
      };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: now });
      return response;
    });
  }

  /** Desarquiva um pedido, restaurando-o para a fila principal. */
  async executeUnarchiveOrder(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'desarquivar pedidos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const db = this.repos.db;
    let idempotency = null;
    if (isConfirmed(args.confirmed)) {
      idempotency = getMcpIdempotencyContext(db, scope, 'unarchive_order', args.idempotencyKey, args);
      const previous = await idempotency.ref.get();
      const replay = readIdempotentResult(previous, idempotency.payloadHash);
      if (replay) return replay;
    }
    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão para desarquivá-lo.');
      error.code = 'not-found';
      throw error;
    }
    const version = Number.isSafeInteger(order.data.version) && order.data.version > 0 ? order.data.version : 1;
    if (!Number.isSafeInteger(args.expectedVersion) || args.expectedVersion !== version) {
      const error = new Error(`A versão do pedido mudou ou não foi informada. Consulte novamente antes de desarquivar (versão atual: ${version}).`);
      error.code = 'failed-precondition';
      throw error;
    }
    const preview = {
      orderNumber: order.data.orderNumber || identifier,
      customerName: order.data.customerName || '',
      isArchived: false,
      version,
    };
    if (!isConfirmed(args.confirmed)) {
      return { success: true, status: 'preview', requiresConfirmation: true, preview, message: 'Mostre a prévia do desarquivamento e só grave após confirmação explícita.' };
    }
    if (typeof db?.runTransaction !== 'function') {
      const error = new Error('Gravação segura indisponível; o pedido não foi desarquivado.');
      error.code = 'failed-precondition';
      throw error;
    }
    const now = new Date().toISOString();
    return db.runTransaction(async (transaction) => {
      const orderRef = db.collection('orders').doc(order.id);
      const [idempotencySnap, orderSnap] = await Promise.all([
        transaction.get(idempotency.ref), transaction.get(orderRef),
      ]);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return replay;
      if (!orderSnap.exists) {
        const error = new Error('Pedido não encontrado.');
        error.code = 'not-found';
        throw error;
      }
      const current = orderSnap.data() || {};
      if (current.deletedAt || current.isDeleted || !filterOrdersByScope([{ ...current, id: order.id }], scope).length) {
        const error = new Error('Pedido não encontrado ou sem permissão para desarquivá-lo.');
        error.code = 'not-found';
        throw error;
      }
      const currentVersion = Number.isSafeInteger(current.version) && current.version > 0 ? current.version : 1;
      if (currentVersion !== version) {
        const error = new Error('O pedido mudou durante a operação. Consulte novamente e tente outra vez.');
        error.code = 'failed-precondition';
        throw error;
      }
      transaction.update(orderRef, {
        isArchived: false,
        archivedAt: null,
        archivedBy: null,
        version: currentVersion + 1,
        updatedAt: now,
      });
      const response = {
        success: true,
        orderNumber: current.orderNumber || identifier,
        isArchived: false,
        version: currentVersion + 1,
        message: 'Pedido desarquivado.',
      };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: now });
      return response;
    });
  }

  /** Atalho com schema restrito para alterações de entrega; reutiliza toda a validação transacional existente. */
  async executeUpdateDeliveryDetails(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'alterar dados de entrega');
    if (args.deliveryDate === undefined && args.notes === undefined) {
      const error = new Error('Informe uma nova data ou observação de entrega.');
      error.code = 'invalid-argument';
      throw error;
    }
    const rawKey = typeof args.idempotencyKey === 'string' ? args.idempotencyKey.trim() : '';
    const deliveryIdempotencyKey = /^[A-Za-z0-9._:-]{8,128}$/.test(rawKey)
      ? `${rawKey.slice(0, 119)}:delivery`
      : rawKey;
    return this.executeUpdateOrder({
      orderNumber: args.orderNumber,
      ...(args.deliveryDate !== undefined ? { deliveryDate: args.deliveryDate } : {}),
      ...(args.notes !== undefined ? { notes: args.notes } : {}),
      expectedVersion: args.expectedVersion,
      idempotencyKey: deliveryIdempotencyKey,
      confirmed: args.confirmed,
    }, scope);
  }

  /** Cria um cliente com campos permitidos e confirmação explícita. */
  async executeCreateCustomer(args = {}, scope) {
    requireMcpModulePermission(scope, 'customers', 'create', 'cadastrar clientes');
    const fields = ['name', 'phone', 'email', 'street', 'number', 'complement', 'city', 'state', 'zipCode', 'country', 'birthday', 'status', 'notes'];
    const limits = { name: 200, phone: 50, email: 254, street: 200, number: 30, complement: 100, city: 100, state: 50, zipCode: 20, country: 100, birthday: 10, status: 20, notes: 1000 };
    const customer = {};
    for (const field of fields) {
      if (args[field] === undefined) continue;
      if (typeof args[field] !== 'string' || args[field].length > limits[field]) throw new Error(`O campo ${field} é inválido ou excede ${limits[field]} caracteres.`);
      const value = args[field].trim();
      if (field === 'name' && !value) throw new Error('Nome do cliente é obrigatório.');
      if (field === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error('Informe um e-mail válido.');
      if (field === 'birthday' && value && !isValidDateOnly(value)) { const error = new Error('Informe uma data de aniversário válida em AAAA-MM-DD.'); error.code = 'invalid-argument'; throw error; }
      if (field === 'status' && !['active', 'vip', 'recurring', 'defaulter', 'partner'].includes(value)) { const error = new Error('Categoria de cliente inválida.'); error.code = 'invalid-argument'; throw error; }
      customer[field] = value;
    }
    if (!customer.name) throw new Error('Nome do cliente é obrigatório.');
    const phoneDigits = String(customer.phone || '').replace(/\D/g, '');
    const preview = { ...customer };
    if (!isConfirmed(args.confirmed)) return { success: true, status: 'preview', requiresConfirmation: true, preview, message: 'Prévia pronta. Mostre os dados ao usuário e só cadastre após confirmação explícita.' };

    const db = this.repos.db;
    if (!db) throw new Error('Banco de dados indisponível.');
    const customerRef = db.collection('customers').doc();
    const idempotency = getMcpIdempotencyContext(db, scope, 'create_customer', args.idempotencyKey, args);
    const now = new Date().toISOString();
    const result = await db.runTransaction(async (transaction) => {
      const idempotencySnap = await transaction.get(idempotency.ref);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return replay;
      if (phoneDigits) {
        const duplicateQuery = db.collection('customers').where('phoneDigits', '==', phoneDigits);
        const duplicateSnap = await transaction.get(duplicateQuery);
        const { filterCustomersByScope } = require('./authorization');
        const duplicate = (duplicateSnap.docs || []).some((doc) => filterCustomersByScope([{ ...(doc.data() || {}), id: doc.id }], scope).length > 0);
        if (duplicate) throw new Error('Já existe um cliente acessível com este telefone. Consulte a base e atualize o cadastro existente.');
      }
      transaction.set(customerRef, {
        ...customer,
        phoneDigits,
        userId: scope.uid,
        createdBy: scope.uid,
        createdByName: scope.displayName || scope.email || 'ChatGPT',
        createdAt: now,
        updatedAt: now,
        totalOrders: 0,
        totalSpent: 0,
      });
      const response = { success: true, customerId: customerRef.id, message: 'Cliente cadastrado.' };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: now });
      return response;
    });
    return result;
  }

  /** Atualiza somente campos de contato permitidos de um cliente autorizado. */
  async executeUpdateCustomer(args = {}, scope) {
    requireMcpModulePermission(scope, 'customers', 'edit', 'editar clientes');
    const customerId = String(args.customerId || '').trim();
    if (!customerId || customerId.includes('/')) throw new Error('Informe um ID de cliente válido.');
    const fields = ['name', 'phone', 'email', 'street', 'number', 'complement', 'city', 'state', 'zipCode', 'country', 'birthday', 'status', 'notes'];
    const limits = { name: 200, phone: 50, email: 254, street: 200, number: 30, complement: 100, city: 100, state: 50, zipCode: 20, country: 100, birthday: 10, status: 20, notes: 1000 };
    const updates = {};
    for (const field of fields) {
      if (args[field] === undefined) continue;
      if (typeof args[field] !== 'string' || args[field].length > limits[field]) throw new Error(`O campo ${field} é inválido ou excede ${limits[field]} caracteres.`);
      const value = args[field].trim();
      if (field === 'name' && !value) throw new Error('O nome do cliente não pode ficar vazio.');
      if (field === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error('Informe um e-mail válido.');
      if (field === 'birthday' && value && !isValidDateOnly(value)) { const error = new Error('Informe uma data de aniversário válida em AAAA-MM-DD.'); error.code = 'invalid-argument'; throw error; }
      if (field === 'status' && !['active', 'vip', 'recurring', 'defaulter', 'partner'].includes(value)) { const error = new Error('Categoria de cliente inválida.'); error.code = 'invalid-argument'; throw error; }
      updates[field] = value;
    }
    if (!Object.keys(updates).length) throw new Error('Informe pelo menos um campo para alterar.');
    const customer = await this.repos.getScopedCustomerDocument(scope, customerId);
    if (!customer || customer.data.deletedAt || customer.data.isDeleted) throw new Error('Cliente não encontrado ou sem permissão.');
    const preview = { customerId, currentName: customer.data.name || customer.data.fullName || '', changes: updates };
    if (!isConfirmed(args.confirmed)) return { success: true, status: 'preview', requiresConfirmation: true, preview, message: 'Prévia pronta. Mostre as alterações e só salve após confirmação explícita.' };

    const db = this.repos.db;
    const idempotency = getMcpIdempotencyContext(db, scope, 'update_customer', args.idempotencyKey, args);
    const customerRef = db.collection('customers').doc(customerId);
    const result = await db.runTransaction(async (transaction) => {
      const [idempotencySnap, customerSnap] = await Promise.all([transaction.get(idempotency.ref), transaction.get(customerRef)]);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return replay;
      if (!customerSnap.exists) throw new Error('Cliente não encontrado ou sem permissão.');
      const current = customerSnap.data() || {};
      const { filterCustomersByScope } = require('./authorization');
      if (!filterCustomersByScope([{ ...current, id: customerId }], scope).length) throw new Error('Cliente não encontrado ou sem permissão.');
      if (updates.phone !== undefined) {
        const phoneDigits = updates.phone.replace(/\D/g, '');
        if (phoneDigits) {
          const duplicateQuery = db.collection('customers').where('phoneDigits', '==', phoneDigits);
          const duplicateSnap = await transaction.get(duplicateQuery);
          const duplicate = (duplicateSnap.docs || []).some((doc) => doc.id !== customerId && filterCustomersByScope([{ ...(doc.data() || {}), id: doc.id }], scope).length > 0);
          if (duplicate) throw new Error('Já existe outro cliente acessível com este telefone.');
        }
        updates.phoneDigits = phoneDigits;
      }
      const now = new Date().toISOString();
      transaction.update(customerRef, { ...updates, updatedAt: now });
      const response = { success: true, customerId, message: 'Cliente atualizado.' };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: now });
      return response;
    });
    return result;
  }

  /** Consulta histórico de pagamentos sem expor pedidos fora do escopo do usuário. */
  async executeQueryOrderPayments(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'view', 'consultar pagamentos de pedidos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) throw new Error('Informe o número ou ID do pedido.');
    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) throw new Error('Pedido não encontrado ou sem permissão.');
    const payment = order.data.payment || {};
    const totalAmount = Number(payment.totalAmount ?? order.data.price ?? order.data.totalPrice ?? 0);
    const paidAmount = Number(payment.paidAmount ?? order.data.paidAmount ?? 0);
    const remainingAmount = Math.max(0, roundMoney(totalAmount - paidAmount));
    return {
      orderNumber: order.data.orderNumber || identifier,
      customerName: order.data.customerName || '',
      totalAmount: roundMoney(totalAmount),
      paidAmount: roundMoney(paidAmount),
      remainingAmount,
      status: payment.status || (remainingAmount === 0 && totalAmount > 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'pending'),
      history: Array.isArray(payment.history) ? payment.history : [],
      historyAvailable: Array.isArray(payment.history),
    };
  }

  /** Carrega o pedido autorizado para iniciar o widget de recebimento. */
  async executeGetOrderPaymentForm(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'registrar pagamentos');
    const identifier = String(args.orderNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const scoped = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!scoped || scoped.data.deletedAt || scoped.data.isDeleted) {
      const error = new Error('Pedido não encontrado ou sem permissão.');
      error.code = 'not-found';
      throw error;
    }
    const payment = scoped.data.payment || {};
    const totalAmount = roundMoney(Number(payment.totalAmount ?? scoped.data.price ?? scoped.data.totalPrice ?? 0));
    const paidAmount = roundMoney(Number(payment.paidAmount ?? scoped.data.paidAmount ?? 0));
    return {
      state: 'registering-payment',
      order: {
        id: scoped.id,
        orderNumber: scoped.data.orderNumber || identifier,
        customerName: scoped.data.customerName || '',
        totalAmount,
        paidAmount,
        remainingAmount: roundMoney(Math.max(0, totalAmount - paidAmount)),
        status: String(scoped.data.status || '').toLowerCase(),
        isExchange: scoped.data.isExchange === true,
      },
    };
  }

  /** Registra um pagamento em transação, com saldo validado e idempotência. */
  async executeRegisterOrderPayment(args = {}, scope) {
    requireMcpModulePermission(scope, 'orders', 'edit', 'registrar pagamentos');
    const identifier = String(args.orderNumber || '').trim();
    const amountCents = Math.round((Number(args.amount) + Number.EPSILON) * 100);
    const amount = amountCents / 100;
    const method = normalizePaymentMethod(args.method);
    const idempotencyKey = String(args.idempotencyKey || '').trim();
    if (!identifier) throw new Error('Informe o número ou ID do pedido.');
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) throw new Error('O valor do pagamento deve ser maior que zero e menor ou igual a R$ 1.000.000,00.');
    if (!method) throw new Error('Forma de pagamento inválida. Utilize PIX, dinheiro, crédito, débito ou transferência.');
    if (idempotencyKey.length < 8 || idempotencyKey.length > 128) throw new Error('Informe uma chave de idempotência entre 8 e 128 caracteres.');
    const notes = args.notes === undefined ? '' : String(args.notes).trim();
    if (notes.length > 300) throw new Error('A observação do pagamento deve ter no máximo 300 caracteres.');

    const order = await this.repos.getScopedOrderDocument(scope, identifier);
    if (!order || order.data.deletedAt || order.data.isDeleted) throw new Error('Pedido não encontrado ou sem permissão.');
    const currentPayment = order.data.payment || {};
    const totalCents = Math.round(Number(currentPayment.totalAmount ?? order.data.price ?? order.data.totalPrice ?? 0) * 100);
    const paidCents = Math.round(Number(currentPayment.paidAmount ?? order.data.paidAmount ?? 0) * 100);
    const remainingCents = Math.max(0, totalCents - paidCents);
    const paidAmount = paidCents / 100;
    const remainingAmount = remainingCents / 100;
    if (!isConfirmed(args.confirmed)) {
      if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(paidCents) || totalCents < 0 || paidCents < 0 || paidCents > totalCents) { const error = new Error('Os valores financeiros do pedido são inválidos.'); error.code = 'failed-precondition'; throw error; }
      if (order.data.isExchange === true || order.data.status === 'cancelled') { const error = new Error('Não é possível registrar pagamento em pedido de permuta ou cancelado.'); error.code = 'failed-precondition'; throw error; }
      if (amountCents > remainingCents) throw new Error(`O pagamento supera o saldo do pedido (R$ ${remainingAmount.toFixed(2)}). Consulte os pagamentos antes de tentar novamente.`);
      const preview = {
        orderNumber: order.data.orderNumber || identifier,
        customerName: order.data.customerName || '',
        amount,
        method,
        currentPaidAmount: paidAmount,
        newPaidAmount: (paidCents + amountCents) / 100,
        remainingAfterPayment: (remainingCents - amountCents) / 100,
        notes,
      };
      return { success: true, status: 'preview', requiresConfirmation: true, preview, message: 'Prévia pronta. Mostre o valor, pedido e forma de pagamento ao usuário; só registre após confirmação explícita.' };
    }

    const db = this.repos.db;
    const idempotency = getMcpIdempotencyContext(db, scope, 'register_order_payment', args.idempotencyKey, args);
    const paymentSource = ['chatgpt-mcp', 'mcp-api-key', 'mcp-external'].includes(scope.orderSource)
      ? scope.orderSource
      : 'chatgpt-mcp';
    const paymentEntry = {
      amount,
      date: new Date().toISOString(),
      method,
      notes: notes || null,
      idempotencyKey,
      registeredBy: scope.uid,
      source: paymentSource,
    };
    const result = await db.runTransaction(async (transaction) => {
      const orderRef = db.collection('orders').doc(order.id);
      const saleRef = db.collection('salesLedger').doc(order.id);
      const [idempotencySnap, orderSnap, saleSnap] = await Promise.all([
        transaction.get(idempotency.ref), transaction.get(orderRef), transaction.get(saleRef),
      ]);
      const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
      if (replay) return { response: replay };
      if (!orderSnap.exists) throw new Error('Pedido não encontrado.');
      const current = orderSnap.data() || {};
      const { filterOrdersByScope } = require('./authorization');
      if (current.deletedAt || current.isDeleted || !filterOrdersByScope([{ ...current, id: order.id }], scope).length) {
        throw new Error('Pedido não encontrado ou sem permissão.');
      }
      const payment = current.payment || {};
      const history = Array.isArray(payment.history) ? payment.history : [];
      const duplicate = history.find((entry) => entry?.idempotencyKey === idempotencyKey);
      if (duplicate) {
        if (roundMoney(duplicate.amount) !== amount || duplicate.method !== method || (duplicate.notes || '') !== (notes || '')) {
          const error = new Error('Esta chave de pagamento já foi usada com dados diferentes.');
          error.code = 'already-exists';
          throw error;
        }
        const response = { success: true, duplicate: true, orderNumber: current.orderNumber || identifier, payment: duplicate, message: 'Este pagamento já havia sido registrado; nenhuma duplicata foi criada.' };
        transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: paymentEntry.date });
        return { response };
      }
      if (current.isExchange === true || current.status === 'cancelled') { const error = new Error('Não é possível registrar pagamento em pedido de permuta ou cancelado.'); error.code = 'failed-precondition'; throw error; }
      const liveTotalCents = Math.round(Number(payment.totalAmount ?? current.price ?? current.totalPrice ?? 0) * 100);
      const livePaidCents = Math.round(Number(payment.paidAmount ?? current.paidAmount ?? 0) * 100);
      if (!Number.isSafeInteger(liveTotalCents) || !Number.isSafeInteger(livePaidCents) || liveTotalCents < 0 || livePaidCents < 0 || livePaidCents > liveTotalCents) { const error = new Error('Os valores financeiros do pedido são inválidos.'); error.code = 'failed-precondition'; throw error; }
      const liveTotal = liveTotalCents / 100;
      const liveRemainingCents = Math.max(0, liveTotalCents - livePaidCents);
      const liveRemaining = liveRemainingCents / 100;
      if (amountCents > liveRemainingCents) throw new Error(`O pagamento supera o saldo do pedido (R$ ${liveRemaining.toFixed(2)}). Consulte os pagamentos antes de tentar novamente.`);
      const newPaidCents = livePaidCents + amountCents;
      const newPaid = newPaidCents / 100;
      const status = newPaidCents >= liveTotalCents && liveTotalCents > 0 ? 'paid' : 'partial';
      const newHistory = [...history, paymentEntry];
      const updatedPayment = {
        ...payment,
        status,
        method,
        totalAmount: liveTotal,
        paidAmount: newPaid,
        remainingAmount: (liveTotalCents - newPaidCents) / 100,
        paymentDate: paymentEntry.date,
        history: newHistory,
      };
      const now = new Date().toISOString();
      const orderUpdate = {
        payment: updatedPayment,
        version: (Number.isSafeInteger(current.version) && current.version > 0 ? current.version : 1) + 1,
        updatedAt: now,
      };
      const minimumDepositCents = Math.round(liveTotalCents * 0.3);
      const hasMetMinimumDeposit = newPaidCents >= minimumDepositCents || newPaidCents >= liveTotalCents;
      if (hasMetMinimumDeposit && Array.isArray(current.tags)) {
        const remainingTags = current.tags.filter((tag) => {
          const tagName = typeof tag === 'string' ? tag : tag?.name;
          return String(tagName || '').trim().toLowerCase() !== 'aguardando sinal';
        });
        if (remainingTags.length !== current.tags.length) orderUpdate.tags = remainingTags;
      }
      if (current.requiresFinancialApproval === true) {
        orderUpdate.requiresFinancialApproval = !hasMetMinimumDeposit;
      }
      transaction.update(orderRef, orderUpdate);
      const eventRef = typeof orderRef.collection === 'function'
        ? orderRef.collection('paymentEvents').doc(idempotencyKey)
        : db.collection(`orders/${order.id}/paymentEvents`).doc(idempotencyKey);
      const writeEvent = typeof transaction.create === 'function' ? transaction.create.bind(transaction) : transaction.set.bind(transaction);
      writeEvent(eventRef, {
        type: 'payment',
        amount,
        method,
        notes: notes || null,
        occurredAt: paymentEntry.date,
        actorUid: scope.uid,
        source: paymentSource,
        idempotencyKey,
        createdAt: now,
      });
      if (saleSnap.exists) {
        transaction.update(saleRef, { paidAmount: newPaid, paymentStatus: status, paymentMethod: method, updatedAt: now });
      } else {
        transaction.set(saleRef, {
          id: order.id,
          orderId: order.id,
          orderNumber: current.orderNumber || '',
          userId: current.userId || scope.uid,
          assignedTo: current.assignedTo || null,
          assignedToName: current.assignedToName || null,
          customerId: current.customerId || null,
          customerName: current.customerName || 'Cliente não informado',
          customerPhone: current.customerPhone || null,
          productName: current.productName || 'Produto',
          quantity: Number(current.quantity) || 1,
          amount: liveTotal,
          paymentStatus: status,
          paidAmount: newPaid,
          paymentMethod: method,
          date: current.createdAt || now,
          deliveryDate: current.deliveryDate || null,
          status: current.status || 'pending',
          isDeletedFromOrders: false,
          createdAt: current.createdAt || now,
          updatedAt: now,
        });
      }
      const response = { success: true, orderNumber: current.orderNumber || identifier, paidAmount: newPaid, remainingAmount: updatedPayment.remainingAmount, status, message: `Pagamento de R$ ${amount.toFixed(2)} registrado no pedido ${current.orderNumber || identifier}.` };
      transaction.set(idempotency.ref, { payloadHash: idempotency.payloadHash, result: response, completed: true, createdAt: paymentEntry.date });
      return { response };
    });
    return result.response;
  }

  /**
   * Ferramenta 9: Rascunho de Pedido com Contrato Compatível (IA-03 & R03)
   */
  async executeExtractOrderDraft(args = {}, scope) {
    if (!args.customerName && !args.productSummary && !args.productName) {
      return await this.executeGetOrderForm(args, scope);
    }

    const identity = await this.resolveCustomerIdentity(args.customerName, args.customerPhone, scope);
    if (identity.ambiguous) {
      return { preparationStatus: 'identification_required', requiresIdentification: true,
        preparationNotice: 'Nome ambíguo. Informe o telefone ou identificador do cliente antes de preparar o rascunho.' };
    }
    const phone = identity.phone;

    const pName = args.productName || args.productSummary || 'Personalizado Luisices';

    let draftDeliveryDate = args.deliveryDate || '';
    const draftWarnings = [];
    if (draftDeliveryDate) {
      try {
        const dVal = validateAndNormalizeDeliveryDate(draftDeliveryDate);
        draftDeliveryDate = dVal.deliveryDate;
        if (dVal.isUrgent) {
          draftWarnings.push('Prazo urgente detectado: data de entrega em menos de 24-48 horas.');
        }
      } catch (dErr) {
        draftWarnings.push(`Atenção ao prazo: ${dErr.message}`);
      }
    }

    const draftLines = [
      `📝 **Rascunho de Pedido Preparado**`,
      `• **Cliente:** ${args.customerName || 'Cliente'}${phone ? ` (${normalizePhone(phone)})` : ''}`,
      `• **Produto:** ${pName}${args.quantity ? ` (${args.quantity} un)` : ''}`,
    ];
    if (args.theme) draftLines.push(`• **Tema:** ${args.theme}`);
    if (draftDeliveryDate) draftLines.push(`• **Data Prevista:** ${draftDeliveryDate}`);
    if (args.totalPrice != null && args.totalPrice !== '') draftLines.push(`• **Valor Estimado:** R$ ${Number(args.totalPrice).toFixed(2)}`);
    if (draftWarnings.length > 0) {
      draftLines.push(`⚠️ **Alertas:** ${draftWarnings.join(' | ')}`);
    }
    draftLines.push(`\n💡 *Para confirmar e salvar oficialmente este pedido na fila do ateliê, execute a ferramenta create_order com estes dados.*`);
    const formattedSummary = draftLines.join('\n');

    return {
      preparationStatus: 'draft_prepared',
      customerName: args.customerName || 'Cliente',
      customerPhone: normalizePhone(phone),
      productName: pName,
      productSummary: pName,
      quantity: args.quantity != null && Number(args.quantity) > 0 && Number.isFinite(Number(args.quantity)) ? Number(args.quantity) : undefined,
      totalPrice: args.totalPrice != null && args.totalPrice !== '' && Number.isFinite(Number(args.totalPrice)) ? Number(args.totalPrice) : undefined,
      paidAmount: args.paidAmount != null && args.paidAmount !== '' && Number.isFinite(Number(args.paidAmount)) ? Number(args.paidAmount) : undefined,
      deliveryDate: draftDeliveryDate,
      theme: args.theme || '',
      notes: args.notes || '',
      warnings: draftWarnings.length > 0 ? draftWarnings : undefined,
      formattedSummary,
      nextActionHint: 'Para gravar e registrar oficialmente este pedido na fila de produção do sistema Luisices, execute a ferramenta create_order com estes parâmetros.',
    };
  }

  /**
   * Ferramenta 10: Criar e Registrar Pedido no Sistema (via ChatGPT / MCP)
   */
  async executeCreateOrder(args = {}, scope, options = {}) {
    if (!scope || !scope.uid) {
      throw new Error('Usuário não autenticado.');
    }

    requireMcpModulePermission(scope, 'orders', 'create', 'criar pedidos');

    // O contrato original de create_order não incluía confirmed. Esses clientes
    // invocam uma ação de gravação após autorização no host. A prévia permanece
    // disponível explicitamente, sem transformar chamadas antigas em rascunhos.
    if (args.confirmed !== undefined && ![true, false, 'true', 'false'].includes(args.confirmed)) {
      const error = new Error('confirmed deve ser verdadeiro ou falso.');
      error.code = 'invalid-argument';
      throw error;
    }
    const previewOnly = args.confirmed === false || args.confirmed === 'false';

    const cleanCustomer = String(args.customerName || '').trim();
    if (!cleanCustomer) {
      throw new Error('Nome do cliente é obrigatório para registrar o pedido.');
    }

    if (args.isExchange !== undefined && typeof args.isExchange !== 'boolean') {
      const error = new Error('O campo isExchange deve ser verdadeiro ou falso.');
      error.code = 'invalid-argument';
      throw error;
    }
    const isExchange = args.isExchange === true;

    if (args.exchangeNotes !== undefined && args.exchangeNotes !== null && (typeof args.exchangeNotes !== 'string' || args.exchangeNotes.length > 1000)) {
      const error = new Error('O campo exchangeNotes é inválido ou excede 1000 caracteres.');
      error.code = 'invalid-argument';
      throw error;
    }
    const cleanExchangeNotes = typeof args.exchangeNotes === 'string' ? (args.exchangeNotes.trim() || null) : null;

    let cleanExchangeItems = null;
    if (args.exchangeItems !== undefined && args.exchangeItems !== null) {
      if (!Array.isArray(args.exchangeItems) || args.exchangeItems.length > MAX_ORDER_ITEMS) {
        const error = new Error(`Uma permuta pode ter no máximo ${MAX_ORDER_ITEMS} itens recebidos.`);
        error.code = 'invalid-argument';
        throw error;
      }
      cleanExchangeItems = args.exchangeItems.map((exItem) => {
        const exName = typeof exItem?.name === 'string' ? exItem.name.trim() : '';
        const exQty = Number(exItem?.quantity);
        const hasValue = exItem?.value !== undefined && exItem?.value !== null;
        const exVal = hasValue ? Number(exItem.value) : undefined;
        const hasStatus = exItem?.status !== undefined && exItem?.status !== null && exItem?.status !== '';
        const exStatus = hasStatus ? String(exItem.status) : 'promised';
        const exReceivedAt = typeof exItem?.receivedAt === 'string' && exItem.receivedAt.trim()
          ? exItem.receivedAt.trim()
          : undefined;
        if (!exName || exName.length > 200 || !Number.isSafeInteger(exQty) || exQty < 1 || exQty > 10000
          || (hasValue && (!Number.isFinite(exVal) || exVal < 0 || exVal > 1000000))
          || (exStatus !== 'promised' && exStatus !== 'received')) {
          const error = new Error('Confira os itens recebidos na permuta: nome, quantidade e valor precisam ser válidos.');
          error.code = 'invalid-argument';
          throw error;
        }
        return {
          name: exName,
          quantity: exQty,
          ...(hasValue ? { value: roundMoney(exVal) } : {}),
          status: exStatus,
          ...(exStatus === 'received' && exReceivedAt ? { receivedAt: exReceivedAt } : {}),
        };
      });
    }

    let cleanProduct = '';
    let cleanQuantity = 0;
    let cleanTotalPrice = 0;
    let parsedItemsPricing = null;

    if (args.items !== undefined) {
      if (!Array.isArray(args.items) || args.items.length < 1 || args.items.length > MAX_ORDER_ITEMS) {
        const error = new Error(`Informe de 1 a ${MAX_ORDER_ITEMS} itens para o pedido.`);
        error.code = 'invalid-argument';
        throw error;
      }
      let totalCents = 0;
      let totalQuantity = 0;
      const normalizedItems = args.items.map((item) => {
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        const quantity = Number(item?.quantity);
        if (item?.isGift !== undefined && typeof item.isGift !== 'boolean') {
          const error = new Error('O campo isGift de um item deve ser verdadeiro ou falso.');
          error.code = 'invalid-argument';
          throw error;
        }
        const isGift = item?.isGift === true;
        const unitPrice = isGift
          ? (item?.unitPrice === undefined || item?.unitPrice === null ? 0 : item.unitPrice)
          : item?.unitPrice;
        if (isGift && (typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || Math.round(unitPrice * 100) !== 0)) {
          const error = new Error('Itens marcados como brinde não podem ter valor monetário.');
          error.code = 'invalid-argument';
          throw error;
        }
        if (!name || name.length > 300 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000 || typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1000000) {
          const error = new Error('Cada item precisa de nome (até 300 caracteres), quantidade inteira entre 1 e 10000 e preço unitário válido de até R$ 1.000.000,00.');
          error.code = 'invalid-argument';
          throw error;
        }
        const unitCents = isGift ? 0 : Math.round(unitPrice * 100);
        const lineCents = isGift ? 0 : unitCents * quantity;
        totalCents += lineCents;
        totalQuantity += quantity;
        if (!Number.isSafeInteger(totalCents) || totalCents > 100000000 || totalQuantity > 10000) {
          const error = new Error('O total ou a quantidade somada dos itens excede o limite permitido (até 10000 unidades e R$ 1.000.000,00).');
          error.code = 'invalid-argument';
          throw error;
        }
        return {
          name,
          quantity,
          unitPrice: unitCents / 100,
          price: lineCents / 100,
          ...(isGift ? { isGift: true } : {}),
        };
      });
      if (
        !isExchange
        && normalizedItems.some((item) => item.isGift === true)
        && !normalizedItems.some((item) => !item.isGift && item.unitPrice > 0)
      ) {
        const error = new Error('Pedidos com brinde devem ter pelo menos um item cobrado.');
        error.code = 'invalid-argument';
        throw error;
      }
      cleanQuantity = totalQuantity;
      cleanTotalPrice = totalCents / 100;
      const customName = String(args.productName || args.productSummary || '').trim();
      cleanProduct = customName
        ? customName.slice(0, 300)
        : normalizedItems.map((item) => item.quantity > 1 ? `${item.name} (${item.quantity}x)` : item.name).join(', ').slice(0, 300);
      parsedItemsPricing = {
        items: normalizedItems,
        pricingMode: normalizedItems.length > 1 ? 'items' : 'unit',
        unitPrice: normalizedItems.length === 1 ? normalizedItems[0].unitPrice : null,
      };
    } else {
      cleanProduct = String(args.productName || args.productSummary || '').trim();
      if (!cleanProduct) {
        throw new Error('Nome do produto é obrigatório para registrar o pedido.');
      }
      const hasCustomOrderPricingItems = Array.isArray(options?.orderPricing?.items) && options.orderPricing.items.length > 0;
      if (cleanProduct.length > 300) {
        if (hasCustomOrderPricingItems) {
          cleanProduct = cleanProduct.slice(0, 300);
        } else {
          const error = new Error('O nome do produto não pode exceder 300 caracteres.');
          error.code = 'invalid-argument';
          throw error;
        }
      }
      const rawQuantity = Number(args.quantity);
      const rawTotalPrice = Number(args.totalPrice);
      if (!Number.isSafeInteger(rawQuantity) || rawQuantity < 1 || rawQuantity > 10000) {
        const error = new Error('A quantidade deve ser um inteiro entre 1 e 10000.');
        error.code = 'invalid-argument';
        throw error;
      }
      if (!Number.isFinite(rawTotalPrice) || rawTotalPrice < 0 || rawTotalPrice > 1000000) {
        const error = new Error('O valor total deve estar entre R$ 0,00 e R$ 1.000.000,00.');
        error.code = 'invalid-argument';
        throw error;
      }
      cleanQuantity = rawQuantity;
      cleanTotalPrice = roundMoney(rawTotalPrice);
    }

    const rawPaidAmount = isExchange ? 0 : (args.paidAmount === undefined ? 0 : Number(args.paidAmount));
    if (!isExchange && (!Number.isFinite(rawPaidAmount) || rawPaidAmount < 0 || rawPaidAmount > cleanTotalPrice)) {
      const error = new Error('O valor pago deve ser não negativo e não pode superar o total do pedido.');
      error.code = 'invalid-argument';
      throw error;
    }
    const cleanPaidAmount = isExchange ? 0 : roundMoney(rawPaidAmount);
    if (!isExchange && (cleanPaidAmount > 0 || args.paymentMethod !== undefined) && !scope.mcpScopes?.includes('payments:write')) {
      const error = new Error('A permissão Registrar Pagamentos é necessária para informar um pagamento inicial no pedido.');
      error.code = 'permission-denied';
      throw error;
    }
    const paymentTotalAmount = isExchange ? 0 : cleanTotalPrice;
    const remainingAmount = isExchange ? 0 : Math.max(0, Math.round((paymentTotalAmount - cleanPaidAmount) * 100) / 100);

    // Validação rigorosa de prazo no fuso de Brasília
    const dateValidation = validateAndNormalizeDeliveryDate(args.deliveryDate);
    const rawDate = dateValidation.deliveryDate;

    // Busca cliente na base (uma única consulta para telefone e vínculo de customerId)
    let customerPhone = normalizePhone(args.customerPhone || '');
    let customerId = null;
    try {
      const custMatches = await this.repos.getScopedCustomers(scope, { searchTerm: cleanCustomer });
      const matches = custMatches.customers || [];
      const cleanLower = cleanCustomer.toLowerCase();
      const exact = matches.filter((c) => String(c.name || '').toLowerCase().trim() === cleanLower);
      let candidates = exact.length ? exact : matches;
      if (customerPhone) {
        candidates = candidates.filter((c) => normalizePhone(c.phone) === customerPhone);
      }
      const ambiguous = candidates.length > 1 || Boolean(custMatches.hasMore);
      if (customerPhone.length < 12 && !ambiguous && candidates[0]?.phone) {
        customerPhone = normalizePhone(candidates[0].phone) || customerPhone;
      }
      const found = exact[0];
      if (found) {
        customerId = found.id;
        if (!customerPhone && found.phone) {
          customerPhone = normalizePhone(found.phone);
        }
      }
    } catch (_cErr) {
      // Ignora erro de busca de cliente
    }

    // Determina status e método de pagamento padronizados
    const normalizedMethod = isExchange ? null : (args.paymentMethod ? normalizePaymentMethod(args.paymentMethod) : null);
    if (!isExchange && args.paymentMethod !== undefined && args.paymentMethod !== null && String(args.paymentMethod).trim() !== '' && !normalizedMethod) {
      const error = new Error('Forma de pagamento inválida. Utilize PIX, dinheiro, crédito, débito ou transferência.');
      error.code = 'invalid-argument';
      throw error;
    }
    const effectivePaymentMethod = isExchange ? null : (normalizedMethod || (cleanPaidAmount > 0 ? 'pix' : null));

    let paymentStatus = 'pending';
    if (isExchange) {
      paymentStatus = 'paid';
    } else if (cleanPaidAmount >= cleanTotalPrice && cleanTotalPrice > 0) {
      paymentStatus = 'paid';
    } else if (cleanPaidAmount > 0) {
      paymentStatus = 'partial';
    }

    // ─── Trava de Alçada e Análise de Risco Financeiro ───
    const isHighValue = !isExchange && cleanTotalPrice >= 500;
    const isSuperHighValue = !isExchange && cleanTotalPrice >= 1500;
    const isZeroDeposit = !isExchange && cleanPaidAmount === 0 && cleanTotalPrice > 0;
    const minimumRecommendedDeposit = Math.round(cleanTotalPrice * 0.3 * 100) / 100;

    let requiresFinancialApproval = false;
    let financialWarning = null;

    if (isSuperHighValue && isZeroDeposit && !scope.isAdmin) {
      requiresFinancialApproval = true;
      financialWarning = `Pedido de grande porte (R$ ${cleanTotalPrice.toFixed(2)}) registrado sem entrada. A produção aguardará aprovação da administração ou pagamento de sinal mínimo (R$ ${minimumRecommendedDeposit.toFixed(2)}).`;
    } else if (isHighValue && isZeroDeposit) {
      financialWarning = `Atenção: Pedido com valor de R$ ${cleanTotalPrice.toFixed(2)} registrado sem sinal. Recomenda-se cobrar pelo menos R$ ${minimumRecommendedDeposit.toFixed(2)} antes de iniciar a produção.`;
    }

    // Tags
    const orderSource = ['chatgpt-mcp', 'mcp-api-key', 'mcp-external'].includes(scope.orderSource)
      ? scope.orderSource
      : 'chatgpt-mcp';
    const sourceLabel = orderSource === 'chatgpt-mcp'
      ? 'ChatGPT'
      : orderSource === 'mcp-api-key' ? 'API externa' : 'MCP externo';
    const tags = [{ name: sourceLabel, color: '#10a37f' }];
    if (dateValidation.isUrgent) {
      tags.push({ name: 'Prazo Urgente', color: '#ef4444' });
    }
    if (isZeroDeposit && cleanTotalPrice > 0) {
      tags.push({ name: 'Aguardando Sinal', color: '#f59e0b' });
    }
    const reservedTags = new Set([
      'chatgpt',
      'api externa',
      'mcp externo',
      sourceLabel.toLowerCase(),
      'prazo urgente',
      'aguardando sinal',
    ]);
    if (Array.isArray(args.tags)) {
      for (const t of args.tags) {
        if (typeof t === 'string' && t.trim() && !reservedTags.has(t.trim().toLowerCase())) {
          tags.push({ name: t.trim(), color: '#6366f1' });
        }
      }
    }

    // Observações
    let cleanNotes = String(args.notes || '').trim();
    if (args.theme) {
      cleanNotes = cleanNotes ? `Tema: ${args.theme}\n${cleanNotes}` : `Tema: ${args.theme}`;
    }

    if (previewOnly) {
      return {
        success: true,
        status: 'preview',
        requiresConfirmation: true,
        preview: {
          customerName: cleanCustomer,
          customerPhone: customerPhone || null,
          productName: cleanProduct,
          ...(parsedItemsPricing ? { items: parsedItemsPricing.items } : {}),
          quantity: cleanQuantity,
          totalPrice: paymentTotalAmount,
          paidAmount: cleanPaidAmount,
          remainingAmount,
          isExchange,
          ...(cleanExchangeItems ? { exchangeItems: cleanExchangeItems } : {}),
          ...(cleanExchangeNotes ? { exchangeNotes: cleanExchangeNotes } : {}),
          deliveryDate: rawDate,
          theme: args.theme || null,
          notes: cleanNotes || null,
          paymentMethod: effectivePaymentMethod,
        },
        message: 'Prévia do pedido gerada com sucesso. Apresente os dados com clareza ao usuário e confirme se deseja oficializar a gravação.',
      };
    }

    const db = this.repos.db;
    const uid = scope.uid;
    const year = new Date().getFullYear();

    // Omitido e true representam a mesma operação de criação. Normalizar evita
    // conflito na repetição após uma atualização do schema do conector e mantém
    // compatibilidade com hashes já gravados com confirmed=true.
    const idempotency = getMcpIdempotencyContext(db, scope, 'create_order', args.idempotencyKey, { ...args, confirmed: true });

    const orderRef = db.collection('orders').doc();
    const orderId = orderRef.id;

    if (typeof db.runTransaction !== 'function') {
      const error = new Error('A gravação segura não está disponível; o pedido não foi criado.');
      error.code = 'failed-precondition';
      throw error;
    }
    let FieldValue = null;
    try {
      FieldValue = require('firebase-admin/firestore').FieldValue;
    } catch (_e) {
      // fallback
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const serverTimestamp = FieldValue && typeof FieldValue.serverTimestamp === 'function'
      ? FieldValue.serverTimestamp()
      : now;

    const customPricing = options?.orderPricing && Array.isArray(options.orderPricing.items) && options.orderPricing.items.length > 0
      ? options.orderPricing
      : parsedItemsPricing;
    const exactUnitPrice = customPricing
      ? customPricing.unitPrice
      : (cleanQuantity > 0 && Math.round(cleanTotalPrice * 100) % cleanQuantity === 0
          ? Math.round((cleanTotalPrice / cleanQuantity) * 100) / 100
          : null);
    const pricingMode = customPricing
      ? customPricing.pricingMode
      : (exactUnitPrice !== null ? 'unit' : 'total');
    const orderItems = customPricing
      ? customPricing.items
      : (exactUnitPrice !== null
          ? [{
              name: cleanProduct,
              quantity: cleanQuantity,
              unitPrice: exactUnitPrice,
              price: cleanTotalPrice,
            }]
          : null);

    const creationResult = await db.runTransaction(async (transaction) => {
        const counterRef = db.doc(`users/${uid}/metadata/counters`);
        const saleRef = db.collection('salesLedger').doc(orderId);
        const customerRef = customerId ? db.collection('customers').doc(customerId) : null;
        const [idempotencySnap, counterSnap, customerSnap] = await Promise.all([
          transaction.get(idempotency.ref),
          transaction.get(counterRef),
          customerRef ? transaction.get(customerRef) : Promise.resolve(null),
        ]);
        const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
        if (replay) return { ...replay, replayed: true };
        const currentCount = counterSnap.exists ? Number(counterSnap.data()?.orderCounter || 0) : 0;
        const nextCount = currentCount + 1;
        const orderNumber = `#${year}-${String(nextCount).padStart(4, '0')}`;

        transaction.set(counterRef, { orderCounter: nextCount }, { merge: true });

        const newOrderDoc = {
          userId: uid,
          createdByName: scope.displayName || scope.email || sourceLabel,
          createdByUid: uid,
          orderNumber,
          customerName: cleanCustomer,
          customerPhone: customerPhone || '',
          customerId: customerId || null,
          productName: cleanProduct,
          quantity: cleanQuantity,
          items: orderItems,
          pricingMode,
          unitPrice: exactUnitPrice,
          price: cleanTotalPrice,
          totalPrice: cleanTotalPrice,
          isExchange,
          exchangeNotes: cleanExchangeNotes,
          exchangeItems: cleanExchangeItems,
          status: 'pending',
          deliveryDate: rawDate,
          notes: cleanNotes || null,
          theme: args.theme || null,
          tags,
          assignedTo: null,
          assignedToName: null,
          assignedAt: null,
          assignedBy: null,
          payment: {
            status: paymentStatus,
            method: effectivePaymentMethod,
            totalAmount: paymentTotalAmount,
            paidAmount: cleanPaidAmount,
            remainingAmount,
            paymentDate: cleanPaidAmount > 0 ? nowIso : null,
            notes: null,
            history: cleanPaidAmount > 0 ? [{
              amount: cleanPaidAmount,
              date: nowIso,
              method: effectivePaymentMethod,
              notes: `Sinal registrado via ${sourceLabel}`
            }] : null,
          },
          source: orderSource,
          idempotencyKey: String(args.idempotencyKey).trim(),
          requiresFinancialApproval: Boolean(requiresFinancialApproval),
          financialWarning: financialWarning || null,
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
            startedAt: nowIso,
          },
          version: 1,
          createdAt: serverTimestamp,
          updatedAt: serverTimestamp,
          deletedAt: null,
          isArchived: false,
          archivedAt: null,
          archivedBy: null,
        };

        transaction.set(orderRef, newOrderDoc);
        transaction.set(saleRef, {
          id: orderId,
          orderId,
          orderNumber,
          userId: uid,
          assignedTo: null,
          assignedToName: null,
          customerId: customerId || null,
          customerName: cleanCustomer,
          customerPhone: customerPhone || null,
          productName: cleanProduct,
          quantity: cleanQuantity,
          items: orderItems || [],
          pricingMode,
          unitPrice: exactUnitPrice,
          amount: isExchange ? 0 : cleanTotalPrice,
          isExchange,
          paymentStatus,
          paidAmount: isExchange ? 0 : cleanPaidAmount,
          paymentMethod: effectivePaymentMethod,
          date: nowIso,
          deliveryDate: rawDate,
          status: 'pending',
          isDeletedFromOrders: false,
          notes: cleanNotes || null,
          tags,
          source: orderSource,
          createdAt: serverTimestamp,
          updatedAt: serverTimestamp,
        });
        if (cleanPaidAmount > 0 && !isExchange) {
          const eventRef = typeof orderRef.collection === 'function'
            ? orderRef.collection('paymentEvents').doc()
            : db.collection(`orders/${orderId}/paymentEvents`).doc();
          const writeEvent = typeof transaction.create === 'function' ? transaction.create.bind(transaction) : transaction.set.bind(transaction);
          writeEvent(eventRef, {
            type: 'payment',
            amount: cleanPaidAmount,
            method: effectivePaymentMethod,
            notes: `Sinal registrado via ${sourceLabel}`,
            occurredAt: nowIso,
            actorUid: uid,
            source: 'createOrder',
            createdAt: serverTimestamp,
          });
        }
        if (customerRef && !isExchange && customerSnap && customerSnap.exists) {
          const cust = customerSnap.data() || {};
          transaction.set(customerRef, {
            ...cust,
            totalOrders: (Number(cust.totalOrders) || 0) + 1,
            totalSpent: Math.round(((Number(cust.totalSpent) || 0) + cleanTotalPrice) * 100) / 100,
            lastOrderDate: nowIso,
            updatedAt: serverTimestamp,
          }, { merge: true });
        }
        const result = { orderId, orderNumber };
        transaction.set(idempotency.ref, {
          payloadHash: idempotency.payloadHash,
          result,
          completed: true,
          createdAt: nowIso,
        });
        return { ...result, replayed: false };
      });
    const createdOrderNumber = creationResult.orderNumber;

    let brDisplayDate = rawDate;
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      const [y, m, d] = rawDate.split('-');
      brDisplayDate = `${d}/${m}/${y}`;
    }

    const summaryLines = [
      `✅ **Pedido ${createdOrderNumber} Registrado no Sistema Luisices!**`,
      `• **Cliente:** ${cleanCustomer}${customerPhone ? ` (${customerPhone})` : ''}`,
      `• **Produto:** ${cleanProduct} (${cleanQuantity} un)`,
    ];
    if (args.theme) summaryLines.push(`• **Tema:** ${args.theme}`);
    summaryLines.push(
      `• **Data de Entrega:** ${brDisplayDate} (${dateValidation.diffDays === 0 ? 'Hoje' : dateValidation.diffDays === 1 ? 'Amanhã' : `em ${dateValidation.diffDays} dias`})`
    );
    if (isExchange) {
      summaryLines.push(`• **Modalidade:** Permuta / Parceria (sem cobrança financeira)`);
    } else {
      summaryLines.push(
        `• **Financeiro:** Total R$ ${cleanTotalPrice.toFixed(2)} | Sinal pago: R$ ${cleanPaidAmount.toFixed(2)} | Saldo a receber: R$ ${remainingAmount.toFixed(2)}`
      );
    }
    summaryLines.push(`• **Fila de Produção:** Etapa Inicial (Design)`);
    if (financialWarning) {
      summaryLines.push(`⚠️ **Aviso Financeiro:** ${financialWarning}`);
    }
    if (dateValidation.isUrgent) {
      summaryLines.push(`🚨 **Urgência:** Pedido com tag de Prazo Urgente.`);
    }

    const formattedSummary = summaryLines.join('\n');

    return {
      success: true,
      orderId: creationResult.orderId,
      orderNumber: createdOrderNumber,
      customerName: cleanCustomer,
      customerPhone: customerPhone || 'Não informado',
      productName: cleanProduct,
      quantity: cleanQuantity,
      totalPrice: paymentTotalAmount,
      paidAmount: cleanPaidAmount,
      remainingAmount,
      paymentStatus,
      isExchange,
      deliveryDate: rawDate,
      status: 'pending',
      requiresFinancialApproval,
      financialWarning: financialWarning || undefined,
      formattedSummary,
      isDuplicate: creationResult.replayed,
      message: creationResult.replayed
        ? `Pedido ${createdOrderNumber} já havia sido criado para ${cleanCustomer}; nenhuma duplicata foi gravada.`
        : `Pedido ${createdOrderNumber} criado com sucesso para ${cleanCustomer}!`,
    };
  }

  async executeCalculateArtisanPricing(args = {}, scope) {
    requireMcpModuleReadPermission(scope, 'pricing', 'calcular precificação');
    const paymentMethod = args.paymentMethod === undefined ? null : normalizePaymentMethod(args.paymentMethod);
    if (args.paymentMethod !== undefined && !paymentMethod) { const error = new Error('Forma de pagamento inválida.'); error.code = 'invalid-argument'; throw error; }
    const productName = String(args.productName || 'Encomenda').trim();
    const quantity = args.quantity === undefined ? 1 : Number(args.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) {
      const error = new Error('Quantidade inválida: informe um número inteiro entre 1 e 100.000.');
      error.code = 'invalid-argument';
      throw error;
    }
    const pricingMode = args.pricingMode === undefined || args.pricingMode === 'margem' ? 'margem' : 'markup';
    const selectedPercent = pricingMode === 'markup'
      ? (args.markupPercent === undefined ? 100 : Number(args.markupPercent))
      : (args.profitMarginPercent === undefined ? 50 : Number(args.profitMarginPercent));
    const maxPercent = pricingMode === 'markup' ? 1000 : 95;
    if (!Number.isFinite(selectedPercent) || selectedPercent < 0 || selectedPercent > maxPercent) {
      const error = new Error(`Percentual inválido: informe valor entre 0 e ${maxPercent}%.`);
      error.code = 'invalid-argument';
      throw error;
    }

    let itemsCostTotal = 0;
    const itemBreakdown = [];
    if (Array.isArray(args.items)) {
      for (const item of args.items) {
        const qty = Number(item.quantity);
        const unit = Number(item.unitCost);
        if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unit) || unit < 0) {
          const error = new Error('Insumos devem ter quantidade e custo unitário não negativos.');
          error.code = 'invalid-argument';
          throw error;
        }
        const sub = Math.round(qty * unit * 100) / 100;
        itemsCostTotal += sub;
        itemBreakdown.push({
          name: item.name || 'Insumo',
          quantity: qty,
          unitCost: unit,
          subtotalCost: sub,
        });
      }
    }

    const laborTimeMinutes = args.laborTimeMinutes === undefined ? 0 : Number(args.laborTimeMinutes);
    if (!Number.isFinite(laborTimeMinutes) || laborTimeMinutes < 0 || laborTimeMinutes > 60000) {
      const error = new Error('Tempo de trabalho inválido: informe minutos entre 0 e 60.000.');
      error.code = 'invalid-argument';
      throw error;
    }
    const estimate = await this.executePricingEstimate({
      productName,
      quantity,
      rawMaterialsCost: itemsCostTotal / quantity,
      customizationCost: 0,
      laborTimeMinutes: laborTimeMinutes / quantity,
      profitMarginPercent: selectedPercent,
      pricingMode,
      ...(paymentMethod ? { paymentMethod } : {}),
      ...(args.paymentFeePercent !== undefined ? { paymentFeePercent: args.paymentFeePercent } : {}),
      ...(args.hourlyRate !== undefined ? { hourlyRate: args.hourlyRate } : {}),
    }, scope);
    const totalCost = Math.round(estimate.unitCost * quantity * 100) / 100;
    const laborCost = Math.round((estimate.breakdown.specializedLabor * quantity) * 100) / 100;
    const suggestedTotalPrice = estimate.suggestedTotalPrice;
    const unitPrice = estimate.suggestedUnitPrice;
    const markupPercent = pricingMode === 'markup' ? selectedPercent : 0;
    const profitMarginPercent = pricingMode === 'margem' ? selectedPercent : 0;

    const depositPct = args.depositOption === '30' ? 30 : args.depositOption === '100' ? 100 : 50;
    const depositAmount = Math.round(suggestedTotalPrice * (depositPct / 100) * 100) / 100;
    const remainingAmount = Math.round((suggestedTotalPrice - depositAmount) * 100) / 100;

    return {
      success: true,
      productName,
      quantity,
      pricingMode,
      itemsCostTotal,
      laborCost,
      totalCost,
      suggestedTotalPrice,
      unitPrice,
      suggestedUnitPrice: unitPrice,
      depositPercentage: depositPct,
      depositAmount,
      remainingAmount,
      itemBreakdown,
      paymentMethod,
      paymentFeePercent: estimate.inputs.paymentFeePercent.value,
      paymentFeeSource: estimate.inputs.paymentFeePercent.source,
      breakdown: estimate.breakdown,
      assumptions: estimate.assumptions,
      formattedSummary: `💰 **Precificação calculada para "${productName}" (${quantity} un):**\n• Custo total de insumos e mão de obra: R$ ${totalCost.toFixed(2)}\n• Preço final sugerido (${pricingMode === 'markup' ? `Markup ${markupPercent}%` : `Margem ${profitMarginPercent}%`}): R$ ${suggestedTotalPrice.toFixed(2)} (R$ ${unitPrice.toFixed(2)}/un)\n• Sinal (${depositPct}%): R$ ${depositAmount.toFixed(2)} | Saldo restante: R$ ${remainingAmount.toFixed(2)}\n• Taxa de pagamento: ${estimate.inputs.paymentFeePercent.value}% (fonte: ${estimate.inputs.paymentFeePercent.source}; confirme a taxa aplicável à forma escolhida)`,
    };
  }

  async executeListSupplies(args = {}, scope) {
    requireMcpModuleReadPermission(scope, 'pricing', 'visualizar insumos');
    // Metadado de completude da query bruta de insumos, quando o
    // repositório expõe a variante com metadados (getSuppliesWithMeta):
    // campo ADITIVO no resultado, como o queryTruncated de
    // listProducts. Repositório sem a variante (mocks e consumidores
    // antigos) segue no contrato de array puro de getSupplies e o
    // campo sai false — nenhum consumidor atual muda de formato.
    const suppliesMeta = typeof this.repos.getSuppliesWithMeta === 'function'
      ? await this.repos.getSuppliesWithMeta(scope)
      : null;
    const supplies = suppliesMeta ? suppliesMeta.supplies : await this.repos.getSupplies(scope);
    const searchTerm = String(args.searchTerm || '').toLowerCase().trim();
    let filtered = supplies;
    if (searchTerm) {
      filtered = supplies.filter((s) => s.name.toLowerCase().includes(searchTerm) || s.category.toLowerCase().includes(searchTerm));
    }
    const limit = Math.min(CATALOG_LIST_LIMIT, Math.max(1, Number(args.limit) || 50));
    const resultList = filtered.slice(0, limit);
    return {
      success: true,
      totalCount: filtered.length,
      supplies: resultList,
      queryTruncated: suppliesMeta ? suppliesMeta.queryTruncated === true : false,
      formattedSummary: `📦 Encontrados ${resultList.length} insumos de estoque:\n` + resultList.map((s) => `• ${s.name}: R$ ${s.unitCost.toFixed(2)}/un | Estoque: ${s.currentStock || 0}`).join('\n'),
    };
  }

  async executeListPricingModels(args = {}, scope) {
    requireMcpModuleReadPermission(scope, 'pricing', 'visualizar modelos de precificação');
    // Metadado de completude da query bruta de modelos, quando o
    // repositório expõe a variante com metadados
    // (getPricingRecipesWithMeta): campo ADITIVO no resultado, como o
    // queryTruncated de listProducts/listSupplies. Repositório sem a
    // variante (mocks e consumidores antigos) segue no contrato de
    // array puro de getPricingRecipes e o campo sai false.
    const recipesMeta = typeof this.repos.getPricingRecipesWithMeta === 'function'
      ? await this.repos.getPricingRecipesWithMeta(scope, { limit: args.limit || 20 })
      : null;
    const recipes = recipesMeta ? recipesMeta.recipes : await this.repos.getPricingRecipes(scope, { limit: args.limit || 20 });
    const searchTerm = String(args.searchTerm || '').toLowerCase().trim();
    let filtered = recipes;
    if (searchTerm) {
      filtered = recipes.filter((r) => r.productName.toLowerCase().includes(searchTerm) || r.category.toLowerCase().includes(searchTerm));
    }
    return {
      success: true,
      totalCount: filtered.length,
      models: filtered,
      queryTruncated: recipesMeta ? recipesMeta.queryTruncated === true : false,
      formattedSummary: `📋 Encontrados ${filtered.length} modelos de precificação salvos:\n` + filtered.map((r) => `• ${r.productName} (R$ ${r.suggestedUnitPrice.toFixed(2)})`).join('\n'),
    };
  }

  async executeGetPricingModel(args = {}, scope) {
    requireMcpModuleReadPermission(scope, 'pricing', 'visualizar modelos de precificação');
    const model = await this.repos.getPricingRecipeById(scope, args.modelId);
    if (!model) {
      const err = new Error('Modelo de precificação não encontrado.');
      err.code = 'not-found';
      throw err;
    }
    return {
      success: true,
      model,
      formattedSummary: `📐 **Modelo Salvo: "${model.productName}"**\n• Preço Sugerido: R$ ${model.suggestedUnitPrice.toFixed(2)}\n• Método: ${model.pricingMethod === 'markup_on_cost' ? 'Markup sobre Custo' : 'Margem sobre Venda'}\n• Insumos: ${model.items.length} itens cadastrados.`,
    };
  }

  async executeSavePricingModel(args = {}, scope) {
    requireMcpModulePermission(scope, 'pricing', args.modelId ? 'edit' : 'create', 'salvar modelos de precificação');
    if (!isConfirmed(args.confirmed)) {
      return {
        success: true,
        preview: true,
        productName: args.productName,
        pricingMethod: args.pricingMethod || 'markup_on_cost',
        message: `Prévia da gravação do modelo "${args.productName}". Confirme para salvar.`,
      };
    }

    const db = this.repos?.db;
    if (args.idempotencyKey && db && typeof db.runTransaction === 'function') {
      const idempotency = getMcpIdempotencyContext(db, scope, 'save_pricing_model', args.idempotencyKey, { ...args, confirmed: true });
      return await db.runTransaction(async (transaction) => {
        const previous = await transaction.get(idempotency.ref);
        const replay = readIdempotentResult(previous, idempotency.payloadHash);
        if (replay) return { ...replay, replayed: true };

        const saved = await this.repos.savePricingRecipe(scope, args, { transaction });
        const result = {
          success: true,
          modelId: saved.id,
          productName: saved.productName,
          message: `Modelo "${saved.productName}" salvo com sucesso!`,
        };
        transaction.set(idempotency.ref, {
          completed: true,
          payloadHash: idempotency.payloadHash,
          result,
          updatedAt: new Date(),
        });
        return result;
      });
    }

    const saved = await this.repos.savePricingRecipe(scope, args);
    return {
      success: true,
      modelId: saved.id,
      productName: saved.productName,
      message: `Modelo "${saved.productName}" salvo com sucesso!`,
    };
  }

  async executeGetQuoteForm(args = {}, scope) {
    const identifier = String(args.quoteNumber || '').trim();
    const mode = identifier ? 'edit' : 'create';
    requireMcpModulePermission(scope, 'quotes', mode === 'edit' ? 'edit' : 'create', mode === 'edit' ? 'editar orçamentos' : 'criar orçamentos');
    if (mode === 'create') {
      return { mode, quote: { items: [{ name: '', quantity: 1, unitPrice: 0 }], discountType: 'percent', depositPercentage: 50, paymentMethod: 'pix', deliveryType: 'pickup', status: 'draft' } };
    }
    const existing = await this.repos.getQuoteDocument(scope, identifier, 'edit');
    assertQuoteEditable(existing.data);
    const data = existing.data;
    const items = Array.isArray(data.items) ? data.items.map((item) => ({
      name: String(item.name || item.productName || '').slice(0, 300),
      quantity: Number.isSafeInteger(Number(item.quantity)) && Number(item.quantity) > 0 ? Number(item.quantity) : 1,
      unitPrice: Number.isFinite(Number(item.unitPrice))
        ? Number(item.unitPrice)
        : Number(item.quantity) > 0 ? Math.round((Number(item.price || 0) / Number(item.quantity)) * 100) / 100 : Number(item.price || 0),
      ...(item.isGift === true ? { isGift: true } : {}),
    })) : [];
    const dateValue = (value) => normalizeMcpTimestamp(value).slice(0, 10);
    return {
      mode,
      quote: {
        id: existing.id,
        quoteNumber: data.quoteNumber || `#ORC-${existing.id.slice(-4)}`,
        customerName: data.customerName || '',
        customerPhone: data.customerPhone || '',
        customerId: data.customerId || undefined,
        items,
        discount: data.discount ?? 0,
        discountType: data.discountType || 'percent',
        totalPrice: Number(data.totalPrice) || 0,
        deliveryDate: dateValue(data.deliveryDate),
        deliveryType: data.deliveryType || 'pickup',
        deliveryAddress: data.deliveryAddress || '',
        paymentCondition: data.paymentCondition || '',
        depositPercentage: Number(data.depositPercentage) || 50,
        paymentMethod: data.paymentMethod || 'pix',
        isExchange: data.isExchange === true,
        exchangeNotes: data.exchangeNotes || '',
        tags: Array.isArray(data.tags) ? data.tags : [],
        status: data.status || 'draft',
        validUntil: dateValue(data.validUntil),
        notes: data.notes || '',
      },
    };
  }

  async executeQueryQuotes(args = {}, scope) {
    requireMcpModuleReadPermission(scope, 'quotes', 'visualizar orçamentos');
    const quotes = await this.repos.getQuotes(scope, { limit: args.limit || 20 });
    const searchTerm = String(args.searchTerm || '').toLowerCase().trim();
    const statusFilter = String(args.status || 'all').toLowerCase();

    let filtered = quotes;
    if (statusFilter !== 'all') {
      filtered = filtered.filter((q) => {
        const itemStatus = String(q.status || '').toLowerCase();
        if (statusFilter === 'pending') {
          return itemStatus === 'pending' || itemStatus === 'draft' || itemStatus === 'sent';
        }
        if (statusFilter === 'cancelled') {
          return itemStatus === 'cancelled' || itemStatus === 'rejected';
        }
        if (statusFilter === 'rejected') {
          return itemStatus === 'rejected' || itemStatus === 'cancelled';
        }
        return itemStatus === statusFilter;
      });
    }
    if (searchTerm) {
      filtered = filtered.filter((q) => q.customerName.toLowerCase().includes(searchTerm) || q.quoteNumber.toLowerCase().includes(searchTerm));
    }

    return {
      success: true,
      totalCount: filtered.length,
      quotes: filtered,
      formattedSummary: `📝 Encontrados ${filtered.length} orçamentos:\n` + filtered.map((q) => `• ${q.quoteNumber} | ${q.customerName} - R$ ${q.totalPrice.toFixed(2)} [Status: ${q.status}]`).join('\n'),
    };
  }

  async executeCreateQuote(args = {}, scope) {
    requireMcpModulePermission(scope, 'quotes', 'create', 'criar orçamentos');

    const cleanCustomer = String(args.customerName || '').trim();
    if (!cleanCustomer || cleanCustomer.length > 200) {
      const error = new Error('Nome do cliente é obrigatório (1 a 200 caracteres).');
      error.code = 'invalid-argument';
      throw error;
    }

    const hasItems = Array.isArray(args.items) && args.items.length > 0;
    if (!hasItems) {
      const cleanProd = String(args.productName || '').trim();
      if (!cleanProd || args.totalPrice === undefined || args.totalPrice === null) {
        const error = new Error('Informe a lista de itens (items) ou os campos productName, quantity e totalPrice.');
        error.code = 'invalid-argument';
        throw error;
      }
    }

    const db = this.repos?.db;
    if (isConfirmed(args.confirmed) && args.idempotencyKey && db) {
      const earlyIdempotency = getMcpIdempotencyContext(
        db,
        scope,
        'create_quote',
        args.idempotencyKey,
        { ...args, confirmed: true }
      );
      const existingReceipt = await earlyIdempotency.ref.get();
      const earlyReplay = readIdempotentResult(existingReceipt, earlyIdempotency.payloadHash);
      if (earlyReplay) return { ...earlyReplay, replayed: true };
    }

    const normalizedArgs = { ...args, customerName: cleanCustomer };
    if (args.deliveryDate !== undefined && args.deliveryDate !== null && String(args.deliveryDate).trim() !== '') {
      normalizedArgs.deliveryDate = validateAndNormalizeDeliveryDate(args.deliveryDate).deliveryDate;
    }
    if (args.validUntil !== undefined && args.validUntil !== null && String(args.validUntil).trim() !== '') {
      const validUntilStr = String(args.validUntil).trim();
      if (!isValidDateOnly(validUntilStr)) {
        const error = new Error('Data de validade (validUntil) inválida. Utilize o formato AAAA-MM-DD.');
        error.code = 'invalid-argument';
        throw error;
      }
      normalizedArgs.validUntil = validUntilStr;
    }

    // Valida matemática e regras de negócio (brinde/permuta/desconto) já antes da prévia
    const previewPayload = buildQuoteDocumentPayload(scope, normalizedArgs, 'ORC-PREVIA', new Date());

    if (!isConfirmed(args.confirmed)) {
      return {
        success: true,
        preview: true,
        status: 'preview',
        requiresConfirmation: true,
        customerName: previewPayload.customerName,
        totalPrice: previewPayload.totalPrice,
        previewData: {
          customerName: previewPayload.customerName,
          productName: previewPayload.productName,
          items: previewPayload.items,
          subtotal: previewPayload.subtotal,
          discount: previewPayload.discount,
          discountType: previewPayload.discountType,
          totalPrice: previewPayload.totalPrice,
          deliveryDate: previewPayload.deliveryDate,
          deliveryType: previewPayload.deliveryType,
          isExchange: previewPayload.isExchange,
          validUntil: previewPayload.validUntil || null,
        },
        message: `Prévia do orçamento para ${previewPayload.customerName} (R$ ${previewPayload.totalPrice.toFixed(2)}). Confirme para gerar o orçamento oficial.`,
      };
    }

    if (db && typeof db.runTransaction === 'function') {
      const uid = scope.uid || 'system';
      const idempotency = getMcpIdempotencyContext(db, scope, 'create_quote', args.idempotencyKey, { ...args, confirmed: true });
      const now = new Date();
      const nowIso = now.toISOString();

      const txResult = await db.runTransaction(async (transaction) => {
        const counterRef = db.collection('users').doc(uid).collection('metadata').doc('quoteCounters');
        const customerRef = normalizedArgs.customerId ? db.collection('customers').doc(String(normalizedArgs.customerId).trim()) : null;

        const [idempotencySnap, counterSnap, customerSnap] = await Promise.all([
          transaction.get(idempotency.ref),
          transaction.get(counterRef),
          customerRef ? transaction.get(customerRef) : Promise.resolve(null),
        ]);

        const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
        if (replay) return { ...replay, replayed: true };

        if (customerRef && (!customerSnap?.exists || (!scope.isAdmin && customerSnap.data()?.userId !== uid))) {
          const error = new Error('O cliente vinculado não foi encontrado ou não pertence a esta conta.');
          error.code = 'permission-denied';
          throw error;
        }

        const currentCount = counterSnap.exists ? Number(counterSnap.data()?.quoteCount || 0) : 0;
        const nextCount = currentCount + 1;
        const quoteNumber = `ORC-${String(nextCount).padStart(4, '0')}`;

        const quoteDoc = buildQuoteDocumentPayload(scope, normalizedArgs, quoteNumber, now);
        const quoteRef = db.collection('quotes').doc();

        const result = {
          success: true,
          quoteId: quoteRef.id,
          quoteNumber,
          customerName: quoteDoc.customerName,
          totalPrice: quoteDoc.totalPrice,
          status: quoteDoc.status,
          items: quoteDoc.items,
          isExchange: quoteDoc.isExchange,
          message: `Orçamento ${quoteNumber} gerado com sucesso para ${quoteDoc.customerName}!`,
        };

        transaction.set(counterRef, { quoteCount: nextCount }, { merge: true });
        transaction.set(quoteRef, quoteDoc);
        transaction.set(idempotency.ref, {
          completed: true,
          payloadHash: idempotency.payloadHash,
          result,
          updatedAt: nowIso,
        });

        return result;
      });

      return txResult;
    }

    const quote = await this.repos.createQuote(scope, normalizedArgs);
    return {
      success: true,
      quoteId: quote.id,
      quoteNumber: quote.quoteNumber,
      customerName: quote.customerName,
      totalPrice: quote.totalPrice,
      status: quote.status,
      items: quote.items,
      isExchange: quote.isExchange === true,
      message: `Orçamento ${quote.quoteNumber} gerado com sucesso para ${quote.customerName}!`,
    };
  }

  async executeUpdateQuote(args = {}, scope) {
    requireMcpModulePermission(scope, 'quotes', 'edit', 'editar orçamentos');
    const identifier = String(args.quoteNumber || '').trim();
    if (!identifier) {
      const error = new Error('Informe o número ou ID do orçamento.');
      error.code = 'invalid-argument';
      throw error;
    }

    const db = this.repos?.db;
    if (isConfirmed(args.confirmed) && args.idempotencyKey && db) {
      const earlyIdempotency = getMcpIdempotencyContext(
        db,
        scope,
        'update_quote',
        args.idempotencyKey,
        { ...args, confirmed: true }
      );
      const existingReceipt = await earlyIdempotency.ref.get();
      const earlyReplay = readIdempotentResult(existingReceipt, earlyIdempotency.payloadHash);
      if (earlyReplay) return { ...earlyReplay, replayed: true };
    }

    const normalizedArgs = { ...args };
    if (args.deliveryDate !== undefined && args.deliveryDate !== null && String(args.deliveryDate).trim() !== '') {
      normalizedArgs.deliveryDate = validateAndNormalizeDeliveryDate(args.deliveryDate).deliveryDate;
    }
    if (args.validUntil !== undefined && args.validUntil !== null && String(args.validUntil).trim() !== '') {
      const validUntilStr = String(args.validUntil).trim();
      if (!isValidDateOnly(validUntilStr)) {
        const error = new Error('Data de validade (validUntil) inválida. Utilize o formato AAAA-MM-DD.');
        error.code = 'invalid-argument';
        throw error;
      }
      normalizedArgs.validUntil = validUntilStr;
    }

    if (!isConfirmed(args.confirmed)) {
      const existing = await this.repos.getQuoteDocument(scope, identifier, 'edit');
      assertQuoteEditable(existing.data);
      const changes = buildQuoteUpdatePayload(existing.data, normalizedArgs, new Date());
      const { updatedAt: _u, ...previewChanges } = changes;
      return {
        success: true,
        preview: true,
        status: 'preview',
        requiresConfirmation: true,
        quoteNumber: existing.data.quoteNumber || identifier,
        previewData: {
          quoteNumber: existing.data.quoteNumber || identifier,
          changes: previewChanges,
        },
        message: `Prévia das alterações do orçamento ${existing.data.quoteNumber || identifier}. Confirme para salvar.`,
      };
    }

    if (db && typeof db.runTransaction === 'function') {
      const idempotency = getMcpIdempotencyContext(db, scope, 'update_quote', args.idempotencyKey, { ...args, confirmed: true });
      const { ref: quoteRef } = await this.repos.getQuoteDocument(scope, identifier, 'edit');
      const now = new Date();
      const nowIso = now.toISOString();

      return await db.runTransaction(async (transaction) => {
        const customerRef = normalizedArgs.customerId ? db.collection('customers').doc(String(normalizedArgs.customerId).trim()) : null;
        const [idempotencySnap, quoteSnap, customerSnap] = await Promise.all([
          transaction.get(idempotency.ref),
          transaction.get(quoteRef),
          customerRef ? transaction.get(customerRef) : Promise.resolve(null),
        ]);

        const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
        if (replay) return { ...replay, replayed: true };

        if (!quoteSnap.exists) {
          const error = new Error('Orçamento não encontrado.');
          error.code = 'not-found';
          throw error;
        }
        const quoteData = quoteSnap.data() || {};
        const permObj = scope.permissions?.quotes;
        const hasPerm = permObj === true || (permObj && typeof permObj === 'object' && permObj.edit === true);
        if (!scope.isAdmin && quoteData.userId !== scope.uid && !(scope.isEmployee && hasPerm)) {
          const error = new Error('Permissão negada para editar este orçamento.');
          error.code = 'permission-denied';
          throw error;
        }
        assertQuoteEditable(quoteData);

        if (customerRef && (!customerSnap?.exists || (!scope.isAdmin && customerSnap.data()?.userId !== (quoteData.userId || scope.uid)))) {
          const error = new Error('O cliente vinculado não foi encontrado ou não pertence a esta conta.');
          error.code = 'permission-denied';
          throw error;
        }

        const updatePayload = buildQuoteUpdatePayload(quoteData, normalizedArgs, now);
        const quoteNumber = quoteData.quoteNumber || `#ORC-${quoteSnap.id.slice(-4)}`;
        const result = {
          success: true,
          quoteId: quoteSnap.id,
          quoteNumber,
          customerName: updatePayload.customerName ?? quoteData.customerName,
          totalPrice: updatePayload.totalPrice ?? quoteData.totalPrice,
          status: quoteData.status,
          message: `Orçamento ${quoteNumber} atualizado com sucesso!`,
        };

        transaction.update(quoteRef, updatePayload);
        transaction.set(idempotency.ref, {
          completed: true,
          payloadHash: idempotency.payloadHash,
          result,
          updatedAt: nowIso,
        });

        return result;
      });
    }

    const updated = await this.repos.updateQuote(scope, identifier, normalizedArgs);
    return {
      success: true,
      quoteId: updated.id,
      quoteNumber: updated.quoteNumber,
      customerName: updated.customerName,
      totalPrice: updated.totalPrice,
      status: updated.status,
      message: `Orçamento ${updated.quoteNumber} atualizado com sucesso!`,
    };
  }

  async executeUpdateQuoteStatus(args = {}, scope) {
    requireMcpModulePermission(scope, 'quotes', 'edit', 'atualizar orçamentos');
    const rawStatus = String(args.status || '').trim();
    const normalizedStatus = rawStatus.toLowerCase() === 'cancelled' ? 'rejected' : rawStatus;
    const allowedStatuses = new Set(['draft', 'sent', 'approved', 'rejected', 'expired']);
    if (!allowedStatuses.has(normalizedStatus)) {
      const error = new Error('Status do orçamento inválido.');
      error.code = 'invalid-argument';
      throw error;
    }

    if (!isConfirmed(args.confirmed)) {
      return {
        success: true,
        preview: true,
        requiresConfirmation: true,
        quoteNumber: args.quoteNumber,
        status: normalizedStatus,
        convertToOrder: Boolean(args.convertToOrder),
        message: `Prévia da atualização do orçamento ${args.quoteNumber} para ${normalizedStatus}. Confirme para aplicar.`,
      };
    }

    if (args.convertToOrder) {
      if (scope?.mcpScopes && !scope.mcpScopes.includes('*') && !scope.mcpScopes.includes('orders:create') && !scope.mcpScopes.includes('orders:write')) {
        const error = new Error('Permissão insuficiente para criar pedidos a partir de orçamentos.');
        error.code = 'permission-denied';
        throw error;
      }
      requireMcpModulePermission(scope, 'orders', 'create', 'criar pedidos a partir de orçamentos');
    }

    const db = this.repos?.db;
    if (db && typeof db.runTransaction === 'function') {
      const idempotency = getMcpIdempotencyContext(db, scope, 'update_quote_status', args.idempotencyKey, { ...args, confirmed: true });
      const identifier = String(args.quoteNumber || '').trim();
      let quoteRef = null;
      let preQuoteData = null;
      if (typeof this.repos?.getQuoteDocument === 'function') {
        const foundQuote = await this.repos.getQuoteDocument(scope, identifier, 'edit');
        quoteRef = foundQuote.ref;
        preQuoteData = foundQuote.data;
      } else {
        if (identifier.startsWith('#ORC-') || identifier.startsWith('ORC-')) {
          const num = identifier.replace(/^#/, '');
          const snap = await db.collection('quotes').where('quoteNumber', '==', num).limit(50).get();
          if (!snap.empty) {
            quoteRef = snap.docs[0].ref;
            preQuoteData = snap.docs[0].data() || {};
          }
        }
        if (!quoteRef) {
          quoteRef = db.collection('quotes').doc(identifier);
        }
      }

      let resolvedCustomerId = null;
      let resolvedCustomerPhone = '';
      if (
        normalizedStatus === 'approved'
        && args.convertToOrder
        && preQuoteData
        && !preQuoteData.customerId
        && !preQuoteData.convertedCustomerId
        && typeof this.repos?.getScopedCustomers === 'function'
      ) {
        const cleanCustName = String(preQuoteData.customerName || '').trim();
        const cleanCustPhone = normalizePhone(preQuoteData.customerPhone || '');
        if (cleanCustName || cleanCustPhone) {
          try {
            const custMatches = await this.repos.getScopedCustomers(scope, cleanCustName ? { searchTerm: cleanCustName } : {});
            const matches = custMatches.customers || [];
            const normalizeName = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
            const cleanNormName = normalizeName(cleanCustName);
            const exactNameMatches = cleanNormName
              ? matches.filter((c) => normalizeName(c.name) === cleanNormName)
              : [];
            const exactPhoneMatches = cleanCustPhone
              ? matches.filter((c) => {
                const cPhone = normalizePhone(c.phone);
                return Boolean(cPhone) && cPhone === cleanCustPhone;
              })
              : [];

            let found = null;
            if (!custMatches.hasMore) {
              if (exactPhoneMatches.length === 1) {
                found = exactPhoneMatches[0];
              } else if (exactPhoneMatches.length > 1 && exactNameMatches.length === 1) {
                const intersected = exactPhoneMatches.filter((c) => normalizeName(c.name) === cleanNormName);
                if (intersected.length === 1) found = intersected[0];
              } else if (exactNameMatches.length === 1) {
                const candidate = exactNameMatches[0];
                const candidatePhone = normalizePhone(candidate.phone);
                if (!cleanCustPhone || !candidatePhone || candidatePhone === cleanCustPhone) {
                  found = candidate;
                }
              }
            }
            if (found) {
              resolvedCustomerId = found.id;
              if (!cleanCustPhone && found.phone) {
                resolvedCustomerPhone = normalizePhone(found.phone);
              }
            }
          } catch (_cErr) {
            // Ignora falha na resolução automática de cliente
          }
        }
      }

      const now = new Date();
      const nowIso = now.toISOString();
      let FieldValue = null;
      try {
        FieldValue = require('firebase-admin/firestore').FieldValue;
      } catch (_e) {
        // fallback
      }
      const serverTimestamp = FieldValue && typeof FieldValue.serverTimestamp === 'function'
        ? FieldValue.serverTimestamp()
        : now;

      return await db.runTransaction(async (transaction) => {
        const idempotencySnap = await transaction.get(idempotency.ref);
        const replay = readIdempotentResult(idempotencySnap, idempotency.payloadHash);
        if (replay) return { ...replay, replayed: true };

        const quoteSnap = await transaction.get(quoteRef);
        if (!quoteSnap.exists) {
          const error = new Error('Orçamento não encontrado.');
          error.code = 'not-found';
          throw error;
        }
        const quote = quoteSnap.data() || {};
        const permObj = scope.permissions?.quotes;
        const hasPerm = permObj === true || (permObj && typeof permObj === 'object' && permObj.edit === true);
        if (!scope.isAdmin && quote.userId !== scope.uid && !(scope.isEmployee && hasPerm)) {
          const error = new Error('Permissão negada para alterar este orçamento.');
          error.code = 'permission-denied';
          throw error;
        }

        const quoteNumber = quote.quoteNumber || `#ORC-${quoteSnap.id.slice(-4)}`;
        const validUntilStr = normalizeMcpTimestamp(quote.validUntil).split('T')[0];
        if (normalizedStatus === 'approved' && quote.status !== 'approved' && validUntilStr && validUntilStr < getBusinessDate(now)) {
          const error = new Error('Este orçamento expirou (validade vencida) e não pode ser aprovado.');
          error.code = 'failed-precondition';
          throw error;
        }

        if (normalizedStatus === 'approved' && args.convertToOrder) {
          const existingOrderId = quote.convertedOrderId || quote.orderId;
          const existingOrderNumber = quote.convertedOrderNumber || quote.orderNumber;
          if (existingOrderId && existingOrderNumber) {
            const dupResult = {
              success: true,
              quoteNumber,
              status: 'approved',
              orderCreated: existingOrderNumber,
              orderId: existingOrderId,
              isDuplicate: true,
              message: `Orçamento ${quoteNumber} já estava aprovado e vinculado ao pedido ${existingOrderNumber}.`,
            };
            transaction.set(idempotency.ref, {
              completed: true,
              payloadHash: idempotency.payloadHash,
              result: dupResult,
              updatedAt: nowIso,
            });
            return dupResult;
          }
          if (quote.status !== 'draft' && quote.status !== 'sent' && quote.status !== 'approved') {
            const error = new Error('Apenas orçamentos em rascunho, enviados ou aprovados sem pedido vinculado podem ser convertidos.');
            error.code = 'failed-precondition';
            throw error;
          }

          const ownerUid = typeof quote.userId === 'string' && quote.userId ? quote.userId : scope.uid;
          const explicitCustomerId = quote.customerId || quote.convertedCustomerId || null;
          const sameIdentityAsPreRead = Boolean(preQuoteData)
            && String(quote.customerName || '').trim() === String(preQuoteData.customerName || '').trim()
            && normalizePhone(quote.customerPhone || '') === normalizePhone(preQuoteData.customerPhone || '');
          const customerId = explicitCustomerId || (sameIdentityAsPreRead ? resolvedCustomerId : null) || null;
          const customerRef = customerId ? db.collection('customers').doc(String(customerId)) : null;
          const counterRef = db.doc(`users/${ownerUid}/metadata/counters`);

          const [customerSnap, counterSnap] = await Promise.all([
            customerRef ? transaction.get(customerRef) : Promise.resolve(null),
            transaction.get(counterRef),
          ]);

          if (customerRef) {
            const customerData = customerSnap?.exists ? (customerSnap.data() || {}) : null;
            if (!customerData || customerData.deletedAt) {
              const error = new Error('O cliente vinculado ao orçamento não foi encontrado.');
              error.code = 'not-found';
              throw error;
            }
            if (!scope.isAdmin && String(customerData.userId || '') !== ownerUid) {
              const error = new Error('O cliente vinculado não pertence a esta conta.');
              error.code = 'permission-denied';
              throw error;
            }
          }

          const hasQuoteItems = Array.isArray(quote.items) && quote.items.length > 0;
          const rawQuoteItems = hasQuoteItems
            ? quote.items
            : [{ name: String(quote.productName || 'Encomenda').trim(), quantity: Number(quote.quantity) || 1, unitPrice: Number(quote.totalPrice) || 0 }];
          const orderPricing = buildOrderPricingFromQuoteItems(rawQuoteItems, quote.totalPrice);
          const orderItems = orderPricing ? orderPricing.items : [];
          const quantity = orderItems.reduce((sum, i) => sum + i.quantity, 0) || 1;
          const price = Math.round((Number(quote.totalPrice) || 0) * 100) / 100;
          const totalCents = Math.round(price * 100);
          if (orderItems.length > MAX_ORDER_ITEMS) {
            const error = new Error(`Um pedido convertido pode conter no máximo ${MAX_ORDER_ITEMS} itens.`);
            error.code = 'invalid-argument';
            throw error;
          }
          if (!Number.isSafeInteger(totalCents) || totalCents < 0 || totalCents > 100000000 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
            const error = new Error('O total ou a quantidade somada dos itens excede o limite permitido (até 10000 unidades e R$ 1.000.000,00).');
            error.code = 'invalid-argument';
            throw error;
          }
          const isExchange = quote.isExchange === true;
          if (!isExchange && orderItems.some((i) => i.isGift === true) && !orderItems.some((i) => !i.isGift && i.price > 0)) {
            const error = new Error('Pedidos com brinde devem conter pelo menos um item cobrado com valor positivo (a menos que sejam permuta).');
            error.code = 'invalid-argument';
            throw error;
          }
          const productName = rawQuoteItems
            .map((i) => {
              const q = Number(i?.quantity) || 1;
              const n = String(i?.name || '').trim() || 'Item';
              return q > 1 ? `${n} (${q}x)` : n;
            })
            .join(', ')
            .slice(0, 300);

          const deliveryValidation = validateAndNormalizeDeliveryDate(
            args.deliveryDate || quote.deliveryDate || getBusinessDate(new Date(Date.now() + 7 * 86400000))
          );
          const deliveryDate = deliveryValidation.deliveryDate;

          const year = now.getFullYear();
          const currentCount = counterSnap.exists ? Number(counterSnap.data()?.orderCounter || 0) : 0;
          const nextCount = currentCount + 1;
          const orderNumber = `#${year}-${String(nextCount).padStart(4, '0')}`;

          const orderRef = db.collection('orders').doc();
          const orderId = orderRef.id;
          const saleRef = db.collection('salesLedger').doc(orderId);

          const orderSource = ['chatgpt-mcp', 'mcp-api-key', 'mcp-external'].includes(scope.orderSource)
            ? scope.orderSource
            : 'chatgpt-mcp';
          const sourceLabel = orderSource === 'chatgpt-mcp'
            ? 'ChatGPT'
            : orderSource === 'mcp-api-key'
              ? 'API externa'
              : 'MCP externo';
          const quoteTags = normalizeQuoteTags(quote.tags) || [];

          const isHighValue = !isExchange && price >= 500;
          const isSuperHighValue = !isExchange && price >= 1500;
          const isZeroDeposit = !isExchange && price > 0;
          const minimumRecommendedDeposit = Math.round(price * 0.3 * 100) / 100;

          let requiresFinancialApproval = false;
          let financialWarning = null;

          if (isSuperHighValue && isZeroDeposit && !scope.isAdmin) {
            requiresFinancialApproval = true;
            financialWarning = `Pedido de grande porte (R$ ${price.toFixed(2)}) registrado sem entrada. A produção aguardará aprovação da administração ou pagamento de sinal mínimo (R$ ${minimumRecommendedDeposit.toFixed(2)}).`;
          } else if (isHighValue && isZeroDeposit) {
            financialWarning = `Atenção: Pedido com valor de R$ ${price.toFixed(2)} registrado sem sinal. Recomenda-se cobrar pelo menos R$ ${minimumRecommendedDeposit.toFixed(2)} antes de iniciar a produção.`;
          }

          if (isZeroDeposit && !quoteTags.some((t) => t.name.toLowerCase() === 'aguardando sinal')) {
            if (quoteTags.length >= 20) {
              quoteTags.splice(19, quoteTags.length - 19);
            }
            quoteTags.push({ name: 'Aguardando Sinal', color: '#f59e0b' });
          }

          const tags = quoteTags.length > 0 ? quoteTags.slice(0, 20) : null;

          const paymentTotalAmount = isExchange ? 0 : price;
          const normalizedPayment = {
            status: isExchange ? 'paid' : 'pending',
            method: null,
            totalAmount: paymentTotalAmount,
            paidAmount: 0,
            remainingAmount: paymentTotalAmount,
            paymentDate: null,
            notes: null,
            history: null,
          };

          const notes = [`Gerado do orçamento ${quoteNumber}`, ...(quote.notes ? [String(quote.notes).trim()] : [])]
            .filter(Boolean)
            .join('\n')
            .slice(0, 1000);

          const txCustomerPhone = customerSnap?.exists
            ? normalizePhone(customerSnap.data()?.phone || customerSnap.data()?.whatsapp || '')
            : '';
          const effectiveCustomerPhone = String(
            quote.customerPhone || txCustomerPhone || (sameIdentityAsPreRead && !explicitCustomerId ? resolvedCustomerPhone : '') || ''
          ).trim();

          const newOrderDoc = {
            userId: ownerUid,
            quoteId: quoteSnap.id,
            createdByUid: scope.uid,
            createdByName: scope.displayName || scope.email || sourceLabel,
            orderNumber,
            customerName: String(quote.customerName || 'Cliente').trim(),
            customerPhone: effectiveCustomerPhone,
            customerId,
            productName,
            quantity,
            items: orderItems,
            pricingMode: orderPricing ? orderPricing.pricingMode : 'unit',
            unitPrice: orderPricing ? orderPricing.unitPrice : null,
            price,
            totalPrice: price,
            isExchange,
            exchangeNotes: quote.exchangeNotes ?? null,
            exchangeItems: quote.exchangeItems ?? null,
            cardColor: quote.cardColor ?? null,
            status: 'pending',
            deliveryDate,
            notes,
            tags,
            assignedTo: null,
            assignedToName: null,
            assignedAt: null,
            assignedBy: null,
            payment: normalizedPayment,
            source: orderSource,
            requiresFinancialApproval: Boolean(requiresFinancialApproval),
            financialWarning: financialWarning || null,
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
              startedAt: nowIso,
            },
            version: 1,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
            deletedAt: null,
            isArchived: false,
            archivedAt: null,
            archivedBy: null,
          };

          const salePayload = {
            id: orderId,
            orderId,
            orderNumber,
            userId: ownerUid,
            assignedTo: null,
            assignedToName: null,
            customerId,
            customerName: newOrderDoc.customerName,
            customerPhone: newOrderDoc.customerPhone || null,
            productName,
            quantity,
            items: orderItems,
            pricingMode: newOrderDoc.pricingMode,
            unitPrice: newOrderDoc.unitPrice,
            amount: isExchange ? 0 : price,
            isExchange,
            paymentStatus: normalizedPayment.status,
            paidAmount: 0,
            paymentMethod: null,
            date: nowIso,
            deliveryDate,
            status: 'pending',
            notes,
            tags,
            createdAt: serverTimestamp,
            updatedAt: serverTimestamp,
            isDeletedFromOrders: false,
          };

          transaction.set(counterRef, { orderCounter: nextCount }, { merge: true });
          transaction.set(orderRef, newOrderDoc);
          transaction.set(saleRef, salePayload);
          transaction.update(quoteRef, {
            status: 'approved',
            orderId,
            orderNumber,
            convertedOrderId: orderId,
            convertedOrderNumber: orderNumber,
            convertedCustomerId: customerId,
            approvedAt: quote.approvedAt || now,
            convertedAt: nowIso,
            updatedAt: now,
          });

          if (customerRef && !isExchange && customerSnap?.exists && customerSnap.data()?.userId === ownerUid) {
            const cData = customerSnap.data() || {};
            const currentOrders = Number.isFinite(cData.totalOrders) ? cData.totalOrders : 0;
            const currentSpent = Number.isFinite(cData.totalSpent) ? cData.totalSpent : 0;
            transaction.update(customerRef, {
              totalOrders: currentOrders + 1,
              totalSpent: Math.round((currentSpent + price) * 100) / 100,
              lastOrderDate: nowIso,
              updatedAt: serverTimestamp,
            });
          }

          const finalResult = {
            success: true,
            quoteNumber,
            status: 'approved',
            orderId,
            orderCreated: orderNumber,
            requiresFinancialApproval,
            ...(financialWarning ? { financialWarning } : {}),
            message: `Orçamento ${quoteNumber} aprovado e convertido no pedido ${orderNumber}!`,
          };
          transaction.set(idempotency.ref, {
            completed: true,
            payloadHash: idempotency.payloadHash,
            result: finalResult,
            updatedAt: nowIso,
          });
          return finalResult;
        }

        const timestampFieldMap = {
          sent: 'sentAt',
          approved: 'approvedAt',
          rejected: 'rejectedAt',
          expired: 'expiredAt',
        };
        const extraTimestamp = timestampFieldMap[normalizedStatus] ? { [timestampFieldMap[normalizedStatus]]: now } : {};
        transaction.update(quoteRef, {
          status: normalizedStatus,
          updatedAt: now,
          ...extraTimestamp,
        });

        const statusResult = {
          success: true,
          quoteNumber,
          status: normalizedStatus,
          message: `Status do orçamento ${quoteNumber} atualizado para ${normalizedStatus}.`,
        };
        transaction.set(idempotency.ref, {
          completed: true,
          payloadHash: idempotency.payloadHash,
          result: statusResult,
          updatedAt: nowIso,
        });
        return statusResult;
      });
    }

    const updated = await this.repos.updateQuoteStatus(scope, args.quoteNumber, normalizedStatus);
    let orderCreated = null;

    if (normalizedStatus === 'approved' && args.convertToOrder) {
      let targetQuote = updated.quote || null;
      if (!targetQuote && typeof this.repos.getQuotes === 'function') {
        const quotes = await this.repos.getQuotes(scope, { limit: 100 });
        targetQuote = quotes.find((q) => q.id === updated.id || q.quoteNumber === updated.quoteNumber) || null;
      }
      if (targetQuote) {
        const validUntilStr = normalizeMcpTimestamp(targetQuote.validUntil).split('T')[0];
        if (validUntilStr && validUntilStr < getBusinessDate()) {
          const error = new Error('Este orçamento expirou (validade vencida) e não pode ser aprovado.');
          error.code = 'failed-precondition';
          throw error;
        }
        if (targetQuote.orderId && targetQuote.orderNumber) {
          orderCreated = { orderId: targetQuote.orderId, orderNumber: targetQuote.orderNumber, isDuplicate: true };
        } else {
          const hasQuoteItems = Array.isArray(targetQuote.items) && targetQuote.items.length > 0;
          const quoteQuantity = hasQuoteItems
            ? targetQuote.items.reduce((sum, item) => sum + (Number(item?.quantity) || 0), 0) || 1
            : (Number(targetQuote.quantity) || 1);
          const quoteProductName = (hasQuoteItems
            ? targetQuote.items
                .map((i) => {
                  const q = Number(i?.quantity) || 1;
                  const n = String(i?.name || '').trim() || 'Item';
                  return q > 1 ? `${n} (${q}x)` : n;
                })
                .join(', ')
            : String(targetQuote.productName || 'Encomenda').trim()).slice(0, 300);
          const orderPricing = hasQuoteItems
            ? buildOrderPricingFromQuoteItems(targetQuote.items, targetQuote.totalPrice)
            : null;
          orderCreated = await this.executeCreateOrder({
            customerName: targetQuote.customerName,
            customerPhone: targetQuote.customerPhone,
            productName: quoteProductName,
            quantity: quoteQuantity,
            totalPrice: targetQuote.totalPrice,
            ...(targetQuote.isExchange === true ? { isExchange: true } : {}),
            ...(Array.isArray(targetQuote.tags) && targetQuote.tags.length > 0 ? { tags: targetQuote.tags } : {}),
            // Aprovar o orçamento não comprova que o sinal foi recebido.
            paidAmount: 0,
            deliveryDate: args.deliveryDate || targetQuote.deliveryDate || getBusinessDate(new Date(Date.now() + 7 * 86400000)),
            idempotencyKey: args.idempotencyKey || `conv-quote-${updated.id}`,
            confirmed: true,
          }, scope, orderPricing ? { orderPricing } : {});
          if (orderCreated?.orderId && this.repos.db && updated.id) {
            try {
              const quoteDocRef = this.repos.db.collection('quotes').doc(updated.id);
              const linkData = {
                orderId: orderCreated.orderId,
                orderNumber: orderCreated.orderNumber,
                convertedOrderId: orderCreated.orderId,
                convertedOrderNumber: orderCreated.orderNumber,
                convertedAt: new Date().toISOString(),
              };
              if (typeof quoteDocRef.update === 'function') {
                await quoteDocRef.update(linkData);
              } else if (typeof quoteDocRef.set === 'function') {
                await quoteDocRef.set(linkData, { merge: true });
              }
            } catch (_linkErr) {
              // Ignora erro caso mock de teste não suporte update no doc de quote
            }
          }
        }
      }
    }

    return {
      success: true,
      quoteNumber: updated.quoteNumber,
      status: updated.status,
      orderCreated: orderCreated ? orderCreated.orderNumber : undefined,
      message: orderCreated
        ? `Orçamento ${updated.quoteNumber} aprovado e convertido no pedido ${orderCreated.orderNumber}!`
        : `Status do orçamento ${updated.quoteNumber} atualizado para ${updated.status}.`,
    };
  }

  async executeListProducts(args = {}, scope) { return catalogTools.listProducts(this.repos, args, scope); }
  async executeCreateProduct(args = {}, scope) { return catalogTools.createProduct(this.repos, args, scope); }
  async executeUpdateProduct(args = {}, scope) { return catalogTools.updateProduct(this.repos, args, scope); }
  async executeCreateStoreProduct(args = {}, scope) { return catalogTools.createStoreProduct(this.repos, args, scope); }
  async executeUpdateStoreProduct(args = {}, scope) { return catalogTools.updateStoreProduct(this.repos, args, scope); }
  async executeToggleStoreProductStatus(args = {}, scope) { return catalogTools.toggleStoreProductStatus(this.repos, args, scope); }
  async executeListCatalogOrders(args = {}, scope) { return catalogTools.listCatalogOrders(this.repos, args, scope); }
  async executeUpdateCatalogOrderStatus(args = {}, scope) { return catalogTools.updateCatalogOrderStatus(this.repos, args, scope); }
  async executeConvertCatalogOrderToOrder(args = {}, scope) { return catalogTools.convertCatalogOrder(this.repos, args, scope); }

  async executeListStoreProducts(args = {}, scope) {
    return catalogTools.listStoreProducts(this.repos, args, scope);
  }
}

module.exports = {
  AiToolsExecutor,
  getPeriodInterval,
  normalizePhone,
  validateAndNormalizeDeliveryDate,
};
