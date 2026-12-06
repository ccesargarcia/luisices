import { describe, expect, it } from 'vitest';
import {
  buildPartnerExchangeAccounts,
  csvCell,
  escapeHtml,
  formatExchangeItems,
  getExchangeItemsValue,
  getExchangeOrderCompensationStatus,
  isExchangeDateInRange,
  isExchangeManuallySettled,
  setExchangeSettledMarker,
  stripExchangeSettledMarker,
} from '../../src/app/utils/exchanges';
import type { Order } from '../../src/app/types';

describe('utilitários de permutas', () => {
  it('escapa HTML que veio de dados do pedido antes da impressão', () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)"> & 'teste'`))
      .toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;teste&#39;');
  });

  it('neutraliza conteúdo CSV que poderia ser interpretado como fórmula', () => {
    expect(csvCell('=HYPERLINK("https://evil.test")')).toBe('"\'=HYPERLINK(""https://evil.test"")"');
    expect(csvCell('Cliente, "A"')).toBe('"Cliente, ""A"""');
  });

  it('calcula e formata os itens recebidos usando quantidade vezes valor unitário', () => {
    const items = [
      { name: 'Artes', quantity: 2, value: 12.5 },
      { name: 'Divulgação', quantity: 1 },
    ];
    expect(getExchangeItemsValue(items)).toBe(25);
    expect(formatExchangeItems(items, value => `R$ ${value.toFixed(2)}`))
      .toBe('2 × Artes (R$ 25.00)\n1 × Divulgação');
  });

  it('inclui datas passadas do período e exclui datas futuras', () => {
    const start = new Date(2026, 9, 1);
    const today = new Date(2026, 9, 23, 12);
    expect(isExchangeDateInRange('2026-10-01', start, today)).toBe(true);
    expect(isExchangeDateInRange('2026-10-24', start, today)).toBe(false);
    expect(isExchangeDateInRange('data-inválida', start, today)).toBe(false);
  });

  it('calcula status de compensação por valor e pelo marcador [Compensada]', () => {
    expect(
      getExchangeOrderCompensationStatus({ price: 200, status: 'completed', exchangeItems: [], exchangeNotes: '' }),
    ).toBe('awaiting_return');

    expect(
      getExchangeOrderCompensationStatus({
        price: 200,
        status: 'completed',
        exchangeItems: [{ name: 'Reels', quantity: 1, value: 80 }],
        exchangeNotes: '',
      }),
    ).toBe('partial');

    expect(
      getExchangeOrderCompensationStatus({
        price: 200,
        status: 'completed',
        exchangeItems: [{ name: 'Papel', quantity: 2, value: 100 }],
        exchangeNotes: '',
      }),
    ).toBe('settled');

    const withMarker = setExchangeSettledMarker('3 stories publicados', true);
    expect(withMarker).toBe('3 stories publicados\n[Compensada]');
    expect(isExchangeManuallySettled({ exchangeNotes: withMarker })).toBe(true);
    expect(stripExchangeSettledMarker(withMarker)).toBe('3 stories publicados');
    expect(
      getExchangeOrderCompensationStatus({
        price: 200,
        status: 'completed',
        exchangeItems: [{ name: 'Divulgação', quantity: 1 }],
        exchangeNotes: withMarker,
      }),
    ).toBe('settled');

    expect(setExchangeSettledMarker(withMarker, false)).toBe('3 stories publicados');

    // Precisão em centavos inteiros (10.10 + 10.70 === 20.80 sem erro de ponto flutuante)
    expect(
      getExchangeOrderCompensationStatus({
        price: 20.8,
        status: 'completed',
        exchangeItems: [
          { name: 'Item A', quantity: 1, value: 10.1 },
          { name: 'Item B', quantity: 1, value: 10.7 },
        ],
        exchangeNotes: '',
      }),
    ).toBe('settled');
  });

  it('consolida conta-corrente por parceiro ignorando pedidos cancelados no saldo', () => {
    const base: Omit<Order, 'id' | 'customerId' | 'customerName' | 'price' | 'status'> = {
      customerPhone: '11999999999',
      productName: 'Kit Editorial',
      quantity: 1,
      deliveryDate: '2026-12-05',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      isExchange: true,
    };

    const accounts = buildPartnerExchangeAccounts([
      {
        ...base,
        id: 'ex-1',
        customerId: 'p1',
        customerName: 'Ana Clara Fotografia',
        price: 480,
        status: 'in-progress',
        exchangeItems: [{ name: 'Ensaio', quantity: 1, value: 200 }],
      },
      {
        ...base,
        id: 'ex-2-cancelled',
        customerId: 'p1',
        customerName: 'Ana Clara Fotografia',
        price: 1000,
        status: 'cancelled',
        exchangeItems: [],
      },
      {
        ...base,
        id: 'ex-3',
        customerId: 'p2',
        customerName: 'Gráfica Prisma',
        price: 300,
        status: 'completed',
        exchangeItems: [{ name: 'Papel Aspen', quantity: 3, value: 100 }],
      },
    ]);

    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({
      customerName: 'Ana Clara Fotografia',
      deliveredTotal: 480,
      receivedTotal: 200,
      balance: -280,
      openCount: 1,
      compensationStatus: 'partial',
    });
    expect(accounts[1]).toMatchObject({
      customerName: 'Gráfica Prisma',
      deliveredTotal: 300,
      receivedTotal: 300,
      balance: 0,
      openCount: 0,
      compensationStatus: 'settled',
    });
  });
});
