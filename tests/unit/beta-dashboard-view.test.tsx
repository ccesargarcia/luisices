import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaDashboardView } from '../../src/app/components/dashboard/BetaDashboardView';
import type { Order } from '../../src/app/types';

vi.mock('../../src/app/components/ui/chart', () => ({
  ChartContainer: ({ children }: { children: React.ReactNode }) => <div data-testid="chart">{children}</div>,
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}));

vi.mock('recharts', () => ({
  BarChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Bar: () => null,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  PieChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Pie: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Cell: () => null,
}));

const sampleOrders: Order[] = [
  {
    id: 'ord-overdue',
    orderNumber: '2481',
    customerName: 'Marina Silva',
    customerPhone: '11999990000',
    productName: 'Kit de boas-vindas artesanal',
    quantity: 1,
    price: 320,
    status: 'in-progress',
    deliveryDate: '2020-01-10',
    createdAt: '2020-01-01T10:00:00.000Z',
    userId: 'u1',
  },
  {
    id: 'ord-pending',
    orderNumber: '2494',
    customerName: 'Lucas Rocha',
    customerPhone: '11988887777',
    productName: 'Caderno artesanal',
    quantity: 2,
    price: 280,
    status: 'pending',
    deliveryDate: '2099-12-31',
    createdAt: '2026-12-01T10:00:00.000Z',
    userId: 'u1',
  },
];

describe('BetaDashboardView', () => {
  it('renders Vision of the Day sections with real metrics and urgent orders', () => {
    const html = renderToStaticMarkup(
      <BetaDashboardView
        greeting="Boa tarde"
        firstName="Equipe"
        isFilterActive={false}
        selectedFilterLabel=""
        totalOrdersCount={2}
        onClearUserFilter={() => {}}
        onExportExcel={() => {}}
        canExport={true}
        newOrderAction={<button type="button">Novo Pedido</button>}
        stats={{
          total: 2,
          completed: 0,
          totalRevenue: 600,
          expectedRevenue: 600,
          averageOrderValue: 300,
          inProgress: 1,
          pending: 1,
          totalPending: 600,
          pendingPayments: 2,
          totalPaid: 0,
          topProducts: [{ name: 'Caderno artesanal', count: 2, revenue: 280 }],
        }}
        ledgerStats={{
          completedCount: 5,
          completedRevenue: 1500,
          totalPaid: 1500,
          averageTicket: 300,
        }}
        currentMonthStats={{
          revenue: 1500,
          completedCount: 5,
          avgTicket: 300,
          totalPaid: 1500,
        }}
        visibleCards={['overdue', 'delivery', 'revenue', 'toReceive', 'avgTicket', 'inProgress', 'weeklyChart', 'topProducts']}
        currentMonthName="Dezembro"
        statusChartData={[]}
        ordersPerWeek={[{ semana: '01/12', pedidos: 2 }]}
        deliveryAlertDays={3}
        orders={sampleOrders}
        onOrderClick={() => {}}
      />,
    );

    expect(html).toContain('Agenda de Entregas');
    expect(html).toContain('Pedido #2481 · Kit de boas-vindas artesanal');
    expect(html).toContain('Resumo financeiro');
    expect(html).toContain('Pedidos em produção');
    expect(html).toContain('Mais vendidos');
    expect(html).toContain('Caderno artesanal');
  });

  it('respects visibleCards when sections are hidden', () => {
    const html = renderToStaticMarkup(
      <BetaDashboardView
        greeting="Boa tarde"
        isFilterActive={false}
        selectedFilterLabel=""
        totalOrdersCount={0}
        onClearUserFilter={() => {}}
        onExportExcel={() => {}}
        canExport={false}
        newOrderAction={<button type="button">Novo Pedido</button>}
        stats={{
          total: 0,
          completed: 0,
          totalRevenue: 0,
          expectedRevenue: 0,
          averageOrderValue: 0,
          inProgress: 0,
          pending: 0,
          totalPending: 0,
          pendingPayments: 0,
          totalPaid: 0,
          topProducts: [],
        }}
        ledgerStats={{
          completedCount: 0,
          completedRevenue: 0,
          totalPaid: 0,
          averageTicket: 0,
        }}
        visibleCards={[]}
        currentMonthName="Dezembro"
        statusChartData={[]}
        ordersPerWeek={[]}
        deliveryAlertDays={3}
        orders={[]}
        onOrderClick={() => {}}
      />,
    );

    expect(html).not.toContain('Agenda de Entregas');
    expect(html).not.toContain('Resumo financeiro');
    expect(html).not.toContain('Pedidos em produção');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('renders compact mobile hero across Dev, Beta, and Production', () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br', search: '' } });
    const betaHtml = renderToStaticMarkup(
      <BetaDashboardView
        greeting="Boa noite"
        firstName="Ana"
        lastSignInTime={new Date().toISOString()}
        isFilterActive={false}
        selectedFilterLabel=""
        totalOrdersCount={0}
        onClearUserFilter={() => {}}
        onExportExcel={() => {}}
        canExport={false}
        newOrderAction={<button type="button">Novo Pedido</button>}
        stats={{
          total: 1,
          completed: 0,
          totalRevenue: 0,
          expectedRevenue: 0,
          averageOrderValue: 0,
          inProgress: 1,
          pending: 0,
          totalPending: 0,
          pendingPayments: 0,
          totalPaid: 0,
          topProducts: [],
        }}
        ledgerStats={{
          completedCount: 0,
          completedRevenue: 0,
          totalPaid: 0,
          averageTicket: 0,
        }}
        visibleCards={[]}
        currentMonthName="Dezembro"
        statusChartData={[]}
        ordersPerWeek={[]}
        deliveryAlertDays={3}
        orders={[]}
        onOrderClick={() => {}}
      />,
    );
    expect(betaHtml).toContain('Ateliê ativo');
    expect(betaHtml).toContain('Último acesso: hoje às');
    expect(betaHtml).toContain('Entregas hoje');

    vi.stubGlobal('window', { location: { hostname: 'luisices.com.br', search: '' } });
    const prodHtml = renderToStaticMarkup(
      <BetaDashboardView
        greeting="Boa noite"
        firstName="Ana"
        lastSignInTime={new Date().toISOString()}
        isFilterActive={false}
        selectedFilterLabel=""
        totalOrdersCount={0}
        onClearUserFilter={() => {}}
        onExportExcel={() => {}}
        canExport={false}
        newOrderAction={<button type="button">Novo Pedido</button>}
        stats={{
          total: 1,
          completed: 0,
          totalRevenue: 0,
          expectedRevenue: 0,
          averageOrderValue: 0,
          inProgress: 1,
          pending: 0,
          totalPending: 0,
          pendingPayments: 0,
          totalPaid: 0,
          topProducts: [],
        }}
        ledgerStats={{
          completedCount: 0,
          completedRevenue: 0,
          totalPaid: 0,
          averageTicket: 0,
        }}
        visibleCards={[]}
        currentMonthName="Dezembro"
        statusChartData={[]}
        ordersPerWeek={[]}
        deliveryAlertDays={3}
        orders={[]}
        onOrderClick={() => {}}
      />,
    );
    expect(prodHtml).toContain('Ateliê ativo');
    expect(prodHtml).toContain('Último acesso: hoje às');
  });
});
