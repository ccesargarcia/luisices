const crypto = require('node:crypto');
const { HttpsError } = require('../common/runtimeCompat');

const MAX_GALLERY_IMAGES = 6;
const MAX_BULK_PRODUCT_DELETES = 60;
const TOMBSTONE_BATCH_LIMIT = 100;

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalStringify(entry ?? null)).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function fail(code, message) {
  throw new HttpsError(code, message);
}

function hasPermission(profile, action) {
  if (profile?.role === 'admin') return true;
  const storeProducts = profile?.permissions?.storeProducts;
  if (storeProducts === true || storeProducts?.[action] === true) return true;
  return action !== 'delete' && profile?.permissions?.store === true;
}

function assertActiveProfile(profile, uid, authTime, trustedMcpSession = false) {
  if (!profile) fail('permission-denied', 'Perfil de usuário não encontrado.');
  if (profile.active === false) fail('permission-denied', 'Conta inativa.');
  if (!trustedMcpSession && profile.tokensValidAfterTime != null
    && (!Number.isFinite(authTime) || authTime <= profile.tokensValidAfterTime)) {
    fail('unauthenticated', 'Sua sessão expirou. Entre novamente.');
  }
  if (!uid) fail('unauthenticated', 'Entre na sua conta para continuar.');
}

function assertId(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    fail('invalid-argument', `${label} inválido.`);
  }
  return value;
}

function assertOperationId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    fail('invalid-argument', 'operationId inválido.');
  }
  return value;
}

function tombstoneId(storagePath) {
  return sha256(storagePath);
}

function parseCanonicalStoragePath(storagePath, productId) {
  if (typeof storagePath !== 'string') return null;
  const match = storagePath.match(/^store\/products\/store_product_([A-Za-z0-9_-]{1,128})_asset-([a-f0-9]{32})\.webp$/);
  if (!match || match[1] !== productId) return null;
  return { productId: match[1], assetId: match[2] };
}

function normalizedHostname(url) {
  return url.hostname.toLowerCase().replace(/\.+$/, '');
}

function isPublicStorageUrlForPath(value, storagePath, expectedBucketName) {
  try {
    const url = new URL(value);
    const hostname = normalizedHostname(url);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
    if (hostname === 'cdn.luisices.com.br' || hostname === 'cdn-dev.luisices.com.br') {
      return decodeURIComponent(url.pathname.replace(/^\/+/, '')) === storagePath && !url.search;
    }
    if (hostname === 'firebasestorage.googleapis.com') {
      const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
      return Boolean(match && (!expectedBucketName || decodeURIComponent(match[1]) === expectedBucketName)
        && decodeURIComponent(match[2]) === storagePath
        && [...url.searchParams.keys()].every((key) => key === 'alt')
        && (url.searchParams.get('alt') === null || url.searchParams.get('alt') === 'media'));
    }
    return false;
  } catch { return false; }
}

function managedStoragePathFromUrl(value) {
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

function normalizeGallery(input, productId) {
  if (!Array.isArray(input) || input.length > MAX_GALLERY_IMAGES) {
    fail('invalid-argument', `A galeria deve conter de zero a ${MAX_GALLERY_IMAGES} fotos.`);
  }
  const ids = new Set();
  const urls = new Set();
  const paths = new Set();
  return input.map((image) => {
    if (!image || typeof image !== 'object' || Array.isArray(image)
      || typeof image.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(image.id)
      || typeof image.url !== 'string' || image.url.length > 2048
      || typeof image.storagePath !== 'string' && image.storagePath !== null) {
      fail('invalid-argument', 'A galeria contém uma foto inválida.');
    }
    let parsedUrl;
    try { parsedUrl = new URL(image.url); } catch { fail('invalid-argument', 'A URL da foto é inválida.'); }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
      fail('invalid-argument', 'As fotos da galeria precisam usar uma URL HTTPS válida.');
    }
    if (ids.has(image.id) || urls.has(image.url)) fail('invalid-argument', 'A galeria não pode repetir IDs ou URLs.');
    ids.add(image.id);
    urls.add(image.url);
    let storagePath = image.storagePath;
    if (storagePath === null) {
      const managedPath = managedStoragePathFromUrl(image.url);
      if (managedPath !== null) {
        const canonicalShape = /^store\/products\/store_product_[A-Za-z0-9_-]{1,128}_asset-[a-f0-9]{32}\.webp$/.test(managedPath);
        if (canonicalShape) storagePath = managedPath;
      }
    }
    if (storagePath !== null) {
      const parsedPath = parseCanonicalStoragePath(storagePath, productId);
      if (!parsedPath || parsedPath.assetId !== image.id || paths.has(storagePath)
        || !isPublicStorageUrlForPath(image.url, storagePath)) {
        fail('invalid-argument', 'O caminho da foto não corresponde ao produto e ao identificador do arquivo.');
      }
      paths.add(storagePath);
    }
    return { id: image.id, url: image.url, storagePath };
  });
}

