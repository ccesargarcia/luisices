const crypto = require('crypto');
const { CATALOG_PRODUCTS_RAW_LIMIT, CATALOG_LIST_LIMIT, STORE_PRODUCTS_RAW_LIMIT } = require('./catalogLimits');
const { MAX_ORDER_ITEMS } = require('./repositories');
const {
  handleCommitStoreProductGallery,
  assertStorageObjectsExist,
  isPublicStorageUrlForPath,
  managedStoragePathFromUrl,
  parseCanonicalStoragePath,
  tombstoneId,
} = require('../orders/storeProductGalleryCore');
function getMcpIdempotencyContext(db, scope, toolName, key, args) {
  const idempotencyKey = typeof key === 'string' ? key.trim() : '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) fail('invalid-argument', 'Informe uma chave de idempotência válida.');
  const operationId = crypto.createHash('sha256').update(`${scope.uid}:${toolName}:${idempotencyKey}`).digest('hex');
  const payload = { ...args };
  delete payload.idempotencyKey;
  const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
  return { operationId, ref: db.collection('mcpIdempotency').doc(operationId), payloadHash: crypto.createHash('sha256').update(canonical(payload)).digest('hex') };
}
function readIdempotentResult(snapshot, payloadHash) {
  if (!snapshot.exists) return null;
  const previous = snapshot.data() || {};
  if (previous.payloadHash !== payloadHash) fail('already-exists', 'Esta chave já foi usada com outros dados.');
  if (!previous.completed || !previous.result) fail('failed-precondition', 'A operação anterior ainda está em processamento.');
  return previous.result;
}

// Identidade canônica de uma foto a partir da URL: quando a URL é
// gerenciada e o caminho é o canônico DESTE produto, a entry É o objeto
// canônico — { assetId, storagePath } extraídos do caminho. Produto
// nascido só com `imageUrl` (create do item 7) guarda a foto gerenciada
// SEM entry: sem esta recuperação, a normalização a transformava em
// `legacy-<hash>` com storagePath null, o normalizeGallery do core
// recuperava o caminho da URL e REJEITAVA a entry porque o id não era o
// assetId (invalid-argument) — trocar a capa preservando a foto original
// era impossível (Codex #505). URL de OUTRO produto não parseia pro
// productId e segue legada (o core rejeita no commit, como hoje).
function canonicalGalleryIdentityFromUrl(url, productId) {
  if (typeof url !== 'string' || typeof productId !== 'string' || !productId) return null;
  const managedPath = managedStoragePathFromUrl(url);
  if (!managedPath) return null;
  const parsed = parseCanonicalStoragePath(managedPath, productId);
  if (!parsed) return null;
  return { assetId: parsed.assetId, storagePath: managedPath };
}

