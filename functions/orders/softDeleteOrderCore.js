const { getFirestore } = require('firebase-admin/firestore');
const { HttpsError } = require('../common/runtimeCompat');

function hasDeletePermission(profile, order) {
  const permission = order.isArchived === true
    ? (profile.permissions?.archivedOrders ?? profile.permissions?.orders)
    : profile.permissions?.orders;
  return permission === true || permission?.delete === true;
}

function hasRecordedPayment(payment) {
  if (!payment) return false;
  if (payment.paidAmount !== undefined
    && (!Number.isFinite(payment.paidAmount) || Math.round(payment.paidAmount * 100) !== 0)) return true;
  if (payment.history !== undefined && payment.history !== null && !Array.isArray(payment.history)) return true;
  return Array.isArray(payment.history)
    && payment.history.some((entry) => !Number.isFinite(entry?.amount) || Math.round(entry.amount * 100) !== 0);
}

function isPendingUnpaidOrder(order, sale = null) {
  if (order.isExchange === true
    || !Number.isFinite(order.price)
    || order.price < 0
    || order.status !== 'pending'
    || (order.payment?.status !== undefined && order.payment.status !== 'pending')
    || hasRecordedPayment(order.payment)) return false;

  // Um ledger divergente ou sem dados suficientes é preservado para revisão manual.
  if (sale && (
    sale.isExchange === true
    || sale.status !== 'pending'
    || sale.paymentStatus !== 'pending'
    || sale.paidAmount !== 0
    || !Number.isFinite(sale.amount)
    || Math.round(sale.amount * 100) !== Math.round(order.price * 100)
  )) return false;

  return true;
}

async function handleSoftDeleteOrder(request, firestore = getFirestore()) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Entre na sua conta para remover pedidos.');
  const orderId = request.data?.orderId;
  if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orderId)) {
    throw new HttpsError('invalid-argument', 'Pedido inválido.');
  }

  const db = firestore;
  const orderRef = db.doc(`orders/${orderId}`);
  const saleRef = db.doc(`salesLedger/${orderId}`);
  const profileRef = db.doc(`userProfiles/${uid}`);

  return db.runTransaction(async (transaction) => {
    const [orderSnap, profileSnap] = await Promise.all([
      transaction.get(orderRef),
      transaction.get(profileRef),
    ]);
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Pedido não encontrado.');
    if (!profileSnap.exists) throw new HttpsError('permission-denied', 'Perfil de usuário não encontrado.');

    const order = orderSnap.data() || {};
    const profile = profileSnap.data() || {};
    const authTime = request.auth.token?.auth_time;
    if (profile.active === false) throw new HttpsError('permission-denied', 'Conta inativa.');
    if (profile.tokensValidAfterTime != null
      && (!Number.isFinite(authTime) || authTime <= profile.tokensValidAfterTime)) {
      throw new HttpsError('unauthenticated', 'Sua sessão expirou. Entre novamente.');
    }

    const admin = profile.role === 'admin';
    const owner = order.userId === uid;
    const assignedEmployee = profile.role === 'funcionario' && order.assignedTo === uid;
    if (!admin && (!(owner || assignedEmployee) || !hasDeletePermission(profile, order))) {
      throw new HttpsError('permission-denied', 'Você não tem permissão para excluir este pedido.');
    }

    if (order.deletedAt != null) return { success: true, orderId, alreadyDeleted: true };

    const saleSnap = await transaction.get(saleRef);
    const sale = saleSnap.exists ? saleSnap.data() : null;
    const financiallyVoided = isPendingUnpaidOrder(order, sale);
    const customerRef = financiallyVoided
      && typeof order.customerId === 'string'
      && order.customerId.length > 0
      ? db.doc(`customers/${order.customerId}`)
      : null;
    const customerSnap = customerRef ? await transaction.get(customerRef) : null;

    const currentVersion = order.version === undefined ? 1 : order.version;
    if (!Number.isSafeInteger(currentVersion) || currentVersion < 1) {
      throw new HttpsError('failed-precondition', 'Este pedido tem uma versão inválida e precisa ser corrigido.');
    }
    const now = new Date().toISOString();
    transaction.update(orderRef, {
      deletedAt: new Date(),
      updatedAt: now,
      version: currentVersion + 1,
    });

    if (saleSnap.exists) {
      transaction.update(saleRef, {
        isDeletedFromOrders: true,
        // Persiste também a decisão negativa para impedir que a regra de legado
        // classifique como anulada uma venda que o servidor preservou por cautela.
        isFinanciallyVoided: financiallyVoided,
        updatedAt: now,
      });
    }

    if (customerRef && customerSnap?.exists) {
      const customer = customerSnap.data() || {};
      if (customer.userId !== order.userId) {
        throw new HttpsError('failed-precondition', 'O cliente vinculado não pertence ao mesmo perfil do pedido.');
      }
      const totalOrders = Number.isFinite(customer.totalOrders) ? Math.max(0, Math.floor(customer.totalOrders)) : 0;
      const totalSpentCents = Number.isFinite(customer.totalSpent) ? Math.max(0, Math.round(customer.totalSpent * 100)) : 0;
      const orderPriceCents = Math.max(0, Math.round(order.price * 100));
      transaction.update(customerRef, {
        totalOrders: Math.max(0, totalOrders - 1),
        totalSpent: Math.max(0, totalSpentCents - orderPriceCents) / 100,
      });
    }

    return { success: true, orderId, alreadyDeleted: false };
  });
}

module.exports = { handleSoftDeleteOrder, isPendingUnpaidOrder, hasRecordedPayment };