function assertLegacyManagedGalleryImages(images, product) {
  const existingUrls = new Set();
  const storedImages = Array.isArray(product?.images) ? product.images : [];
  for (const image of storedImages) {
    if (typeof image === 'string') existingUrls.add(image);
    else if (image && typeof image === 'object' && !Array.isArray(image)
      && image.storagePath == null && typeof image.url === 'string') existingUrls.add(image.url);
  }
  for (const alias of [product?.imageUrl, product?.photoUrl]) {
    if (typeof alias === 'string') existingUrls.add(alias);
  }
  const nextUrls = new Set(images.map((image) => image.url));
  for (const storedUrl of existingUrls) {
    const managedPath = managedStoragePathFromUrl(storedUrl);
    if (managedPath === null) continue;
    const isCanonicalPath = /^store\/products\/store_product_[A-Za-z0-9_-]{1,128}_asset-[a-f0-9]{32}\.webp$/.test(managedPath);
    if (!isCanonicalPath && !nextUrls.has(storedUrl)) {
      fail('failed-precondition', 'Uma foto gerenciada legada precisa ser migrada antes de ser removida.');
    }
  }
  for (const image of images) {
    if (image.storagePath !== null) continue;
    const managedPath = managedStoragePathFromUrl(image.url);
    if (managedPath === null) continue;
    const isCanonicalPath = /^store\/products\/store_product_[A-Za-z0-9_-]{1,128}_asset-[a-f0-9]{32}\.webp$/.test(managedPath);
    if (!isCanonicalPath && !existingUrls.has(image.url)) {
      fail('invalid-argument', 'Uma foto gerenciada legada só pode ser preservada se já pertencer ao produto.');
    }
  }
}

function normalizeProductUpdates(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid-argument', 'Alterações do produto inválidas.');
  const allowed = new Set(['name', 'price', 'category', 'description', 'leadTimeDays', 'badge', 'isCustomizable', 'active', 'status', 'order', 'internalProductId']);
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'updatedAt' || value === undefined) continue;
    if (!allowed.has(key)) fail('invalid-argument', `Campo de produto não permitido: ${key}.`);
    if (key === 'name' && (typeof value !== 'string' || !value.trim() || value.trim().length > 200)) fail('invalid-argument', 'Nome do produto inválido.');
    if (key === 'price' && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) fail('invalid-argument', 'Preço do produto inválido.');
    if (key === 'category' && value !== null && (typeof value !== 'string' || value.length > 100)) fail('invalid-argument', 'Categoria inválida.');
    if (key === 'description' && value !== null && (typeof value !== 'string' || value.length > 4000)) fail('invalid-argument', 'Descrição inválida.');
    if (key === 'leadTimeDays' && (!Number.isSafeInteger(value) || value < 0 || value > 3650)) fail('invalid-argument', 'Prazo de produção inválido.');
    if (key === 'badge' && value !== null && (typeof value !== 'string' || value.length > 80)) fail('invalid-argument', 'Selo inválido.');
    if (key === 'isCustomizable' && typeof value !== 'boolean') fail('invalid-argument', 'isCustomizable inválido.');
    if (key === 'active' && typeof value !== 'boolean') fail('invalid-argument', 'active inválido.');
    if (key === 'status' && !['active', 'paused', 'hidden'].includes(value)) fail('invalid-argument', 'Status inválido.');
    if (key === 'order' && (typeof value !== 'number' || !Number.isFinite(value))) fail('invalid-argument', 'Ordem inválida.');
    if (key === 'internalProductId' && value !== null && (typeof value !== 'string' || value.length > 128)) fail('invalid-argument', 'ID de produto interno inválido.');
    result[key] = key === 'name' ? value.trim() : value;
  }
  if (result.status !== undefined) {
    const derivedActive = result.status !== 'hidden';
    if (result.active !== undefined && result.active !== derivedActive) fail('invalid-argument', 'Status e active são incompatíveis.');
    result.active = derivedActive;
  } else if (result.active !== undefined) {
    result.status = result.active ? 'active' : 'hidden';
  }
  return result;
}

