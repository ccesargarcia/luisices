import { Order } from '../types';
import { parseLocalDate } from './date';

export type UpcomingHorizonDays = 14 | 30;
export type UpcomingSectionKey = 'this-week' | 'next-week' | 'later';

export interface UpcomingDayGroup {
  date: string;
  dayName: string;
  isToday: boolean;
  isTomorrow: boolean;
  section: UpcomingSectionKey;
  sectionLabel: string;
  orders: Order[];
}

export const UPCOMING_SECTION_LABELS: Record<UpcomingSectionKey, string> = {
  'this-week': 'Esta semana',
  'next-week': 'Próxima semana',
  later: 'Mais adiante',
};

function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addLocalDays(base: Date, days: number): Date {
  const next = new Date(base);
  next.setHours(12, 0, 0, 0);
  next.setDate(next.getDate() + days);
  return next;
}

function getWeekBoundaries(todayStr: string) {
  const today = parseLocalDate(todayStr);
  today.setHours(12, 0, 0, 0);
  const dayOfWeekMondayBased = (today.getDay() + 6) % 7;
  const thisWeekEnd = addLocalDays(today, 6 - dayOfWeekMondayBased);
  const nextWeekStart = addLocalDays(thisWeekEnd, 1);
  const nextWeekEnd = addLocalDays(thisWeekEnd, 7);
  const tomorrow = addLocalDays(today, 1);
  return {
    today,
    tomorrowStr: toLocalDateStr(tomorrow),
    thisWeekEndStr: toLocalDateStr(thisWeekEnd),
    nextWeekStartStr: toLocalDateStr(nextWeekStart),
    nextWeekEndStr: toLocalDateStr(nextWeekEnd),
  };
}

/**
 * Agrupa entregas futuras dentro do horizonte (14 ou 30 dias a partir de hoje),
 * omitindo dias sem pedidos e classificando cada grupo em Esta semana, Próxima semana ou Mais adiante.
 */
export function buildUpcomingOrderGroups(
  orders: Order[],
  todayStr: string,
  horizonDays: UpcomingHorizonDays = 14,
): UpcomingDayGroup[] {
  const { today, tomorrowStr, thisWeekEndStr, nextWeekEndStr } = getWeekBoundaries(todayStr);
  const horizonEndStr = toLocalDateStr(addLocalDays(today, Math.max(1, horizonDays) - 1));

  const byDate = new Map<string, Order[]>();
  for (const order of orders) {
    if (order.isArchived || !order.deliveryDate) continue;
    if (order.deliveryDate < todayStr || order.deliveryDate > horizonEndStr) continue;
    const list = byDate.get(order.deliveryDate);
    if (list) {
      list.push(order);
    } else {
      byDate.set(order.deliveryDate, [order]);
    }
  }

  return Array.from(byDate.keys())
    .sort()
    .map((dateStr) => {
      const date = parseLocalDate(dateStr);
      date.setHours(12, 0, 0, 0);
      const section: UpcomingSectionKey =
        dateStr <= thisWeekEndStr
          ? 'this-week'
          : dateStr <= nextWeekEndStr
            ? 'next-week'
            : 'later';

      return {
        date: dateStr,
        dayName: date.toLocaleDateString('pt-BR', { weekday: 'long' }),
        isToday: dateStr === todayStr,
        isTomorrow: dateStr === tomorrowStr,
        section,
        sectionLabel: UPCOMING_SECTION_LABELS[section],
        orders: byDate.get(dateStr)!,
      };
    });
}

/**
 * Conta entregas não arquivadas previstas para a próxima semana calendário (segunda a domingo).
 */
export function countNextWeekDeliveries(orders: Order[], todayStr: string): number {
  const { nextWeekStartStr, nextWeekEndStr } = getWeekBoundaries(todayStr);
  return orders.filter(
    (order) =>
      !order.isArchived &&
      Boolean(order.deliveryDate) &&
      order.deliveryDate >= nextWeekStartStr &&
      order.deliveryDate <= nextWeekEndStr,
  ).length;
}
