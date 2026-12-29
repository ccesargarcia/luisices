// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  orders: [] as any[],
  quotes: [] as any[],
  customers: [] as any[],
  allSales: [] as any[],
  teamFilteredSales: [] as any[],
  isFilterActive: false,
  selectedFilterLabel: 'Todos',
  selectedUserIds: [] as string[],
  matchesSelectedUser: (_uid?: string) => true,
  capturedAreaData: [] as any[],
}));

vi.mock('recharts', async () => {
  const ReactMod = await import('react');
  return {
    ResponsiveContainer: ({ children }: any) => ReactMod.createElement('div', { 'data-testid': 'responsive-container' }, children),
    AreaChart: ({ data, children }: any) => {
      state.capturedAreaData = data ?? [];
      return ReactMod.createElement('div', { 'data-testid': 'area-chart', 'data-points': JSON.stringify(data ?? []) }, children);
    },
    Area: () => null,
    PieChart: ({ children }: any) => ReactMod.createElement('div', null, children),
    Pie: () => null,
    Cell: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
  };
});

vi.mock('../../src/hooks/useFirebaseOrders', () => ({
  useFirebaseOrders: () => ({
    orders: state.orders,
    loading: false,
    isFilterActive: state.isFilterActive,
    selectedFilterLabel: state.selectedFilterLabel,
    clearUserFilter: vi.fn(),
    selectedUserIds: state.selectedUserIds,
    matchesSelectedUser: state.matchesSelectedUser,
  }),
}));

vi.mock('../../src/hooks/useFirebaseQuotes', () => ({
  useFirebaseQuotes: () => ({ quotes: state.quotes }),
}));

vi.mock('../../src/hooks/useFirebaseCustomers', () => ({
  useFirebaseCustomers: () => ({ customers: state.customers }),
}));

vi.mock('../../src/hooks/useUserSettings', () => ({
  useUserSettings: () => ({ settings: { defaultReportPeriod: 'month' } }),
}));

vi.mock('../../src/hooks/useSalesLedger', () => ({
  useSalesLedger: () => ({
    allSales: state.allSales,
    teamFilteredSales: state.teamFilteredSales,
    loading: false,
  }),
}));

vi.mock('../../src/app/components/AdminTeamFilter', () => ({
  AdminTeamFilter: () => React.createElement('div', { 'data-testid': 'team-filter' }),
}));

import { Reports } from '../../src/app/pages/Reports';

function clickText(container: HTMLElement, text: string) {
  const els = Array.from(container.querySelectorAll('button, [data-slot="badge"], span')) as HTMLElement[];
  const target = els.find(el => el.textContent?.trim() === text);
  if (!target) {
    throw new Error(`Elemento com texto "${text}" não encontrado.`);
  }
  act(() => {
    target.click();
  });
}

