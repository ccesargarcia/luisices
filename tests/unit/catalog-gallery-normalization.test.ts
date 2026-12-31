import { describe, expect, it } from 'vitest';
import { normalizeCatalogImages } from '../../src/app/utils/catalogGallery';

describe('normalizeCatalogImages', () => {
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
});
