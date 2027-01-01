import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyProductPlan,
  buildMigrationPlan,
  canonicalPathFor,
  canonicalSaveOptions,
  commitGuard,
  decideCommit,
  deterministicAssetId,
  hasCanonicalMetadata,
  parseBatchSize,
  recordLedgerEntry,
} from './migrate-legacy-gallery.mjs';

const PRIMARY = 'papelaria-dashboard.firebasestorage.app';
const LEGACY_BUCKET = 'papelaria-dashboard.appspot.com';
const COLLECTED = [PRIMARY, LEGACY_BUCKET];
const LEGACY = 'store/products/store_product_abc123_1700000000000.jpg';
const LEGACY2 = 'store/products/store_product_abc123_1700000001111.png';
const CANON = 'store/products/store_product_abc123_asset-0123456789abcdef0123456789abcdef.webp';

function indexOf(entries) {
  return new Map(entries.map(([path, buckets, userId]) => [path, {
    buckets,
    userIdByBucket: Object.fromEntries(buckets.map((b) => [b, userId])),
  }]));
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

test('achado 1: save() aninha a metadata em metadata.metadata e a verificação a lê de lá', () => {
  const copy = { assetId: 'a'.repeat(32), userId: 'dono1', legacyPath: LEGACY };
  const options = canonicalSaveOptions(copy, 'abc123');
  assert.equal(options.contentType, 'image/webp');
  assert.deepEqual(options.metadata, { metadata: { productId: 'abc123', assetId: copy.assetId, userId: 'dono1', migratedFrom: LEGACY } });
  assert.equal(hasCanonicalMetadata({ contentType: 'image/webp', metadata: { productId: 'abc123', assetId: copy.assetId, userId: 'dono1' } }, 'abc123', copy), true);
  // Metadata plana (formato errado) NÃO confere:
  assert.equal(hasCanonicalMetadata({ contentType: 'image/webp', productId: 'abc123', assetId: copy.assetId, userId: 'dono1' }, 'abc123', copy), false);
  assert.equal(hasCanonicalMetadata({ contentType: 'image/jpeg', metadata: { productId: 'abc123', assetId: copy.assetId, userId: 'dono1' } }, 'abc123', copy), false);
});

test('achado 2: images vazio com imageUrl=A e photoUrl=B — capa entra primeiro, as duas preservadas', () => {
  const product = { id: 'abc123', galleryRevision: 1, images: [], imageUrl: `https://cdn.luisices.com.br/${LEGACY}`, photoUrl: `https://cdn.luisices.com.br/${LEGACY2}` };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1'], [LEGACY2, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.copies.length, 2);
  assert.equal(plan.newImages.length, 2);
  assert.equal(plan.newImages[0].storagePath, canonicalPathFor('abc123', deterministicAssetId('abc123', LEGACY)));
  assert.equal(plan.newImages[1].storagePath, canonicalPathFor('abc123', deterministicAssetId('abc123', LEGACY2)));
  assert.equal(plan.imageUrlAction.url, plan.newImages[0].url);
  assert.equal(plan.photoUrlAbsorbed, true);
});

test('achado 3: alias não verificado com o mesmo caminho de referência válida pula o produto', () => {
  const product = {
    id: 'abc123',
    images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }],
    imageUrl: `https://cdn-dev.luisices.com.br/${LEGACY}`,
    photoUrl: null,
  };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /cdn-dev/);
});

test('achado 4: falha de commit vira failed-commit (sem derrubar o run) e o ledger persiste a cada produto', async () => {
  const plan = { productId: 'abc123', copies: [{ legacyPath: LEGACY, canonicalPath: CANON }] };
  const result = await applyProductPlan(plan, {
    copyObject: async () => ({ copied: true, alreadyExisted: false }),
    commit: async () => { throw new Error('transaction aborted'); },
  });
  assert.equal(result.status, 'failed-commit');
  assert.match(result.error, /transaction aborted/);

  const persisted = [];
  const ledger = { entries: [], totals: null };
  recordLedgerEntry(ledger, { productId: 'p1', status: 'migrated' }, (current) => persisted.push(structuredClone(current)));
  recordLedgerEntry(ledger, { productId: 'p2', status: 'failed-commit' }, (current) => persisted.push(structuredClone(current)));
  assert.equal(persisted.length, 2);
  assert.equal(persisted[0].entries.length, 1);
  assert.equal(persisted[1].entries.length, 2);
  assert.deepEqual(persisted[1].totals, { attempted: 2, migrated: 1, skippedConflict: 0, failedCopy: 0, failedCommit: 1 });
});

