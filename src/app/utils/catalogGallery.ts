import { toCdnUrl } from './cdnUtils';

export interface PublicCatalogImage {
  id: string;
  url: string;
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
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return;
    } catch { return; }
    seenIds.add(id);
    seenUrls.add(url);
    images.push({ id, url });
  });
  return images.slice(0, 6);
}
