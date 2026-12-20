// @vitest-environment jsdom
/**
 * Regressões da correção dos P2 (fix/pedido-edicao-lista-produtos):
 * cantos de preço/brinde abertos pelo reuso do seletor de catálogo na edição:
 * - viradas de brinde (desmarcar, brinde->cobrado com preço, cobrado->brinde)
 * - baseline de brinde com preço legado != 0
 * - mesmo preço/nome diferente, produto de preço 0,00, linha sem preço
 * - formato BR com milhar ('1.234,56') na reseleção do mesmo produto
 */
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/firebase', () => ({
  app: {},
  auth: {},
  authPersistenceReady: Promise.resolve(),
  db: {},
  storage: {},
  functions: {},
  realtimeDb: {},
}));

import {
  OrderEditForm,
  ProductItem,
  OrderEditState,
} from '../../src/app/components/orders/OrderEditForm';
import { computeEditPricingState } from '../../src/app/components/OrderDetailsDialog';
import { parseDecimalMoneyInput } from '../../src/app/utils/parseDecimalMoneyInput';
import type { Order, Product } from '../../src/app/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver =
  (globalThis as any).ResizeObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!(globalThis as any).PointerEvent) {
  (globalThis as any).PointerEvent = class extends MouseEvent {
    pointerId = 1;
    pointerType = 'mouse';
  };
}

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

const catalogProducts: Product[] = [
  { id: 'p1', userId: 'u1', name: 'Planner 2027', unitPrice: 89.9, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'p2', userId: 'u1', name: 'Agenda 2027', unitPrice: 89.9, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'p3', userId: 'u1', name: 'Amostra Grátis', unitPrice: 0, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'p4', userId: 'u1', name: 'Kit Luxo', unitPrice: 1234.56, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'p5', userId: 'u1', name: 'Kit Premium', unitPrice: 1500, createdAt: '2026-01-01T00:00:00.000Z' },
];

const baseEditData: OrderEditState = {
  customerName: 'Maria Silva',
  customerPhone: '11999998888',
  deliveryDate: '2026-12-24',
  notes: '',
  status: 'pending',
  paymentStatus: 'pending',
  paymentMethod: undefined,
  paidAmount: '',
  isExchange: false,
  exchangeNotes: '',
  cardColor: '',
};

const formatCurrency = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);

function mount(initial: ProductItem[]) {
  document.body.innerHTML = '<div id="test-root"></div>';
  function Harness() {
    const [products, setProducts] = useState<ProductItem[]>(initial);
    const [exchangeItems, setExchangeItems] = useState<ProductItem[]>([
      { name: '', quantity: '1', unitPrice: '' },
    ]);
    const [editData, setEditData] = useState<OrderEditState>(baseEditData);
    const [tags, setTags] = useState<any[]>([]);
    return (
      <>
        <OrderEditForm
          editData={editData}
          onEditDataChange={setEditData}
          editProducts={products}
          onEditProductsChange={setProducts}
          editExchangeItems={exchangeItems}
          onEditExchangeItemsChange={setExchangeItems}
          editTags={tags}
          onEditTagsChange={setTags}
          totalPrice={100}
          originalPrice={100}
          formatCurrency={formatCurrency}
          onCancel={vi.fn()}
          onSave={vi.fn(async () => {})}
          isSaving={false}
          catalogProducts={catalogProducts}
        />
        <output id="saved-state">{JSON.stringify(products)}</output>
      </>
    );
  }
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(<Harness />));
}

const state = (): ProductItem[] =>
  JSON.parse(document.getElementById('saved-state')!.textContent!);

const clickEl = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

function selectOnRow(rowIdx: number, productName: string) {
  const triggers = document.querySelectorAll('button[title="Selecionar produto"]');
  clickEl(triggers[rowIdx]);
  const option = Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(productName)
  );
  expect(option, `opção ${productName} visível`).toBeTruthy();
  clickEl(option!);
}

const order = (price: number, items: any[]): Order =>
  ({ id: 'ord-r2', price, items } as unknown as Order);

