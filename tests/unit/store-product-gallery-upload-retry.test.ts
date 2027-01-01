import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
  upload: vi.fn(),
  callable: vi.fn(),
  httpsCallable: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  doc: vi.fn((_db: unknown, collection: string, id: string) => ({ collection, id })),
}));

vi.mock('../../src/lib/firebase', () => ({ db: {}, auth: { currentUser: { uid: 'editor' } }, functions: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(), doc: mocks.doc,
  addDoc: vi.fn(), getDoc: mocks.getDoc, deleteDoc: vi.fn(), setDoc: mocks.setDoc, getDocs: vi.fn(),
  updateDoc: mocks.updateDoc, onSnapshot: vi.fn(), query: vi.fn(), orderBy: vi.fn(),
  Timestamp: { now: () => new Date(0) },
  // Batch funcional como função pura (sobrevive ao resetAllMocks do
  // beforeEach): delega cada op aos mocks avulsos na hora do commit, para
  // os testes continuarem enxergando setDoc/updateDoc como antes. Desde a
  // Fase 1 (status em tempo real), createStoreProduct grava o produto e o
  // incremento de catalogVersion no mesmo batch.
  writeBatch: () => {
    const ops: Array<{ type: 'set' | 'update'; ref: any; data: any; options?: any }> = [];
    return {
      set: (ref: any, data: any, options?: any) => ops.push({ type: 'set', ref, data, options }),
      update: (ref: any, data: any) => ops.push({ type: 'update', ref, data }),
      commit: async () => {
        for (const op of ops) {
          if (op.type === 'set') await mocks.setDoc(op.ref, op.data, op.options);
          else await mocks.updateDoc(op.ref, op.data);
        }
      },
    };
  },
  increment: (n: number) => ({ __incrementSentinel: n }),
}));
vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: { uploadStoreProductGalleryPhoto: mocks.upload, uploadStoreProductPhoto: vi.fn() },
}));
vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class extends Error {}, executeWithGcpFallback: vi.fn(),
}));

import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

