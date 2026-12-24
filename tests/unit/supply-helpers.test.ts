import { describe, it, expect } from 'vitest';
import {
  getSupplyStockStatus,
  supplyNeedsAttention,
  computePurchaseHistoryTotals,
  resolveCostSnapshotOnCancel,
} from '../../src/app/utils/supplyHelpers';
import type { PurchaseHistoryItem } from '../../src/app/types';

function makePurchase(overrides: Partial<PurchaseHistoryItem>): PurchaseHistoryItem {
  return {
    id: 'p1',
    userId: 'u1',
    supplyId: 's1',
    supplyName: 'Papel',
    category: 'papeis',
    date: '2026-12-10',
    store: 'Loja',
    quantity: 10,
    unit: 'folha',
    price: 50,
    shippingCost: 0,
    totalPrice: 50,
    unitCost: 5,
    createdAt: '2026-12-10T10:00:00.000Z',
    status: 'active',
    ...overrides,
  };
}

describe('supplyHelpers — Frente B (matriz adversarial)', () => {
  describe('getSupplyStockStatus / supplyNeedsAttention', () => {
    it('classifica estoque zerado sem mínimo configurado como out_of_stock (nunca Em dia)', () => {
      expect(getSupplyStockStatus({ currentStock: 0, minStock: 0, needsReorder: false })).toBe('out_of_stock');
      expect(getSupplyStockStatus({ currentStock: 0, minStock: undefined, needsReorder: false })).toBe('out_of_stock');
      expect(supplyNeedsAttention({ currentStock: 0, minStock: 0 })).toBe(true);
    });

    it('classifica estoque negativo defensivamente como out_of_stock', () => {
      expect(getSupplyStockStatus({ currentStock: -1, minStock: 0 })).toBe('out_of_stock');
    });

    it('classifica estoque positivo igual ou abaixo do mínimo como low_stock', () => {
      expect(getSupplyStockStatus({ currentStock: 5, minStock: 5 })).toBe('low_stock');
      expect(getSupplyStockStatus({ currentStock: 3, minStock: 5 })).toBe('low_stock');
      expect(supplyNeedsAttention({ currentStock: 3, minStock: 5 })).toBe(true);
    });

    it('classifica estoque positivo com needsReorder manual como low_stock', () => {
      expect(getSupplyStockStatus({ currentStock: 100, minStock: 0, needsReorder: true })).toBe('low_stock');
    });

    it('classifica estoque positivo acima do mínimo ou sem mínimo como ok', () => {
      expect(getSupplyStockStatus({ currentStock: 10, minStock: 5, needsReorder: false })).toBe('ok');
      expect(getSupplyStockStatus({ currentStock: 10, minStock: 0, needsReorder: false })).toBe('ok');
      expect(supplyNeedsAttention({ currentStock: 10, minStock: 5 })).toBe(false);
    });

    it('classifica estoque ausente (undefined/null) como not_configured ou low_stock se needsReorder', () => {
      expect(getSupplyStockStatus({ currentStock: undefined, minStock: 0, needsReorder: false })).toBe('not_configured');
      expect(getSupplyStockStatus({ currentStock: null as unknown as number, minStock: 0, needsReorder: false })).toBe('not_configured');
      expect(supplyNeedsAttention({ currentStock: undefined, minStock: 0 })).toBe(false);
      expect(getSupplyStockStatus({ currentStock: undefined, minStock: 0, needsReorder: true })).toBe('low_stock');
      expect(supplyNeedsAttention({ currentStock: undefined, minStock: 0, needsReorder: true })).toBe(true);
    });
  });

  describe('computePurchaseHistoryTotals', () => {
    it('exclui compras canceladas de totalSpent, currentMonthSpent e activeCount preservando cancelledCount', () => {
      const items: PurchaseHistoryItem[] = [
        makePurchase({ id: 'a1', date: '2026-12-01', price: 60, totalPrice: 60, status: 'active' }),
        makePurchase({ id: 'a2', date: '2026-12-20', price: 40, totalPrice: 40, status: 'cancelled' }),
        makePurchase({ id: 'a3', date: '2026-11-15', price: 25, shippingCost: 5, totalPrice: 30, status: 'active' }),
        makePurchase({ id: 'a4', date: '2026-11-20', price: 100, totalPrice: 100, status: undefined }), // legado sem status
      ];

      const totals = computePurchaseHistoryTotals(items, '2026-12');
      expect(totals.totalSpent).toBe(190);
      expect(totals.currentMonthSpent).toBe(60);
      expect(totals.activeCount).toBe(3);
      expect(totals.cancelledCount).toBe(1);
      expect(totals.totalCount).toBe(4);
    });

    it('trata lista vazia e valores NaN/zero com segurança', () => {
      expect(computePurchaseHistoryTotals([], '2026-12')).toEqual({
        totalSpent: 0,
        currentMonthSpent: 0,
        activeCount: 0,
        cancelledCount: 0,
        totalCount: 0,
      });

      const totals = computePurchaseHistoryTotals([
        makePurchase({ id: 'bad', date: '2026-12-05', totalPrice: Number.NaN, price: 0, shippingCost: 0 }),
      ], '2026-12');
      expect(totals.totalSpent).toBe(0);
      expect(totals.activeCount).toBe(1);
    });
  });

  describe('resolveCostSnapshotOnCancel', () => {
    it('prioriza compra ativa mais recente por data e createdAt quando há múltiplas compras', () => {
      const p1 = makePurchase({ id: 'p1', date: '2026-12-01', unitCost: 6, totalPrice: 60, price: 60 });
      const p2 = makePurchase({ id: 'p2', date: '2026-12-20', unitCost: 8, totalPrice: 40, price: 40, quantity: 5 });
      const p3 = makePurchase({ id: 'p3', date: '2026-12-10', unitCost: 7, totalPrice: 70, price: 70 });

      const resolved = resolveCostSnapshotOnCancel('p1', [p1, p2, p3]);
      expect(resolved?.unitCost).toBe(8);
      expect(resolved?.sourcePurchaseId).toBe('p2');
    });

    it('atravessa cadeia de compras canceladas até encontrar o snapshot base pré-compras', () => {
      const pA = makePurchase({
        id: 'pA',
        date: '2026-12-01',
        unitCost: 6,
        status: 'cancelled',
        previousSupplyState: {
          unitCost: 5,
          purchasePrice: 50,
          shippingCost: 0,
          totalPrice: 50,
          packageQuantity: 10,
          supplier: 'Base',
          lastPurchaseDate: '2026-11-01',
          sourcePurchaseId: null,
        },
      });
      const pB = makePurchase({
        id: 'pB',
        date: '2026-12-15',
        unitCost: 8,
        status: 'active',
        previousSupplyState: {
          unitCost: 6,
          purchasePrice: 60,
          shippingCost: 0,
          totalPrice: 60,
          packageQuantity: 10,
          supplier: 'Loja A',
          lastPurchaseDate: '2026-12-01',
          sourcePurchaseId: 'pA',
        },
      });

      const resolved = resolveCostSnapshotOnCancel('pB', [pA, pB]);
      expect(resolved?.unitCost).toBe(5);
      expect(resolved?.supplier).toBe('Base');
      expect(resolved?.sourcePurchaseId).toBeNull();
    });

    it('retorna null para compra legada sem previousSupplyState e sem outra compra ativa', () => {
      const legacy = makePurchase({ id: 'leg', previousSupplyState: null });
      expect(resolveCostSnapshotOnCancel('leg', [legacy])).toBeNull();
    });
  });
});
