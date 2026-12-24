import type { PurchaseHistoryItem, SupplyItem } from '../types';

export type SupplyStockStatus = 'out_of_stock' | 'low_stock' | 'ok' | 'not_configured';

export interface SupplyCostSnapshot {
  unitCost: number;
  purchasePrice: number;
  shippingCost: number;
  totalPrice: number;
  packageQuantity: number;
  supplier?: string | null;
  lastPurchaseDate?: string | null;
  sourcePurchaseId?: string | null;
}

export interface PurchaseHistoryTotals {
  totalSpent: number;
  currentMonthSpent: number;
  activeCount: number;
  cancelledCount: number;
  totalCount: number;
}

/**
 * Classifica o status de estoque de um insumo sem confundir estoque zerado com "Em dia"
 * quando não houver estoque mínimo configurado, e diferenciando insumos legados sem controle de estoque.
 */
export function getSupplyStockStatus(
  item: Pick<SupplyItem, 'currentStock' | 'minStock' | 'needsReorder'>
): SupplyStockStatus {
  const current = item.currentStock;
  const min = Number(item.minStock) || 0;

  if (current === undefined || current === null) {
    return Boolean(item.needsReorder) ? 'low_stock' : 'not_configured';
  }
  if (Number(current) <= 0) {
    return 'out_of_stock';
  }
  if ((min > 0 && Number(current) <= min) || Boolean(item.needsReorder)) {
    return 'low_stock';
  }
  return 'ok';
}

/**
 * Retorna true quando o insumo exige atenção de reposição (zerado, abaixo do mínimo ou marcado manualmente).
 */
export function supplyNeedsAttention(
  item: Pick<SupplyItem, 'currentStock' | 'minStock' | 'needsReorder'>
): boolean {
  const status = getSupplyStockStatus(item);
  return status === 'out_of_stock' || status === 'low_stock';
}

/**
 * Soma os totais líquidos do histórico de compras, ignorando registros cancelados/estornados
 * mas preservando a contagem de cancelados para auditoria.
 */
export function computePurchaseHistoryTotals(
  items: PurchaseHistoryItem[],
  referenceMonth?: string
): PurchaseHistoryTotals {
  const monthKey = referenceMonth || new Date().toISOString().slice(0, 7);
  let totalSpent = 0;
  let currentMonthSpent = 0;
  let activeCount = 0;
  let cancelledCount = 0;

  for (const item of items) {
    if (item.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    const value = Number(item.totalPrice != null ? item.totalPrice : (Number(item.price) || 0) + (Number(item.shippingCost) || 0));
    const safeValue = Number.isFinite(value) ? value : 0;
    totalSpent += safeValue;
    activeCount += 1;

    if (item.date && item.date.startsWith(monthKey)) {
      currentMonthSpent += safeValue;
    }
  }

  return {
    totalSpent,
    currentMonthSpent,
    activeCount,
    cancelledCount,
    totalCount: items.length,
  };
}

/**
 * Ordenação cronológica decrescente estável para definir qual compra ativa é a mais recente.
 */
export function comparePurchasesDesc(
  a: Pick<PurchaseHistoryItem, 'date' | 'createdAt' | 'id'>,
  b: Pick<PurchaseHistoryItem, 'date' | 'createdAt' | 'id'>
): number {
  const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
  if (dateCmp !== 0) return dateCmp;
  const createdCmp = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  if (createdCmp !== 0) return createdCmp;
  return String(b.id || '').localeCompare(String(a.id || ''));
}

/**
 * Monta um snapshot de custo a partir de um registro de compra.
 */
export function buildCostSnapshotFromPurchase(
  purchase: Pick<PurchaseHistoryItem, 'id' | 'date' | 'store' | 'price' | 'shippingCost' | 'totalPrice' | 'quantity' | 'unitCost'>
): SupplyCostSnapshot {
  const price = Number(purchase.price) || 0;
  const shippingCost = Number(purchase.shippingCost) || 0;
  const totalPrice = purchase.totalPrice != null ? Number(purchase.totalPrice) : price + shippingCost;
  const quantity = Number(purchase.quantity) || 1;
  const unitCost = purchase.unitCost != null
    ? Number(purchase.unitCost)
    : (quantity > 0 ? Math.round((totalPrice / quantity) * 10000) / 10000 : 0);

  return {
    unitCost,
    purchasePrice: price,
    shippingCost,
    totalPrice,
    packageQuantity: quantity,
    supplier: purchase.store || null,
    lastPurchaseDate: purchase.date || null,
    sourcePurchaseId: purchase.id || null,
  };
}

/**
 * Resolve o snapshot de custo a aplicar ao insumo quando uma compra é cancelada:
 * 1. Se houver outras compras ativas do mesmo insumo, usa a compra ativa mais recente.
 * 2. Se não houver compras ativas restantes, segue a cadeia de previousSupplyState
 *    para encontrar o estado base anterior às compras canceladas (sem restaurar uma compra já cancelada).
 * 3. Se for registro legado sem previousSupplyState, retorna null (não sobrescreve o custo atual).
 */
export function resolveCostSnapshotOnCancel(
  cancelledId: string,
  allPurchasesForSupply: PurchaseHistoryItem[]
): SupplyCostSnapshot | null {
  const byId = new Map<string, PurchaseHistoryItem>();
  for (const p of allPurchasesForSupply) {
    byId.set(p.id, p);
  }

  const remainingActive = allPurchasesForSupply
    .filter((p) => p.id !== cancelledId && p.status !== 'cancelled')
    .sort(comparePurchasesDesc);

  if (remainingActive.length > 0) {
    return buildCostSnapshotFromPurchase(remainingActive[0]);
  }

  // Sem compras ativas restantes: segue previousSupplyState evitando apontar para compra cancelada
  const visited = new Set<string>();
  let current: PurchaseHistoryItem | undefined = byId.get(cancelledId);

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    const prev = current.previousSupplyState;
    if (!prev) {
      return null;
    }

    const sourceId = prev.sourcePurchaseId;
    if (!sourceId) {
      return { ...prev, sourcePurchaseId: null };
    }

    const sourcePurchase = byId.get(sourceId);
    if (!sourcePurchase) {
      // A compra de origem não existe mais (ex.: foi removida), então o snapshot salvo é o melhor registro disponível
      return { ...prev, sourcePurchaseId: null };
    }

    if (sourcePurchase.status !== 'cancelled' && sourcePurchase.id !== cancelledId) {
      return buildCostSnapshotFromPurchase(sourcePurchase);
    }

    // Se a compra de origem também está cancelada, recua mais um passo na cadeia
    current = sourcePurchase;
  }

  return null;
}
