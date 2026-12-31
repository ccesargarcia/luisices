import { generateKeyPairSync, createHash, createSign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiWorker from '../../cloudflare/api-worker/src/index.js';
import apiBetaWorker from '../../cloudflare/api-beta-worker/src/index.js';
import { canReadGalleryItemEdge, resetEdgeTokenCacheForTests } from '../../cloudflare/api-worker/src/edgePublicApi.js';
import { canReadGalleryItemEdge as canReadGalleryItemBetaEdge } from '../../cloudflare/api-beta-worker/src/edgePublicApi.js';
import { resetEdgeTokenCacheForTests as resetBetaEdgeTokenCacheForTests } from '../../cloudflare/api-beta-worker/src/edgePublicApi.js';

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

describe('autorização edge de mídia da galeria por tenant', () => {
  it('permite o funcionário vinculado ao dono e nega um funcionário de outro tenant', () => {
    const item = { userId: 'tenant-owner' };
    const linkedEmployee = {
      role: 'funcionario',
      active: true,
      createdBy: 'tenant-owner',
      permissions: { gallery: { view: true } },
    };
    const unrelatedEmployee = { ...linkedEmployee, createdBy: 'other-owner' };

    expect(canReadGalleryItemEdge('staff-1', linkedEmployee, item)).toBe(true);
    expect(canReadGalleryItemEdge('staff-2', unrelatedEmployee, item)).toBe(false);
    expect(canReadGalleryItemBetaEdge('staff-1', linkedEmployee, item)).toBe(true);
    expect(canReadGalleryItemBetaEdge('staff-2', unrelatedEmployee, item)).toBe(false);
  });
});

describe('Cloudflare Workers Fase 1 — Edge-native Public API', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetEdgeTokenCacheForTests();
    resetBetaEdgeTokenCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('responde GET e HEAD /api/health direto no Dev Worker sem chamar upstream', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const env = {
      ENVIRONMENT: 'dev',
      VERCEL_API_ROUTING_ENABLED: 'true',
      VERCEL_API_ROUTING_ORIGINS: 'https://dev.luisices.com.br',
    };
    const req = new Request('https://api.dev.luisices.com.br/api/health', {
      method: 'GET',
      headers: { Origin: 'https://dev.luisices.com.br' },
    });

    const res = await apiWorker.fetch(req, env, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.runtime).toBe('cloudflare-workers');
    expect(body.environment).toBe('dev');
    expect(mockFetch).not.toHaveBeenCalled();

    const headReq = new Request('https://api.dev.luisices.com.br/api/health', {
      method: 'HEAD',
      headers: { Origin: 'https://dev.luisices.com.br' },
    });
    const headRes = await apiWorker.fetch(headReq, env, {});
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');
  });

  it('responde GET /api/health direto no Beta Worker mesmo sem BETA_VERCEL_ORIGIN_SECRET', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/health', {
      method: 'GET',
      headers: { Origin: 'https://beta.luisices.com.br' },
    });
    const res = await apiBetaWorker.fetch(req, { ENVIRONMENT: 'dev' }, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.runtime).toBe('cloudflare-workers');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('serve /api/public-catalog-products via Firestore REST no Beta Worker quando Service Account está configurada', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const mockFetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-edge-123', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/documents/storeSettings/public')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/storeSettings/public',
          fields: {
            storePublished: { booleanValue: true },
            catalogBanner: { stringValue: 'https://cdn.luisices.com.br/banner.webp' },
            privateApiKey: { stringValue: 'must-not-leak' },
          },
        }), { status: 200 });
      }
      if (url.endsWith('/documents:runQuery')) {
        return new Response(JSON.stringify([
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/prod-1',
              fields: {
                name: { stringValue: 'Caderno Artesanal' },
                price: { doubleValue: 89.9 },
                category: { stringValue: 'Cadernos' },
                status: { stringValue: 'active' },
                leadTimeDays: { integerValue: '7' },
                imageUrl: { stringValue: 'https://old.example/cover.webp' },
                images: { arrayValue: { values: [
                  { mapValue: { fields: { id: { stringValue: 'edge-cover' }, url: { stringValue: 'https://cdn.luisices.com.br/cover.webp' }, storagePath: { stringValue: 'store/products/private-cover.webp' } } } },
                  { mapValue: { fields: { id: { stringValue: 'edge-detail' }, url: { stringValue: 'https://cdn.luisices.com.br/detail.webp' }, storagePath: { stringValue: 'store/products/private-detail.webp' } } } },
                  { mapValue: { fields: { id: { stringValue: 'edge-http' }, url: { stringValue: 'http://unsafe.example/image.webp' }, storagePath: { nullValue: null } } } },
                ] } },
              },
            },
          },
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/prod-hidden',
              fields: {
                name: { stringValue: 'Oculto' },
                price: { doubleValue: 10 },
                active: { booleanValue: false },
              },
            },
          },
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/legacy-http',
              fields: {
                name: { stringValue: 'Capa HTTP antiga' },
                price: { doubleValue: 10 },
                status: { stringValue: 'active' },
                imageUrl: { stringValue: 'http://unsafe.example/old.jpg' },
              },
            },
          },
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/empty-gallery',
              fields: {
                name: { stringValue: 'Galeria removida' },
                price: { doubleValue: 10 },
                status: { stringValue: 'active' },
                photoUrl: { stringValue: 'https://cdn.luisices.com.br/removed.webp' },
                galleryRevision: { integerValue: '2' },
                images: { arrayValue: { values: [] } },
              },
            },
          },
        ]), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.beta.luisices.com.br' },
    });
    const res = await apiBetaWorker.fetch(req, {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    }, {});

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    expect(res.headers.get('X-Edge-Cache')).toBe('MISS');
    expect(res.headers.get('Cache-Control')).toContain('max-age=60');
    const body = await res.json();
    expect(body.products).toHaveLength(3);
    expect(body.products[0]).toMatchObject({
      id: 'prod-1',
      name: 'Caderno Artesanal',
      price: 89.9,
      category: 'Cadernos',
      leadTimeDays: 7,
      status: 'active',
      imageUrl: 'https://cdn.luisices.com.br/cover.webp',
      images: [
        { id: 'edge-cover', url: 'https://cdn.luisices.com.br/cover.webp' },
        { id: 'edge-detail', url: 'https://cdn.luisices.com.br/detail.webp' },
      ],
    });
    expect(body.products[1]).toMatchObject({ id: 'legacy-http', imageUrl: '', images: [] });
    expect(body.products[2]).toMatchObject({ id: 'empty-gallery', imageUrl: '', images: [] });
    expect(JSON.stringify(body.products)).not.toContain('storagePath');
    expect(JSON.stringify(body.products)).not.toContain('private-');
    expect(body.storefrontSettings).toMatchObject({
      storePublished: true,
      catalogBanner: 'https://cdn.luisices.com.br/banner.webp',
    });
    expect(body.storefrontSettings).not.toHaveProperty('privateApiKey');

    const devResponse = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.dev.luisices.com.br' },
    }), {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    }, {});
    expect(devResponse.status).toBe(200);
    const devBody = await devResponse.json();
    expect(devBody.products[0].images).toEqual(body.products[0].images);
  });

  it('faz fallback transparente ao upstream Vercel para /api/public-catalog-products sem Service Account', async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ products: [{ id: 'from-vercel' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.beta.luisices.com.br' },
    });
    const res = await apiBetaWorker.fetch(req, {
      ENVIRONMENT: 'dev',
      BETA_VERCEL_ORIGIN_SECRET: 'beta-secret',
    }, {});

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBeNull();
    const calledUrl = mockFetch.mock.calls[0][0];
    expect(String(calledUrl)).toBe('https://beta.luisices.com.br/api/public-catalog-products');
  });

  it('rejeita token inválido em /api/public-order-tracking direto na Edge sem consultar Firestore', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/public-order-tracking?token=curto', {
      method: 'GET',
      headers: { Origin: 'https://beta.luisices.com.br' },
    });
    const res = await apiBetaWorker.fetch(req, { ENVIRONMENT: 'dev' }, {});
    expect(res.status).toBe(404);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('consulta /api/public-order-tracking via Firestore REST na Edge sem expor dados financeiros', async () => {
    const token = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2';
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');

    const mockFetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-edge-track', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/documents:runQuery')) {
        return new Response(JSON.stringify([
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/orders/ord-1',
              fields: {
                publicTrackingHash: { stringValue: tokenHash },
                publicTrackingExpiresAt: { stringValue: '2099-01-01T00:00:00.000Z' },
                isArchived: { booleanValue: false },
                orderNumber: { stringValue: '2501' },
                status: { stringValue: 'in-progress' },
                productName: { stringValue: 'Planner Personalizado' },
                quantity: { integerValue: '2' },
                price: { doubleValue: 199.9 },
                customerPhone: { stringValue: '11999999999' },
                userId: { stringValue: 'owner-1' },
              },
            },
          },
        ]), { status: 200 });
      }
      if (url.endsWith('/documents/users/owner-1/settings/profile')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/users/owner-1/settings/profile',
          fields: {
            businessName: { stringValue: 'Luisices Ateliê' },
            catalogWhatsappPhone: { stringValue: '11988887777' },
          },
        }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request(`https://api.beta.luisices.com.br/api/public-order-tracking?token=${token}`, {
      method: 'GET',
      headers: { Origin: 'https://beta.luisices.com.br' },
    });
    const res = await apiBetaWorker.fetch(req, {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    }, {});

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    const body = await res.json();
    expect(body).toMatchObject({
      orderNumber: '2501',
      status: 'in-progress',
      productName: 'Planner Personalizado',
      quantity: 2,
      trackingTemplate: {
        brandName: 'Luisices Ateliê',
        whatsapp: '11988887777',
      },
    });
    expect(body.price).toBeUndefined();
    expect(body.customerPhone).toBeUndefined();
  });

  it('rejeita /api/gallery-media sem Authorization direto na Edge (401)', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/gallery-media?itemId=img-1', {
      method: 'GET',
      headers: { Origin: 'https://beta.luisices.com.br' },
    });
    const res = await apiBetaWorker.fetch(req, {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    }, {});

    expect(res.status).toBe(401);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('autentica Firebase ID Token via JWKS e faz stream de /api/gallery-media direto do Storage na Edge', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const idTokenKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = idTokenKeys.publicKey.export({ format: 'jwk' });
    const kid = 'edge-test-kid-1';
    const nowSec = Math.floor(Date.now() / 1000);
    const encodeSeg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const signingInput = `${encodeSeg({ alg: 'RS256', typ: 'JWT', kid })}.${encodeSeg({
      aud: 'luisices-dev',
      iss: 'https://securetoken.google.com/luisices-dev',
      sub: 'user-gallery-1',
      auth_time: nowSec - 60,
      iat: nowSec - 60,
      exp: nowSec + 3600,
    })}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    const idToken = `${signingInput}.${signer.sign(idTokenKeys.privateKey).toString('base64url')}`;

    const mockFetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com' && parsed.pathname.endsWith('/securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] }), {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=300' },
        });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-edge-gallery', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.hostname === 'identitytoolkit.googleapis.com' && parsed.pathname.endsWith('/accounts:lookup')) {
        return new Response(JSON.stringify({
          users: [{ localId: 'user-gallery-1', disabled: false, validSince: String(nowSec - 120) }],
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/userProfiles/user-gallery-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/userProfiles/user-gallery-1',
          fields: { active: { booleanValue: true }, role: { stringValue: 'admin' } },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/gallery/img-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/gallery/img-1',
          fields: {
            userId: { stringValue: 'user-gallery-1' },
            imagePath: { stringValue: 'users/user-gallery-1/gallery/foto.webp' },
          },
        }), { status: 200 });
      }
      if (parsed.hostname === 'storage.googleapis.com' && parsed.pathname.startsWith('/storage/v1/b/') && parsed.searchParams.get('alt') !== 'media') {
        return new Response(JSON.stringify({ contentType: 'image/webp', size: '11' }), { status: 200 });
      }
      if (parsed.hostname === 'storage.googleapis.com' && parsed.pathname.startsWith('/storage/v1/b/') && parsed.searchParams.get('alt') === 'media') {
        return new Response('webp-binary', { status: 200, headers: { 'Content-Type': 'image/webp' } });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/gallery-media?itemId=img-1', {
      method: 'GET',
      headers: {
        Origin: 'https://beta.luisices.com.br',
        Authorization: `Bearer ${idToken}`,
      },
    });
    const res = await apiBetaWorker.fetch(req, {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    }, {});

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    expect(res.headers.get('Content-Type')).toBe('image/webp');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.text()).toBe('webp-binary');
  });

  it('rejeita /api/gallery-media com 401 quando sessão foi revogada (validSince > auth_time ou passwordChangedAt)', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const idTokenKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = idTokenKeys.publicKey.export({ format: 'jwk' });
    const kid = 'edge-test-kid-revoked';
    const nowSec = Math.floor(Date.now() / 1000);
    const encodeSeg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const signingInput = `${encodeSeg({ alg: 'RS256', typ: 'JWT', kid })}.${encodeSeg({
      aud: 'luisices-dev',
      iss: 'https://securetoken.google.com/luisices-dev',
      sub: 'user-revoked-1',
      auth_time: nowSec - 600,
      iat: nowSec - 600,
      exp: nowSec + 3600,
    })}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    const idToken = `${signingInput}.${signer.sign(idTokenKeys.privateKey).toString('base64url')}`;

    const mockFetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      const parsed = new URL(url);
      if (parsed.hostname === 'www.googleapis.com' && parsed.pathname.endsWith('/securetoken@system.gserviceaccount.com')) {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] }), { status: 200 });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-edge-revoked', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.hostname === 'identitytoolkit.googleapis.com' && parsed.pathname.endsWith('/accounts:lookup')) {
        return new Response(JSON.stringify({
          users: [{ localId: 'user-revoked-1', disabled: false, validSince: String(nowSec - 60) }],
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/userProfiles/user-revoked-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/userProfiles/user-revoked-1',
          fields: { active: { booleanValue: true }, role: { stringValue: 'admin' } },
        }), { status: 200 });
      }
      if (parsed.pathname.endsWith('/documents/gallery/img-1')) {
        return new Response(JSON.stringify({
          name: 'projects/luisices-dev/databases/(default)/documents/gallery/img-1',
          fields: { userId: { stringValue: 'user-revoked-1' }, imagePath: { stringValue: 'users/user-revoked-1/gallery/foto.webp' } },
        }), { status: 200 });
      }
      throw new Error(`Storage should not be called for revoked session: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const req = new Request('https://api.beta.luisices.com.br/api/gallery-media?itemId=img-1', {
      method: 'GET',
      headers: {
        Origin: 'https://beta.luisices.com.br',
        Authorization: `Bearer ${idToken}`,
      },
    });
    const res = await apiBetaWorker.fetch(req, {
      ENVIRONMENT: 'dev',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    }, {});

    expect(res.status).toBe(401);
    expect(res.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
  });

  it('atende /api/health e /api/public-catalog-products na borda em Produção (api.luisices.com.br) e retorna 503 sem Service Account', async () => {
    const healthRes = await apiWorker.fetch(new Request('https://api.luisices.com.br/api/health', {
      method: 'GET',
      headers: { Origin: 'https://luisices.com.br' },
    }), { ENVIRONMENT: 'production' }, {});

    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await healthRes.json()).toMatchObject({ ok: true, runtime: 'cloudflare-workers' });

    const noSaRes = await apiWorker.fetch(new Request('https://api.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.luisices.com.br' },
    }), { ENVIRONMENT: 'production' }, {});
    expect(noSaRes.status).toBe(503);

    const prodSaJson = createEphemeralServiceAccountJson('papelaria-dashboard');

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-prod', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('papelaria-dashboard/databases/(default)/documents/storeSettings/public')) {
        return new Response(JSON.stringify({ fields: { storeActive: { booleanValue: true } } }), { status: 200 });
      }
      if (url.includes('papelaria-dashboard/databases/(default)/documents:runQuery')) {
        return new Response(JSON.stringify([
          {
            document: {
              name: 'projects/papelaria-dashboard/databases/(default)/documents/storeProducts/prod-1',
              createTime: '2026-12-01T10:00:00Z',
              fields: {
                name: { stringValue: 'Caderno Prod' },
                price: { doubleValue: 49.9 },
                status: { stringValue: 'active' },
                order: { integerValue: '1' },
              },
            },
          },
        ]), { status: 200 });
      }
      throw new Error(`Unexpected upstream call: ${url}`);
    }));

    const catalogRes = await apiWorker.fetch(new Request('https://api.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.luisices.com.br' },
    }), {
      ENVIRONMENT: 'production',
      FIREBASE_SERVICE_ACCOUNT_JSON: prodSaJson,
    }, {});

    expect(catalogRes.status).toBe(200);
    expect(catalogRes.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
    const body = await catalogRes.json();
    expect(body.products).toHaveLength(1);
    expect(body.products[0]).toMatchObject({ id: 'prod-1', name: 'Caderno Prod', price: 49.9 });
  });

  it('isola cache da borda por endpoint sem Vary e reaplica Origin CORS e HEAD em Dev e Beta', async () => {
    const cacheStore = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (key: Request | string) => {
          const k = typeof key === 'string' ? key : key.url;
          const stored = cacheStore.get(k);
          return stored ? stored.clone() : undefined;
        }),
        put: vi.fn(async (key: Request | string, value: Response) => {
          const k = typeof key === 'string' ? key : key.url;
          cacheStore.set(k, value.clone());
        }),
      },
    });

    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    let runQueryCount = 0;
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-cache-test', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/documents/storeSettings/public')) {
        return new Response(JSON.stringify({ fields: { storePublished: { booleanValue: true } } }), { status: 200 });
      }
      if (url.endsWith('/documents:runQuery')) {
        runQueryCount += 1;
        return new Response(JSON.stringify([
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/p-cache',
              fields: {
                name: { stringValue: 'Caderno Cache' },
                price: { doubleValue: 55 },
                status: { stringValue: 'active' },
              },
            },
          },
        ]), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const devEnv = {
      ENVIRONMENT: 'dev',
      VERCEL_API_ROUTING_ENABLED: 'true',
      VERCEL_API_ROUTING_ORIGINS: 'https://loja.dev.luisices.com.br,https://dev.luisices.com.br',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    };
    const betaEnv = { ENVIRONMENT: 'dev', FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson };
    const ctx = { waitUntil: vi.fn((promise: Promise<unknown>) => promise) };

    const devMiss = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.dev.luisices.com.br' },
    }), devEnv, ctx);
    expect(devMiss.status).toBe(200);
    expect(devMiss.headers.get('X-Edge-Cache')).toBe('MISS');
    expect(devMiss.headers.get('Access-Control-Allow-Origin')).toBe('https://loja.dev.luisices.com.br');
    expect(runQueryCount).toBe(1);

    const cachedDevEntry = cacheStore.get('https://api.dev.luisices.com.br/api/public-catalog-products');
    expect(cachedDevEntry).toBeDefined();
    expect(cachedDevEntry?.headers.get('Vary')).toBeNull();
    expect(cachedDevEntry?.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const devHitDifferentOrigin = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://dev.luisices.com.br' },
    }), devEnv, ctx);
    expect(devHitDifferentOrigin.status).toBe(200);
    expect(devHitDifferentOrigin.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(devHitDifferentOrigin.headers.get('Access-Control-Allow-Origin')).toBe('https://dev.luisices.com.br');
    expect(runQueryCount).toBe(1);

    const betaMiss = await apiBetaWorker.fetch(new Request('https://api.beta.luisices.com.br/api/public-catalog-products', {
      method: 'GET',
      headers: { Origin: 'https://loja.beta.luisices.com.br' },
    }), betaEnv, ctx);
    expect(betaMiss.status).toBe(200);
    expect(betaMiss.headers.get('X-Edge-Cache')).toBe('MISS');
    expect(betaMiss.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(runQueryCount).toBe(2);

    const betaHeadHit = await apiBetaWorker.fetch(new Request('https://api.beta.luisices.com.br/api/public-catalog-products', {
      method: 'HEAD',
      headers: { Origin: 'https://beta.luisices.com.br' },
    }), betaEnv, ctx);
    expect(betaHeadHit.status).toBe(200);
    expect(betaHeadHit.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(await betaHeadHit.text()).toBe('');
    expect(runQueryCount).toBe(2);
  });

  it('usa chave de cache versionada ?v=<catalogVersion>, expõe catalogVersion no payload, evita leitura dupla e degrada sem erro', async () => {
    const serviceAccountJson = createEphemeralServiceAccountJson('luisices-dev');
    const cacheStore = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (req: Request) => cacheStore.get(req.url)?.clone()),
        put: vi.fn(async (req: Request, res: Response) => { cacheStore.set(req.url, res.clone()); }),
      },
    });

    let currentVersion = 100;
    let currentStatus = 'active';
    let settingsReadCount = 0;
    let runQueryCount = 0;
    let failSettings = false;

    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok-v-test', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/documents/storeSettings/public')) {
        settingsReadCount += 1;
        if (failSettings) throw new Error('Firestore settings unavailable');
        return new Response(JSON.stringify({
          fields: {
            storePublished: { booleanValue: true },
            catalogVersion: { integerValue: String(currentVersion) },
          },
        }), { status: 200 });
      }
      if (url.endsWith('/documents:runQuery')) {
        runQueryCount += 1;
        return new Response(JSON.stringify([
          {
            document: {
              name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/p-v',
              fields: {
                name: { stringValue: 'Caixa Versionada' },
                price: { doubleValue: 40 },
                status: { stringValue: currentStatus },
              },
            },
          },
        ]), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }));

    const env = {
      ENVIRONMENT: 'dev',
      VERCEL_API_ROUTING_ENABLED: 'true',
      VERCEL_API_ROUTING_ORIGINS: 'https://dev.luisices.com.br',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    };
    const ctx = { waitUntil: vi.fn((promise: Promise<unknown>) => promise) };
    const makeReq = (method = 'GET') => new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
      method,
      headers: { Origin: 'https://dev.luisices.com.br' },
    });

    // 1. MISS na versão 100 — apenas 1 leitura de settings e 1 runQuery
    const res1 = await apiWorker.fetch(makeReq(), env, ctx);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('X-Edge-Cache')).toBe('MISS');
    expect(res1.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=60, stale-while-revalidate=120');
    const body1 = await res1.json();
    expect(body1.catalogVersion).toBe(100);
    expect(body1.storefrontSettings).not.toHaveProperty('catalogVersion');
    expect(body1.products[0].status).toBe('active');
    expect(settingsReadCount).toBe(1);
    expect(runQueryCount).toBe(1);
    expect(cacheStore.has('https://api.dev.luisices.com.br/api/public-catalog-products?v=100')).toBe(true);

    // 2. Mesma versão 100 -> HIT (sem segunda runQuery)
    const res2 = await apiWorker.fetch(makeReq(), env, ctx);
    expect(res2.status).toBe(200);
    expect(res2.headers.get('X-Edge-Cache')).toBe('HIT');
    expect((await res2.json()).catalogVersion).toBe(100);
    expect(settingsReadCount).toBe(2);
    expect(runQueryCount).toBe(1);

    // 3. HEAD sobre entrada versionada -> HIT sem corpo
    const headHit = await apiWorker.fetch(makeReq('HEAD'), env, ctx);
    expect(headHit.status).toBe(200);
    expect(headHit.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(await headHit.text()).toBe('');
    expect(runQueryCount).toBe(1);

    // 4. Versão sobe para 101 -> MISS imediato com status novo (sem esperar TTL)
    currentVersion = 101;
    currentStatus = 'paused';
    const res3 = await apiWorker.fetch(makeReq(), env, ctx);
    expect(res3.status).toBe(200);
    expect(res3.headers.get('X-Edge-Cache')).toBe('MISS');
    const body3 = await res3.json();
    expect(body3.catalogVersion).toBe(101);
    expect(body3.products[0].status).toBe('paused');
    expect(settingsReadCount).toBe(4);
    expect(runQueryCount).toBe(2);
    expect(cacheStore.has('https://api.dev.luisices.com.br/api/public-catalog-products?v=101')).toBe(true);

    // 5. Falha na leitura de settings degrada para chave fixa em cache sem erro 500
    cacheStore.set(
      'https://api.dev.luisices.com.br/api/public-catalog-products',
      new Response(JSON.stringify({ products: [{ id: 'fallback' }], storefrontSettings: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    failSettings = true;
    const degraded = await apiWorker.fetch(makeReq(), env, ctx);
    expect(degraded.status).toBe(200);
    expect(degraded.headers.get('X-Edge-Cache')).toBe('HIT');
    expect((await degraded.json()).products[0].id).toBe('fallback');
  });
});
