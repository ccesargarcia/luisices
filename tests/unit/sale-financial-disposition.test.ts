import { describe, expect, it } from 'vitest';
import type { SaleRecord } from '../../src/app/types';
import { isSaleFinanciallyVoided, isMonetarySale } from '../../src/app/utils/saleFinancialDisposition';

const sale = (changes: Partial<SaleRecord> = {}) => ({
  id: 'sale-1', orderId: 'order-1', userId: 'owner', customerName: 'Cliente',
  productName: 'Produto', quantity: 1, amount: 100, paidAmount: 0,
  paymentStatus: 'pending', date: '2026-01-01T00:00:00.000Z',
  status: 'pending', createdAt: '2026-01-01T00:00:00.000Z',
  isDeletedFromOrders: true,
  ...changes,
}) as SaleRecord;

describe('classificação financeira de pedido removido', () => {
  it('reconhece anulacao explícita e compatibilidade segura de legado não pago', () => {
    expect(isSaleFinanciallyVoided(sale({ isFinanciallyVoided: true }))).toBe(true);
    expect(isSaleFinanciallyVoided(sale())).toBe(true);
  });

  it('não confunde remoção operacional com anulação de venda paga ou concluída', () => {
    expect(isSaleFinanciallyVoided(sale({ status: 'completed', paymentStatus: 'paid', paidAmount: 100 }))).toBe(false);
    expect(isSaleFinanciallyVoided(sale({ paymentStatus: 'partial', paidAmount: 25 }))).toBe(false);
    expect(isSaleFinanciallyVoided(sale({ isExchange: true }))).toBe(false);
  });

  it('respeita a decisão negativa explícita mesmo quando os campos legados parecem não pagos', () => {
    expect(isSaleFinanciallyVoided(sale({ isFinanciallyVoided: false }))).toBe(false);
  });

  it('falha fechado quando não há confirmação de valor pago igual a zero', () => {
    expect(isSaleFinanciallyVoided(sale({ paidAmount: undefined as unknown as number }))).toBe(false);
    expect(isSaleFinanciallyVoided(sale({ isDeletedFromOrders: false }))).toBe(false);
  });
});

describe('isMonetarySale (P1-5: permutas fora do ticket médio e receita monetária)', () => {
  it('exclui permutas, pedidos cancelados e pedidos financeiramente anulados', () => {
    expect(isMonetarySale(sale({ isDeletedFromOrders: false, isExchange: true, status: 'completed', paymentStatus: 'paid', amount: 0 }))).toBe(false);
    expect(isMonetarySale(sale({ isDeletedFromOrders: false, isExchange: true, status: 'completed', paymentStatus: 'paid', amount: 100 }))).toBe(false);
    expect(isMonetarySale(sale({ isDeletedFromOrders: false, isExchange: false, status: 'cancelled' }))).toBe(false);
    expect(isMonetarySale(sale({ isFinanciallyVoided: true, isExchange: false, status: 'pending' }))).toBe(false);
  });

  it('inclui vendas monetárias válidas e preserva o ticket médio ao adicionar uma permuta', () => {
    const records: SaleRecord[] = [
      sale({ id: 'm1', isDeletedFromOrders: false, isExchange: false, status: 'completed', amount: 226.88 }),
      sale({ id: 'x1', isDeletedFromOrders: false, isExchange: true, status: 'completed', amount: 0 }),
    ];
    const monetary = records.filter(isMonetarySale);
    const avg = monetary.reduce((s, r) => s + r.amount, 0) / monetary.length;
    expect(monetary).toHaveLength(1);
    expect(avg).toBeCloseTo(226.88, 2);
  });
});
