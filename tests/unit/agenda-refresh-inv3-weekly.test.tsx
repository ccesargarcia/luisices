// @vitest-environment jsdom
// INV-3 (PR #411) — WeeklyCalendar: indicador de frescor em TODO estado
// terminal de erro (standalone e embutida), retry clicável/funcional,
// e INV-1e (gate de exibição do erro com dados exibíveis, incl. modal
// aberto) + não-regressão do Dashboard (C3.6).
// O OrdersContext é substituído por um valor controlado via
// useFirebaseOrders mockado; OrderDetailsDialog é um dublê COM ESTADO
// (campo de edição) — o que está sob teste é o GATE da página: com dados
// exibíveis, o erro de background não pode trocar a árvore nem desmontar
// o diálogo aberto.
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ordersValue = vi.hoisted(() => ({
  current: null as any,
}));
vi.mock('../../src/hooks/useFirebaseOrders', () => ({ useFirebaseOrders: () => ordersValue.current }));
vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'userA', displayName: 'A', email: 'a@example.com' } }),
}));
vi.mock('../../src/hooks/useUserSettings', () => ({ useUserSettings: () => ({ settings: {} }) }));
vi.mock('../../src/hooks/useHideFinancialValues', () => ({
  useHideFinancialValues: () => ({ hideValues: false, toggleHideValues: () => {}, maskCurrency: (v: string) => v }),
}));
vi.mock('react-router', () => ({
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams()],
}));
vi.mock('../../src/app/components/AdminTeamFilter', () => ({ AdminTeamFilter: () => null }));
vi.mock('../../src/app/components/quotes/QuoteIllustratedNoteDialog', () => ({ QuoteIllustratedNoteDialog: () => null }));
vi.mock('../../src/services/firebaseOrderService', () => ({
  firebaseOrderService: { updateOrderStatus: vi.fn(), deleteOrder: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../src/app/components/OrderDetailsDialog', () => ({
  OrderDetailsDialog: ({ open, order }: any) => {
    const [draft, setDraft] = useState('');
    if (!open || !order) return null;
    return (
      <div data-testid="order-dialog">
        <span>{order.customerName}</span>
        <input aria-label="Campo de edição" value={draft} onChange={(e) => setDraft(e.target.value)} />
      </div>
    );
  },
}));

import { WeeklyCalendar } from '../../src/app/pages/WeeklyCalendar';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const baseValue = () => ({
  orders: [],
  loading: false,
  error: 'falha ao carregar',
  isFilterActive: false,
  selectedFilterLabel: 'Todos (Tudo)',
  clearUserFilter: () => {},
  teamMembers: [],
  lastOrdersSnapshotAt: null,
  forceRefreshOrders: vi.fn(() => true),
  ordersRefreshInFlight: false,
  hasDisplayablePublishedOrders: false,
});
const orderFixture = {
  id: 'o1', customerName: 'Cliente Um', productName: 'Convite', quantity: 1,
  price: 10, status: 'pending', deliveryDate: new Date().toISOString().slice(0, 10),
  createdAt: '2026-12-20T10:00:00.000Z', isArchived: false,
} as any;
const refreshButton = (c: HTMLElement) =>
  c.querySelector('button[aria-label="Atualizar agenda agora"]') as HTMLButtonElement;

describe('INV-3 — WeeklyCalendar: retry na tela de erro (PR #411)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const render = (standalone = true) =>
    act(() => root.render(<WeeklyCalendar standalone={standalone} />));

  beforeEach(() => {
    ordersValue.current = baseValue();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });

  it('INV-3.1: tela de erro STANDALONE renderiza o AgendaFreshnessIndicator com a fiação do cabeçalho e o clique dispara forceRefreshOrders({manual:true})', () => {
    render(true);
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    const btn = refreshButton(container);
    expect(btn).not.toBeNull();
    expect(btn.disabled).toBe(false);
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.forceRefreshOrders).toHaveBeenCalledWith({ manual: true });
  });

  it('INV-3.2: tela de erro EMBUTIDA (standalone=false) também renderiza o indicador com a mesma fiação', () => {
    render(false);
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    const btn = refreshButton(container);
    expect(btn).not.toBeNull();
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.forceRefreshOrders).toHaveBeenCalledWith({ manual: true });
  });

  it('INV-3.3: durante a tentativa disparada da tela de erro, a mensagem permanece visível e o controle gira; ao falhar de novo, a tela permanece com o controle REABILITADO', () => {
    render(true);
    const btn = refreshButton(container);
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    // Tentativa em voo (contexto expõe ordersRefreshInFlight=true):
    ordersValue.current = { ...ordersValue.current, ordersRefreshInFlight: true };
    render(true);
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    expect(container.textContent).toContain('falha ao carregar');
    expect(refreshButton(container).disabled).toBe(true);
    // Tentativa falhou de novo: erro segue, controle reabilitado.
    ordersValue.current = { ...ordersValue.current, ordersRefreshInFlight: false };
    render(true);
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    expect(refreshButton(container).disabled).toBe(false);
  });

  it('INV-3.4: clique NEGADO por coalescência (forceRefreshOrders=false) NÃO é terminal — controle habilitado, erro visível, sem spinner preso', () => {
    ordersValue.current = { ...baseValue(), forceRefreshOrders: vi.fn(() => false) };
    render(true);
    const btn = refreshButton(container);
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.forceRefreshOrders).toHaveBeenCalledTimes(1);
    render(true);
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    expect(refreshButton(container).disabled).toBe(false);
  });

  it('INV-3.5: guarda esgotada (sem snapshot algum, "Atualizando…") é estado coberto — o manual continua concedido na tela de erro', () => {
    ordersValue.current = { ...baseValue(), lastOrdersSnapshotAt: null };
    render(true);
    expect(container.textContent).toContain('Atualizando…');
    const btn = refreshButton(container);
    expect(btn.disabled).toBe(false);
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.forceRefreshOrders).toHaveBeenCalledWith({ manual: true });
  });

  it('INV-3.6 (INV-1e): com dados exibíveis (lista publicada não-vazia), erro de background NÃO troca a UI — e o ramo loading NÃO ganha retry', () => {
    ordersValue.current = { ...baseValue(), error: null, orders: [orderFixture], hasDisplayablePublishedOrders: true };
    render(true);
    expect(container.textContent).toContain('Agenda Semanal');
    // Erro de background com dados em tela: a agenda permanece.
    ordersValue.current = { ...ordersValue.current, error: 'falha de background' };
    render(true);
    expect(container.textContent).toContain('Agenda Semanal');
    expect(container.textContent).not.toContain('Erro ao carregar pedidos');
    // Ramo loading: spinner puro, nenhum botão de retry da tela de erro.
    ordersValue.current = { ...baseValue(), error: null, loading: true, orders: [] };
    render(true);
    expect(refreshButton(container)).toBeNull();
  });

  it('INV-3.7 (INV-1e, tela real): modal de edição aberto com campo alterado sobrevive a refresh automático E manual com erro de background — componente montado, estado intacto', () => {
    ordersValue.current = { ...baseValue(), error: null, orders: [orderFixture], hasDisplayablePublishedOrders: true };
    render(true);
    // Abre o diálogo clicando no cartão do pedido.
    const card = Array.from(container.querySelectorAll('button, [role="button"], div'))
      .filter((el) => el.textContent?.includes('Cliente Um'))
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0] as HTMLElement;
    expect(card).toBeTruthy();
    act(() => { card.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('input[aria-label="Campo de edição"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'rascunho editado');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('rascunho editado');
    // Refresh AUTOMÁTICO em voo + erro de background ao fim dele:
    ordersValue.current = { ...ordersValue.current, ordersRefreshInFlight: true };
    render(true);
    ordersValue.current = { ...ordersValue.current, ordersRefreshInFlight: false, error: 'falha de background' };
    render(true);
    const inputAfterAuto = container.querySelector('input[aria-label="Campo de edição"]') as HTMLInputElement;
    expect(inputAfterAuto).not.toBeNull();
    expect(inputAfterAuto.value).toBe('rascunho editado');
    // Refresh MANUAL em voo + novo erro de background:
    ordersValue.current = { ...ordersValue.current, ordersRefreshInFlight: true };
    render(true);
    ordersValue.current = { ...ordersValue.current, ordersRefreshInFlight: false, error: 'outra falha' };
    render(true);
    const inputAfterManual = container.querySelector('input[aria-label="Campo de edição"]') as HTMLInputElement;
    expect(inputAfterManual).not.toBeNull();
    expect(inputAfterManual.value).toBe('rascunho editado');
    expect(container.textContent).not.toContain('Erro ao carregar pedidos');
  });

  it('PROBE-A (veto): publish só-cache (¬P) populou a lista do consumidor (1 item), mas hasDisplayablePublishedOrders=false ⇒ erro resolutivo EXIBE a tela de erro com o indicador de retry', () => {
    ordersValue.current = {
      ...baseValue(),
      orders: [orderFixture],
      hasDisplayablePublishedOrders: false,
      error: 'falha resolutiva',
      lastOrdersSnapshotAt: null,
    };
    render(true);
    expect(container.textContent).toContain('Erro ao carregar pedidos');
    expect(container.textContent).toContain('falha resolutiva');
    expect(container.textContent).not.toContain('Agenda Semanal');
    const btn = refreshButton(container);
    expect(btn).not.toBeNull();
    expect(btn.disabled).toBe(false);
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(ordersValue.current.forceRefreshOrders).toHaveBeenCalledWith({ manual: true });
  });

  it('PROBE-C (veto): P ∧ lista publicada não-vazia (hasDisplayablePublishedOrders=true) + filtro de equipe zerando a lista filtrada (orders=[]) + erro de background ⇒ tela de erro NÃO exibida; UI e diálogo permanecem montados', () => {
    ordersValue.current = { ...baseValue(), error: null, orders: [orderFixture], hasDisplayablePublishedOrders: true };
    render(true);
    // Abre o diálogo e altera o campo (padrão do teste do modal).
    const card = Array.from(container.querySelectorAll('button, [role="button"], div'))
      .filter((el) => el.textContent?.includes('Cliente Um'))
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0] as HTMLElement;
    expect(card).toBeTruthy();
    act(() => { card.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('input[aria-label="Campo de edição"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'rascunho da agenda');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('rascunho da agenda');
    // Filtro de equipe zera a lista FILTRADA do consumidor; o predicado
    // do escopo (P ∧ publicada não-vazia) continua true; erro de
    // background é exposto no contexto.
    ordersValue.current = { ...ordersValue.current, orders: [], error: 'falha de background' };
    render(true);
    expect(container.textContent).not.toContain('Erro ao carregar pedidos');
    expect(container.textContent).toContain('Agenda Semanal');
    const inputAfter = container.querySelector('input[aria-label="Campo de edição"]') as HTMLInputElement;
    expect(inputAfter).not.toBeNull();
    expect(inputAfter.value).toBe('rascunho da agenda');
  });
});
