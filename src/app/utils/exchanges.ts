import type { ExchangeItem, Order } from '../types';
import { parseLocalDate } from './date';

export type ExchangeCompensationStatus = 'awaiting_return' | 'partial' | 'settled';
export type ExchangeSettlementType = 'none' | 'by_value' | 'manual' | 'cancelled';

export interface ExchangeCompensationDetail {
  status: ExchangeCompensationStatus;
  settlementType: ExchangeSettlementType;
  deliveredTotal: number;
  promisedTotal: number;
  receivedTotal: number;
  balance: number;
  hasUnconfirmedLegacyItems: boolean;
}

export interface PartnerExchangeAccount {
  key: string;
  customerId?: string | null;
  customerName: string;
  customerPhone: string;
  orders: Order[];
  deliveredTotal: number;
  promisedTotal: number;
  receivedTotal: number;
  balance: number;
  openCount: number;
  compensationStatus: ExchangeCompensationStatus;
  settlementType: ExchangeSettlementType;
}

const SETTLED_MARKER = '[Compensada]';
const SETTLED_MARKER_REGEX = /(?:^|\s*)\[Compensada\](?:\s*)/gi;

export function isExchangeManuallySettled(order: Pick<Order, 'exchangeNotes'>): boolean {
  return Boolean(order.exchangeNotes && /\[Compensada\]/i.test(order.exchangeNotes));
}

export function stripExchangeSettledMarker(notes?: string | null): string {
  if (!notes) return '';
  return notes.replace(SETTLED_MARKER_REGEX, ' ').replace(/\s+\n/g, '\n').trim();
}

export function setExchangeSettledMarker(notes: string | null | undefined, settled: boolean): string {
  const clean = stripExchangeSettledMarker(notes);
  if (!settled) return clean;
  return clean ? `${clean}\n${SETTLED_MARKER}` : SETTLED_MARKER;
}

function sumExchangeItemsCents(items?: ExchangeItem[] | null): number {
  return (items || []).reduce((sum, item) => {
    const quantity = Number.isFinite(item.quantity) ? Math.max(0, item.quantity) : 0;
    const value = Number.isFinite(item.value) ? Math.max(0, item.value || 0) : 0;
    return sum + Math.round(quantity * value * 100);
  }, 0);
}

/**
 * Soma todos os itens de uma lista de contrapartida (helper genérico de valor).
 */
export function getExchangeItemsValue(items?: ExchangeItem[] | null): number {
  return sumExchangeItemsCents(items) / 100;
}

/**
 * Retorna apenas os itens combinados/prometidos (inclui registros legados sem status).
 */
export function getExchangePromisedItems(items?: ExchangeItem[] | null): ExchangeItem[] {
  return (items || []).filter((item) => item.status !== 'received');
}

/**
 * Retorna apenas os itens efetivamente recebidos e confirmados.
 */
export function getExchangeReceivedItems(items?: ExchangeItem[] | null): ExchangeItem[] {
  return (items || []).filter((item) => item.status === 'received');
}

/**
 * Valor total da contrapartida combinada/prometida (exclui itens já confirmados como recebidos).
 */
export function getExchangePromisedItemsValue(items?: ExchangeItem[] | null): number {
  return sumExchangeItemsCents(getExchangePromisedItems(items)) / 100;
}

/**
 * Valor total da contrapartida EFETIVAMENTE recebida e confirmada.
 * Itens legados sem `status` NÃO são contabilizados como recebidos.
 */
export function getExchangeReceivedItemsValue(items?: ExchangeItem[] | null): number {
  return sumExchangeItemsCents(getExchangeReceivedItems(items)) / 100;
}

/**
 * Calcula o detalhamento completo da compensação de um pedido de permuta.
 * - Saldo = efetivamente recebido - valor entregue.
 * - Itens prometidos ou legados sem confirmação não reduzem o saldo em aberto.
 * - Quitação manual (`[Compensada]`) é distinguida da compensação por valor.
 */
export function getExchangeOrderCompensationDetail(
  order: Pick<Order, 'price' | 'status' | 'exchangeItems' | 'exchangeNotes'>,
): ExchangeCompensationDetail {
  const deliveredCents = Math.round(Math.max(0, Number(order.price) || 0) * 100);
  const promisedCents = sumExchangeItemsCents(getExchangePromisedItems(order.exchangeItems));
  const receivedItems = getExchangeReceivedItems(order.exchangeItems);
  const receivedCents = sumExchangeItemsCents(receivedItems);
  const hasUnconfirmedLegacyItems = (order.exchangeItems || []).some((item) => item.status === undefined);

  const deliveredTotal = deliveredCents / 100;
  const promisedTotal = promisedCents / 100;
  const receivedTotal = receivedCents / 100;
  const balance = (receivedCents - deliveredCents) / 100;

  if (order.status === 'cancelled') {
    return {
      status: 'settled',
      settlementType: 'cancelled',
      deliveredTotal,
      promisedTotal,
      receivedTotal,
      balance: 0,
      hasUnconfirmedLegacyItems: false,
    };
  }

  if (receivedCents >= deliveredCents && (receivedCents > 0 || receivedItems.length > 0)) {
    return {
      status: 'settled',
      settlementType: 'by_value',
      deliveredTotal,
      promisedTotal,
      receivedTotal,
      balance,
      hasUnconfirmedLegacyItems,
    };
  }

  if (isExchangeManuallySettled(order)) {
    return {
      status: 'settled',
      settlementType: 'manual',
      deliveredTotal,
      promisedTotal,
      receivedTotal,
      balance,
      hasUnconfirmedLegacyItems,
    };
  }

  if (receivedCents > 0 && receivedCents < deliveredCents) {
    return {
      status: 'partial',
      settlementType: 'none',
      deliveredTotal,
      promisedTotal,
      receivedTotal,
      balance,
      hasUnconfirmedLegacyItems,
    };
  }

  return {
    status: 'awaiting_return',
    settlementType: 'none',
    deliveredTotal,
    promisedTotal,
    receivedTotal,
    balance,
    hasUnconfirmedLegacyItems,
  };
}

