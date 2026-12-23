// @vitest-environment jsdom
// Reprodução do P2 do Codex no PR #412 — "Re-evaluate stored fallback
// errors after assigned snapshots" (src/contexts/OrdersContext.tsx):
//
// Para um `funcionario`, se a query primária ativa o fallback unificado
// e o fallback ERRA antes de os listeners de atribuídos retornarem
// snapshots com sucesso, o erro armazenado nunca é resolvido quando
// esses snapshots chegam:
//   - os callbacks de snapshot de atribuídos só chamam publishAssigned();
//   - publishAssigned() só chama publish();
//   - publish() retorna cedo porque o erro do fallback deliberadamente
//     NÃO liga operationalLoaded/historicalLoaded (d4);
//   - nenhum dos dois caminhos chama judgeResolutiveError().
// Consequência: mesmo depois de TODA query ativa ter respondido, o
// loading inicial e ordersRefreshInFlight persistem até o timeout de
// 30s, que substitui a falha real por um erro genérico de timeout.
//
// Contraste com INV-1.18 (agenda-refresh-inv1-context.test.tsx): lá os
// atribuídos respondem com ERRO — e handleQueryError re-julga. Aqui eles
// respondem com SUCESSO (snapshot), caminho que não re-julga.
//
// Harness idêntico ao de agenda-refresh-inv1-context.test.tsx
// (Firestore/Auth mockados, fake timers). Listeners por índice de
// subscrição (funcionario): [0]=perfis, [1]=operacional primário,
// [2]=histórico primário, [3]=atribuídos operacional,
// [4]=atribuídos histórico, [5]=fallback unificado (assinado no FP).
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
  user: { uid: 'userA', displayName: 'A', email: 'a@example.com' } as any,
  userProfile: { uid: 'userA', role: 'funcionario' } as any,
  loading: false,
}));
vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OrdersProvider, useOrders, type OrdersContextValue } from '../../src/contexts/OrdersContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = new Date(2026, 11, 22, 10, 0, 0).getTime();
// INV-2: entrega vinda do servidor (fromCache===false) confirma o conjunto.
const serverSnap = { docs: [], docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };

const FALLBACK_ERROR_MESSAGE = 'falha real do fallback unificado (repro P2 #412)';

describe('P2 #412 — erro resolutivo armazenado após entrega de atribuídos (funcionario)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let ctx: OrdersContextValue | null = null;
  function Cap() { ctx = useOrders(); return null; }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    listeners.length = 0;
    ctx = null;
    authState.user = { uid: 'userA', displayName: 'A', email: 'a@example.com' };
    authState.userProfile = { uid: 'userA', role: 'funcionario' };
    authState.loading = false;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  it('fallback erra ANTES de os atribuídos responderem; quando eles entregam snapshots com sucesso, o erro armazenado é julgado sem esperar o timeout de 30s', () => {
    act(() => root.render(<OrdersProvider><Cap /></OrdersProvider>));
    // [0]=perfis, [1]=op, [2]=hist, [3]=assignedOp, [4]=assignedHist.
    expect(listeners.length).toBe(5);
    expect(ctx!.loading).toBe(true);

    // 1) Primário erra failed-precondition → ativa o fallback unificado ([5]).
    act(() => { listeners[1].err({ code: 'failed-precondition', message: 'missing index' }); });
    expect(listeners.length).toBe(6);
    const fallback = listeners[5];

    // 2) O fallback ERRA (erro real identificável) ANTES de qualquer
    //    resposta dos atribuídos. Neste instante o erro NÃO é
    //    resolutivo (assigned pendente): fica armazenado, sem exposição,
    //    loading e tentativa vivos — este trecho PASSA hoje e ancora o
    //    cenário (a falha abaixo é do mecanismo, não do harness).
    act(() => { fallback.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);

    // 3) Os listeners de atribuídos entregam snapshots com sucesso
    //    (do servidor). Agora TODA query ativa já respondeu: fallback
    //    respondeu com erro (fallbackResponded) e assigned respondeu
    //    com entrega (assignedLoaded após os dois listeners).
    act(() => { listeners[3].next(serverSnap); });
    act(() => { listeners[4].next(serverSnap); });

    // (a) O erro armazenado é julgado/resolvido SEM esperar o timeout.
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    // (b) O loading inicial é liberado.
    expect(ctx!.loading).toBe(false);
    // (c) O controle de refresh volta a ficar habilitado: a tentativa
    //     resolveu (recordResolutiveError via julgamento).
    expect(ctx!.ordersRefreshInFlight).toBe(false);

    // (d) Nem mesmo depois de o relógio passar dos 30s o erro exibido
    //     pode virar o genérico de timeout: a tentativa já resolveu
    //     pelo erro real, e o timeout não é mais dono do desfecho.
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.error).not.toMatch(/tempo limite/i);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });
});