describe('R2 — cantos da frente (a): seleção em linha cobrada', () => {
  it('produto com MESMO preço mas nome diferente: só o nome muda, string do preço preservada', () => {
    mount([{ name: 'Item Manual', quantity: '1', unitPrice: '89.9' }]);
    selectOnRow(0, 'Agenda 2027');
    const items = state();
    expect(items[0].name).toBe('Agenda 2027');
    expect(items[0].unitPrice).toBe('89.9');
  });

  it('produto de preço 0,00 (não-brinde) em linha cobrada: grava 0,00 e compute liga pricingChanged zerando a linha', () => {
    mount([{ name: 'Item Manual', quantity: '2', unitPrice: '50,00' }]);
    selectOnRow(0, 'Amostra Grátis');
    const items = state();
    expect(items[0].unitPrice).toBe('0,00');
    expect(items[0].isGift).toBeFalsy();
    const result = computeEditPricingState({
      order: order(90, [{ name: 'Item Manual', quantity: 2, unitPrice: 50 }]),
      editProducts: items,
      editProductsBaseline: [{ name: 'Item Manual', quantity: '2', unitPrice: '50,00' }],
    });
    expect(result.editPricingChanged).toBe(true);
    expect(result.totalPrice).toBe(0);
  });

  it('linha SEM unitPrice (vazio) recebendo seleção: grava o preço formatado do produto', () => {
    mount([{ name: '', quantity: '1', unitPrice: '' }]);
    selectOnRow(0, 'Planner 2027');
    const items = state();
    expect(items[0].name).toBe('Planner 2027');
    expect(items[0].unitPrice).toBe('89,90');
  });

  it("formato BR com milhar: linha '1.234,56' reselecionando o mesmo produto mantém a string e NÃO liga pricingChanged (total autoritativo com desconto preservado)", () => {
    mount([{ name: 'Kit Antigo', quantity: '1', unitPrice: '1.234,56' }]);
    selectOnRow(0, 'Kit Luxo'); // mesmo valor: 1234.56
    const items = state();
    expect(items[0].name).toBe('Kit Luxo');
    expect(items[0].unitPrice).toBe('1.234,56');
    const result = computeEditPricingState({
      order: order(1100, [{ name: 'Kit Antigo', quantity: 1, unitPrice: 1234.56 }]),
      editProducts: items,
      editProductsBaseline: [{ name: 'Kit Antigo', quantity: '1', unitPrice: '1.234,56' }],
    });
    expect(result.editPricingChanged).toBe(false);
    expect(result.totalPrice).toBe(1100);
  });
});

