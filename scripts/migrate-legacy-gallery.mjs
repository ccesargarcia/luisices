#!/usr/bin/env node
/**
 * Migração das fotos legadas da galeria de produtos da vitrine (produção).
 *
 * Para cada produto com referência legada gerenciada (pré-galeria canônica):
 *  1. COPIA (nunca move/renomeia) o objeto legado pro caminho canônico
 *     store/products/store_product_<productId>_asset-<assetId>.webp, com
 *     assetId DETERMINÍSTICO = sha256(productId + '\n' + caminhoLegado)[0:32],
 *     transcodificando pra WebP real (máx. 2048px, qualidade 0.85 — os mesmos
 *     parâmetros do otimizador do app) e gravando a metadata completa da
 *     galeria (productId, assetId, userId), como exige
 *     functions/orders/storeProductGalleryCore.js (assertStorageObjectsExist).
 *  2. Commit transacional POR PRODUTO replicando o commit da galeria:
 *     confere galleryRevision (conflito = produto pulado, sem tocar nos
 *     outros), images com as cópias canônicas, imageUrl = capa (images[0]),
 *     photoUrl removido, galleryRevision + 1, catalogVersion bumpado.
 *     NENHUM tombstone: nenhum caminho canônico é removido por esta migração
 *     e os objetos legados ficam intactos (a limpeza é etapa separada).
 *
 * Modos:
 *  --mode=dry-run (PADRÃO): só leitura; produz o plano por produto.
 *  --mode=apply --batch-size=N --confirm-project=<projeto>: executa no máximo
 *     N produtos prontos, com snapshot pré-apply dos documentos afetados e
 *     ledger por produto (base do rollback: restaurar os campos de imagem do
 *     snapshot; os objetos legados nunca são apagados aqui).
 *
 * Idempotente: assetId determinístico + produto já canônico sai como 'noop'
 * + cópia já existente com a metadata certa é reaproveitada.
 *
 * Uso (GitHub Actions, credencial via GOOGLE_APPLICATION_CREDENTIALS):
 *   node scripts/migrate-legacy-gallery.mjs --project=papelaria-dashboard \
 *     --confirm-project=papelaria-dashboard --mode=dry-run --out-dir=.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CANONICAL_PATH_RE,
  buildInventory,
  classifyReference,
  collectStorageObjectNames,
  coverReference,
  productReferences,
} from './audit-legacy-gallery.mjs';

export const MAX_GALLERY_IMAGES = 6;
export const CDN_PROD_BASE = 'https://cdn.luisices.com.br';

/** assetId determinístico da cópia canônica de uma foto legada. */
export function deterministicAssetId(productId, legacyPath) {
  return createHash('sha256').update(`${productId}\n${legacyPath}`).digest('hex').slice(0, 32);
}

export function canonicalPathFor(productId, assetId) {
  return `store/products/store_product_${productId}_asset-${assetId}.webp`;
}

export function cdnUrlFor(canonicalPath) {
  return `${CDN_PROD_BASE}/${canonicalPath}`;
}

function revisionOf(product) {
  return Number.isSafeInteger(product?.galleryRevision) && product.galleryRevision >= 0
    ? product.galleryRevision
    : 0;
}

/**
 * Plano de migração de UM produto (puro, sem rede).
 * objectIndex: Map<path, { buckets: string[], userIdByBucket: Object }> —
 * onde o objeto existe (buckets coletados) e o userId da metadata dele EM
 * CADA bucket (a cópia usa o da origem efetivamente resolvida).
 * Retorna { productId, status: 'ready'|'noop'|'skip', skipReasons, copies,
 *           newImages, imageUrlAction, photoUrlAction, expectedRevision,
 *           photoUrlAbsorbed }
 */
