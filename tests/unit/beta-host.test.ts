import { afterEach, describe, expect, it, vi } from 'vitest';
import { getVercelBetaApiUrl, isBetaDashboardRedesignEnabled } from '../../src/app/utils/betaHost';

describe('betaHost API URL selection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses api.beta for Beta storefronts', () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br' } });

    expect(getVercelBetaApiUrl('/api/public-catalog-products'))
      .toBe('https://api.beta.luisices.com.br/api/public-catalog-products');
    expect(getVercelBetaApiUrl('/api/mcp-admin'))
      .toBe('https://api.beta.luisices.com.br/api/mcp-admin');
  });

  it('keeps a relative URL outside Beta', () => {
    vi.stubGlobal('window', { location: { hostname: 'dev.luisices.com.br' } });

    expect(getVercelBetaApiUrl('/api/public-catalog-products'))
      .toBe('/api/public-catalog-products');
  });

  it('enables Bento Liquid Glass redesign on Beta and Dev hosts, keeping Production off', () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'dev.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'loja.dev.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'app.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(false);

    vi.stubGlobal('window', { location: { hostname: 'luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(false);
  });
});
