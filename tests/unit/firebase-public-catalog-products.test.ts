import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  callable,
  getFunctions,
  connectFunctionsEmulator,
  httpsCallable,
  clearIndexedDbPersistence,
  initializeFirestore,
  memoryLocalCache,
  connectFirestoreEmulator,
} = vi.hoisted(() => {
  const callable = vi.fn();
  return {
    callable,
    getFunctions: vi.fn(() => ({ functions: 'instance' })),
    connectFunctionsEmulator: vi.fn(),
    httpsCallable: vi.fn(() => callable),
    clearIndexedDbPersistence: vi.fn(() => Promise.resolve()),
    initializeFirestore: vi.fn(() => ({ firestore: 'instance' })),
    memoryLocalCache: vi.fn(() => ({ cache: 'memory' })),
    connectFirestoreEmulator: vi.fn(),
  };
});

vi.mock('firebase/functions', () => ({ getFunctions, connectFunctionsEmulator, httpsCallable }));
vi.mock('firebase/firestore', () => ({ clearIndexedDbPersistence, initializeFirestore, memoryLocalCache, connectFirestoreEmulator }));
vi.mock('../../src/lib/firebaseApp', () => ({ app: { name: 'test-app' }, useFirebaseEmulator: true }));
vi.mock('../../src/app/utils/betaHost', () => ({ resolveFunctionsCustomDomain: () => null }));

describe('Firebase callable público do catálogo no Emulator', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'true');
    vi.stubEnv('VITE_FIREBASE_EMULATOR_HOST', '127.0.0.1');
    vi.stubGlobal('fetch', vi.fn());
  });

  it('conecta Functions ao host do Emulator e retorna produtos com a versão pareada', async () => {
    callable.mockResolvedValue({ data: {
      products: [{ id: 'emulator-product', name: 'Produto local' }],
      catalogVersion: 42,
    } });

    const { publicFunctions } = await import('../../src/lib/firebasePublicFunctions');
    const { getPublicCatalogProductsWithVersion } = await import('../../src/services/firebasePublicCatalogProducts');
    const result = await getPublicCatalogProductsWithVersion();

    expect(getFunctions).toHaveBeenCalledWith({ name: 'test-app' });
    expect(connectFunctionsEmulator).toHaveBeenCalledWith({ functions: 'instance' }, '127.0.0.1', 5001);
    expect(httpsCallable).toHaveBeenCalledWith({ functions: 'instance' }, 'getPublicCatalogProducts');
    expect(result).toEqual({
      products: [{ id: 'emulator-product', name: 'Produto local' }],
      catalogVersion: 42,
    });
    expect(publicFunctions).toEqual({ functions: 'instance' });
  });

  it('propaga a falha do Emulator sem tentar a API Edge de outro ambiente', async () => {
    callable.mockRejectedValue(new Error('emulator unavailable'));

    const { getPublicCatalogProductsWithVersion } = await import('../../src/services/firebasePublicCatalogProducts');
    await expect(getPublicCatalogProductsWithVersion()).rejects.toThrow('emulator unavailable');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('usa a recuperação local quando a flag textual do Emulator é false', async () => {
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'false');
    callable.mockRejectedValue(new Error('functions unavailable'));
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ products: [{ id: 'local-product', name: 'Produto local' }], catalogVersion: 7 }),
    } as Response);

    const { getPublicCatalogProductsWithVersion } = await import('../../src/services/firebasePublicCatalogProducts');
    await expect(getPublicCatalogProductsWithVersion()).resolves.toEqual({
      products: [{ id: 'local-product', name: 'Produto local' }],
      catalogVersion: 7,
    });
    expect(fetch).toHaveBeenCalledWith('/api/public-catalog-products', expect.any(Object));
  });

  it('inicializa Firestore com cache em memória e o conecta ao Emulator uma vez', async () => {
    const { publicCatalogDb, legacyFirestoreCacheCleanup } = await import('../../src/lib/firebasePublicCatalog');

    expect(initializeFirestore).toHaveBeenCalledWith(
      { name: 'test-app' },
      { localCache: { cache: 'memory' }, ignoreUndefinedProperties: true },
    );
    expect(clearIndexedDbPersistence).toHaveBeenCalledWith({ firestore: 'instance' });
    expect(initializeFirestore.mock.invocationCallOrder[0]).toBeLessThan(clearIndexedDbPersistence.mock.invocationCallOrder[0]);
    expect(connectFirestoreEmulator).toHaveBeenCalledWith({ firestore: 'instance' }, '127.0.0.1', 8080);
    expect(publicCatalogDb).toEqual({ firestore: 'instance' });
    await expect(legacyFirestoreCacheCleanup).resolves.toBeUndefined();
  });

  it('mantém a inicialização pública mesmo se a purga legada lançar sincronamente', async () => {
    clearIndexedDbPersistence.mockImplementationOnce(() => {
      throw new Error('Firestore instance already started');
    });

    const { publicCatalogDb, legacyFirestoreCacheCleanup } = await import('../../src/lib/firebasePublicCatalog');

    expect(publicCatalogDb).toEqual({ firestore: 'instance' });
    await expect(legacyFirestoreCacheCleanup).resolves.toBeUndefined();
  });
});