export function buildMigrationPlan(product, objectIndex, collectedBuckets = [], primaryBucket = null) {
  const productId = product.id;
  const plan = {
    productId,
    status: 'ready',
    skipReasons: [],
    copies: [],
    newImages: null,
    imageUrlAction: null,
    photoUrlAction: 'delete',
    photoUrlAbsorbed: false,
    dedupedEntries: 0,
    expectedRevision: revisionOf(product),
    source: {
      images: Array.isArray(product.images) ? structuredClone(product.images) : (product.images ?? null),
      imageUrl: product.imageUrl ?? null,
      photoUrl: product.photoUrl ?? null,
    },
  };
  const skip = (reason) => {
    plan.status = 'skip';
    plan.skipReasons.push(reason);
  };

  // Identidade completa de uma cópia: caminho + bucket EFETIVAMENTE
  // resolvido. O mesmo caminho resolvido pra buckets diferentes dentro de
  // um produto = alvos diferentes sem equivalência comprovada → pula.
  const copyByPath = new Map();
  const resolutionByPath = new Map();
  const ensureCopy = (legacyPath, resolvedBucket, info, userIdFallback) => {
    if (copyByPath.has(legacyPath)) return copyByPath.get(legacyPath);
    const assetId = deterministicAssetId(productId, legacyPath);
    const canonicalPath = canonicalPathFor(productId, assetId);
    const copy = {
      legacyPath,
      sourceBucket: resolvedBucket,
      sourceBuckets: info?.buckets ?? [],
      assetId,
      canonicalPath,
      newUrl: cdnUrlFor(canonicalPath),
      userId: info?.userIdByBucket?.[resolvedBucket] ?? userIdFallback,
    };
    copyByPath.set(legacyPath, copy);
    plan.copies.push(copy);
    return copy;
  };

  // Classifica uma referência legada gerenciada: devolve a cópia planejada ou
  // registra o motivo de pulo do produto. null = referência não migrável aqui.
  const handleLegacyRef = (classified) => {
    const { path, target } = classified;
    if (classified.divergent) {
      skip(`referência legada não verificada (divergência url×storagePath): ${path}`);
      return null;
    }
    if (target?.type === 'cdn-dev') {
      skip(`referência legada não verificada (cdn-dev, fora do inventário): ${path}`);
      return null;
    }
    const info = objectIndex.get(path);
    if (target?.type === 'firebase' && target.bucket) {
      if (!collectedBuckets.includes(target.bucket)) {
        skip(`referência legada não verificada (bucket não coletado ${target.bucket}): ${path}`);
        return null;
      }
      if (!info || !info.buckets.includes(target.bucket)) {
        skip(`referência legada quebrada no bucket nomeado (${target.bucket}): ${path}`);
        return null;
      }
    } else if (!info || info.buckets.length === 0) {
      skip(`referência legada quebrada (objeto não encontrado): ${path}`);
      return null;
    }
    // Bucket efetivamente resolvido: o nomeado (Firebase) ou, pros alvos de
    // qualquer bucket (CDN/storagePath), o primário quando tem o objeto —
    // a mesma ordem de fallback do worker de CDN — senão o primeiro coletado.
    const resolvedBucket = target?.type === 'firebase' && target.bucket
      ? target.bucket
      : (primaryBucket && info.buckets.includes(primaryBucket) ? primaryBucket : info.buckets[0]);
    if (resolutionByPath.has(path) && resolutionByPath.get(path) !== resolvedBucket) {
      skip(`mesmo caminho legado resolvido pra buckets diferentes (${resolutionByPath.get(path)} × ${resolvedBucket}): ${path}`);
      return null;
    }
    resolutionByPath.set(path, resolvedBucket);
    const copy = ensureCopy(path, resolvedBucket, info, typeof product.userId === 'string' ? product.userId : null);
    if (!copy.userId) skip(`sem userId pra metadata canônica da cópia de: ${path}`);
    return copy;
  };

  // Valida uma referência CANÔNICA que será mantida/convertida: o caminho tem
  // que ser deste produto, sem divergência url×storagePath, e (quando a
  // referência vem de um alias e será CONVERTIDA pra URL da CDN de produção)
  // o alvo de produção tem que estar comprovado no inventário coletado.
  const canonicalAssetOf = (path) => {
    const match = typeof path === 'string'
      ? path.match(/^store\/products\/store_product_([A-Za-z0-9_-]{1,128})_asset-([a-f0-9]{32})\.webp$/)
      : null;
    return match ? { ownerId: match[1], assetId: match[2] } : null;
  };
  const proveCanonicalTarget = (classified) => {
    const { path, target } = classified;
    if (target?.type === 'cdn-dev') {
      skip(`referência canônica não verificada (cdn-dev, fora do inventário): ${path}`);
      return false;
    }
    const info = objectIndex.get(path);
    if (target?.type === 'firebase' && target.bucket) {
      if (!collectedBuckets.includes(target.bucket)) {
        skip(`referência canônica não verificada (bucket não coletado ${target.bucket}): ${path}`);
        return false;
      }
      if (!info || !info.buckets.includes(target.bucket)) {
        skip(`referência canônica quebrada no bucket nomeado (${target.bucket}): ${path}`);
        return false;
      }
      // Converter pra URL da CDN só é seguro se a resolução da CDN entregar
      // ESTE objeto: o worker tenta o primário primeiro e só cai pro legado
      // em 404. Bucket nomeado ≠ primário com o caminho TAMBÉM no primário
      // serviria o objeto do primário (possivelmente outra foto) — pula.
      // Nomeado = primário, ou existência só no nomeado (404 → fallback),
      // convertem com segurança.
      if (primaryBucket && target.bucket !== primaryBucket && info.buckets.includes(primaryBucket)) {
        skip(`referência canônica nomeia o bucket ${target.bucket}, mas o caminho também existe no primário — a CDN serviria o objeto do primário (equivalência não comprovada): ${path}`);
        return false;
      }
      return true;
    }
    if (!info || info.buckets.length === 0) {
      skip(`referência canônica quebrada (objeto não encontrado): ${path}`);
      return false;
    }
    return true;
  };

  const images = Array.isArray(product.images) ? product.images : [];
  const newImages = [];
  let sawLegacy = false;

  for (const entry of images) {
    const isString = typeof entry === 'string';
    const ref = isString
      ? { url: entry, storagePath: null }
      : { url: typeof entry?.url === 'string' ? entry.url : null, storagePath: typeof entry?.storagePath === 'string' ? entry.storagePath : null };
    const classified = classifyReference(ref);
    if (classified.divergent) {
      // Qualquer classe com url×storagePath divergentes: identidade ambígua.
      sawLegacy = true;
      skip(`referência com url e storagePath divergentes: ${classified.path ?? ref.url ?? ''}`);
      newImages.push(entry);
      continue;
    }
    if (classified.kind === 'legacy') {
      sawLegacy = true;
      const copy = handleLegacyRef(classified);
      if (copy) newImages.push({ id: copy.assetId, url: copy.newUrl, storagePath: copy.canonicalPath });
    } else if (classified.kind === 'canonical') {
      // Passa pela galeria, mas conferindo o contrato: caminho DESTE produto
      // e id da entrada igual ao assetId do caminho (o normalizeGallery
      // rejeita os dois desvios). Entrada string vira objeto — o formato que
      // a galeria grava — com o id derivado do próprio caminho.
      const parsed = canonicalAssetOf(classified.path);
      if (!parsed || parsed.ownerId !== productId) {
        sawLegacy = true;
        skip(`foto canônica de outro produto ou malformada em images: ${classified.path}`);
        newImages.push(entry);
        continue;
      }
      if (!isString && typeof entry?.id === 'string' && entry.id !== parsed.assetId) {
        sawLegacy = true;
        skip(`id da foto canônica difere do assetId do caminho: ${classified.path}`);
        newImages.push(entry);
        continue;
      }
      newImages.push({ id: parsed.assetId, url: ref.url, storagePath: classified.path });
    } else if (classified.kind === 'external') {
      // Externa passa; string vira objeto com id determinístico da URL (o
      // formato que a galeria grava), sem inventar outro conteúdo.
      newImages.push(isString
        ? { id: deterministicExternalId(entry), url: entry, storagePath: null }
        : entry);
    } else if (classified.kind === 'invalid') {
      sawLegacy = true;
      skip(`entrada de imagem inválida em images (a galeria a rejeitaria): ${ref.url ?? '(sem url)'}`);
      newImages.push(entry);
    } else {
      // managed-unparseable / managed-other-prefix: gerenciada fora do escopo
      // store/products/ — revisão manual, produto pulado.
      sawLegacy = true;
      skip(`referência gerenciada fora do escopo da migração (${classified.kind}): ${classified.path ?? ref.url ?? ''}`);
      newImages.push(entry);
    }
  }

  // Aliases (imageUrl/photoUrl): o commit da galeria grava imageUrl=images[0]
  // e remove photoUrl — então TODO alias precisa estar representado na
  // galeria resultante, senão a referência se perde em silêncio:
  // - legado: copiado (validação de alvo antes de deduplicar);
  // - canônico fora de images: entra como entrada canônica, com o alvo de
  //   produção COMPROVADO antes de converter pra URL da CDN de produção
  //   (cdn-dev/bucket não coletado/quebrada = pula pra revisão manual);
  // - externo: entra como entrada externa (storagePath null, id
  //   determinístico da URL) — como CAPA (imageUrl) ele só é preservável com
  //   images vazio, onde vira images[0]; com images não vazio, uma imageUrl
  //   externa fora da galeria é inconsistência (capa fora da galeria) e o
  //   produto é pulado pra revisão manual;
  // - inválido/gerenciado fora do escopo: representado pela URL em images ou
  //   o produto é pulado — nunca descartado em silêncio.
  const pathsInImages = new Set(newImages.map((e) => (typeof e === 'object' && e ? e.storagePath : null)).filter(Boolean));
  const urlsInImages = new Set(images.map((e) => (typeof e === 'string' ? e : (typeof e?.url === 'string' ? e.url : null))).filter(Boolean));
  const aliasEntries = []; // { entry, isCover, fromPhotoUrl }
  const aliasPaths = new Set();
  const aliasUrls = new Set();

  const handleAlias = (alias, isCover) => {
    const classified = classifyReference({ url: alias, storagePath: null });
    if (classified.kind === 'legacy') {
      sawLegacy = true;
      const isNewCopy = !(classified.path && copyByPath.has(classified.path));
      const copy = handleLegacyRef(classified);
      if (copy && isNewCopy && !aliasPaths.has(copy.canonicalPath)) {
        aliasPaths.add(copy.canonicalPath);
        aliasUrls.add(copy.newUrl);
        aliasEntries.push({ entry: { id: copy.assetId, url: copy.newUrl, storagePath: copy.canonicalPath }, isCover, fromPhotoUrl: !isCover });
      }
      return;
    }
    if (classified.kind === 'canonical') {
      const path = classified.path;
      const parsed = canonicalAssetOf(path);
      if (!parsed || parsed.ownerId !== productId) {
        skip(`alias canônico de outro produto ou malformado: ${path}`);
        return;
      }
      if (!proveCanonicalTarget(classified)) return;
      // A validação do bucket nomeado vem antes da deduplicação por caminho:
      // a mesma key em buckets diferentes pode representar fotos distintas.
      if (pathsInImages.has(path) || aliasPaths.has(path)) return;
      aliasPaths.add(path);
      aliasUrls.add(cdnUrlFor(path));
      aliasEntries.push({ entry: { id: parsed.assetId, url: cdnUrlFor(path), storagePath: path }, isCover, fromPhotoUrl: !isCover });
      return;
    }
    if (classified.kind === 'external') {
      if (urlsInImages.has(alias) || aliasUrls.has(alias)) return;
      if (isCover && images.length > 0) {
        skip(`capa externa fora da galeria (imageUrl não está em images): ${alias}`);
        return;
      }
      aliasUrls.add(alias);
      aliasEntries.push({ entry: { id: deterministicExternalId(alias), url: alias, storagePath: null }, isCover, fromPhotoUrl: !isCover });
      return;
    }
    // invalid / managed-unparseable / managed-other-prefix
    if (urlsInImages.has(alias) || aliasUrls.has(alias)) return;
    skip(`alias não preservável pelo contrato da galeria (${classified.kind}): ${alias}`);
  };

  if (typeof product.imageUrl === 'string' && product.imageUrl) handleAlias(product.imageUrl, true);
  if (typeof product.photoUrl === 'string' && product.photoUrl) handleAlias(product.photoUrl, false);

  if (!sawLegacy && plan.status === 'ready') {
    plan.status = 'noop';
    return plan;
  }

  // A capa indicada por imageUrl define a primeira foto também quando já há
  // uma galeria. photoUrl é secundária e permanece depois das fotos existentes.
  const coverEntries = aliasEntries.filter((alias) => alias.isCover);
  const secondaryEntries = aliasEntries.filter((alias) => !alias.isCover);
  newImages.unshift(...coverEntries.map((alias) => alias.entry));
  for (const { entry, fromPhotoUrl } of secondaryEntries) {
    newImages.push(entry);
    if (fromPhotoUrl) plan.photoUrlAbsorbed = true;
  }

  // Dedupe do RESULTADO: a galeria rejeita storagePath ou URL repetidos —
  // duas referências à mesma foto (mesmo caminho/URL) viram uma entrada só,
  // a primeira, e a contagem fica registrada no plano.
  const seenResult = new Set();
  const deduped = [];
  for (const entry of newImages) {
    const key = (typeof entry === 'object' && entry)
      ? (entry.storagePath ? `path:${entry.storagePath}` : `url:${entry.url}`)
      : `raw:${String(entry)}`;
    if (seenResult.has(key)) { plan.dedupedEntries += 1; continue; }
    seenResult.add(key);
    deduped.push(entry);
  }

  if (deduped.length > MAX_GALLERY_IMAGES) {
    skip(`galeria resultante excede o limite de ${MAX_GALLERY_IMAGES} fotos (${deduped.length})`);
  }

  plan.newImages = deduped;
  if (deduped.length > 0) {
    const first = deduped[0];
    plan.imageUrlAction = { type: 'set', url: typeof first === 'string' ? first : first.url };
  } else {
    plan.imageUrlAction = { type: 'delete' };
  }
  if (plan.skipReasons.length > 0) plan.status = 'skip';
  return plan;
}