function getStoragePathSet(product, { rejectUntrackedManaged = true } = {}) {
  const storedImages = product?.images;
  if (storedImages !== undefined && !Array.isArray(storedImages)) {
    fail('failed-precondition', 'O produto contém uma galeria inválida e precisa de revisão.');
  }
  const images = Array.isArray(storedImages) ? [...storedImages] : [];
  const storedUrls = new Set(images.flatMap((image) => [typeof image === 'string' ? image : image?.url])
    .filter((url) => typeof url === 'string'));
  for (const alias of [product?.imageUrl, product?.photoUrl]) {
    if (typeof alias === 'string' && !storedUrls.has(alias)) {
      images.push(alias);
      storedUrls.add(alias);
    }
  }
  if (images.filter((image) => typeof image !== 'string').length > MAX_GALLERY_IMAGES) {
    fail('failed-precondition', 'O produto excede o limite de fotos permitido.');
  }
  const paths = [];
  const seen = new Set();
  for (const image of images) {
    const imageUrl = typeof image === 'string' ? image : image?.url;
    if (typeof image === 'string') {
      const managedPath = managedStoragePathFromUrl(image);
      if (managedPath === null) continue;
      if (!parseCanonicalStoragePath(managedPath, product?.id)) {
        if (rejectUntrackedManaged) fail('failed-precondition', 'Uma foto gerenciada legada precisa ser migrada antes de excluir o produto.');
        continue;
      }
      if (seen.has(managedPath)) fail('failed-precondition', 'O produto contém caminhos de imagem duplicados.');
      seen.add(managedPath);
      paths.push(managedPath);
      continue;
    }
    if (!image || typeof image !== 'object' || Array.isArray(image)) {
      fail('failed-precondition', 'O produto contém uma entrada de imagem inválida e precisa de revisão.');
    }
    const managedPath = image.storagePath ?? (typeof imageUrl === 'string' ? managedStoragePathFromUrl(imageUrl) : null);
    if (managedPath === null) continue;
    if (!parseCanonicalStoragePath(managedPath, product?.id)) {
      if (rejectUntrackedManaged && managedStoragePathFromUrl(imageUrl) !== null) {
        fail('failed-precondition', 'Uma foto gerenciada legada precisa ser migrada antes de excluir o produto.');
      }
      continue;
    }
    if (typeof image.storagePath === 'string' && image.storagePath !== managedPath) {
      fail('failed-precondition', 'O produto contém um caminho de imagem inválido e precisa de revisão.');
    }
    const parsed = parseCanonicalStoragePath(managedPath, product?.id);
    if (typeof image.id === 'string' && parsed.assetId !== image.id) {
      fail('failed-precondition', 'O caminho da foto não corresponde ao identificador do arquivo.');
    }
    if (seen.has(managedPath)) fail('failed-precondition', 'O produto contém caminhos de imagem duplicados.');
    seen.add(managedPath);
    paths.push(managedPath);
  }
  return paths;
}

async function assertStorageObjectsExist(storage, productId, images) {
  const paths = images.filter((image) => image.storagePath !== null);
  if (!paths.length) return;
  if (!storage?.bucket) fail('failed-precondition', 'O armazenamento de imagens não está disponível.');
  const bucket = storage.bucket();
  for (const image of paths) {
    const parsedPath = parseCanonicalStoragePath(image.storagePath, productId);
    let metadata;
    try {
      [metadata] = await bucket.file(image.storagePath).getMetadata();
    } catch (error) {
      if (error?.code === 404 || error?.code === 'storage/object-not-found') {
        fail('failed-precondition', 'Uma foto enviada não está disponível no Storage.');
      }
      throw error;
    }
    if (metadata.contentType !== 'image/webp'
      || metadata.metadata?.productId !== productId
      || metadata.metadata?.assetId !== parsedPath.assetId
      || !metadata.metadata?.userId
      || !isPublicStorageUrlForPath(image.url, image.storagePath, bucket.name)) {
      fail('failed-precondition', 'Os metadados da foto não correspondem ao produto.');
    }
  }
}

