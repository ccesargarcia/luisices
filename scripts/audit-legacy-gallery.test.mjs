import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInventory, classifyReference } from './audit-legacy-gallery.mjs';

const CANON = 'store/products/store_product_abc123_asset-0123456789abcdef0123456789abcdef.webp';
const LEGACY = 'store/products/store_product_abc123_1700000000000.jpg';
const LEGACY2 = 'store/products/store_product_xyz789_1700000001111.png';

test('classifica canônica por storagePath e por URL CDN', () => {
  assert.equal(classifyReference({ storagePath: CANON, url: null }).kind, 'canonical');
  assert.equal(classifyReference({ url: `https://cdn.luisices.com.br/${CANON}`, storagePath: null }).kind, 'canonical');
});

test('classifica legada por CDN e por firebasestorage', () => {
  assert.equal(classifyReference({ url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }).kind, 'legacy');
  const fb = `https://firebasestorage.googleapis.com/v0/b/papelaria-dashboard.appspot.com/o/${encodeURIComponent(LEGACY)}?alt=media`;
  assert.deepEqual(classifyReference({ url: fb, storagePath: null }), { kind: 'legacy', path: LEGACY, bucket: 'papelaria-dashboard.appspot.com', target: { type: 'firebase', bucket: 'papelaria-dashboard.appspot.com' }, divergent: false, urlPath: null });
});

test('externa (Unsplash) e inválida', () => {
  assert.equal(classifyReference({ url: 'https://images.unsplash.com/photo-1', storagePath: null }).kind, 'external');
  assert.equal(classifyReference({ url: 'não é url', storagePath: null }).kind, 'invalid');
});

