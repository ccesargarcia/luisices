#!/usr/bin/env node
/**
 * Inventário SOMENTE LEITURA das fotos legadas da galeria de produtos da vitrine.
 *
 * Classifica as referências de foto de `storeProducts` (images, imageUrl, photoUrl)
 * espelhando as regras de functions/orders/storeProductGalleryCore.js:
 *  - canônica: storagePath/URL gerenciada no formato
 *    store/products/store_product_<productId>_asset-<32 hex>.webp
 *  - legada gerenciada: URL gerenciada (CDN ou firebasestorage) fora do formato canônico
 *    (ex.: store/products/store_product_<productId>_<timestamp>.<ext>)
 *  - externa: URL fora dos hosts gerenciados
 * Cruza com os objetos do Storage sob store/products/ para achar órfãos e quebradas.
 * NUNCA escreve: sem --apply (recusado), só get/list e o relatório JSON local.
 *
 * Uso (GitHub Actions, credencial via GOOGLE_APPLICATION_CREDENTIALS):
 *   node scripts/audit-legacy-gallery.mjs \
 *     --project=papelaria-dashboard \
 *     --confirm-read-only=papelaria-dashboard \
 *     [--out=inventario-fotos-legadas.json]
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CANONICAL_PATH_RE = /^store\/products\/store_product_[A-Za-z0-9_-]{1,128}_asset-[a-f0-9]{32}\.webp$/;
const MANAGED_HOSTS = new Set(['cdn.luisices.com.br', 'cdn-dev.luisices.com.br', 'firebasestorage.googleapis.com']);

function normalizedHostname(url) {
  return url.hostname.toLowerCase().replace(/\.+$/, '');
}

/** Espelha managedStoragePathFromUrl: path gerenciado, '' se malformado, null se não gerenciado. */
export function managedStoragePathFromUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const hostname = normalizedHostname(url);
  if (hostname === 'cdn.luisices.com.br' || hostname === 'cdn-dev.luisices.com.br') {
    try { return decodeURIComponent(url.pathname.replace(/^\/+/, '')); } catch { return ''; }
  }
  if (hostname === 'firebasestorage.googleapis.com') {
    const match = url.pathname.match(/\/o\/(.+)$/);
    if (!match) return '';
    try { return decodeURIComponent(match[1]); } catch { return ''; }
  }
  return null;
}

/**
 * Bucket nomeado numa URL do Firebase Storage (/v0/b/<bucket>/o/<path>).
 * Retorna o nome do bucket, ou null quando a URL não nomeia bucket
 * (CDN, storagePath cru) — nesses casos vale a semântica do worker de CDN,
 * que resolve o objeto com fallback primário→legado (qualquer bucket serve).
 */
export function managedBucketFromUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (normalizedHostname(url) !== 'firebasestorage.googleapis.com') return null;
  const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\//);
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return null; }
}

/**
 * Identidade do alvo de uma URL gerenciada:
 * - cdn-prod: cdn.luisices.com.br → buckets de produção (fallback primário→legado)
 * - cdn-dev: cdn-dev.luisices.com.br → buckets do projeto DEV (worker roteia por
 *   hostname, cloudflare/cdn-worker/src/index.js) — fora de um inventário de produção
 * - firebase: bucket nomeado na URL (pode ou não estar entre os coletados)
 * - null: host não gerenciado
 */
export function managedTargetFromUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const hostname = normalizedHostname(url);
  if (hostname === 'cdn.luisices.com.br') return { type: 'cdn-prod', bucket: null };
  if (hostname === 'cdn-dev.luisices.com.br') return { type: 'cdn-dev', bucket: null };
  if (hostname === 'firebasestorage.googleapis.com') return { type: 'firebase', bucket: managedBucketFromUrl(value) };
  return null;
}

/**
 * Classifica UMA referência de foto.
 * ref = { url?: string|null, storagePath?: string|null }
 * Retorna { kind, path, bucket, target }:
 * - target diz ONDE a existência deve ser conferida (bucket nomeado, qualquer
 *   bucket de produção, ou fora do inventário coletado → não verificada);
 * - bucket é o bucket nomeado numa URL Firebase, senão null.
 * storagePath cru tem target 'storage-path' (resolve nos buckets do projeto).
 */
