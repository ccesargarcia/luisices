#!/usr/bin/env node
/**
 * Escrita direta desativada. O backfill autorizado usa a callable autenticada
 * backfillSalesLedger e cria apenas registros ausentes.
 */

export function buildSaleLedgerRecord(orderId, raw = {}, nowIso = new Date().toISOString()) {
  const createdAt = raw.createdAt?.toDate
    ? raw.createdAt.toDate().toISOString()
    : (typeof raw.createdAt === 'string' ? raw.createdAt : nowIso);

  const isExchange = Boolean(raw.isExchange);
  const price = !isExchange && typeof raw.price === 'number' && !isNaN(raw.price) ? Math.max(0, raw.price) : 0;
  const paidAmount = !isExchange && raw.payment?.paidAmount && !isNaN(raw.payment.paidAmount)
    ? Math.max(0, raw.payment.paidAmount)
    : 0;

  const saleRecord = {
    id: orderId,
    orderId,
    orderNumber: raw.orderNumber || '',
    userId: raw.userId || 'admin',
    assignedTo: raw.assignedTo || null,
    assignedToName: raw.assignedToName || null,
    customerId: raw.customerId || null,
    customerName: raw.customerName || 'Cliente não informado',
    customerPhone: raw.customerPhone || null,
    productName: raw.productName || 'Produto',
    quantity: raw.quantity && raw.quantity > 0 ? raw.quantity : 1,
    amount: price,
    isExchange,
    paymentStatus: raw.payment?.status || 'pending',
    paidAmount,
    paymentMethod: raw.payment?.method || null,
    date: createdAt,
    deliveryDate: raw.deliveryDate || null,
    status: raw.status || 'pending',
    isDeletedFromOrders: raw.deletedAt != null,
    notes: raw.notes || null,
    tags: raw.tags || null,
    createdAt,
    updatedAt: nowIso,
  };

  const cleanData = {};
  Object.entries(saleRecord).forEach(([k, v]) => {
    if (v !== undefined) cleanData[k] = v;
  });

  return cleanData;
}

export async function syncSalesLedger() {
  throw new Error(
    'A gravação direta do ledger foi desativada. Use o backfill autenticado do histórico financeiro pela aplicação.',
  );
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/'))) {
  syncSalesLedger().catch((err) => {
    console.error(err?.message || err);
    process.exitCode = 1;
  });
}
