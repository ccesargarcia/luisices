import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getEdgePublicApiUrl,
  getVercelBetaApiUrl,
  isBetaDashboardRedesignEnabled,
} from '../../src/app/utils/betaHost';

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

  it('enables Bento Liquid Glass redesign on Beta, Dev, and Production hosts', () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'dev.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'loja.dev.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'app.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);
  });

  it('selects api.luisices.com.br for Edge-Native public APIs in Production', () => {
    vi.stubGlobal('window', { location: { hostname: 'app.luisices.com.br', search: '' } });
    expect(getEdgePublicApiUrl('/api/public-catalog-products'))
      .toBe('https://api.luisices.com.br/api/public-catalog-products');

    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br', search: '' } });
    expect(getEdgePublicApiUrl('/api/public-order-tracking'))
      .toBe('https://api.beta.luisices.com.br/api/public-order-tracking');
  });
});
