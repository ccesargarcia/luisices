import { beforeEach, describe, expect, it, vi } from 'vitest';

const { handleGetPublicCatalogProducts } = require('../../../functions/orders/catalog');
const mocks = vi.hoisted(() => ({
  settings: vi.fn(), products: vi.fn(), select: vi.fn(), getFirestore: vi.fn(),
}));
const db = {
  doc: vi.fn(() => ({ get: mocks.settings })),
  collection: vi.fn(() => ({ select: mocks.select })),
};

describe('getPublicCatalogProducts callable', () => {
  beforeEach(() => {
    mocks.settings.mockReset().mockResolvedValue({
      exists: true,
      data: () => ({ storePublished: true }),
    });
    mocks.products.mockReset().mockResolvedValue({ docs: [] });
    mocks.select.mockReset().mockImplementation(() => ({ get: mocks.products }));
    mocks.getFirestore.mockReset().mockReturnValue(db);
    db.doc.mockClear();
    db.collection.mockClear();
  });

  it('returns no products and skips the product query when the store is unpublished', async () => {
    mocks.settings.mockResolvedValueOnce({ exists: false, data: () => ({}) });

    await expect(handleGetPublicCatalogProducts({}, {
      getFirestore: mocks.getFirestore,
      isEmulator: true,
    })).resolves.toEqual({ products: [], catalogVersion: null });
    expect(db.collection).not.toHaveBeenCalled();
  });

  it('returns only valid active/paused products with safe fields and cent precision', async () => {
    mocks.products.mockResolvedValueOnce({
      docs: [
        {
          id: 'active-product',
          data: () => ({
            name: 'Caixa personalizada', price: 12.345, status: 'active',
            category: 'Caixas', description: 'Descrição pública',
            imageUrl: '  https://example.com/image.jpg  ', leadTimeDays: 3,
            isCustomizable: false, order: 2, secretInternalField: 'never expose',
          }),
        },
        {
          id: 'paused-product',
          data: () => ({ name: 'Topo de bolo', unitPrice: 20, status: 'paused' }),
        },
        { id: 'hidden-product', data: () => ({ name: 'Oculto', price: 5, status: 'hidden' }) },
        { id: 'invalid-price', data: () => ({ name: 'Sem preço', price: 0, status: 'active' }) },
      ],
    });

    await expect(handleGetPublicCatalogProducts({}, {
      getFirestore: mocks.getFirestore,
      isEmulator: true,
    })).resolves.toEqual({
      catalogVersion: null,
      products: [
        {
          id: 'active-product',
          name: 'Caixa personalizada',
          price: 12.35,
          category: 'Caixas',
          description: 'Descrição pública',
          imageUrl: 'https://example.com/image.jpg',
          images: [{ id: 'legacy-4244df48', url: 'https://example.com/image.jpg' }],
          leadTimeDays: 3,
          badge: undefined,
          isCustomizable: false,
          status: 'active',
          order: 2,
          createdAt: undefined,
        },
        {
          id: 'paused-product',
          name: 'Topo de bolo',
          price: 20,
          category: 'Geral',
          description: '',
          imageUrl: '',
          images: [],
          leadTimeDays: 5,
          badge: undefined,
          isCustomizable: true,
          status: 'paused',
          order: undefined,
          createdAt: undefined,
        },
      ],
    });
    expect(db.collection).toHaveBeenCalledWith('storeProducts');
    expect(mocks.select).toHaveBeenCalledWith(
      'name', 'price', 'unitPrice', 'category', 'description', 'imageUrl', 'photoUrl', 'images', 'galleryRevision',
      'leadTimeDays', 'badge', 'isCustomizable', 'active', 'status', 'order', 'createdAt',
    );
  });

  it('projects only six unique HTTPS gallery images and never exposes Storage paths', async () => {
    const validImages = Array.from({ length: 7 }, (_, index) => ({
      id: `photo-${index}`,
      url: `https://cdn.luisices.com.br/photo-${index}.webp`,
      storagePath: `store/products/private-${index}.webp`,
    }));
    mocks.products.mockResolvedValueOnce({
      docs: [{
        id: 'gallery-product',
        data: () => ({
          name: 'Caixa floral', price: 10, status: 'active', imageUrl: 'https://old.example/cover.webp',
          galleryRevision: 1,
          images: [validImages[0], { ...validImages[0] }, { id: 'http', url: 'http://unsafe.example/photo.webp' }, ...validImages.slice(1)],
        }),
      }],
    });

    const result = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: true });
    expect(result.products[0].images).toEqual(validImages.slice(0, 6).map(({ id, url }) => ({ id, url })));
    expect(result.products[0].imageUrl).toBe(validImages[0].url);
    expect(JSON.stringify(result)).not.toContain('storagePath');
    expect(JSON.stringify(result)).not.toContain('private-');
  });

  it('expõe catalogVersion como campo irmão aditivo no retorno do catalogCore', async () => {
    mocks.settings.mockResolvedValue({
      exists: true,
      data: () => ({ storePublished: true, catalogVersion: 42 }),
    });
    mocks.products.mockResolvedValue({ docs: [] });

    const fresh = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: true });
    expect(fresh).toEqual({ products: [], catalogVersion: 42 });

    const unpublished = await handleGetPublicCatalogProducts({}, {
      getFirestore: () => ({
        doc: () => ({ get: async () => ({ exists: true, data: () => ({ storePublished: false, catalogVersion: 43 }) }) }),
        collection: db.collection,
      }),
      isEmulator: true,
    });
    expect(unpublished).toEqual({ products: [], catalogVersion: 43 });
  });

  it('does not project HTTP legacy covers as active public images', async () => {
    mocks.products.mockResolvedValueOnce({
      docs: [{ id: 'http-legacy', data: () => ({ name: 'Imagem antiga', price: 10, status: 'active', imageUrl: 'http://unsafe.example/old.jpg' }) }],
    });
    const result = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: true });
    expect(result.products[0].imageUrl).toBe('');
    expect(result.products[0].images).toEqual([]);
  });

  it('does not restore legacy photoUrl when a canonical gallery is explicitly empty', async () => {
    mocks.products.mockResolvedValueOnce({
      docs: [{ id: 'cleared-gallery', data: () => ({
        name: 'Produto sem fotos', price: 10, status: 'active',
        photoUrl: 'https://cdn.example/removed-cover.webp', images: [], galleryRevision: 2,
      }) }],
    });
    const result = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: true });
    expect(result.products[0].images).toEqual([]);
    expect(result.products[0].imageUrl).toBe('');
  });

  it('includes only public storefront presentation fields for the HTTP catalog response', async () => {
    mocks.settings.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        storePublished: true,
        catalogBanner: 'https://cdn.luisices.com.br/banner.webp',
        catalogStoreName: 'Luisices',
        privateApiKey: 'must-not-leak',
      }),
    });

    await expect(handleGetPublicCatalogProducts({}, {
      getFirestore: mocks.getFirestore,
      isEmulator: true,
      includeStorefrontSettings: true,
    })).resolves.toMatchObject({
      products: [],
      storefrontSettings: {
        storePublished: true,
        catalogBanner: 'https://cdn.luisices.com.br/banner.webp',
        catalogStoreName: 'Luisices',
      },
    });
    await expect(handleGetPublicCatalogProducts({}, {
      getFirestore: mocks.getFirestore,
      isEmulator: true,
      includeStorefrontSettings: true,
    })).resolves.not.toHaveProperty('storefrontSettings.privateApiKey');
  });

  it('reuses cache when catalogVersion matches and invalidates immediately when it changes', async () => {
    mocks.settings.mockResolvedValue({
      exists: true,
      data: () => ({ storePublished: true, catalogVersion: 1001 }),
    });
    mocks.products.mockResolvedValue({
      docs: [{ id: 'p1', data: () => ({ name: 'Produto v1', price: 10, status: 'active' }) }],
    });

    const first = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: false });
    const second = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: false });
    expect(first.products[0].name).toBe('Produto v1');
    expect(second.products[0].name).toBe('Produto v1');
    expect(db.collection).toHaveBeenCalledTimes(1);

    mocks.settings.mockResolvedValue({
      exists: true,
      data: () => ({ storePublished: true, catalogVersion: 1002 }),
    });
    mocks.products.mockResolvedValue({
      docs: [{ id: 'p1', data: () => ({ name: 'Produto v2', price: 15, status: 'active' }) }],
    });

    const third = await handleGetPublicCatalogProducts({}, { getFirestore: mocks.getFirestore, isEmulator: false });
    expect(third.products[0].name).toBe('Produto v2');
    expect(db.collection).toHaveBeenCalledTimes(2);
  });
});