/**
 * Opções do save() da cópia canônica: a metadata customizada da galeria vai
 * ANINHADA em metadata.metadata (é de lá que o assertStorageObjectsExist lê
 * productId/assetId/userId) — campos de topo do recurso não viram metadata.
 */
export function canonicalSaveOptions(copy, productId) {
  return {
    contentType: 'image/webp',
    metadata: {
      metadata: {
        productId,
        assetId: copy.assetId,
        userId: copy.userId,
        migratedFrom: copy.legacyPath,
      },
    },
  };
}

/** A metadata retornada do objeto confere com a canônica esperada? */
export function hasCanonicalMetadata(metadata, productId, copy) {
  return metadata?.contentType === 'image/webp'
    && metadata?.metadata?.productId === productId
    && metadata?.metadata?.assetId === copy.assetId
    && metadata?.metadata?.userId === copy.userId;
}

/** Stringify estável (chaves ordenadas) pra comparar campos de imagem. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry ?? null)).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key] ?? null)}`).join(',')}}`;
}

/** id determinístico de uma entrada externa preservada (charset da galeria). */
export function deterministicExternalId(url) {
  return createHash('sha256').update(`external\n${url}`).digest('hex').slice(0, 32);
}

function normalizedImageFields(source) {
  return {
    images: source?.images ?? null,
    imageUrl: source?.imageUrl ?? null,
    photoUrl: source?.photoUrl ?? null,
  };
}

