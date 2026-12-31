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
  assert.deepEqual(classifyReference({ url: fb, storagePath: null }), { kind: 'legacy', path: LEGACY });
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
  const objects = [LEGACY, 'store/products/store_product_orfao_1700000002222.jpg', CANON.replace('abc123', 'canon1')];
  const inv = buildInventory(products, objects);
  assert.equal(inv.totals.products, 4);
  assert.equal(inv.totals.productsWithLegacy, 2);
  assert.deepEqual(inv.blockedProductIds.sort(), ['abc123', 'xyz789']);
  assert.deepEqual(inv.orphanLegacyPaths, ['store/products/store_product_orfao_1700000002222.jpg']);
  assert.deepEqual(inv.brokenLegacyRefs, [{ productId: 'xyz789', path: LEGACY2 }]);
  const abc = inv.perProduct.find((p) => p.productId === 'abc123');
  assert.equal(abc.legacyCount, 1); // images + imageUrl deduplicados
  assert.equal(abc.legacyIsCover, true);
  const xyz = inv.perProduct.find((p) => p.productId === 'xyz789');
  assert.equal(xyz.legacyIsCover, true);
  assert.equal(inv.totals.references.external, 1);
  assert.equal(inv.totals.references.canonical, 1);
});
