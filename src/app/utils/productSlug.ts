/**
 * Utilitário determinístico de slug para links individuais de produtos na loja.
 * Formato canônico: `<nome-normalizado>--<id>` (ou `<id>` se o nome ficar vazio).
 * Mantém paridade exata com `cloudflare/frontend-worker/src/productSlug.js`.
 */

export function slugifyProductName(name: string): string {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

export function buildProductSlug(id: string, name?: string): string {
  const cleanId = String(id || '').trim();
  if (!cleanId) return '';
  const slugName = slugifyProductName(name || '');
  return slugName ? `${slugName}--${cleanId}` : cleanId;
}

export function extractProductIdFromSlug(slug: string): string {
  const raw = String(slug || '').trim();
  if (!raw) return '';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const sepIndex = decoded.lastIndexOf('--');
  if (sepIndex >= 0 && sepIndex + 2 < decoded.length) {
    return decoded.slice(sepIndex + 2);
  }
  return decoded;
}

export function findProductBySlug<T extends { id: string; name?: string }>(
  products: T[],
  slug: string | null | undefined,
): T | null {
  if (!Array.isArray(products) || !slug) return null;
  const raw = String(slug).trim();
  if (!raw) return null;
  const candidateId = extractProductIdFromSlug(raw);
  return (
    products.find((p) => p && (p.id === raw || (candidateId && p.id === candidateId))) ||
    products.find((p) => p && buildProductSlug(p.id, p.name) === raw) ||
    null
  );
}
