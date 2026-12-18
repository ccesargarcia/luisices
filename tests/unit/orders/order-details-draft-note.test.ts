import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/lib/firebase', () => ({
  app: {},
  auth: {},
  authPersistenceReady: Promise.resolve(),
  db: {},
  storage: {},
  functions: {},
  realtimeDb: {},
}));

import { buildDraftEditOrderForNote, computeEditPricingState } from '../../../src/app/components/OrderDetailsDialog';
import { Order } from '../../../src/app/types';
import { buildIllustratedNoteWhatsAppMessage, orderToIllustratedNoteQuote } from '../../../src/app/utils/quoteIllustratedNote';

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord-legacy-123',
    orderNumber: '#2026-0099',
    userId: 'user-1',
    customerId: 'cust-1',
    customerName: 'Maria Silva',
    customerPhone: '11999998888',
    productName: 'Caderno Azul (2x), Adesivo (1x)',
    quantity: 3,
    price: 80,
    items: [
      { name: 'Caderno Azul', quantity: 2, unitPrice: 35, isGift: false },
      { name: 'Adesivo', quantity: 1, unitPrice: 10, isGift: false },
    ],
    status: 'pending',
    deliveryDate: '2026-12-20',
    createdAt: '2026-12-06T00:00:00.000Z',
    payment: { status: 'pending', paidAmount: 0, remainingAmount: 80 },
    ...overrides,
  };
}

const baseEditData = {
  customerName: 'Maria Silva',
  customerPhone: '11999998888',
  status: 'pending' as const,
  deliveryDate: '2026-12-20',
  isExchange: false,
  notes: '',
};

