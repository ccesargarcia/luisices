import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BACKEND_ROUTING,
  VercelInfraError,
  isFallbackEligibleError,
  resolveEffectiveProductionProvider,
  resolveEffectiveProvider,
  shouldUseEdgePublicApiForRoute,
  shouldUseVercelForRoute,
} from '../../src/services/backendRoutingService';

describe('backendRoutingService', () => {
  it('força GCP fora dos domínios beta mesmo com globalMode=vercel', () => {
    expect(resolveEffectiveProvider('aiChat', DEFAULT_BACKEND_ROUTING, false)).toBe('gcp');
    expect(resolveEffectiveProvider('publicCatalogProducts', {
      ...DEFAULT_BACKEND_ROUTING,
      routes: { ...DEFAULT_BACKEND_ROUTING.routes, publicCatalogProducts: 'vercel' },
    }, false)).toBe('gcp');
  });

  it('aplica overrides granulares corretamente no domínio beta', () => {
    const cfg = {
      ...DEFAULT_BACKEND_ROUTING,
      globalMode: 'vercel' as const,
      routes: {
        ...DEFAULT_BACKEND_ROUTING.routes,
        aiChat: 'gcp' as const,
      },
    };
    expect(resolveEffectiveProvider('publicCatalogProducts', cfg, true)).toBe('vercel');
    expect(resolveEffectiveProvider('aiChat', cfg, true)).toBe('gcp');
  });

  it('diferencia erros de negócio (sem fallback) de falhas de infraestrutura (com fallback)', () => {
    const businessErr = Object.assign(new Error('Link inválido'), { code: 'not-found' });
    expect(isFallbackEligibleError(businessErr)).toBe(false);

    const authErr = Object.assign(new Error('Sem permissão'), { status: 403 });
    expect(isFallbackEligibleError(authErr)).toBe(false);

    expect(isFallbackEligibleError(new VercelInfraError('Internal Error', 500))).toBe(true);
    expect(isFallbackEligibleError(new VercelInfraError('Gateway timeout', 504))).toBe(true);
    expect(isFallbackEligibleError(Object.assign(new Error('Modelo excedeu timeout'), {
      code: 'deadline-exceeded',
      status: 504,
    }))).toBe(false);
    expect(isFallbackEligibleError(new VercelInfraError('Payload exceeded gateway limit', 413))).toBe(true);
    expect(isFallbackEligibleError({ code: 'vercel-payload-too-large', status: 413 })).toBe(true);
    expect(isFallbackEligibleError({ code: 'resource-exhausted', status: 429 })).toBe(false);
    expect(isFallbackEligibleError({ code: 'invalid-argument', status: 400 })).toBe(false);
    expect(isFallbackEligibleError(new TypeError('Failed to fetch'))).toBe(true);
    const timeoutErr = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    expect(isFallbackEligibleError(timeoutErr)).toBe(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(['dev', 'beta'])('usa o provedor de ambiente no preview storefront %s', (environment) => {
    vi.stubEnv('VITE_STOREFRONT_PREVIEW_ENV', environment);
    vi.stubGlobal('window', { location: { hostname: 'luisices-frontend-preview.caiogarcia.workers.dev', search: '' } });

    expect(shouldUseVercelForRoute('publicCatalogOrder')).toBe(true);
    expect(shouldUseEdgePublicApiForRoute('publicCatalogProducts')).toBe(true);
  });

  it('habilita rotas Edge-Native em Produção mantendo rotas Vercel/admin apenas em Dev/Beta', () => {
    vi.stubGlobal('window', { location: { hostname: 'luisices.com.br', search: '' } });
    expect(shouldUseEdgePublicApiForRoute('publicCatalogProducts')).toBe(true);
    expect(shouldUseEdgePublicApiForRoute('publicOrderTracking')).toBe(true);
    expect(shouldUseEdgePublicApiForRoute('galleryMedia')).toBe(true);
    expect(shouldUseEdgePublicApiForRoute('aiChat')).toBe(false);
    expect(shouldUseEdgePublicApiForRoute('publicCatalogOrder')).toBe(false);
    expect(shouldUseEdgePublicApiForRoute('orderTrackingAdmin')).toBe(false);
    expect(isFallbackEligibleError(new VercelInfraError('Not found', 404))).toBe(true);
    expect(resolveEffectiveProductionProvider('galleryMedia', DEFAULT_BACKEND_ROUTING)).toBe('edge');
    expect(resolveEffectiveProductionProvider('aiChat', DEFAULT_BACKEND_ROUTING)).toBe('gcp');
  });
});
