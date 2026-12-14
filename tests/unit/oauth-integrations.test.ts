import { describe, expect, it } from 'vitest';
import {
  KNOWN_SENSITIVE_MCP_SCOPES,
  MAX_ACTIVE_MANUAL_OAUTH_CLIENTS,
  OAUTH_CLIENT_PRESETS,
  SENSITIVE_MCP_SCOPE_IDS,
  isReadOnlyMcpScope,
  validateOAuthRedirectUri,
} from '../../src/app/utils/oauthIntegrations';

describe('validateOAuthRedirectUri (espelha validRedirectUri do backend)', () => {
  it('aceita os redirects dos presets Muse e ChatGPT', () => {
    for (const preset of OAUTH_CLIENT_PRESETS) {
      expect(validateOAuthRedirectUri(preset.redirectUri)).toBeNull();
    }
    expect(OAUTH_CLIENT_PRESETS.map((preset) => preset.redirectUri)).toEqual([
      'https://agent.meta.ai/api/hatch/oauth/callback',
      'https://chatgpt.com/aip/g-mcp/oauth/callback',
    ]);
  });

  it('aceita HTTPS arbitrário e HTTP em loopback com porta', () => {
    expect(validateOAuthRedirectUri('https://ferramenta.exemplo/oauth/callback')).toBeNull();
    expect(validateOAuthRedirectUri('http://localhost:3000/callback')).toBeNull();
    expect(validateOAuthRedirectUri('http://127.0.0.1:8080/callback')).toBeNull();
    expect(validateOAuthRedirectUri('http://[::1]:5173/callback')).toBeNull();
  });

  it('recusa HTTP fora de loopback e loopback sem porta', () => {
    expect(validateOAuthRedirectUri('http://ferramenta.exemplo/callback')).not.toBeNull();
    expect(validateOAuthRedirectUri('http://localhost/callback')).not.toBeNull();
  });

  it('recusa credenciais embutidas e fragmento', () => {
    expect(validateOAuthRedirectUri('https://user:pass@ferramenta.exemplo/callback')).not.toBeNull();
    expect(validateOAuthRedirectUri('https://ferramenta.exemplo/callback#fragmento')).not.toBeNull();
    expect(validateOAuthRedirectUri('https://ferramenta.exemplo/callback#')).not.toBeNull();
  });

  it('recusa vazio, inválido, não canônico e acima de 2048 caracteres', () => {
    expect(validateOAuthRedirectUri('')).not.toBeNull();
    expect(validateOAuthRedirectUri('não é uma url')).not.toBeNull();
    // Serialização canônica: sem caminho, o backend recusa (href ganha "/").
    expect(validateOAuthRedirectUri('https://ferramenta.exemplo')).not.toBeNull();
    expect(
      validateOAuthRedirectUri(`https://ferramenta.exemplo/${'a'.repeat(2048)}`)
    ).not.toBeNull();
  });
});

describe('isReadOnlyMcpScope (padrão somente leitura, RF-5)', () => {
  it('classifica escopos :read e equivalentes de consulta como leitura', () => {
    expect(isReadOnlyMcpScope('orders:read')).toBe(true);
    expect(isReadOnlyMcpScope('pricing:models:read')).toBe(true);
    expect(isReadOnlyMcpScope('pricing:estimate')).toBe(true);
    expect(isReadOnlyMcpScope('whatsapp:compose')).toBe(true);
  });

  it('classifica escrita como não-leitura', () => {
    expect(isReadOnlyMcpScope('orders:create')).toBe(false);
    expect(isReadOnlyMcpScope('orders:draft')).toBe(false);
    expect(isReadOnlyMcpScope('payments:write')).toBe(false);
    expect(isReadOnlyMcpScope('store:write')).toBe(false);
  });
});

describe('constantes da spec', () => {
  it('teto de 5 clientes manuais ativos (RF-8)', () => {
    expect(MAX_ACTIVE_MANUAL_OAUTH_CLIENTS).toBe(5);
  });

  it('escopos sensíveis são financial:read e team:read, requiresAdmin', () => {
    expect([...SENSITIVE_MCP_SCOPE_IDS].sort()).toEqual(['financial:read', 'team:read']);
    expect(KNOWN_SENSITIVE_MCP_SCOPES.map((scope) => scope.id).sort()).toEqual([
      'financial:read',
      'team:read',
    ]);
    expect(KNOWN_SENSITIVE_MCP_SCOPES.every((scope) => scope.requiresAdmin)).toBe(true);
  });
});