// Suíte de regressões da classe (SPEC §3.4 itens 2–8 + condições 1–2 do
// revisor). Mesmo harness do cenário do Codex acima. Índices numa
// geração de funcionario: [base+0]=perfis, [base+1]=op primário,
// [base+2]=hist primário, [base+3]=atribuídos op, [base+4]=atribuídos
// hist; o fallback é sempre o listener appended no FP daquela geração.
describe('P2 #412 — suíte de regressões da classe (SPEC §3.4 + condições do revisor)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let ctx: OrdersContextValue | null = null;
  function Cap() { ctx = useOrders(); return null; }
  const render = () => act(() => root.render(<OrdersProvider><Cap /></OrdersProvider>));
  // Primário operacional erra FP na geração de base `base` ⇒ fallback
  // appended; devolve o listener do fallback.
  const activateFallback = (base: number) => {
    act(() => { listeners[base + 1].err({ code: 'failed-precondition', message: 'missing index' }); });
    return listeners[listeners.length - 1];
  };
  const deliverAssigned = (base: number) => {
    act(() => { listeners[base + 3].next(serverSnap); });
    act(() => { listeners[base + 4].next(serverSnap); });
  };
  // Geração completa que termina em erro resolutivo do fallback
  // (atribuídos entregam → FP → fallback erra): falha contada 1×.
  const runResolutiveFallbackGen = (base: number) => {
    deliverAssigned(base);
    const fb = activateFallback(base);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    listeners.length = 0;
    ctx = null;
    authState.user = { uid: 'userA', displayName: 'A', email: 'a@example.com' };
    authState.userProfile = { uid: 'userA', role: 'funcionario' };
    authState.loading = false;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  it('§3.4(2) ordem inversa — atribuídos ANTES do erro do fallback: erro julgado na chegada do erro, sem esperar atribuídos nem publish', () => {
    render();
    expect(listeners.length).toBe(5);
    deliverAssigned(0);
    // Sem slot e com primários pendentes: nada exposto, tentativa viva.
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    const fb = activateFallback(0);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    // Completude prévia ⇒ o próprio callback de erro do fallback julga.
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('§3.4(3) fallback erra com atribuídos já entregues — falha contada exatamente 1× por geração (teto de 3 só fecha na 3ª geração)', () => {
    render();
    runResolutiveFallbackGen(0); // geração 1 ⇒ contador = 1
    // Geração 2 (manual ignora o teto, mas não a coalescência de 5s).
    vi.setSystemTime(T0 + 10_000);
    let base = listeners.length;
    let granted: boolean | undefined;
    act(() => { granted = ctx!.forceRefreshOrders({ manual: true }); });
    expect(granted).toBe(true);
    runResolutiveFallbackGen(base); // geração 2 ⇒ contador = 2
    // Automático com contador=2 (< 3) e snapshot nulo ⇒ concedido.
    // Se cada geração contasse 2×, o contador já seria 4 e bloquearia.
    vi.setSystemTime(T0 + 20_000);
    base = listeners.length;
    act(() => { granted = ctx!.forceRefreshOrders(); });
    expect(granted).toBe(true);
    runResolutiveFallbackGen(base); // geração 3 ⇒ contador = 3
    // Automático com contador=3 ⇒ teto fechado. Se nada contasse,
    // abriria — logo, cada geração contou exatamente 1×.
    vi.setSystemTime(T0 + 30_000);
    const before = listeners.length;
    act(() => { granted = ctx!.forceRefreshOrders(); });
    expect(granted).toBe(false);
    expect(listeners.length).toBe(before);
  });

  it('§3.4(4) erro de atribuído com fallback ok — publish complete primeiro; erro tardio de atribuído é exposto em estado estacionário, sem reabrir loading nem tentativa', () => {
    render();
    deliverAssigned(0);
    const fb = activateFallback(0);
    act(() => { fb.next(serverSnap); }); // fallback entrega do servidor ⇒ publish complete
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    const snapshotAt = ctx!.lastOrdersSnapshotAt;
    expect(snapshotAt).not.toBeNull();
    // Erro de background de atribuído, já com a tentativa resolvida:
    // exposto pelo ramo de estado estacionário do julgamento.
    act(() => { listeners[4].err({ code: 'unavailable', message: 'falha assigned hist tardia' }); });
    expect(ctx!.error).toBe('falha assigned hist tardia');
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).toBe(snapshotAt);
  });

  it('§3.4(5) publish bloqueado × desbloqueado no momento da entrega que completa', () => {
    render();
    // (bloqueado) fallback erra (gate de publish fechado, d4) e quem
    // completa é a entrega de atribuídos: o julgamento — não o
    // publish — expõe o slot.
    const fb = activateFallback(0);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    deliverAssigned(0);
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('§3.4(5b) publish desbloqueado — slot de atribuído exposto uma única vez pelo publish degradado-resolutivo quando o fallback entrega', () => {
    render();
    // Atribuído op erra primeiro: ocupa o slot, sem exposição.
    act(() => { listeners[3].err({ code: 'unavailable', message: 'falha assigned op' }); });
    expect(ctx!.error).toBeNull();
    const fb = activateFallback(0); // substituição preserva o slot 'assigned'
    // Atribuído hist entrega durante a substituição: julgamento inerte
    // (fallback não respondeu) e publish bloqueado (flags dos primários).
    act(() => { listeners[4].next(serverSnap); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    // Fallback entrega do servidor: publish roda desbloqueado e o ramo
    // degradado-resolutivo expõe o slot 'assigned' uma única vez.
    act(() => { fb.next(serverSnap); });
    expect(ctx!.error).toBe('falha assigned op');
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).toBeNull(); // degradado não avança frescor
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.error).toBe('falha assigned op'); // timeout não sobrescreve
  });

  it('§3.4(6) atribuídos entregam durante substituição pendente — sem exposição prematura; fallback entrega depois e fecha complete sem erro', () => {
    render();
    const fb = activateFallback(0); // fallback assinado, ainda sem responder
    deliverAssigned(0); // julgamento em publishAssigned retorna falso (substituição pendente)
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    act(() => { fb.next(serverSnap); });
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    expect(ctx!.lastOrdersSnapshotAt).not.toBeNull(); // complete
  });

  it('§3.4(7) geração morta não ressuscita erro — entrega tardia de atribuídos da geração supersedida é descartada', () => {
    render();
    const fb = activateFallback(0);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    expect(ctx!.error).toBeNull(); // armazenado na geração 1, assigned pendente
    // Troca de escopo/geração: o slot da geração 1 morre com a closure.
    authState.user = { uid: 'userB', displayName: 'B', email: 'b@example.com' };
    authState.userProfile = { uid: 'userB', role: 'funcionario' };
    render();
    expect(ctx!.error).toBeNull();
    expect(ctx!.loading).toBe(true); // geração 2 sem resolução
    // Entregas tardias dos listeners de atribuídos da geração MORTA.
    act(() => { listeners[3].next(serverSnap); });
    act(() => { listeners[4].next(serverSnap); });
    expect(ctx!.error).toBeNull(); // o erro da geração 1 nunca é exposto
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
  });

  it('§3.4(8) timeout continua dono quando nada completa — fallback erra, atribuídos nunca respondem: genérico aos 30s, 1 falha', () => {
    render();
    const fb = activateFallback(0);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    act(() => { vi.advanceTimersByTime(29_000); });
    expect(ctx!.error).toBeNull(); // nada exposto antes dos 30s
    expect(ctx!.loading).toBe(true);
    expect(ctx!.ordersRefreshInFlight).toBe(true);
    act(() => { vi.advanceTimersByTime(2_000); }); // cruza os 30s
    expect(ctx!.error).toMatch(/tempo limite/i);
    expect(ctx!.error).not.toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('revisor(1) entrega PARCIAL de atribuídos após o erro do fallback — estado intermediário pinado; só a segunda entrega resolve', () => {
    render();
    const fb = activateFallback(0);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    // Só UM dos dois listeners de atribuídos entrega.
    act(() => { listeners[3].next(serverSnap); });
    expect(ctx!.error).toBeNull(); // sem exposição
    expect(ctx!.loading).toBe(true); // loading persiste
    expect(ctx!.ordersRefreshInFlight).toBe(true); // tentativa em voo persiste
    // A segunda entrega completa o conjunto ⇒ resolve com o erro real.
    act(() => { listeners[4].next(serverSnap); });
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
  });

  it('revisor(2) atribuídos tardios PÓS-timeout — timeout resolve com o genérico (1×); entregas tardias na mesma geração expõem o erro REAL sem recontar', () => {
    render();
    const fb = activateFallback(0);
    act(() => { fb.err({ code: 'unavailable', message: FALLBACK_ERROR_MESSAGE }); });
    // Atribuídos nunca respondem ⇒ timeout de 30s resolve com o genérico.
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(ctx!.error).toMatch(/tempo limite/i);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    // Entrega parcial tardia: ainda incompleto ⇒ genérico permanece.
    act(() => { listeners[3].next(serverSnap); });
    expect(ctx!.error).toMatch(/tempo limite/i);
    // Segunda entrega tardia completa o conjunto na MESMA geração: o
    // julgamento em estado estacionário expõe o erro REAL sobre o
    // genérico, sem recordResolutiveError (tentativa já resolvida).
    act(() => { listeners[4].next(serverSnap); });
    expect(ctx!.error).toBe(FALLBACK_ERROR_MESSAGE);
    expect(ctx!.loading).toBe(false);
    expect(ctx!.ordersRefreshInFlight).toBe(false);
    // Contagem permanece 1 (a do timeout): uma geração resolutiva a
    // mais leva o contador a 2 (< 3) e o automático ainda é concedido.
    // Se a entrega tardia recontasse, o contador seria 3 e bloquearia.
    vi.setSystemTime(T0 + 41_000);
    let base = listeners.length;
    let granted: boolean | undefined;
    act(() => { granted = ctx!.forceRefreshOrders({ manual: true }); });
    expect(granted).toBe(true);
    runResolutiveFallbackGen(base);
    vi.setSystemTime(T0 + 51_000);
    act(() => { granted = ctx!.forceRefreshOrders(); });
    expect(granted).toBe(true);
  });
});
