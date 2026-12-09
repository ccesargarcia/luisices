import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
} from 'firebase/firestore';
import { db, auth, functions } from '../lib/firebase';
import { httpsCallable } from 'firebase/functions';
import { Order, OrderStatus, SaleRecord } from '../app/types';

const SALES_LEDGER_COLLECTION = 'salesLedger';

/** Consulta completa usada pelos relatórios; paginação visual não deve truncar os totais. */
export function getSalesLedgerQuery(userId: string, scope: 'all' | 'own' | 'assigned') {
  const sales = collection(db, SALES_LEDGER_COLLECTION);
  if (scope === 'all') return query(sales, orderBy('date', 'desc'));
  return query(sales, where(scope === 'own' ? 'userId' : 'assignedTo', '==', userId), orderBy('date', 'desc'));
}

/**
 * Consulta por intervalo de datas para o histórico contábil (evita buscar registros fora do período quando desejado).
 */
export function getSalesLedgerDateRangeQuery(
  userId: string,
  scope: 'all' | 'own' | 'assigned',
  startDateIso: string,
  endDateIso: string
) {
  const sales = collection(db, SALES_LEDGER_COLLECTION);
  if (scope === 'all') {
    return query(
      sales,
      where('date', '>=', startDateIso),
      where('date', '<=', endDateIso),
      orderBy('date', 'desc')
    );
  }
  return query(
    sales,
    where(scope === 'own' ? 'userId' : 'assignedTo', '==', userId),
    where('date', '>=', startDateIso),
    where('date', '<=', endDateIso),
    orderBy('date', 'desc')
  );
}

