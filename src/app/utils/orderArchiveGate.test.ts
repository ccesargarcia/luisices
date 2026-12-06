import { describe, expect, it } from 'vitest';
import {
  canArchiveOrder,
  getArchiveIneligibleReason,
  isOrderCompletedUnpaid,
  isOrderPaid,
} from './orderArchiveGate';

describe('orderArchiveGate', () => {
  it('identifica corretamente pedido pago apenas quando payment.status === paid', () => {
    expect(isOrderPaid({ payment: { status: 'paid' } })).toBe(true);
    expect(isOrderPaid({ payment: { status: 'partial' } })).toBe(false);
    expect(isOrderPaid({ payment: { status: 'pending' } })).toBe(false);
    expect(isOrderPaid({ payment: undefined })).toBe(false);
  });

  it('sinaliza warning apenas quando pedido está completed e não está paid', () => {
    expect(isOrderCompletedUnpaid({ status: 'completed', payment: { status: 'pending' } })).toBe(true);
    expect(isOrderCompletedUnpaid({ status: 'completed', payment: { status: 'partial' } })).toBe(true);
    expect(isOrderCompletedUnpaid({ status: 'completed', payment: undefined })).toBe(true);

    expect(isOrderCompletedUnpaid({ status: 'completed', payment: { status: 'paid' } })).toBe(false);
    expect(isOrderCompletedUnpaid({ status: 'in-progress', payment: { status: 'pending' } })).toBe(false);
  });

  it('permite arquivar apenas pedidos concluídos e pagos', () => {
    expect(canArchiveOrder({ status: 'completed', payment: { status: 'paid' } })).toBe(true);
    expect(canArchiveOrder({ status: 'completed', payment: { status: 'pending' } })).toBe(false);
    expect(canArchiveOrder({ status: 'completed', payment: { status: 'partial' } })).toBe(false);
    expect(canArchiveOrder({ status: 'pending', payment: { status: 'paid' } })).toBe(false);
    expect(canArchiveOrder({ status: 'in-progress', payment: { status: 'paid' } })).toBe(false);

    expect(getArchiveIneligibleReason({ status: 'completed', payment: { status: 'paid' } })).toBeNull();
    expect(getArchiveIneligibleReason({ status: 'completed', payment: { status: 'pending' } })).toMatch(/pagamento ainda está pendente/i);
  });
});
