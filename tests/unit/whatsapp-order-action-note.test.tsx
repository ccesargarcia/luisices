// @vitest-environment jsdom
// Regressão rodada 3 (bloqueio B): o botão de ação do pedido nas três
// superfícies (OrderCard, OrderTable, WeeklyCalendar) NÃO é só um botão
// de telefone: quando a ação configurada é `illustrated_note`, o MESMO
// botão abre a Nota Ilustrada — que não precisa de telefone. A guarda da
// rodada 2 (só renderizar com telefone normalizado não-vazio) escondeu
// esse caminho para pedidos sem telefone. Matriz por superfície:
// {ação=whatsapp, ação=illustrated_note} × {telefone válido, telefone
// ausente/não-string} — visibilidade do botão e destino do clique.
// Rodada Codex (PR #436): a exceção sem-telefone NÃO vale para permuta
// (isExchange) — o ramo da Nota exclui permuta no onClick, então sem
// telefone o clique seria no-op. Células extras por superfície:
// {permuta × illustrated_note × sem telefone → botão AUSENTE},
// {permuta × illustrated_note × telefone válido → presente, clique abre
// WhatsApp}, {permuta × whatsapp × telefone válido → presente}.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const settingsState = vi.hoisted(() => ({ current: {} as any }));
const ordersState = vi.hoisted(() => ({ current: null as any }));

vi.mock('../../src/hooks/useUserSettings', () => ({
  useUserSettings: () => ({ settings: settingsState.current }),
}));
vi.mock('../../src/hooks/useHideFinancialValues', () => ({
  useHideFinancialValues: () => ({
    hideValues: false,
    toggleHideValues: () => {},
    maskCurrency: (v: unknown) => String(v),
  }),
}));
vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'user-1', displayName: 'Dona', email: 'dona@example.com' },
    isAdmin: true,
    hasPermission: () => true,
  }),
}));
vi.mock('../../src/hooks/useFirebaseOrders', () => ({
  useFirebaseOrders: () => ordersState.current,
}));
vi.mock('../../src/services/orderTrackingService', () => ({
  orderTrackingService: { createLink: vi.fn(), getLinkForOrder: vi.fn(async () => null) },
}));
vi.mock('../../src/services/firebaseOrderService', () => ({
  firebaseOrderService: { updateOrderStatus: vi.fn(), deleteOrder: vi.fn() },
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(() => 'toast-id') },
}));
vi.mock('react-router', () => ({
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams()],
}));
vi.mock('../../src/app/components/AdminTeamFilter', () => ({ AdminTeamFilter: () => null }));
vi.mock('../../src/app/components/OrderDetailsDialog', () => ({
  OrderDetailsDialog: () => null,
}));
vi.mock('../../src/app/components/quotes/QuoteIllustratedNoteDialog', () => ({
  QuoteIllustratedNoteDialog: ({ open }: any) =>
    open ? <div data-testid="illustrated-note-dialog" /> : null,
}));

import { OrderCard } from '../../src/app/components/OrderCard';
import { OrderTable } from '../../src/app/components/OrderTable';
import { WeeklyCalendar } from '../../src/app/pages/WeeklyCalendar';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const today = new Date().toISOString().slice(0, 10);
const baseOrder = {
  id: 'ord-1',
  userId: 'user-1',
  orderNumber: '#1001',
  customerName: 'Carolina Mendes',
  customerPhone: '11999998888',
  productName: 'Kit Lembrancinha',
  quantity: 1,
  price: 100,
  status: 'pending',
  deliveryDate: today,
  createdAt: '2026-12-20T10:00:00.000Z',
  isArchived: false,
  tags: [],
  payment: { status: 'pending', method: 'pix', paidAmount: 0, remainingAmount: 100, totalAmount: 100 },
} as any;

const ordersContextValue = (orders: any[]) => ({
  orders,
  loading: false,
  error: null,
  isFilterActive: false,
  selectedFilterLabel: 'Todos (Tudo)',
  clearUserFilter: () => {},
  teamMembers: [],
  lastOrdersSnapshotAt: null,
  forceRefreshOrders: vi.fn(() => true),
  ordersRefreshInFlight: false,
  hasDisplayablePublishedOrders: true,
});