/** Os campos de imagem atuais são EXATAMENTE os que o plano leu? */
export function imageFieldsMatch(current, source) {
  return stableStringify(normalizedImageFields(current)) === stableStringify(normalizedImageFields(source));
}

/** Decisão pura do commit: revisão atual confere com a esperada? */
export function decideCommit(currentRevision, expectedRevision) {
  return currentRevision === expectedRevision ? 'commit' : 'skip-conflict';
}

/**
 * Guarda completa do commit: além da galleryRevision, os campos de imagem
 * atuais têm que ser idênticos aos que o plano leu. O caminho legado de
 * edição (updateStoreProductWithPhoto → updateStoreProduct) grava imageUrl
 * SEM incrementar galleryRevision — uma edição por ele entre o plano e o
 * commit muda os campos sem mudar a revisão, e a migração NÃO pode
 * sobrescrevê-la com o plano velho.
 */
export function commitGuard(current, plan) {
  if (decideCommit(revisionOf(current), plan.expectedRevision) !== 'commit') return 'skip-conflict';
  return imageFieldsMatch(current, plan.source) ? 'commit' : 'skip-conflict';
}

/**
 * Orquestra a aplicação de UM plano com dependências injetadas (testável sem
 * rede): deps = { copyObject(copy) -> {copied, alreadyExisted}, commit(plan) ->
 * 'committed'|'skipped-conflict'|'skipped-missing' }.
 * Falha de cópia/transcodificação aborta o produto ANTES do commit.
 */