test('inventário: bloqueados, órfãos, quebradas e capa legada', () => {
  const products = [
    { id: 'abc123', images: [{ id: 'a1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: `https://cdn.luisices.com.br/${LEGACY}`, photoUrl: null },
    { id: 'xyz789', images: [{ id: 'b1', url: `https://cdn.luisices.com.br/${LEGACY2}`, storagePath: null }, { id: 'b2', url: 'https://images.unsplash.com/photo-9', storagePath: null }], imageUrl: null, photoUrl: null },
    { id: 'canon1', images: [{ id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${CANON.replace('abc123', 'canon1')}`, storagePath: CANON.replace('abc123', 'canon1') }], imageUrl: null, photoUrl: null },
    { id: 'semfoto', images: [], imageUrl: null, photoUrl: null },
  ];
  const objects = [{ bucket: 'papelaria-dashboard.firebasestorage.app', objects: [LEGACY, 'store/products/store_product_orfao_1700000002222.jpg', CANON.replace('abc123', 'canon1')] }];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.products, 4);
  assert.equal(inv.totals.productsWithLegacy, 2);
  assert.deepEqual(inv.blockedProductIds.sort(), ['abc123', 'xyz789']);
  assert.deepEqual(inv.orphanLegacyObjects, [{ bucket: 'papelaria-dashboard.firebasestorage.app', path: 'store/products/store_product_orfao_1700000002222.jpg' }]);
  assert.deepEqual(inv.brokenLegacyRefs, [{ productId: 'xyz789', path: LEGACY2, bucket: null }]);
  const abc = inv.perProduct.find((p) => p.productId === 'abc123');
  assert.equal(abc.legacyCount, 1); // images + imageUrl deduplicados
  assert.equal(abc.legacyIsCover, true);
  const xyz = inv.perProduct.find((p) => p.productId === 'xyz789');
  assert.equal(xyz.legacyIsCover, true);
  assert.equal(inv.totals.references.external, 1);
  assert.equal(inv.totals.references.canonical, 1);
});

import { collectStorageObjectNames, isBucketNotFoundError } from './audit-legacy-gallery.mjs';

function fakeStorage(behavior) {
  return {
    bucket(name) {
      return {
        async getFiles() {
          const entry = behavior[name];
          if (!entry) throw Object.assign(new Error('The specified bucket does not exist'), { code: 404 });
          if (entry.error) throw entry.error;
          return [entry.files.map((fileName) => ({ name: fileName }))];
        },
      };
    },
  };
}

test('buckets: primário ok + legado 404 (ausência) é tolerado', async () => {
  const storage = fakeStorage({ 'proj.firebasestorage.app': { files: ['store/products/a.jpg'] } });
  const { objectsByBucket, buckets } = await collectStorageObjectNames(storage, 'proj', 'proj.firebasestorage.app');
  assert.deepEqual(objectsByBucket, [{ bucket: 'proj.firebasestorage.app', objects: ['store/products/a.jpg'] }]);
  assert.equal(buckets.length, 2);
  assert.match(buckets[1].error, /inexistente/);
});

test('buckets: falha 403 no legado aborta (não diagnostica sobre listagem parcial)', async () => {
  const storage = fakeStorage({
    'proj.firebasestorage.app': { files: [] },
    'proj.appspot.com': { error: Object.assign(new Error('Forbidden'), { code: 403 }) },
  });
  await assert.rejects(() => collectStorageObjectNames(storage, 'proj', 'proj.firebasestorage.app'), /Inventário abortado/);
});

test('buckets: falha no primário aborta sempre', async () => {
  const storage = fakeStorage({
    'proj.firebasestorage.app': { error: Object.assign(new Error('The specified bucket does not exist'), { code: 404 }) },
    'proj.appspot.com': { files: ['store/products/a.jpg'] },
  });
  await assert.rejects(() => collectStorageObjectNames(storage, 'proj', 'proj.firebasestorage.app'), /Falha ao listar/);
});

test('isBucketNotFoundError reconhece 404 e mensagens de ausência', () => {
  assert.equal(isBucketNotFoundError(Object.assign(new Error('x'), { code: 404 })), true);
  assert.equal(isBucketNotFoundError(new Error('The specified bucket does not exist')), true);
  assert.equal(isBucketNotFoundError(Object.assign(new Error('Forbidden'), { code: 403 })), false);
});

test('bucket nomeado na URL Firebase confere SÓ naquele bucket (caso do Codex)', () => {
  const fbLegacy = `https://firebasestorage.googleapis.com/v0/b/papelaria-dashboard.appspot.com/o/${encodeURIComponent(LEGACY)}?alt=media`;
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: fbLegacy, storagePath: null }], imageUrl: null, photoUrl: null }];
  // Objeto existe SÓ no bucket primário; a referência nomeia o legado → quebrada.
  const objects = [
    { bucket: 'papelaria-dashboard.firebasestorage.app', objects: [LEGACY] },
    { bucket: 'papelaria-dashboard.appspot.com', objects: [] },
  ];
  const inv = buildInventory(products, objects);
  assert.deepEqual(inv.brokenLegacyRefs, [{ productId: 'abc123', path: LEGACY, bucket: 'papelaria-dashboard.appspot.com' }]);
  assert.equal(inv.totals.brokenLegacyReferences, 1);
});

test('referência CDN é saudável com o objeto em qualquer bucket (fallback do worker)', () => {
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: null, photoUrl: null }];
  const objects = [
    { bucket: 'papelaria-dashboard.firebasestorage.app', objects: [] },
    { bucket: 'papelaria-dashboard.appspot.com', objects: [LEGACY] },
  ];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.brokenLegacyReferences, 0);
  assert.deepEqual(inv.brokenLegacyRefs, []);
});

test('órfãos preservam a identidade do bucket e duplicados entre buckets são expostos', () => {
  const orphan = 'store/products/store_product_orfao_1700000002222.jpg';
  const objects = [
    { bucket: 'papelaria-dashboard.firebasestorage.app', objects: [orphan] },
    { bucket: 'papelaria-dashboard.appspot.com', objects: [orphan] },
  ];
  const inv = buildInventory([], objects);
  assert.equal(inv.totals.orphanLegacyObjects, 2);
  assert.deepEqual(inv.orphanLegacyObjects.map((o) => o.bucket).sort(), ['papelaria-dashboard.appspot.com', 'papelaria-dashboard.firebasestorage.app']);
  assert.deepEqual(inv.duplicatePathsAcrossBuckets, [orphan]);
});

