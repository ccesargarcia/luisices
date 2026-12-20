/**
 * Parses a plain decimal amount using either comma or period as decimal mark.
 *
 * Also accepts the canonical pt-BR grouped form produced by
 * formatDecimalMoneyInput (thousands separator '.' + comma decimals, e.g.
 * '1.234,56' or '1.234.567,89'): that shape is unambiguous, unlike a bare
 * grouped integer ('1.234'), which stays rejected.
 */
export function parseDecimalMoneyInput(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string') return null;

  const normalized = value.trim();
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(normalized)) {
    const parsed = Number(normalized.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (!/^\d+(?:[,.]\d{1,2})?$/.test(normalized)) return null;

  const parsed = Number(normalized.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}