function normalizeStoredGalleryImages(product, productId) {
  const values = Array.isArray(product.images) ? product.images : [];
  const images = [];
  const seenUrls = new Set();
  const seenIds = new Set();
  for (const value of values) {
    let image = null;
    // SEM portão de prefixo — paridade EXATA com o front
    // (firebaseStoreProductService.normalizeStoredGalleryImages): qualquer
    // string vira candidata e o único filtro é o parse
    // `new URL(url).protocol === 'https:'` abaixo, que normaliza o esquema.
    // O antigo `startsWith('https://')` descartava formas que o front
    // mantém ('HTTPS://…', ' https://… ', 'https:host') e a foto sumia da
    // galeria commitada. A entry preserva a string ORIGINAL, como no front.
    if (typeof value === 'string') {
      image = {
        id: `legacy-${crypto.createHash('sha256').update(value).digest('hex').slice(0, 24)}`,
        url: value,
        storagePath: null,
      };
      const canonical = canonicalGalleryIdentityFromUrl(value, productId);
      if (canonical) {
        image = { id: canonical.assetId, url: value, storagePath: canonical.storagePath };
      }
    } else if (value && typeof value === 'object' && !Array.isArray(value)
      && typeof value.id === 'string' && typeof value.url === 'string'
      && (typeof value.storagePath === 'string' || value.storagePath === null)) {
      image = { id: value.id, url: value.url, storagePath: value.storagePath };
    }
    if (!image || seenIds.has(image.id) || seenUrls.has(image.url)) continue;
    try { if (new URL(image.url).protocol !== 'https:') continue; } catch { continue; }
    seenIds.add(image.id);
    seenUrls.add(image.url);
    images.push(image);
    if (images.length === 6) break;
  }
  // Capa efetiva = imageUrl ?? photoUrl (mesma regra do front,
  // firebaseStoreProductService.normalizeStoredGalleryImages): sem objetos
  // canônicos em `images`, a capa legada é promovida à frente — inclusive
  // quando ela vive SÓ em photoUrl. Ignorar o photoUrl aqui fazia a troca
  // de capa via MCP apagar a capa antiga em silêncio (o commit apaga o
  // campo photoUrl) — Núcleo A, item 1.
  const legacyCover = typeof product.imageUrl === 'string' ? product.imageUrl : product.photoUrl;
  const hasCanonicalObjects = values.some((value) => value && typeof value === 'object' && !Array.isArray(value));
  if (!hasCanonicalObjects && typeof legacyCover === 'string') {
    try {
      if (new URL(legacyCover).protocol === 'https:') {
        const existingIndex = images.findIndex((image) => image.url === legacyCover);
        let synthesizedCover = null;
        if (existingIndex < 0) {
          synthesizedCover = {
            id: `legacy-${crypto.createHash('sha256').update(legacyCover).digest('hex').slice(0, 24)}`,
            url: legacyCover,
            storagePath: null,
          };
          // Capa que vive só em imageUrl/photoUrl de produto nascido sem
          // galeria: se a URL é a canônica do produto, a entry promovida
          // já nasce com a identidade canônica (Codex #505).
          const canonical = canonicalGalleryIdentityFromUrl(legacyCover, productId);
          if (canonical) {
            synthesizedCover = { id: canonical.assetId, url: legacyCover, storagePath: canonical.storagePath };
          }
        }
        const cover = images[existingIndex] || synthesizedCover;
        if (existingIndex >= 0) images.splice(existingIndex, 1);
        images.unshift(cover);
      }
    } catch { /* invalid legacy cover is omitted */ }
  }
  return images;
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function requirePermission(scope, module, action, label) {
  if (!scope?.uid || !scope.active) fail('permission-denied', 'Sessão inativa ou não autenticada.');
  if (scope.isAdmin) return;
  const permission = scope.permissions?.[module];
  if (permission === true || permission?.[action] === true) return;
  fail('permission-denied', `Você não possui permissão para ${label}.`);
}

function requireStorePermission(scope, action, label) {
  if (!scope?.uid || !scope.active) fail('permission-denied', 'Sessão inativa ou não autenticada.');
  if (scope.isAdmin || scope.permissions?.store === true) return;
  const permission = scope.permissions?.storeProducts;
  if (permission === true || permission?.[action] === true) return;
  fail('permission-denied', `Você não possui permissão para ${label}.`);
}

function requireCatalogOrderPermission(scope, label) {
  if (!scope?.uid || !scope.active) fail('permission-denied', 'Sessão inativa ou não autenticada.');
  if (scope.isAdmin || scope.permissions?.store === true) return;
  fail('permission-denied', `Você não possui permissão para ${label}.`);
}

function catalogSettingsRef(db) {
  return typeof db.doc === 'function'
    ? db.doc('storeSettings/public')
    : db.collection('storeSettings').doc('public');
}

// Bump monotônico da Fase 1 — MESMO contrato do core da galeria
// (storeProductGalleryCore): lê o existente DENTRO da transação e devolve
// max(agora, existente + 1). O Date.now() puro anterior podia REGREDIR a
// versão (relógio atrás de um max já publicado) ou repetir o token (duas
// escritas no mesmo milissegundo), deixando a mudança invisível pra
// vitrine em tempo real — Núcleo A, item 6. Chamar na fase de LEITURAS da
// transação (antes de qualquer escrita) e gravar o valor devolvido junto
// das demais escritas.
async function readCatalogVersionBump(db, transaction) {
  const settingsRef = catalogSettingsRef(db);
  const snap = await transaction.get(settingsRef);
  const data = snap.exists ? snap.data() || {} : {};
  const existing = Number.isSafeInteger(data.catalogVersion) ? data.catalogVersion : 0;
  return { settingsRef, catalogVersion: Math.max(Date.now(), existing + 1) };
}

function cleanString(value, max, label, { required = false } = {}) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') fail('invalid-argument', `${label} deve ser texto.`);
  const result = value.trim();
  if (result.length > max || (required && !result)) fail('invalid-argument', `${label} é inválido.`);
  return result;
}

function cleanImageUrl(value) {
  const raw = cleanString(value, 2048, 'URL da imagem');
  if (!raw) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { fail('invalid-argument', 'URL da imagem deve ser absoluta e válida.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) fail('invalid-argument', 'URL da imagem deve usar HTTPS sem credenciais.');
  return parsed.toString();
}

function idFrom(value, label) {
  const id = cleanString(value, 128, label, { required: true });
  if (id.includes('/') || id === '.' || id === '..') fail('invalid-argument', `${label} inválido.`);
  return id;
}

function moneyCents(value, label, { allowZero = false } = {}) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(Math.round(amount * 100)) || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.001 || (allowZero ? amount < 0 : amount <= 0)) {
    fail('invalid-argument', `${label} deve ser um valor monetário válido em centavos.`);
  }
  return Math.round(amount * 100);
}

function mapProduct(id, data = {}) {
  return {
    id,
    name: data.name || '',
    unitPrice: Number(data.unitPrice || 0),
    description: data.description || '',
    category: data.category || '',
    photoUrl: data.photoUrl || null,
    recipeId: data.recipeId || null,
    isPublic: data.isPublic !== false,
    leadTimeDays: Number(data.leadTimeDays ?? 5),
    badge: data.badge || null,
    isCustomizable: data.isCustomizable !== false,
    createdAt: data.createdAt || null,
    updatedAt: data.updatedAt || null,
  };
}

async function listProducts(repos, args, scope) {
  requirePermission(scope, 'products', 'view', 'consultar produtos internos');
  const db = repos.db;
  const limit = Math.min(CATALOG_LIST_LIMIT, Math.max(1, Number(args.limit) || 50));
  const rawLimit = CATALOG_PRODUCTS_RAW_LIMIT;
  const snap = await db.collection('products').limit(rawLimit).get();
  const search = String(args.searchTerm || '').trim().toLowerCase();
  const items = snap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .filter((item) => scope.isAdmin || scope.isEmployee || item.userId === scope.uid || item.isPublic === true)
    .filter((item) => !search || `${item.name || ''} ${item.category || ''}`.toLowerCase().includes(search))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'))
    .slice(0, limit);
  return {
    success: true,
    totalCount: items.length,
    products: items.map((item) => mapProduct(item.id, item)),
    // Completude da query BRUTA (campo aditivo, consumidores antigos o
    // ignoram): a janela de 500 é aplicada ANTES do filtro de
    // visibilidade, então ela pode saturar mesmo com poucos itens
    // visíveis no retorno — quem infere truncamento só do array
    // pós-filtro aceita match sobre amostra incompleta, com itens
    // acessíveis fora da janela invisíveis (regressão Codex PR #377).
    queryTruncated: snap.docs.length >= rawLimit,
  };
}

