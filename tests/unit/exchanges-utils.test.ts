import { describe, expect, it } from 'vitest';
import {
  buildPartnerExchangeAccounts,
  csvCell,
  escapeHtml,
  formatExchangeItems,
  getCompensationStatusLabel,
  getExchangeItemsValue,
  getExchangeOrderCompensationDetail,
  getExchangeOrderCompensationStatus,
  getExchangePromisedItemsValue,
  getExchangeReceivedItemsValue,
  isExchangeDateInRange,
  isExchangeManuallySettled,
  setExchangeSettledMarker,
  stripExchangeSettledMarker,
} from '../../src/app/utils/exchanges';
import type { Order } from '../../src/app/types';
import {
  generateExchangeMessage,
  generateExchangeSummaryMessage,
} from '../../src/app/utils/whatsapp';

describe('utilitários de permutas (Frente C: P1-4 e P1-5)', () => {
  it('escapa HTML que veio de dados do pedido antes da impressão', () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)"> & 'teste'`))
      .toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;teste&#39;');
  });

  it('neutraliza conteúdo CSV que poderia ser interpretado como fórmula', () => {
    expect(csvCell('=HYPERLINK("https://evil.test")')).toBe('"\'=HYPERLINK(""https://evil.test"")"');
    expect(csvCell('Cliente, "A"')).toBe('"Cliente, ""A"""');
  });

  it('calcula e formata os itens usando quantidade vezes valor unitário', () => {
    const items = [
      { name: 'Artes', quantity: 2, value: 12.5, status: 'promised' as const },
      { name: 'Divulgação', quantity: 1, status: 'received' as const },
    ];
    expect(getExchangeItemsValue(items)).toBe(25);
    expect(getExchangePromisedItemsValue(items)).toBe(25);
    expect(getExchangeReceivedItemsValue(items)).toBe(0);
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

  it('reprodução P1-4 (#2026-0140): R$ 100 entregue, contrapartida estimada de R$ 40 fica Aguardando retorno (recebido R$ 0, saldo -R$ 100)', () => {
    const detail = getExchangeOrderCompensationDetail({
      price: 100,
      status: 'in-progress',
      exchangeItems: [{ name: 'Reels', quantity: 1, value: 40, status: 'promised' }],
      exchangeNotes: '',
    });

    expect(detail.status).toBe('awaiting_return');
    expect(detail.settlementType).toBe('none');
    expect(detail.promisedTotal).toBe(40);
    expect(detail.receivedTotal).toBe(0);
    expect(detail.balance).toBe(-100);
    expect(getCompensationStatusLabel(detail.status, detail.settlementType)).toBe('Aguardando retorno');
  });

  it('P1-4: estados Parcial (recebido R$ 40, saldo -R$ 60) e Compensada por valor (R$ 100, saldo R$ 0)', () => {
    const partial = getExchangeOrderCompensationDetail({
      price: 100,
      status: 'completed',
      exchangeItems: [{ name: 'Reels', quantity: 1, value: 40, status: 'received' }],
      exchangeNotes: '',
    });
    expect(partial.status).toBe('partial');
    expect(partial.receivedTotal).toBe(40);
    expect(partial.balance).toBe(-60);
    expect(getCompensationStatusLabel(partial.status, partial.settlementType)).toBe('Parcial');

    const settledByValue = getExchangeOrderCompensationDetail({
      price: 100,
      status: 'completed',
      exchangeItems: [{ name: 'Papel', quantity: 2, value: 50, status: 'received' }],
      exchangeNotes: '',
    });
    expect(settledByValue.status).toBe('settled');
    expect(settledByValue.settlementType).toBe('by_value');
    expect(settledByValue.receivedTotal).toBe(100);
    expect(settledByValue.balance).toBe(0);
    expect(getCompensationStatusLabel(settledByValue.status, settledByValue.settlementType)).toBe('Compensada');
  });

  it('P1-4: distingue quitação manual ([Compensada]) de compensação por valor e trata precisão em centavos', () => {
    const withMarker = setExchangeSettledMarker('3 stories publicados', true);
    expect(withMarker).toBe('3 stories publicados\n[Compensada]');
    expect(isExchangeManuallySettled({ exchangeNotes: withMarker })).toBe(true);
    expect(stripExchangeSettledMarker(withMarker)).toBe('3 stories publicados');

    const manual = getExchangeOrderCompensationDetail({
      price: 200,
      status: 'completed',
      exchangeItems: [{ name: 'Divulgação', quantity: 1, status: 'promised' }],
      exchangeNotes: withMarker,
    });
    expect(manual.status).toBe('settled');
    expect(manual.settlementType).toBe('manual');
    expect(getCompensationStatusLabel(manual.status, manual.settlementType)).toBe('Compensada (manual)');

    expect(setExchangeSettledMarker(withMarker, false)).toBe('3 stories publicados');

    // Precisão em centavos inteiros (10.10 + 10.70 === 20.80 sem erro de ponto flutuante)
    expect(
      getExchangeOrderCompensationStatus({
        price: 20.8,
        status: 'completed',
        exchangeItems: [
          { name: 'Item A', quantity: 1, value: 10.1, status: 'received' },
          { name: 'Item B', quantity: 1, value: 10.7, status: 'received' },
        ],
        exchangeNotes: '',
      }),
    ).toBe('settled');
  });

  it('P1-4: permutas legadas sem campo status são tratadas como combinadas (não recebidas) sem sobrescrever', () => {
    const legacy = getExchangeOrderCompensationDetail({
      price: 100,
      status: 'pending',
      exchangeItems: [{ name: 'Ensaio antigo', quantity: 1, value: 100 }],
      exchangeNotes: '',
    });
    expect(legacy.hasUnconfirmedLegacyItems).toBe(true);
    expect(legacy.promisedTotal).toBe(100);
    expect(legacy.receivedTotal).toBe(0);
    expect(legacy.balance).toBe(-100);
    expect(legacy.status).toBe('awaiting_return');
  });

  it('consolida conta-corrente por parceiro separando combinado e recebido e ignorando cancelados', () => {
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
        exchangeItems: [
          { name: 'Ensaio', quantity: 1, value: 200, status: 'received' },
          { name: 'Reels', quantity: 1, value: 100, status: 'promised' },
        ],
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
        exchangeItems: [{ name: 'Papel Aspen', quantity: 3, value: 100, status: 'received' }],
      },
    ]);

    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({
      customerName: 'Ana Clara Fotografia',
      deliveredTotal: 480,
      promisedTotal: 100,
      receivedTotal: 200,
      balance: -280,
      openCount: 1,
      compensationStatus: 'partial',
      settlementType: 'none',
    });
    expect(accounts[1]).toMatchObject({
      customerName: 'Gráfica Prisma',
      deliveredTotal: 300,
      promisedTotal: 0,
      receivedTotal: 300,
      balance: 0,
      openCount: 0,
      compensationStatus: 'settled',
      settlementType: 'by_value',
    });
  });

  it('separa contrapartida combinada e recebida nas mensagens de WhatsApp (individual e resumo)', () => {
    const order: Order = {
      id: 'ex-wa-1',
      customerId: 'p1',
      customerName: 'Parceiro WA',
      customerPhone: '11999999999',
      productName: 'Kit Cartões',
      quantity: 1,
      price: 100,
      deliveryDate: '2026-12-20',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      status: 'in-progress',
      isExchange: true,
      exchangeItems: [
        { name: 'Reels pendente', quantity: 1, value: 60, status: 'promised' },
        { name: 'Papel entregue', quantity: 1, value: 40, status: 'received' },
      ],
    };

    const singleMsg = generateExchangeMessage(order, 'Luisices');
    expect(singleMsg).toContain('Contrapartida combinada');
    expect(singleMsg).toContain('Reels pendente');
    expect(singleMsg).toContain('Valor combinado: R$\u00a060,00');
    expect(singleMsg).toContain('Itens recebidos');
    expect(singleMsg).toContain('Papel entregue');
    expect(singleMsg).toContain('Valor recebido: R$\u00a040,00');

    const summaryMsg = generateExchangeSummaryMessage('Parceiro WA', [order], 'Luisices');
    expect(summaryMsg).toContain('Combinado: 1 × Reels pendente');
    expect(summaryMsg).toContain('Recebido: 1 × Papel entregue');
    expect(summaryMsg).toContain('Valor recebido: R$\u00a040,00');

    const legacyOnly: Order = {
      ...order,
      exchangeItems: [{ name: 'Promessa antiga', quantity: 1, value: 50 }],
    };
    const legacyMsg = generateExchangeMessage(legacyOnly, 'Luisices');
    expect(legacyMsg).toContain('Contrapartida combinada');
    expect(legacyMsg).toContain('Valor recebido: R$\u00a00,00');
    expect(legacyMsg).not.toContain('*Itens recebidos*');
  });
});
