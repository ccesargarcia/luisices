import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getEdgePublicApiUrl,
  getVercelBetaApiUrl,
  isBetaDashboardRedesignEnabled,
  isStorefrontPreviewHost,
  resolveStorefrontShareBaseUrl,
} from '../../src/app/utils/betaHost';

describe('betaHost API URL selection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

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

    vi.stubGlobal('window', { location: { hostname: 'www.luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);

    vi.stubGlobal('window', { location: { hostname: 'luisices.com.br', search: '' } });
    expect(isBetaDashboardRedesignEnabled()).toBe(true);
  });

  it.each(['dev', 'beta'] as const)('enables the matching storefront redesign in the %s Worker preview', (environment) => {
    vi.stubEnv('VITE_STOREFRONT_PREVIEW_ENV', environment);
    vi.stubGlobal('window', {
      location: {
        hostname: `luisices-frontend-${environment}-preview.example.workers.dev`,
        search: '',
      },
    });

    expect(isStorefrontPreviewHost()).toBe(true);
    expect(isBetaDashboardRedesignEnabled()).toBe(true);
  });

  it('selects api.luisices.com.br for Edge-Native public APIs in Production', () => {
    vi.stubGlobal('window', { location: { hostname: 'luisices.com.br', search: '' } });
    expect(getEdgePublicApiUrl('/api/public-catalog-products'))
      .toBe('https://api.luisices.com.br/api/public-catalog-products');

    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br', search: '' } });
    expect(getEdgePublicApiUrl('/api/public-order-tracking'))
      .toBe('https://api.beta.luisices.com.br/api/public-order-tracking');
  });

  it.each([
    ['dev', 'https://api.dev.luisices.com.br'],
    ['beta', 'https://api.beta.luisices.com.br'],
  ] as const)('pins storefront preview API calls to %s', (environment, expectedOrigin) => {
    vi.stubEnv('VITE_STOREFRONT_PREVIEW_ENV', environment);
    vi.stubGlobal('window', {
      location: { hostname: 'luisices-frontend-preview.caiogarcia.workers.dev', origin: 'https://luisices-frontend-preview.caiogarcia.workers.dev' },
    });

    expect(getEdgePublicApiUrl('/api/public-catalog-products'))
      .toBe(`${expectedOrigin}/api/public-catalog-products`);
    expect(getVercelBetaApiUrl('/api/public-order-tracking'))
      .toBe(`${expectedOrigin}/api/public-order-tracking`);
    expect(isStorefrontPreviewHost()).toBe(true);
    expect(resolveStorefrontShareBaseUrl('https://luisices.com.br/loja'))
      .toBe('https://luisices-frontend-preview.caiogarcia.workers.dev/loja');
  });
});

describe('storefront share URL selection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('preserves the active Beta storefront host', () => {
    vi.stubGlobal('window', { location: { hostname: 'loja.beta.luisices.com.br', origin: 'https://loja.beta.luisices.com.br' } });

    expect(resolveStorefrontShareBaseUrl('https://luisices.com.br/loja'))
      .toBe('https://loja.beta.luisices.com.br/loja');
  });

  it('preserves the active Dev storefront host', () => {
    vi.stubGlobal('window', { location: { hostname: 'loja.dev.luisices.com.br', origin: 'https://loja.dev.luisices.com.br' } });

    expect(resolveStorefrontShareBaseUrl('https://luisices.com.br/loja'))
      .toBe('https://loja.dev.luisices.com.br/loja');
  });

  it('keeps the canonical URL in Production and uses the active origin locally', () => {
    const canonical = 'https://luisices.com.br/loja';
    vi.stubGlobal('window', { location: { hostname: 'loja.luisices.com.br', origin: 'https://loja.luisices.com.br' } });
    expect(resolveStorefrontShareBaseUrl(canonical)).toBe(canonical);

    vi.stubGlobal('window', { location: { hostname: 'localhost', origin: 'http://localhost:4173' } });
    expect(resolveStorefrontShareBaseUrl(canonical)).toBe('http://localhost:4173/loja');
  });
});
