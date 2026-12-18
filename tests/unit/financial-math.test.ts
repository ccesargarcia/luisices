import { describe, expect, it } from 'vitest';
import { calculatePaymentBalance, derivePaymentStatus } from '../../src/app/utils/financialMath';

describe('cálculo financeiro de pagamentos', () => {
  it('não considera pedido concluído como pagamento', () => {
    expect(calculatePaymentBalance(120, 0, 'pending')).toEqual({
      paidAmount: 0,
      remainingAmount: 120,
    });
  });

  it('considera quitado apenas quando o status do pagamento é paid', () => {
    expect(calculatePaymentBalance(120, 0, 'paid')).toEqual({
      paidAmount: 120,
      remainingAmount: 0,
    });
  });

  it('arredonda para centavos e limita o recebido ao total', () => {
    expect(calculatePaymentBalance(10.005, 12, 'partial')).toEqual({
      paidAmount: 10.01,
      remainingAmount: 0,
    });
    expect(calculatePaymentBalance(10, 3.335, 'partial')).toEqual({
      paidAmount: 3.34,
      remainingAmount: 6.66,
    });
  });

  it('trata valores negativos ou inválidos como zero', () => {
    expect(calculatePaymentBalance(-10, Number.NaN, 'partial')).toEqual({
      paidAmount: 0,
      remainingAmount: 0,
    });
  });
  it('deriva status do rascunho pelo valor pago contra o total atual', () => {
    // "Pago" selecionado e depois o total aumentou: saldo reabre como parcial.
    expect(derivePaymentStatus(150, 100)).toBe('partial');
    expect(derivePaymentStatus(100, 100)).toBe('paid');
    expect(derivePaymentStatus(100, 120)).toBe('paid');
    expect(derivePaymentStatus(100, 0)).toBe('pending');
    expect(derivePaymentStatus(100, Number.NaN)).toBe('pending');
    expect(derivePaymentStatus(0, 0)).toBe('pending');
  });
});
