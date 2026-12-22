// @vitest-environment jsdom
// INV-3 / C3.6 (PR #411) — NÃO-regressão do Dashboard: o gate de
// exibição do erro (INV-1e) se aplica, mas a FIAÇÃO do retry do
// Dashboard segue via refreshOrders() (achado próprio, fora da rodada
// da Agenda — NÃO migra para forceRefreshOrders).
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ordersValue = vi.hoisted(() => ({ current: null as any }));
vi.mock('../../src/hooks/useFirebaseOrders', () => ({ useFirebaseOrders: () => ordersValue.current }));
vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'userA', displayName: 'A', email: 'a@example.com', metadata: {} },
    userProfile: { uid: 'userA', role: 'admin', permissions: {} },
    isAdmin: true,
    hasPermission: () => false,
  }),
}));
vi.mock('../../src/hooks/useUserSettings', () => ({ useUserSettings: () => ({ settings: {}, updateSettings: () => {} }) }));
vi.mock('../../src/hooks/useSalesLedger', () => ({
  getLedgerDateRangeQueryInput: () => ({}),
  useSalesLedger: () => ({
    stats: { totalPaid: 0, averageTicket: 0, completedRevenue: 0, completedCount: 0 },
    allSales: [], teamFilteredSales: [], loading: false,
  }),
}));
vi.mock('react-router', () => ({ Link: ({ children }: any) => <span>{children}</span> }));
vi.mock('../../src/services/firebaseOrderService', () => ({ firebaseOrderService: {} }));
vi.mock('../../src/services/firebaseUserService', () => ({
  firebaseUserService: { listUsers: async () => [] },
}));
vi.mock('../../src/services/orderTrackingService', () => ({
  orderTrackingService: { getCachedLink: () => null, fetchLink: async () => null },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../src/app/components/OrderCard', () => ({ OrderCard: () => null }));
vi.mock('../../src/app/components/OrderDetailsDialog', () => ({ OrderDetailsDialog: () => null }));
vi.mock('../../src/app/components/NewOrderDialog', () => ({ NewOrderDialog: () => null }));
vi.mock('../../src/app/components/orders/ImportOrdersDialog', () => ({ ImportOrdersDialog: () => null }));
vi.mock('../../src/app/components/dashboard/DashboardHeaderMetrics', () => ({ DashboardHeaderMetrics: () => null }));
vi.mock('../../src/app/components/dashboard/BetaDashboardView', () => ({ BetaDashboardView: () => null }));
vi.mock('../../src/app/components/dashboard/DashboardBulkBar', () => ({ DashboardBulkBar: () => null }));
vi.mock('../../src/app/components/OrderTable', () => ({ OrderTable: () => null }));
vi.mock('../../src/app/components/AdminTeamFilter', () => ({ AdminTeamFilter: () => null }));

import { Dashboard } from '../../src/app/pages/Dashboard';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('INV-3.8 (C3.6) — Dashboard: gate INV-1e com retry próprio via refreshOrders()', () => {
  let container: HTMLDivElement;
  let root: Root;
  const render = () => act(() => root.render(<Dashboard />));

  beforeEach(() => {
    ordersValue.current = {
      orders: [], loading: false, error: 'falha ao carregar',
      hasDisplayablePublishedOrders: false,
      refreshOrders: vi.fn(), forceRefreshOrders: vi.fn(() => true),
      isFilterActive: false, selectedFilterLabel: 'Todos (Tudo)',
      clearUserFilter: () => {}, teamMembers: [], selectedUserIds: [],
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });

  it('erro sem dados exibíveis ⇒ tela de erro do Dashboard, e o retry chama refreshOrders() (NÃO forceRefreshOrders)', () => {
    render();
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    const btn = Array.from(container.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Tentar Novamente')) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.refreshOrders).toHaveBeenCalledTimes(1);
    expect(ordersValue.current.forceRefreshOrders).not.toHaveBeenCalled();
  });

  it('erro COM dados exibíveis ⇒ tela de erro NÃO aparece (gate INV-1e)', () => {
    ordersValue.current = {
      ...ordersValue.current,
      hasDisplayablePublishedOrders: true,
      orders: [{ id: 'o1', customerName: 'Cliente', status: 'pending', price: 10, createdAt: '2026-12-20T10:00:00.000Z' }],
    };
    render();
    expect(container.textContent).not.toContain('Erro ao carregar pedidos');
  });

  it('PROBE-A (veto): lista do consumidor com 1 item vinda só de cache (¬P ⇒ hasDisplayablePublishedOrders=false) + erro resolutivo ⇒ tela de erro EXIBIDA com retry próprio', () => {
    ordersValue.current = {
      ...ordersValue.current,
      hasDisplayablePublishedOrders: false,
      orders: [{ id: 'o1', customerName: 'Cliente', status: 'pending', price: 10, createdAt: '2026-12-20T10:00:00.000Z' }],
    };
    render();
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    const btn = Array.from(container.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Tentar Novamente')) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.refreshOrders).toHaveBeenCalledTimes(1);
  });

  it('PROBE-C (veto): P ∧ lista publicada não-vazia (hasDisplayablePublishedOrders=true) + lista filtrada zerada pelo filtro de equipe (orders=[]) + erro de background ⇒ tela de erro NÃO exibida', () => {
    ordersValue.current = {
      ...ordersValue.current,
      hasDisplayablePublishedOrders: true,
      error: 'falha de background',
      orders: [],
    };
    render();
    expect(container.textContent).not.toContain('Erro ao carregar pedidos');
  });
});
