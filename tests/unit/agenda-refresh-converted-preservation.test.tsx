// @vitest-environment jsdom
// Correção do P1 da RODADA 2 do Codex no PR #411 — a classe do P1
// original (revalidação em background destruindo estado local montado)
// escapando pelo consumidor irmão: o efeito de CONVERTED do
// OrdersContext depende do reloadToken compartilhado e, ao reexecutar
// em qualquer refresh, limpava os ids e rebaixava o estado exposto
// para 'loading'. O portão fail-closed do modal de detalhes
// (OrderDetailsDialog:1384, predicado REAL
// shouldShowOrderWhatsAppNoticesFailClosed) rejeita 'loading' ⇒ a
// seção de Avisos de WhatsApp desmontava e o rascunho local dela
// (texto customizado digitado) era destruído — em refresh AUTOMÁTICO
// da guarda, em refresh MANUAL (forceRefreshOrders) e em
// refreshOrders() puro.
//
// Prova pelo caminho real: OrdersProvider REAL (Firestore/Auth
// mockados, padrão dos testes de contexto da agenda) + a seção REAL
// OrderWhatsAppNoticesSection montada sob um harness mínimo que
// reproduz o portão de OrderDetailsDialog:1384 com o predicado real
// importado (o OrderDetailsDialog completo é pesado demais para este
// harness — declarado conforme a tarefa). O rascunho é digitado na
// caixa real da seção e precisa sobreviver, com a seção montada, aos
// três gatilhos, inclusive DURANTE a recarga (getDocs suspenso).
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = { next: (snap: any) => void; err: (e: any) => void };
const listeners: Listener[] = [];
const getDocsControl = vi.hoisted(() => ({
  hang: false,
  failWith: null as any,
  convertedIds: [] as string[],
}));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  query: () => ({}),
  where: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  startAfter: () => ({}),
  getDocs: async () => {
    if (getDocsControl.hang) return new Promise(() => {});
    if (getDocsControl.failWith) throw getDocsControl.failWith;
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

const storageServiceMocks = vi.hoisted(() => ({
  uploadNoticeCustomImage: vi.fn(),
  uploadNoticeTemplateImage: vi.fn(),
  deleteNoticeTemplateImage: vi.fn(),
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: storageServiceMocks,
}));
const templateServiceMocks = vi.hoisted(() => ({
  listTemplates: vi.fn(),
  createTemplate: vi.fn(),
  deleteTemplate: vi.fn(),
}));
vi.mock('../../src/services/firebaseNoticeTemplateService', () => ({
  firebaseNoticeTemplateService: templateServiceMocks,
}));

import { OrdersProvider, useOrders, type OrdersContextValue } from '../../src/contexts/OrdersContext';
import { OrderWhatsAppNoticesSection } from '../../src/app/components/orders/OrderWhatsAppNoticesSection';
import { shouldShowOrderWhatsAppNoticesFailClosed } from '../../src/app/utils/whatsappNotices';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver =
  (globalThis as any).ResizeObserver ||
  class { observe() {} unobserve() {} disconnect() {} };
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
for (const name of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'] as const) {
  if (!(Element.prototype as any)[name]) (Element.prototype as any)[name] = () => {};
}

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

// Pedido manual exibido no modal (sem nenhum sinal de lojinha).
const modalOrder: any = {
  id: 'ord-1',
  userId: 'userA',
  orderNumber: '2026-0001',
  customerName: 'Mariana Silva',
  customerPhone: '11999998888',
  productName: 'Agenda Personalizada 2026',
  price: 135,
  deliveryDate: '2026-12-31',
  status: 'pending',
  payment: { status: 'pending', notes: null },
  notes: '',
};

const DRAFT = 'RASCUNHO CUSTOMIZADO DA OPERADORA — não perder no refresh';

describe('P1 rodada 2 (PR #411) — seção de Avisos sobrevive a refresh de mesmo escopo', () => {
  let container: HTMLDivElement;
  let root: Root;
  let ctx: OrdersContextValue | null = null;

  // Harness mínimo do portão de OrderDetailsDialog:1384: MESMA
  // condição, com o predicado REAL e os valores REAIS do contexto.
  function Gate() {
    const orders = useOrders();
    ctx = orders;
    return (
      <>
        {shouldShowOrderWhatsAppNoticesFailClosed(modalOrder, orders.convertedCatalogOrderIdsState, orders.convertedCatalogOrderIds) && (
          <OrderWhatsAppNoticesSection order={modalOrder} />
        )}
      </>
    );
  }
  const render = () => act(() => root.render(<OrdersProvider><Gate /></OrdersProvider>));
  const deliverPrimaries = (fromCache = false, docs: any[] = []) => {
    act(() => { listeners[1].next(snap(docs, fromCache)); });
    act(() => { listeners[2].next(snap([], fromCache)); });
  };
  const textarea = () => document.querySelector('#order-notice-message') as HTMLTextAreaElement | null;
  const flushMicro = async () => { await act(async () => {}); };

  /** Monta, resolve converted ('ready'), publica pedidos e digita o rascunho na caixa real. */
  const mountWithDraft = async () => {
    render();
    await flushMicro();
    expect(ctx!.convertedCatalogOrderIdsState).toBe('ready');
    deliverPrimaries(false, [orderDoc('ord-1')]);
    await flushMicro();
    expect(textarea(), 'seção de avisos montada').toBeTruthy();
    // Opt-in do texto (checkbox real) libera a caixa; digita o rascunho.
    const label = document.querySelector('label[for="order-notice-send-with-text"]')!;
    await act(async () => { label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flushMicro();
    expect(textarea()!.disabled).toBe(false);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(textarea(), DRAFT);
      textarea()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flushMicro();
    expect(textarea()!.value).toBe(DRAFT);
  };

  /** Sai da janela de coalescência da guarda (5s) sem envelhecer o snapshot. */
  const pastCoalesce = () => act(() => { vi.advanceTimersByTime(6_000); });
  const manualRefresh = () => {
    pastCoalesce();
    let granted: boolean | undefined;
    act(() => { granted = ctx!.forceRefreshOrders({ manual: true }); });
    expect(granted).toBe(true);
  };

  const expectSectionAndDraftIntact = () => {
    expect(ctx!.convertedCatalogOrderIdsState).toBe('ready');
    expect(textarea(), 'seção de avisos segue montada').toBeTruthy();
    expect(textarea()!.value).toBe(DRAFT);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    listeners.length = 0;
    ctx = null;
    getDocsControl.hang = false;
    getDocsControl.failWith = null;
    getDocsControl.convertedIds = ['conv-9'];
    authState.user = { uid: 'userA', displayName: 'A', email: 'a@example.com' };
    authState.userProfile = { uid: 'userA', role: 'admin' };
    authState.loading = false;
    templateServiceMocks.listTemplates.mockResolvedValue([]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true, blob: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    }) as any;
    try { sessionStorage.clear(); } catch {}
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  it('(b) refresh MANUAL (forceRefreshOrders manual): seção montada e rascunho intactos DURANTE a recarga suspensa e após resolver', async () => {
    await mountWithDraft();
    getDocsControl.hang = true; // a recarga de converted fica em voo
    manualRefresh();
    await flushMicro();
    // DURANTE a recarga: nada de 'loading' transitório nem desmontagem.
    expectSectionAndDraftIntact();
    // Resolve a tentativa de pedidos aberta pelo refresh manual
    // (entrega nos listeners NOVOS da reassunção: os dois últimos
    // registrados) — sem isso a guarda mantém a tentativa em voo e
    // coalesce o próximo manual.
    act(() => { listeners[listeners.length - 2].next(snap([orderDoc('ord-1')])); });
    act(() => { listeners[listeners.length - 1].next(snap([])); });
    // Resolve a recarga com um conjunto NOVO: troca pelo novo, sem
    // desmontar nem perder o rascunho.
    getDocsControl.hang = false;
    getDocsControl.convertedIds = ['conv-9', 'conv-10'];
    manualRefresh();
    await flushMicro();
    expect([...ctx!.convertedCatalogOrderIds].sort()).toEqual(['conv-10', 'conv-9']);
    expectSectionAndDraftIntact();
  });

  it('(a) refresh AUTOMÁTICO da guarda (tick com snapshot velho): seção montada e rascunho intactos durante a recarga', async () => {
    await mountWithDraft();
    getDocsControl.hang = true;
    // Snapshot publicado em T0; avança além do limiar de 120s e deixa o
    // tick de 60s da guarda disparar o forceRefreshOrders automático.
    act(() => { vi.advanceTimersByTime(181_000); });
    await flushMicro();
    expect(ctx!.ordersRefreshInFlight).toBe(true); // a guarda disparou de fato
    expectSectionAndDraftIntact();
  });

  it('(c) refreshOrders() puro: idem — seção montada e rascunho intactos durante a recarga', async () => {
    await mountWithDraft();
    getDocsControl.hang = true;
    act(() => { ctx!.refreshOrders(); });
    await flushMicro();
    expectSectionAndDraftIntact();
  });

  it('resolução em ERRO da recarga assume o estado final (fail-closed na resolução): seção desmonta e conjunto esvazia', async () => {
    await mountWithDraft();
    getDocsControl.failWith = { code: 'unavailable', message: 'falha na recarga' };
    manualRefresh();
    await flushMicro();
    expect(ctx!.convertedCatalogOrderIdsState).toBe('error');
    expect(ctx!.convertedCatalogOrderIds.size).toBe(0);
    expect(textarea()).toBeNull();
  });

  it('resolução DENIED da recarga assume o estado final: seção desmonta e conjunto esvazia', async () => {
    await mountWithDraft();
    getDocsControl.failWith = { code: 'permission-denied', message: 'insufficient permissions' };
    manualRefresh();
    await flushMicro();
    expect(ctx!.convertedCatalogOrderIdsState).toBe('denied');
    expect(ctx!.convertedCatalogOrderIds.size).toBe(0);
    expect(textarea()).toBeNull();
  });

  it('troca de escopo segue fail-closed integral: novo escopo sem carga resolvida ⇒ loading e seção fora', async () => {
    await mountWithDraft();
    getDocsControl.hang = true; // a carga do novo escopo nunca resolve
    authState.user = { uid: 'userB', displayName: 'B', email: 'b@example.com' };
    authState.userProfile = { uid: 'userB', role: 'admin' };
    render();
    await flushMicro();
    expect(ctx!.convertedCatalogOrderIdsState).toBe('loading');
    expect(ctx!.convertedCatalogOrderIds.size).toBe(0);
    expect(textarea()).toBeNull();
  });
});