async function createProduct(repos, args, scope) {
  requirePermission(scope, 'products', 'create', 'cadastrar produtos internos');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { name: args.name, unitPrice: args.unitPrice }, message: 'Prévia pronta. Confirme para cadastrar.' };
  const name = cleanString(args.name, 200, 'Nome', { required: true });
  const unitPriceCents = moneyCents(args.unitPrice ?? 0, 'Preço unitário', { allowZero: true });
  if (args.leadTimeDays !== undefined && (!Number.isSafeInteger(args.leadTimeDays) || args.leadTimeDays < 0 || args.leadTimeDays > 3650)) fail('invalid-argument', 'Prazo de produção inválido.');
  const db = repos.db;
  const ref = db.collection('products').doc();
  const now = new Date().toISOString();
  const payload = {
    userId: scope.uid,
    name,
    unitPrice: unitPriceCents / 100,
    description: cleanString(args.description, 4000, 'Descrição') || null,
    category: cleanString(args.category, 100, 'Categoria') || null,
    photoUrl: null,
    isPublic: args.isPublic !== false,
    leadTimeDays: Number.isSafeInteger(args.leadTimeDays) && args.leadTimeDays >= 0 ? args.leadTimeDays : 5,
    badge: cleanString(args.badge, 80, 'Selo') || null,
    isCustomizable: args.isCustomizable !== false,
    createdAt: now,
    updatedAt: now,
  };
  const idempotency = getMcpIdempotencyContext(db, scope, 'create_product', args.idempotencyKey, { ...args, confirmed: true });
  const result = await db.runTransaction(async (tx) => {
    const previous = await tx.get(idempotency.ref);
    const replay = readIdempotentResult(previous, idempotency.payloadHash);
    if (replay) return replay;
    tx.set(ref, payload);
    const response = { success: true, productId: ref.id, product: mapProduct(ref.id, payload) };
    tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result: response, createdAt: now });
    return response;
  });
  return result;
}

async function updateProduct(repos, args, scope) {
  requirePermission(scope, 'products', 'edit', 'editar produtos internos');
  const productId = idFrom(args.productId, 'ID do produto');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { productId, changes: Object.keys(args).filter((key) => !['productId', 'confirmed', 'idempotencyKey'].includes(key)) }, message: 'Prévia pronta. Confirme para salvar.' };
  const db = repos.db;
  const ref = db.collection('products').doc(productId);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'Produto interno não encontrado.');
  const current = snap.data() || {};
  if (!scope.isAdmin && !scope.isEmployee && current.userId !== scope.uid) fail('permission-denied', 'Produto fora do escopo desta conta.');
  const fields = ['name', 'unitPrice', 'description', 'category', 'isPublic', 'leadTimeDays', 'badge', 'isCustomizable'];
  const updates = {};
  for (const field of fields) {
    if (args[field] === undefined) continue;
    if (field === 'name') updates.name = cleanString(args.name, 200, 'Nome', { required: true });
    else if (field === 'unitPrice') updates.unitPrice = moneyCents(args.unitPrice, 'Preço unitário', { allowZero: true }) / 100;
    else if (['description', 'category', 'badge'].includes(field)) updates[field] = cleanString(args[field], field === 'description' ? 4000 : field === 'badge' ? 80 : 100, field) || null;
    else if (field === 'leadTimeDays') {
      if (!Number.isSafeInteger(args.leadTimeDays) || args.leadTimeDays < 0 || args.leadTimeDays > 3650) fail('invalid-argument', 'Prazo de produção inválido.');
      updates[field] = args.leadTimeDays;
    } else if (typeof args[field] !== 'boolean') fail('invalid-argument', `${field} deve ser verdadeiro ou falso.`);
    else updates[field] = args[field];
  }
  if (!Object.keys(updates).length) fail('invalid-argument', 'Informe ao menos um campo para atualizar.');
  updates.updatedAt = new Date().toISOString();
  await ref.update(updates);
  return { success: true, productId, message: 'Produto interno atualizado.' };
}

function normalizedStatus(status) {
  return ['active', 'paused', 'hidden'].includes(status) ? status : null;
}

async function listStoreProducts(repos, args, scope) {
  requireStorePermission(scope, 'view', 'consultar produtos da vitrine');
  // Completude da query bruta da vitrine, quando o repositório expõe a
  // variante com metadados (getStoreProductsWithMeta): campo ADITIVO
  // queryTruncated, como em listProducts/listSupplies. Repositório sem
  // a variante (mocks e consumidores antigos) segue no contrato de
  // array puro de getStoreProducts e o campo sai false.
  const storeMeta = typeof repos.getStoreProductsWithMeta === 'function'
    ? await repos.getStoreProductsWithMeta({ includeInactive: true })
    : null;
  const products = storeMeta ? storeMeta.products : await repos.getStoreProducts({ includeInactive: true });
  const term = String(args.searchTerm || '').trim().toLowerCase();
  const category = String(args.category || '').trim().toLowerCase();
  const filtered = products.filter((p) => (!term || `${p.name} ${p.category}`.toLowerCase().includes(term)) && (!category || p.category.toLowerCase() === category));
  const limit = Math.min(STORE_PRODUCTS_RAW_LIMIT, Math.max(1, Number(args.limit) || 20));
  return {
    success: true,
    totalCount: filtered.length,
    products: filtered.slice(0, limit),
    queryTruncated: storeMeta ? storeMeta.queryTruncated === true : false,
  };
}

