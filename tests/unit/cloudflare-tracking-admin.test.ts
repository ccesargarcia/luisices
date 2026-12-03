import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiWorker from '../../cloudflare/api-worker/src/index.js';
import apiBetaWorker from '../../cloudflare/api-beta-worker/src/index.js';
import { resetEdgeTokenCacheForTests } from '../../cloudflare/api-worker/src/edgePublicApi.js';
import { resetEdgeTokenCacheForTests as resetBetaEdgeTokenCacheForTests } from '../../cloudflare/api-beta-worker/src/edgePublicApi.js';
import {
  decryptTrackingTokenEdge,
  encryptTrackingTokenEdge,
} from '../../cloudflare/api-worker/src/edgeTrackingAdmin.js';

function createEphemeralServiceAccountJson(projectId = 'luisices-dev') {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return JSON.stringify({
    project_id: projectId,
    client_email: `edge-test@${projectId}.iam.gserviceaccount.com`,
    private_key: privateKey,
  });
}

function createSignedFirebaseIdToken({ projectId = 'luisices-dev', uid = 'owner-1', authTimeOffsetSec = -60 } = {}) {
  const idTokenKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = idTokenKeys.publicKey.export({ format: 'jwk' });
  const kid = 'tracking-test-kid-1';
  const nowSec = Math.floor(Date.now() / 1000);
  const encodeSeg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const signingInput = `${encodeSeg({ alg: 'RS256', typ: 'JWT', kid })}.${encodeSeg({
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: uid,
    auth_time: nowSec + authTimeOffsetSec,
    iat: nowSec + authTimeOffsetSec,
    exp: nowSec + 3600,
  })}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  const idToken = `${signingInput}.${signer.sign(idTokenKeys.privateKey).toString('base64url')}`;
  return { idToken, jwk, kid, nowSec };
}

function encryptWithNodeCrypto(token, encryptionKeyBase64) {
  const key = Buffer.from(encryptionKeyBase64, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.');
}

function decryptWithNodeCrypto(value, encryptionKeyBase64) {
  const [ivValue, tagValue, ciphertextValue] = String(value).split('.');
  const key = Buffer.from(encryptionKeyBase64, 'base64');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivValue, 'base64url'),
    { authTagLength: 16 },
  );
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

describe('Cloudflare Workers — Edge-native Tracking Admin (/api/tracking-admin)', () => {
  const encryptionKeyBase64 = randomBytes(32).toString('base64');

  beforeEach(() => {
    vi.restoreAllMocks();
    resetEdgeTokenCacheForTests();
    resetBetaEdgeTokenCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mantém interoperabilidade AES-256-GCM bidirecional entre Node crypto e Web Crypto', async () => {
    const sampleToken = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2';

    const nodeEncrypted = encryptWithNodeCrypto(sampleToken, encryptionKeyBase64);
    expect(await decryptTrackingTokenEdge(nodeEncrypted, encryptionKeyBase64)).toBe(sampleToken);

    const edgeEncrypted = await encryptTrackingTokenEdge(sampleToken, encryptionKeyBase64);
    expect(decryptWithNodeCrypto(edgeEncrypted, encryptionKeyBase64)).toBe(sampleToken);
  });

  it('rejeita POST /api/tracking-admin sem Authorization direto na Edge (401)', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const prodRes = await apiWorker.fetch(
      new Request('https://api.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: { Origin: 'https://luisices.com.br', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list' }),
      }),
      {
        ENVIRONMENT: 'production',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
      },
      {},
    );
    expect(prodRes.status).toBe(401);
    expect(prodRes.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');

    const betaRes = await apiBetaWorker.fetch(
      new Request('https://api.beta.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: { Origin: 'https://beta.luisices.com.br', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list' }),
      }),
      {
        ENVIRONMENT: 'dev',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
      },
      {},
    );
    expect(betaRes.status).toBe(401);
    expect(betaRes.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('retorna 503 sem error.code quando ORDER_TRACKING_ENCRYPTION_KEY está ausente para acionar fallback GCP', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const prodRes = await apiWorker.fetch(
      new Request('https://api.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: 'Bearer fake-token',
        },
        body: JSON.stringify({ action: 'list' }),
      }),
      {
        ENVIRONMENT: 'production',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      },
      {},
    );
    expect(prodRes.status).toBe(503);
    const prodBody = await prodRes.json();
    expect(prodBody.error?.code).toBeUndefined();

    const betaRes = await apiBetaWorker.fetch(
      new Request('https://api.beta.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://beta.luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: 'Bearer fake-token',
        },
        body: JSON.stringify({ action: 'list' }),
      }),
      {
        ENVIRONMENT: 'dev',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      },
      {},
    );
    expect(betaRes.status).toBe(503);
    const betaBody = await betaRes.json();
    expect(betaBody.error?.code).toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejeita sessão revogada com 401 (validSince > auth_time)', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const { idToken, jwk, kid, nowSec } = createSignedFirebaseIdToken({
      projectId: 'luisices-dev',
      uid: 'owner-1',
      authTimeOffsetSec: -600,
    });

    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com') {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] }), { status: 200 });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-sa', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.hostname === 'identitytoolkit.googleapis.com') {
        return new Response(JSON.stringify({
          users: [{ localId: 'owner-1', disabled: false, validSince: String(nowSec - 60) }],
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/userProfiles/owner-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/userProfiles/owner-1',
          fields: { active: { booleanValue: true }, role: { stringValue: 'admin' } },
        }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const res = await apiWorker.fetch(
      new Request('https://api.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'list' }),
      }),
      {
        ENVIRONMENT: 'production',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
      },
      {},
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error?.code).toBe('unauthenticated');
  });

  it('bloqueia usuário sem propriedade e sem permissão orders com 403', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const { idToken, jwk, kid, nowSec } = createSignedFirebaseIdToken({
      projectId: 'luisices-dev',
      uid: 'member-2',
    });

    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com') {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] }), { status: 200 });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-sa', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.hostname === 'identitytoolkit.googleapis.com') {
        return new Response(JSON.stringify({
          users: [{ localId: 'member-2', disabled: false, validSince: String(nowSec - 300) }],
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/userProfiles/member-2')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/userProfiles/member-2',
          fields: {
            active: { booleanValue: true },
            role: { stringValue: 'member' },
            permissions: { arrayValue: { values: [{ stringValue: 'calendar' }] } },
          },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/orders/ord-other')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/orders/ord-other',
          fields: {
            userId: { stringValue: 'owner-1' },
            orderNumber: { stringValue: '2509' },
          },
        }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const res = await apiWorker.fetch(
      new Request('https://api.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'create', orderId: 'ord-other', expirationDays: 30 }),
      }),
      {
        ENVIRONMENT: 'production',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
      },
      {},
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error?.code).toBe('permission-denied');
  });

  it('executa create em transação Firestore REST no Production Worker', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-prod');
    const { idToken, jwk, kid, nowSec } = createSignedFirebaseIdToken({
      projectId: 'luisices-prod',
      uid: 'owner-1',
    });
    let commitPayload = null;

    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com') {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] }), { status: 200 });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-prod', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.hostname === 'identitytoolkit.googleapis.com') {
        return new Response(JSON.stringify({
          users: [{ localId: 'owner-1', disabled: false, validSince: String(nowSec - 300) }],
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/userProfiles/owner-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-prod/databases/(default)/documents/userProfiles/owner-1',
          fields: {
            active: { booleanValue: true },
            role: { stringValue: 'admin' },
            displayName: { stringValue: 'Luisa' },
          },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:batchGet')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const docs = (body.documents || []).map((docNamePath) => {
          if (docNamePath.endsWith(`/orderTrackingLinks/${tokenHash}`)) {
            return {
              found: {
                name: docNamePath,
                fields: {
                  orderId: { stringValue: 'ord-1' },
                  createdByUid: { stringValue: 'owner-1' },
                },
              },
            };
          }
          return {
            found: {
              name: docNamePath,
              fields: {
                userId: { stringValue: 'owner-1' },
                publicTrackingLinkId: { stringValue: tokenHash },
              },
            },
          };
        });
        return new Response(JSON.stringify(docs), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:beginTransaction')) {
        return new Response(JSON.stringify({ transaction: 'tx-create-1' }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/orders/ord-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-prod/databases/(default)/documents/orders/ord-1',
          fields: {
            userId: { stringValue: 'owner-1' },
            orderNumber: { stringValue: '2510' },
            customerName: { stringValue: 'Maria' },
            status: { stringValue: 'in-progress' },
          },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:runQuery')) {
        lastRunQuery = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify([{ readTime: '2026-12-02T00:00:00Z' }]), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:commit')) {
        commitPayload = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const res = await apiWorker.fetch(
      new Request('https://api.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'create', orderId: 'ord-1', expirationDays: 30 }),
      }),
      {
        ENVIRONMENT: 'production',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
      },
      {},
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    const body = await res.json();
    expect(body.token).toHaveLength(43);
    expect(body.linkId).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof body.expiresAt).toBe('string');
    expect(commitPayload?.writes).toHaveLength(2);
    const linkWrite = commitPayload.writes[0].update;
    expect(await decryptTrackingTokenEdge(linkWrite.fields.tokenCiphertext.stringValue, encryptionKeyBase64)).toBe(body.token);
  });

  it('executa list, getForOrder, revoke, revokeById, delete e deleteBatch na Edge descriptografando tokens Node', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const { idToken, jwk, kid, nowSec } = createSignedFirebaseIdToken({
      projectId: 'luisices-dev',
      uid: 'owner-1',
    });
    const rawToken = 'B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6R7s8T9u0V1w2';
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const nodeCiphertext = encryptWithNodeCrypto(rawToken, encryptionKeyBase64);
    let lastCommit = null;
    let lastRunQuery = null;

    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com') {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] }), { status: 200 });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-dev', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.hostname === 'identitytoolkit.googleapis.com') {
        return new Response(JSON.stringify({
          users: [{ localId: 'owner-1', disabled: false, validSince: String(nowSec - 300) }],
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/userProfiles/owner-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/userProfiles/owner-1',
          fields: { active: { booleanValue: true }, role: { stringValue: 'admin' } },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:runQuery')) {
        lastRunQuery = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify([
          {
            document: {
              name: `projects/luisices-dev/databases/(default)/documents/orderTrackingLinks/${tokenHash}`,
              fields: {
                orderId: { stringValue: 'ord-1' },
                orderNumber: { stringValue: '2511' },
                customerName: { stringValue: 'João' },
                status: { stringValue: 'pending' },
                tokenCiphertext: { stringValue: nodeCiphertext },
                expiresAt: { stringValue: '2099-01-01T00:00:00.000Z' },
                createdAt: { timestampValue: '2026-12-01T10:00:00.000Z' },
                revokedAt: { nullValue: null },
                createdByUid: { stringValue: 'owner-1' },
                createdByName: { stringValue: 'Luisa' },
              },
            },
          },
        ]), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/orders/ord-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/orders/ord-1',
          fields: {
            userId: { stringValue: 'owner-1' },
            orderNumber: { stringValue: '2511' },
            publicTrackingHash: { stringValue: tokenHash },
            publicTrackingLinkId: { stringValue: tokenHash },
          },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith(`/documents/orderTrackingLinks/${tokenHash}`)) {
        return new Response(JSON.stringify({
          name: `projects/luisices-dev/databases/(default)/documents/orderTrackingLinks/${tokenHash}`,
          fields: {
            orderId: { stringValue: 'ord-1' },
            orderNumber: { stringValue: '2511' },
            customerName: { stringValue: 'João' },
            status: { stringValue: 'pending' },
            tokenCiphertext: { stringValue: nodeCiphertext },
            expiresAt: { stringValue: '2099-01-01T00:00:00.000Z' },
            createdAt: { timestampValue: '2026-12-01T10:00:00.000Z' },
            createdByUid: { stringValue: 'owner-1' },
            createdByName: { stringValue: 'Luisa' },
          },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:batchGet')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const docs = (body.documents || []).map((docNamePath) => {
          if (docNamePath.endsWith(`/orderTrackingLinks/${tokenHash}`)) {
            return {
              found: {
                name: docNamePath,
                fields: {
                  orderId: { stringValue: 'ord-1' },
                  createdByUid: { stringValue: 'owner-1' },
                },
              },
            };
          }
          return {
            found: {
              name: docNamePath,
              fields: {
                userId: { stringValue: 'owner-1' },
                publicTrackingLinkId: { stringValue: tokenHash },
              },
            },
          };
        });
        return new Response(JSON.stringify(docs), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:beginTransaction')) {
        return new Response(JSON.stringify({ transaction: 'tx-op-1' }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents:commit')) {
        lastCommit = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const betaEnv = {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
    };

    const postBeta = (payload) => apiBetaWorker.fetch(
      new Request('https://api.beta.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://beta.luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      }),
      betaEnv,
      {},
    );

    const listRes = await postBeta({ action: 'list', pageSize: 50 });
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.links).toHaveLength(1);
    expect(listBody.links[0].token).toBe(rawToken);
    expect(listBody.links[0].orderNumber).toBe('2511');

    const getForOrderRes = await postBeta({ action: 'getForOrder', orderId: 'ord-1' });
    expect(getForOrderRes.status).toBe(200);
    const getForOrderBody = await getForOrderRes.json();
    expect(getForOrderBody.link?.token).toBe(rawToken);

    const legacyListForOrderRes = await postBeta({ action: 'list', orderId: 'ord-1' });
    expect(legacyListForOrderRes.status).toBe(200);
    expect((await legacyListForOrderRes.json()).link?.token).toBe(rawToken);

    const paginatedListRes = await postBeta({ action: 'list', cursor: tokenHash, pageSize: 20 });
    expect(paginatedListRes.status).toBe(200);
    expect(lastRunQuery?.structuredQuery?.orderBy).toEqual([
      { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
    ]);
    expect(lastRunQuery?.structuredQuery?.startAt).toEqual({
      values: [
        { timestampValue: '2026-12-01T10:00:00.000Z' },
        { referenceValue: `projects/luisices-dev/databases/(default)/documents/orderTrackingLinks/${tokenHash}` },
      ],
      before: false,
    });

    const revokeRes = await postBeta({ action: 'revoke', orderId: 'ord-1' });
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).success).toBe(true);
    expect(lastCommit?.writes?.length).toBe(2);

    const revokeByIdRes = await postBeta({ action: 'revokeById', linkId: tokenHash });
    expect(revokeByIdRes.status).toBe(200);
    expect((await revokeByIdRes.json()).success).toBe(true);

    const deleteRes = await postBeta({ action: 'delete', linkId: tokenHash });
    expect(deleteRes.status).toBe(200);
    expect((await deleteRes.json()).success).toBe(true);

    const deleteBatchRes = await postBeta({ action: 'deleteBatch', linkIds: [tokenHash] });
    expect(deleteBatchRes.status).toBe(200);
    expect(await deleteBatchRes.json()).toEqual({ success: true, deletedCount: 1 });
  });

  it('retorna 503 sem error.code quando endpoint JWKS falha (5xx/rede) para acionar fallback GCP', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const { idToken } = createSignedFirebaseIdToken({
      projectId: 'luisices-dev',
      uid: 'owner-1',
    });

    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com') {
        return new Response('Bad Gateway', { status: 502 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const res = await apiWorker.fetch(
      new Request('https://api.luisices.com.br/api/tracking-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'list' }),
      }),
      {
        ENVIRONMENT: 'production',
        FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
        ORDER_TRACKING_ENCRYPTION_KEY: encryptionKeyBase64,
      },
      {},
    );

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error?.code).toBeUndefined();
  });
});