export function classifyReference(ref) {
  const base = { bucket: null, target: null, divergent: false, urlPath: null };
  if (ref && typeof ref.storagePath === 'string' && ref.storagePath) {
    const path = ref.storagePath;
    const kind = CANONICAL_PATH_RE.test(path) ? 'canonical' : 'legacy';
    const url = typeof ref.url === 'string' && ref.url ? ref.url : null;
    if (!url) {
      // Sem URL: o storagePath é a identidade inteira da referência.
      return { ...base, kind, path, target: { type: 'storage-path', bucket: null } };
    }
    // COM URL presente, o ALVO vem da URL (é pra onde a referência aponta ao
    // ser renderizada), mesmo havendo storagePath — o alvo 'storage-path' é
    // reservado a referências sem URL que determine outro alvo. URL externa
    // (sem caminho gerenciado) não determina alvo de Storage: vale o
    // storagePath. URL gerenciada com caminho DIVERGENTE do storagePath é
    // anomalia de identidade: não verificada, nunca resolvida em silêncio.
    const urlTarget = managedTargetFromUrl(url);
    const urlPath = managedStoragePathFromUrl(url);
    if (urlTarget && urlPath !== null) {
      if (urlPath === '' || urlPath !== path) {
        return { ...base, kind, path, bucket: urlTarget.bucket, target: urlTarget, divergent: true, urlPath: urlPath || null };
      }
      return { ...base, kind, path, bucket: urlTarget.bucket, target: urlTarget };
    }
    return { ...base, kind, path, target: { type: 'storage-path', bucket: null } };
  }
  const url = ref?.url;
  if (typeof url !== 'string' || !url) return { ...base, kind: 'invalid', path: null };
  const managedPath = managedStoragePathFromUrl(url);
  if (managedPath === null) {
    try { new URL(url); return { ...base, kind: 'external', path: null }; }
    catch { return { ...base, kind: 'invalid', path: null }; }
  }
  if (managedPath === '') return { ...base, kind: 'managed-unparseable', path: null };
  const target = managedTargetFromUrl(url);
  const bucket = target?.type === 'firebase' ? target.bucket : null;
  if (CANONICAL_PATH_RE.test(managedPath)) return { ...base, kind: 'canonical', path: managedPath, bucket, target };
  if (!managedPath.startsWith('store/products/')) return { ...base, kind: 'managed-other-prefix', path: managedPath, bucket, target };
  return { ...base, kind: 'legacy', path: managedPath, bucket, target };
}

