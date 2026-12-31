import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyProductPlan,
  buildMigrationPlan,
  canonicalPathFor,
  decideCommit,
  deterministicAssetId,
} from './migrate-legacy-gallery.mjs';

const PRIMARY = 'papelaria-dashboard.firebasestorage.app';
const LEGACY_BUCKET = 'papelaria-dashboard.appspot.com';
const COLLECTED = [PRIMARY, LEGACY_BUCKET];
const LEGACY = 'store/products/store_product_abc123_1700000000000.jpg';
const LEGACY2 = 'store/products/store_product_abc123_1700000001111.png';
const CANON = 'store/products/store_product_abc123_asset-0123456789abcdef0123456789abcdef.webp';

function indexOf(entries) {
  return new Map(entries.map(([path, buckets, userId]) => [path, { buckets, userId }]));
}

test('assetId determinístico: estável, 32 hex, sensível a produto e caminho', () => {
  const a = deterministicAssetId('abc123', LEGACY);
  assert.equal(a, deterministicAssetId('abc123', LEGACY));
  assert.match(a, /^[a-f0-9]{32}$/);
  assert.notEqual(a, deterministicAssetId('abc123', LEGACY2));
  assert.notEqual(a, deterministicAssetId('xyz789', LEGACY));
  assert.equal(canonicalPathFor('abc123', a), `store/products/store_product_abc123_asset-${a}.webp`);
});

test('plano: produto com legada CDN vira ready com cópia canônica e imageUrl da capa', () => {
  const product = { id: 'abc123', galleryRevision: 3, userId: 'dono1', images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: `https://cdn.luisices.com.br/${LEGACY}`, photoUrl: null };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.expectedRevision, 3);
  assert.equal(plan.copies.length, 1);
  const assetId = deterministicAssetId('abc123', LEGACY);
  assert.deepEqual(plan.newImages, [{ id: assetId, url: `https://cdn.luisices.com.br/${canonicalPathFor('abc123', assetId)}`, storagePath: canonicalPathFor('abc123', assetId) }]);
  assert.deepEqual(plan.imageUrlAction, { type: 'set', url: plan.newImages[0].url });
  assert.equal(plan.photoUrlAction, 'delete');
});

test('idempotência: produto já canônico é noop; rodar o plano sobre o resultado também', () => {
  const migrated = { id: 'abc123', galleryRevision: 4, images: [{ id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${CANON}`, storagePath: CANON }], imageUrl: `https://cdn.luisices.com.br/${CANON}`, photoUrl: null };
  const plan = buildMigrationPlan(migrated, indexOf([[CANON, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'noop');
  assert.equal(plan.copies.length, 0);
});

test('plano: referência quebrada pula o produto inteiro (sem cópias parciais)', () => {
  const product = { id: 'abc123', images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }, { id: 'x2', url: `https://cdn.luisices.com.br/${LEGACY2}`, storagePath: null }], imageUrl: null, photoUrl: null };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /quebrada/);
});

test('plano: cdn-dev e divergência pulam como não verificadas; externa passa intacta', () => {
  const dev = { id: 'abc123', images: [{ id: 'x1', url: `https://cdn-dev.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: null, photoUrl: null };
  assert.equal(buildMigrationPlan(dev, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED).status, 'skip');
  const mixed = { id: 'abc123', images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }, { id: 'x2', url: 'https://images.unsplash.com/photo-9', storagePath: null }], imageUrl: null, photoUrl: null };
  const plan = buildMigrationPlan(mixed, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.newImages[1].url, 'https://images.unsplash.com/photo-9');
});

test('plano: photoUrl legada única é absorvida pela galeria (a foto não se perde)', () => {
  const product = { id: 'abc123', images: [{ id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${CANON}`, storagePath: CANON }], imageUrl: `https://cdn.luisices.com.br/${CANON}`, photoUrl: `https://cdn.luisices.com.br/${LEGACY}` };
  const plan = buildMigrationPlan(product, indexOf([[CANON, [PRIMARY], 'dono1'], [LEGACY, [LEGACY_BUCKET], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.photoUrlAbsorbed, true);
  assert.equal(plan.newImages.length, 2);
  assert.equal(plan.copies[0].sourceBucket, LEGACY_BUCKET);
});

test('plano: sem userId (nem do objeto nem do produto) pula o produto', () => {
  const product = { id: 'abc123', images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: null, photoUrl: null };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], null]]), COLLECTED);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /userId/);
});

test('decideCommit: revisão igual commita, diferente pula por conflito', () => {
  assert.equal(decideCommit(3, 3), 'commit');
  assert.equal(decideCommit(4, 3), 'skip-conflict');
});

test('apply: falha de transcodificação/cópia aborta o produto antes do commit', async () => {
  const plan = { productId: 'abc123', copies: [{ legacyPath: LEGACY, canonicalPath: CANON }] };
  let commits = 0;
  const result = await applyProductPlan(plan, {
    copyObject: async () => { throw new Error('sharp: formato não suportado'); },
    commit: async () => { commits += 1; return 'committed'; },
  });
  assert.equal(result.status, 'failed-copy');
  assert.equal(commits, 0);
});

test('apply: conflito de revisão não commita, mas as cópias ficam registradas', async () => {
  const plan = { productId: 'abc123', copies: [{ legacyPath: LEGACY, canonicalPath: CANON }] };
  const result = await applyProductPlan(plan, {
    copyObject: async () => ({ copied: true, alreadyExisted: false }),
    commit: async () => 'skipped-conflict',
  });
  assert.equal(result.status, 'skipped-conflict');
  assert.equal(result.copies.length, 1);
});

test('apply: caminho feliz copia tudo e commita', async () => {
  const plan = { productId: 'abc123', copies: [{ legacyPath: LEGACY, canonicalPath: CANON }] };
  const result = await applyProductPlan(plan, {
    copyObject: async () => ({ copied: true, alreadyExisted: false }),
    commit: async () => 'committed',
  });
  assert.equal(result.status, 'migrated');
});
