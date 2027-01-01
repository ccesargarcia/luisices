import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Correção do P2 da #499 (lado do serviço): a versão do catálogo precisa
 * VIAJAR com os produtos na mesma resposta — a callable
 * getPublicCatalogProducts já devolve { products, catalogVersion } e o
 * serviço descartava a versão. getPublicCatalogProducts() (array puro)
 * continua existindo pros chamadores atuais (PublicCatalog.tsx).
 */

const mocks = vi.hoisted(() => ({
  callable: vi.fn(),
  callableFactory: vi.fn(),
}));

vi.mock('../../src/lib/firebase', () => ({ db: {}, functions: {} }));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(), doc: vi.fn(), getDoc: vi.fn(), getDocs: vi.fn(),
  updateDoc: vi.fn(), deleteDoc: vi.fn(), onSnapshot: vi.fn(),
  query: vi.fn(), orderBy: vi.fn(), limit: vi.fn(), serverTimestamp: vi.fn(),
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => mocks.callableFactory()),
}));

vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error { status?: number; constructor(message: string, status?: number) { super(message); this.status = status; } },
  executeWithGcpFallback: vi.fn(),
  executeEdgeOrGcpFallback: vi.fn(async (_key: string, edge: () => Promise<unknown>, gcp: () => Promise<unknown>) => {
    try { return await edge(); } catch { return gcp(); }
  }),
}));

vi.mock('../../src/app/utils/betaHost', () => ({
  getEdgePublicApiUrl: (path: string) => `https://api.test${path}`,
  getVercelApiUrl: (path: string) => `https://api.test${path}`,
}));

vi.mock('../../src/services/firebaseOrderService', () => ({ firebaseOrderService: {} }));

describe('firebaseCatalogOrderService — versão pareada aos produtos', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.callableFactory.mockImplementation(() => mocks.callable);
  });

  it('modo emulator (callable): expõe a catalogVersion da MESMA resposta e mantém o array puro', async () => {
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'true');
    mocks.callable.mockResolvedValue({ data: { products: [{ id: 'a', name: 'A', price: 1 }], catalogVersion: 777 } });
    const { firebaseCatalogOrderService } = await import('../../src/services/firebaseCatalogOrderService');

    await expect(firebaseCatalogOrderService.getPublicCatalogProductsWithVersion())
      .resolves.toEqual({ products: [{ id: 'a', name: 'A', price: 1 }], catalogVersion: 777 });
    await expect(firebaseCatalogOrderService.getPublicCatalogProducts())
      .resolves.toEqual([{ id: 'a', name: 'A', price: 1 }]);
  });

  it('rota da borda: a versão vem do payload da borda (string numérica normalizada)', async () => {
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'false');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ products: [{ id: 'b', name: 'B', price: 2 }], catalogVersion: '888' }),
    }));
    const { firebaseCatalogOrderService } = await import('../../src/services/firebaseCatalogOrderService');

    await expect(firebaseCatalogOrderService.getPublicCatalogProductsWithVersion())
      .resolves.toEqual({ products: [{ id: 'b', name: 'B', price: 2 }], catalogVersion: 888 });
  });

  it('resposta sem versão: catalogVersion null (nunca inventa carimbo)', async () => {
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'true');
    mocks.callable.mockResolvedValue({ data: { products: [{ id: 'c', name: 'C', price: 3 }] } });
    const { firebaseCatalogOrderService } = await import('../../src/services/firebaseCatalogOrderService');

    await expect(firebaseCatalogOrderService.getPublicCatalogProductsWithVersion())
      .resolves.toEqual({ products: [{ id: 'c', name: 'C', price: 3 }], catalogVersion: null });
  });
});
