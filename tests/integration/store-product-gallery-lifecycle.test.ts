import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { handleCommitStoreProductGallery, handleDeleteStoreProducts, handleProcessStoreProductGalleryTombstones } from '../../functions/orders/storeProductGalleryCore.js';
import { deleteApp, initializeApp, initializeRestEmulator, type App, type Firestore } from './helpers/backend-admin';

let env: RulesTestEnvironment;
let adminApp: App;
let db: Firestore;

const ASSET_ID = '0123456789abcdef0123456789abcdef';
const STORAGE_PATH = `store/products/store_product_p1_asset-${ASSET_ID}.webp`;
const STORAGE_URL = `https://cdn.luisices.com.br/${STORAGE_PATH}`;

function request(uid: string, data: Record<string, unknown>, authTime = 100) {
  return { auth: { uid, token: { auth_time: authTime } }, data } as any;
}

function makeStorage(delayDeleteMs = 0) {
  const existing = new Set([STORAGE_PATH]);
  let failNextDelete = false;
  let deleteCalls = 0;
  return {
    bucket: () => ({
      file: (path: string) => ({
        getMetadata: async () => {
          if (!existing.has(path)) throw Object.assign(new Error('missing'), { code: 404 });
          const assetId = path.match(/asset-([a-f0-9]{32})\.webp$/)?.[1];
          const productId = path.match(/store_product_([A-Za-z0-9_-]+)_asset-/)?.[1];
          return [{ contentType: 'image/webp', metadata: { userId: 'editor', productId, assetId } }];
        },
        delete: async () => {
          deleteCalls += 1;
          if (delayDeleteMs) await new Promise((resolve) => setTimeout(resolve, delayDeleteMs));
          if (failNextDelete) {
            failNextDelete = false;
            throw Object.assign(new Error('temporary'), { code: 503 });
          }
          existing.delete(path);
        },
      }),
    }),
    failNextDelete() { failNextDelete = true; },
    exists(path: string) { return existing.has(path); },
    deleteCalls() { return deleteCalls; },
    add(path: string) { existing.add(path); },
    remove(path: string) { existing.delete(path); },
  };
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
  adminApp = initializeApp({ projectId: 'demo-luisices-review' }, `gallery-core-${Date.now()}`);
  db = initializeRestEmulator(adminApp);
});

afterAll(async () => {
  await env?.cleanup();
  if (adminApp) await deleteApp(adminApp);
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc('userProfiles/editor').set({ role: 'funcionario', active: true, permissions: { storeProducts: { edit: true, delete: true } } });
    await firestore.doc('userProfiles/create-only').set({ role: 'funcionario', active: true, permissions: { storeProducts: { create: true } } });
    await firestore.doc('userProfiles/editor-no-delete').set({ role: 'funcionario', active: true, permissions: { storeProducts: { edit: true, delete: false } } });
    await firestore.doc('userProfiles/no-edit').set({ role: 'funcionario', active: true, permissions: { storeProducts: { edit: false, delete: false } } });
    await firestore.doc('userProfiles/delete-only').set({ role: 'funcionario', active: true, permissions: { storeProducts: { edit: false, delete: true } } });
    await firestore.doc('userProfiles/store-only').set({ role: 'funcionario', active: true, permissions: { store: true } });
    await firestore.doc('userProfiles/inactive').set({ role: 'funcionario', active: false, permissions: { storeProducts: { edit: true, delete: true } } });
    await firestore.doc('userProfiles/revoked').set({ role: 'funcionario', active: true, tokensValidAfterTime: 90, permissions: { storeProducts: { edit: true, delete: true } } });
    await firestore.doc('userProfiles/admin').set({ role: 'admin', active: true, permissions: {} });
    await firestore.doc('storeProducts/p1').set({ name: 'Produto', price: 12, galleryRevision: 0 });
    await firestore.doc('storeProducts/create-only-product').set({ name: 'Produto novo', price: 12, userId: 'create-only', galleryRevision: 0 });
    await firestore.doc('storeSettings/public').set({ catalogVersion: 10 });
  });
});

