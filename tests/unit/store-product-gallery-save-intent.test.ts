import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Núcleo A — item 15: retry de updateStoreProduct com INTENÇÃO de
 * salvamento. Sem intenção, cada tentativa gera um operationId novo e
 * reconstrói `images` do estado RELIDO (remoção de capa = slice(1, 6)
 * relativo): se o commit aplica mas a resposta se perde, salvar de novo
 * remove a SEGUNDA foto e a tombstona. Com a intenção congelada
 * (operationId + revisão base + payload-alvo), o retry reenvia o MESMO
 * commit e o recibo do core responde sem reaplicar.
 *
 * O mock de callable emula o core real (storeProductGalleryCore):
 * recibo por operationId com hash do payload (sem updatedAt), guarda de
 * revisão esperada e tombstones dos paths que saem da galeria.
 */

const ASSET_A = 'a'.repeat(32);
const ASSET_B = 'b'.repeat(32);
const PATH_A = `store/products/store_product_prod1_asset-${ASSET_A}.webp`;
const PATH_B = `store/products/store_product_prod1_asset-${ASSET_B}.webp`;
const PHOTO_A = { id: ASSET_A, url: `https://cdn.luisices.com.br/${PATH_A}`, storagePath: PATH_A };
const PHOTO_B = { id: ASSET_B, url: `https://cdn.luisices.com.br/${PATH_B}`, storagePath: PATH_B };
const PHOTO_C = { id: 'external-c', url: 'https://images.example/c.jpg', storagePath: null };

const mocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
  callable: vi.fn(),
}));

vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'owner-1' } },
  functions: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ path: name })),
  doc: vi.fn((_db: unknown, coll: string, id: string) => ({ id, path: `${coll}/${id}` })),
  getDoc: mocks.getDoc,
  getDocs: vi.fn(),
  addDoc: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  Timestamp: { now: () => 'mock-timestamp' },
  writeBatch: vi.fn(() => ({ set: vi.fn(), update: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) })),
  increment: (n: number) => ({ __incrementSentinel: n }),
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => mocks.callable),
}));

vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: {},
}));

vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error {},
  executeWithGcpFallback: vi.fn(),
}));

import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

describe('Núcleo A — item 15: intenção de salvamento da galeria', () => {
  let product: Record<string, any>;
  let tombstones: string[];
  let receipts: Map<string, { hash: string; result: any }>;
  let loseNextResponse: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    product = {
      name: 'Produto', price: 10, userId: 'owner-1',
      imageUrl: PHOTO_A.url,
      images: [PHOTO_A, PHOTO_B, PHOTO_C],
      galleryRevision: 5,
    };
    tombstones = [];
    receipts = new Map();
    loseNextResponse = true;

    mocks.getDoc.mockImplementation(async () => ({
      exists: () => true,
      data: () => structuredClone(product),
    }));

    mocks.callable.mockImplementation(async (payload: any) => {
      const { updatedAt: _ignored, ...hashableUpdates } = payload.additionalProductUpdates || {};
      const hash = JSON.stringify({
        productId: payload.productId,
        expectedRevision: payload.expectedGalleryRevision,
        images: payload.images,
        additionalProductUpdates: hashableUpdates,
      });
      const prior = receipts.get(payload.operationId);
      if (prior) {
        if (prior.hash !== hash) {
          throw Object.assign(new Error('operationId já foi usado com outros dados.'), { code: 'already-exists' });
        }
        return { data: prior.result };
      }
      if (payload.expectedGalleryRevision !== product.galleryRevision) {
        throw Object.assign(new Error('A galeria mudou em outra sessão.'), { code: 'aborted' });
      }
      const nextPaths = new Set(payload.images.map((image: any) => image.storagePath).filter(Boolean));
      for (const image of product.images) {
        if (image.storagePath && !nextPaths.has(image.storagePath)) tombstones.push(image.storagePath);
      }
      product = {
        ...product,
        ...payload.additionalProductUpdates,
        images: payload.images,
        imageUrl: payload.images[0]?.url,
        galleryRevision: product.galleryRevision + 1,
      };
      const result = { success: true, productId: payload.productId, galleryRevision: product.galleryRevision, catalogVersion: 99 };
      receipts.set(payload.operationId, { hash, result });
      if (loseNextResponse) {
        loseNextResponse = false;
        // O commit APLICOU no servidor, mas a resposta se perdeu.
        throw Object.assign(new Error('resposta perdida'), { code: 'unavailable' });
      }
      return { data: result };
    });
  });

  it('remover a capa com resposta perdida e salvar de novo com a MESMA intenção NÃO apaga a segunda foto', async () => {
    const intent = {
      operationId: 'intent-op-0001',
      expectedGalleryRevision: 5,
      images: [PHOTO_B, PHOTO_C],
    };

    await expect(
      firebaseStoreProductService.updateStoreProduct('prod1', { imageUrl: null }, intent as any),
    ).rejects.toMatchObject({ code: 'unavailable' });
    // O commit aplicou apesar do erro: capa removida, revisão 6.
    expect(product.images.map((image: any) => image.url)).toEqual([PHOTO_B.url, PHOTO_C.url]);
    expect(product.galleryRevision).toBe(6);

    // Retry da MESMA intenção — o produto já foi relido sem a capa.
    await firebaseStoreProductService.updateStoreProduct('prod1', { imageUrl: null }, intent as any);

    expect(product.images.map((image: any) => image.url)).toEqual([PHOTO_B.url, PHOTO_C.url]);
    expect(product.galleryRevision).toBe(6);
    expect(tombstones).toEqual([PATH_A]);
  });

  it('prepareStoreProductGallerySaveIntent congela alvo, revisão base e operationId numa leitura só', async () => {
    const intent = await (firebaseStoreProductService as any).prepareStoreProductGallerySaveIntent('prod1', null);
    expect(intent.expectedGalleryRevision).toBe(5);
    expect(intent.images.map((image: any) => image.url)).toEqual([PHOTO_B.url, PHOTO_C.url]);
    expect(typeof intent.operationId).toBe('string');
    expect(intent.operationId.length).toBeGreaterThanOrEqual(8);

    await expect(
      firebaseStoreProductService.updateStoreProduct('prod1', { imageUrl: null }, intent),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await firebaseStoreProductService.updateStoreProduct('prod1', { imageUrl: null }, intent);
    expect(product.images.map((image: any) => image.url)).toEqual([PHOTO_B.url, PHOTO_C.url]);
    expect(product.galleryRevision).toBe(6);
    expect(tombstones).toEqual([PATH_A]);
  });
});
