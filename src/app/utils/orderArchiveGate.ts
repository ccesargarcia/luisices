import { Order } from '../types';

type OrderArchiveCandidate = {
  status?: Order['status'] | string;
  payment?: { status?: string } | null;
};

/**
 * Retorna true quando o pagamento do pedido está integralmente quitado (`paid`).
 * Pedidos de permuta já nascem com `payment.status === 'paid'`.
 */
export function isOrderPaid(order: Pick<OrderArchiveCandidate, 'payment'> | null | undefined): boolean {
  return order?.payment?.status === 'paid';
}

/**
 * Retorna true quando o pedido foi concluído na produção (`completed`),
 * mas ainda não teve o pagamento integralmente quitado (`payment.status !== 'paid'`).
 */
export function isOrderCompletedUnpaid(order: OrderArchiveCandidate | null | undefined): boolean {
  if (!order) return false;
  return order.status === 'completed' && !isOrderPaid(order);
}

/**
 * Regra de negócio: apenas pedidos simultaneamente concluídos (`completed`)
 * E pagos (`payment.status === 'paid'`) podem ser arquivados.
 */
export function canArchiveOrder(order: OrderArchiveCandidate | null | undefined): boolean {
  if (!order) return false;
  return order.status === 'completed' && isOrderPaid(order);
}

export function getArchiveIneligibleReason(order: OrderArchiveCandidate | null | undefined): string | null {
  if (!order) return 'Pedido indisponível.';
  if (order.status !== 'completed' && !isOrderPaid(order)) {
    return 'Só é possível arquivar pedidos concluídos e pagos.';
  }
  if (order.status !== 'completed') {
    return 'Conclua o pedido antes de arquivar.';
  }
  if (!isOrderPaid(order)) {
    return 'Pedido concluído, mas o pagamento ainda está pendente. Quite o pagamento para arquivar.';
  }
  return null;
}
