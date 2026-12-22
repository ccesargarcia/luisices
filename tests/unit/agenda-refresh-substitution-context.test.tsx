// @vitest-environment jsdom
// Regressão do VETO da re-revisão (contexto real, Firestore mockado):
// o predicado de absorção da UI deve ser IDÊNTICO ao da guarda — evento
// de listener de conjunto já substituído é absorvido pela FONTE, nunca
// pelo código do erro. Antes da correção, a UI só absorvia
// 'failed-precondition'; um erro tardio 'unavailable'/'permission-denied'
// do primário substituído caía em setError e o WeeklyCalendar trocava a
// agenda inteira pela tela "Erro ao carregar pedidos", mesmo com o
// fallback saudável, a guarda íntegra e o timestamp recém-avançado.
// Absorve e amplia o probe do revisor
// (agenda-reviewer-probe-context.test.tsx, removido).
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
  // Assinatura variádica: os listeners de pedidos assinam com
  // { includeMetadataChanges: true } (INV-2, PR #411) — (q, options,
  // next, err); o de perfis segue (q, next, err).
  onSnapshot: (_q: any, ...rest: any[]) => {
    const next = rest[rest.length - 2];
    const err = rest[rest.length - 1];
    listeners.push({ next, err });
    return () => {};
  },
}));
vi.mock('../../src/lib/firebase', () => ({ db: {} }));
vi.mock('../../src/contexts/AuthContext', () => {
  const authValue = {
    user: { uid: 'admin1', displayName: 'Admin', email: 'a@example.com' },
    userProfile: { uid: 'admin1', role: 'admin' },
    loading: false,
  };
  return { useAuth: () => authValue };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OrdersProvider, useOrders, type OrdersContextValue } from '../../src/contexts/OrdersContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// INV-2: entrega vinda do servidor (fromCache===false) confirma o conjunto.
const emptySnap = { docs: [], docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };

describe('agendaRefresh — absorção na UI por fonte, não por código (contexto real)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let ctx: OrdersContextValue | null = null;
  function Cap() { ctx = useOrders(); return null; }

  beforeEach(() => {
    listeners.length = 0;
    ctx = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });

  // Monta o provider e entrega os dois primários: publish complete,
  // timestamp avançado, sem erro. listeners: [0]=userProfiles,
  // [1]=operacional, [2]=histórico.
  const mountAndDeliverPrimaries = () => {
    act(() => root.render(<OrdersProvider><Cap /></OrdersProvider>));
    expect(listeners.length).toBe(3);
    act(() => { listeners[1].next(emptySnap); });
    act(() => { listeners[2].next(emptySnap); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull();
  };

  // Operacional erra FP → fallback unificado assina ([3]) e entrega:
  // publish complete do substituto, guarda íntegra, sem tentativa em voo.
  const activateFallbackAndDeliver = () => {
    act(() => { listeners[1].err({ code: 'failed-precondition', message: 'missing index' }); });
    expect(listeners.length).toBe(4);
    act(() => { listeners[3].next(emptySnap); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull();
    return ctx!.lastOrdersSnapshotAt;
  };

  it.each([
    ['unavailable', 'network flap'],
    ['permission-denied', 'Missing or insufficient permissions.'],
  ])('erro tardio %s de primário substituído DEPOIS do publish complete do fallback é absorvido na UI: error segue null, guarda intacta', (code, message) => {
    mountAndDeliverPrimaries();
    const snapshotAtAfterFallback = activateFallbackAndDeliver();

    // Histórico (primário SUBSTITUÍDO) erra TARDE com código comum:
    // a guarda absorve (o conjunto é do fallback) — a UI também.
    act(() => { listeners[2].err({ code, message }); });

    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
    // Guarda segue íntegra: timestamp não moveu, sem tentativa em voo.
    expect(ctx!.lastOrdersSnapshotAt).toBe(snapshotAtAfterFallback);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('erro tardio unavailable de primário substituído ANTES do 1º publish do fallback também é absorvido — e o publish do fallback completa limpo', () => {
    mountAndDeliverPrimaries();

    // Operacional erra FP → fallback assina, mas ainda NÃO entregou
    // (conjunto primary em 'substituting').
    act(() => { listeners[1].err({ code: 'failed-precondition', message: 'missing index' }); });
    expect(listeners.length).toBe(4);

    // O outro primário (já substituído) erra no meio da substituição.
    act(() => { listeners[2].err({ code: 'unavailable', message: 'network flap' }); });
    expect(ctx!.error).toBeNull();

    // A entrega do substituto decide o desfecho: complete, sem erro.
    act(() => { listeners[3].next(emptySnap); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull();
  });

  it('entrega tardia de primário substituído NÃO move os dados: só o fallback move o conjunto', () => {
    mountAndDeliverPrimaries();
    activateFallbackAndDeliver();
    expect(ctx!.allOrders).toHaveLength(0);

    // Histórico substituído entrega TARDE um snapshot com um pedido:
    // recordDelivery da guarda ignora 'primary' pós-substituição, então
    // a fiação também absorve — os dados exibidos seguem os do fallback.
    const lateSnap = {
      docs: [{
        id: 'late1',
        data: () => ({
          orderNumber: 999,
          customerName: 'Tardio',
          productName: 'Convite',
          quantity: 1,
          price: 10,
          status: 'completed',
          createdAt: '2026-12-20T10:00:00.000Z',
        }),
      }],
      docChanges: () => [],
      metadata: { fromCache: false, hasPendingWrites: false },
    };
    act(() => { listeners[2].next(lateSnap); });

    expect(ctx!.allOrders).toHaveLength(0);
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
  });
});
