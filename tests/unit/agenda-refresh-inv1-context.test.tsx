// @vitest-environment jsdom
// INV-1 (PR #411) — OrdersContext: abertura invisível, loading por
// escopo (P/R), atomicidade de escopo integral com gate derivado, erro
// resolutivo / erro armazenado, timeout com dono (M-T2) e ramo de
// identidade. Mapeamento teste→cláusula no título de cada teste.
// Firestore e Auth mockados; listeners capturados por índice de
// subscrição: [0]=perfis, [1]=operacional, [2]=histórico (montagem).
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
const orderDoc = (id: string, name = 'Cliente') => ({
  id,
  data: () => ({
    orderNumber: 1, customerName: name, productName: 'Convite', quantity: 1,
    price: 10, status: 'pending', createdAt: '2026-12-20T10:00:00.000Z',
  }),
});

describe('INV-1 — OrdersContext (PR #411)', () => {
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
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  it('INV-1.1 (INV-1a): abertura da geração é invisível — montagem expõe loading sem erro; refreshOrders puro não limpa erro nem reabre loading após R', () => {
    render();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.error).toBeNull();
    // Erro resolutivo encerra o loading e expõe o erro.
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op' }); });
    act(() => { listeners[2].err({ code: 'unavailable', message: 'falha hist' }); });
    expect(ctx!.loading).toBe(false);
    expect(ctx!.error).toBe('falha op');
    // refreshOrders puro abre geração nova: NENHUM valor exposto muda.
    act(() => { ctx!.refreshOrders(); });
    expect(ctx!.error).toBe('falha op');
    expect(ctx!.loading).toBe(false);
  });

  it('INV-1.2 (INV-1b): após R, loading nunca volta a true no escopo — nem em reassunção manual em voo', () => {
    render();
    deliverPrimaries();
    expect(ctx!.loading).toBe(false);
    vi.setSystemTime(T0 + 10_000);
    let granted: boolean | undefined;
    act(() => { granted = ctx!.forceRefreshOrders({ manual: true }); });
    expect(granted).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    expect(ctx!.loading).toBe(false);
  });

  it('INV-1.3 (INV-1b + C2.5): publish degradado NÃO-resolutivo (só cache, sem confirmação) NÃO encerra o loading nem avança o timestamp', () => {
    render();
    deliverPrimaries(true);
    expect(ctx!.loading).toBe(true);
    expect(ctx!.lastOrdersSnapshotAt).toBeNull();
    expect(ctx!.ordersRefreshInFlight).toBe(true);
  });

  it('INV-1.4 (INV-1b): publish completo (servidor) encerra o loading e avança o timestamp', () => {
    render();
    deliverPrimaries(false);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull();
    expect(ctx!.error).toBeNull();
  });

  it('INV-1.5 (INV-1d/ item 6): erro NÃO-resolutivo sozinho não expõe error nem encerra o loading', () => {
    render();
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op' }); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
  });

  it('INV-1.6 (INV-2-A(c) no contexto): erro RESOLUTIVO expõe o erro armazenado e encerra loading/tentativa sem publish precedente', () => {
    render();
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op' }); });
    act(() => { listeners[2].err({ code: 'unavailable', message: 'falha hist' }); });
    expect(ctx!.error).toBe('falha op'); // first-wins do slot
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).toBeNull();
  });

  it('INV-1.7 (INV-1d): só publish complete limpa o error — refresh manual com entrega do servidor limpa', () => {
    render();
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op' }); });
    act(() => { listeners[2].err({ code: 'unavailable', message: 'falha hist' }); });
    expect(ctx!.error).toBe('falha op');
    vi.setSystemTime(T0 + 10_000);
    const base = listeners.length;
    act(() => { ctx!.forceRefreshOrders({ manual: true }); });
    // Novos listeners de pedidos: os 2 últimos (perfis ressubscreve antes).
    const op = listeners[listeners.length - 2];
    const hist = listeners[listeners.length - 1];
    expect(listeners.length).toBeGreaterThan(base);
    act(() => { op.next(snap([], false)); });
    act(() => { hist.next(snap([], false)); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull();
  });

  it('INV-1.8 (INV-1d2): publish degradado-resolutivo preserva/substitui o error pela mensagem do desfecho e não avança o timestamp', () => {
    render();
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op' }); });
    // Histórico entrega do servidor: publish roda, primary em erro.
    act(() => { listeners[2].next(snap([], false)); });
    expect(ctx!.error).toBe('falha op');
    expect(ctx!.loading).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).toBeNull();
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('INV-1.9 (M-T2/T1): timeout do timer do efeito com ¬P∧¬R encerra o loading e expõe erro de tempo-limite', () => {
    render();
    expect(ctx!.loading).toBe(true);
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.loading).toBe(false);
    expect(ctx!.error).toMatch(/tempo limite/i);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('INV-1.10 (M-T2, P ligado): timeout de reassunção com publish prévio é silencioso — sem erro, dados intactos', () => {
    render();
    deliverPrimaries(false, [orderDoc('o1')]);
    expect(ctx!.allOrders).toHaveLength(1);
    vi.setSystemTime(T0 + 10_000);
    act(() => { ctx!.forceRefreshOrders({ manual: true }); });
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.error).toBeNull();
    expect(ctx!.allOrders).toHaveLength(1);
  });

  it('INV-1.11 (M-T2/T2): forceRefreshOrders resolve a tentativa expirada NESTE tick (Desfecho A) e NÃO abre outra', () => {
    render();
    const genListeners = listeners.length;
    // Relógio anda 31s SEM o timer do efeito disparar (fake timers parados).
    vi.setSystemTime(T0 + 31_000);
    let result: boolean | undefined;
    act(() => { result = ctx!.forceRefreshOrders(); });
    expect(result).toBe(false); // gatilho consumido pelo Desfecho A
    expect(listeners.length).toBe(genListeners); // nenhuma reassunção nova
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.error).toMatch(/tempo limite/i);
  });

  it('INV-1.12 (INV-1c): troca de escopo NÃO expõe pedidos do escopo anterior em nenhum render intermediário', () => {
    render();
    deliverPrimaries(false, [orderDoc('oA', 'DoEscopoA')]);
    expect(ctx!.allOrders).toHaveLength(1);
    authState.user = { uid: 'userB', displayName: 'B', email: 'b@example.com' };
    authState.userProfile = { uid: 'userB', role: 'admin' };
    render();
    // Efeito do novo escopo já assinou, mas nada entregou: gate derivado.
    expect(ctx!.allOrders).toHaveLength(0);
    expect(ctx!.orders).toHaveLength(0);
    expect(ctx!.activeOrders).toHaveLength(0);
    expect(ctx!.archivedOrders).toHaveLength(0);
  });

  it('INV-1.13 (INV-1c): teamMembers ⇒ [] e unassignedCount ⇒ 0 sob escopo divergente (ambos os carimbos)', () => {
    render();
    // Perfis entregam um membro; pedidos entregam um sem responsável.
    act(() => { listeners[0].next({ docs: [{ id: 'userA', data: () => ({ displayName: 'A', email: 'a@example.com', role: 'admin' }) }] }); });
    deliverPrimaries(false, [orderDoc('oA')]);
    expect(ctx!.teamMembers.length).toBeGreaterThan(0);
    expect(ctx!.unassignedCount).toBe(1);
    authState.user = { uid: 'userB', displayName: 'B', email: 'b@example.com' };
    authState.userProfile = { uid: 'userB', role: 'admin' };
    render();
    expect(ctx!.teamMembers).toEqual([]);
    expect(ctx!.unassignedCount).toBe(0);
    expect(ctx!.selectedFilterLabel).toBe('Todos (Tudo)');
  });

  it('INV-1.14 (INV-1c): convertedCatalogOrderIds/State com carimbo divergente ⇒ conjunto vazio e loading', async () => {
    getDocsControl.convertedIds = ['x1'];
    render();
    await act(async () => {});
    expect(ctx!.convertedCatalogOrderIdsState).toBe('ready');
    expect(ctx!.convertedCatalogOrderIds.has('x1')).toBe(true);
    getDocsControl.hang = true; // a carga do novo escopo nunca resolve
    authState.user = { uid: 'userB', displayName: 'B', email: 'b@example.com' };
    authState.userProfile = { uid: 'userB', role: 'admin' };
    render();
    expect(ctx!.convertedCatalogOrderIds.size).toBe(0);
    expect(ctx!.convertedCatalogOrderIdsState).toBe('loading');
  });

  it('INV-1.15 (item 10, ramo (g)): perfil DESCASADO (uid≠) limpa dados/loading/error como "sem perfil do escopo"', () => {
    render();
    deliverPrimaries(false, [orderDoc('oA')]);
    expect(ctx!.allOrders).toHaveLength(1);
    authState.userProfile = { uid: 'outroUid', role: 'admin' };
    render();
    expect(ctx!.allOrders).toHaveLength(0);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.error).toBeNull();
  });

  it('INV-1.16 (item 10): authLoading isolado com perfil CASADO presente NÃO limpa (flicker preservado)', () => {
    render();
    deliverPrimaries(false, [orderDoc('oA')]);
    expect(ctx!.allOrders).toHaveLength(1);
    authState.loading = true;
    render();
    expect(ctx!.allOrders).toHaveLength(1);
    expect(ctx!.loading).toBe(false);
    authState.loading = false;
    render();
    expect(ctx!.allOrders).toHaveLength(1);
  });

  it('INV-1.17 (d4 + slot item 8): erro do substituto fica ARMAZENADO até o último conjunto responder; slot primary é descartado na substituição', () => {
    render();
    // Primário comum erra primeiro: ocupa o slot, sem exposição.
    act(() => { listeners[1].err({ code: 'unavailable', message: 'falha op comum' }); });
    expect(ctx!.error).toBeNull();
    // Histórico erra FP: ativa o fallback e DESCARTA o slot 'primary'.
    act(() => { listeners[2].err({ code: 'failed-precondition', message: 'missing index' }); });
    const fallback = listeners[listeners.length - 1];
    // Substituto entrega do servidor: publish COMPLETO — o erro
    // armazenado do primário substituído nunca é exposto.
    act(() => { fallback.next(snap([], false)); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull();
  });

  it('INV-1.18 (d4 + T-D4.7): erro do substituto com o conjunto assigned pendente NÃO é terminal; quando assigned responde, o re-julgamento expõe o slot (first-wins = fallback)', () => {
    // Papel funcionario: existe o conjunto assigned.
    authState.userProfile = { uid: 'userA', role: 'funcionario' };
    render();
    // Listeners: [0]=perfis, [1]=op, [2]=hist, [3]=assignedOp, [4]=assignedHist.
    // Operacional FP ativa o fallback ([5]); assigned ainda não respondeu.
    act(() => { listeners[1].err({ code: 'failed-precondition', message: 'missing index' }); });
    const fallback = listeners[listeners.length - 1];
    // Substituto erra: primary selado em erro, slot 'fallback'; assigned
    // pendente ⇒ NÃO resolutivo, sem exposição, tentativa viva, e as
    // flags de loaded NÃO são marcadas pelo erro do substituto (d4).
    act(() => { fallback.err({ code: 'unavailable', message: 'falha do substituto' }); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    // Assigned responde com erros nos dois listeners: cada callback
    // re-julga; no segundo, todos os conjuntos responderam ⇒ resolutivo
    // com a mensagem do ocupante do slot (fallback, first-wins).
    act(() => { listeners[3].err({ code: 'unavailable', message: 'falha assigned op' }); });
    expect(ctx!.error).toBeNull();
    act(() => { listeners[4].err({ code: 'unavailable', message: 'falha assigned hist' }); });
    expect(ctx!.error).toBe('falha do substituto');
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });
});
