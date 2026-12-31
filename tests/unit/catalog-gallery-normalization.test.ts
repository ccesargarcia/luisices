import { describe, expect, it } from 'vitest';
import { isCurrentCatalogProductsCache, normalizeCatalogImages } from '../../src/app/utils/catalogGallery';

describe('normalizeCatalogImages', () => {
  it('rejects pre-gallery cache payloads that cannot prove canonical gallery freshness', () => {
    const oldCache = {
      savedAt: Date.now(),
      products: [{ id: 'p1', images: [{ id: 'old-photo', url: 'https://cdn.example/removed.webp' }] }],
    };
    expect(isCurrentCatalogProductsCache(oldCache)).toBe(false);
    expect(isCurrentCatalogProductsCache({ ...oldCache, version: 2 })).toBe(true);
  });

  it('drop HTTP legacy covers from cached catalog data and keeps safe HTTPS images', () => {
    expect(normalizeCatalogImages([], 'http://legacy.example/product.jpg')).toEqual([]);
    expect(normalizeCatalogImages([
      { id: 'unsafe', url: 'http://legacy.example/photo.jpg', storagePath: 'private/path' },
      { id: 'safe', url: 'https://cdn.example/photo.webp', storagePath: 'private/path' },
    ], 'http://legacy.example/cover.jpg')).toEqual([
      { id: 'safe', url: 'https://cdn.example/photo.webp' },
    ]);
  });

  it('normalizes a legacy HTTPS cover as a one-photo gallery', () => {
    expect(normalizeCatalogImages([], 'https://cdn.example/cover.webp')).toEqual([
      { id: 'legacy-0', url: 'https://cdn.example/cover.webp' },
    ]);
  });

  it('keeps an explicitly empty canonical gallery empty despite a legacy cover', () => {
    expect(normalizeCatalogImages([], 'https://cdn.example/removed.webp', true)).toEqual([]);
  });

  it('rejects legacy stock image URLs from the cover and canonical gallery paths', () => {
    expect(normalizeCatalogImages([], 'https://images.unsplash.com/photo-stock.jpg')).toEqual([]);
    expect(normalizeCatalogImages([
      { id: 'stock', url: 'https://source.unsplash.com/random/800x800' },
      { id: 'stock-dotted', url: 'https://images.unsplash.com./photo-stock.jpg' },
      { id: 'stock-source-dotted', url: 'https://source.unsplash.com./random/800x800' },
    ], '')).toEqual([]);
  });
});