async function createStoreProduct(repos, args, scope) {
  requireStorePermission(scope, 'create', 'cadastrar produtos na vitrine');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { name: args.name, price: args.price }, message: 'Prévia pronta. Confirme para cadastrar na vitrine.' };
  const name = cleanString(args.name, 200, 'Nome', { required: true });
  const price = moneyCents(args.price, 'Preço');
  const status = normalizedStatus(args.status || 'active');
  if (!status) fail('invalid-argument', 'Status deve ser active, paused ou hidden.');
  const now = new Date();
  const imageUrl = cleanImageUrl(args.imageUrl);
  if (!Number.isSafeInteger(args.leadTimeDays === undefined ? 5 : args.leadTimeDays)
    || (args.leadTimeDays !== undefined && (args.leadTimeDays < 0 || args.leadTimeDays > 3650))) {
    fail('invalid-argument', 'Prazo de produção inválido.');
  }
  const db = repos.db;
  const ref = db.collection('storeProducts').doc();
  const managedPath = imageUrl ? managedStoragePathFromUrl(imageUrl) : null;
  if (imageUrl && managedPath !== null) {
    const parsedPath = parseCanonicalStoragePath(managedPath, ref.id);
    if (!parsedPath) {
      fail('invalid-argument', 'URL gerenciada não pertence ao produto sendo criado.');
    }
    const expectedBucketName = repos.storageBucketName
      || (typeof repos.storage?.bucket === 'function' ? repos.storage.bucket().name : undefined);
    if (!isPublicStorageUrlForPath(imageUrl, managedPath, expectedBucketName)) {
      fail('invalid-argument', 'URL gerenciada inválida para o bucket ou caminho do produto.');
    }
    // URL gerenciada precisa apontar pra um objeto REAL e íntegro — a
    // mesma exigência que o commit da galeria faz (assertStorageObjectsExist
    // do core). Sem isso o produto nascia com foto quebrada/estrangeira e a
    // PRÓXIMA edição de galeria travava na entry pré-existente — Núcleo A,
    // item 7. URL externa (sem caminho gerenciado) não valida objeto,
    // como no front.
    let storage = repos.storage || null;
    if (!storage) {
      try { storage = require('firebase-admin/storage').getStorage(); } catch { storage = null; }
    }
    if (!storage?.bucket) fail('failed-precondition', 'O armazenamento de imagens não está disponível.');
    try {
      await assertStorageObjectsExist(storage, ref.id, [{
        id: parsedPath.assetId,
        url: imageUrl,
        storagePath: managedPath,
      }]);
    } catch (error) {
      if (error?.code === 'failed-precondition') {
        fail('invalid-argument', 'A foto gerenciada não está disponível no Storage ou seus metadados não correspondem ao produto.');
      }
      throw error;
    }
  }
  const payload = {
    name,
    price: price / 100,
    category: cleanString(args.category, 100, 'Categoria') || 'Geral',
    description: cleanString(args.description, 4000, 'Descrição') || '',
    ...(imageUrl ? { imageUrl } : {}),
    // Nascimento igual ao do front (Núcleo A, item 7): SÓ imageUrl — sem
    // `images` e sem `galleryRevision`. A galeria canônica nasce no
    // primeiro commit, que grava os dois campos juntos; nascer com os dois
    // aqui colocava o produto sob o regime estrito desde o nascimento,
    // divergindo do front e da definição alinhada de canônico (item 8).
    leadTimeDays: args.leadTimeDays === undefined ? 5 : args.leadTimeDays,
    badge: cleanString(args.badge, 80, 'Selo') || null,
    isCustomizable: args.isCustomizable !== false,
    active: status !== 'hidden',
    status,
    order: Number.isFinite(args.order) ? args.order : 0,
    internalProductId: cleanString(args.internalProductId, 128, 'ID do produto interno') || null,
    userId: scope.uid,
    createdAt: now,
    updatedAt: now,
  };
  const idempotency = getMcpIdempotencyContext(db, scope, 'create_store_product', args.idempotencyKey, { ...args, confirmed: true });
  return db.runTransaction(async (tx) => {
    const previous = await tx.get(idempotency.ref);
    const replay = readIdempotentResult(previous, idempotency.payloadHash);
    if (replay) return replay;
    if (managedPath !== null) {
      const tombstoneDocId = tombstoneId(managedPath);
      const tombstoneRef = typeof db.doc === 'function'
        ? db.doc(`storeProductGalleryTombstones/${tombstoneDocId}`)
        : db.collection('storeProductGalleryTombstones').doc(tombstoneDocId);
      const tombstoneSnap = await tx.get(tombstoneRef);
      if (tombstoneSnap.exists) {
        fail('failed-precondition', 'Esta foto já foi removida e não pode voltar à galeria.');
      }
    }
    const bump = await readCatalogVersionBump(db, tx);
    tx.set(ref, payload);
    tx.set(bump.settingsRef, { catalogVersion: bump.catalogVersion }, { merge: true });
    const result = { success: true, productId: ref.id, status, active: payload.active };
    tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result, createdAt: now });
    return result;
  });
}

