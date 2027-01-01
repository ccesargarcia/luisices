import { describe, expect, it } from 'vitest';

const { assertLegacyManagedGalleryImages, isPublicStorageUrlForPath, managedStoragePathFromUrl, normalizeGallery } = require('../../../functions/orders/storeProductGalleryCore.js');

describe('normalizeGallery Storage URL ownership', () => {
  it('derives a canonical managed Storage path when the client sends null', () => {
    const image = {
      id: '0123456789abcdef0123456789abcdef',
      url: 'https://cdn.luisices.com.br/store/products/store_product_p1_asset-0123456789abcdef0123456789abcdef.webp',
      storagePath: null,
    };

    expect(normalizeGallery([image], 'p1')).toEqual([{
      ...image,
      storagePath: 'store/products/store_product_p1_asset-0123456789abcdef0123456789abcdef.webp',
    }]);
  });

  it.each([
    'https://cdn.luisices.com.br./store/products/store_product_p1_asset-0123456789abcdef0123456789abcdef.webp',
    `https://firebasestorage.googleapis.com./v0/b/luisices-dev.appspot.com/o/${encodeURIComponent('store/products/store_product_p1_asset-0123456789abcdef0123456789abcdef.webp')}?alt=media`,
  ])('does not treat managed URL host with a trailing dot as external: %s', (url) => {
    const path = 'store/products/store_product_p1_asset-0123456789abcdef0123456789abcdef.webp';
    expect(normalizeGallery([{ id: '0123456789abcdef0123456789abcdef', url, storagePath: null }], 'p1')[0].storagePath).toBe(path);
    expect(isPublicStorageUrlForPath(url, path, 'luisices-dev.appspot.com')).toBe(true);
  });

  it('rejects managed URLs whose canonical path belongs to another product', () => {
    expect(() => normalizeGallery([{
      id: '0123456789abcdef0123456789abcdef',
      url: 'https://cdn.luisices.com.br/store/products/store_product_p2_asset-0123456789abcdef0123456789abcdef.webp',
      storagePath: null,
    }], 'p1')).toThrow('O caminho da foto não corresponde ao produto');
  });

  it('leaves a noncanonical managed URL for server-side existing-product verification', () => {
    expect(normalizeGallery([{
      id: 'new-photo', url: 'https://cdn.luisices.com.br/new.webp', storagePath: null,
    }], 'p1')).toEqual([{ id: 'new-photo', url: 'https://cdn.luisices.com.br/new.webp', storagePath: null }]);
  });

  it('preserves only managed legacy URLs already present in the current product document', () => {
    const image = { id: 'legacy-first', url: 'https://cdn.luisices.com.br/first.webp', storagePath: null };
    expect(() => assertLegacyManagedGalleryImages([image], { images: [] }))
      .toThrow('Uma foto gerenciada legada só pode ser preservada');
    expect(() => assertLegacyManagedGalleryImages([image], { images: [image] })).not.toThrow();
    expect(() => assertLegacyManagedGalleryImages([image], { photoUrl: image.url })).not.toThrow();
  });

  it('keeps null storagePath for a genuinely external image', () => {
    const image = { id: 'external-photo', url: 'https://images.example/photo.webp', storagePath: null };
    expect(normalizeGallery([image], 'p1')).toEqual([image]);
  });

  it('binds Firebase Storage URLs to the bucket used for metadata validation', () => {
    const path = 'store/products/store_product_p1_asset-0123456789abcdef0123456789abcdef.webp';
    const url = `https://firebasestorage.googleapis.com/v0/b/luisices-dev.appspot.com/o/${encodeURIComponent(path)}?alt=media`;
    expect(isPublicStorageUrlForPath(url, path, 'luisices-dev.appspot.com')).toBe(true);
    expect(isPublicStorageUrlForPath(url, path, 'other-project.appspot.com')).toBe(false);
  });

  it('never classifies managed hostnames with malformed percent-encoding as external', () => {
    expect(managedStoragePathFromUrl('https://cdn.luisices.com.br/%E0%A4%A.webp')).toBe('');
    expect(managedStoragePathFromUrl('https://firebasestorage.googleapis.com/v0/b/luisices-dev.appspot.com/o/%E0%A4%A.webp')).toBe('');
    expect(managedStoragePathFromUrl('https://images.example/photo.webp')).toBeNull();
  });
});
