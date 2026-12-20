import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  OrderEditForm,
  ProductItem,
  OrderEditState,
} from '../../src/app/components/orders/OrderEditForm';
import { NewOrderItemsSelect } from '../../src/app/components/orders/NewOrderItemsSelect';
import type { Product } from '../../src/app/types';

const catalogProducts: Product[] = [
  {
    id: 'prod-1',
    userId: 'user-1',
    name: 'Caderno Personalizado',
    unitPrice: 45.9,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'prod-2',
    userId: 'user-1',
    name: 'Planner 2027',
    unitPrice: 89.9,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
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

function renderEditForm(editProducts: ProductItem[]) {
  return renderToStaticMarkup(
    <OrderEditForm
      editData={baseEditData}
      onEditDataChange={vi.fn()}
      editProducts={editProducts}
      onEditProductsChange={vi.fn()}
      editExchangeItems={[{ name: '', quantity: '1', unitPrice: '' }]}
      onEditExchangeItemsChange={vi.fn()}
      editTags={[]}
      onEditTagsChange={vi.fn()}
      totalPrice={0}
      originalPrice={0}
      formatCurrency={formatCurrency}
      onCancel={vi.fn()}
      onSave={vi.fn(async () => {})}
      isSaving={false}
      catalogProducts={catalogProducts}
    />
  );
}

const countCatalogButtons = (html: string) =>
  html.split('title="Selecionar produto"').length - 1;

describe('OrderEditForm — lista de produtos do catálogo na edição de pedido', () => {
  it('edição com 2 itens pré-existentes oferece o seletor de catálogo nos DOIS itens (regressão do relato: 2º item sem lista)', () => {
    const html = renderEditForm([
      { name: 'Caderno Personalizado', quantity: '1', unitPrice: '45,90' },
      { name: 'Planner 2027', quantity: '2', unitPrice: '89,90' },
    ]);
    expect(countCatalogButtons(html)).toBe(2);
  });

  it('edição com 1 item oferece o seletor de catálogo nesse item', () => {
    const html = renderEditForm([
      { name: 'Caderno Personalizado', quantity: '1', unitPrice: '45,90' },
    ]);
    expect(countCatalogButtons(html)).toBe(1);
  });

  it('item adicionado na edição (3ª linha em branco) também recebe o seletor de catálogo', () => {
    const html = renderEditForm([
      { name: 'Caderno Personalizado', quantity: '1', unitPrice: '45,90' },
      { name: 'Planner 2027', quantity: '1', unitPrice: '89,90' },
      { name: '', quantity: '1', unitPrice: '' },
    ]);
    expect(countCatalogButtons(html)).toBe(3);
  });

  it('produto fora do catálogo (nome livre) continua renderizado e editável como texto', () => {
    const html = renderEditForm([
      { name: 'Produto Artesanal Sob Encomenda', quantity: '1', unitPrice: '120,00' },
      { name: 'Outro Item Manual', quantity: '3', unitPrice: '10,00' },
    ]);
    expect(html).toContain('Produto Artesanal Sob Encomenda');
    expect(html).toContain('Outro Item Manual');
    expect(countCatalogButtons(html)).toBe(2);
  });
});

describe('NewOrderItemsSelect — regressão do fluxo de criação', () => {
  it('criação com 2 itens mantém o seletor de catálogo em todas as linhas', () => {
    const html = renderToStaticMarkup(
      <NewOrderItemsSelect
        products={[
          { name: '', quantity: '1', unitPrice: '' },
          { name: '', quantity: '1', unitPrice: '' },
        ]}
        onProductsChange={vi.fn()}
        catalogProducts={catalogProducts}
        catalogSearch=""
        onCatalogSearchChange={vi.fn()}
        catalogOpenIdx={null}
        onCatalogOpenIdxChange={vi.fn()}
        totalPrice={0}
        formatCurrency={formatCurrency}
      />
    );
    expect(countCatalogButtons(html)).toBe(2);
  });
});
