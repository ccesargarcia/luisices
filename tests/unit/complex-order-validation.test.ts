import { describe, expect, it } from 'vitest';
import {
  validateComplexOrderUpdate,
  assertComplexOrderData,
  buildAuthoritativePaymentHistory,
} from '../../functions/orders/index.js';

const ownerProfile = {
  role: 'user',
  active: true,
  permissions: { orders: { edit: true } },
};

function orderWithItems(count: number) {
  const items = Array.from({ length: count }, (_, index) => ({
    name: `Produto ${index + 1}`,
    quantity: index === 0 ? 2 : 1,
    unitPrice: 10,
    price: index === 0 ? 20 : 10,
  }));
  return {
    userId: 'owner',
    orderNumber: '#2026-1000',
    customerName: 'Cliente',
    productName: 'Produtos',
    quantity: count + 1,
    price: (count + 1) * 10,
    status: 'in-progress',
    items,
    payment: {
      status: 'pending',
      method: 'pix',
      totalAmount: (count + 1) * 10,
      paidAmount: 0,
      remainingAmount: (count + 1) * 10,
    },
    version: 7,
  };
}

describe('validação de edição complexa de pedido no servidor', () => {
  it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
    'aceita total e quantidade exatos com %i item(ns)',
    (count) => {
      const order = orderWithItems(count);
      const next = validateComplexOrderUpdate({
        items: order.items,
        quantity: order.quantity,
        price: order.price,
        payment: order.payment,
      }, order, 'owner', ownerProfile);
      expect(next.items).toHaveLength(count);
      expect(next.quantity).toBe(count + 1);
      expect(next.price).toBe((count + 1) * 10);
    },
  );

  it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
    'rejeita total adulterado com %i item(ns)',
    (count) => {
      const order = orderWithItems(count);
      expect(() => validateComplexOrderUpdate({
        items: order.items,
        quantity: order.quantity,
        price: order.price + 1,
        payment: { ...order.payment, totalAmount: order.price + 1, remainingAmount: order.price + 1 },
      }, order, 'owner', ownerProfile)).toThrow(/quantidade e o total/);
    },
  );

  it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
    'rejeita quantidade adulterada com %i item(ns)',
    (count) => {
      const order = orderWithItems(count);
      expect(() => validateComplexOrderUpdate({
        items: order.items,
        quantity: order.quantity + 1,
        price: order.price,
        payment: order.payment,
      }, order, 'owner', ownerProfile)).toThrow(/quantidade e o total/);
    },
  );

  it('rejeita 21 itens na edição complexa (novo teto de 20)', () => {
    const order = orderWithItems(5);
    const tooMany = orderWithItems(21);
    expect(() => validateComplexOrderUpdate({
      items: tooMany.items,
      quantity: tooMany.quantity,
      price: tooMany.price,
      payment: tooMany.payment,
    }, order, 'owner', ownerProfile)).toThrow(/de 1 a 20 itens/);
  });

  it('aceita permuta com 20 itens recebidos e rejeita com 21 na edição complexa', () => {
    const order = orderWithItems(5);
    const base = {
      items: order.items,
      quantity: order.quantity,
      price: order.price,
      payment: order.payment,
    };
    const exchange = (count: number) => Array.from({ length: count }, (_, i) => ({
      name: `Recebido ${i + 1}`, quantity: 1, value: 10,
    }));
    expect(validateComplexOrderUpdate({ ...base, exchangeItems: exchange(20) }, order, 'owner', ownerProfile)
      .exchangeItems).toHaveLength(20);
    expect(() => validateComplexOrderUpdate({ ...base, exchangeItems: exchange(21) }, order, 'owner', ownerProfile))
      .toThrow(/permuta são inválidos/);
  });

  it('correção 9: tolera status null/inválido legado em updates que não escrevem exchangeItems, mas rejeita escrita nova e create', () => {
    const legacyOrder = {
      ...orderWithItems(5),
      isExchange: true,
      payment: {
        status: 'paid',
        method: null,
        totalAmount: 0,
        paidAmount: 0,
        remainingAmount: 0,
      },
      exchangeItems: [
        { name: 'Item legado null', quantity: 1, value: 50, status: null },
        { name: 'Item legado typo', quantity: 1, value: 30, status: 'recieved' },
      ],
    };

    // Updates que NÃO escrevem exchangeItems devem ser aceitos
    expect(validateComplexOrderUpdate({ status: 'completed' }, legacyOrder, 'owner', ownerProfile).status)
      .toBe('completed');
    expect(validateComplexOrderUpdate({ notes: 'Observação atualizada' }, legacyOrder, 'owner', ownerProfile).notes)
      .toBe('Observação atualizada');
    expect(validateComplexOrderUpdate({ deliveryDate: '2027-02-01' }, legacyOrder, 'owner', ownerProfile).deliveryDate)
      .toBe('2027-02-01');

    // Update que ESCREVE exchangeItems com status null ou inválido deve ser rejeitado
    expect(() => validateComplexOrderUpdate({
      exchangeItems: [{ name: 'Item null', quantity: 1, value: 50, status: null }],
    }, legacyOrder, 'owner', ownerProfile)).toThrow(/permuta são inválidos/);
    expect(() => validateComplexOrderUpdate({
      exchangeItems: [{ name: 'Item inválido', quantity: 1, value: 50, status: 'recieved' }],
    }, legacyOrder, 'owner', ownerProfile)).toThrow(/permuta são inválidos/);

    // Update que ESCREVE exchangeItems válido (incl. item sem status) deve ser aceito
    expect(validateComplexOrderUpdate({
      exchangeItems: [
        { name: 'Item sem status', quantity: 1, value: 50 },
        { name: 'Item prometido', quantity: 1, value: 25, status: 'promised' },
        { name: 'Item recebido', quantity: 1, value: 40, status: 'received' },
      ],
    }, legacyOrder, 'owner', ownerProfile).exchangeItems).toHaveLength(3);

    // Create / assertComplexOrderData direto (sem documento herdado) continua estrito
    expect(() => assertComplexOrderData({
      ...legacyOrder,
      exchangeItems: [{ name: 'Novo null', quantity: 1, value: 50, status: null }],
    }, true)).toThrow(/permuta são inválidos/);
  });

  it('nega usuário sem permissão, perfil inativo e alteração de campo privilegiado', () => {
    const order = orderWithItems(5);
    const updates = { items: order.items, quantity: order.quantity, price: order.price, payment: order.payment };
    expect(() => validateComplexOrderUpdate(updates, order, 'owner', {
      ...ownerProfile, permissions: { orders: { edit: false } },
    })).toThrow(/permissão/);
    expect(() => validateComplexOrderUpdate(updates, order, 'owner', {
      ...ownerProfile, active: false,
    })).toThrow(/permissão/);
    expect(() => validateComplexOrderUpdate({ ...updates, userId: 'attacker' }, order, 'owner', ownerProfile))
      .toThrow(/campos não permitidos/);
  });

  it('rejeita a remoção dos itens ao atualizar totais pela rota complexa', () => {
    const order = orderWithItems(5);
    expect(() => validateComplexOrderUpdate({ items: null, price: order.price + 1 }, order, 'owner', ownerProfile))
      .toThrow(/Não é permitido remover os itens estruturados do pedido/);
  });

  it('aceita permuta somente com pagamento zerado', () => {
    const order = orderWithItems(5);
    const updates = {
      items: order.items,
      isExchange: true,
      payment: { status: 'paid', method: null, totalAmount: 0, paidAmount: 0, remainingAmount: 0 },
    };
    expect(validateComplexOrderUpdate(updates, order, 'owner', ownerProfile).payment)
      .toMatchObject({ totalAmount: 0, paidAmount: 0, remainingAmount: 0 });
    expect(() => validateComplexOrderUpdate({
      ...updates,
      payment: { ...updates.payment, totalAmount: order.price, paidAmount: order.price, remainingAmount: 0 },
    }, order, 'owner', ownerProfile)).toThrow(/valores de pagamento/);
  });

  describe('buildAuthoritativePaymentHistory', () => {
    it('adiciona entrada positiva com a forma de pagamento do novo pagamento ao aumentar o valor pago', () => {
      const prevPayment = {
        status: 'partial',
        method: 'pix',
        totalAmount: 100,
        paidAmount: 40,
        remainingAmount: 60,
        history: [{ amount: 40, date: '2026-01-01', method: 'pix', notes: 'Inicial' }],
      };
      const nextPayment = { paidAmount: 70, method: 'cash' };
      const now = '2026-01-02T10:00:00.000Z';

      const result = buildAuthoritativePaymentHistory(prevPayment, nextPayment, now);
      expect(result.history).toHaveLength(2);
      expect(result.history[1]).toMatchObject({ amount: 30, method: 'cash', date: now });
      expect(result.appendedEntries).toHaveLength(1);
      expect(result.appendedEntries[0]).toMatchObject({ amount: 30, method: 'cash' });
    });

    it('consolida entradas excedentes por forma de pagamento sem perder valor nem classificação', () => {
      // Cria histórico prévio com 55 entradas (todas pix de R$ 1)
      const existingHistory = Array.from({ length: 55 }, (_, i) => ({
        amount: 1,
        date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
        method: 'pix',
        notes: `Parcela ${i + 1}`,
      }));
      const prevPayment = {
        status: 'partial',
        method: 'pix',
        totalAmount: 100,
        paidAmount: 55,
        remainingAmount: 45,
        history: existingHistory,
      };
      const nextPayment = { paidAmount: 60, method: 'cash' };
      const now = '2026-01-26T00:00:00.000Z';

      const result = buildAuthoritativePaymentHistory(prevPayment, nextPayment, now);
      // O documento principal permanece limitado a no máximo 50 eventos
      expect(result.history.length).toBeLessThanOrEqual(50);

      // A primeira entrada consolida os eventos mais antigos por método
      expect(result.history[0]).toMatchObject({
        method: 'pix',
        notes: expect.stringContaining('Consolidação de pagamentos anteriores'),
      });

      // A soma total do histórico consolidado é 100% fiel ao novo valor pago (R$ 60)
      const totalInHistory = result.history.reduce((sum, h) => sum + (h.amount || 0), 0);
      expect(totalInHistory).toBe(60);

      // A última entrada é a nova adição em dinheiro
      expect(result.history[result.history.length - 1]).toMatchObject({ amount: 5, method: 'cash', date: now });
      // A lista de eventos a gravar na subcoleção de auditoria contém a nova entrada completa
      expect(result.appendedEntries).toHaveLength(1);
      expect(result.appendedEntries[0]).toMatchObject({ amount: 5, method: 'cash' });
    });
  });
});
