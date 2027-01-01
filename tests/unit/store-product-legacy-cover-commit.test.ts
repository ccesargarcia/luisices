import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Correção #499 P2 — capa legada em URL crua do Firebase (com token):
 * a representação que vai pro commit da galeria precisa preservar a URL
 * PERSISTIDA, porque a function compara com a string exata gravada
 * (assertLegacyManagedGalleryImages). A normalização pra CDN é só de
 * exibição. Estes testes cruzam o cliente com a guarda REAL do servidor
 * (functions/orders/storeProductGalleryCore.js).
 */

const RAW_COVER = 'https://firebasestorage.googleapis.com/v0/b/papelaria-dashboard.firebasestorage.app/o/store%2Fproducts%2Fstore_product_prod1_1700000000000.jpg?alt=media&token=token-secreto-1';
const CANONICAL_PHOTO = {
  id: '0123456789abcdef0123456789abcdef',
  url: 'https://cdn.luisices.com.br/store/products/store_product_prod1_asset-0123456789abcdef0123456789abcdef.webp',
  storagePath: 'store/products/store_product_prod1_asset-0123456789abcdef0123456789abcdef.webp',
};

const mocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
  callable: vi.fn(),
  captured: { payload: null as any },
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

// A guarda real do servidor, importada das functions (JS puro).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { assertLegacyManagedGalleryImages } = require('../../functions/orders/storeProductGalleryCore.js');

const STORED = {
  name: 'Produto capa legada',
  price: 10,
  userId: 'owner-1',
  imageUrl: RAW_COVER,
};

describe('Correção #499 P2 — capa legada crua preservada até o commit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (import.meta.env as any).VITE_STORAGE_CDN_URL = 'https://cdn.luisices.com.br';
    mocks.captured.payload = null;
    mocks.callable.mockImplementation(async (payload: any) => {
      mocks.captured.payload = payload;
      return { data: { success: true, productId: 'prod1', galleryRevision: 1, catalogVersion: 2 } };
    });
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ ...STORED }) });
  });

  it('o rascunho do editor preserva a URL persistida da capa (sem reescrever pra CDN)', async () => {
    const draft = await firebaseStoreProductService.getStoreProduct('prod1');
    expect(draft).not.toBeNull();
    expect(draft!.images).toHaveLength(1);
    expect(draft!.images[0].url).toBe(RAW_COVER);
    expect(draft!.images[0].storagePath).toBeNull();
  });

  it('manter a capa e adicionar uma foto: o commit é ACEITO pela guarda do servidor', async () => {
    const draft = await firebaseStoreProductService.getStoreProduct('prod1');
    const images = [draft!.images[0], CANONICAL_PHOTO];
    await firebaseStoreProductService.commitStoreProductGallery('prod1', 0, images, 'op-1');
    const sent = mocks.captured.payload.images;
    expect(sent[0].url).toBe(RAW_COVER);
    expect(() => assertLegacyManagedGalleryImages(sent, { ...STORED })).not.toThrow();
  });

  it('entry legada em STRING dentro de images[] também é preservada e aceita', async () => {
    mocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...STORED, imageUrl: undefined, images: [RAW_COVER] }),
    });
    const draft = await firebaseStoreProductService.getStoreProduct('prod1');
    expect(draft!.images[0].url).toBe(RAW_COVER);
    expect(() => assertLegacyManagedGalleryImages(draft!.images, { ...STORED, images: [RAW_COVER] })).not.toThrow();
  });

  it('a REMOÇÃO de verdade da capa legada continua rejeitada pela guarda (fail-closed)', async () => {
    expect(() => assertLegacyManagedGalleryImages([CANONICAL_PHOTO], { ...STORED }))
      .toThrow(/migrada antes de ser removida/);
  });

  it('trocar a capa via updateStoreProduct usando a forma CDN encontra a MESMA foto e commita a URL persistida', async () => {
    const cdnForm = 'https://cdn.luisices.com.br/store/products/store_product_prod1_1700000000000.jpg';
    await firebaseStoreProductService.updateStoreProduct('prod1', { imageUrl: cdnForm });
    const sent = mocks.captured.payload.images;
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(RAW_COVER);
    expect(() => assertLegacyManagedGalleryImages(sent, { ...STORED })).not.toThrow();
  });
});

describe('Codex #505 — produto nascido só com imageUrl CANÔNICA: editar preservando a foto passa no core', () => {
  const CANONICAL_ASSET_ID = '0123456789abcdef0123456789abcdef';
  const CANONICAL_PATH = `store/products/store_product_prod1_asset-${CANONICAL_ASSET_ID}.webp`;
  const CANONICAL_URL = `https://cdn.luisices.com.br/${CANONICAL_PATH}`;
  const BORN = {
    name: 'Produto nascido só com imageUrl',
    price: 10,
    userId: 'owner-1',
    imageUrl: CANONICAL_URL,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (import.meta.env as any).VITE_STORAGE_CDN_URL = 'https://cdn.luisices.com.br';
    mocks.captured.payload = null;
    mocks.callable.mockImplementation(async (payload: any) => {
      mocks.captured.payload = payload;
      return { data: { success: true, productId: 'prod1', galleryRevision: 1, catalogVersion: 2 } };
    });
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ ...BORN }) });
  });

  it('trocar a capa preservando a foto gerenciada original: o payload é ACEITO pelo normalizeGallery real do core', async () => {
    await firebaseStoreProductService.updateStoreProduct('prod1', { imageUrl: 'https://images.example/capa-nova.jpg' });
    const sent = mocks.captured.payload.images;
    expect(sent.map((image: any) => image.url)).toEqual([
      'https://images.example/capa-nova.jpg',
      CANONICAL_URL,
    ]);
    // A guarda que rejeitava: normalizeGallery recupera o storagePath da
    // URL canônica e exige image.id === assetId do caminho. Com o id
    // legacy-<hash> da normalização, o commit morria em invalid-argument.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { normalizeGallery } = require('../../functions/orders/storeProductGalleryCore.js');
    let normalized: any;
    expect(() => { normalized = normalizeGallery(sent, 'prod1'); }).not.toThrow();
    const preserved = normalized.find((image: any) => image.url === CANONICAL_URL);
    expect(preserved.id).toBe(CANONICAL_ASSET_ID);
    expect(preserved.storagePath).toBe(CANONICAL_PATH);
  });
});
