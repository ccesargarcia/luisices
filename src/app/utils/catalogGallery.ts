import { toCdnUrl } from './cdnUtils';

export interface PublicCatalogImage {
  id: string;
  url: string;
}

export const CATALOG_PRODUCTS_CACHE_VERSION = 2;

export function isCurrentCatalogProductsCache(value: unknown): value is {
  version: number;
  savedAt: number;
  products: unknown[];
  catalogVersion?: number | string | null;
} {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (value as { version?: unknown }).version === CATALOG_PRODUCTS_CACHE_VERSION);
}

export function normalizeCatalogImages(rawImages: unknown, rawCover: unknown, hasCanonicalGallery = false): PublicCatalogImage[] {
  const values = Array.isArray(rawImages) ? rawImages : [];
  const hasCanonicalObjects = values.some((value) => value && typeof value === 'object' && !Array.isArray(value));
  const candidates = hasCanonicalObjects || hasCanonicalGallery ? values : [rawCover, ...values];
  const images: PublicCatalogImage[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  candidates.forEach((value, index) => {
    const source = typeof value === 'string'
      ? { id: `legacy-${index}`, url: value }
      : value && typeof value === 'object' && !Array.isArray(value)
        ? value as { id?: unknown; url?: unknown }
        : null;
    if (!source || typeof source.url !== 'string') return;
    const url = toCdnUrl(source.url.trim());
    const id = typeof source.id === 'string' && source.id.trim() ? source.id.trim() : `legacy-${index}`;
    if (!url || id.length > 128 || url.length > 2048 || seenIds.has(id) || seenUrls.has(url)) return;
    try {
      const parsed = new URL(url);
      const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password
        || ['images.unsplash.com', 'source.unsplash.com'].includes(hostname)) return;
    } catch { return; }
    seenIds.add(id);
    seenUrls.add(url);
    images.push({ id, url });
  });
  return images.slice(0, 6);
}