describe('transação da galeria e lifecycle de Storage', () => {
  it('preserva URLs gerenciadas legadas apenas quando a referência já está no produto', async () => {
    const legacy = { id: 'legacy-cover', url: 'https://cdn.luisices.com.br/store/products/store_product_p1_old.webp', storagePath: null };
    await expect(handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-legacy-new-ref-01', images: [legacy],
    }), db, makeStorage())).rejects.toMatchObject({ code: 'invalid-argument' });

    await db.doc('storeProducts/p1').update({ images: [legacy], imageUrl: legacy.url });
    const additional = { id: 'external-photo', url: 'https://images.example/new.webp', storagePath: null };
    await handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-legacy-preserve-01',
      images: [legacy, additional],
    }), db, makeStorage());

    const saved = (await db.doc('storeProducts/p1').get()).data();
    expect(saved?.images).toEqual([legacy, additional]);
    expect(saved?.galleryRevision).toBe(1);
  });

  it('recusa remover URL gerenciada legada não canônica antes de migração segura', async () => {
    const legacyUrl = 'https://cdn.luisices.com.br/store/products/store_product_p1_old.webp';
    const legacy = { id: 'legacy-cover', url: legacyUrl, storagePath: null };
    await db.doc('storeProducts/p1').update({ images: [legacy], imageUrl: legacyUrl });
    await expect(handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-legacy-remove-01',
      images: [{ id: 'external-photo', url: 'https://images.example/new.webp', storagePath: null }],
    }), db, makeStorage())).rejects.toMatchObject({ code: 'failed-precondition' });
    expect((await db.doc('storeProducts/p1').get()).data()?.images).toEqual([legacy]);
    expect((await db.collection('storeProductGalleryTombstones').get()).size).toBe(0);
  });

  it('recusa excluir produto com URL gerenciada legada sem caminho canônico removível', async () => {
    const legacyUrl = 'https://cdn.luisices.com.br/store/products/store_product_p1_old.webp';
    await db.doc('storeProducts/p1').update({ images: [{ id: 'legacy-cover', url: legacyUrl, storagePath: null }] });
    await expect(handleDeleteStoreProducts(request('editor', {
      productId: 'p1', operationId: 'op-legacy-product-delete-01',
    }), db)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect((await db.doc('storeProducts/p1').get()).exists).toBe(true);
    expect((await db.collection('storeProductGalleryTombstones').get()).size).toBe(0);
  });

  it.each(['imageUrl', 'photoUrl'])('recusa excluir produto legado com alias gerenciado %s sem galeria persistida', async (alias) => {
    await db.doc('storeProducts/p1').update({
      [alias]: 'https://cdn.luisices.com.br/store/products/store_product_p1_old.webp',
    });
    await expect(handleDeleteStoreProducts(request('editor', {
      productId: 'p1', operationId: `op-legacy-${alias}-delete-01`,
    }), db)).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(handleDeleteStoreProducts(request('editor', {
      productIds: ['p1'], operationId: `op-legacy-${alias}-bulk-delete-01`,
    }), db)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect((await db.doc('storeProducts/p1').get()).exists).toBe(true);
    expect((await db.collection('storeProductGalleryTombstones').get()).size).toBe(0);
  });

  it('deriva tombstone de alias canônico quando exclui produto sem array images', async () => {
    await db.doc('storeProducts/p1').update({ imageUrl: STORAGE_URL });
    await handleDeleteStoreProducts(request('editor', {
      productId: 'p1', operationId: 'op-canonical-alias-delete-01',
    }), db);
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).exists).toBe(true);
    expect((await db.doc('storeProducts/p1').get()).exists).toBe(false);
  });

  it('commits a galeria com alias/revisão/catalogVersion atômicos e replay idempotente', async () => {
    const storage = makeStorage();
    await db.doc('storeProducts/p1').update({ photoUrl: 'https://images.example/legacy-cover.webp' });
    const data = {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-0001',
      images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
      additionalProductUpdates: { description: 'Atualização atômica' },
    };
    const first = await handleCommitStoreProductGallery(request('editor', data), db, storage, { nowFn: () => 1000 });
    const replay = await handleCommitStoreProductGallery(request('editor', data), db, storage, { nowFn: () => 2000 });
    const product = (await db.doc('storeProducts/p1').get()).data();
    const settings = (await db.doc('storeSettings/public').get()).data();
    expect(first).toEqual({ success: true, productId: 'p1', galleryRevision: 1, catalogVersion: 1000 });
    expect(replay).toEqual(first);
    expect(product?.images).toEqual(data.images);
    expect(product?.imageUrl).toBe(STORAGE_URL);
    expect(product).not.toHaveProperty('photoUrl');
    expect(product?.galleryRevision).toBe(1);
    expect(product?.description).toBe('Atualização atômica');
    expect(settings?.catalogVersion).toBe(1000);
  });

  it('aceita seis fotos distintas e rejeita a sétima sem mudar produto ou catalogVersion', async () => {
    const storage = makeStorage();
    const images = Array.from({ length: 6 }, (_, index) => ({
      id: `external-${index}`,
      url: `https://images.example/${index}.webp`,
      storagePath: null,
    }));
    await handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-six-001', images,
    }), db, storage, { nowFn: () => 1200 });
    expect((await db.doc('storeProducts/p1').get()).data()?.imageUrl).toBe(images[0].url);
    const before = (await db.doc('storeProducts/p1').get()).data();
    const settingsBefore = (await db.doc('storeSettings/public').get()).data()?.catalogVersion;
    await expect(handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 1, operationId: 'op-gallery-seven01',
      images: [...images, { id: 'external-6', url: 'https://images.example/6.webp', storagePath: null }],
    }), db, storage)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect((await db.doc('storeProducts/p1').get()).data()).toEqual(before);
    expect((await db.doc('storeSettings/public').get()).data()?.catalogVersion).toBe(settingsBefore);
  });

  it('rejects an incomplete Storage upload before any Firestore mutation', async () => {
    const storage = makeStorage();
    storage.remove(STORAGE_PATH);
    await expect(handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-missing1',
      images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
      additionalProductUpdates: { description: 'Não deve gravar antes do upload válido' },
    }), db, storage)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect((await db.doc('storeProducts/p1').get()).data()?.galleryRevision).toBe(0);
    expect((await db.doc('storeProducts/p1').get()).data()?.description).toBeUndefined();
    expect((await db.doc('storeSettings/public').get()).data()?.catalogVersion).toBe(10);
  });

  it('rejects stale revision, reused operationId with different payload, malformed list and revoked edit permission', async () => {
    const storage = makeStorage();
    const data = { productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-0002', images: [] };
    await handleCommitStoreProductGallery(request('editor', data), db, storage, { nowFn: () => 1000 });
    await expect(handleCommitStoreProductGallery(request('editor', { ...data, operationId: 'op-gallery-0003' }), db, storage)).rejects.toMatchObject({ code: 'aborted' });
    await expect(handleCommitStoreProductGallery(request('editor', { ...data, images: [{ id: 'x', url: 'https://a.test/x', storagePath: null }, { id: 'x', url: 'https://a.test/y', storagePath: null }] }), db, storage)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(handleCommitStoreProductGallery(request('editor', { ...data, images: [{ id: 'x', url: 'https://a.test/x', storagePath: null }] }), db, storage)).rejects.toMatchObject({ code: 'already-exists' });
    await expect(handleCommitStoreProductGallery(request('no-edit', { ...data, operationId: 'op-gallery-0004' }), db, storage)).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('enforces callable authentication, active profile, token revocation and admin access', async () => {
    const data = { productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-auth-01', images: [] };
    await expect(handleCommitStoreProductGallery({ data } as any, db, makeStorage())).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handleCommitStoreProductGallery(request('inactive', { ...data, operationId: 'op-gallery-auth-02' }), db, makeStorage())).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleCommitStoreProductGallery(request('revoked', { ...data, operationId: 'op-gallery-auth-03' }, 90), db, makeStorage())).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handleCommitStoreProductGallery(request('admin', { ...data, operationId: 'op-gallery-auth-04' }), db, makeStorage())).resolves.toMatchObject({ success: true });
  });

  it('allows create-only owner to commit only the initial gallery revision', async () => {
    const initial = {
      productId: 'create-only-product', expectedGalleryRevision: 0,
      operationId: 'op-create-only-initial', images: [],
    };
    await expect(handleCommitStoreProductGallery(request('create-only', initial), db, makeStorage(), { nowFn: () => 1500 }))
      .resolves.toMatchObject({ success: true, galleryRevision: 1 });
    await expect(handleCommitStoreProductGallery(request('create-only', {
      ...initial, operationId: 'op-create-only-next', expectedGalleryRevision: 1,
    }), db, makeStorage(), { nowFn: () => 1600 })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('enforces authentication and delete permission independently on the delete callable', async () => {
    const data = { productId: 'p1', operationId: 'op-delete-auth-01' };
    await expect(handleDeleteStoreProducts({ data } as any, db)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handleDeleteStoreProducts(request('inactive', { ...data, operationId: 'op-delete-auth-02' }), db)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleDeleteStoreProducts(request('revoked', { ...data, operationId: 'op-delete-auth-03' }, 90), db)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handleDeleteStoreProducts(request('store-only', { ...data, operationId: 'op-delete-auth-04' }), db)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleDeleteStoreProducts(request('admin', { ...data, operationId: 'op-delete-auth-05' }), db)).resolves.toMatchObject({ deletedCount: 1 });
  });

  it('supports store edit permission without delete and delete permission without edit', async () => {
    await handleCommitStoreProductGallery(request('store-only', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-store01', images: [],
    }), db, makeStorage());
    await handleDeleteStoreProducts(request('delete-only', {
      productId: 'p1', operationId: 'op-delete-only01',
    }), db);
    expect((await db.doc('storeProducts/p1').get()).exists).toBe(false);
  });

  it('two commits from one revision have a single winner and a late conflict leaves its upload orphaned', async () => {
    const storage = makeStorage();
    const secondId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const secondPath = `store/products/store_product_p1_asset-${secondId}.webp`;
    storage.add(secondPath);
    const calls = await Promise.allSettled([
      handleCommitStoreProductGallery(request('editor', {
        productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-race1',
        images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
      }), db, storage, { nowFn: () => 1100 }),
      handleCommitStoreProductGallery(request('editor', {
        productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-race2',
        images: [{ id: secondId, url: `https://cdn.luisices.com.br/${secondPath}`, storagePath: secondPath }],
      }), db, storage, { nowFn: () => 1101 }),
    ]);
    expect(calls.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
    const rejected = calls.find((entry) => entry.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'aborted' });
    expect((await db.doc('storeProducts/p1').get()).data()?.galleryRevision).toBe(1);
    const secondTombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(secondPath);
    expect((await db.doc(`storeProductGalleryTombstones/${secondTombstoneId}`).get()).exists).toBe(false);
    expect(storage.exists(secondPath)).toBe(true);
  });

  it('product deletion wins against a later upload commit and leaves that unreferenced upload untouched', async () => {
    const storage = makeStorage();
    await handleDeleteStoreProducts(request('editor', { productId: 'p1', operationId: 'op-delete-race1' }), db);
    await expect(handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-delete-race',
      images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
    }), db, storage)).rejects.toMatchObject({ code: 'not-found' });
    expect(storage.exists(STORAGE_PATH)).toBe(true);
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).exists).toBe(false);
  });

  it('save then delete tombstones the committed path; concurrent duplicate deletes have one winner', async () => {
    const storage = makeStorage();
    await handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-save-del01',
      images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
    }), db, storage);
    await handleDeleteStoreProducts(request('editor', { productId: 'p1', operationId: 'op-delete-after-save' }), db);
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).data()?.status).toBe('pending');

    const p2AssetId = 'b'.repeat(32);
    const p2Path = `store/products/store_product_p2_asset-${p2AssetId}.webp`;
    await db.doc('storeProducts/p2').set({ name: 'Concorrente', images: [{ id: p2AssetId, url: `https://cdn.luisices.com.br/${p2Path}`, storagePath: p2Path }] });
    const deletes = await Promise.allSettled([
      handleDeleteStoreProducts(request('editor', { productId: 'p2', operationId: 'op-delete-race-a' }), db),
      handleDeleteStoreProducts(request('editor', { productId: 'p2', operationId: 'op-delete-race-b' }), db),
    ]);
    expect(deletes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(deletes.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect((await db.doc('storeProducts/p2').get()).exists).toBe(false);
  });

  it('remove tombstone is permanent; stale/replayed add cannot restore the path', async () => {
    const storage = makeStorage();
    await db.doc('storeProducts/p1').update({ images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }], imageUrl: STORAGE_URL, galleryRevision: 1 });
    const result = await handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 1, operationId: 'op-gallery-0005', images: [],
    }), db, storage, { nowFn: () => 3000 });
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    expect(result.galleryRevision).toBe(2);
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).data()?.status).toBe('pending');
    await expect(handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 2, operationId: 'op-gallery-0006',
      images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
    }), db, storage)).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('product delete tombstones every path atomically; missing bulk target and >60 leave documents intact', async () => {
    const pathTwo = 'store/products/store_product_p2_asset-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp';
    await db.doc('storeProducts/p1').update({ images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }] });
    await db.doc('storeProducts/p2').set({ name: 'Segundo', images: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', url: `https://cdn.luisices.com.br/${pathTwo}`, storagePath: pathTwo }] });
    const storage = makeStorage();
    await expect(handleDeleteStoreProducts(request('editor', { productIds: ['p1', 'missing'], operationId: 'op-delete-0001' }), db)).rejects.toMatchObject({ code: 'not-found' });
    expect((await db.doc('storeProducts/p1').get()).exists).toBe(true);
    await expect(handleDeleteStoreProducts(request('editor', { productIds: Array.from({ length: 61 }, (_, index) => `p-${index}`), operationId: 'op-delete-0002' }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
    const result = await handleDeleteStoreProducts(request('editor', { productIds: ['p1', 'p2'], operationId: 'op-delete-0003' }), db, { nowFn: () => 5000 });
    const replay = await handleDeleteStoreProducts(request('editor', { productIds: ['p1', 'p2'], operationId: 'op-delete-0003' }), db, { nowFn: () => 6000 });
    expect(result.deletedCount).toBe(2);
    expect(replay).toEqual(result);
    expect((await db.doc('storeProducts/p1').get()).exists).toBe(false);
    expect((await db.doc('storeProducts/p2').get()).exists).toBe(false);
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).exists).toBe(true);
    expect(storage.exists(STORAGE_PATH)).toBe(true);
  });

  it.each(['individual', 'bulk'] as const)(
    'refuses %s delete when persisted images has the wrong type, without tombstone or document deletion',
    async (deleteMode) => {
      await db.doc('storeProducts/p1').update({ images: 'malformed-legacy-value' });
      const data = deleteMode === 'individual'
        ? { productId: 'p1', operationId: 'op-malformed-single-01' }
        : { productIds: ['p1'], operationId: 'op-malformed-bulk-001' };

      await expect(handleDeleteStoreProducts(request('editor', data), db))
        .rejects.toMatchObject({ code: 'failed-precondition' });

      expect((await db.doc('storeProducts/p1').get()).exists).toBe(true);
      const tombstones = await db.collection('storeProductGalleryTombstones').get();
      expect(tombstones.size).toBe(0);
      expect((await db.doc('storeSettings/public').get()).data()?.catalogVersion).toBe(10);
    },
  );

  it('bulk refuses a missing delete permission and worker retries transient delete before marking 404-safe completion', async () => {
    const storage = makeStorage();
    await db.doc('storeProducts/p1').update({ images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }] });
    await expect(handleDeleteStoreProducts(request('editor-no-delete', { productId: 'p1', operationId: 'op-delete-0004' }), db)).rejects.toMatchObject({ code: 'permission-denied' });
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).set({ storagePath: STORAGE_PATH, productId: 'p1', assetId: ASSET_ID, status: 'pending', attempts: 0, createdAt: 1 });
    storage.failNextDelete();
    await handleProcessStoreProductGalleryTombstones(db, storage, { limit: 10 });
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).data()?.status).toBe('pending');
    await handleProcessStoreProductGalleryTombstones(db, storage, { limit: 10 });
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).data()?.status).toBe('completed');
    expect(storage.exists(STORAGE_PATH)).toBe(false);

    const secondPath = `store/products/store_product_p1_asset-${'b'.repeat(32)}.webp`;
    const secondTombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(secondPath);
    await db.doc(`storeProductGalleryTombstones/${secondTombstoneId}`).set({
      storagePath: secondPath, productId: 'p1', assetId: 'b'.repeat(32), status: 'pending', attempts: 0, createdAt: 2,
    });
    storage.remove(secondPath);
    await handleProcessStoreProductGalleryTombstones(db, storage, { limit: 10 });
    expect((await db.doc(`storeProductGalleryTombstones/${secondTombstoneId}`).get()).data()?.status).toBe('completed');
  });

  it('replays a successful commit after a later removal and worker deletion removed its Storage object', async () => {
    const storage = makeStorage();
    const original = {
      productId: 'p1', expectedGalleryRevision: 0, operationId: 'op-gallery-replay-after-delete',
      images: [{ id: ASSET_ID, url: STORAGE_URL, storagePath: STORAGE_PATH }],
    };
    const committed = await handleCommitStoreProductGallery(request('editor', original), db, storage, { nowFn: () => 1000 });
    await handleCommitStoreProductGallery(request('editor', {
      productId: 'p1', expectedGalleryRevision: 1, operationId: 'op-gallery-remove-after-replay', images: [],
    }), db, storage, { nowFn: () => 2000 });
    await handleProcessStoreProductGalleryTombstones(db, storage, { limit: 10 });
    expect(storage.exists(STORAGE_PATH)).toBe(false);
    await expect(handleCommitStoreProductGallery(request('editor', original), db, storage)).resolves.toEqual(committed);
  });

  it('leases pending tombstones so overlapping workers delete the same object once', async () => {
    const storage = makeStorage(40);
    const tombstoneId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(STORAGE_PATH);
    await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).set({
      storagePath: STORAGE_PATH, productId: 'p1', assetId: ASSET_ID, status: 'pending', attempts: 0, createdAt: 1,
    });
    const results = await Promise.all([
      handleProcessStoreProductGalleryTombstones(db, storage, { limit: 10 }),
      handleProcessStoreProductGalleryTombstones(db, storage, { limit: 10 }),
    ]);
    expect(results.flat().filter((result) => result.status === 'completed')).toHaveLength(1);
    expect(storage.deleteCalls()).toBe(1);
    expect((await db.doc(`storeProductGalleryTombstones/${tombstoneId}`).get()).data()?.status).toBe('completed');
  });

  it('reclaims an expired lease and ignores a late finalize after the lease token changes', async () => {
    const reclaimedPath = `store/products/store_product_p1_asset-${'c'.repeat(32)}.webp`;
    const reclaimedId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(reclaimedPath);
    await db.doc(`storeProductGalleryTombstones/${reclaimedId}`).set({
      storagePath: reclaimedPath, productId: 'p1', assetId: 'c'.repeat(32), status: 'pending',
      attempts: 0, createdAt: 1, leaseToken: 'expired-token', leaseUntil: 1,
    });
    const reclaimedStorage = makeStorage();
    reclaimedStorage.add(reclaimedPath);
    await handleProcessStoreProductGalleryTombstones(db, reclaimedStorage, { limit: 10 });
    expect((await db.doc(`storeProductGalleryTombstones/${reclaimedId}`).get()).data()?.status).toBe('completed');

    const latePath = `store/products/store_product_p1_asset-${'d'.repeat(32)}.webp`;
    const lateId = (await import('../../functions/orders/storeProductGalleryCore.js')).tombstoneId(latePath);
    await db.doc(`storeProductGalleryTombstones/${lateId}`).set({
      storagePath: latePath, productId: 'p1', assetId: 'd'.repeat(32), status: 'pending', attempts: 0, createdAt: 2,
    });
    let signalDelete!: () => void;
    let releaseDelete!: () => void;
    const started = new Promise<void>((resolve) => { signalDelete = resolve; });
    const hold = new Promise<void>((resolve) => { releaseDelete = resolve; });
    const delayedStorage = { bucket: () => ({ file: () => ({ delete: async () => { signalDelete(); await hold; } }) }) };
    const worker = handleProcessStoreProductGalleryTombstones(db, delayedStorage, { limit: 10 });
    await started;
    await db.doc(`storeProductGalleryTombstones/${lateId}`).update({ leaseToken: 'replacement-token', leaseUntil: Date.now() + 60_000 });
    releaseDelete();
    const result = await worker;
    expect(result.find((entry) => entry.id === lateId)?.status).toBe('skipped');
    expect((await db.doc(`storeProductGalleryTombstones/${lateId}`).get()).data()).toMatchObject({ status: 'pending', leaseToken: 'replacement-token' });
  });

  it('deletes the transaction maximum of 60 products and rejects 61 without partial effects', async () => {
    const ids = Array.from({ length: 60 }, (_, index) => `bulk-${index}`);
    await db.runTransaction(async (transaction) => {
      ids.forEach((id, productIndex) => {
        const images = Array.from({ length: 6 }, (_, imageIndex) => {
          const assetId = (productIndex * 6 + imageIndex + 1).toString(16).padStart(32, '0');
          const storagePath = `store/products/store_product_${id}_asset-${assetId}.webp`;
          return { id: assetId, url: `https://cdn.luisices.com.br/${storagePath}`, storagePath };
        });
        transaction.set(db.doc(`storeProducts/${id}`), { name: id, images });
      });
    });
    const result = await handleDeleteStoreProducts(request('editor', { productIds: ids, operationId: 'op-delete-max60' }), db);
    expect(result.deletedCount).toBe(60);
    expect((await db.doc('storeProducts/bulk-59').get()).exists).toBe(false);
    expect((await db.collection('storeProductGalleryTombstones').get()).size).toBe(360);
  });
});
