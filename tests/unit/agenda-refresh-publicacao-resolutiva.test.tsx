// @vitest-environment jsdom
// Casos da matriz INV-PUB. Este arquivo começa no baseline abf7a818
// (PR #413 já integrado); as asserções de publicação abaixo devem
// reproduzir o P2 antes da mudança de implementação.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = { next: (snap: any) => void; err: (e: any) => void };
const listeners: Listener[] = [];

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  query: () => ({}),
  where: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  startAfter: () => ({}),
  getDocs: async () => ({ docs: [] }),
  onSnapshot: (_q: any, ...rest: any[]) => {
    const next = rest[rest.length - 2];
    const err = rest[rest.length - 1];
    listeners.push({ next, err });
    return () => {};
  },
}));
vi.mock('../../src/lib/firebase', () => ({ db: {} }));
const authState = vi.hoisted(() => ({
  user: { uid: 'employeeA', displayName: 'A', email: 'a@example.com' } as any,
  userProfile: { uid: 'employeeA', role: 'funcionario' } as any,
  loading: false,
}));
vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OrdersProvider, useOrders, type OrdersContextValue } from '../../src/contexts/OrdersContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = new Date(2026, 11, 22, 10, 0, 0).getTime();
const ERROR = 'falha de listener preservada';

function makeOrder(id: string) {
  const data = {
    customerName: `Cliente ${id}`,
    productName: 'Produto teste',
    createdAt: new Date(T0).toISOString(),
    status: 'pending',
    userId: 'ownerA',
    assignedTo: 'employeeA',
  };
  return { id, data: () => data };
}

function serverSnap(ids: string[] = []) {
  return {
    docs: ids.map(makeOrder),
    docChanges: () => [],
    metadata: { fromCache: false, hasPendingWrites: false },
  };
}

function cacheSnap(ids: string[] = []) {
  return { ...serverSnap(ids), metadata: { fromCache: true, hasPendingWrites: false } };
}

describe('INV-PUB — publicação degradada e julgamento terminal no OrdersContext', () => {
  let container: HTMLDivElement;
  let root: Root;
  let ctx: OrdersContextValue | null = null;
  function Capture() { ctx = useOrders(); return null; }
  const render = () => act(() => root.render(<OrdersProvider><Capture /></OrdersProvider>));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    listeners.length = 0;
    ctx = null;
    authState.user = { uid: 'employeeA', displayName: 'A', email: 'a@example.com' };
    authState.userProfile = { uid: 'employeeA', role: 'funcionario' };
    authState.loading = false;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  it('P2 #412: sem fallback, atribuídos respondem por último com pedido; a publicação degradada sobrevive ao erro primário', () => {
    render();
    expect(listeners).toHaveLength(5);

    act(() => { listeners[1].err({ code: 'unavailable', message: ERROR }); });
    act(() => { listeners[2].next(serverSnap()); });
    act(() => { listeners[3].next(serverSnap()); });
    act(() => { listeners[4].next(serverSnap(['assigned-order'])); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.allOrders.map((order) => order.id)).toContain('assigned-order');
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('publicação degradada vazia ainda marca P; uma entrega atribuída posterior na mesma geração pode exibir dados', () => {
    render();
    act(() => { listeners[1].err({ code: 'unavailable', message: ERROR }); });
    act(() => { listeners[2].next(serverSnap()); });
    act(() => { listeners[3].next(serverSnap()); });
    act(() => { listeners[4].next(serverSnap()); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.allOrders).toHaveLength(0);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(false);

    act(() => { listeners[3].next(serverSnap(['late-assigned-order'])); });
    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.allOrders.map((order) => order.id)).toContain('late-assigned-order');
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
  });

  it('snapshot final somente de cache reavalia erro atribuído anterior sem marcar P', () => {
    render();
    act(() => { listeners[3].err({ code: 'unavailable', message: ERROR }); });
    act(() => { listeners[4].next(cacheSnap()); });
    act(() => { listeners[1].next(cacheSnap(['cached-primary-order'])); });
    act(() => { listeners[2].next(cacheSnap()); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(false);
    expect(ctx!.allOrders.map((order) => order.id)).toContain('cached-primary-order');
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('erro comum primário como última resposta publica os pedidos atribuídos antes de julgar o erro', () => {
    render();
    act(() => { listeners[3].next(serverSnap(['assigned-order'])); });
    act(() => { listeners[4].next(serverSnap()); });
    act(() => { listeners[1].next(serverSnap()); });
    act(() => { listeners[2].err({ code: 'unavailable', message: ERROR }); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.allOrders.map((order) => order.id)).toContain('assigned-order');
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
  });

  it('erro comum atribuído como última resposta publica os primários antes de julgar o erro', () => {
    render();
    act(() => { listeners[1].next(serverSnap(['primary-order'])); });
    act(() => { listeners[2].next(serverSnap()); });
    act(() => { listeners[3].next(serverSnap()); });
    act(() => { listeners[4].err({ code: 'unavailable', message: ERROR }); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.allOrders.map((order) => order.id)).toContain('primary-order');
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
  });

  it('fallback pendente e gate aberto: erro atribuído pode terminalizar pela publicação degradada, com P e erro preservados', () => {
    render();
    act(() => { listeners[2].next(serverSnap(['primary-history-order'])); });
    act(() => { listeners[1].err({ code: 'failed-precondition', message: 'missing index' }); });
    expect(listeners).toHaveLength(6);
    act(() => { listeners[3].next(serverSnap(['assigned-order'])); });
    act(() => { listeners[4].err({ code: 'unavailable', message: ERROR }); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
    expect(ctx!.allOrders.map((order) => order.id)).toEqual(expect.arrayContaining(['primary-history-order', 'assigned-order']));
  });

  it('fallback falha com gate aberto após ambos os listeners primários terem respondido; publica dados sobreviventes antes do julgamento', () => {
    render();
    act(() => { listeners[2].next(serverSnap(['primary-order'])); });
    act(() => { listeners[1].err({ code: 'failed-precondition', message: 'missing index' }); });
    const fallback = listeners[5];
    act(() => { listeners[3].next(serverSnap(['assigned-order'])); });
    act(() => { listeners[4].next(serverSnap()); });
    expect(ctx!.ordersRefreshInFlight).toBe(true); // fallback ainda pode responder

    act(() => { fallback.err({ code: 'unavailable', message: ERROR }); });

    expect(ctx!.error).toBe(ERROR);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
    expect(ctx!.allOrders.map((order) => order.id)).toEqual(expect.arrayContaining(['primary-order', 'assigned-order']));
  });
});
