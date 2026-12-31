import { describe, expect, it } from 'vitest';

const { isPublicStorageUrlForPath, normalizeGallery } = require('../../../functions/orders/storeProductGalleryCore.js');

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

  it('rejects managed URLs whose canonical path belongs to another product', () => {
    expect(() => normalizeGallery([{
      id: '0123456789abcdef0123456789abcdef',
      url: 'https://cdn.luisices.com.br/store/products/store_product_p2_asset-0123456789abcdef0123456789abcdef.webp',
      storagePath: null,
    }], 'p1')).toThrow('O caminho da foto não corresponde ao produto');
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
});
