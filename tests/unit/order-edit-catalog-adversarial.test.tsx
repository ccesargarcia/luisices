// @vitest-environment jsdom
/**
 * Testes adversariais da varredura independente sobre
 * fix/pedido-edicao-lista-produtos (incorporados à suíte permanente):
 * seleção de catálogo em linha brinde, preservação do total autoritativo,
 * reseleção do mesmo produto e isolamento da busca entre linhas.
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
  { id: 'prod-1', userId: 'user-1', name: 'Caderno Personalizado', unitPrice: 45.9, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'prod-2', userId: 'user-1', name: 'Planner 2027', unitPrice: 89.9, createdAt: '2026-01-01T00:00:00.000Z' },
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

function mountGiftHarness() {
  document.body.innerHTML = '<div id="test-root"></div>';
  function Harness() {
    const [products, setProducts] = useState<ProductItem[]>([
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Brinde Antigo', quantity: '1', unitPrice: '0,00', isGift: true },
    ]);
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

describe('Seleção de catálogo em linha BRINDE na edição (adversarial)', () => {
  it('selecionar produto na linha brinde NÃO deveria gravar unitPrice na linha brinde (preço de brinde é 0 por definição)', () => {
    mountGiftHarness();
    const triggers = document.querySelectorAll('button[title="Selecionar produto"]');
    expect(triggers.length).toBe(2);
    clickEl(triggers[1]); // linha brinde
    const option = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Planner 2027')
    );
    expect(option).toBeTruthy();
    clickEl(option!);
    const items = state();
    // Nome troca (desejado), mas o unitPrice do brinde deve continuar '0,00'
    expect(items[1].name).toBe('Planner 2027');
    expect(items[1].isGift).toBe(true);
    expect(items[1].unitPrice).toBe('0,00');
  });

  it('computeEditPricingState: renomear o BRINDE via catálogo NÃO deveria mudar o total autoritativo do pedido (pedido com desconto: price=100, soma dos unitários=120)', () => {
    const order = {
      id: 'ord-1',
      price: 100,
      items: [
        { name: 'Kit Festa', quantity: 1, unitPrice: 120 },
        { name: 'Brinde Antigo', quantity: 1, unitPrice: 0, isGift: true },
      ],
    } as unknown as Order;
    const baseline: ProductItem[] = [
      { name: 'Kit Festa', quantity: '1', unitPrice: '120,00' },
      { name: 'Brinde Antigo', quantity: '1', unitPrice: '0,00', isGift: true },
    ];
    const before = computeEditPricingState({ order, editProducts: baseline, editProductsBaseline: baseline });
    expect(before.editPricingChanged).toBe(false);
    expect(before.totalPrice).toBe(100);

    // Estado após clicar no catálogo na linha brinde (nome + unitPrice do produto)
    const afterGiftSelect: ProductItem[] = [
      baseline[0],
      { name: 'Planner 2027', quantity: '1', unitPrice: '89,90', isGift: true },
    ];
    const after = computeEditPricingState({ order, editProducts: afterGiftSelect, editProductsBaseline: baseline });
    // Trocar só o NOME do brinde é edição descritiva: o total autoritativo (100)
    // deve ser preservado, como acontece ao digitar o nome manualmente.
    expect(after.totalPrice).toBe(100);
  });
});

describe('Estado do seletor de catálogo entre linhas (adversarial)', () => {
  it('busca digitada na linha 1 não vaza para a linha 2 (abrir outra linha zera a busca e lista tudo)', () => {
    mountGiftHarness();
    const triggers = document.querySelectorAll('button[title="Selecionar produto"]');
    clickEl(triggers[0]);
    const search = document.querySelector('input[placeholder="Buscar produto..."]') as HTMLInputElement;
    expect(search).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(search, 'Planner');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // fecha a linha 1 e abre a linha 2
    clickEl(triggers[0]);
    clickEl(triggers[1]);
    const search2 = document.querySelector('input[placeholder="Buscar produto..."]') as HTMLInputElement;
    expect(search2).toBeTruthy();
    expect(search2.value).toBe('');
    const option = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Caderno Personalizado')
    );
    expect(option, 'lista completa deve aparecer na outra linha').toBeTruthy();
  });
});

function mountChargedHarness() {
  document.body.innerHTML = '<div id="test-root"></div>';
  function Harness() {
    const [products, setProducts] = useState<ProductItem[]>([
      { name: 'Item Manual', quantity: '1', unitPrice: '89.9' },
    ]);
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
          totalPrice={89.9}
          originalPrice={89.9}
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

function selectCatalogOption(productName: string) {
  const triggers = document.querySelectorAll('button[title="Selecionar produto"]');
  clickEl(triggers[0]);
  const option = Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(productName)
  );
  expect(option, `opção ${productName} deve estar visível`).toBeTruthy();
  clickEl(option!);
}

describe('Seleção de catálogo em linha COBRADA na edição (adversarial)', () => {
  it('reselecionar o MESMO produto preserva a string do preço atual (89.9) e só troca o nome', () => {
    mountChargedHarness();
    selectCatalogOption('Planner 2027'); // mesmo preço da linha: 89.9
    const items = state();
    expect(items[0].name).toBe('Planner 2027');
    expect(items[0].unitPrice).toBe('89.9');
  });

  it('selecionar produto DIFERENTE em linha cobrada continua atualizando nome e preço formatado', () => {
    mountChargedHarness();
    selectCatalogOption('Caderno Personalizado'); // 45.9, diferente dos 89.9 atuais
    const items = state();
    expect(items[0].name).toBe('Caderno Personalizado');
    expect(items[0].unitPrice).toBe('45,90');
  });

  it('computeEditPricingState: trocar só o nome pelo catálogo (mesmo preço, string preservada) NÃO liga pricingChanged nem descarta o total autoritativo', () => {
    const order = {
      id: 'ord-2',
      price: 80, // total autoritativo com desconto; soma dos unitários é 89.9
      items: [{ name: 'Item Manual', quantity: 1, unitPrice: 89.9 }],
    } as unknown as Order;
    const baseline: ProductItem[] = [{ name: 'Item Manual', quantity: '1', unitPrice: '89.9' }];
    const afterReselect: ProductItem[] = [
      { name: 'Planner 2027', quantity: '1', unitPrice: '89.9' },
    ];
    const result = computeEditPricingState({
      order,
      editProducts: afterReselect,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(false);
    expect(result.totalPrice).toBe(80);
  });

  it('computeEditPricingState: selecionar produto DIFERENTE em linha cobrada liga pricingChanged e recalcula o total', () => {
    const order = {
      id: 'ord-3',
      price: 80,
      items: [{ name: 'Item Manual', quantity: 1, unitPrice: 89.9 }],
    } as unknown as Order;
    const baseline: ProductItem[] = [{ name: 'Item Manual', quantity: '1', unitPrice: '89.9' }];
    const afterDifferentSelect: ProductItem[] = [
      { name: 'Caderno Personalizado', quantity: '1', unitPrice: '45,90' },
    ];
    const result = computeEditPricingState({
      order,
      editProducts: afterDifferentSelect,
      editProductsBaseline: baseline,
    });
    expect(result.editPricingChanged).toBe(true);
    expect(result.totalPrice).toBe(45.9);
  });
});
