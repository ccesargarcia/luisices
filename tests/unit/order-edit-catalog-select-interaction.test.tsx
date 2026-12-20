// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OrderEditForm,
  ProductItem,
  OrderEditState,
} from '../../src/app/components/orders/OrderEditForm';
import type { Product } from '../../src/app/types';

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

function mount() {
  document.body.innerHTML = '<div id="test-root"></div>';
  function Harness() {
    const [products, setProducts] = useState<ProductItem[]>([
      { name: 'Vaca', quantity: '1', unitPrice: '10,00' },
      { name: 'Galinha', quantity: '1', unitPrice: '5,00' },
      { name: 'Boi', quantity: '1', unitPrice: '0,00', isGift: true },
    ]);
    const [exchangeItems, setExchangeItems] = useState<ProductItem[]>([
      { name: '', quantity: '1', unitPrice: '' },
    ]);
    const [editData, setEditData] = useState<OrderEditState>(baseEditData);
    const [tags, setTags] = useState<any[]>([]);
    const total = products.reduce(
      (s, p) => s + (p.isGift ? 0 : (parseFloat(p.quantity) || 0) * (parseFloat(p.unitPrice.replace('.', '').replace(',', '.')) || 0)),
      0
    );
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
          totalPrice={total}
          originalPrice={15}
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
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

describe('OrderEditForm — seleção no catálogo durante a edição (interação)', () => {
  it('selecionar produto no 2º item preenche nome e preço unitário SÓ dele (espelha o pedido de teste #2026-0097)', async () => {
    mount();
    const triggers = document.querySelectorAll('button[title="Selecionar produto"]');
    expect(triggers.length).toBe(3); // 1 por item pré-existente, inclusive o 2º e o 3º

    clickEl(triggers[1]); // abre o catálogo do SEGUNDO item (Galinha)

    const option = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Planner 2027')
    );
    expect(option, 'opção do catálogo deve estar visível no painel').toBeTruthy();
    clickEl(option!);

    const items = state();
    expect(items[1]).toMatchObject({ name: 'Planner 2027', unitPrice: '89,90' });
    // vizinhos intocados
    expect(items[0]).toMatchObject({ name: 'Vaca', unitPrice: '10,00' });
    expect(items[2]).toMatchObject({ name: 'Boi', unitPrice: '0,00', isGift: true });
  });
});
