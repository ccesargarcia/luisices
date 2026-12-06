import type { ExchangeItem, Order } from '../types';
import { parseLocalDate } from './date';

export type ExchangeCompensationStatus = 'awaiting_return' | 'partial' | 'settled';

export interface PartnerExchangeAccount {
  key: string;
  customerId?: string | null;
  customerName: string;
  customerPhone: string;
  orders: Order[];
  deliveredTotal: number;
  receivedTotal: number;
  balance: number;
  openCount: number;
  compensationStatus: ExchangeCompensationStatus;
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

export function getExchangeOrderCompensationStatus(
  order: Pick<Order, 'price' | 'status' | 'exchangeItems' | 'exchangeNotes'>,
): ExchangeCompensationStatus {
  if (order.status === 'cancelled') return 'settled';
  if (isExchangeManuallySettled(order)) return 'settled';

  const deliveredCents = Math.round(Math.max(0, Number(order.price) || 0) * 100);
  const receivedCents = Math.round(getExchangeItemsValue(order.exchangeItems) * 100);

  if (receivedCents >= deliveredCents && (receivedCents > 0 || (order.exchangeItems?.length ?? 0) > 0)) {
    return 'settled';
  }
  if (receivedCents > 0 && receivedCents < deliveredCents) {
    return 'partial';
  }
  return 'awaiting_return';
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
        receivedTotal: 0,
        balance: 0,
        openCount: 0,
        compensationStatus: 'settled',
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
    account.deliveredTotal = Math.round(
      activeOrders.reduce((sum, o) => sum + Math.max(0, Number(o.price) || 0), 0) * 100,
    ) / 100;
    account.receivedTotal = Math.round(
      activeOrders.reduce((sum, o) => sum + getExchangeItemsValue(o.exchangeItems), 0) * 100,
    ) / 100;
    account.balance = Math.round((account.receivedTotal - account.deliveredTotal) * 100) / 100;

    const openOrders = activeOrders.filter(
      (o) => getExchangeOrderCompensationStatus(o) !== 'settled',
    );
    account.openCount = openOrders.length;

    const allManuallyOrLineSettled = activeOrders.length > 0 && openOrders.length === 0;
    if (allManuallyOrLineSettled || (account.balance >= 0 && account.receivedTotal > 0)) {
      account.compensationStatus = 'settled';
    } else if (account.receivedTotal > 0 && account.balance < 0) {
      account.compensationStatus = 'partial';
    } else {
      account.compensationStatus = 'awaiting_return';
    }
  }

  return Array.from(map.values());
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

export function getExchangeItemsValue(items?: ExchangeItem[] | null): number {
  const totalCents = (items || []).reduce((sum, item) => {
    const quantity = Number.isFinite(item.quantity) ? Math.max(0, item.quantity) : 0;
    const value = Number.isFinite(item.value) ? Math.max(0, item.value || 0) : 0;
    return sum + Math.round(quantity * value * 100);
  }, 0);
  return totalCents / 100;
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