async function updateStoreProduct(repos, args, scope) {
  requireStorePermission(scope, 'edit', 'editar produtos da vitrine');
  const productId = idFrom(args.productId, 'ID do produto');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { productId }, message: 'Prévia pronta. Confirme para salvar.' };
  const db = repos.db;
  const ref = db.collection('storeProducts').doc(productId);
  const updates = {};
  for (const field of ['name', 'price', 'category', 'description', 'imageUrl', 'leadTimeDays', 'badge', 'isCustomizable', 'order', 'internalProductId']) {
    if (args[field] === undefined) continue;
    if (field === 'name') updates.name = cleanString(args.name, 200, 'Nome', { required: true });
    else if (field === 'price') updates.price = moneyCents(args.price, 'Preço') / 100;
    else if (field === 'imageUrl') updates.imageUrl = cleanImageUrl(args.imageUrl);
    else if (['category', 'description', 'badge', 'internalProductId'].includes(field)) updates[field] = cleanString(args[field], field === 'description' ? 4000 : field === 'category' ? 100 : field === 'badge' ? 80 : 128, field) || null;
    else if (field === 'leadTimeDays') {
      if (!Number.isSafeInteger(args.leadTimeDays) || args.leadTimeDays < 0 || args.leadTimeDays > 3650) fail('invalid-argument', 'Prazo de produção inválido.');
      updates[field] = args.leadTimeDays;
    } else if (field === 'order') {
      if (!Number.isFinite(args.order)) fail('invalid-argument', 'Ordem inválida.');
      updates[field] = args.order;
    } else if (typeof args[field] !== 'boolean') fail('invalid-argument', `${field} deve ser verdadeiro ou falso.`);
    else updates[field] = args[field];
  }
  if (args.status !== undefined || args.active !== undefined) {
    const status = normalizedStatus(args.status ?? (args.active === false ? 'hidden' : 'active'));
    if (!status) fail('invalid-argument', 'Status deve ser active, paused ou hidden.');
    updates.status = status;
    updates.active = status !== 'hidden';
  }
  if (!Object.keys(updates).length) fail('invalid-argument', 'Informe ao menos um campo para atualizar.');
  updates.updatedAt = new Date();
  if (Object.prototype.hasOwnProperty.call(updates, 'imageUrl')) {
    const idempotency = getMcpIdempotencyContext(db, scope, 'update_store_product', args.idempotencyKey, { ...args, confirmed: true });
    const previousOperation = await idempotency.ref.get();
    const replay = readIdempotentResult(previousOperation, idempotency.payloadHash);
    if (replay) return replay;
    // Recibo autoritativo do CORE antes de reler o produto (Núcleo A,
    // itens 2+16): se uma tentativa anterior aplicou o commit da galeria
    // mas o recibo MCP se perdeu (crash entre os dois), o resultado é
    // reconstruído do recibo do core e o recibo MCP é regravado
    // (backfill) — SEM tocar no produto. Reler o produto antes devolvia
    // not-found quando ele era excluído depois do commit, mascarando um
    // sucesso já consumado.
    const coreOperationRef = typeof db.doc === 'function'
      ? db.doc(`storeProductGalleryOperations/${scope.uid}_${idempotency.operationId}`)
      : db.collection('storeProductGalleryOperations').doc(`${scope.uid}_${idempotency.operationId}`);
    const coreOperation = await coreOperationRef.get();
    if (coreOperation.exists) {
      const previousCore = coreOperation.data() || {};
      if (previousCore.payloadHash !== idempotency.payloadHash) {
        fail('already-exists', 'Esta chave já foi usada com outros dados.');
      }
      if (previousCore.result) {
        const result = { success: true, productId, ...(updates.status ? { status: updates.status, active: updates.active } : {}) };
        await db.runTransaction(async (tx) => {
          tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result, createdAt: new Date() });
        });
        return result;
      }
    }
    const requestedCover = updates.imageUrl;
    delete updates.imageUrl;
    const productSnap = await ref.get();
    if (!productSnap.exists) fail('not-found', 'Produto da vitrine não encontrado.');
    const product = productSnap.data() || {};
    const currentImages = normalizeStoredGalleryImages(product, productId);
    let images;
    if (requestedCover) {
      // Match de capa por EQUIVALÊNCIA de representação (Núcleo A,
      // item 1): mesma URL exata OU mesmo caminho gerenciado
      // (managedStoragePathFromUrl dos dois lados cobre crua do Firebase
      // × CDN). A entry casada preserva a URL PERSISTIDA — criar uma
      // entry mcp-<hash> pra mesma foto duplicava a galeria ou travava
      // o update na guarda de legadas do core.
      // As formas comparadas são APARADAS (trim) dos dois lados, como o
      // isCover do front, que compara via toPublicCdnUrl (cdnUtils apara
      // antes de comparar): depois que o normalize passou a preservar
      // entries com espaços em paridade com o front, a entry externa
      // ' https://… ' × pedido limpo não casava sem o trim e o commit
      // duplicava a mesma foto na galeria (célula C1 da re-review).
      // E o pedido entra no match TAMBÉM na forma CRUA aparada
      // (args.imageUrl, antes do cleanImageUrl): o cleanImageUrl devolve
      // parsed.toString(), que canonicaliza a URL (espaço interno vira
      // '%20'), enquanto a URL externa persistida pode guardar o espaço
      // LITERAL ('https://…/a b.jpg', preservada pelo normalize em
      // paridade com o front) e caminho gerenciado de host externo é
      // nulo — comparar só a forma limpa não casava a mesma foto pedida
      // com o mesmo texto e o commit a DUPLICAVA (célula final do
      // item 1). O front casa porque o isCover dele compara as formas
      // cruas aparadas (toPublicCdnUrl em host externo devolve a string
      // aparada, sem codificar). Equivalência final: forma crua aparada
      // ∨ forma limpa aparada ∨ mesmo caminho gerenciado (de qualquer
      // das formas). O que o cleanImageUrl GRAVA pra foto nova não muda
      // — a correção é só no match.
      const requestedTrimmed = requestedCover.trim();
      const requestedRawTrimmed = typeof args.imageUrl === 'string' ? args.imageUrl.trim() : '';
      const requestedPaths = new Set(
        [requestedTrimmed, requestedRawTrimmed]
          .map((form) => managedStoragePathFromUrl(form))
          .filter((path) => path !== null && path !== ''),
      );
      const isSameCover = (image) => {
        const candidate = image.url.trim();
        if (candidate === requestedTrimmed || candidate === requestedRawTrimmed) return true;
        if (!requestedPaths.size) return false;
        const candidatePath = managedStoragePathFromUrl(candidate);
        return candidatePath !== null && candidatePath !== '' && requestedPaths.has(candidatePath);
      };
      const current = currentImages.find(isSameCover);
      const nextCover = current || {
        id: `mcp-${crypto.createHash('sha256').update(requestedCover).digest('hex').slice(0, 24)}`,
        url: requestedCover,
        storagePath: null,
      };
      images = [nextCover, ...currentImages.filter((image) => !isSameCover(image))].slice(0, 6);
    } else {
      images = currentImages.slice(1, 6);
    }
    const revision = Number.isSafeInteger(product.galleryRevision) && product.galleryRevision >= 0 ? product.galleryRevision : 0;
    const hasOwnedStoragePaths = images.some((image) => image.storagePath !== null);
    // Mesmo padrão do create_store_product: o storage injetado nos
    // repositórios tem precedência; o getStorage() global é o fallback
    // do runtime das functions.
    const storage = hasOwnedStoragePaths
      ? (repos.storage || require('firebase-admin/storage').getStorage())
      : null;
    await handleCommitStoreProductGallery({
      auth: { uid: scope.uid, token: { auth_time: 0 } },
      data: { productId, expectedGalleryRevision: revision, operationId: idempotency.operationId, images },
    }, db, storage, {
      additionalProductUpdates: updates,
      idempotencyPayloadHash: idempotency.payloadHash,
      trustedMcpSession: true,
    });
    const result = { success: true, productId, ...(updates.status ? { status: updates.status, active: updates.active } : {}) };
    await db.runTransaction(async (tx) => {
      tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result, createdAt: new Date() });
    });
    return result;
  }
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail('not-found', 'Produto da vitrine não encontrado.');
    const bump = await readCatalogVersionBump(db, tx);
    tx.update(ref, updates);
    tx.set(bump.settingsRef, { catalogVersion: bump.catalogVersion }, { merge: true });
    return { success: true, productId, ...(updates.status ? { status: updates.status, active: updates.active } : {}) };
  });
}