/** Extrai as referências de um produto (images em string ou objeto, imageUrl, photoUrl), sem duplicar. */
export function productReferences(product) {
  const refs = [];
  const seen = new Set();
  const push = (ref) => {
    const key = `${ref.storagePath ?? ''}|${ref.url ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };
  const images = Array.isArray(product?.images) ? product.images : [];
  for (const image of images) {
    if (typeof image === 'string') push({ url: image, storagePath: null });
    else if (image && typeof image === 'object' && !Array.isArray(image)) {
      push({ url: typeof image.url === 'string' ? image.url : null, storagePath: typeof image.storagePath === 'string' ? image.storagePath : null });
    }
  }
  for (const alias of [product?.imageUrl, product?.photoUrl]) {
    if (typeof alias === 'string' && alias) push({ url: alias, storagePath: null });
  }
  return refs;
}

/** A referência de capa: images[0], senão imageUrl, senão photoUrl. */
export function coverReference(product) {
  const images = Array.isArray(product?.images) ? product.images : [];
  if (images.length > 0) {
    const first = images[0];
    if (typeof first === 'string') return { url: first, storagePath: null };
    if (first && typeof first === 'object') {
      return { url: typeof first.url === 'string' ? first.url : null, storagePath: typeof first.storagePath === 'string' ? first.storagePath : null };
    }
  }
  if (typeof product?.imageUrl === 'string' && product.imageUrl) return { url: product.imageUrl, storagePath: null };
  if (typeof product?.photoUrl === 'string' && product.photoUrl) return { url: product.photoUrl, storagePath: null };
  return null;
}

/**
 * Monta o inventário a partir de dados já lidos (puro, testável sem rede).
 * products: [{ id, images, imageUrl, photoUrl }] · objectsByBucket: [{ bucket, objects: string[] }]
 */
export function buildInventory(products, objectsByBucket) {
  const setsByBucket = new Map();
  const unionSet = new Set();
  const pathBucketCount = new Map();
  let totalObjects = 0;
  let canonicalObjects = 0;
  const storageObjectsByBucket = {};
  for (const { bucket, objects } of objectsByBucket) {
    const set = new Set(objects);
    setsByBucket.set(bucket, set);
    storageObjectsByBucket[bucket] = objects.length;
    totalObjects += objects.length;
    for (const name of objects) {
      unionSet.add(name);
      pathBucketCount.set(name, (pathBucketCount.get(name) ?? 0) + 1);
      if (CANONICAL_PATH_RE.test(name)) canonicalObjects += 1;
    }
  }
  const duplicatePathsAcrossBuckets = [...pathBucketCount.entries()]
    .filter(([, count]) => count > 1)
    .map(([name]) => name)
    .sort();

  // Existência definida pela identidade COMPLETA do alvo da referência:
  // - firebase com bucket nomeado: confere SÓ naquele bucket, se ele foi
  //   coletado; bucket fora do inventário coletado → NÃO VERIFICADA;
  // - cdn-dev: o worker roteia pro projeto dev — fora de um inventário de
  //   produção → NÃO VERIFICADA (nunca resolvida contra objetos de produção);
  // - cdn-prod / storage-path / firebase sem bucket: qualquer bucket coletado
  //   (fallback primário→legado do worker de CDN).
  // Referência não verificada não entra em quebradas nem marca objeto como
  // referenciado: ela simplesmente não foi conferida.
  const verdictFor = (path, target, divergent = false) => {
    if (divergent) return 'unverified';
    if (!target) return 'unverified';
    if (target.type === 'cdn-dev') return 'unverified';
    if (target.type === 'firebase' && target.bucket) {
      if (!setsByBucket.has(target.bucket)) return 'unverified';
      return setsByBucket.get(target.bucket).has(path) ? 'exists' : 'missing';
    }
    return unionSet.has(path) ? 'exists' : 'missing';
  };
  const unverifiedReason = (target, classified) => {
    if (classified?.divergent) return `url e storagePath divergentes (url: ${classified.urlPath ?? 'ilegível'} × storagePath: ${classified.path})`;
    if (target?.type === 'cdn-dev') return 'cdn-dev: ambiente dev fora do inventário coletado (produção)';
    if (target?.type === 'firebase' && target.bucket) return `bucket fora do inventário coletado: ${target.bucket}`;
    return 'alvo fora do inventário coletado';
  };

  const counts = { canonical: 0, legacy: 0, external: 0, 'managed-unparseable': 0, 'managed-other-prefix': 0, invalid: 0 };
  const referencedQualified = new Set(); // `${bucket}|${path}` de refs que nomeiam bucket
  const referencedAnyBucket = new Set(); // paths de refs CDN-prod/storagePath
  const blockedProductIds = [];
  const perProduct = [];
  const brokenLegacyRefs = [];
  const unverifiedRefs = [];

  for (const product of products) {
    const refs = productReferences(product);
    let legacyCount = 0;
    const legacyPaths = [];
    for (const ref of refs) {
      const classified = classifyReference(ref);
      const { kind, path, bucket, target } = classified;
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (!path) continue;
      const verdict = verdictFor(path, target, classified.divergent);
      if (verdict === 'unverified') {
        unverifiedRefs.push({ productId: product.id, path, kind, reason: unverifiedReason(target, classified) });
        if (kind === 'legacy') { legacyCount += 1; legacyPaths.push(path); }
        continue;
      }
      if (bucket) referencedQualified.add(`${bucket}|${path}`);
      else referencedAnyBucket.add(path);
      if (kind === 'legacy') {
        legacyCount += 1;
        legacyPaths.push(path);
        if (verdict === 'missing') brokenLegacyRefs.push({ productId: product.id, path, bucket });
      }
    }
    if (legacyCount > 0) {
      blockedProductIds.push(product.id);
      const cover = coverReference(product);
      const coverClass = cover ? classifyReference(cover) : null;
      perProduct.push({
        productId: product.id,
        legacyCount,
        legacyPaths,
        legacyIsCover: coverClass?.kind === 'legacy',
      });
    }
  }

  const orphanLegacyObjects = [];
  let storageLegacyObjects = 0;
  for (const { bucket, objects } of objectsByBucket) {
    for (const name of objects) {
      if (!name.startsWith('store/products/') || CANONICAL_PATH_RE.test(name)) continue;
      storageLegacyObjects += 1;
      const referenced = referencedQualified.has(`${bucket}|${name}`) || referencedAnyBucket.has(name);
      if (!referenced) orphanLegacyObjects.push({ bucket, path: name });
    }
  }
  orphanLegacyObjects.sort((a, b) => `${a.bucket}|${a.path}`.localeCompare(`${b.bucket}|${b.path}`));

  return {
    totals: {
      products: products.length,
      productsWithLegacy: blockedProductIds.length,
      references: counts,
      storageObjectsUnderPrefix: totalObjects,
      storageObjectsByBucket,
      storageCanonicalObjects: canonicalObjects,
      storageLegacyObjects,
      orphanLegacyObjects: orphanLegacyObjects.length,
      brokenLegacyReferences: brokenLegacyRefs.length,
      duplicatePathsAcrossBuckets: duplicatePathsAcrossBuckets.length,
      unverifiedReferences: unverifiedRefs.length,
    },
    blockedProductIds,
    orphanLegacyObjects,
    brokenLegacyRefs,
    unverifiedRefs,
    duplicatePathsAcrossBuckets,
    perProduct,
  };
}

/** Erro de "bucket inexistente" (única falha tolerável no bucket legado opcional). */
export function isBucketNotFoundError(error) {
  if (!error) return false;
  if (error.code === 404 || error.code === '404') return true;
  return /not found|does not exist|no such bucket/i.test(String(error.message || error));
}

/**
 * Lista os objetos sob store/products/ no bucket primário e no legado.
 * Primário: qualquer erro aborta. Legado (opcional): só a ausência confirmada
 * (404) é tolerada; qualquer outro erro aborta — uma listagem parcial faria o
 * inventário declarar "quebradas" referências cuja existência não foi verificada.
 * Retorna { objectsByBucket, buckets } com o registro por bucket.
 */
export async function collectStorageObjectNames(storage, project, primaryBucket) {
  const bucketNames = [...new Set([primaryBucket, `${project}.appspot.com`])];
  const objectsByBucket = [];
  const buckets = [];
  for (const name of bucketNames) {
    const isPrimary = name === primaryBucket;
    try {
      const [files] = await storage.bucket(name).getFiles({ prefix: 'store/products/' });
      // Identidade por bucket preservada: nada de unir os caminhos num
      // conjunto só — a reconciliação precisa saber de qual bucket veio
      // cada objeto (achado da review na PR #494).
      objectsByBucket.push({ bucket: name, objects: files.map((file) => file.name) });
      buckets.push({ name, objectsUnderPrefix: files.length, error: null });
    } catch (error) {
      if (!isPrimary && isBucketNotFoundError(error)) {
        buckets.push({ name, objectsUnderPrefix: 0, error: 'bucket inexistente (ausência confirmada, tolerada)' });
        continue;
      }
      throw new Error(
        `Falha ao listar o bucket ${name}: ${error?.message || error}. ` +
          'Inventário abortado para não diagnosticar sobre listagem incompleta.',
      );
    }
  }
  return { objectsByBucket, buckets };
}

function parseCliArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (arg === '--apply' || arg.startsWith('--apply=')) {
      throw new Error('Este script é somente leitura: --apply não existe.');
    }
    const match = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!match) throw new Error(`Argumento não reconhecido: ${arg}`);
    args[match[1]] = match[2] ?? 'true';
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const project = args.project;
  if (!project || args['confirm-read-only'] !== project) {
    throw new Error('Uso: --project=<projeto> --confirm-read-only=<mesmo projeto> [--out=arquivo.json]');
  }
  const { initializeApp, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getStorage } = await import('firebase-admin/storage');
  // O Admin SDK NÃO deriva o bucket padrão do projectId: sem storageBucket,
  // getStorage().bucket() lança. Os nomes seguem cloudflare/cdn-worker/wrangler.toml
  // (primário .firebasestorage.app; legado .appspot.com como fallback).
  const primaryBucket = args.bucket || `${project}.firebasestorage.app`;
  if (!getApps().length) initializeApp({ projectId: project, storageBucket: primaryBucket });
  const db = getFirestore();
  const storage = getStorage();

  const snap = await db.collection('storeProducts').select('images', 'imageUrl', 'photoUrl').get();
  const products = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

  // Lista o prefixo nos dois nomes de bucket (primário + legado); falha de
  // listagem aborta, exceto a ausência confirmada do bucket legado opcional.
  const { objectsByBucket, buckets } = await collectStorageObjectNames(storage, project, primaryBucket);

  const inventory = buildInventory(products, objectsByBucket);
  const report = { projectId: project, generatedAt: new Date().toISOString(), buckets, ...inventory };
  const out = args.out;
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report.totals, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