test('achado guarda: edição pelo caminho sem bump (imageUrl muda, revisão igual) vira skip-conflict', () => {
  const product = { id: 'abc123', galleryRevision: 2, userId: 'dono1', images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: `https://cdn.luisices.com.br/${LEGACY}`, photoUrl: null };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  // Documento idêntico ao lido pelo plano → commita.
  assert.equal(commitGuard(structuredClone(product), plan), 'commit');
  // Edição via updateStoreProductWithPhoto: imageUrl nova, galleryRevision IGUAL.
  const editedUrl = { ...structuredClone(product), imageUrl: 'https://cdn.luisices.com.br/store/products/store_product_abc123_1799999999999.jpg' };
  assert.equal(commitGuard(editedUrl, plan), 'skip-conflict');
  // Mudança em images ou photoUrl (revisão igual) também barra.
  const editedImages = { ...structuredClone(product), images: [] };
  assert.equal(commitGuard(editedImages, plan), 'skip-conflict');
  const editedPhoto = { ...structuredClone(product), photoUrl: 'https://cdn.luisices.com.br/store/products/store_product_abc123_1799999999998.jpg' };
  assert.equal(commitGuard(editedPhoto, plan), 'skip-conflict');
  // E o bump de revisão sozinho continua barrando.
  const bumped = { ...structuredClone(product), galleryRevision: 3 };
  assert.equal(commitGuard(bumped, plan), 'skip-conflict');
});

test('achado alias: capa externa + photoUrl legada — capa preservada como images[0]', () => {
  const product = { id: 'abc123', galleryRevision: 0, images: [], imageUrl: 'https://images.unsplash.com/photo-1', photoUrl: `https://cdn.luisices.com.br/${LEGACY}` };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.newImages.length, 2);
  assert.equal(plan.newImages[0].url, 'https://images.unsplash.com/photo-1');
  assert.equal(plan.newImages[0].storagePath, null);
  assert.equal(plan.newImages[1].storagePath, canonicalPathFor('abc123', deterministicAssetId('abc123', LEGACY)));
  assert.equal(plan.imageUrlAction.url, 'https://images.unsplash.com/photo-1');
});

test('achado alias: alias canônico exclusivo entra como entrada canônica; o de outro produto pula', () => {
  const own = { id: 'abc123', galleryRevision: 0, images: [], imageUrl: `https://cdn.luisices.com.br/${CANON}`, photoUrl: `https://cdn.luisices.com.br/${LEGACY}` };
  const plan = buildMigrationPlan(own, indexOf([[LEGACY, [PRIMARY], 'dono1'], [CANON, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'ready');
  assert.deepEqual(plan.newImages[0], { id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${CANON}`, storagePath: CANON });
  assert.equal(plan.imageUrlAction.url, `https://cdn.luisices.com.br/${CANON}`);

  const foreign = { id: 'abc123', galleryRevision: 0, images: [], imageUrl: 'https://cdn.luisices.com.br/store/products/store_product_outro99_asset-0123456789abcdef0123456789abcdef.webp', photoUrl: `https://cdn.luisices.com.br/${LEGACY}` };
  const plan2 = buildMigrationPlan(foreign, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan2.status, 'skip');
  assert.match(plan2.skipReasons.join(' '), /outro produto/);
});

test('regressão Codex: imageUrl legada preserva a capa antes da galeria já existente', () => {
  const existing = 'store/products/store_product_abc123_asset-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp';
  const product = {
    id: 'abc123', galleryRevision: 4,
    images: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', url: `https://cdn.luisices.com.br/${existing}`, storagePath: existing }],
    imageUrl: `https://cdn.luisices.com.br/${LEGACY}`,
    photoUrl: null,
  };
  const plan = buildMigrationPlan(product, indexOf([[existing, [PRIMARY], 'dono1'], [LEGACY, [LEGACY_BUCKET], 'dono1']]), COLLECTED, PRIMARY);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.newImages[0].storagePath, canonicalPathFor('abc123', deterministicAssetId('abc123', LEGACY)));
  assert.equal(plan.imageUrlAction.url, plan.newImages[0].url);
});

test('regressão Codex: valida alias canônico de bucket não primário antes de deduplicar path', () => {
  const firebase = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media`;
  const product = {
    id: 'abc123', galleryRevision: 4,
    images: [
      { id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${CANON}`, storagePath: CANON },
      { id: 'legacy', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null },
    ],
    imageUrl: firebase(LEGACY_BUCKET, CANON),
    photoUrl: null,
  };
  const plan = buildMigrationPlan(product, indexOf([[CANON, [PRIMARY, LEGACY_BUCKET], 'dono1'], [LEGACY, [PRIMARY], 'dono1']]), COLLECTED, PRIMARY);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /também existe no primário/);
});