function makeTombstone(storagePath, productId, now) {
  const parsedPath = parseCanonicalStoragePath(storagePath, productId);
  if (!parsedPath) fail('failed-precondition', 'Caminho de Storage inválido para remoção.');
  return {
    id: tombstoneId(storagePath),
    data: {
      storagePath,
      productId,
      assetId: parsedPath.assetId,
      status: 'pending',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    },
  };
}

function readPermission(request, profile, action, trustedMcpSession = false) {
  assertActiveProfile(profile, request.auth?.uid, request.auth?.token?.auth_time, trustedMcpSession);
  if (!hasPermission(profile, action)) fail('permission-denied', 'Você não tem permissão para esta operação.');
}

function validateAuth(request) {
  if (!request.auth?.uid) fail('unauthenticated', 'Entre na sua conta para continuar.');
}

async function handleCommitStoreProductGallery(request, firestore, storage, options = {}) {
  validateAuth(request);
  const uid = request.auth.uid;
  const productId = assertId(request.data?.productId, 'Produto');
  const operationId = assertOperationId(request.data?.operationId);
  const expectedRevision = request.data?.expectedGalleryRevision;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail('invalid-argument', 'Revisão da galeria inválida.');
  const images = normalizeGallery(request.data?.images, productId);
  const additionalProductUpdates = normalizeProductUpdates(
    options.additionalProductUpdates ?? request.data?.additionalProductUpdates ?? {},
  );
  const hashableUpdates = Object.fromEntries(Object.entries(additionalProductUpdates).filter(([key]) => key !== 'updatedAt'));
  const opRef = firestore.doc(`storeProductGalleryOperations/${uid}_${operationId}`);
  const productRef = firestore.doc(`storeProducts/${productId}`);
  const profileRef = firestore.doc(`userProfiles/${uid}`);
  const settingsRef = firestore.doc('storeSettings/public');
  const now = (options.nowFn || (() => Date.now()))();
  const payloadHash = options.idempotencyPayloadHash || sha256(canonicalStringify({
    productId,
    expectedRevision,
    images,
    additionalProductUpdates: hashableUpdates,
  }));

  const priorOperation = await opRef.get();
  if (priorOperation.exists) {
    const previous = priorOperation.data() || {};
    if (previous.payloadHash !== payloadHash) fail('already-exists', 'operationId já foi usado com outros dados.');
    return previous.result;
  }

  await assertStorageObjectsExist(storage, productId, images);

  return firestore.runTransaction(async (transaction) => {
    const [productSnap, profileSnap, opSnap, settingsSnap] = await Promise.all([
      transaction.get(productRef), transaction.get(profileRef), transaction.get(opRef), transaction.get(settingsRef),
    ]);
    if (opSnap.exists) {
      const previous = opSnap.data() || {};
      if (previous.payloadHash !== payloadHash) fail('already-exists', 'operationId já foi usado com outros dados.');
      return previous.result;
    }
    const profile = profileSnap.exists ? profileSnap.data() : null;
    assertActiveProfile(profile, uid, request.auth?.token?.auth_time, options.trustedMcpSession === true);
    if (!productSnap.exists) fail('not-found', 'Produto da vitrine não encontrado.');
    const product = productSnap.data() || {};
    assertLegacyManagedGalleryImages(images, product);
    const revision = Number.isSafeInteger(product.galleryRevision) && product.galleryRevision >= 0
      ? product.galleryRevision : 0;
    const canEditGallery = hasPermission(profile, 'edit');
    const canCommitInitialCreate = hasPermission(profile, 'create')
      && product.userId === uid
      && revision === 0;
    if (!canEditGallery && !canCommitInitialCreate) {
      fail('permission-denied', 'Você não tem permissão para esta operação.');
    }
    if (revision !== expectedRevision) fail('aborted', 'A galeria mudou em outra sessão. Atualize antes de salvar.');

    const previousPaths = getStoragePathSet({ ...product, id: productId }, { rejectUntrackedManaged: false });
    const nextPaths = images.filter((image) => image.storagePath !== null).map((image) => image.storagePath);
    const pathsToTombstone = previousPaths.filter((path) => !nextPaths.includes(path));
    const tombstoneRefs = [...new Set([...previousPaths, ...nextPaths])]
      .map((path) => firestore.doc(`storeProductGalleryTombstones/${tombstoneId(path)}`));
    const tombstoneSnaps = await Promise.all(tombstoneRefs.map((ref) => transaction.get(ref)));
    const tombstoneByPath = new Map();
    [...new Set([...previousPaths, ...nextPaths])].forEach((path, index) => {
      tombstoneByPath.set(path, tombstoneSnaps[index]);
    });
    for (const path of nextPaths) {
      if (tombstoneByPath.get(path)?.exists) fail('failed-precondition', 'Esta foto já foi removida e não pode voltar à galeria.');
    }

    const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};
    const existingVersion = Number.isSafeInteger(settings.catalogVersion) ? settings.catalogVersion : 0;
    const catalogVersion = Math.max(now, existingVersion + 1);
    const result = { success: true, productId, galleryRevision: revision + 1, catalogVersion };
    transaction.update(productRef, {
      ...additionalProductUpdates,
      images,
      ...(images.length ? { imageUrl: images[0].url } : { imageUrl: require('firebase-admin/firestore').FieldValue.delete() }),
      photoUrl: require('firebase-admin/firestore').FieldValue.delete(),
      galleryRevision: revision + 1,
      updatedAt: new Date(now),
    });
    transaction.set(settingsRef, { catalogVersion }, { merge: true });
    for (const path of pathsToTombstone) {
      const tombstone = makeTombstone(path, productId, now);
      if (tombstoneByPath.get(path)?.exists) continue;
      transaction.create(firestore.doc(`storeProductGalleryTombstones/${tombstone.id}`), tombstone.data);
    }
    transaction.create(opRef, { payloadHash, result, createdAt: now });
    return result;
  });
}

