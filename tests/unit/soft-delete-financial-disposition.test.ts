import { describe, expect, it } from 'vitest';
import { hasRecordedPayment, isPendingUnpaidOrder } from '../../functions/orders/softDeleteOrderCore.js';

const unpaidOrder = {
  price: 100,
  status: 'pending',
  isExchange: false,
  payment: { status: 'pending', paidAmount: 0, history: null },
};
const unpaidSale = {
  amount: 100,
  status: 'pending',
  isExchange: false,
  paymentStatus: 'pending',
  paidAmount: 0,
};

describe('elegibilidade financeira para soft delete', () => {
  it('aceita pedido e ledger pendentes, sem recebimentos e coerentes', () => {
    expect(isPendingUnpaidOrder(unpaidOrder, unpaidSale)).toBe(true);
  });

  it('não classifica pagamento parcial mesmo se o status estiver incorretamente pendente', () => {
    expect(isPendingUnpaidOrder({
      ...unpaidOrder,
      payment: { status: 'pending', paidAmount: 20, history: [{ amount: 20 }] },
    }, { ...unpaidSale, paidAmount: 20 })).toBe(false);
  });

  it('falha fechado para divergência ou dados financeiros ausentes no ledger', () => {
    expect(isPendingUnpaidOrder(unpaidOrder, { ...unpaidSale, amount: 99 })).toBe(false);
    expect(isPendingUnpaidOrder(unpaidOrder, { ...unpaidSale, paidAmount: undefined })).toBe(false);
    expect(isPendingUnpaidOrder(unpaidOrder, { ...unpaidSale, paymentStatus: undefined })).toBe(false);
    expect(isPendingUnpaidOrder({
      ...unpaidOrder,
      payment: { status: '', paidAmount: 0, history: null },
    }, unpaidSale)).toBe(false);
  });

  it('preserva atividade financeira na história mesmo que o saldo atual seja zero', () => {
    expect(hasRecordedPayment({ paidAmount: 0, history: [{ amount: 25 }, { amount: -25 }] })).toBe(true);
    expect(hasRecordedPayment({ paidAmount: Number.NaN, history: null })).toBe(true);
  });

  it('aceita pedido de valor zero sem permuta para reverter a contagem de pedidos', () => {
    expect(isPendingUnpaidOrder({ ...unpaidOrder, price: 0 }, { ...unpaidSale, amount: 0 })).toBe(true);
  });
});
