// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HIDE_FINANCIAL_VALUES_STORAGE_KEY,
  MASKED_CURRENCY_TEXT,
  formatMaskedCurrency,
  readStoredHideFinancialValues,
  writeStoredHideFinancialValues,
} from '../../src/hooks/useHideFinancialValues';

describe('Ocultação de valores financeiros (useHideFinancialValues)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formata valores reais quando visível e mascara para R$ ••••• quando oculto', () => {
    expect(formatMaskedCurrency(150.5, false)).toContain('150,50');
    expect(formatMaskedCurrency(150.5, true)).toBe(MASKED_CURRENCY_TEXT);
  });

  it('persiste e lê o estado em localStorage emitindo evento de sincronização', () => {
    const listener = vi.fn();
    window.addEventListener('luisices:hide-financial-values-change', listener);

    expect(readStoredHideFinancialValues()).toBe(false);
    writeStoredHideFinancialValues(true);

    expect(window.localStorage.getItem(HIDE_FINANCIAL_VALUES_STORAGE_KEY)).toBe('true');
    expect(readStoredHideFinancialValues()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent<boolean>).detail).toBe(true);

    writeStoredHideFinancialValues(false);
    expect(readStoredHideFinancialValues()).toBe(false);

    window.removeEventListener('luisices:hide-financial-values-change', listener);
  });
});
