// @vitest-environment jsdom
// Correção do VETO da re-revisão do PR #411 — probes do revisor no
// OrdersContext REAL (Firestore/Auth mockados, listeners por índice:
// [0]=perfis, [1]=operacional, [2]=histórico):
//  PROBE-A: publish só de cache (degradado NÃO-resolutivo, ¬P) já
//    popula a lista publicada, mas hasDisplayablePublishedOrders
//    permanece false — erro resolutivo seguinte NÃO pode ser escondido
//    pelo gate das telas.
//  PROBE-B: converted 'ready' com ids + flicker de authLoading com
//    perfil CASADO ⇒ ids e state PRESERVADOS (nem vazio, nem 'loading').
//  PROBE-C: publish completo (P ligado, lista publicada não-vazia) +
//    filtro de equipe zerando a lista FILTRADA ⇒
//    hasDisplayablePublishedOrders permanece true e erro de background
//    é exposto no contexto sem derrubar o predicado do gate.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = { next: (snap: any) => void; err: (e: any) => void };
const listeners: Listener[] = [];
const getDocsControl = vi.hoisted(() => ({ hang: false, convertedIds: [] as string[] }));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  query: () => ({}),
  where: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  startAfter: () => ({}),
  getDocs: async () => {
    if (getDocsControl.hang) return new Promise(() => {});
    return {
      docs: getDocsControl.convertedIds.map((id) => ({ data: () => ({ convertedOrderId: id }) })),
    };
  },
  onSnapshot: (_q: any, ...rest: any[]) => {
    const next = rest[rest.length - 2];
    const err = rest[rest.length - 1];
    listeners.push({ next, err });
    return () => {};
  },
}));
vi.mock('../../src/lib/firebase', () => ({ db: {} }));
const authState = vi.hoisted(() => ({
  user: { uid: 'userA', displayName: 'A', email: 'a@example.com' } as any,
  userProfile: { uid: 'userA', role: 'admin' } as any,
  loading: false,
}));
vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OrdersProvider, useOrders, type OrdersContextValue } from '../../src/contexts/OrdersContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = new Date(2026, 11, 22, 10, 0, 0).getTime();
const snap = (docs: any[] = [], fromCache = false) => ({
  docs,
  docChanges: () => [],
  metadata: { fromCache, hasPendingWrites: false },
});
const orderDoc = (id: string, extra: Record<string, any> = {}) => ({
  id,
  data: () => ({
    orderNumber: 1, customerName: 'Cliente', productName: 'Convite', quantity: 1,
    price: 10, status: 'pending', createdAt: '2026-12-20T10:00:00.000Z',
    userId: 'userA', ...extra,
  }),
});

describe('VETO PR #411 — probes no OrdersContext', () => {
  let container: HTMLDivElement;
  let root: Root;
  let ctx: OrdersContextValue | null = null;
  function Cap() { ctx = useOrders(); return null; }
  const render = () => act(() => root.render(<OrdersProvider><Cap /></OrdersProvider>));
  const deliverPrimaries = (fromCache = false, docs: any[] = []) => {
    act(() => { listeners[1].next(snap(docs, fromCache)); });
    act(() => { listeners[2].next(snap([], fromCache)); });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    listeners.length = 0;
    ctx = null;
    getDocsControl.hang = false;
    getDocsControl.convertedIds = [];
    authState.user = { uid: 'userA', displayName: 'A', email: 'a@example.com' };
    authState.userProfile = { uid: 'userA', role: 'admin' };
    authState.loading = false;
    try { sessionStorage.clear(); } catch {}
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  it('PROBE-A (contexto): publish só-cache (¬P) popula a lista publicada, mas hasDisplayablePublishedOrders=false; erro resolutivo é exposto com o predicado ainda false', () => {
    render();
    // Publish degradado NÃO-resolutivo: só cache, sem confirmação de
    // servidor ⇒ ¬P, lastOrdersSnapshotAt=null, mas allOrders populado.
    deliverPrimaries(true, [orderDoc('o1')]);
    expect(ctx!.allOrders).toHaveLength(1);
    expect(ctx!.lastOrdersSnapshotAt).toBeNull();
    expect(ctx!.hasDisplayablePublishedOrders).toBe(false);
    // Erro resolutivo em seguida (os dois conjuntos já responderam por
    // entrega; os erros ligam as flags e o re-julgamento expõe o slot):
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op' }); });
    act(() => { listeners[2].err({ code: 'unavailable', message: 'falha hist' }); });
    expect(ctx!.error).toBe('falha op');
    // O predicado do gate continua false ⇒ as telas DEVEM mostrar a
    // tela de erro (a lista de 1 item vinda só de cache não esconde).
    expect(ctx!.hasDisplayablePublishedOrders).toBe(false);
  });

  it('PROBE-B: converted ready com ids + flicker de authLoading com perfil casado ⇒ ids e state PRESERVADOS', async () => {
    getDocsControl.convertedIds = ['x1', 'x2'];
    render();
    await act(async () => {});
    expect(ctx!.convertedCatalogOrderIdsState).toBe('ready');
    expect([...ctx!.convertedCatalogOrderIds].sort()).toEqual(['x1', 'x2']);
    // Flicker: authLoading false→true, perfil casado presente.
    authState.loading = true;
    render();
    expect(ctx!.convertedCatalogOrderIdsState).toBe('ready');
    expect([...ctx!.convertedCatalogOrderIds].sort()).toEqual(['x1', 'x2']);
  });

  it('PROBE-C (contexto): publish completo (P) com lista publicada não-vazia + filtro de equipe zerando a filtrada ⇒ hasDisplayablePublishedOrders=true, mesmo com erro de background exposto', () => {
    render();
    deliverPrimaries(false, [orderDoc('o1', { userId: 'userA', assignedTo: 'userA' })]);
    expect(ctx!.allOrders).toHaveLength(1);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
    // Filtro de equipe do admin para um uid SEM pedidos: a lista
    // filtrada do consumidor (orders) zera; a publicada não muda.
    act(() => { ctx!.setSelectedUserIds(['uid-sem-pedidos']); });
    expect(ctx!.isFilterActive).toBe(true);
    expect(ctx!.orders).toHaveLength(0);
    expect(ctx!.allOrders).toHaveLength(1);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
    // Erro de background (estado estacionário, escopo já resolvido):
    // exposto no contexto, mas o predicado do gate segue true ⇒ as
    // telas NÃO podem trocar a UI pela tela de erro.
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha de background' }); });
    act(() => { listeners[2].err({ code: 'unavailable', message: 'falha de background hist' }); });
    expect(ctx!.error).toBe('falha de background');
    expect(ctx!.orders).toHaveLength(0);
    expect(ctx!.hasDisplayablePublishedOrders).toBe(true);
  });
});
