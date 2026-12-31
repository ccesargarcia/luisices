import { describe, expect, it } from 'vitest';
import { findTombstonedGalleryPath, normalizeObjectUrls, normalizeUrlToProd } from '../../scripts/store-product-gallery-migration.mjs';

describe('migração de URLs e tombstones da galeria', () => {
  it('força HTTPS ao migrar hosts Dev conhecidos para os destinos de produção', () => {
    expect(normalizeUrlToProd('http://cdn-dev.luisices.com.br/store/photo.webp'))
      .toBe('https://cdn.luisices.com.br/store/photo.webp');
    expect(normalizeUrlToProd('http://luisices-dev.firebasestorage.app/v0/b/luisices-dev.appspot.com/o/photo.webp'))
      .toBe('https://papelaria-dashboard.firebasestorage.app/v0/b/papelaria-dashboard.firebasestorage.app/o/photo.webp');
  });

  it('aborta URLs HTTP de hosts desconhecidos antes de gravar dados', () => {
    expect(() => normalizeObjectUrls({ images: [{ url: 'http://untrusted.example/photo.webp' }] }))
      .toThrow(/domínio não reconhecido/);
  });

  it('encontra paths referenciados que já existem em tombstones de qualquer ambiente', () => {
    const path = `store/products/store_product_p1_asset-${'a'.repeat(32)}.webp`;
    expect(findTombstonedGalleryPath([{ storagePath: path }], new Set([path]))).toBe(path);
    expect(findTombstonedGalleryPath([{ storagePath: path }], new Set())).toBeNull();
  });
});
