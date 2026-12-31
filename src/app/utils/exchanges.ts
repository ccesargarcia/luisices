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

export interface EditableExchangeItem {
  name: string;
  quantity: string;
  value: string;
  status: 'promised' | 'received';
  receivedAt?: string | null;
  /** Indica se o item já estava recebido no documento persistido (`'received'` ou legado `undefined`). */
  wasInitiallyReceived?: boolean;
}

/**
 * Valida o campo `status` de um `ExchangeItem`.
 * Aceita apenas `undefined` (legado), `'promised'` ou `'received'`.
 * Rejeita `null`, strings inválidas ou outros tipos.
 */
export function isExchangeItemStatusValid(status: unknown): status is undefined | 'promised' | 'received' {
  return status === undefined || status === 'promised' || status === 'received';
}

/**
 * Normaliza o `status` de um item de permuta existente ao reconstruir para edição/salvamento.
 * - `undefined` (legado) → `undefined` (preserva ausência);
 * - `'received'` → `'received'`;
 * - qualquer outro valor (`'promised'`, `null`, string inválida) → `'promised'`.
 */
export function normalizeExchangeItemStatusForEdit(
  status: unknown,
): 'promised' | 'received' | undefined {
  if (status === undefined) return undefined;
  return status === 'received' ? 'received' : 'promised';
}

/**
 * Regra única de recebimento: somente `status === 'received'` ou legado sem `status` (`undefined`).
 * Todo o restante (`'promised'`, `null`, string inválida) é tratado como combinado/promised.
 */
export function isExchangeItemReceived(item: Pick<ExchangeItem, 'status'>): boolean {
  return item.status === undefined || item.status === 'received';
}

/**
 * Mapeia os itens persistidos de uma permuta para o estado editável do diálogo de retorno.
 * Itens legados sem `status` (`undefined`) ou `'received'` são preservados como `'received'`;
 * `'promised'`, `null` ou valores inválidos vão para `'promised'`.
 */
export function mapOrderExchangeItemsToEditable(items?: ExchangeItem[] | null): EditableExchangeItem[] {
  if (!items || items.length === 0) {
    return [{ name: '', quantity: '1', value: '', status: 'received', wasInitiallyReceived: false }];
  }
  return items.map((item) => {
    const initiallyReceived = isExchangeItemReceived(item);
    return {
      name: item.name,
      quantity: String(item.quantity || 1),
      value: item.value != null ? Number(item.value).toFixed(2).replace('.', ',') : '',
      status: initiallyReceived ? 'received' : 'promised',
      receivedAt: item.receivedAt || null,
      wasInitiallyReceived: initiallyReceived,
    };
  });
}

/**
 * Monta os `ExchangeItem` prontos para persistência no diálogo de retorno.
 * `receivedAt` só é carimbado com `nowIso` quando o item transiciona para `'received'`
 * (ou é adicionado novo como recebido); itens que já estavam recebidos (`'received'`
 * ou legado `undefined`) preservam o `receivedAt` original — inclusive `null`.
 */
export function buildExchangeItemsForSave(
  editableItems: EditableExchangeItem[],
  parseValue: (raw: string) => number | null,
  nowIso: string = new Date().toISOString(),
): { items: ExchangeItem[]; error?: string } {
  const validItems: ExchangeItem[] = [];
  for (const item of editableItems) {
    const name = item.name.trim();
    if (!name) continue;
    const trimmedQty = item.quantity.trim();
    const qty = trimmedQty ? Number(trimmedQty) : Number.NaN;
    if (!Number.isInteger(qty) || qty < 1 || qty > 10000) {
      return { items: [], error: `Informe uma quantidade inteira válida para "${name}".` };
    }
    const parsedValue = item.value.trim() ? parseValue(item.value) : null;
    if (item.value.trim() && parsedValue === null) {
      return { items: [], error: `Informe um valor válido para "${name}".` };
    }
    const isReceived = item.status === 'received';
    if (isReceived) {
      const receivedAt = item.wasInitiallyReceived
        ? (item.receivedAt ?? null)
        : (item.receivedAt || nowIso);
      validItems.push({
        name,
        quantity: qty,
        ...(parsedValue !== null ? { value: parsedValue } : {}),
        status: 'received',
        receivedAt,
      });
    } else {
      validItems.push({
        name,
        quantity: qty,
        ...(parsedValue !== null ? { value: parsedValue } : {}),
        status: 'promised',
      });
    }
  }
  return { items: validItems };
}

/**
 * Retorna os itens combinados/prometidos (`'promised'` explícito, `null` ou valor inválido).
 * Registros legados sem `status` (`undefined`) são considerados recebidos.
 */
export function getExchangePromisedItems(items?: ExchangeItem[] | null): ExchangeItem[] {
  return (items || []).filter((item) => !isExchangeItemReceived(item));
}

/**
 * Retorna os itens recebidos: estritamente `status === 'received'` ou legado sem `status` (`undefined`).
 */
export function getExchangeReceivedItems(items?: ExchangeItem[] | null): ExchangeItem[] {
  return (items || []).filter(isExchangeItemReceived);
}

/**
 * Valor total da contrapartida combinada/prometida (inclui valores inválidos/`null` por segurança).
 */
export function getExchangePromisedItemsValue(items?: ExchangeItem[] | null): number {
  return sumExchangeItemsCents(getExchangePromisedItems(items)) / 100;
}

/**
 * Valor total da contrapartida recebida (`status === 'received'` ou legado sem `status`).
 */
export function getExchangeReceivedItemsValue(items?: ExchangeItem[] | null): number {
  return sumExchangeItemsCents(getExchangeReceivedItems(items)) / 100;
}

/**
 * Calcula o detalhamento completo da compensação de um pedido de permuta.
 * - Saldo = recebido - valor entregue.
 * - Itens `promised` explícitos ou com status inválido não reduzem o saldo em aberto;
 *   itens legados sem `status` (`undefined`) contam como recebidos.
 * - Quitação manual (`[Compensada]`) é distinguida da compensação por valor.
 */
export function getExchangeOrderCompensationDetail(
  order: Pick<Order, 'price' | 'status' | 'exchangeItems' | 'exchangeNotes'>,
): ExchangeCompensationDetail {
  const deliveredCents = Math.round(Math.max(0, Number(order.price) || 0) * 100);
  const promisedCents = sumExchangeItemsCents(getExchangePromisedItems(order.exchangeItems));
  const receivedItems = getExchangeReceivedItems(order.exchangeItems);
  const receivedCents = sumExchangeItemsCents(receivedItems);
  // Regra de migração: item legado sem status é considerado recebido, nunca "não confirmado".
  const hasUnconfirmedLegacyItems = false;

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