test('achado alias: capa externa fora da galeria (images não vazio) pula pra revisão manual', () => {
  const product = { id: 'abc123', galleryRevision: 0, images: [{ id: 'x1', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: 'https://images.unsplash.com/photo-9', photoUrl: null };
  const plan = buildMigrationPlan(product, indexOf([[LEGACY, [PRIMARY], 'dono1']]), COLLECTED);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /capa externa fora da galeria/);
});

const LEGACY_FB_PRIMARY = 'store/products/store_product_abc123_1700000002222.jpg';

test('varredura F1: mesmo caminho em buckets resolvidos diferentes pula; mesma resolução compartilha a cópia', () => {
  const fb = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media`;
  const twoBuckets = {
    id: 'abc123', galleryRevision: 0,
    images: [
      { id: 'a', url: fb(PRIMARY, LEGACY_FB_PRIMARY), storagePath: null },
      { id: 'b', url: fb(LEGACY_BUCKET, LEGACY_FB_PRIMARY), storagePath: null },
    ],
    imageUrl: null, photoUrl: null,
  };
  const idx = indexOf([[LEGACY_FB_PRIMARY, [PRIMARY, LEGACY_BUCKET], 'dono1']]);
  const plan = buildMigrationPlan(twoBuckets, idx, COLLECTED, PRIMARY);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /buckets diferentes/);

  const sameTwice = {
    id: 'abc123', galleryRevision: 0,
    images: [
      { id: 'a', url: `https://cdn.luisices.com.br/${LEGACY_FB_PRIMARY}`, storagePath: null },
      { id: 'b', url: `https://cdn.luisices.com.br/${LEGACY_FB_PRIMARY}`, storagePath: null },
    ],
    imageUrl: null, photoUrl: null,
  };
  const plan2 = buildMigrationPlan(sameTwice, idx, COLLECTED, PRIMARY);
  assert.equal(plan2.status, 'ready');
  assert.equal(plan2.copies.length, 1);
  assert.equal(plan2.copies[0].sourceBucket, PRIMARY);
  assert.equal(plan2.newImages.length, 1);
  assert.equal(plan2.dedupedEntries, 1);
});

test('varredura F2: alias canônico cdn-dev pula; cdn-prod comprovado converte; firebase quebrado pula', () => {
  const base = { id: 'abc123', galleryRevision: 0, images: [], photoUrl: `https://cdn.luisices.com.br/${LEGACY}` };
  const idx = indexOf([[LEGACY, [PRIMARY], 'dono1'], [CANON, [PRIMARY], 'dono1']]);
  const dev = { ...base, imageUrl: `https://cdn-dev.luisices.com.br/${CANON}` };
  const planDev = buildMigrationPlan(dev, idx, COLLECTED, PRIMARY);
  assert.equal(planDev.status, 'skip');
  assert.match(planDev.skipReasons.join(' '), /cdn-dev/);

  const prod = { ...base, imageUrl: `https://cdn.luisices.com.br/${CANON}` };
  const planProd = buildMigrationPlan(prod, idx, COLLECTED, PRIMARY);
  assert.equal(planProd.status, 'ready');
  assert.equal(planProd.newImages[0].storagePath, CANON);

  const fbBroken = { ...base, imageUrl: `https://firebasestorage.googleapis.com/v0/b/${LEGACY_BUCKET}/o/${encodeURIComponent(CANON)}?alt=media` };
  const planFb = buildMigrationPlan(fbBroken, idx, COLLECTED, PRIMARY);
  assert.equal(planFb.status, 'skip');
  assert.match(planFb.skipReasons.join(' '), /bucket nomeado/);
});

