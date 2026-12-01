import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { isAllowedVercelMcpOrigin, resolveTrustedMcpOAuthOrigin } = require('../../functions/mcp/endpoint.js');

const originalAppOrigin = process.env.VERCEL_MCP_APP_ORIGIN;
const originalAllowedOrigins = process.env.VERCEL_MCP_ALLOWED_APP_ORIGINS;

describe('origens autorizadas do MCP Vercel', () => {
  afterEach(() => {
    if (originalAppOrigin === undefined) delete process.env.VERCEL_MCP_APP_ORIGIN;
    else process.env.VERCEL_MCP_APP_ORIGIN = originalAppOrigin;
    if (originalAllowedOrigins === undefined) delete process.env.VERCEL_MCP_ALLOWED_APP_ORIGINS;
    else process.env.VERCEL_MCP_ALLOWED_APP_ORIGINS = originalAllowedOrigins;
  });

  it('aceita a origem principal configurada e aliases exatos da aplicação', () => {
    process.env.VERCEL_MCP_APP_ORIGIN = 'https://dev.luisices.com.br';
    process.env.VERCEL_MCP_ALLOWED_APP_ORIGINS = ' https://loja.dev.luisices.com.br,https://luisices-dev.vercel.app ';

    expect(isAllowedVercelMcpOrigin('https://dev.luisices.com.br')).toBe(true);
    expect(isAllowedVercelMcpOrigin('https://loja.dev.luisices.com.br')).toBe(true);
    expect(isAllowedVercelMcpOrigin('https://luisices-dev.vercel.app')).toBe(true);
  });

  it('rejeita origens não configuradas e cabeçalhos ambíguos', () => {
    process.env.VERCEL_MCP_APP_ORIGIN = 'https://dev.luisices.com.br';
    process.env.VERCEL_MCP_ALLOWED_APP_ORIGINS = 'https://luisices-dev.vercel.app';

    expect(isAllowedVercelMcpOrigin('https://beta.luisices.com.br')).toBe(false);
    expect(isAllowedVercelMcpOrigin(['https://dev.luisices.com.br'])).toBe(false);
    expect(isAllowedVercelMcpOrigin('')).toBe(false);
  });

  it('preserva a identidade OAuth Beta no GCP somente com segredo de origem válido', () => {
    const originalSecret = process.env.ORIGIN_SECRET;
    process.env.ORIGIN_SECRET = 'trusted-worker-secret';
    try {
      expect(resolveTrustedMcpOAuthOrigin({
        headers: {
          'x-luisices-mcp-origin': 'https://api.beta.luisices.com.br',
          'x-origin-secret': 'trusted-worker-secret',
        },
      })).toEqual({ allowed: true, origin: 'https://api.beta.luisices.com.br' });

      expect(resolveTrustedMcpOAuthOrigin({
        headers: {
          'x-luisices-mcp-origin': 'https://api.beta.luisices.com.br',
          'x-origin-secret': 'attacker-value',
        },
      }).allowed).toBe(false);
      expect(resolveTrustedMcpOAuthOrigin({
        headers: { 'x-luisices-mcp-origin': 'https://attacker.example' },
      }).allowed).toBe(false);
      expect(resolveTrustedMcpOAuthOrigin({ headers: {} })).toEqual({ allowed: true, origin: null });
    } finally {
      if (originalSecret === undefined) delete process.env.ORIGIN_SECRET;
      else process.env.ORIGIN_SECRET = originalSecret;
    }
  });
});
