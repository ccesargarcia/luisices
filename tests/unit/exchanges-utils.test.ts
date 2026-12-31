import { describe, expect, it } from 'vitest';
import {
  buildExchangeItemsForSave,
  buildPartnerExchangeAccounts,
  csvCell,
  escapeHtml,
  formatExchangeItems,
  getCompensationStatusLabel,
  getExchangeItemsValue,
  getExchangeOrderCompensationDetail,
  getExchangeOrderCompensationStatus,
  getExchangePromisedItems,
  getExchangePromisedItemsValue,
  getExchangeReceivedItems,
  getExchangeReceivedItemsValue,
  isExchangeDateInRange,
  isExchangeItemStatusValid,
  isExchangeManuallySettled,
  mapOrderExchangeItemsToEditable,
  normalizeExchangeItemStatusForEdit,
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

  it('regra legado: item sem status conta como recebido e NÃO como promised', () => {
    const legacyItem = { name: 'Ensaio antigo', quantity: 1, value: 100 };
    expect(getExchangePromisedItems([legacyItem])).toEqual([]);
    expect(getExchangeReceivedItems([legacyItem])).toEqual([legacyItem]);
    expect(getExchangePromisedItemsValue([legacyItem])).toBe(0);
    expect(getExchangeReceivedItemsValue([legacyItem])).toBe(100);

    const legacy = getExchangeOrderCompensationDetail({
      price: 100,
      status: 'pending',
      exchangeItems: [legacyItem],
      exchangeNotes: '',
    });
    expect(legacy.hasUnconfirmedLegacyItems).toBe(false);
    expect(legacy.promisedTotal).toBe(0);
    expect(legacy.receivedTotal).toBe(100);
    expect(legacy.balance).toBe(0);
    expect(legacy.status).toBe('settled');
    expect(legacy.settlementType).toBe('by_value');
  });

  it('regra legado: item promised explícito NÃO conta como recebido; received conta; mistura soma certo nos dois totais', () => {
    const items = [
      { name: 'Legado sem status', quantity: 1, value: 150 },
      { name: 'Combinado explícito', quantity: 2, value: 40, status: 'promised' as const },
      { name: 'Recebido explícito', quantity: 1, value: 90, status: 'received' as const },
    ];
    expect(getExchangePromisedItems(items).map((i) => i.name)).toEqual(['Combinado explícito']);
    expect(getExchangeReceivedItems(items).map((i) => i.name)).toEqual([
      'Legado sem status',
      'Recebido explícito',
    ]);
    expect(getExchangePromisedItemsValue(items)).toBe(80);
    expect(getExchangeReceivedItemsValue(items)).toBe(240);
  });

  it('regra legado: shape real do pedido #2026-0070 (price 60, item legado dinheiro 300) fica settled/by_value com balance +240', () => {
    const detail = getExchangeOrderCompensationDetail({
      price: 60,
      status: 'completed',
      exchangeItems: [{ name: 'dinheiro', quantity: 1, value: 300 }],
      exchangeNotes: '',
    });
    expect(detail.promisedTotal).toBe(0);
    expect(detail.receivedTotal).toBe(300);
    expect(detail.balance).toBe(240);
    expect(detail.status).toBe('settled');
    expect(detail.settlementType).toBe('by_value');
    expect(detail.hasUnconfirmedLegacyItems).toBe(false);
  });

  it('regra legado: mapeamento inicial do diálogo preserva item legado como received (abrir e salvar sem tocar não rebaixa)', () => {
    const mapped = mapOrderExchangeItemsToEditable([
      { name: 'dinheiro', quantity: 1, value: 300 },
      { name: 'Reels futuro', quantity: 2, value: 50, status: 'promised' },
      { name: 'Papel recebido', quantity: 1, value: 80, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
    ]);
    expect(mapped[0]).toMatchObject({ name: 'dinheiro', quantity: '1', value: '300,00', status: 'received' });
    expect(mapped[1]).toMatchObject({ name: 'Reels futuro', quantity: '2', value: '50,00', status: 'promised' });
    expect(mapped[2]).toMatchObject({
      name: 'Papel recebido',
      quantity: '1',
      value: '80,00',
      status: 'received',
      receivedAt: '2026-12-30T20:57:00.000Z',
    });
  });

  it('regra legado: conta da parceira inclui item legado em receivedTotal com pedidos mistos', () => {
    const base: Omit<Order, 'id' | 'customerId' | 'customerName' | 'price' | 'status'> = {
      customerPhone: '11999999999',
      productName: 'Kit Natal',
      quantity: 1,
      deliveryDate: '2026-12-05',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      isExchange: true,
    };

    const accounts = buildPartnerExchangeAccounts([
      {
        ...base,
        id: 'ex-legacy-0070',
        customerId: 'p-natal',
        customerName: 'natal flor de suspiro',
        price: 60,
        status: 'completed',
        exchangeItems: [{ name: 'dinheiro', quantity: 1, value: 300 }],
      },
      {
        ...base,
        id: 'ex-novo-prometido',
        customerId: 'p-natal',
        customerName: 'natal flor de suspiro',
        price: 400,
        status: 'in-progress',
        exchangeItems: [{ name: 'Stories', quantity: 2, value: 100, status: 'promised' }],
      },
    ]);

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      customerName: 'natal flor de suspiro',
      deliveredTotal: 460,
      promisedTotal: 200,
      receivedTotal: 300,
      balance: -160,
      openCount: 1,
      compensationStatus: 'partial',
      settlementType: 'none',
    });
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
      exchangeItems: [{ name: 'Contrapartida antiga', quantity: 1, value: 50 }],
    };
    const legacyMsg = generateExchangeMessage(legacyOnly, 'Luisices');
    expect(legacyMsg).toContain('Itens recebidos');
    expect(legacyMsg).toContain('Contrapartida antiga');
    expect(legacyMsg).toContain('Valor recebido: R$\u00a050,00');
    expect(legacyMsg).not.toContain('*Contrapartida combinada*');
  });

  it('correção 1 (achado 1): status null ou inválido NÃO conta como recebido e aparece como promised', () => {
    const dirtyItems = [
      { name: 'Legado sem status', quantity: 1, value: 100 },
      { name: 'Prometido explícito', quantity: 1, value: 40, status: 'promised' as const },
      { name: 'Recebido explícito', quantity: 1, value: 60, status: 'received' as const },
      { name: 'Status null', quantity: 1, value: 70, status: null as unknown as undefined },
      { name: 'Status typo', quantity: 1, value: 80, status: 'recieved' as unknown as 'received' },
    ];
    expect(getExchangeReceivedItems(dirtyItems).map((i) => i.name)).toEqual([
      'Legado sem status',
      'Recebido explícito',
    ]);
    expect(getExchangePromisedItems(dirtyItems).map((i) => i.name)).toEqual([
      'Prometido explícito',
      'Status null',
      'Status typo',
    ]);
    expect(getExchangeReceivedItemsValue(dirtyItems)).toBe(160);
    expect(getExchangePromisedItemsValue(dirtyItems)).toBe(190);

    const mapped = mapOrderExchangeItemsToEditable(dirtyItems);
    expect(mapped.map((m) => m.status)).toEqual([
      'received',
      'promised',
      'received',
      'promised',
      'promised',
    ]);

    expect(isExchangeItemStatusValid(undefined)).toBe(true);
    expect(isExchangeItemStatusValid('promised')).toBe(true);
    expect(isExchangeItemStatusValid('received')).toBe(true);
    expect(isExchangeItemStatusValid(null)).toBe(false);
    expect(isExchangeItemStatusValid('recieved')).toBe(false);
    expect(isExchangeItemStatusValid('')).toBe(false);
    expect(isExchangeItemStatusValid(123)).toBe(false);
  });

  it('correção 1 (achado 2): buildExchangeItemsForSave só carimba receivedAt na transição para recebido', () => {
    const nowIso = '2026-12-31T12:00:00.000Z';
    const existingIso = '2026-06-15T10:30:00.000Z';

    const editable = mapOrderExchangeItemsToEditable([
      { name: 'Legado sem data', quantity: 1, value: 300 },
      { name: 'Prometido virou recebido', quantity: 1, value: 50, status: 'promised' },
      { name: 'Recebido com data', quantity: 1, value: 80, status: 'received', receivedAt: existingIso },
      { name: 'Recebido sem data', quantity: 1, value: 90, status: 'received' },
    ]);

    // Simula alternância no diálogo apenas do item prometido -> recebido
    editable[1] = { ...editable[1], status: 'received' };

    const result = buildExchangeItemsForSave(
      editable,
      (raw) => Number(raw.replace(',', '.')),
      nowIso,
    );

    expect(result.error).toBeUndefined();
    expect(result.items).toHaveLength(4);
    // (a) legado sem receivedAt abre e salva sem tocar -> continua received, receivedAt null
    expect(result.items[0]).toMatchObject({ name: 'Legado sem data', status: 'received', receivedAt: null });
    // (b) item promised alternado para received -> ganha carimbo agora
    expect(result.items[1]).toMatchObject({ name: 'Prometido virou recebido', status: 'received', receivedAt: nowIso });
    // (c) item received com receivedAt existente -> preserva o carimbo original
    expect(result.items[2]).toMatchObject({ name: 'Recebido com data', status: 'received', receivedAt: existingIso });
    // (d) item received sem carimbo que já estava recebido -> continua null (sem fabricar data)
    expect(result.items[3]).toMatchObject({ name: 'Recebido sem data', status: 'received', receivedAt: null });
  });

  it('correção 5 (achados A e B): normalizeExchangeItemStatusForEdit preserva undefined/received e normaliza null/inválido para promised', () => {
    expect(normalizeExchangeItemStatusForEdit(undefined)).toBeUndefined();
    expect(normalizeExchangeItemStatusForEdit('received')).toBe('received');
    expect(normalizeExchangeItemStatusForEdit('promised')).toBe('promised');
    expect(normalizeExchangeItemStatusForEdit(null)).toBe('promised');
    expect(normalizeExchangeItemStatusForEdit('recieved')).toBe('promised');
    expect(normalizeExchangeItemStatusForEdit('')).toBe('promised');
    expect(normalizeExchangeItemStatusForEdit(123)).toBe('promised');
  });
});
