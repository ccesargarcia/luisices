import { useCallback, useEffect, useState } from 'react';
import { formatCurrency } from '../app/utils/currency';

export const HIDE_FINANCIAL_VALUES_STORAGE_KEY = 'luisices:hide-financial-values';
const HIDE_FINANCIAL_VALUES_EVENT = 'luisices:hide-financial-values-change';
export const MASKED_CURRENCY_TEXT = 'R$ •••••';

export function readStoredHideFinancialValues(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(HIDE_FINANCIAL_VALUES_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeStoredHideFinancialValues(next: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HIDE_FINANCIAL_VALUES_STORAGE_KEY, String(next));
    window.dispatchEvent(new CustomEvent<boolean>(HIDE_FINANCIAL_VALUES_EVENT, { detail: next }));
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function formatMaskedCurrency(amount: number, hideValues: boolean): string {
  return hideValues ? MASKED_CURRENCY_TEXT : formatCurrency(amount);
}

/**
 * Estado compartilhado para ocultar valores monetários em cartões e na agenda,
 * sincronizado entre componentes na mesma aba e entre janelas/abas (ex.: /agenda/janela).
 */
export function useHideFinancialValues() {
  const [hideValues, setHideValuesState] = useState<boolean>(readStoredHideFinancialValues);

  useEffect(() => {
    const handleCustom = (event: Event) => {
      const customEvent = event as CustomEvent<boolean>;
      if (typeof customEvent.detail === 'boolean') {
        setHideValuesState(customEvent.detail);
      } else {
        setHideValuesState(readStoredHideFinancialValues());
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === HIDE_FINANCIAL_VALUES_STORAGE_KEY) {
        setHideValuesState(event.newValue === 'true');
      }
    };

    window.addEventListener(HIDE_FINANCIAL_VALUES_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(HIDE_FINANCIAL_VALUES_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setHideValues = useCallback((next: boolean) => {
    setHideValuesState(next);
    writeStoredHideFinancialValues(next);
  }, []);

  const toggleHideValues = useCallback(() => {
    setHideValuesState((prev) => {
      const next = !prev;
      writeStoredHideFinancialValues(next);
      return next;
    });
  }, []);

  const maskCurrency = useCallback(
    (amount: number) => formatMaskedCurrency(amount, hideValues),
    [hideValues],
  );

  return {
    hideValues,
    setHideValues,
    toggleHideValues,
    maskCurrency,
  };
}