describe('uploadStoreProductGalleryPhoto retry', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reuses the uploaded asset, snapshot and operationId after a lost commit response', async () => {
    const file = new File(['image'], 'photo.jpg', { type: 'image/jpeg' });
    mocks.upload.mockResolvedValue({ id: 'a'.repeat(32), url: 'https://cdn.luisices.com.br/photo.webp', storagePath: `store/products/store_product_p1_asset-${'a'.repeat(32)}.webp` });
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ imageUrl: 'https://cdn.luisices.com.br/old.webp', galleryRevision: 4 }) });
    const firstCommit = vi.fn().mockRejectedValueOnce(Object.assign(new Error('response lost'), { code: 'unavailable' })).mockResolvedValue({ data: { success: true } });
    mocks.httpsCallable.mockReturnValue(firstCommit);

    await expect(firebaseStoreProductService.uploadPhoto('p1', file)).rejects.toMatchObject({ code: 'unavailable' });
    await firebaseStoreProductService.uploadPhoto('p1', file);

    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.getDoc).toHaveBeenCalledTimes(1);
    expect(firstCommit).toHaveBeenCalledTimes(2);
    expect(firstCommit.mock.calls[0][0]).toEqual(firstCommit.mock.calls[1][0]);
    expect(firstCommit.mock.calls[0][0]).toMatchObject({ productId: 'p1', expectedGalleryRevision: 4 });
  });

  it('reuses the stable product ID after create succeeded but its acknowledgement was lost', async () => {
    const payload = { name: 'Cartão', price: 4, category: 'Geral' };
    const stableId = 'draft-product-0001';
    const existing = {
      name: 'Cartão', price: 4, category: 'Geral', description: '', imageUrl: null,
      leadTimeDays: 5, badge: null, isCustomizable: true, active: true, status: 'active',
      order: 0, internalProductId: null, userId: 'editor',
    };
    mocks.getDoc
      .mockResolvedValueOnce({ exists: () => false })
      .mockResolvedValueOnce({ exists: () => true, data: () => existing })
      .mockResolvedValueOnce({ exists: () => true, data: () => existing });
    mocks.setDoc.mockResolvedValue(undefined);
    mocks.setDoc.mockRejectedValueOnce(new Error('create acknowledgement lost'));

    await expect(firebaseStoreProductService.createStoreProduct(payload, stableId)).rejects.toThrow('create acknowledgement lost');
    const retry = await firebaseStoreProductService.createStoreProduct(payload, stableId);

    expect(retry.id).toBe(stableId);
    expect(mocks.setDoc).toHaveBeenCalledTimes(2);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.doc).toHaveBeenCalledWith({}, 'storeProducts', stableId);
    expect(mocks.doc).toHaveBeenCalledWith({}, 'storeSettings', 'public');
  });

  it('does not report success when a retried draft payload changed after the first create', async () => {
    const original = { name: 'Cartão', price: 4, category: 'Geral' };
    const existing = {
      name: 'Cartão', price: 4, category: 'Geral', description: '', imageUrl: null,
      leadTimeDays: 5, badge: null, isCustomizable: true, active: true, status: 'active',
      order: 0, internalProductId: null, userId: 'editor',
    };
    mocks.getDoc
      .mockResolvedValueOnce({ exists: () => false })
      .mockResolvedValueOnce({ exists: () => true, data: () => existing });
    mocks.setDoc.mockRejectedValueOnce(new Error('create acknowledgement lost'));

    await expect(firebaseStoreProductService.createStoreProduct(original, 'draft-product-0002')).rejects.toThrow('create acknowledgement lost');
    await expect(firebaseStoreProductService.createStoreProduct({ ...original, name: 'Cartão novo' }, 'draft-product-0002'))
      .rejects.toThrow('já criou um produto com dados diferentes');
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('reuses a created draft after the gallery commit changes its generated image fields', async () => {
    const existing = {
      name: 'Caderno', price: 12, category: 'Papelaria', description: '', imageUrl: 'https://cdn.example/cover.webp',
      images: [{ id: 'cover', url: 'https://cdn.example/cover.webp', storagePath: null }], galleryRevision: 1,
      leadTimeDays: 5, badge: null, isCustomizable: true, active: true, status: 'active',
      order: 0, internalProductId: null, userId: 'editor',
    };
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => existing });
    const result = await firebaseStoreProductService.createStoreProduct({ name: 'Caderno', price: 12, category: 'Papelaria' }, 'draft-product-0003');

    expect(result.id).toBe('draft-product-0003');
    expect(result.galleryRevision).toBe(1);
    expect(result.imageUrl).toBe('https://cdn.example/cover.webp');
    expect(mocks.setDoc).not.toHaveBeenCalled();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('preserves legacy string-array photos when replacing and removing the cover', async () => {
    const oldImages = ['https://cdn.luisices.com.br/first.webp', 'https://cdn.luisices.com.br/second.webp'];
    mocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ imageUrl: oldImages[0], images: oldImages, galleryRevision: 2 }),
    });
    const commit = vi.fn().mockResolvedValue({ data: { success: true } });
    mocks.httpsCallable.mockReturnValue(commit);

    await firebaseStoreProductService.updateStoreProduct('p1', { imageUrl: 'https://cdn.luisices.com.br/new.webp' });
    await firebaseStoreProductService.updateStoreProduct('p1', { imageUrl: null as any });

    expect(commit.mock.calls[0][0].images.map((image: any) => image.url)).toEqual([
      'https://cdn.luisices.com.br/new.webp', ...oldImages,
    ]);
    expect(commit.mock.calls[1][0].images.map((image: any) => image.url)).toEqual([oldImages[1]]);
    expect(commit.mock.calls[0][0].images[1].id).toMatch(/^legacy-/);
    expect(commit.mock.calls[0][0].images[2].id).toBe(commit.mock.calls[1][0].images[0].id);
  });

  it('preserves legacy string-array photos when uploading a new gallery image', async () => {
    const oldImages = ['https://cdn.luisices.com.br/first.webp', 'https://cdn.luisices.com.br/second.webp'];
    const uploadedId = 'a'.repeat(32);
    mocks.upload.mockResolvedValue({
      id: uploadedId,
      url: 'https://cdn.luisices.com.br/uploaded.webp',
      storagePath: `store/products/store_product_p1_asset-${uploadedId}.webp`,
    });
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ images: oldImages, imageUrl: oldImages[0], galleryRevision: 1 }) });
    const commit = vi.fn().mockResolvedValue({ data: { success: true } });
    mocks.httpsCallable.mockReturnValue(commit);

    await firebaseStoreProductService.uploadPhoto('p1', new File(['photo'], 'photo.webp', { type: 'image/webp' }));

    expect(commit.mock.calls[0][0].images.map((image: any) => image.url)).toEqual([
      'https://cdn.luisices.com.br/uploaded.webp', ...oldImages,
    ]);
  });
});
