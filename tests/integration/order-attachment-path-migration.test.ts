import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import {
  migrateOrderAttachmentPaths,
  parseOrderAttachmentUrl,
} from '../../scripts/migrate-order-attachment-paths.mjs';

const PROJECT_ID = 'demo-luisices-review';
let rulesEnv: RulesTestEnvironment;
let adminApp: ReturnType<typeof initializeApp>;
let db: ReturnType<typeof getFirestore>;
let bucket: any;
let currentOrderId: string | null = null;

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
    throw new Error('Execute via Emulator Firestore/Storage, sem projeto remoto.');
  }
  rulesEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
  adminApp = initializeApp({ projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.appspot.com` }, `attachment-migration-${Date.now()}`);
  db = getFirestore(adminApp);
  bucket = getStorage(adminApp).bucket();
});

afterAll(async () => {
  await adminApp?.delete();
  await rulesEnv?.cleanup();
});

beforeEach(async () => {
  await rulesEnv.clearFirestore();
});

afterEach(async () => {
  if (!currentOrderId || !bucket) return;
  await bucket.deleteFiles({ prefix: `users/employee/orders/${currentOrderId}/` }).catch(() => {});
  await bucket.deleteFiles({ prefix: `users/owner/orders/${currentOrderId}/` }).catch(() => {});
  currentOrderId = null;
});

describe('migração segura de caminhos de anexos no Emulator', () => {
  it('simula, copia, atualiza pedido e galeria e preserva o objeto de origem', async () => {
    const orderId = `migration-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    currentOrderId = orderId;
    const sourcePath = `users/employee/orders/${orderId}/attachment.png`;
    const sourceUrl = `https://cdn-dev.luisices.com.br/${sourcePath}?alt=media&token=old-token`;
    const orderRef = db.collection('orders').doc(orderId);
    await orderRef.set({
      userId: 'owner',
      attachments: [{ url: sourceUrl, name: 'attachment.png' }],
    });
    await db.collection('gallery').doc(`gallery-${orderId}`).set({
      userId: 'employee',
      orderId,
      imageUrl: sourceUrl,
    });
    await bucket.file(sourcePath).save(Buffer.from('synthetic-image'), {
      metadata: {
        contentType: 'image/png',
        metadata: { firebaseStorageDownloadTokens: 'old-token' },
      },
    });

    const silentLogger = { log() {}, error() {} };
    const dryRun = await migrateOrderAttachmentPaths({ db, bucket, dryRun: true, logger: silentLogger });
    expect(dryRun).toMatchObject({
      ordersScanned: 1,
      objectsPlanned: 1,
      objectsReadyToCopy: 1,
      objectsCopied: 0,
      missingSources: 0,
      conflicts: 0,
    });
    await expect(bucket.file(`users/owner/orders/${orderId}/attachment.png`).exists()).resolves.toMatchObject([false]);
    expect((await orderRef.get()).data()?.attachments?.[0]?.url).toBe(sourceUrl);

    const applied = await migrateOrderAttachmentPaths({ db, bucket, dryRun: false, logger: silentLogger });
    expect(applied).toMatchObject({ objectsCopied: 1, linksRewritten: 2, errors: 0, conflicts: 0 });

    const destinationPath = `users/owner/orders/${orderId}/attachment.png`;
    await expect(bucket.file(destinationPath).exists()).resolves.toMatchObject([true]);
    await expect(bucket.file(sourcePath).exists()).resolves.toMatchObject([true]);
    const migratedOrderUrl = (await orderRef.get()).data()?.attachments?.[0]?.url;
    expect(parseOrderAttachmentUrl(migratedOrderUrl)?.objectPath).toBe(destinationPath);
    expect(new URL(migratedOrderUrl).searchParams.get('token')).toBeTruthy();
    const migratedGallery = await db.collection('gallery').doc(`gallery-${orderId}`).get();
    const migratedGalleryUrl = migratedGallery.get('imageUrl');
    expect(migratedGallery.get('userId')).toBe('owner');
    expect(parseOrderAttachmentUrl(migratedGalleryUrl)?.objectPath).toBe(destinationPath);

  });
});