async function handleDeleteStoreProducts(request, firestore, options = {}) {
  validateAuth(request);
  const uid = request.auth.uid;
  const operationId = assertOperationId(request.data?.operationId);
  const ids = Array.isArray(request.data?.productIds)
    ? request.data.productIds.map((value) => assertId(value, 'Produto'))
    : [assertId(request.data?.productId, 'Produto')];
  ids.sort();
  if (!ids.length || ids.length > MAX_BULK_PRODUCT_DELETES || new Set(ids).size !== ids.length) {
    fail('invalid-argument', `A exclusão deve conter de 1 a ${MAX_BULK_PRODUCT_DELETES} produtos distintos.`);
  }
  const payloadHash = sha256(canonicalStringify({ productIds: ids }));
  const opRef = firestore.doc(`storeProductGalleryOperations/${uid}_${operationId}`);
  const profileRef = firestore.doc(`userProfiles/${uid}`);
  const settingsRef = firestore.doc('storeSettings/public');
  const productRefs = ids.map((id) => firestore.doc(`storeProducts/${id}`));
  const now = (options.nowFn || (() => Date.now()))();

  return firestore.runTransaction(async (transaction) => {
    const [profileSnap, opSnap, settingsSnap, ...productSnaps] = await Promise.all([
      transaction.get(profileRef), transaction.get(opRef), transaction.get(settingsRef),
      ...productRefs.map((ref) => transaction.get(ref)),
    ]);
    if (opSnap.exists) {
      const previous = opSnap.data() || {};
      if (previous.payloadHash !== payloadHash) fail('already-exists', 'operationId já foi usado com outros dados.');
      return previous.result;
    }
    readPermission(request, profileSnap.exists ? profileSnap.data() : null, 'delete');
    if (productSnaps.some((snapshot) => !snapshot.exists)) fail('not-found', 'Um ou mais produtos não foram encontrados.');
    const products = productSnaps.map((snapshot, index) => ({ ...snapshot.data(), id: ids[index] }));
    const paths = products.flatMap((product) => getStoragePathSet(product).map((storagePath) => ({ productId: product.id, storagePath })));
    const uniquePaths = new Set(paths.map((entry) => entry.storagePath));
    if (uniquePaths.size !== paths.length) fail('failed-precondition', 'Um arquivo está associado a mais de um produto.');
    const tombstoneEntries = paths.map(({ productId, storagePath }) => makeTombstone(storagePath, productId, now));
    const existingTombstones = await Promise.all(tombstoneEntries.map((entry) =>
      transaction.get(firestore.doc(`storeProductGalleryTombstones/${entry.id}`))));
    const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};
    const existingVersion = Number.isSafeInteger(settings.catalogVersion) ? settings.catalogVersion : 0;
    const catalogVersion = Math.max(now, existingVersion + 1);
    const result = { success: true, productIds: ids, deletedCount: ids.length, catalogVersion };
    tombstoneEntries.forEach((entry, index) => {
      if (!existingTombstones[index].exists) {
        transaction.create(firestore.doc(`storeProductGalleryTombstones/${entry.id}`), entry.data);
      }
    });
    for (const productRef of productRefs) transaction.delete(productRef);
    transaction.set(settingsRef, { catalogVersion }, { merge: true });
    transaction.create(opRef, { payloadHash, result, createdAt: now });
    return result;
  });
}