async function toggleStoreProductStatus(repos, args, scope) {
  requireStorePermission(scope, 'edit', 'alterar o status de produtos da vitrine');
  const productId = idFrom(args.productId, 'ID do produto');
  const status = normalizedStatus(args.status);
  if (!status) fail('invalid-argument', 'Status deve ser active, paused ou hidden.');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { productId, status }, message: 'Prévia pronta. Confirme para alterar o status.' };
  const db = repos.db;
  const ref = db.collection('storeProducts').doc(productId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail('not-found', 'Produto da vitrine não encontrado.');
    const bump = await readCatalogVersionBump(db, tx);
    tx.update(ref, { status, active: status !== 'hidden', updatedAt: new Date() });
    tx.set(bump.settingsRef, { catalogVersion: bump.catalogVersion }, { merge: true });
    return { success: true, productId, status, active: status !== 'hidden' };
  });
}

async function listCatalogOrders(repos, args, scope) {
  requireCatalogOrderPermission(scope, 'consultar pedidos da lojinha');
  const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
  let query = repos.db.collection('catalogOrders');
  if (args.status && args.status !== 'all') query = query.where('status', '==', args.status);
  const snap = await query.orderBy('createdAt', 'desc').limit(limit).get();
  const orders = snap.docs.map((doc) => {
    const data = doc.data() || {};
    return { id: doc.id, orderCode: data.orderCode || doc.id, items: Array.isArray(data.items) ? data.items : [], customerNotes: data.customerNotes || '', subtotal: Number(data.subtotal) || 0, status: data.status || 'received', createdAt: data.createdAt || null, updatedAt: data.updatedAt || null, convertedOrderId: data.convertedOrderId || null, verifiedByServer: data.verifiedByServer === true };
  });
  return { success: true, totalCount: orders.length, orders };
}