test('referência cdn-dev NÃO se resolve contra produção: não verificada + objeto de produção segue órfão (caso do Codex)', () => {
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: `https://cdn-dev.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: null, photoUrl: null }];
  const objects = [
    { bucket: 'papelaria-dashboard.firebasestorage.app', objects: [LEGACY] },
    { bucket: 'papelaria-dashboard.appspot.com', objects: [] },
  ];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.brokenLegacyReferences, 0);
  assert.equal(inv.totals.unverifiedReferences, 1);
  assert.equal(inv.unverifiedRefs[0].productId, 'abc123');
  assert.match(inv.unverifiedRefs[0].reason, /cdn-dev/);
  // O objeto homônimo de produção NÃO foi referenciado por essa URL de dev:
  assert.deepEqual(inv.orphanLegacyObjects, [{ bucket: 'papelaria-dashboard.firebasestorage.app', path: LEGACY }]);
  // O produto segue bloqueado (a referência legada existe no dado, verificada ou não):
  assert.deepEqual(inv.blockedProductIds, ['abc123']);
});

test('bucket Firebase fora do inventário coletado é não verificada, não quebrada', () => {
  const fbOther = `https://firebasestorage.googleapis.com/v0/b/outro-projeto.appspot.com/o/${encodeURIComponent(LEGACY)}?alt=media`;
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: fbOther, storagePath: null }], imageUrl: null, photoUrl: null }];
  const objects = [{ bucket: 'papelaria-dashboard.firebasestorage.app', objects: [] }];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.brokenLegacyReferences, 0);
  assert.equal(inv.totals.unverifiedReferences, 1);
  assert.match(inv.unverifiedRefs[0].reason, /outro-projeto\.appspot\.com/);
});

test('precedência: URL cdn-dev + storagePath de produção → alvo é o da URL (não verificada; objeto segue órfão)', () => {
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: `https://cdn-dev.luisices.com.br/${LEGACY}`, storagePath: LEGACY }], imageUrl: null, photoUrl: null }];
  const objects = [{ bucket: 'papelaria-dashboard.firebasestorage.app', objects: [LEGACY] }];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.unverifiedReferences, 1);
  assert.match(inv.unverifiedRefs[0].reason, /cdn-dev/);
  assert.equal(inv.totals.brokenLegacyReferences, 0);
  assert.deepEqual(inv.orphanLegacyObjects, [{ bucket: 'papelaria-dashboard.firebasestorage.app', path: LEGACY }]);
});

test('precedência: URL Firebase pro bucket legado vazio + storagePath → confere no bucket nomeado (quebrada)', () => {
  const fbLegacy = `https://firebasestorage.googleapis.com/v0/b/papelaria-dashboard.appspot.com/o/${encodeURIComponent(LEGACY)}?alt=media`;
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: fbLegacy, storagePath: LEGACY }], imageUrl: null, photoUrl: null }];
  const objects = [
    { bucket: 'papelaria-dashboard.firebasestorage.app', objects: [LEGACY] },
    { bucket: 'papelaria-dashboard.appspot.com', objects: [] },
  ];
  const inv = buildInventory(products, objects);
  assert.deepEqual(inv.brokenLegacyRefs, [{ productId: 'abc123', path: LEGACY, bucket: 'papelaria-dashboard.appspot.com' }]);
  assert.equal(inv.totals.unverifiedReferences, 0);
});

test('divergência url × storagePath → não verificada por divergência de identidade', () => {
  const products = [{ id: 'abc123', images: [{ id: 'a1', url: `https://cdn.luisices.com.br/${LEGACY2}`, storagePath: LEGACY }], imageUrl: null, photoUrl: null }];
  const objects = [{ bucket: 'papelaria-dashboard.firebasestorage.app', objects: [LEGACY] }];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.unverifiedReferences, 1);
  assert.match(inv.unverifiedRefs[0].reason, /divergentes/);
  assert.equal(inv.totals.brokenLegacyReferences, 0);
  assert.deepEqual(inv.orphanLegacyObjects, [{ bucket: 'papelaria-dashboard.firebasestorage.app', path: LEGACY }]);
});
