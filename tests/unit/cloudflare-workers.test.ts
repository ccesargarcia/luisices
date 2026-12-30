import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import cdnWorker from '../../cloudflare/cdn-worker/src/index.js';
import apiWorker from '../../cloudflare/api-worker/src/index.js';
import { RULE_EXPRESSION } from '../../scripts/ensure-mcp-cache-bypass.mjs';

describe('Cloudflare Workers: Validação e Testes Unitários de Borda', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('CDN Worker (Firebase Storage Edge Caching)', () => {
    it('deve responder OPTIONS preflight com status 204 e cabeçalhos CORS', async () => {
      const request = new Request('https://cdn.luisices.com.br/users/123/avatar/foto.webp', {
        method: 'OPTIONS',
      });
      const response = await cdnWorker.fetch(request, {}, {});

      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(response.headers.get('Access-Control-Allow-Methods')).toContain('GET');
    });

    it('deve responder 200 no healthcheck da raiz', async () => {
      const request = new Request('https://cdn.luisices.com.br/', { method: 'GET' });
      const response = await cdnWorker.fetch(request, {}, {});

      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain('CDN Storage Luisices Online');
    });

    it('deve rejeitar métodos HTTP não suportados (ex: POST) com status 405', async () => {
      const request = new Request('https://cdn.luisices.com.br/file.webp', { method: 'POST' });
      const response = await cdnWorker.fetch(request, {}, {});

      expect(response.status).toBe(405);
    });

    it('deve atender HEAD buscando a imagem como GET e retornando sem corpo', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('image-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://cdn-dev.luisices.com.br/users/u1/avatar/avatar.webp', {
        method: 'HEAD',
      });
      const response = await cdnWorker.fetch(request, { ENVIRONMENT: 'dev' }, {});

      expect(response.status).toBe(200);
      expect(mockFetch.mock.calls[0][1].method).toBe('GET');
      expect(response.headers.get('Content-Type')).toBe('image/webp');
      expect(await response.text()).toBe('');
    });

    it('deve buscar arquivo na origem adicionando alt=media e retornando cabeçalhos de cache de produção', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('image-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://cdn.luisices.com.br/users/123/avatar/avatar.webp', {
        method: 'GET',
      });
      const env = {
        ENVIRONMENT: 'production',
        FIREBASE_BUCKET: 'papelaria-dashboard.firebasestorage.app',
      };

      const response = await cdnWorker.fetch(request, env, {});

      expect(response.status).toBe(200);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(response.headers.get('Cache-Control')).toContain('max-age=31536000');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const calledUrl = mockFetch.mock.calls[0][0];
      expect(calledUrl).toContain('papelaria-dashboard.firebasestorage.app');
      expect(calledUrl).toContain('alt=media');
    });

    it('deve encaminhar caminho do avatar codificado e preservar o token de download', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('avatar-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request(
        'https://cdn.luisices.com.br/users/user-123/avatar/avatar_123.webp?alt=media&token=download-token'
      );
      const response = await cdnWorker.fetch(
        request,
        { ENVIRONMENT: 'production', FIREBASE_BUCKET: 'papelaria-dashboard.firebasestorage.app' },
        {}
      );

      expect(response.status).toBe(200);
      const originUrl = new URL(mockFetch.mock.calls[0][0]);
      expect(originUrl.pathname).toBe(
        '/v0/b/papelaria-dashboard.firebasestorage.app/o/users%2Fuser-123%2Favatar%2Favatar_123.webp'
      );
      expect(originUrl.searchParams.get('alt')).toBe('media');
      expect(originUrl.searchParams.get('token')).toBe('download-token');
    });

    it('deve priorizar o bucket de desenvolvimento no domínio cdn-dev mesmo com vars de produção', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('avatar-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://cdn-dev.luisices.com.br/users/u1/logo/logo_123.webp');
      const response = await cdnWorker.fetch(
        request,
        {
          ENVIRONMENT: 'production',
          FIREBASE_BUCKET: 'papelaria-dashboard.firebasestorage.app',
          FIREBASE_FALLBACK_BUCKET: 'papelaria-dashboard.appspot.com',
          CACHE_TTL: '31536000',
        },
        {}
      );

      expect(response.status).toBe(200);
      expect(new URL(mockFetch.mock.calls[0][0]).hostname).toBe('firebasestorage.googleapis.com');
      expect(mockFetch.mock.calls[0][0]).toContain('luisices-dev.firebasestorage.app');
      expect(mockFetch.mock.calls[0][1].cf.cacheTtl).toBe(300);
      expect(response.headers.get('Cache-Control')).toContain('max-age=300');
    });

    it('deve manter bucket e TTL de produção no domínio cdn mesmo com vars de desenvolvimento', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('image-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://cdn.luisices.com.br/users/u1/avatar/avatar_123.webp');
      const response = await cdnWorker.fetch(
        request,
        {
          ENVIRONMENT: 'dev',
          FIREBASE_BUCKET: 'luisices-dev.firebasestorage.app',
          FIREBASE_FALLBACK_BUCKET: 'luisices-dev.appspot.com',
          CACHE_TTL: '300',
        },
        {}
      );

      expect(response.status).toBe(200);
      expect(mockFetch.mock.calls[0][0]).toContain('papelaria-dashboard.firebasestorage.app');
      expect(mockFetch.mock.calls[0][1].cf.cacheTtl).toBe(31536000);
      expect(response.headers.get('Cache-Control')).toContain('max-age=31536000');
    });

    it('deve executar failover para o bucket alternativo caso o primário retorne 404', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
        .mockResolvedValueOnce(
          new Response('fallback-bytes', {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          })
        );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://cdn.luisices.com.br/products/foto.png', {
        method: 'GET',
      });
      const env = {
        ENVIRONMENT: 'production',
        FIREBASE_BUCKET: 'papelaria-dashboard.firebasestorage.app',
        FIREBASE_FALLBACK_BUCKET: 'papelaria-dashboard.appspot.com',
      };

      const response = await cdnWorker.fetch(request, env, {});

      expect(response.status).toBe(200);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[0][0]).toContain('papelaria-dashboard.firebasestorage.app');
      expect(mockFetch.mock.calls[1][0]).toContain('papelaria-dashboard.appspot.com');
      expect(response.headers.get('X-CDN-Origin-Bucket')).toBe('papelaria-dashboard.appspot.com');
    });
  });

  describe('API Gateway Worker (Reverse Proxy com Injeção de Origem)', () => {
    it('deve responder OPTIONS preflight com status 204 e cabeçalhos autorizados', async () => {
      const request = new Request('https://api.luisices.com.br/aiAgentChat', {
        method: 'OPTIONS',
      });
      const response = await apiWorker.fetch(request, {}, {});

      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    });

    it('deve responder 200 no healthcheck da raiz', async () => {
      const request = new Request('https://api.luisices.com.br/', { method: 'GET' });
      const response = await apiWorker.fetch(request, {}, {});

      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain('Luisices API Gateway Online');
    });

    it('deve injetar cabeçalho x-origin-secret e encaminhar requisição para o backend Cloud Functions', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ result: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://api.luisices.com.br/aiAgentChat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '200.100.50.25',
        },
        body: JSON.stringify({ message: 'Olá Copiloto' }),
      });

      const env = {
        ENVIRONMENT: 'production',
        BACKEND_ORIGIN: 'https://us-central1-papelaria-dashboard.cloudfunctions.net',
        ORIGIN_SECRET: 'super-secret-token-12345',
      };

      const response = await apiWorker.fetch(request, env, {});

      expect(response.status).toBe(200);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      const [targetUrl, options] = mockFetch.mock.calls[0];
      expect(targetUrl).toBe('https://us-central1-papelaria-dashboard.cloudfunctions.net/aiAgentChat');
      expect(options.method).toBe('POST');

      // Verifica headers injetados
      const headers = options.headers as Headers;
      expect(headers.get('x-origin-secret')).toBe('super-secret-token-12345');
      expect(headers.get('x-cf-origin-token')).toBe('super-secret-token-12345');
      expect(headers.get('x-luisices-mcp-origin')).toBeNull();
      expect(headers.get('x-forwarded-for')).toBe('200.100.50.25');
      expect(headers.get('x-forwarded-proto')).toBe('https');
    });

    it('remove a identidade OAuth interna enviada pelo cliente antes de encaminhar para GCP Dev no rollback', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'online' }), { status: 200 }));
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/.well-known/oauth-authorization-server', {
        headers: {
          Origin: 'https://dev.luisices.com.br',
          'x-luisices-mcp-origin': 'https://api.beta.luisices.com.br',
        },
      });

      await apiWorker.fetch(request, {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'false',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'trusted-dev-worker-secret',
      }, {});

      const [, options] = mockFetch.mock.calls[0];
      expect((options.headers as Headers).get('x-luisices-mcp-origin')).toBeNull();
      expect((options.headers as Headers).get('x-origin-secret')).toBe('trusted-dev-worker-secret');
      expect(mockFetch.mock.calls[0][0]).toBe('https://us-central1-luisices-dev.cloudfunctions.net/chatGptToolsEndpoint/.well-known/oauth-authorization-server');
    });

    it('encaminha descoberta MCP sem Origin à Vercel Dev, remove hint forjado e aplica limite por IP anônimo', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ issuer: 'https://api.dev.luisices.com.br' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      const limit = vi.fn().mockResolvedValue({ success: true });
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/.well-known/oauth-authorization-server', {
        headers: {
          'cf-connecting-ip': '203.0.113.40',
          'x-luisices-mcp-origin': 'https://api.beta.luisices.com.br',
        },
      });

      const response = await apiWorker.fetch(request, {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app,https://dev.luisices.com.br',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        VERCEL_MCP_LIMITER: { limit },
        ORIGIN_SECRET: 'trusted-dev-worker-secret',
      }, {});

      expect(response.status).toBe(200);
      expect(limit).toHaveBeenCalledWith({ key: 'mcp:dev:ip:203.0.113.40' });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0].toString()).toBe('https://luisices-dev.vercel.app/.well-known/oauth-authorization-server');
      const forwardedHeaders = mockFetch.mock.calls[0][1].headers as Headers;
      expect(forwardedHeaders.get('x-vercel-edge-secret')).toBe('trusted-dev-worker-secret');
      expect(forwardedHeaders.get('x-luisices-mcp-origin')).toBeNull();
    });

    it('usa hash SHA-256 do Authorization no rate limiter de POST /mcp sem Origin na Vercel Dev', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      const limit = vi.fn().mockResolvedValue({ success: true });
      vi.stubGlobal('fetch', mockFetch);

      const authHeader = 'Bearer secret-mcp-token';
      const expectedFingerprint = createHash('sha256').update(authHeader).digest('hex');

      const response = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/mcp', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
          'cf-connecting-ip': '203.0.113.99',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
      }), {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app,https://dev.luisices.com.br',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        VERCEL_MCP_LIMITER: { limit },
        ORIGIN_SECRET: 'trusted-dev-worker-secret',
      }, {});

      expect(response.status).toBe(200);
      expect(limit).toHaveBeenCalledWith({ key: `mcp:dev:credential:${expectedFingerprint}` });
      expect(limit.mock.calls[0][0].key).not.toContain('secret-mcp-token');
      expect(mockFetch.mock.calls[0][0].toString()).toBe('https://luisices-dev.vercel.app/mcp');
    });

    it('permite ChatGPT no MCP Dev, rejeita outras origens e falha fechado sem VERCEL_MCP_LIMITER', async () => {
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);

      const chatGptPreflight = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/mcp', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://chatgpt.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization,content-type,mcp-protocol-version',
        },
      }), {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_MCP_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
      }, {});
      expect(chatGptPreflight.status).toBe(204);
      expect(chatGptPreflight.headers.get('Access-Control-Allow-Origin')).toBe('https://chatgpt.com');

      const forbiddenRes = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/.well-known/oauth-protected-resource', {
        headers: { Origin: 'https://evil.example' },
      }), {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        VERCEL_MCP_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
        ORIGIN_SECRET: 'trusted-dev-worker-secret',
      }, {});
      expect(forbiddenRes.status).toBe(403);
      expect(await forbiddenRes.json()).toMatchObject({ error: { code: 'origin-not-allowed' } });

      const noLimiterRes = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/openapi.json'), {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'trusted-dev-worker-secret',
      }, {});
      expect(noLimiterRes.status).toBe(503);
      expect(await noLimiterRes.json()).toMatchObject({ error: { code: 'unavailable' } });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('mantém /api/* na Vercel enquanto VERCEL_MCP_ROUTING_ENABLED=false devolve MCP ao GCP Dev', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      vi.stubGlobal('fetch', mockFetch);
      const env = {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_MCP_ROUTING_ENABLED: 'false',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app,https://dev.luisices.com.br',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        VERCEL_MCP_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
        ORIGIN_SECRET: 'trusted-dev-worker-secret',
      };

      await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/.well-known/oauth-authorization-server'), env, {});
      expect(mockFetch.mock.calls[0][0]).toBe('https://us-central1-luisices-dev.cloudfunctions.net/chatGptToolsEndpoint/.well-known/oauth-authorization-server');

      await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
        headers: { Origin: 'https://dev.luisices.com.br' },
      }), env, {});
      expect(mockFetch.mock.calls[1][0].toString()).toBe('https://luisices-dev.vercel.app/api/public-catalog-products');
    });

    it('encaminha APIs Vercel somente quando a origem é o host isolado luisices-dev.vercel.app', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/api/users-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices-dev.vercel.app',
          'Content-Type': 'application/json',
          Authorization: 'Bearer firebase-id-token',
        },
        body: JSON.stringify({}),
      });
      const response = await apiWorker.fetch(request, {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      }, {});

      expect(response.status).toBe(200);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0].toString()).toBe('https://luisices-dev.vercel.app/api/users-admin');
      expect((mockFetch.mock.calls[0][1].headers as Headers).get('x-vercel-edge-secret')).toBe('origin-secret');
      expect((mockFetch.mock.calls[0][1].headers as Headers).get('Authorization')).toBe('Bearer firebase-id-token');
    });

    it('mantém dev.luisices.com.br no caminho de fallback GCP durante o canário Vercel', async () => {
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/api/users-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://dev.luisices.com.br',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      const response = await apiWorker.fetch(request, {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      }, {});

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'vercel-disabled' } });
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://dev.luisices.com.br');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('não encaminha para Vercel chamadas admin sem Origin, preservando o fallback GCP', async () => {
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/api/users-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const response = await apiWorker.fetch(request, {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      }, {});

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'vercel-disabled' } });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('serve /api/public-catalog-products sem Origin direto na Edge Dev para Workers SSR', async () => {
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      const saJson = JSON.stringify({
        project_id: 'luisices-dev',
        client_email: 'edge-dev@luisices-dev.iam.gserviceaccount.com',
        private_key: privateKey,
      });

      const mockFetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(JSON.stringify({ access_token: 'tok-dev-ssr', expires_in: 3600 }), { status: 200 });
        }
        if (url.endsWith('/documents/storeSettings/public')) {
          return new Response(JSON.stringify({
            fields: {
              storePublished: { booleanValue: true },
              catalogBanner: { stringValue: 'https://cdn-dev.luisices.com.br/store/catalog-banner/dev.webp' },
            },
          }), { status: 200 });
        }
        if (url.endsWith('/documents:runQuery')) {
          return new Response(JSON.stringify([
            {
              document: {
                name: 'projects/luisices-dev/databases/(default)/documents/storeProducts/dev-prod-1',
                fields: {
                  name: { stringValue: 'Agenda Dev' },
                  price: { doubleValue: 75 },
                  status: { stringValue: 'active' },
                },
              },
            },
          ]), { status: 200 });
        }
        throw new Error(`Unexpected upstream call: ${url}`);
      });
      vi.stubGlobal('fetch', mockFetch);

      const response = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
        method: 'GET',
      }), {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
      }, {});

      expect(response.status).toBe(200);
      expect(response.headers.get('X-Edge-Handler')).toBe('cloudflare-worker');
      expect(response.headers.get('Cache-Control')).toContain('max-age=60');
      const body = await response.json();
      expect(body.products).toHaveLength(1);
      expect(body.products[0]).toMatchObject({ id: 'dev-prod-1', name: 'Agenda Dev' });
    });

    it('mantém rule expression de cache bypass liberando vitrine/rastreio públicos e bloqueando MCP/OAuth/galeria', () => {
      expect(RULE_EXPRESSION).toContain('not http.request.uri.path in');
      expect(RULE_EXPRESSION).toContain('"/api/public-catalog-products"');
      expect(RULE_EXPRESSION).toContain('"/api/public-order-tracking"');
      expect(RULE_EXPRESSION).not.toContain('"/mcp"');
      expect(RULE_EXPRESSION).not.toContain('"/oauth/"');
      expect(RULE_EXPRESSION).not.toContain('"/api/gallery-media"');
    });

    it('rejeita origem parecida, mas não idêntica, ao alias Vercel permitido', async () => {
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/api/users-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://luisices-dev.vercel.app.attacker.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      const response = await apiWorker.fetch(request, {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      }, {});

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'origin-not-allowed' } });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('encaminha APIs Vercel para dev.luisices.com.br quando configurado em VERCEL_API_ROUTING_ORIGINS e bloqueia origem externa', async () => {
      const mockFetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      vi.stubGlobal('fetch', mockFetch);
      const env = {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app,https://dev.luisices.com.br,https://loja.dev.luisices.com.br,https://catalogo.dev.luisices.com.br,https://lojinha.dev.luisices.com.br',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      };

      const devResponse = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/users-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://dev.luisices.com.br',
          'Content-Type': 'application/json',
          Authorization: 'Bearer firebase-id-token',
        },
        body: JSON.stringify({}),
      }), env, {});

      expect(devResponse.status).toBe(200);
      expect(devResponse.headers.get('Access-Control-Allow-Origin')).toBe('https://dev.luisices.com.br');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0].toString()).toBe('https://luisices-dev.vercel.app/api/users-admin');
      expect((mockFetch.mock.calls[0][1].headers as Headers).get('x-vercel-edge-secret')).toBe('origin-secret');

      for (const [index, storeOrigin] of ['https://catalogo.dev.luisices.com.br', 'https://lojinha.dev.luisices.com.br'].entries()) {
        const storeResponse = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-products', {
          method: 'GET',
          headers: {
            Origin: storeOrigin,
          },
        }), env, {});

        expect(storeResponse.status).toBe(200);
        expect(storeResponse.headers.get('Access-Control-Allow-Origin')).toBe(storeOrigin);
        expect(mockFetch.mock.calls[index + 1][0].toString()).toBe('https://luisices-dev.vercel.app/api/public-catalog-products');
        expect((mockFetch.mock.calls[index + 1][1].headers as Headers).get('x-vercel-edge-secret')).toBe('origin-secret');
      }

      const rejectedResponse = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/users-admin', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      }), env, {});

      expect(rejectedResponse.status).toBe(403);
      expect(await rejectedResponse.json()).toMatchObject({ error: { code: 'origin-not-allowed' } });
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('permite somente a origem exata do Worker preview Dev no gateway Vercel', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      vi.stubGlobal('fetch', mockFetch);
      const previewOrigin = 'https://luisices-frontend-dev-preview.caiogarcia.workers.dev';
      const env = {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: previewOrigin,
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      };

      const preflight = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-order', {
        method: 'OPTIONS',
        headers: {
          Origin: previewOrigin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      }), env, {});
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(previewOrigin);

      const response = await apiWorker.fetch(new Request('https://api.dev.luisices.com.br/api/public-catalog-order', {
        method: 'POST',
        headers: { Origin: previewOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }), env, {});
      expect(response.status).toBe(200);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(previewOrigin);
      expect(mockFetch).toHaveBeenCalledOnce();
      expect(mockFetch.mock.calls[0][0].toString()).toBe('https://luisices-dev.vercel.app/api/public-catalog-order');
    });

    it('encaminha mídia privada da galeria ao endpoint correto mantendo bearer e sem cache público', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('private-image', {
        status: 200,
        headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store' },
      }));
      vi.stubGlobal('fetch', mockFetch);
      const request = new Request('https://api.dev.luisices.com.br/media/gallery/item_1', {
        headers: { Authorization: 'Bearer firebase-id-token' },
      });
      const env = { ENVIRONMENT: 'dev', BACKEND_ORIGIN: 'https://functions.example', ORIGIN_SECRET: 'origin-secret' };
      const response = await apiWorker.fetch(request, env, {});
      const [targetUrl, options] = mockFetch.mock.calls[0];
      expect(targetUrl).toBe('https://functions.example/galleryMedia?itemId=item_1');
      expect((options.headers as Headers).get('Authorization')).toBe('Bearer firebase-id-token');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    });

    it('preserva o código de fallback GCP quando a mensagem IA excede 4 MiB', async () => {
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      const oversizedBody = JSON.stringify({ message: 'a'.repeat(4 * 1024 * 1024 + 1) });
      const origin = 'https://luisices-dev.vercel.app';
      const env = {
        ENVIRONMENT: 'dev',
        VERCEL_API_ROUTING_ENABLED: 'true',
        VERCEL_API_ROUTING_ORIGINS: 'https://luisices-dev.vercel.app',
        VERCEL_API_ORIGIN: 'https://luisices-dev.vercel.app',
        ORIGIN_SECRET: 'origin-secret',
      };

      for (const includeLength of [true, false]) {
        const headers = new Headers({ Origin: origin, 'Content-Type': 'application/json' });
        if (includeLength) headers.set('Content-Length', String(new TextEncoder().encode(oversizedBody).byteLength));
        const request = new Request('https://api.dev.luisices.com.br/api/ai-chat', {
          method: 'POST',
          headers,
          body: oversizedBody,
        });
        const response = await apiWorker.fetch(request, env, {});

        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({ error: { code: 'vercel-payload-too-large' } });
      }

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('deve retornar status 502 e capturar exceção quando comunicação com backend falhar', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error('Backend connection refused'));
      vi.stubGlobal('fetch', mockFetch);

      const request = new Request('https://api.luisices.com.br/aiAgentChat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'teste erro' }),
      });

      const env = {
        ENVIRONMENT: 'production',
        BACKEND_ORIGIN: 'https://us-central1-papelaria-dashboard.cloudfunctions.net',
        SENTRY_DSN: 'https://mock@sentry.io/123456',
      };

      const response = await apiWorker.fetch(request, env, {});
      expect(response.status).toBe(502);

      const body = await response.json();
      expect(body.error).toContain('Gateway Timeout / Falha ao comunicar com backend');
      expect(body.message).toBe('Backend connection refused');
    });
  });

  describe('Frontend Static Assets Worker & Security Headers', () => {
    it('configura Static Assets SPA com Worker de preview Open Graph e cabeçalhos de segurança estritos', () => {
      const wranglerRaw = readFileSync(resolve(process.cwd(), 'cloudflare/frontend-worker/wrangler.toml'), 'utf8');
      expect(wranglerRaw).toContain('name = "luisices-frontend-prod"');
      expect(wranglerRaw).toContain('name = "SITEMAP_STORE"');
      expect(wranglerRaw).toContain('class_name = "SitemapDurableObject"');
      expect(wranglerRaw).toContain('new_sqlite_classes = ["SitemapDurableObject"]');
      expect(wranglerRaw).toContain('[[env.dev.durable_objects.bindings]]');
      expect(wranglerRaw).toContain('[[env.beta.durable_objects.bindings]]');
      expect(wranglerRaw).toContain('[[env.production.durable_objects.bindings]]');
      expect(wranglerRaw).toContain('[env.production]');
      expect(wranglerRaw).toContain('[env.dev]');
      expect(wranglerRaw).toContain('name = "luisices-frontend-dev-preview"');
      expect(wranglerRaw).toContain('[env.beta]');
      expect(wranglerRaw).toContain('name = "luisices-frontend-beta-preview"');
      expect(wranglerRaw).toContain('[env.dev.assets]\ndirectory = "../../dist"\nbinding = "ASSETS"\nrun_worker_first = true');
      expect(wranglerRaw).toContain('[env.beta.assets]\ndirectory = "../../dist"\nbinding = "ASSETS"\nrun_worker_first = true');
      expect(wranglerRaw).toContain('pattern = "luisices.com.br/*"');
      expect(wranglerRaw).toContain('pattern = "www.luisices.com.br/*"');
      expect(wranglerRaw).toContain('[assets]');
      expect(wranglerRaw).toContain('directory = "../../dist"');
      expect(wranglerRaw).toContain('binding = "ASSETS"');
      expect(wranglerRaw).toContain('not_found_handling = "single-page-application"');
      expect(wranglerRaw).toContain('main = "src/index.js"');
      expect(wranglerRaw).toContain('run_worker_first = ["/sitemap.xml", "/loja", "/loja/*", "/catalogo", "/catalogo/*"]');

      const headersRaw = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
      expect(headersRaw).toContain('X-Content-Type-Options: nosniff');
      expect(headersRaw).toContain('X-Frame-Options: DENY');
      expect(headersRaw).toContain('Strict-Transport-Security: max-age=31536000; includeSubDomains; preload');
      expect(headersRaw).toContain('Cross-Origin-Opener-Policy: same-origin-allow-popups');
      expect(headersRaw).toContain('Referrer-Policy: strict-origin-when-cross-origin');
      expect(headersRaw).toContain('Permissions-Policy: geolocation=(), microphone=(), camera=()');
      expect(headersRaw).toContain('Cache-Control: no-cache, no-store, must-revalidate');
      expect(headersRaw).toContain('/assets/*');
      expect(headersRaw).toContain('! Cache-Control');
      expect(headersRaw).toContain('Cache-Control: public, max-age=31536000, immutable');
    });
  });
});