test('varredura images: divergente, canônica de outro produto e id divergente pulam; strings viram objeto; inválida pula', () => {
  const idx = indexOf([[LEGACY, [PRIMARY], 'dono1'], [CANON, [PRIMARY], 'dono1']]);
  const withLegacy = (entry) => ({ id: 'abc123', galleryRevision: 0, images: [entry, { id: 'x', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }], imageUrl: null, photoUrl: null });

  const divergent = withLegacy({ id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${LEGACY2}`, storagePath: CANON });
  assert.equal(buildMigrationPlan(divergent, idx, COLLECTED, PRIMARY).status, 'skip');

  const foreign = withLegacy({ id: '0123456789abcdef0123456789abcdef', url: 'https://cdn.luisices.com.br/store/products/store_product_outro99_asset-0123456789abcdef0123456789abcdef.webp', storagePath: 'store/products/store_product_outro99_asset-0123456789abcdef0123456789abcdef.webp' });
  assert.equal(buildMigrationPlan(foreign, idx, COLLECTED, PRIMARY).status, 'skip');

  const wrongId = withLegacy({ id: 'ffffffffffffffffffffffffffffffff', url: `https://cdn.luisices.com.br/${CANON}`, storagePath: CANON });
  assert.equal(buildMigrationPlan(wrongId, idx, COLLECTED, PRIMARY).status, 'skip');

  const stringCanon = withLegacy(`https://cdn.luisices.com.br/${CANON}`);
  const planStr = buildMigrationPlan(stringCanon, idx, COLLECTED, PRIMARY);
  assert.equal(planStr.status, 'ready');
  assert.deepEqual(planStr.newImages[0], { id: '0123456789abcdef0123456789abcdef', url: `https://cdn.luisices.com.br/${CANON}`, storagePath: CANON });

  const stringExternal = withLegacy('https://images.unsplash.com/photo-7');
  const planExt = buildMigrationPlan(stringExternal, idx, COLLECTED, PRIMARY);
  assert.equal(planExt.status, 'ready');
  assert.equal(planExt.newImages[0].storagePath, null);
  assert.match(planExt.newImages[0].id, /^[a-f0-9]{32}$/);

  const invalid = withLegacy({ id: 'x', url: '::not-a-url::', storagePath: null });
  assert.equal(buildMigrationPlan(invalid, idx, COLLECTED, PRIMARY).status, 'skip');
});

test('varredura P2: userId da cópia vem do bucket EFETIVAMENTE resolvido, não do primeiro do índice', () => {
  const fb = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media`;
  const idx = new Map([[LEGACY, {
    buckets: [PRIMARY, LEGACY_BUCKET],
    userIdByBucket: { [PRIMARY]: 'donoDoPrimario', [LEGACY_BUCKET]: 'donoDoLegado' },
  }]]);
  const product = {
    id: 'abc123', galleryRevision: 0, userId: 'donoDoProduto',
    images: [{ id: 'a', url: fb(LEGACY_BUCKET, LEGACY), storagePath: null }],
    imageUrl: null, photoUrl: null,
  };
  const plan = buildMigrationPlan(product, idx, COLLECTED, PRIMARY);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.copies.length, 1);
  assert.equal(plan.copies[0].sourceBucket, LEGACY_BUCKET);
  assert.equal(plan.copies[0].userId, 'donoDoLegado');
});

test('varredura P1 (script): parseBatchSize só aceita inteiro >= 1, sem prefixo nem sufixo', () => {
  assert.equal(parseBatchSize('5'), 5);
  assert.equal(parseBatchSize('120'), 120);
  for (const bad of ['5; rm -rf /', '5abc', 'abc', '2.5', '-3', '0', '', ' 5', '5 ', '$(reboot)']) {
    assert.throws(() => parseBatchSize(bad), /batch-size/, `deveria rejeitar: ${JSON.stringify(bad)}`);
  }
});

test('varredura P1 (workflow): nenhum input de dispatch interpolado dentro de blocos run:', async () => {
  const { readFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const candidates = [
    new URL('./migrate-legacy-gallery.yml', import.meta.url),
    new URL('../.github/workflows/migrate-legacy-gallery.yml', import.meta.url),
  ];
  const found = candidates.find((u) => existsSync(u));
  assert.ok(found, 'workflow da migração não encontrado pros testes');
  const yml = await readFile(found, 'utf8');
  const lines = yml.split('\n');
  let inRun = false;
  let runIndent = 0;
  const offenders = [];
  lines.forEach((line, i) => {
    const runMatch = line.match(/^(\s*)run:\s*[|>]?\s*$/);
    if (runMatch) { inRun = true; runIndent = runMatch[1].length; return; }
    if (inRun) {
      const indent = line.match(/^(\s*)/)[1].length;
      if (line.trim() !== '' && indent <= runIndent) inRun = false;
    }
    if (inRun && line.includes('${{ inputs.')) offenders.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(offenders, []);
  // Os inputs chegam ao shell por env: (não por interpolação):
  assert.match(yml, /MIGRATION_MODE:\s*\$\{\{\s*inputs\.mode\s*\}\}/);
  assert.match(yml, /MIGRATION_BATCH_SIZE:\s*\$\{\{\s*inputs\.batch_size\s*\}\}/);
});

test('varredura P2 (metadata): cópia existente com OUTRO dono NÃO é reutilizada — recopia com o dono resolvido', () => {
  // Cenário reproduzido: o plano resolve o userId da origem (bucket legado);
  // no destino já existe uma cópia deixada por tentativa anterior com a
  // metadata de OUTRO dono.
  const idx = new Map([[LEGACY, {
    buckets: [LEGACY_BUCKET],
    userIdByBucket: { [LEGACY_BUCKET]: 'donoResolvido' },
  }]]);
  const product = {
    id: 'abc123', galleryRevision: 0, userId: 'donoDoProduto',
    images: [{ id: 'a', url: `https://cdn.luisices.com.br/${LEGACY}`, storagePath: null }],
    imageUrl: null, photoUrl: null,
  };
  const plan = buildMigrationPlan(product, idx, COLLECTED, PRIMARY);
  assert.equal(plan.status, 'ready');
  const copy = plan.copies[0];
  assert.equal(copy.userId, 'donoResolvido');

  const existingWrongOwner = {
    contentType: 'image/webp',
    metadata: { productId: 'abc123', assetId: copy.assetId, userId: 'outroDono' },
  };
  // O ramo de reuso de main() só reutiliza quando hasCanonicalMetadata é true:
  assert.equal(hasCanonicalMetadata(existingWrongOwner, 'abc123', copy), false);

  // Recópia: as opções de save carregam o dono resolvido, e a metadata final
  // (forma do getMetadata) confere com ele:
  const saveOptions = canonicalSaveOptions(copy, 'abc123');
  assert.equal(saveOptions.metadata.metadata.userId, 'donoResolvido');
  const finalMetadata = { contentType: 'image/webp', metadata: saveOptions.metadata.metadata };
  assert.equal(hasCanonicalMetadata(finalMetadata, 'abc123', copy), true);
});

test('varredura P1 (alias canônico): bucket nomeado ≠ primário com o caminho TAMBÉM no primário pula (a CDN serviria o objeto errado)', () => {
  const fb = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media`;
  const idx = indexOf([[LEGACY, [PRIMARY], 'dono1'], [CANON, [PRIMARY, LEGACY_BUCKET], 'dono1']]);
  const product = {
    id: 'abc123', galleryRevision: 0,
    images: [],
    imageUrl: fb(LEGACY_BUCKET, CANON),
    photoUrl: `https://cdn.luisices.com.br/${LEGACY}`,
  };
  const plan = buildMigrationPlan(product, idx, COLLECTED, PRIMARY);
  assert.equal(plan.status, 'skip');
  assert.match(plan.skipReasons.join(' '), /primário/);
});

