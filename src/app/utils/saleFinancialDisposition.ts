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

/**
 * Define se um registro do livro-razão é uma venda monetária válida para indicadores
 * (receita, recebimentos, contas a receber e ticket médio). Permutas não são monetárias.
 */
export function isMonetarySale(sale: Pick<SaleRecord,
  'isFinanciallyVoided' | 'isDeletedFromOrders' | 'isExchange' | 'status' | 'paymentStatus' | 'paidAmount'
>): boolean {
  return sale.isExchange !== true
    && !isSaleFinanciallyVoided(sale)
    && sale.status !== 'cancelled';
}