describe('R2 — viradas de brinde e baseline legada (correção b)', () => {
  it('baseline BRINDE com preço legado != 0, seletor força 0,00: pricingChanged NÃO liga e total autoritativo fica', () => {
    const baseline: ProductItem[] = [
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Brinde Legado', quantity: '1', unitPrice: '50,00', isGift: true },
    ];
    const after: ProductItem[] = [
      baseline[0],
      { name: 'Planner 2027', quantity: '1', unitPrice: '0,00', isGift: true },
    ];
    const result = computeEditPricingState({
      order: order(100, [
        { name: 'Kit Festa', quantity: 1, unitPrice: 120 },
        { name: 'Brinde Legado', quantity: 1, unitPrice: 50, isGift: true },
      ]),
      editProducts: after,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(false);
    expect(result.totalPrice).toBe(100);
  });

  it('DESMARCAR brinde e digitar preço: pricingChanged liga e o total passa a incluir a linha', () => {
    const baseline: ProductItem[] = [
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Brinde', quantity: '1', unitPrice: '0,00', isGift: true },
    ];
    const after: ProductItem[] = [
      baseline[0],
      { name: 'Brinde', quantity: '1', unitPrice: '30,00', isGift: false },
    ];
    const result = computeEditPricingState({
      order: order(100, [
        { name: 'Kit Festa', quantity: 1, unitPrice: 120 },
        { name: 'Brinde', quantity: 1, unitPrice: 0, isGift: true },
      ]),
      editProducts: after,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(true);
    expect(result.totalPrice).toBe(150);
  });

  it('DESMARCAR brinde sem preço (unitPrice vazio): pricingChanged liga (virada detectada)', () => {
    const baseline: ProductItem[] = [
      { name: 'Brinde', quantity: '1', unitPrice: '0,00', isGift: true },
    ];
    const after: ProductItem[] = [
      { name: 'Brinde', quantity: '1', unitPrice: '', isGift: false },
    ];
    const result = computeEditPricingState({
      order: order(0, [{ name: 'Brinde', quantity: 1, unitPrice: 0, isGift: true }]),
      editProducts: after,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(true);
  });

  it('cobrado -> brinde: pricingChanged liga e o total recalcula EXCLUINDO a linha', () => {
    const baseline: ProductItem[] = [
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Extra', quantity: '1', unitPrice: '30,00' },
    ];
    const after: ProductItem[] = [
      baseline[0],
      { name: 'Extra', quantity: '1', unitPrice: '0,00', isGift: true },
    ];
    const result = computeEditPricingState({
      order: order(150, [
        { name: 'Kit Festa', quantity: 1, unitPrice: 120 },
        { name: 'Extra', quantity: 1, unitPrice: 30 },
      ]),
      editProducts: after,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(true);
    expect(result.totalPrice).toBe(120);
  });

  it('quantidade de linha BRINDE alterada continua ligando pricingChanged (unitPrice ignorado não vaza para quantity)', () => {
    const baseline: ProductItem[] = [
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Brinde', quantity: '1', unitPrice: '0,00', isGift: true },
    ];
    const after: ProductItem[] = [
      baseline[0],
      { name: 'Brinde', quantity: '3', unitPrice: '0,00', isGift: true },
    ];
    const result = computeEditPricingState({
      order: order(100, [
        { name: 'Kit Festa', quantity: 1, unitPrice: 120 },
        { name: 'Brinde', quantity: 1, unitPrice: 0, isGift: true },
      ]),
      editProducts: after,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(true);
    expect(result.totalPrice).toBe(120);
  });

  it('UI: desmarcar brinde limpa o preço e o seletor volta a gravar preço do catálogo na linha', () => {
    mount([
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Brinde Antigo', quantity: '1', unitPrice: '0,00', isGift: true },
    ]);
    const checkboxes = document.querySelectorAll('button[role="checkbox"]');
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    clickEl(checkboxes[1]); // desmarca brinde da linha 2
    let items = state();
    expect(items[1].isGift).toBeFalsy();
    expect(items[1].unitPrice).toBe('');
    selectOnRow(1, 'Planner 2027');
    items = state();
    expect(items[1].name).toBe('Planner 2027');
    expect(items[1].unitPrice).toBe('89,90');
  });
});

describe('Codex P2 — preço de catálogo >= R$ 1.000 precisa continuar parseável', () => {
  it("parseDecimalMoneyInput aceita a forma agrupada que o formatador produz ('1.234,56'): recálculo com linha >= 1000 gera total finito e correto", () => {
    expect(parseDecimalMoneyInput('1.234,56')).toBe(1234.56);
    const result = computeEditPricingState({
      order: order(1100, [{ name: 'Kit Luxo', quantity: 1, unitPrice: 1234.56 }]),
      editProducts: [{ name: 'Kit Luxo', quantity: '2', unitPrice: '1.234,56' }],
      editProductsBaseline: [{ name: 'Kit Luxo', quantity: '1', unitPrice: '1.234,56' }],
    });
    expect(result.editPricingChanged).toBe(true);
    expect(Number.isFinite(result.totalPrice)).toBe(true);
    expect(result.totalPrice).toBe(2469.12);
  });

  it('EDIÇÃO ponta a ponta: selecionar produto de R$ 1.500,00 grava preço parseável, total finito recalculado e o blur não reintroduz NaN', () => {
    mount([{ name: 'Item Manual', quantity: '2', unitPrice: '50,00' }]);
    selectOnRow(0, 'Kit Premium');
    const items = state();
    expect(items[0].name).toBe('Kit Premium');
    // O seletor grava a forma agrupada do formatador…
    expect(items[0].unitPrice).toBe('1.500,00');
    // …que precisa voltar pelo parser (antes do fix: null -> NaN -> save recusado).
    expect(parseDecimalMoneyInput(items[0].unitPrice)).toBe(1500);
    const result = computeEditPricingState({
      order: order(100, [{ name: 'Item Manual', quantity: 2, unitPrice: 50 }]),
      editProducts: items,
      editProductsBaseline: [{ name: 'Item Manual', quantity: '2', unitPrice: '50,00' }],
    });
    expect(result.editPricingChanged).toBe(true);
    expect(Number.isFinite(result.totalPrice)).toBe(true);
    expect(result.totalPrice).toBe(3000);

    // Blur no campo de preço: o onBlur reformata com formatDecimalMoneyInput
    // (agrupa de novo) — a string resultante precisa continuar parseável.
    const priceInput = Array.from(document.querySelectorAll('input')).find(
      (i) => i.value === '1.500,00'
    ) as HTMLInputElement;
    expect(priceInput, 'campo de preço com 1.500,00 visível').toBeTruthy();
    act(() => {
      priceInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    const afterBlur = state();
    expect(afterBlur[0].unitPrice).toBe('1.500,00');
    expect(parseDecimalMoneyInput(afterBlur[0].unitPrice)).toBe(1500);
    const afterBlurPricing = computeEditPricingState({
      order: order(100, [{ name: 'Item Manual', quantity: 2, unitPrice: 50 }]),
      editProducts: afterBlur,
      editProductsBaseline: [{ name: 'Item Manual', quantity: '2', unitPrice: '50,00' }],
    });
    expect(Number.isFinite(afterBlurPricing.totalPrice)).toBe(true);
    expect(afterBlurPricing.totalPrice).toBe(3000);
  });

  it('CRIAÇÃO (componente compartilhado): mesma seleção >= 1000 no seletor grava preço parseável', () => {
    // NewOrderItemsSelect é o mesmo componente usado na criação e na edição;
    // o harness acima monta via OrderEditForm, que o reutiliza — a seleção do
    // Kit Premium exercita o handler compartilhado de clique do catálogo.
    mount([{ name: '', quantity: '1', unitPrice: '' }]);
    selectOnRow(0, 'Kit Premium');
    const items = state();
    expect(items[0].unitPrice).toBe('1.500,00');
    expect(parseDecimalMoneyInput(items[0].unitPrice)).toBe(1500);
  });
});