async function updateCatalogOrderStatus(repos, args, scope) {
  requireCatalogOrderPermission(scope, 'atualizar pedidos da lojinha');
  const catalogOrderId = idFrom(args.catalogOrderId, 'ID do pedido');
  const status = args.status;
  if (!['received', 'in_contact', 'cancelled'].includes(status)) fail('invalid-argument', 'Status de atendimento inválido.');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { catalogOrderId, status }, message: 'Prévia pronta. Confirme para atualizar o pedido.' };
  const db = repos.db;
  const ref = db.collection('catalogOrders').doc(catalogOrderId);
  const idempotency = getMcpIdempotencyContext(db, scope, 'update_catalog_order_status', args.idempotencyKey, { ...args, confirmed: true });
  const now = new Date();
  return db.runTransaction(async (tx) => {
    const [idem, order] = await Promise.all([tx.get(idempotency.ref), tx.get(ref)]);
    const replay = readIdempotentResult(idem, idempotency.payloadHash);
    if (replay) return replay;
    if (!order.exists) fail('not-found', 'Pedido da lojinha não encontrado.');
    const current = order.data() || {};
    if (current.convertedOrderId || current.status === 'converted') fail('failed-precondition', 'Pedido convertido não pode ter o status alterado.');
    tx.update(ref, { status, updatedAt: now });
    const result = { success: true, catalogOrderId, status, message: 'Status do pedido atualizado.' };
    tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result, createdAt: now });
    return result;
  });
}