export const firebaseLedgerService = {
  getCurrentUserId(): string {
    const user = auth.currentUser;
    if (!user) throw new Error('Usuário não autenticado');
    return user.uid;
  },

  /**
   * Converte um pedido em um SaleRecord sanitizado para o Firestore
   */
  mapOrderToSaleRecord(order: Partial<Order> & { id: string }, fallbackUserId?: string): SaleRecord {
    const userId = order.userId || fallbackUserId || this.getCurrentUserId();
    const createdAt = order.createdAt
      ? (typeof order.createdAt === 'string' ? order.createdAt : new Date().toISOString())
      : new Date().toISOString();

    const price = order.isExchange ? 0 : (typeof order.price === 'number' && !isNaN(order.price) ? Math.max(0, order.price) : 0);
    const paidAmount = !order.isExchange && order.payment?.paidAmount && !isNaN(order.payment.paidAmount)
      ? Math.max(0, order.payment.paidAmount)
      : 0;

    return {
      id: order.id,
      orderId: order.id,
      orderNumber: order.orderNumber || '',
      userId,
      assignedTo: order.assignedTo || null as any,
      assignedToName: order.assignedToName || null as any,
      customerId: order.customerId || null,
      customerName: order.customerName || 'Cliente não informado',
      customerPhone: order.customerPhone || null,
      productName: order.productName || 'Produto',
      quantity: order.quantity && order.quantity > 0 ? order.quantity : 1,
      amount: price,
      isExchange: Boolean(order.isExchange),
      paymentStatus: order.payment?.status || 'pending',
      paidAmount,
      paymentMethod: order.payment?.method || null,
      date: createdAt,
      deliveryDate: order.deliveryDate || null as any,
      status: order.status || 'pending',
      isDeletedFromOrders: false,
      notes: order.notes || null,
      tags: order.tags || null,
      createdAt,
      updatedAt: new Date().toISOString(),
    };
  },

  /**
   * Grava ou atualiza uma venda no histórico contábil (Sales Ledger)
   */
  async recordOrderSale(order: Partial<Order> & { id: string }, fallbackUserId?: string): Promise<void> {
    const saleRecord = this.mapOrderToSaleRecord(order, fallbackUserId);
    const saleRef = doc(db, SALES_LEDGER_COLLECTION, saleRecord.id);

    // Remove undefined values
    const cleanData: any = {};
    Object.entries(saleRecord).forEach(([k, v]) => {
      if (v !== undefined) {
        cleanData[k] = v;
      }
    });

    await setDoc(saleRef, cleanData, { merge: true });
  },

  /**
   * Sincroniza a alteração de status do pedido no histórico
   * Se for 'cancelled', a venda é mantida com status 'cancelled' para ser descartada dos cálculos monetários
   */
  async syncOrderStatus(orderId: string, status: OrderStatus): Promise<void> {
    const saleRef = doc(db, SALES_LEDGER_COLLECTION, orderId);
    const snap = await getDoc(saleRef);
    if (!snap.exists()) return;

    await updateDoc(saleRef, {
      status,
      updatedAt: new Date().toISOString(),
    });
  },

  /**
   * Sincroniza alterações gerais do pedido (preço, cliente, pagamento) no histórico
   */
  async syncOrderUpdates(orderId: string, updates: Partial<Order>): Promise<void> {
    const saleRef = doc(db, SALES_LEDGER_COLLECTION, orderId);
    const snap = await getDoc(saleRef);
    if (!snap.exists()) return;

    const existingData = snap.data();
    const isExchange = updates.isExchange !== undefined ? Boolean(updates.isExchange) : Boolean(existingData?.isExchange);
    const payload: any = {
      updatedAt: new Date().toISOString(),
    };

    if (updates.isExchange !== undefined) {
      payload.isExchange = isExchange;
      if (isExchange) {
        payload.amount = 0;
      }
    }
    if (updates.price !== undefined && Number.isFinite(updates.price)) {
      payload.amount = isExchange ? 0 : Math.max(0, updates.price);
    }
    if (updates.status !== undefined) {
      payload.status = updates.status;
    }
    if (updates.customerName !== undefined) {
      payload.customerName = updates.customerName;
    }
    if (updates.customerPhone !== undefined) {
      payload.customerPhone = updates.customerPhone || null;
    }
    if (updates.customerId !== undefined) {
      payload.customerId = updates.customerId || null;
    }
    if (updates.productName !== undefined) {
      payload.productName = updates.productName;
    }
    if (updates.quantity !== undefined) {
      payload.quantity = updates.quantity;
    }
    if (updates.deliveryDate !== undefined) {
      payload.deliveryDate = updates.deliveryDate || null;
    }
    if (updates.assignedTo !== undefined) {
      payload.assignedTo = updates.assignedTo || null;
    }
    if (updates.assignedToName !== undefined) {
      payload.assignedToName = updates.assignedToName || null;
    }
    if (updates.payment) {
      if (updates.payment.status) payload.paymentStatus = updates.payment.status;
      if (updates.payment.paidAmount !== undefined) payload.paidAmount = Math.max(0, updates.payment.paidAmount);
      if (updates.payment.method !== undefined) payload.paymentMethod = updates.payment.method || null;
    }

    await updateDoc(saleRef, payload);
  },

  /**
   * Marca o pedido como removido da visão operacional sem apagar o histórico de faturamento
   */
  async markOrderDeletedFromOrders(orderId: string): Promise<void> {
    const saleRef = doc(db, SALES_LEDGER_COLLECTION, orderId);
    const snap = await getDoc(saleRef);
    if (!snap.exists()) return;

    await updateDoc(saleRef, {
      isDeletedFromOrders: true,
      updatedAt: new Date().toISOString(),
    });
  },

  /**
   * Descarte definitivo de uma venda (por exemplo, erro de digitação ou teste)
   */
  async discardSale(orderId: string): Promise<void> {
    const saleRef = doc(db, SALES_LEDGER_COLLECTION, orderId);
    await deleteDoc(saleRef);
  },

  /**
   * Sincroniza todos os pedidos existentes no Firestore para o salesLedger de forma retroativa
   */
  async syncExistingOrdersToLedger(): Promise<{ synced: number; skipped: number }> {
    let synced = 0;
    let skipped = 0;
    let cursor: string | undefined;
    do {
      const callable = httpsCallable<{ cursor?: string }, {
        synced: number; skipped: number; nextCursor: string | null;
      }>(functions, 'backfillSalesLedger');
      const response = await callable(cursor ? { cursor } : {});
      if (!response.data || !Number.isFinite(response.data.synced) || !Number.isFinite(response.data.skipped)) {
        throw Object.assign(new Error('Resposta inválida ao sincronizar o histórico financeiro.'), { code: 'internal' });
      }
      synced += response.data.synced;
      skipped += response.data.skipped;
      cursor = response.data.nextCursor || undefined;
    } while (cursor);

    return { synced, skipped };
  },
};