export async function applyProductPlan(plan, deps) {
  const copyResults = [];
  for (const copy of plan.copies) {
    try {
      const result = await deps.copyObject(copy);
      copyResults.push({ ...copy, copied: result.copied, alreadyExisted: result.alreadyExisted });
    } catch (error) {
      return { productId: plan.productId, status: 'failed-copy', error: String(error?.message || error), copies: copyResults };
    }
  }
  let outcome;
  try {
    outcome = await deps.commit(plan);
  } catch (error) {
    // Falha de commit (transação rejeitada, rede) NÃO derruba o run: vira
    // entrada de ledger failed-commit e os demais produtos continuam.
    return { productId: plan.productId, status: 'failed-commit', error: String(error?.message || error), copies: copyResults };
  }
  if (outcome === 'committed') return { productId: plan.productId, status: 'migrated', copies: copyResults };
  return { productId: plan.productId, status: outcome, copies: copyResults };
}

/**
 * Registra uma entrada no ledger e PERSISTE na hora (persist = escrita do
 * ledger inteiro até aqui). Uma rejeição no meio do run ou o timeout do job
 * não apaga o registro dos produtos já processados.
 */
export function recordLedgerEntry(ledger, entry, persist) {
  ledger.entries.push(entry);
  ledger.totals = {
    attempted: ledger.entries.length,
    migrated: ledger.entries.filter((e) => e.status === 'migrated').length,
    skippedConflict: ledger.entries.filter((e) => e.status === 'skipped-conflict').length,
    failedCopy: ledger.entries.filter((e) => e.status === 'failed-copy').length,
    failedCommit: ledger.entries.filter((e) => e.status === 'failed-commit').length,
  };
  persist(ledger);
  return ledger;
}