async function convertCatalogOrder(repos, args, scope) {
  requireCatalogOrderPermission(scope, 'converter pedidos da lojinha');
  requirePermission(scope, 'orders', 'create', 'criar pedidos de produção');
  if (!scope.mcpScopes?.includes('*') && !scope.mcpScopes?.includes('orders:create')) fail('permission-denied', 'A conversão também exige permissão para criar pedidos.');
  const catalogOrderId = idFrom(args.catalogOrderId, 'ID do pedido da lojinha');
  const customerName = cleanString(args.customerName, 200, 'Nome do cliente', { required: true });
  const customerPhone = cleanString(args.customerPhone || '', 30, 'Telefone') || '';
  const deliveryDate = cleanString(args.deliveryDate, 10, 'Data de entrega', { required: true });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) || Number.isNaN(Date.parse(`${deliveryDate}T00:00:00Z`)) || new Date(`${deliveryDate}T00:00:00Z`).toISOString().slice(0, 10) !== deliveryDate) fail('invalid-argument', 'Informe uma data válida no formato AAAA-MM-DD.');
  const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  if (deliveryDate < businessDate) fail('invalid-argument', 'A data de entrega não pode estar no passado.');
  if (args.confirmed !== true) return { success: true, status: 'preview', requiresConfirmation: true, preview: { catalogOrderId, customerName, customerPhone, deliveryDate }, message: 'Prévia pronta. Confirme para converter.' };
  const db = repos.db;
  const idempotency = getMcpIdempotencyContext(db, scope, 'convert_catalog_order_to_order', args.idempotencyKey, { ...args, confirmed: true });
  const catalogRef = db.collection('catalogOrders').doc(catalogOrderId);
  const orderRef = db.collection('orders').doc();
  const ledgerRef = db.collection('salesLedger').doc(orderRef.id);
  const counterRef = db.doc(`users/${scope.uid}/metadata/counters`);
  const now = new Date();
  return db.runTransaction(async (tx) => {
    const [idem, catalogSnap] = await Promise.all([tx.get(idempotency.ref), tx.get(catalogRef)]);
    const replay = readIdempotentResult(idem, idempotency.payloadHash);
    if (replay) return replay;
    if (!catalogSnap.exists) fail('not-found', 'Pedido da lojinha não encontrado.');
    const catalog = catalogSnap.data() || {};
    if (catalog.convertedOrderId) {
      const result = { success: true, alreadyConverted: true, orderId: catalog.convertedOrderId, orderNumber: catalog.convertedOrderNumber || null };
      tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result, createdAt: now });
      return result;
    }
    if (catalog.status === 'cancelled' || catalog.status === 'converted' || !Array.isArray(catalog.items) || !catalog.items.length) fail('failed-precondition', 'Este pedido não pode ser convertido.');
    if (catalog.items.length > MAX_ORDER_ITEMS) fail('failed-precondition', `O pedido excede o limite de ${MAX_ORDER_ITEMS} itens por pedido de produção. Divida os itens em pedidos menores antes de converter.`);
    const verified = catalog.verifiedByServer === true;
    const productRefs = verified ? [] : [...new Set(catalog.items.map((item) => idFrom(item.productId, 'ID do produto')))].map((id) => db.collection('storeProducts').doc(id));
    let customerRef = null;
    let customerSnap = null;
    if (args.customerId) {
      customerRef = db.collection('customers').doc(idFrom(args.customerId, 'ID do cliente'));
      customerSnap = await tx.get(customerRef);
      if (!customerSnap.exists || customerSnap.data()?.userId !== scope.uid) fail('permission-denied', 'Cliente não pertence a esta conta.');
    }
    const [productSnaps, counterSnap] = await Promise.all([
      Promise.all(productRefs.map((ref) => tx.get(ref))),
      tx.get(counterRef),
    ]);
    const productById = new Map(productRefs.map((ref, i) => [ref.id, productSnaps[i]]));
    const items = [];
    let totalCents = 0;
    let totalQuantity = 0;
    for (const item of catalog.items) {
      const quantity = Number(item.quantity);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) fail('failed-precondition', 'Quantidade inválida no pedido recebido.');
      let unitCents;
      let name = cleanString(item.productName || '', 200, 'Produto') || 'Produto da lojinha';
      if (verified) unitCents = moneyCents(item.price, 'Preço verificado');
      else {
        const product = productById.get(idFrom(item.productId, 'ID do produto'));
        if (!product?.exists) fail('failed-precondition', 'Um produto do pedido legado não existe mais na vitrine.');
        const productData = product.data() || {};
        unitCents = moneyCents(productData.price ?? productData.unitPrice, 'Preço atual do produto');
        name = cleanString(productData.name, 200, 'Nome do produto') || name;
      }
      const lineCents = unitCents * quantity;
      if (!Number.isSafeInteger(lineCents) || !Number.isSafeInteger(totalCents + lineCents)) fail('failed-precondition', 'Valor total acima do limite permitido.');
      totalCents += lineCents;
      if (totalCents > 100000000) fail('failed-precondition', 'O valor total excede R$ 1.000.000,00.');
      totalQuantity += quantity;
      if (totalQuantity > 10000) fail('failed-precondition', 'A quantidade total excede o limite de 10.000 unidades.');
      items.push({ name, quantity, unitPrice: unitCents / 100, price: lineCents / 100 });
    }
    if (verified && moneyCents(catalog.subtotal, 'Subtotal verificado', { allowZero: true }) !== totalCents) fail('failed-precondition', 'Subtotal verificado não corresponde aos itens recebidos.');
    const oldCounter = Number(counterSnap.data()?.orderCounter || 0);
    if (!Number.isSafeInteger(oldCounter) || oldCounter < 0) fail('failed-precondition', 'Contador de pedidos inválido.');
    const orderNumber = `#${now.getFullYear()}-${String(oldCounter + 1).padStart(4, '0')}`;
    const total = totalCents / 100;
    const productName = items.length === 1 ? items[0].name : `${items[0].name} (+${items.length - 1} itens)`;
    const cleanText = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, max) : '';
    const customerNotes = cleanText(catalog.customerNotes, 1000);
    const notes = [
      `[Origem: Lojinha Online • Código ${cleanText(catalog.orderCode || catalogOrderId, 100)}]`,
      ...(customerNotes ? [`Observações do cliente: ${customerNotes}`] : []),
      ...catalog.items.map((item, index) => `${index + 1}. ${items[index].name} (${items[index].quantity}x)${cleanText(item.customName, 200) ? ` | Personalização: ${cleanText(item.customName, 200)}` : ''}${cleanText(item.customTheme, 200) ? ` | Tema: ${cleanText(item.customTheme, 200)}` : ''}`),
    ].join('\n').slice(0, 1000);
    const payment = { status: 'pending', method: null, totalAmount: total, paidAmount: 0, remainingAmount: total, paymentDate: null, notes: null, history: null };
    const productionSteps = Object.fromEntries(['design', 'approval', 'printing', 'cutting', 'assembly', 'quality-check', 'packaging'].map((step) => [step, { completed: false }]));
    const order = { userId: scope.uid, createdByUid: scope.uid, createdByName: scope.displayName || scope.email || 'MCP', source: 'store', catalogOrderId, orderNumber, customerName, customerPhone, customerId: customerRef ? args.customerId : null, productName, quantity: totalQuantity, items, pricingMode: items.length === 1 ? 'unit' : 'items', unitPrice: items.length === 1 ? items[0].unitPrice : null, price: total, totalPrice: total, status: 'pending', deliveryDate, notes, payment, isExchange: false, assignedTo: null, assignedToName: null, version: 1, isArchived: false, productionWorkflow: { currentStep: 'design', steps: productionSteps, startedAt: now.toISOString() }, createdAt: now, updatedAt: now, deletedAt: null };
    const ledger = { id: orderRef.id, orderId: orderRef.id, orderNumber, userId: scope.uid, customerName, customerPhone, customerId: customerRef ? args.customerId : null, productName, quantity: totalQuantity, amount: total, paymentStatus: 'pending', paidAmount: 0, paymentMethod: null, date: now.toISOString(), deliveryDate, status: 'pending', createdAt: now, updatedAt: now, isDeletedFromOrders: false };
    tx.set(counterRef, { orderCounter: oldCounter + 1 }, { merge: true });
    tx.set(orderRef, order);
    tx.set(ledgerRef, ledger);
    tx.update(catalogRef, { status: 'converted', convertedOrderId: orderRef.id, convertedOrderNumber: orderNumber, updatedAt: now });
    if (customerRef) {
      const customer = customerSnap.data() || {};
      const count = Number(customer.totalOrders || 0);
      const spentCents = Math.round(Number(customer.totalSpent || 0) * 100);
      if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(spentCents) || spentCents < 0 || !Number.isSafeInteger(spentCents + totalCents)) fail('failed-precondition', 'Estatísticas do cliente inválidas.');
      tx.update(customerRef, { totalOrders: count + 1, totalSpent: (spentCents + totalCents) / 100, lastOrderDate: now.toISOString() });
    }
    const result = { success: true, orderId: orderRef.id, orderNumber, totalPrice: total };
    tx.set(idempotency.ref, { completed: true, payloadHash: idempotency.payloadHash, result, createdAt: now });
    return result;
  });
}

module.exports = {
  listProducts, createProduct, updateProduct,
  listStoreProducts, createStoreProduct, updateStoreProduct, toggleStoreProductStatus,
  listCatalogOrders, updateCatalogOrderStatus, convertCatalogOrder,
};