test('varredura P1 (alias canônico): células seguras convertem — nomeado = primário; nomeado ≠ primário com existência só no nomeado', () => {
  const fb = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media`;
  const base = { id: 'abc123', galleryRevision: 0, images: [], photoUrl: `https://cdn.luisices.com.br/${LEGACY}` };

  const idxPrimary = indexOf([[LEGACY, [PRIMARY], 'dono1'], [CANON, [PRIMARY, LEGACY_BUCKET], 'dono1']]);
  const namedPrimary = { ...base, imageUrl: fb(PRIMARY, CANON) };
  const planA = buildMigrationPlan(namedPrimary, idxPrimary, COLLECTED, PRIMARY);
  assert.equal(planA.status, 'ready');
  assert.equal(planA.newImages[0].storagePath, CANON);
  assert.equal(planA.newImages[0].url, `https://cdn.luisices.com.br/${CANON}`);

  const idxOnlyNamed = indexOf([[LEGACY, [PRIMARY], 'dono1'], [CANON, [LEGACY_BUCKET], 'dono1']]);
  const namedOnly = { ...base, imageUrl: fb(LEGACY_BUCKET, CANON) };
  const planB = buildMigrationPlan(namedOnly, idxOnlyNamed, COLLECTED, PRIMARY);
  assert.equal(planB.status, 'ready');
  assert.equal(planB.newImages[0].storagePath, CANON);
  assert.equal(planB.newImages[0].url, `https://cdn.luisices.com.br/${CANON}`);
});
