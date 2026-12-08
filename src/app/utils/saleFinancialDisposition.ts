import type { SaleRecord } from '../types';

/**
 * Anulação financeira explícita tem precedência. A condição legada cobre registros
 * excluídos antes da introdução do campo, mas só quando o ledger confirma pendência
 * e nenhum valor recebido.
 */
export function isSaleFinanciallyVoided(sale: Pick<SaleRecord,
  'isFinanciallyVoided' | 'isDeletedFromOrders' | 'isExchange' | 'status' | 'paymentStatus' | 'paidAmount'
>): boolean {
  if (sale.isFinanciallyVoided === true) return true;
  if (sale.isFinanciallyVoided === false) return false;

  return sale.isDeletedFromOrders === true
    && sale.isExchange !== true
    && sale.status === 'pending'
    && sale.paymentStatus === 'pending'
    && sale.paidAmount === 0;
}
