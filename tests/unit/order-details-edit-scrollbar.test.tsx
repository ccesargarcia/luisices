import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { DialogBody } from '../../src/app/components/ui/dialog';
import {
  OrderEditForm,
  OrderEditState,
} from '../../src/app/components/orders/OrderEditForm';

/**
 * Regressão do relato do Caio (2026-12-21, print no dev): o drawer de
 * EDIÇÃO do pedido exibia a barra de rolagem vertical grossa/cinza da
 * classe legada `custom-scrollbar`, enquanto as abas da visualização já
 * usavam a barra temática fina do PR #389. Causa: o corpo da edição é o
 * `DialogBody` compartilhado, que trazia `custom-scrollbar` fixa.
 *
 * Correção escopada: `DialogBody` aceita `scrollbarClassName` opcional
 * (padrão inalterado para todos os outros diálogos) e o modal de pedido
 * passa `order-details-scrollbar` só no corpo da edição.
 *
 * O mesmo relato levantou a suspeita de que o campo Telefone não
 * renderizava a caixa de entrada. O teste de renderização abaixo prova
 * que o input existe, está rotulado e carrega o valor do pedido.
 */

const dialogSource = readFileSync(
  new URL('../../src/app/components/OrderDetailsDialog.tsx', import.meta.url),
  'utf8',
);
const dialogUiSource = readFileSync(
  new URL('../../src/app/components/ui/dialog.tsx', import.meta.url),
  'utf8',
);

describe('Modal de pedido — barra de rolagem do corpo de edição', () => {
  it('o corpo da edição pede a barra temática do modal (order-details-scrollbar)', () => {
    const bodyLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<DialogBody'));
    expect(bodyLine).toBeDefined();
    expect(bodyLine).toContain('scrollbarClassName="order-details-scrollbar"');
  });

  it('DialogBody mantém custom-scrollbar como padrão e só troca com a prop explícita', () => {
    expect(dialogUiSource).toContain('scrollbarClassName ?? "custom-scrollbar"');
  });

  it('renderização: DialogBody padrão usa custom-scrollbar, nunca a temática', () => {
    const html = renderToStaticMarkup(<DialogBody>conteúdo</DialogBody>);
    expect(html).toContain('custom-scrollbar');
    expect(html).not.toContain('order-details-scrollbar');
    expect(html).toContain('overflow-y-auto');
  });

  it('renderização: DialogBody com scrollbarClassName usa a temática, sem a legada', () => {
    const html = renderToStaticMarkup(
      <DialogBody scrollbarClassName="order-details-scrollbar">conteúdo</DialogBody>,
    );
    expect(html).toContain('order-details-scrollbar');
    expect(html).not.toContain('custom-scrollbar');
    expect(html).toContain('overflow-y-auto');
  });
});

describe('OrderEditForm — campo Telefone renderiza (evidência do relato)', () => {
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

  it('o input de telefone existe, está rotulado e carrega o telefone do pedido', () => {
    const html = renderToStaticMarkup(
      <OrderEditForm
        editData={baseEditData}
        onEditDataChange={vi.fn()}
        editProducts={[{ name: 'Caderno', quantity: '1', unitPrice: '45,90' }]}
        onEditProductsChange={vi.fn()}
        editExchangeItems={[{ name: '', quantity: '1', unitPrice: '' }]}
        onEditExchangeItemsChange={vi.fn()}
        editTags={[]}
        onEditTagsChange={vi.fn()}
        totalPrice={45.9}
        originalPrice={45.9}
        formatCurrency={(v) =>
          new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v)
        }
        onCancel={vi.fn()}
        onSave={vi.fn(async () => {})}
        isSaving={false}
        catalogProducts={[]}
      />,
    );
    expect(html).toContain('for="customerPhone"');
    expect(html).toContain('Telefone');
    expect(html).toContain('id="customerPhone"');
    expect(html).toContain('value="11999998888"');
    // O campo Nome, que aparecia no print, segue renderizando igual.
    expect(html).toContain('id="customerName"');
    expect(html).toContain('value="Maria Silva"');
  });
});