describe('Auditoria relatórios — Achados 03, 05 e 06', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T15:00:00Z')); // 12:00 BRT
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    state.orders = [];
    state.quotes = [];
    state.customers = [];
    state.allSales = [];
    state.teamFilteredSales = [];
    state.isFilterActive = false;
    state.selectedUserIds = [];
    state.matchesSelectedUser = () => true;
    state.capturedAreaData = [];
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it('Achado 03: aplica o filtro de etiqueta nos dois períodos (+10.0% em vez de -89.0%)', () => {
    state.allSales = [
      // Período atual (últimos 30 dias antes de 2026-06-01)
      {
        id: 'cur-a',
        orderId: 'cur-a',
        userId: 'u1',
        customerName: 'Ana',
        productName: 'Agenda A',
        quantity: 1,
        amount: 110,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 110,
        date: '2026-05-20T15:00:00Z',
        tags: [{ name: 'Etiqueta A', color: '#0284c7' }],
      },
      // Período anterior (30–60 dias antes de 2026-06-01)
      {
        id: 'prev-a',
        orderId: 'prev-a',
        userId: 'u1',
        customerName: 'Ana',
        productName: 'Agenda A',
        quantity: 1,
        amount: 100,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 100,
        date: '2026-04-20T15:00:00Z',
        tags: [{ name: 'Etiqueta A', color: '#0284c7' }],
      },
      {
        id: 'prev-b',
        orderId: 'prev-b',
        userId: 'u1',
        customerName: 'Bia',
        productName: 'Topo B',
        quantity: 1,
        amount: 900,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 900,
        date: '2026-04-22T15:00:00Z',
        tags: [{ name: 'Etiqueta B', color: '#dc2626' }],
      },
    ];

    act(() => {
      root.render(<Reports />);
    });

    clickText(container, 'Etiqueta A');

    expect(container.textContent).toContain('+10.0%');
    expect(container.textContent).not.toContain('-89.0%');
  });

  it('Achado 06: mantém filtro ativo e botão Limpar visíveis ao trocar para período sem etiquetas', () => {
    state.allSales = [
      {
        id: 'month-tagged',
        orderId: 'month-tagged',
        userId: 'u1',
        customerName: 'Ana',
        productName: 'Agenda A',
        quantity: 1,
        amount: 120,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 120,
        date: '2026-05-20T15:00:00Z',
        tags: [{ name: 'Etiqueta A', color: '#0284c7' }],
      },
      {
        id: 'today-untagged',
        orderId: 'today-untagged',
        userId: 'u1',
        customerName: 'Carla',
        productName: 'Planner Sem Tag',
        quantity: 1,
        amount: 250,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 250,
        date: '2026-06-01T14:00:00Z',
        tags: [],
      },
    ];

    act(() => {
      root.render(<Reports />);
    });

    clickText(container, 'Etiqueta A');
    clickText(container, 'Hoje');

    // Enquanto o filtro persistir, tanto a tag selecionada quanto o botão "Limpar" devem estar visíveis
    expect(container.textContent).toContain('Etiqueta A');
    expect(container.textContent).toContain('Limpar');

    clickText(container, 'Limpar');
    expect(container.textContent).toContain('250,00');
  });

  it('Achado 05: agrupa venda de 31/05/2026 às 22h BRT em 31/05 (e não 01/06)', () => {
    state.allSales = [
      {
        id: 'late-night-may31',
        orderId: 'late-night-may31',
        userId: 'u1',
        customerName: 'Ana',
        productName: 'Agenda Noturna',
        quantity: 1,
        amount: 100,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 100,
        // 31/05/2026 22:00 BRT === 01/06/2026 01:00 UTC
        date: '2026-05-31T22:00:00-03:00',
        tags: [],
      },
      {
        id: 'early-may31-civil',
        orderId: 'early-may31-civil',
        userId: 'u1',
        customerName: 'Bia',
        productName: 'Data Civil',
        quantity: 1,
        amount: 50,
        status: 'completed',
        paymentStatus: 'paid',
        paidAmount: 50,
        date: '2026-05-31',
        tags: [],
      },
    ];

    act(() => {
      root.render(<Reports />);
    });

    expect(state.capturedAreaData).toHaveLength(1);
    expect(state.capturedAreaData[0].date).toContain('31');
    expect(state.capturedAreaData[0].total).toBe(150);
  });

  it('Achado 05: agrupa corretamente 00h00, 20h59, 21h00, 23h59, virada de ano, bissexto e Timestamp do Firestore', () => {
    vi.setSystemTime(new Date('2026-12-31T23:59:59-03:00'));
    state.allSales = [
      { id: 't-0000', orderId: 't-0000', userId: 'u1', customerName: 'A', productName: 'P', quantity: 1, amount: 10, status: 'completed', paymentStatus: 'paid', paidAmount: 10, date: '2026-12-31T00:00:00-03:00', tags: [] },
      { id: 't-2059', orderId: 't-2059', userId: 'u1', customerName: 'A', productName: 'P', quantity: 1, amount: 20, status: 'completed', paymentStatus: 'paid', paidAmount: 20, date: '2026-12-31T20:59:00-03:00', tags: [] },
      { id: 't-2100', orderId: 't-2100', userId: 'u1', customerName: 'A', productName: 'P', quantity: 1, amount: 30, status: 'completed', paymentStatus: 'paid', paidAmount: 30, date: '2026-12-31T21:00:00-03:00', tags: [] },
      { id: 't-2359', orderId: 't-2359', userId: 'u1', customerName: 'A', productName: 'P', quantity: 1, amount: 40, status: 'completed', paymentStatus: 'paid', paidAmount: 40, date: { toDate: () => new Date('2027-01-01T02:59:00Z') }, tags: [] },
      { id: 't-leap', orderId: 't-leap', userId: 'u1', customerName: 'A', productName: 'P', quantity: 1, amount: 50, status: 'completed', paymentStatus: 'paid', paidAmount: 50, date: '2024-02-29T23:30:00-03:00', tags: [] },
    ];

    act(() => {
      root.render(<Reports />);
    });

    clickText(container, 'Tudo');

    expect(state.capturedAreaData).toHaveLength(2);
    expect(state.capturedAreaData[0].date).toContain('29');
    expect(state.capturedAreaData[0].total).toBe(50);
    expect(state.capturedAreaData[1].date).toContain('31');
    expect(state.capturedAreaData[1].total).toBe(100);
  });

  it('Achado 03: mantém comparação correta com múltiplas etiquetas, período anterior vazio, cancelamentos e equipe', () => {
    state.isFilterActive = true;
    state.selectedFilterLabel = 'Equipe 1';
    state.selectedUserIds = ['u1'];
    state.matchesSelectedUser = (uid?: string) => uid === 'u1';
    state.teamFilteredSales = [
      { id: 'cur-ab', orderId: 'cur-ab', userId: 'u1', customerName: 'A', productName: 'P1', quantity: 1, amount: 200, status: 'completed', paymentStatus: 'paid', paidAmount: 200, date: '2026-05-20T15:00:00Z', tags: [{ name: 'A', color: '#0284c7' }, { name: 'B', color: '#16a34a' }] },
      { id: 'cur-cancelled', orderId: 'cur-cancelled', userId: 'u1', customerName: 'A', productName: 'P2', quantity: 1, amount: 500, status: 'cancelled', paymentStatus: 'pending', paidAmount: 0, date: '2026-05-21T15:00:00Z', tags: [{ name: 'A', color: '#0284c7' }, { name: 'B', color: '#16a34a' }] },
      { id: 'prev-other-user', orderId: 'prev-other-user', userId: 'u2', customerName: 'Z', productName: 'P3', quantity: 1, amount: 900, status: 'completed', paymentStatus: 'paid', paidAmount: 900, date: '2026-04-20T15:00:00Z', tags: [{ name: 'A', color: '#0284c7' }, { name: 'B', color: '#16a34a' }] },
    ];
    state.allSales = [...state.teamFilteredSales];

    act(() => {
      root.render(<Reports />);
    });

    clickText(container, 'A');
    clickText(container, 'B');

    expect(container.textContent).toContain('novo período');
    expect(container.textContent).toContain('200,00');
  });
});