describe('buildDraftEditOrderForNote & computeEditPricingState', () => {
  it('preserva preços autoritativos de order.items quando apenas o nome do item é editado', () => {
    // Simula pedido com desconto/preço autoritativo diferente do unitPrice reconstruído no formulário
    const order = makeOrder({
      price: 72,
      items: [
        { name: 'Caderno Azul', quantity: 2, unitPrice: 31, isGift: false },
        { name: 'Adesivo', quantity: 1, unitPrice: 10, isGift: false },
      ],
    });
    const editProductsBaseline = [
      { name: 'Caderno Azul', quantity: '2', unitPrice: '35,00', isGift: false },
      { name: 'Adesivo', quantity: '1', unitPrice: '10,00', isGift: false },
    ];
    const editProducts = [
      { name: 'Caderno Verde Personalizado', quantity: '2', unitPrice: '35,00', isGift: false },
      { name: 'Adesivo Fosco', quantity: '1', unitPrice: '10,00', isGift: false },
    ];

    const pricing = computeEditPricingState({ order, editProducts, editProductsBaseline });
    expect(pricing.editPricingChanged).toBe(false);
    expect(pricing.totalPrice).toBe(72);

    const draft = buildDraftEditOrderForNote({
      order,
      editProducts,
      editPricingChanged: pricing.editPricingChanged,
      totalPrice: pricing.totalPrice,
      editData: baseEditData,
    });

    expect(draft.price).toBe(72);
    expect(draft.quantity).toBe(3);
    expect(draft.productName).toBe('Caderno Verde Personalizado, Adesivo Fosco');
    expect(draft.items).toEqual([
      { name: 'Caderno Verde Personalizado', quantity: 2, unitPrice: 31, isGift: false },
      { name: 'Adesivo Fosco', quantity: 1, unitPrice: 10, isGift: false },
    ]);

    const noteQuote = orderToIllustratedNoteQuote(draft);
    expect(noteQuote.items.map((item) => item.name)).toEqual([
      'Caderno Verde Personalizado',
      'Adesivo Fosco',
    ]);
    expect(noteQuote.items.map((item) => item.unitPrice)).toEqual([31, 10]);
  });

  it('alinha editPricingChanged, totalPrice e prévia da nota quando usuário apaga o nome de um item', () => {
    const order = makeOrder();
    const editProductsBaseline = [
      { name: 'Caderno Azul', quantity: '2', unitPrice: '35,00', isGift: false },
      { name: 'Adesivo', quantity: '1', unitPrice: '10,00', isGift: false },
    ];
    const editProducts = [
      { name: 'Caderno Azul', quantity: '2', unitPrice: '35,00', isGift: false },
      { name: '   ', quantity: '1', unitPrice: '10,00', isGift: false },
    ];

    const pricing = computeEditPricingState({ order, editProducts, editProductsBaseline });
    expect(pricing.editPricingChanged).toBe(true);
    expect(pricing.totalPrice).toBe(70);
    expect(pricing.validProducts).toHaveLength(1);

    const draft = buildDraftEditOrderForNote({
      order,
      editProducts,
      editPricingChanged: pricing.editPricingChanged,
      totalPrice: pricing.totalPrice,
      editData: baseEditData,
    });

    expect(draft.items).toEqual([
      { name: 'Caderno Azul', quantity: 2, unitPrice: 35, isGift: false },
    ]);
    expect(draft.quantity).toBe(2);
    expect(draft.price).toBe(70);
    expect(draft.productName).toBe('Caderno Azul');
  });

  it('usa fallback PEDIDO para orderNumber ausente ou em branco, evitando expor #order.id', () => {
    const legacyWithoutNumber = makeOrder({
      id: 'firestore-raw-id-999',
      orderNumber: undefined,
      items: undefined,
      productName: 'Kit Festa',
      quantity: 2,
      price: 90,
    });

    const draft = buildDraftEditOrderForNote({
      order: legacyWithoutNumber,
      editProducts: [{ name: 'Kit Festa', quantity: '2', unitPrice: '45,00', isGift: false }],
      editPricingChanged: false,
      totalPrice: 90,
      editData: baseEditData,
    });

    expect(draft.orderNumber).toBe('PEDIDO');

    const noteQuote = orderToIllustratedNoteQuote(draft);
    expect(noteQuote.quoteNumber).toBe('PEDIDO');

    const message = buildIllustratedNoteWhatsAppMessage(noteQuote, {});
    expect(message).toContain('do seu pedido no valor total de');
    expect(message).not.toContain('firestore-raw-id-999');

    const blankNumberDraft = buildDraftEditOrderForNote({
      order: makeOrder({ id: 'firestore-raw-id-888', orderNumber: '   ' }),
      editProducts: [
        { name: 'Caderno Azul', quantity: '2', unitPrice: '35,00', isGift: false },
        { name: 'Adesivo', quantity: '1', unitPrice: '10,00', isGift: false },
      ],
      editPricingChanged: false,
      totalPrice: 80,
      editData: baseEditData,
    });
    expect(blankNumberDraft.orderNumber).toBe('PEDIDO');
  });
  it('leva o pagamento parcial selecionado na edição para a nota', () => {
    const order = makeOrder();
    const editProducts = [
      { name: 'Caderno Azul', quantity: '2', unitPrice: '35,00', isGift: false },
      { name: 'Adesivo', quantity: '1', unitPrice: '10,00', isGift: false },
    ];

    const draft = buildDraftEditOrderForNote({
      order,
      editProducts,
      editPricingChanged: false,
      totalPrice: 80,
      editData: {
        ...baseEditData,
        paymentStatus: 'partial' as const,
        paymentMethod: 'pix' as const,
        paidAmount: '30,00',
      },
    });

    expect(draft.payment).toMatchObject({
      status: 'partial',
      method: 'pix',
      totalAmount: 80,
      paidAmount: 30,
      remainingAmount: 50,
    });

    const message = buildIllustratedNoteWhatsAppMessage(orderToIllustratedNoteQuote(draft), {
      pixKey: 'pix@luisices.com.br',
    });
    expect(message).toContain('já pago');
    expect(message).toContain('30,00');
    expect(message).toContain('em aberto');
    expect(message).toContain('50,00');
  });
  it('reabre saldo quando pedido pago é editado com preço maior', () => {
    const order = makeOrder({
      price: 100,
      items: [{ name: 'Caderno Azul', quantity: 1, unitPrice: 100, isGift: false }],
      payment: {
        status: 'paid', method: 'pix', totalAmount: 100, paidAmount: 100,
        remainingAmount: 0, paymentDate: null, notes: null, history: null,
      },
    });
    const draft = buildDraftEditOrderForNote({
      order,
      editProducts: [{ name: 'Caderno Azul', quantity: '1', unitPrice: '150,00', isGift: false }],
      editPricingChanged: true,
      totalPrice: 150,
      editData: {
        ...baseEditData,
        paymentStatus: 'paid' as const,
        paymentMethod: 'pix' as const,
        paidAmount: '100,00',
      },
    });

    expect(draft.payment).toMatchObject({
      status: 'partial', totalAmount: 150, paidAmount: 100, remainingAmount: 50,
    });
    const message = buildIllustratedNoteWhatsAppMessage(orderToIllustratedNoteQuote(draft), {
      pixKey: 'pix@luisices.com.br',
    });
    expect(message).toContain('em aberto');
    expect(message).toContain('50,00');
    expect(message).toContain('Chave Pix');
    expect(message).not.toContain('quitado');
  });
});