function parseCliArgs(argv) {
  const args = {};
  for (const arg of argv) {
    const match = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!match) throw new Error(`Argumento não reconhecido: ${arg}`);
    args[match[1]] = match[2] ?? 'true';
  }
  return args;
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** batch-size estrito: só dígitos, inteiro seguro >= 1 (parseInt aceitaria
 * prefixos como '5abc' — aqui qualquer sufixo/prefixo rejeita). */
export function parseBatchSize(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (!/^\d+$/.test(text)) {
    throw new Error('O modo apply exige --batch-size=N (inteiro >= 1): quantos produtos migrar nesta execução.');
  }
  const value = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('O modo apply exige --batch-size=N (inteiro >= 1): quantos produtos migrar nesta execução.');
  }
  return value;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const project = args.project;
  const mode = args.mode || 'dry-run';
  if (!project || args['confirm-project'] !== project) {
    throw new Error('Uso: --project=<projeto> --confirm-project=<mesmo projeto> [--mode=dry-run|apply] [--batch-size=N] [--out-dir=.]');
  }
  if (mode !== 'dry-run' && mode !== 'apply') throw new Error(`--mode inválido: ${mode}`);
  let batchSize = null;
  if (mode === 'apply') batchSize = parseBatchSize(args['batch-size']);
  const outDir = args['out-dir'] || '.';

  const { initializeApp, getApps } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const { getStorage } = await import('firebase-admin/storage');
  const primaryBucket = args.bucket || `${project}.firebasestorage.app`;
  if (!getApps().length) initializeApp({ projectId: project, storageBucket: primaryBucket });
  const db = getFirestore();
  const storage = getStorage();

  const snap = await db.collection('storeProducts').get();
  const products = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const { objectsByBucket, buckets } = await collectStorageObjectNames(storage, project, primaryBucket);

  // Índice de objetos: caminho -> buckets onde existe. O userId é lido da
  // metadata POR (bucket, caminho): o mesmo caminho em dois buckets pode ter
  // donos diferentes, e a cópia usa o da origem efetivamente resolvida.
  const objectIndex = new Map();
  for (const { bucket, objects } of objectsByBucket) {
    for (const name of objects) {
      if (!objectIndex.has(name)) objectIndex.set(name, { buckets: [], userIdByBucket: {} });
      objectIndex.get(name).buckets.push(bucket);
    }
  }
  const inventory = buildInventory(products, objectsByBucket);
  const affectedIds = new Set(inventory.perProduct.map((p) => p.productId));
  const affected = products.filter((p) => affectedIds.has(p.id));

  const legacyPaths = new Set();
  for (const product of affected) {
    for (const ref of productReferences(product)) {
      const classified = classifyReference(ref);
      if (classified.kind === 'legacy' && classified.path) legacyPaths.add(classified.path);
    }
  }
  for (const path of legacyPaths) {
    const info = objectIndex.get(path);
    if (!info || info.buckets.length === 0) continue;
    for (const bucket of info.buckets) {
      try {
        const [metadata] = await storage.bucket(bucket).file(path).getMetadata();
        info.userIdByBucket[bucket] = metadata?.metadata?.userId || null;
      } catch { info.userIdByBucket[bucket] = null; }
    }
  }

  const plans = affected.map((product) => buildMigrationPlan(product, objectIndex, objectsByBucket.map((entry) => entry.bucket), primaryBucket));
  const totals = {
    products: products.length,
    affectedProducts: affected.length,
    ready: plans.filter((p) => p.status === 'ready').length,
    noop: plans.filter((p) => p.status === 'noop').length,
    skip: plans.filter((p) => p.status === 'skip').length,
    copiesPlanned: plans.reduce((sum, p) => sum + p.copies.length, 0),
  };

  if (mode === 'dry-run') {
    const plano = { projectId: project, mode, generatedAt: new Date().toISOString(), buckets, totals, plans };
    writeJson(`${outDir}/plano-migracao-fotos-legadas.json`, plano);
    console.log(JSON.stringify(totals, null, 2));
    return;
  }

  // APPLY — snapshot ANTES de qualquer escrita (base do rollback).
  const snapshot = {
    projectId: project,
    generatedAt: new Date().toISOString(),
    note: 'Snapshot pré-apply dos documentos afetados. Rollback = restaurar images/imageUrl/photoUrl/galleryRevision destes documentos; objetos legados nunca são apagados nesta migração.',
    products: affected.map((p) => ({ id: p.id, data: p })),
  };
  writeJson(`${outDir}/snapshot-pre-migracao.json`, snapshot);

  let sharp = null;
  try {
    sharp = (await import('sharp')).default;
  } catch {
    throw new Error('O modo apply exige o pacote "sharp" (transcodificação WebP). Instale com: npm install --no-save sharp');
  }

  const transcodeToWebp = async (buffer) =>
    sharp(buffer).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();

  const ledgerPath = `${outDir}/ledger-migracao-fotos-legadas.json`;
  const ledger = { projectId: project, mode, generatedAt: new Date().toISOString(), batchSize, entries: [], totals: { attempted: 0, migrated: 0, skippedConflict: 0, failedCopy: 0, failedCommit: 0 } };
  writeJson(ledgerPath, ledger);
  const readyPlans = plans.filter((p) => p.status === 'ready').slice(0, batchSize);
  const byId = new Map(products.map((p) => [p.id, p]));

  for (const plan of readyPlans) {
    const before = byId.get(plan.productId);
    const entry = {
      productId: plan.productId,
      startedAt: new Date().toISOString(),
      expectedRevision: plan.expectedRevision,
      before: { images: before.images ?? null, imageUrl: before.imageUrl ?? null, photoUrl: before.photoUrl ?? null, galleryRevision: revisionOf(before) },
      after: null,
      status: null,
      copies: [],
    };
    const deps = {
      copyObject: async (copy) => {
        const target = storage.bucket(primaryBucket).file(copy.canonicalPath);
        const [exists] = await target.exists();
        if (exists) {
          const [metadata] = await target.getMetadata();
          if (hasCanonicalMetadata(metadata, plan.productId, copy)) {
            return { copied: false, alreadyExisted: true };
          }
        }
        const [buffer] = await storage.bucket(copy.sourceBucket).file(copy.legacyPath).download();
        const webp = await transcodeToWebp(buffer);
        await target.save(webp, canonicalSaveOptions(copy, plan.productId));
        // Verificação pós-cópia: sem a metadata canônica conferida no objeto
        // gravado, o produto NÃO é commitado (a galeria rejeitaria a foto).
        const [savedMetadata] = await target.getMetadata();
        if (!hasCanonicalMetadata(savedMetadata, plan.productId, copy)) {
          throw new Error(`metadata canônica não conferida após a cópia de ${copy.canonicalPath}`);
        }
        return { copied: true, alreadyExisted: false };
      },
      commit: async (currentPlan) => {
        const productRef = db.doc(`storeProducts/${currentPlan.productId}`);
        const settingsRef = db.doc('storeSettings/public');
        return db.runTransaction(async (transaction) => {
          const [productSnap, settingsSnap] = await Promise.all([transaction.get(productRef), transaction.get(settingsRef)]);
          if (!productSnap.exists) return 'skipped-missing';
          const current = productSnap.data() || {};
          if (commitGuard(current, currentPlan) !== 'commit') return 'skipped-conflict';
          const now = Date.now();
          const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};
          const existingVersion = Number.isSafeInteger(settings.catalogVersion) ? settings.catalogVersion : 0;
          const updates = {
            images: currentPlan.newImages,
            galleryRevision: currentPlan.expectedRevision + 1,
            updatedAt: new Date(now),
            photoUrl: FieldValue.delete(),
          };
          if (currentPlan.imageUrlAction?.type === 'set') updates.imageUrl = currentPlan.imageUrlAction.url;
          else updates.imageUrl = FieldValue.delete();
          transaction.update(productRef, updates);
          transaction.set(settingsRef, { catalogVersion: Math.max(now, existingVersion + 1) }, { merge: true });
          return 'committed';
        });
      },
    };
    const result = await applyProductPlan(plan, deps);
    entry.status = result.status;
    entry.error = result.error || null;
    entry.copies = result.copies || [];
    entry.finishedAt = new Date().toISOString();
    if (result.status === 'migrated') {
      entry.after = { images: plan.newImages, imageUrl: plan.imageUrlAction?.type === 'set' ? plan.imageUrlAction.url : null, photoUrl: null, galleryRevision: plan.expectedRevision + 1 };
    }
    recordLedgerEntry(ledger, entry, (current) => writeJson(ledgerPath, current));
    console.log(`${plan.productId}: ${result.status}`);
  }

  console.log(JSON.stringify({ totals, apply: ledger.totals }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
