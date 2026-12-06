import { describe, expect, it } from 'vitest';
import { Order } from '../../src/app/types';
import {
  buildUpcomingOrderGroups,
  countNextWeekDeliveries,
} from '../../src/app/utils/weeklyCalendarUpcoming';

function makeOrder(overrides: Partial<Order> & { id: string; deliveryDate: string }): Order {
  return {
    customerName: 'Cliente Teste',
    customerPhone: '11999999999',
    productName: 'Caderno A5',
    quantity: 1,
    price: 50,
    status: 'pending',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('Visão Próximos da Agenda Semanal (weeklyCalendarUpcoming)', () => {
  // 2026-12-05 é sábado:
  // - Esta semana termina em 2026-12-06 (domingo)
  // - Próxima semana vai de 2026-12-07 (segunda) a 2026-12-13 (domingo)
  // - Horizonte 14 dias (inclusivo): 2026-12-05 até 2026-12-18
  const todayStr = '2026-12-05';

  const sampleOrders: Order[] = [
    makeOrder({ id: 'past', deliveryDate: '2026-12-04' }),
    makeOrder({ id: 'archived', deliveryDate: '2026-12-07', isArchived: true }),
    makeOrder({ id: 'today-1', deliveryDate: '2026-12-05' }),
    makeOrder({ id: 'today-2', deliveryDate: '2026-12-05' }),
    makeOrder({ id: 'tomorrow', deliveryDate: '2026-12-06' }),
    makeOrder({ id: 'next-mon', deliveryDate: '2026-12-07' }),
    makeOrder({ id: 'next-sun', deliveryDate: '2026-12-13' }),
    makeOrder({ id: 'day-14-edge', deliveryDate: '2026-12-18' }),
    makeOrder({ id: 'day-15-outside-14', deliveryDate: '2026-12-19' }),
    makeOrder({ id: 'day-31-outside-30', deliveryDate: '2027-01-04' }),
  ];

  it('agrupa entregas no horizonte de 14 dias omitindo dias vazios, passados e arquivados', () => {
    const groups = buildUpcomingOrderGroups(sampleOrders, todayStr, 14);

    expect(groups.map((g) => g.date)).toEqual([
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-13',
      '2026-12-18',
    ]);

    expect(groups[0]).toMatchObject({
      date: '2026-12-05',
      isToday: true,
      isTomorrow: false,
      section: 'this-week',
      sectionLabel: 'Esta semana',
    });
    expect(groups[0].orders.map((o) => o.id)).toEqual(['today-1', 'today-2']);

    expect(groups[1]).toMatchObject({
      date: '2026-12-06',
      isToday: false,
      isTomorrow: true,
      section: 'this-week',
    });

    expect(groups[2]).toMatchObject({
      date: '2026-12-07',
      section: 'next-week',
      sectionLabel: 'Próxima semana',
    });

    expect(groups[3]).toMatchObject({
      date: '2026-12-13',
      section: 'next-week',
    });

    expect(groups[4]).toMatchObject({
      date: '2026-12-18',
      section: 'later',
      sectionLabel: 'Mais adiante',
    });
  });

  it('expande corretamente para o horizonte de 30 dias mantendo limite superior exato', () => {
    const groups = buildUpcomingOrderGroups(sampleOrders, todayStr, 30);

    expect(groups.map((g) => g.date)).toEqual([
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-13',
      '2026-12-18',
      '2026-12-19',
    ]);
    expect(groups.at(-1)?.section).toBe('later');
  });

  it('conta apenas entregas não arquivadas da próxima semana calendário', () => {
    expect(countNextWeekDeliveries(sampleOrders, todayStr)).toBe(2);
  });
});
