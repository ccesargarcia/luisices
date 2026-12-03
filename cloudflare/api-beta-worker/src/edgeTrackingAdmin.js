/**
 * Handler Edge-native (Cloudflare Workers) para gestão administrativa de links
 * de acompanhamento (`POST /api/tracking-admin`):
 * - create, getForOrder, list, revoke, revokeById, delete, deleteBatch
 *
 * Mantém paridade criptográfica (AES-256-GCM base64url) e transacional com
 * `functions/orders/trackingAdminCore.js`. Se `ORDER_TRACKING_ENCRYPTION_KEY` ou
 * `FIREBASE_SERVICE_ACCOUNT_JSON` não estiver configurado, retorna `null` para
 * acionar fallback transparente para Cloud Functions GCP.
 */

import {
  firestoreGetDoc,
  firestoreRunQuery,
  getGoogleAccessToken,
  jsonEdgeResponse,
  lookupFirebaseAuthUserEdge,
  parseServiceAccount,
  verifyFirebaseIdTokenEdge,
} from './edgePublicApi.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

class EdgeCoreError extends Error {
  constructor(code, status, message, details) {
    super(message);
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeBytes(value) {
  const padded = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  const b64 = mod ? padded + '='.repeat(4 - mod) : padded;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64Key(rawKey) {
  if (typeof rawKey !== 'string' || !rawKey.trim()) return null;
  try {
    const binary = atob(rawKey.trim());
    if (binary.length !== 32) return null;
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importAesGcmKey(keyBytes) {
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptTrackingTokenEdge(token, encryptionKeyBase64) {
  const keyBytes = decodeBase64Key(encryptionKeyBase64);
  if (!keyBytes) {
    throw new EdgeCoreError('failed-precondition', 400, 'A chave segura dos links não está configurada no servidor.');
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await importAesGcmKey(keyBytes);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, tagLength: 128 },
      cryptoKey,
      new TextEncoder().encode(token),
    ),
  );
  const ciphertext = encrypted.slice(0, encrypted.length - 16);
  const authTag = encrypted.slice(encrypted.length - 16);
  return [iv, authTag, ciphertext].map(base64UrlEncodeBytes).join('.');
}

export async function decryptTrackingTokenEdge(value, encryptionKeyBase64) {
  const keyBytes = decodeBase64Key(encryptionKeyBase64);
  if (!keyBytes) {
    throw new EdgeCoreError('failed-precondition', 400, 'A chave segura dos links não está configurada no servidor.');
  }
  const [ivValue, tagValue, cipherValue] = String(value || '').split('.');
  if (!ivValue || !tagValue || !cipherValue) throw new Error('invalid_ciphertext');
  const iv = base64UrlDecodeBytes(ivValue);
  const authTag = base64UrlDecodeBytes(tagValue);
  const ciphertext = base64UrlDecodeBytes(cipherValue);
  if (authTag.length !== 16) throw new Error('invalid_auth_tag');
  const combined = new Uint8Array(ciphertext.length + 16);
  combined.set(ciphertext, 0);
  combined.set(authTag, ciphertext.length);
  const cryptoKey = await importAesGcmKey(keyBytes);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    cryptoKey,
    combined,
  );
  return new TextDecoder().decode(decrypted);
}

async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function encodeFirestoreValue(val) {
  if (val === null) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  return { stringValue: String(val ?? '') };
}

function encodeFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = encodeFirestoreValue(v);
  }
  return fields;
}

function docName(projectId, path) {
  return `projects/${projectId}/databases/(default)/documents/${path}`;
}

async function firestoreCommit(projectId, accessToken, writes) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  if (res.status === 409) {
    throw new EdgeCoreError('aborted', 409, 'Conflito concorrente ao atualizar o link. Tente novamente.');
  }
  if (!res.ok) {
    throw new Error(`Firestore commit failed (${res.status})`);
  }
  return res.json();
}