export function getExchangeOrderCompensationStatus(
  order: Pick<Order, 'price' | 'status' | 'exchangeItems' | 'exchangeNotes'>,
): ExchangeCompensationStatus {
  return getExchangeOrderCompensationDetail(order).status;
}

export function buildPartnerExchangeAccounts(orders: Order[]): PartnerExchangeAccount[] {
  const map = new Map<string, PartnerExchangeAccount>();

  for (const order of orders) {
    if (!order.isExchange) continue;
    const key = order.customerId || order.customerName;
    if (!map.has(key)) {
      map.set(key, {
        key,
        customerId: order.customerId,
        customerName: order.customerName,
        customerPhone: order.customerPhone || '',
        orders: [],
        deliveredTotal: 0,
        promisedTotal: 0,
        receivedTotal: 0,
        balance: 0,
        openCount: 0,
        compensationStatus: 'settled',
        settlementType: 'none',
      });
    }
    const account = map.get(key)!;
    account.orders.push(order);
    if (!account.customerPhone && order.customerPhone) {
      account.customerPhone = order.customerPhone;
    }
  }

  for (const account of map.values()) {
    const activeOrders = account.orders.filter((o) => o.status !== 'cancelled');
    const deliveredCents = activeOrders.reduce(
      (sum, o) => sum + Math.round(Math.max(0, Number(o.price) || 0) * 100),
      0,
    );
    const promisedCents = activeOrders.reduce(
      (sum, o) => sum + sumExchangeItemsCents(getExchangePromisedItems(o.exchangeItems)),
      0,
    );
    const receivedCents = activeOrders.reduce(
      (sum, o) => sum + sumExchangeItemsCents(getExchangeReceivedItems(o.exchangeItems)),
      0,
    );

    account.deliveredTotal = deliveredCents / 100;
    account.promisedTotal = promisedCents / 100;
    account.receivedTotal = receivedCents / 100;
    account.balance = (receivedCents - deliveredCents) / 100;

    const details = activeOrders.map((o) => getExchangeOrderCompensationDetail(o));
    const openDetails = details.filter((d) => d.status !== 'settled');
    account.openCount = openDetails.length;

    const allSettled = activeOrders.length > 0 && openDetails.length === 0;
    if (allSettled) {
      account.compensationStatus = 'settled';
      account.settlementType = details.some((d) => d.settlementType === 'manual') ? 'manual' : 'by_value';
    } else if (receivedCents >= deliveredCents && receivedCents > 0) {
      account.compensationStatus = 'settled';
      account.settlementType = 'by_value';
    } else if (receivedCents > 0 && receivedCents < deliveredCents) {
      account.compensationStatus = 'partial';
      account.settlementType = 'none';
    } else {
      account.compensationStatus = 'awaiting_return';
      account.settlementType = 'none';
    }
  }

  return Array.from(map.values());
}

export function getCompensationStatusLabel(
  status: ExchangeCompensationStatus,
  settlementType?: ExchangeSettlementType,
): string {
  if (status === 'settled') {
    if (settlementType === 'manual') return 'Compensada (manual)';
    if (settlementType === 'cancelled') return 'Cancelada';
    return 'Compensada';
  }
  if (status === 'partial') return 'Parcial';
  return 'Aguardando retorno';
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

export function csvCell(value: unknown): string {
  let text = String(value ?? '');
  // Prefix formula-like values before CSV quoting to prevent spreadsheet execution.
  if (/^[\s\u0000-\u001f\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function isExchangeDateInRange(dateStr: string, start: Date, end: Date = new Date()): boolean {
  const date = parseLocalDate(dateStr);
  if (Number.isNaN(date.getTime())) return false;
  const endOfDay = new Date(end);
  endOfDay.setHours(23, 59, 59, 999);
  return date >= start && date <= endOfDay;
}

export function formatExchangeItems(items?: ExchangeItem[] | null, formatCurrency = (n: number) => `R$ ${n.toFixed(2)}`): string {
  return (items || []).map(item => {
    const line = `${item.quantity} × ${item.name}`;
    return item.value == null ? line : `${line} (${formatCurrency(item.value * item.quantity)})`;
  }).join('\n');
}
