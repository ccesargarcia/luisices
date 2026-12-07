import { describe, expect, it } from 'vitest';
import { auditOrderData } from '../../scripts/order-integrity-audit-core.mjs';
import { buildSaleLedgerRecord } from '../../scripts/sync-sales-ledger.mjs';

describe('scripts de auditoria e conciliação de pedidos (order-ledger-scripts)', () => {
  describe('auditOrderData — permutas (isExchange)', () => {
    it('não gera falsos positivos para permuta com price > 0 e pagamento zerado (paid ou pending)', () => {
      const baseExchangeOrder = {
        price: 150,
        quantity: 2,
        version: 2,
        pricingMode: 'items',
        unitPrice: null,
        isExchange: true,
        items: [{ name: 'Kit Papelaria', quantity: 2, unitPrice: 75, price: 150 }],
      };

      expect(
        auditOrderData({
          ...baseExchangeOrder,
          payment: {
            totalAmount: 0,
            paidAmount: 0,
            remainingAmount: 0,
            status: 'paid',
            method: null,
          },
        }),
      ).toEqual([]);

      expect(
        auditOrderData({
          ...baseExchangeOrder,
          payment: {
            totalAmount: 0,
            paidAmount: 0,
            remainingAmount: 0,
            status: 'pending',
            method: null,
          },
        }),
      ).toEqual([]);
    });

    it('detecta pagamento inválido em permuta quando totalAmount, paidAmount ou status não estão zerados', () => {
      const issues = auditOrderData({
        price: 150,
        quantity: 1,
        version: 2,
        isExchange: true,
        payment: {
          totalAmount: 150,
          paidAmount: 50,
          remainingAmount: 100,
          status: 'partial',
          method: 'pix',
        },
      });

      const codes = issues.map((issue) => issue.code);
      expect(codes).toContain('payment_total_mismatch');
      expect(codes).toContain('invalid_paid_amount');
      expect(codes).toContain('invalid_remaining_amount');
      expect(codes).toContain('payment_status_mismatch');
    });
  });

  describe('auditOrderData — invariantes de isGift', () => {
    it('aceita pedido normal com item cobrado e item marcado como brinde (isGift: true, unitPrice: 0)', () => {
      const issues = auditOrderData({
        price: 120,
        quantity: 3,
        version: 2,
        pricingMode: 'items',
        unitPrice: null,
        isExchange: false,
        items: [
          { name: 'Planner', quantity: 1, unitPrice: 120, price: 120 },
          { name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true },
        ],
        payment: {
          totalAmount: 120,
          paidAmount: 120,
          remainingAmount: 0,
          status: 'paid',
          method: 'pix',
        },
      });

      expect(issues).toEqual([]);
    });

    it('detecta item brinde com unitPrice > 0 ou subtotal > 0', () => {
      const issues = auditOrderData({
        price: 130,
        quantity: 2,
        version: 2,
        isExchange: false,
        items: [
          { name: 'Planner', quantity: 1, unitPrice: 120, price: 120 },
          { name: 'Adesivo', quantity: 1, unitPrice: 10, price: 10, isGift: true },
        ],
      });

      expect(issues.map((issue) => issue.code)).toContain('gift_item_with_positive_price');
    });

    it('detecta pedido 100% brinde quando não é permuta (!isExchange)', () => {
      const issues = auditOrderData({
        price: 0,
        quantity: 2,
        version: 2,
        isExchange: false,
        items: [{ name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true }],
        payment: {
          totalAmount: 0,
          paidAmount: 0,
          remainingAmount: 0,
          status: 'paid',
          method: null,
        },
      });

      expect(issues.map((issue) => issue.code)).toContain('gift_only_non_exchange_order');
    });

    it('permite pedido 100% brinde quando é permuta (isExchange: true)', () => {
      const issues = auditOrderData({
        price: 0,
        quantity: 2,
        version: 2,
        isExchange: true,
        items: [{ name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true }],
        payment: {
          totalAmount: 0,
          paidAmount: 0,
          remainingAmount: 0,
          status: 'paid',
          method: null,
        },
      });

      expect(issues).toEqual([]);
    });

    it('detecta isGift com tipo não booleano no item', () => {
      const issues = auditOrderData({
        price: 50,
        quantity: 2,
        version: 2,
        items: [
          { name: 'Planner', quantity: 1, unitPrice: 50, price: 50 },
          { name: 'Adesivo', quantity: 1, unitPrice: 0, price: 0, isGift: 'true' },
        ],
      });

      expect(issues.map((issue) => issue.code)).toContain('invalid_order_item');
    });
  });

  describe('buildSaleLedgerRecord (sync-sales-ledger)', () => {
    const fixedNow = '2026-12-07T00:00:00.000Z';

    it('preserva amount, paidAmount e isExchange=false em pedido normal', () => {
      const record = buildSaleLedgerRecord(
        'order-normal-1',
        {
          orderNumber: '#2026-1001',
          userId: 'user-1',
          customerName: 'Maria',
          productName: 'Planner A5',
          quantity: 2,
          price: 180,
          isExchange: false,
          status: 'in-progress',
          createdAt: '2026-12-01T10:00:00.000Z',
          payment: {
            status: 'partial',
            paidAmount: 90,
            method: 'pix',
          },
        },
        fixedNow,
      );

      expect(record).toMatchObject({
        id: 'order-normal-1',
        orderId: 'order-normal-1',
        amount: 180,
        paidAmount: 90,
        isExchange: false,
        paymentStatus: 'partial',
        paymentMethod: 'pix',
        updatedAt: fixedNow,
      });
    });

    it('zera amount e paidAmount e grava isExchange=true em pedido de permuta mesmo com price > 0', () => {
      const record = buildSaleLedgerRecord(
        'order-exchange-1',
        {
          orderNumber: '#2026-1002',
          userId: 'user-1',
          customerName: 'Parceiro',
          productName: 'Kit Brinde',
          quantity: 3,
          price: 250,
          isExchange: true,
          status: 'pending',
          createdAt: '2026-12-02T10:00:00.000Z',
          payment: {
            status: 'paid',
            paidAmount: 250,
            method: 'pix',
          },
        },
        fixedNow,
      );

      expect(record).toMatchObject({
        id: 'order-exchange-1',
        orderId: 'order-exchange-1',
        amount: 0,
        paidAmount: 0,
        isExchange: true,
        paymentStatus: 'paid',
        updatedAt: fixedNow,
      });
    });
  });
});
