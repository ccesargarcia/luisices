import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const projectId = 'demo-luisices-gsc-queue';
const app = initializeApp({ projectId }, 'gsc-sitemap-queue-spike');
const db = getFirestore(app);
const gsc = require('../../functions/orders/gscSitemapSubmission');

describe('fila do sitemap em Firestore Emulator', () => {
  beforeEach(async () => {
    const response = await fetch(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`,
      { method: 'DELETE' },
    );
    expect(response.ok).toBe(true);
  });

  afterAll(async () => {
    await deleteApp(app);
  });

  it('coalesce um lote de 400 mudanças em uma submissão, lendo somente os IDs alterados', async () => {
    const products = Array.from({ length: 400 }, (_, index) => ({
      id: `product-${index}`,
      name: `Produto ${index}`,
      price: 5,
      status: 'active',
    }));
    const batch = db.batch();
    for (const product of products) batch.set(db.doc(`storeProducts/${product.id}`), product);
    batch.set(db.doc('storeSettings/public'), { storePublished: true });
    await batch.commit();

    let time = 10_000_000;
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    const sitemapXml = [
      '<urlset>',
      '<url><loc>https://luisices.com.br/loja</loc></url>',
      ...products.map((product) => `<url><loc>${gsc.buildProductSitemapUrl(product.id, product.name)}</loc></url>`),
      '</urlset>',
    ].join('');
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: async () => new Response(sitemapXml, { status: 200 }),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });

    const queueStartedAt = performance.now();
    await Promise.all(products.map((product) => handlers.queueStoreProductChange({
      id: `event-${product.id}`,
      params: { productId: product.id },
      data: { before: { exists: false }, after: { exists: true, data: () => product } },
    })));
    const queueElapsedMs = performance.now() - queueStartedAt;

    time += gsc.SITEMAP_SETTLE_DELAY_MS;
    const flushStartedAt = performance.now();
    await handlers.flushSitemapSubmission();
    const flushElapsedMs = performance.now() - flushStartedAt;

    expect(submit).toHaveBeenCalledTimes(1);
    expect((await db.collection(gsc.SUBMISSION_EVENTS_PATH).get()).size).toBe(0);
    console.info(`[gsc-sitemap-spike] queued=400 queueMs=${queueElapsedMs.toFixed(1)} flushMs=${flushElapsedMs.toFixed(1)} submissions=1`);
  }, 30000);

  it('confere o catálogo completo ao republicar e mede o custo dessa leitura rara', async () => {
    const products = Array.from({ length: 400 }, (_, index) => ({
      id: `republish-${index}`,
      name: `Produto ${index}`,
      price: 5,
      status: 'active',
    }));
    const batch = db.batch();
    for (const product of products) batch.set(db.doc(`storeProducts/${product.id}`), product);
    batch.set(db.doc('storeSettings/public'), { storePublished: true });
    await batch.commit();

    let time = 20_000_000;
    let productUrlsIncluded = false;
    const submit = vi.fn().mockResolvedValue({ submitted: true });
    const handlers = gsc.createGscSubmissionHandlers({
      db,
      submit,
      fetchImpl: async () => new Response([
        '<urlset>',
        '<url><loc>https://luisices.com.br/loja</loc></url>',
        ...(productUrlsIncluded
          ? products.map((product) => `<url><loc>${gsc.buildProductSitemapUrl(product.id, product.name)}</loc></url>`)
          : []),
        '</urlset>',
      ].join(''), { status: 200 }),
      now: () => time,
      projectId: 'papelaria-dashboard',
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    });
    await handlers.queueStorePublicationChange({
      id: 'republish-400',
      data: {
        before: { exists: true, data: () => ({ storePublished: false }) },
        after: { exists: true, data: () => ({ storePublished: true }) },
      },
    });
    time += gsc.SITEMAP_SETTLE_DELAY_MS;

    const flushStartedAt = performance.now();
    await handlers.flushSitemapSubmission();
    const staleFlushElapsedMs = performance.now() - flushStartedAt;
    expect(submit).not.toHaveBeenCalled();
    expect((await db.collection(gsc.SUBMISSION_EVENTS_PATH).get()).size).toBe(1);

    productUrlsIncluded = true;
    const verifiedFlushStartedAt = performance.now();
    await handlers.flushSitemapSubmission();
    const verifiedFlushElapsedMs = performance.now() - verifiedFlushStartedAt;
    expect(submit).toHaveBeenCalledTimes(1);
    expect((await db.collection(gsc.SUBMISSION_EVENTS_PATH).get()).size).toBe(0);
    console.info(`[gsc-sitemap-republish-spike] catalog=400 staleFlushMs=${staleFlushElapsedMs.toFixed(1)} verifiedFlushMs=${verifiedFlushElapsedMs.toFixed(1)} submissions=1`);
  }, 30000);
});