async function handleProcessStoreProductGalleryTombstones(firestore, storage, options = {}) {
  const limit = Number.isSafeInteger(options.limit) ? Math.min(Math.max(options.limit, 1), TOMBSTONE_BATCH_LIMIT) : TOMBSTONE_BATCH_LIMIT;
  const leaseMs = Number.isSafeInteger(options.leaseMs) ? Math.max(options.leaseMs, 60_000) : 10 * 60_000;
  const snapshot = await firestore.collection('storeProductGalleryTombstones')
    .where('status', '==', 'pending').orderBy('createdAt', 'asc').limit(limit).get();
  const results = [];
  for (const tombstoneSnap of snapshot.docs) {
    const tombstone = tombstoneSnap.data() || {};
    const leaseToken = crypto.randomUUID();
    const now = Date.now();
    const claimed = await firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(tombstoneSnap.ref);
      if (!current.exists) return false;
      const currentData = current.data() || {};
      if (currentData.status !== 'pending' || (Number.isFinite(currentData.leaseUntil) && currentData.leaseUntil > now)) return false;
      transaction.update(tombstoneSnap.ref, { leaseToken, leaseUntil: now + leaseMs, updatedAt: now });
      return true;
    });
    if (!claimed) {
      results.push({ id: tombstoneSnap.id, status: 'skipped' });
      continue;
    }
    const finish = async (updates) => firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(tombstoneSnap.ref);
      if (!current.exists || current.data()?.leaseToken !== leaseToken) return false;
      transaction.update(tombstoneSnap.ref, { ...updates, leaseToken: null, leaseUntil: null });
      return true;
    });
    const parsedPath = parseCanonicalStoragePath(tombstone.storagePath, tombstone.productId);
    if (!parsedPath || parsedPath.assetId !== tombstone.assetId) {
      const saved = await finish({ status: 'failed', lastError: 'invalid-path', updatedAt: Date.now() });
      results.push({ id: tombstoneSnap.id, status: saved ? 'failed' : 'skipped' });
      continue;
    }
    try {
      await storage.bucket().file(tombstone.storagePath).delete({ ignoreNotFound: true });
      const saved = await finish({ status: 'completed', completedAt: Date.now(), updatedAt: Date.now() });
      results.push({ id: tombstoneSnap.id, status: saved ? 'completed' : 'skipped' });
    } catch (error) {
      const saved = await finish({
        status: 'pending',
        attempts: Number.isSafeInteger(tombstone.attempts) ? tombstone.attempts + 1 : 1,
        lastError: String(error?.code || 'storage-delete-failed').slice(0, 100),
        updatedAt: Date.now(),
      });
      results.push({ id: tombstoneSnap.id, status: saved ? 'pending' : 'skipped' });
    }
  }
  return results;
}

module.exports = {
  MAX_BULK_PRODUCT_DELETES,
  MAX_GALLERY_IMAGES,
  TOMBSTONE_BATCH_LIMIT,
  handleCommitStoreProductGallery,
  handleDeleteStoreProducts,
  handleProcessStoreProductGalleryTombstones,
  assertLegacyManagedGalleryImages,
  assertStorageObjectsExist,
  isPublicStorageUrlForPath,
  managedStoragePathFromUrl,
  normalizeGallery,
  parseCanonicalStoragePath,
  tombstoneId,
};