async function firestoreBatchGet(projectId, accessToken, docPaths) {
  if (docPaths.length === 0) return new Map();
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:batchGet`;
  const documents = docPaths.map((p) => docName(projectId, p));
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ documents }),
  });
  if (!res.ok) {
    throw new Error(`Firestore batchGet failed (${res.status})`);
  }
  const rows = await res.json();
  const { decodeFirestoreFields } = await import('./edgePublicApi.js');
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.found) {
      const id = row.found.name.split('/').pop();
      map.set(id, {
        exists: true,
        id,
        data: decodeFirestoreFields(row.found.fields),
        updateTime: row.found.updateTime || null,
      });
    }
  }
  return map;
}

function hasOrdersViewPermission(profile) {
  return profile?.role === 'admin' || profile?.permissions?.orders === true || profile?.permissions?.orders?.view === true;
}

function assertOrderLinkPermission(profile, profileExists, order, uid, message) {
  const isAdmin = profileExists && profile.role === 'admin' && profile.active !== false;
  const canViewOrders = isAdmin || hasOrdersViewPermission(profile);
  if (!profileExists || profile.active === false || !canViewOrders || (order.userId !== uid && order.assignedTo !== uid && !isAdmin)) {
    throw new EdgeCoreError('permission-denied', 403, message);
  }
  return { profile, isAdmin };
}

async function authenticateTrackingAdmin(request, serviceAccount) {
  const authHeader = String(request.headers.get('authorization') || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new EdgeCoreError('unauthenticated', 401, 'Entre na sua conta para gerenciar links de acompanhamento.');
  }
  let decoded;
  try {
    decoded = await verifyFirebaseIdTokenEdge(match[1].trim(), serviceAccount.projectId);
  } catch (err) {
    if (err?.isJwksInfraError) {
      throw err;
    }
    throw new EdgeCoreError('unauthenticated', 401, 'Sessão inválida ou expirada.');
  }

  const accessToken = await getGoogleAccessToken(serviceAccount);
  const [authUser, profileSnap] = await Promise.all([
    lookupFirebaseAuthUserEdge(serviceAccount.projectId, accessToken, decoded.uid),
    firestoreGetDoc(serviceAccount.projectId, accessToken, `userProfiles/${decoded.uid}`),
  ]);

  if (!authUser || authUser.disabled === true) {
    throw new EdgeCoreError('unauthenticated', 401, 'Sessão inválida ou revogada.');
  }
  const validSinceSec = Number(authUser.validSince);
  if (
    Number.isFinite(validSinceSec)
    && validSinceSec > 0
    && (!Number.isFinite(decoded.auth_time) || decoded.auth_time < validSinceSec)
  ) {
    throw new EdgeCoreError('unauthenticated', 401, 'Sessão inválida ou revogada.');
  }

  const profile = profileSnap.data || {};
  const passwordChangedMs = typeof profile.passwordChangedAt === 'string'
    ? Date.parse(profile.passwordChangedAt)
    : Number(profile.passwordChangedAt);
  if (
    (profile.tokensValidAfterTime
      && (!Number.isFinite(decoded.auth_time) || decoded.auth_time <= profile.tokensValidAfterTime))
    || (Number.isFinite(passwordChangedMs)
      && (!Number.isFinite(decoded.auth_time) || decoded.auth_time * 1000 < passwordChangedMs))
  ) {
    throw new EdgeCoreError('unauthenticated', 401, 'Sessão revogada.');
  }

  return {
    uid: decoded.uid,
    accessToken,
    profileExists: profileSnap.exists,
    profile,
  };
}

function validateId(id, message) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new EdgeCoreError('invalid-argument', 400, message);
  }
}

async function handleCreate({ uid, accessToken, profileExists, profile }, payload, projectId, encryptionKeyBase64) {
  const orderId = payload?.orderId;
  validateId(orderId, 'Pedido inválido.');
  const expirationDays = payload?.expirationDays === undefined ? 90 : payload.expirationDays;
  if (expirationDays !== null && ![7, 30, 90].includes(expirationDays)) {
    throw new EdgeCoreError('invalid-argument', 400, 'Escolha uma validade de 7, 30 ou 90 dias, ou sem expiração.');
  }

  const orderSnap = await firestoreGetDoc(projectId, accessToken, `orders/${orderId}`);
  if (!orderSnap.exists) {
    throw new EdgeCoreError('not-found', 404, 'Pedido não encontrado.');
  }
  const order = orderSnap.data || {};
  assertOrderLinkPermission(
    profile,
    profileExists,
    order,
    uid,
    'Você não tem acesso para compartilhar este pedido.',
  );
  if (order.isArchived || !['pending', 'in-progress'].includes(order.status)) {
    throw new EdgeCoreError('failed-precondition', 400, 'Só é possível compartilhar pedidos pendentes ou em produção.');
  }

  const expiryValue = order.publicTrackingExpiresAt;
  const expiryMs = typeof expiryValue === 'string' ? Date.parse(expiryValue) : Number.NaN;
  const hasHash = typeof order.publicTrackingHash === 'string' && order.publicTrackingHash.length > 0;
  const hasActiveLink = hasHash
    && (expiryValue === null || (Number.isFinite(expiryMs) && expiryMs > Date.now()));
  if (hasActiveLink) {
    throw new EdgeCoreError('already-exists', 409, 'Este pedido já possui um link ativo. Revogue-o antes de criar outro.');
  }

  const token = base64UrlEncodeBytes(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(token);
  const tokenCiphertext = await encryptTrackingTokenEdge(token, encryptionKeyBase64);
  const expiresAt = expirationDays === null
    ? null
    : new Date(Date.now() + expirationDays * 24 * 60 * 60 * 1000).toISOString();
  const linkId = crypto.randomUUID();

  await firestoreCommit(projectId, accessToken, [
    {
      update: {
        name: docName(projectId, `orderTrackingLinks/${linkId}`),
        fields: encodeFirestoreFields({
          orderId,
          orderNumber: order.orderNumber || '',
          customerName: order.customerName || '',
          status: order.status || 'pending',
          createdByUid: uid,
          createdByName: profile.displayName || profile.email || uid,
          tokenCiphertext,
          tokenHash,
          expiresAt,
          revokedAt: null,
        }),
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
    },
    {
      update: {
        name: docName(projectId, `orders/${orderId}`),
        fields: encodeFirestoreFields({
          publicTrackingHash: tokenHash,
          publicTrackingExpiresAt: expiresAt,
          publicTrackingLinkId: linkId,
        }),
      },
      updateMask: {
        fieldPaths: ['publicTrackingHash', 'publicTrackingExpiresAt', 'publicTrackingLinkId'],
      },
      ...(orderSnap.updateTime ? { currentDocument: { updateTime: orderSnap.updateTime } } : {}),
    },
  ]);

  return { token, expiresAt, linkId };
}

async function handleGetForOrder({ uid, accessToken, profileExists, profile }, payload, projectId, encryptionKeyBase64) {
  if (!profileExists || profile.active === false) {
    throw new EdgeCoreError('permission-denied', 403, 'Sua conta não pode consultar links.');
  }
  const isAdmin = profile.role === 'admin';
  if (!isAdmin && !hasOrdersViewPermission(profile)) {
    throw new EdgeCoreError('permission-denied', 403, 'Você não tem permissão para consultar links de pedidos.');
  }
  const requestedOrderId = payload?.orderId;
  validateId(requestedOrderId, 'Pedido inválido.');

  const orderSnap = await firestoreGetDoc(projectId, accessToken, `orders/${requestedOrderId}`);
  if (!orderSnap.exists) {
    throw new EdgeCoreError('not-found', 404, 'Pedido não encontrado.');
  }
  const order = orderSnap.data || {};
  let linkDoc = null;
  if (typeof order.publicTrackingLinkId === 'string' && ID_PATTERN.test(order.publicTrackingLinkId)) {
    const snap = await firestoreGetDoc(projectId, accessToken, `orderTrackingLinks/${order.publicTrackingLinkId}`);
    if (snap.exists) linkDoc = snap;
  }
  if (!linkDoc) {
    const rows = await firestoreRunQuery(projectId, accessToken, {
      from: [{ collectionId: 'orderTrackingLinks' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'orderId' },
          op: 'EQUAL',
          value: { stringValue: requestedOrderId },
        },
      },
    });
    const eligible = rows
      .filter((row) => {
        const d = row.data || {};
        if (d.revokedAt || (!isAdmin && d.createdByUid !== uid)) return false;
        const expMs = typeof d.expiresAt === 'string' ? Date.parse(d.expiresAt) : null;
        return expMs === null || (Number.isFinite(expMs) && expMs > Date.now());
      })
      .sort((a, b) => (Date.parse(b.data?.createdAt || '') || 0) - (Date.parse(a.data?.createdAt || '') || 0));
    linkDoc = eligible[0] || null;
  }
  if (!linkDoc) return { link: null };
  const linkData = linkDoc.data || {};
  if (linkData.orderId !== requestedOrderId || (!isAdmin && linkData.createdByUid !== uid)) {
    throw new EdgeCoreError('permission-denied', 403, 'Você não pode consultar este link.');
  }
  if (linkData.revokedAt) return { link: null };
  const expiresAt = typeof linkData.expiresAt === 'string' ? linkData.expiresAt : null;
  if (expiresAt && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())) {
    return { link: null };
  }

  let token = null;
  try {
    token = await decryptTrackingTokenEdge(linkData.tokenCiphertext, encryptionKeyBase64);
  } catch (err) {
    console.error('[edgeTrackingAdmin] Falha ao descriptografar token:', linkDoc.id, err?.message);
  }
  return {
    link: token ? {
      id: linkDoc.id,
      orderId: requestedOrderId,
      orderNumber: linkData.orderNumber || order.orderNumber || '',
      customerName: linkData.customerName || order.customerName || '',
      status: linkData.status || order.status || 'pending',
      token,
      expiresAt,
      createdAt: linkData.createdAt || null,
      revokedAt: null,
      createdByUid: linkData.createdByUid || '',
      createdByName: linkData.createdByName || linkData.createdByUid || '',
    } : null,
  };
}

async function handleList({ uid, accessToken, profileExists, profile }, payload, projectId, encryptionKeyBase64) {
  if (!profileExists || profile.active === false) {
    throw new EdgeCoreError('permission-denied', 403, 'Sua conta não pode consultar links.');
  }
  const isAdmin = profile.role === 'admin';
  if (!isAdmin && !hasOrdersViewPermission(profile)) {
    throw new EdgeCoreError('permission-denied', 403, 'Você não tem permissão para consultar links de pedidos.');
  }

  const cursorId = payload?.cursor;
  if (cursorId !== undefined && cursorId !== null) {
    validateId(cursorId, 'Cursor de paginação inválido.');
  }
  const pageSize = Math.max(1, Math.min(Number(payload?.pageSize) || 50, 100));

  const structuredQuery = {
    from: [{ collectionId: 'orderTrackingLinks' }],
    orderBy: [
      { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
    ],
    limit: pageSize + 1,
  };
  if (!isAdmin) {
    structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: 'createdByUid' },
        op: 'EQUAL',
        value: { stringValue: uid },
      },
    };
  }
  if (cursorId) {
    const cursorSnap = await firestoreGetDoc(projectId, accessToken, `orderTrackingLinks/${cursorId}`);
    if (!cursorSnap.exists || (!isAdmin && cursorSnap.data?.createdByUid !== uid) || !cursorSnap.data?.createdAt) {
      throw new EdgeCoreError('invalid-argument', 400, 'Cursor de paginação inválido.');
    }
    structuredQuery.startAt = {
      values: [
        { timestampValue: cursorSnap.data.createdAt },
        { referenceValue: docName(projectId, `orderTrackingLinks/${cursorId}`) },
      ],
      before: false,
    };
  }

  const rows = await firestoreRunQuery(projectId, accessToken, structuredQuery);
  const hasMore = rows.length > pageSize;
  const docs = rows.slice(0, pageSize);
  const links = await Promise.all(docs.map(async (row) => {
    const docData = row.data || {};
    let token = null;
    try {
      token = await decryptTrackingTokenEdge(docData.tokenCiphertext, encryptionKeyBase64);
    } catch (err) {
      console.error('[edgeTrackingAdmin] Falha ao descriptografar token:', row.id, err?.message);
    }
    return {
      id: row.id,
      orderId: docData.orderId || '',
      orderNumber: docData.orderNumber || '',
      customerName: docData.customerName || '',
      status: docData.status || 'pending',
      token,
      expiresAt: docData.expiresAt || null,
      createdAt: docData.createdAt || null,
      revokedAt: docData.revokedAt || null,
      createdByUid: docData.createdByUid || '',
      createdByName: docData.createdByName || docData.createdByUid || '',
    };
  }));

  return { links, nextCursor: hasMore ? docs.at(-1)?.id || null : null };
}

function clearOrderTrackingWrite(projectId, orderId, updateTime) {
  return {
    update: {
      name: docName(projectId, `orders/${orderId}`),
      fields: {},
    },
    updateMask: {
      fieldPaths: ['publicTrackingHash', 'publicTrackingExpiresAt', 'publicTrackingLinkId'],
    },
    ...(updateTime ? { currentDocument: { updateTime } } : {}),
  };
}

async function handleRevoke({ uid, accessToken, profileExists, profile }, payload, projectId) {
  const orderId = payload?.orderId;
  validateId(orderId, 'Pedido inválido.');
  const orderSnap = await firestoreGetDoc(projectId, accessToken, `orders/${orderId}`);
  if (!orderSnap.exists) {
    throw new EdgeCoreError('not-found', 404, 'Pedido não encontrado.');
  }
  const order = orderSnap.data || {};
  assertOrderLinkPermission(
    profile,
    profileExists,
    order,
    uid,
    'Você não tem acesso para alterar o compartilhamento deste pedido.',
  );
  if (typeof order.publicTrackingHash !== 'string') {
    return { success: true, revoked: false };
  }

  const writes = [clearOrderTrackingWrite(projectId, orderId, orderSnap.updateTime)];
  if (typeof order.publicTrackingLinkId === 'string' && ID_PATTERN.test(order.publicTrackingLinkId)) {
    writes.push({
      update: {
        name: docName(projectId, `orderTrackingLinks/${order.publicTrackingLinkId}`),
        fields: {},
      },
      updateMask: { fieldPaths: ['revokedAt'] },
      updateTransforms: [{ fieldPath: 'revokedAt', setToServerValue: 'REQUEST_TIME' }],
    });
  }
  await firestoreCommit(projectId, accessToken, writes);
  return { success: true, revoked: true };
}

async function handleRevokeById({ uid, accessToken, profileExists, profile }, payload, projectId) {
  const linkId = payload?.linkId;
  validateId(linkId, 'Link inválido.');
  const linkSnap = await firestoreGetDoc(projectId, accessToken, `orderTrackingLinks/${linkId}`);
  if (!linkSnap.exists) return { success: true, revoked: false };

  const link = linkSnap.data || {};
  const isAdmin = profileExists && profile.role === 'admin' && profile.active !== false;
  if (!profileExists || profile.active === false || !hasOrdersViewPermission(profile) || (!isAdmin && link.createdByUid !== uid)) {
    throw new EdgeCoreError('permission-denied', 403, 'Você não pode revogar este link.');
  }
  if (link.revokedAt) return { success: true, revoked: false };

  const writes = [];
  if (typeof link.orderId === 'string' && ID_PATTERN.test(link.orderId)) {
    const orderSnap = await firestoreGetDoc(projectId, accessToken, `orders/${link.orderId}`);
    if (orderSnap.exists && orderSnap.data?.publicTrackingLinkId === linkId) {
      writes.push(clearOrderTrackingWrite(projectId, link.orderId, orderSnap.updateTime));
    }
  }
  writes.push({
    update: {
      name: docName(projectId, `orderTrackingLinks/${linkId}`),
      fields: {},
    },
    updateMask: { fieldPaths: ['revokedAt'] },
    ...(linkSnap.updateTime ? { currentDocument: { updateTime: linkSnap.updateTime } } : {}),
    updateTransforms: [{ fieldPath: 'revokedAt', setToServerValue: 'REQUEST_TIME' }],
  });
  await firestoreCommit(projectId, accessToken, writes);
  return { success: true, revoked: true };
}

async function handleDelete({ uid, accessToken, profileExists, profile }, payload, projectId) {
  const linkId = payload?.linkId;
  validateId(linkId, 'Link inválido.');
  const linkSnap = await firestoreGetDoc(projectId, accessToken, `orderTrackingLinks/${linkId}`);
  if (!linkSnap.exists) return { success: true, deleted: false };

  const link = linkSnap.data || {};
  const isAdmin = profileExists && profile.role === 'admin' && profile.active !== false;
  if (!profileExists || profile.active === false || !hasOrdersViewPermission(profile) || (!isAdmin && link.createdByUid !== uid)) {
    throw new EdgeCoreError('permission-denied', 403, 'Você não pode excluir este link.');
  }

  const writes = [];
  if (typeof link.orderId === 'string' && ID_PATTERN.test(link.orderId)) {
    const orderSnap = await firestoreGetDoc(projectId, accessToken, `orders/${link.orderId}`);
    if (orderSnap.exists && orderSnap.data?.publicTrackingLinkId === linkId) {
      writes.push(clearOrderTrackingWrite(projectId, link.orderId, orderSnap.updateTime));
    }
  }
  writes.push({
    delete: docName(projectId, `orderTrackingLinks/${linkId}`),
    ...(linkSnap.updateTime ? { currentDocument: { updateTime: linkSnap.updateTime } } : {}),
  });
  await firestoreCommit(projectId, accessToken, writes);
  return { success: true, deleted: true };
}

async function handleDeleteBatch({ uid, accessToken, profileExists, profile }, payload, projectId) {
  const rawIds = payload?.linkIds;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 100) {
    throw new EdgeCoreError('invalid-argument', 400, 'Envie entre 1 e 100 identificadores de link.');
  }
  const linkIds = [...new Set(rawIds.filter((id) => typeof id === 'string' && ID_PATTERN.test(id)))];
  if (linkIds.length === 0) {
    throw new EdgeCoreError('invalid-argument', 400, 'Nenhum link válido informado.');
  }
  const isAdmin = profileExists && profile.role === 'admin' && profile.active !== false;
  if (!profileExists || profile.active === false || !hasOrdersViewPermission(profile)) {
    throw new EdgeCoreError('permission-denied', 403, 'Você não tem permissão para excluir links de pedidos.');
  }

  const linkMap = await firestoreBatchGet(
    projectId,
    accessToken,
    linkIds.map((id) => `orderTrackingLinks/${id}`),
  );
  const validSnaps = [...linkMap.values()].filter((snap) => isAdmin || snap.data?.createdByUid === uid);
  if (validSnaps.length === 0) {
    return { success: true, deletedCount: 0 };
  }

  const orderIds = [...new Set(
    validSnaps.map((s) => s.data?.orderId).filter((id) => typeof id === 'string' && ID_PATTERN.test(id)),
  )];
  const orderMap = await firestoreBatchGet(
    projectId,
    accessToken,
    orderIds.map((id) => `orders/${id}`),
  );

  const writes = [];
  let deletedCount = 0;
  for (const linkSnap of validSnaps) {
    const orderId = linkSnap.data?.orderId;
    const orderSnap = orderId ? orderMap.get(orderId) : null;
    if (orderSnap && orderSnap.data?.publicTrackingLinkId === linkSnap.id) {
      writes.push(clearOrderTrackingWrite(projectId, orderId, orderSnap.updateTime));
    }
    writes.push({
      delete: docName(projectId, `orderTrackingLinks/${linkSnap.id}`),
    });
    deletedCount += 1;
  }
  await firestoreCommit(projectId, accessToken, writes);
  return { success: true, deletedCount };
}

export async function tryHandleEdgeTrackingAdmin(request, env, corsHeaders) {
  const { pathname } = new URL(request.url);
  if (pathname !== '/api/tracking-admin' || request.method !== 'POST') {
    return null;
  }

  const serviceAccount = parseServiceAccount(env);
  const encryptionKey = typeof env?.ORDER_TRACKING_ENCRYPTION_KEY === 'string'
    ? env.ORDER_TRACKING_ENCRYPTION_KEY.trim()
    : '';
  if (!serviceAccount?.projectId || !decodeBase64Key(encryptionKey)) {
    return null;
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonEdgeResponse(
      request,
      { error: { code: 'invalid-argument', message: 'Payload JSON inválido.' } },
      400,
      { ...corsHeaders, 'Cache-Control': 'no-store' },
    );
  }

  const action = body?.action;
  try {
    const authCtx = await authenticateTrackingAdmin(request, serviceAccount);
    let result;
    if (action === 'create') {
      result = await handleCreate(authCtx, body, serviceAccount.projectId, encryptionKey);
    } else if (action === 'getForOrder' || (action === 'list' && body?.orderId)) {
      result = await handleGetForOrder(authCtx, { orderId: body?.orderId }, serviceAccount.projectId, encryptionKey);
    } else if (action === 'list') {
      result = await handleList(authCtx, body, serviceAccount.projectId, encryptionKey);
    } else if (action === 'revoke') {
      result = await handleRevoke(authCtx, body, serviceAccount.projectId);
    } else if (action === 'revokeById') {
      result = await handleRevokeById(authCtx, body, serviceAccount.projectId);
    } else if (action === 'delete') {
      result = await handleDelete(authCtx, body, serviceAccount.projectId);
    } else if (action === 'deleteBatch') {
      result = await handleDeleteBatch(authCtx, body, serviceAccount.projectId);
    } else {
      throw new EdgeCoreError('invalid-argument', 400, 'Ação de tracking inválida.');
    }
    return jsonEdgeResponse(request, result, 200, { ...corsHeaders, 'Cache-Control': 'no-store' });
  } catch (err) {
    if (err instanceof EdgeCoreError) {
      return jsonEdgeResponse(
        request,
        { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } },
        err.status,
        { ...corsHeaders, 'Cache-Control': 'no-store' },
      );
    }
    console.warn('edge_tracking_admin_fallback', { action, message: err?.message || String(err) });
    return null;
  }
}
