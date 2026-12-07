import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const backendRequire = createRequire(new URL('../../functions/package.json', import.meta.url));

// Garante que getFirestore() não falhe sem app Firebase inicializado em ambiente unitário
// (usa o mesmo contexto de resolução de `functions/` para evitar instâncias duplicadas de firebase-admin no CI)
const firebaseApp = backendRequire('firebase-admin/app');
if (firebaseApp.getApps().length === 0) {
  firebaseApp.initializeApp({ projectId: 'demo-luisices-unit' });
}

const { chatGptToolsEndpoint } = require('../../functions/mcp/endpoint.js');
const { MCP_SCOPES } = require('../../functions/mcp/constants.js');
const {
  getOauthProtectedResourceMetadata,
  getOauthAuthorizationServerMetadata,
} = require('../../functions/mcp/oauth.js');

function createMockResponse() {
  const headers: Record<string, string> = {};
  const state: { statusCode?: number; body?: unknown; headers: Record<string, string> } = {
    headers,
  };

  const res = {
    on() {
      return res;
    },
    once() {
      return res;
    },
    emit() {
      return false;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    status(statusCode: number) {
      state.statusCode = statusCode;
      return {
        json(body: unknown) {
          state.body = body;
          return res;
        },
        send(body: unknown) {
          state.body = body;
          return res;
        },
      };
    },
  };

  return { state, res };
}

describe('Manifesto .well-known/ai-plugin.json do endpoint MCP', () => {
  const originalGcloudProject = process.env.GCLOUD_PROJECT;
  const originalGcpProject = process.env.GCP_PROJECT;
  const originalVercelMcpOrigin = process.env.VERCEL_MCP_ORIGIN;

  beforeEach(() => {
    vi.restoreAllMocks();
    delete process.env.VERCEL_MCP_ORIGIN;
    process.env.GCLOUD_PROJECT = 'papelaria-dashboard-dev';
    delete process.env.GCP_PROJECT;
  });

  afterEach(() => {
    if (originalGcloudProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = originalGcloudProject;

    if (originalGcpProject === undefined) delete process.env.GCP_PROJECT;
    else process.env.GCP_PROJECT = originalGcpProject;

    if (originalVercelMcpOrigin === undefined) delete process.env.VERCEL_MCP_ORIGIN;
    else process.env.VERCEL_MCP_ORIGIN = originalVercelMcpOrigin;
  });

  it('inclui dinamicamente todos os escopos de MCP_SCOPES em auth.scope e alinha com oauth.js', async () => {
    const { state, res } = createMockResponse();

    await chatGptToolsEndpoint(
      {
        method: 'GET',
        path: '/.well-known/ai-plugin.json',
        headers: {},
      },
      res
    );

    expect(state.statusCode).toBe(200);
    expect(state.headers['content-type']).toContain('application/json');
    expect(state.headers['cache-control']).toBe('public, max-age=300');

    const manifest = state.body as Record<string, any>;
    const expectedScopes = Object.values(MCP_SCOPES).map((s: any) => s.id);
    const manifestScopes = String(manifest.auth?.scope || '').split(' ').filter(Boolean);

    expect(expectedScopes).toHaveLength(23);
    expect(manifestScopes).toEqual(expectedScopes);
    expect(manifest.auth.scope).toBe(expectedScopes.join(' '));

    const protectedMeta = getOauthProtectedResourceMetadata('https://api.dev.luisices.com.br');
    const authServerMeta = getOauthAuthorizationServerMetadata('https://api.dev.luisices.com.br');
    expect(manifestScopes).toEqual(protectedMeta.scopes_supported);
    expect(manifestScopes).toEqual(authServerMeta.scopes_supported);
  });

  it('preserva a estrutura esperada do manifesto em dev e produção e nos aliases', async () => {
    for (const path of ['/.well-known/ai-plugin.json', '/ai-plugin.json', '/.well-known/plugin.json', '/plugin.json']) {
      const { state, res } = createMockResponse();
      await chatGptToolsEndpoint({ method: 'GET', path, headers: {} }, res);

      expect(state.statusCode).toBe(200);
      expect(state.body).toMatchObject({
        schema_version: 'v1',
        name_for_human: 'Luisices Dev',
        name_for_model: 'luisices',
        description_for_human: expect.any(String),
        description_for_model: expect.any(String),
        auth: {
          type: 'oauth',
          client_url: 'https://api.dev.luisices.com.br/oauth/authorize',
          authorization_url: 'https://api.dev.luisices.com.br/oauth/token',
          authorization_content_type: 'application/x-www-form-urlencoded',
          verification_tokens: {},
        },
        api: {
          type: 'openapi',
          url: 'https://api.dev.luisices.com.br/chatGptToolsEndpoint/openapi.json',
          is_user_authenticated: false,
        },
        logo_url: 'https://dev.luisices.com.br/images/chatgpt-plugin-icon.png',
        contact_email: 'contato@luisices.com.br',
        legal_info_url: 'https://luisices.com.br',
      });
    }

    process.env.GCLOUD_PROJECT = 'papelaria-dashboard';
    const prodRes = createMockResponse();
    await chatGptToolsEndpoint(
      { method: 'GET', path: '/.well-known/ai-plugin.json', headers: {} },
      prodRes.res
    );

    expect(prodRes.state.statusCode).toBe(200);
    expect(prodRes.state.body).toMatchObject({
      name_for_human: 'Luisices Ateliê',
      auth: {
        client_url: 'https://api.luisices.com.br/oauth/authorize',
        authorization_url: 'https://api.luisices.com.br/oauth/token',
      },
      api: {
        url: 'https://api.luisices.com.br/chatGptToolsEndpoint/openapi.json',
      },
      logo_url: 'https://luisices.com.br/images/chatgpt-plugin-icon.png',
    });
  });
});