describe('Bloqueio B — botão de ação do pedido × Nota Ilustrada sem telefone', () => {
  let container: HTMLDivElement;
  let root: Root;
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    settingsState.current = {};
    ordersState.current = ordersContextValue([baseOrder]);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    openSpy.mockRestore();
  });

  const click = (el: Element) =>
    act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  const noteDialog = () => container.querySelector('[data-testid="illustrated-note-dialog"]');
  const waUrl = () =>
    openSpy.mock.calls.map((c: any[]) => String(c[0])).find((u: string) => u.includes('whatsapp'));

  // ---------- OrderCard ----------
  const renderCard = (order: any) =>
    act(() => root.render(<OrderCard order={order} onClick={vi.fn()} />));
  const cardButton = () =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('WhatsApp'));

  describe('OrderCard', () => {
    it('ação whatsapp + telefone válido: botão visível e clique abre o WhatsApp', () => {
      settingsState.current = { whatsappOrderAction: 'message' };
      renderCard(baseOrder);
      const btn = cardButton();
      expect(btn).toBeTruthy();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });

    it('ação whatsapp + telefone ausente/não-string: botão oculto', () => {
      settingsState.current = { whatsappOrderAction: 'message' };
      renderCard({ ...baseOrder, customerPhone: undefined });
      expect(cardButton()).toBeFalsy();
      act(() => root.render(<OrderCard order={{ ...baseOrder, customerPhone: 11999998888 }} onClick={vi.fn()} />));
      expect(cardButton()).toBeFalsy();
    });

    it('ação illustrated_note + telefone válido: botão visível e clique abre a Nota Ilustrada', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCard(baseOrder);
      const btn = cardButton();
      expect(btn).toBeTruthy();
      click(btn!);
      expect(noteDialog()).not.toBeNull();
      expect(waUrl()).toBeUndefined();
    });

    it('ação illustrated_note + telefone ausente: botão VISÍVEL e clique abre a Nota Ilustrada (regressão)', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCard({ ...baseOrder, customerPhone: undefined });
      const btn = cardButton();
      expect(btn).toBeTruthy();
      click(btn!);
      expect(noteDialog()).not.toBeNull();
      expect(waUrl()).toBeUndefined();
    });

    it('permuta + illustrated_note + telefone ausente: botão AUSENTE (exceção não vale p/ permuta)', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCard({ ...baseOrder, isExchange: true, customerPhone: undefined });
      expect(cardButton()).toBeFalsy();
    });

    it('permuta + illustrated_note + telefone válido: botão visível e clique abre o WhatsApp (nota exclui permuta)', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCard({ ...baseOrder, isExchange: true });
      const btn = cardButton();
      expect(btn).toBeTruthy();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });

    it('permuta + ação whatsapp + telefone válido: botão visível e clique abre o WhatsApp', () => {
      settingsState.current = { whatsappOrderAction: 'message' };
      renderCard({ ...baseOrder, isExchange: true });
      const btn = cardButton();
      expect(btn).toBeTruthy();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });
  });

  // ---------- OrderTable ----------
  const renderTable = (order: any, action: 'message' | 'illustrated_note') =>
    act(() =>
      root.render(
        <OrderTable
          orders={[order]}
          selectedOrderIds={[]}
          onOrderClick={vi.fn()}
          whatsappOrderAction={action}
        />,
      ),
    );
  const tableButton = () =>
    container.querySelector('button[title="Conversar no WhatsApp"]');

  describe('OrderTable', () => {
    it('ação whatsapp + telefone válido: botão visível e clique abre o WhatsApp', () => {
      renderTable(baseOrder, 'message');
      const btn = tableButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });

    it('ação whatsapp + telefone ausente/não-string: botão oculto', () => {
      renderTable({ ...baseOrder, customerPhone: undefined }, 'message');
      expect(tableButton()).toBeNull();
      renderTable({ ...baseOrder, customerPhone: 11999998888 }, 'message');
      expect(tableButton()).toBeNull();
    });

    it('ação illustrated_note + telefone válido: botão visível e clique abre a Nota Ilustrada', () => {
      renderTable(baseOrder, 'illustrated_note');
      const btn = tableButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(noteDialog()).not.toBeNull();
      expect(waUrl()).toBeUndefined();
    });

    it('ação illustrated_note + telefone ausente: botão VISÍVEL e clique abre a Nota Ilustrada (regressão)', () => {
      renderTable({ ...baseOrder, customerPhone: undefined }, 'illustrated_note');
      const btn = tableButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(noteDialog()).not.toBeNull();
      expect(waUrl()).toBeUndefined();
    });

    it('permuta + illustrated_note + telefone ausente: botão AUSENTE (exceção não vale p/ permuta)', () => {
      renderTable({ ...baseOrder, isExchange: true, customerPhone: undefined }, 'illustrated_note');
      expect(tableButton()).toBeNull();
    });

    it('permuta + illustrated_note + telefone válido: botão visível e clique abre o WhatsApp (nota exclui permuta)', () => {
      renderTable({ ...baseOrder, isExchange: true }, 'illustrated_note');
      const btn = tableButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });

    it('permuta + ação whatsapp + telefone válido: botão visível e clique abre o WhatsApp', () => {
      renderTable({ ...baseOrder, isExchange: true }, 'message');
      const btn = tableButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });
  });

  // ---------- WeeklyCalendar ----------
  const renderCalendar = (order: any) => {
    ordersState.current = ordersContextValue([order]);
    act(() => root.render(<WeeklyCalendar standalone />));
  };
  const calendarButton = () =>
    container.querySelector('button[aria-label^="Enviar WhatsApp para"]');

  describe('WeeklyCalendar', () => {
    it('ação whatsapp + telefone válido: botão visível e clique abre o WhatsApp', () => {
      settingsState.current = { whatsappOrderAction: 'message' };
      renderCalendar(baseOrder);
      const btn = calendarButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });

    it('ação whatsapp + telefone ausente/não-string: botão oculto', () => {
      settingsState.current = { whatsappOrderAction: 'message' };
      renderCalendar({ ...baseOrder, customerPhone: undefined });
      expect(calendarButton()).toBeNull();
      renderCalendar({ ...baseOrder, customerPhone: 11999998888 });
      expect(calendarButton()).toBeNull();
    });

    it('ação illustrated_note + telefone válido: botão visível e clique abre a Nota Ilustrada', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCalendar(baseOrder);
      const btn = calendarButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(noteDialog()).not.toBeNull();
      expect(waUrl()).toBeUndefined();
    });

    it('ação illustrated_note + telefone ausente: botão VISÍVEL e clique abre a Nota Ilustrada (regressão)', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCalendar({ ...baseOrder, customerPhone: undefined });
      const btn = calendarButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(noteDialog()).not.toBeNull();
      expect(waUrl()).toBeUndefined();
    });

    it('permuta + illustrated_note + telefone ausente: botão AUSENTE (exceção não vale p/ permuta)', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCalendar({ ...baseOrder, isExchange: true, customerPhone: undefined });
      expect(calendarButton()).toBeNull();
    });

    it('permuta + illustrated_note + telefone válido: botão visível e clique abre o WhatsApp (nota exclui permuta)', () => {
      settingsState.current = { whatsappOrderAction: 'illustrated_note' };
      renderCalendar({ ...baseOrder, isExchange: true });
      const btn = calendarButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });

    it('permuta + ação whatsapp + telefone válido: botão visível e clique abre o WhatsApp', () => {
      settingsState.current = { whatsappOrderAction: 'message' };
      renderCalendar({ ...baseOrder, isExchange: true });
      const btn = calendarButton();
      expect(btn).not.toBeNull();
      click(btn!);
      expect(waUrl()).toContain('phone=5511999998888');
      expect(noteDialog()).toBeNull();
    });
  });
});
