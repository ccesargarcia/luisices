import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getPublicProducts, getPublicProductsWithVersion, getPublicSettings, onSnapshotMock, cleanupState } = vi.hoisted(() => ({
  getPublicProducts: vi.fn(),
  getPublicProductsWithVersion: vi.fn(),
  getPublicSettings: vi.fn(),
  onSnapshotMock: vi.fn(),
  cleanupState: { current: Promise.resolve() as Promise<void> },
}));

vi.mock('../../src/app/utils/betaHost', () => ({
  getEdgePublicApiUrl: (path: string) => `https://api.test${path}`,
}));

vi.mock('../../src/services/firebasePublicCatalogProducts', () => ({
  getPublicCatalogProductsWithVersion: getPublicProductsWithVersion,
}));

vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => args,
  getDoc: getPublicSettings,
  onSnapshot: onSnapshotMock,
}));

vi.mock('../../src/lib/firebase', () => ({ db: {} }));
vi.mock('../../src/lib/firebasePublicCatalog', () => ({
  publicCatalogDb: {},
  get legacyFirestoreCacheCleanup() { return cleanupState.current; },
}));

describe('public catalog snapshot', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    cleanupState.current = Promise.resolve();
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'false');
  });

  it('uses the public API response without loading the Firebase fallback', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ products: [{ id: 'p1' }], storefrontSettings: { catalogBanner: 'https://cdn.test/banner.jpg' } }),
    }));
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    await expect(getPublicCatalogSnapshot()).resolves.toEqual({
      products: [{ id: 'p1' }],
      storefrontSettings: { catalogBanner: 'https://cdn.test/banner.jpg' },
    });
    expect(getPublicProducts).not.toHaveBeenCalled();
    expect(getPublicSettings).not.toHaveBeenCalled();
  });

  it('reuses an in-flight initial snapshot but fetches again after the first request settles', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ products: [{ id: 'old' }] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ products: [{ id: 'fresh' }] }) });
    vi.stubGlobal('fetch', fetchMock);
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    await expect(getPublicCatalogSnapshot()).resolves.toMatchObject({ products: [{ id: 'old' }] });
    await expect(getPublicCatalogSnapshot()).resolves.toMatchObject({ products: [{ id: 'fresh' }] });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('deduplicates callers that request the initial snapshot concurrently', async () => {
    let resolveResponse!: (response: { ok: boolean; json: () => Promise<unknown> }) => void;
    const fetchMock = vi.fn().mockImplementation(() => new Promise((resolve) => { resolveResponse = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    const first = getPublicCatalogSnapshot();
    const concurrent = getPublicCatalogSnapshot();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveResponse({ ok: true, json: async () => ({ products: [{ id: 'shared' }] }) });

    await expect(first).resolves.toMatchObject({ products: [{ id: 'shared' }] });
    await expect(concurrent).resolves.toMatchObject({ products: [{ id: 'shared' }] });
  });

  it('uses the existing GCP product fallback and public Firestore settings when the edge API fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'fallback-product' }], catalogVersion: null });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogBanner: 'https://cdn.test/fallback-banner.jpg' }),
    });
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    await expect(getPublicCatalogSnapshot()).resolves.toEqual({
      versionUnconfirmed: true,
      products: [{ id: 'fallback-product' }],
      storefrontSettings: { catalogBanner: 'https://cdn.test/fallback-banner.jpg' },
    });
    expect(getPublicProductsWithVersion).toHaveBeenCalledOnce();
    expect(getPublicSettings).toHaveBeenCalledOnce();
  });

  it('waits for the legacy IndexedDB purge before the public Firestore fallback read', async () => {
    let finishCleanup!: () => void;
    cleanupState.current = new Promise<void>((resolve) => { finishCleanup = resolve; });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'fallback-product' }], catalogVersion: null });
    getPublicSettings.mockResolvedValue({ exists: () => true, data: () => ({}) });
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    const snapshotRequest = getPublicCatalogSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getPublicProductsWithVersion).not.toHaveBeenCalled();
    expect(getPublicSettings).not.toHaveBeenCalled();

    finishCleanup();
    await expect(snapshotRequest).resolves.toMatchObject({ products: [{ id: 'fallback-product' }] });
    expect(getPublicSettings).toHaveBeenCalledOnce();
  });

  it('uses Firebase Emulator fixtures without requesting the Edge API', async () => {
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'true');
    vi.stubGlobal('fetch', vi.fn());
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'emulator-product' }], catalogVersion: null });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogBanner: 'https://cdn.test/emulator-banner.jpg' }),
    });
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    await expect(getPublicCatalogSnapshot()).resolves.toEqual({
      versionUnconfirmed: true,
      products: [{ id: 'emulator-product' }],
      storefrontSettings: { catalogBanner: 'https://cdn.test/emulator-banner.jpg' },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(getPublicProductsWithVersion).toHaveBeenCalledOnce();
    expect(getPublicSettings).toHaveBeenCalledOnce();
  });

  it('(P2 #499 + #512) settings em versão DIFERENTE da pareada: snapshot sai NÃO confirmado e SEM os settings divergentes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    // Produtos respondidos sob a V1; entre as leituras, settings já está na V2.
    // Os settings lidos NÃO pertencem à versão pareada aos produtos: nem o
    // carimbo da versão deles (defeito original da #499) nem o conteúdo pode
    // ser confirmado sob a versão pareada (P2 da #512).
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p-v1' }], catalogVersion: 111 });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogVersion: 222, catalogBanner: 'https://cdn.test/fallback-banner.jpg' }),
    });
    const { fetchPublicCatalogSnapshotFresh } = await import('../../src/app/utils/publicCatalogApi');

    const snapshot = await fetchPublicCatalogSnapshotFresh();
    expect(snapshot.products).toEqual([{ id: 'p-v1' }]);
    expect(snapshot).not.toHaveProperty('catalogVersion');
    expect(snapshot.versionUnconfirmed).toBe(true);
    expect(snapshot.storefrontSettings).toBeUndefined();
  });

  it('(P2 #512) corrida banners × versão: settings ainda em V1 e callable já em V2 — snapshot NÃO confirma V2 pros banners', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    // A corrida da #512: o getDoc de settings resolveu ANTES do salvamento
    // dos banners (conteúdo e catalogVersion em V1) e o callable DEPOIS
    // (produtos + versão pareada em V2). Carimbar V2 com os banners de V1
    // aplicaria a ordem antiga e marcaria V2 como aplicada — presa.
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p-v2' }], catalogVersion: 222 });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogVersion: 111, catalogBanners: [{ id: 'banner-velho' }] }),
    });
    const { fetchPublicCatalogSnapshotFresh } = await import('../../src/app/utils/publicCatalogApi');

    const snapshot = await fetchPublicCatalogSnapshotFresh();
    expect(snapshot.products).toEqual([{ id: 'p-v2' }]);
    expect(snapshot).not.toHaveProperty('catalogVersion');
    expect(snapshot.versionUnconfirmed).toBe(true);
    expect(snapshot.storefrontSettings).toBeUndefined();
  });

  it('(P2 #512) settings SEM catalogVersion (legado) com versão pareada presente também é divergência', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p-v2' }], catalogVersion: 222 });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogBanners: [{ id: 'banner-legado' }] }),
    });
    const { fetchPublicCatalogSnapshotFresh } = await import('../../src/app/utils/publicCatalogApi');

    const snapshot = await fetchPublicCatalogSnapshotFresh();
    expect(snapshot.products).toEqual([{ id: 'p-v2' }]);
    expect(snapshot).not.toHaveProperty('catalogVersion');
    expect(snapshot.versionUnconfirmed).toBe(true);
    expect(snapshot.storefrontSettings).toBeUndefined();
  });

  it('(P2 #512) settings e callable na MESMA versão: snapshot confirma a versão COM os settings', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p-v2' }], catalogVersion: 222 });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogVersion: 222, catalogBanners: [{ id: 'banner-novo' }] }),
    });
    const { fetchPublicCatalogSnapshotFresh } = await import('../../src/app/utils/publicCatalogApi');

    const snapshot = await fetchPublicCatalogSnapshotFresh();
    expect(snapshot.products).toEqual([{ id: 'p-v2' }]);
    expect(snapshot.catalogVersion).toBe(222);
    expect(snapshot.versionUnconfirmed).toBeUndefined();
    expect(snapshot.storefrontSettings).toEqual({ catalogVersion: 222, catalogBanners: [{ id: 'banner-novo' }] });
  });

  it('(P2 #499) sem versão pareada, o snapshot do fallback sai SEM carimbo (recuperação normal assume)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p-sem-versao' }], catalogVersion: null });
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogVersion: 222 }),
    });
    const { fetchPublicCatalogSnapshotFresh } = await import('../../src/app/utils/publicCatalogApi');

    const snapshot = await fetchPublicCatalogSnapshotFresh();
    expect(snapshot.products).toEqual([{ id: 'p-sem-versao' }]);
    expect(snapshot).not.toHaveProperty('catalogVersion');
    // E o snapshot se declara NÃO confirmado: o controlador não pode
    // carimbar a versão alvo sobre estes produtos (P2 da #502).
    expect(snapshot.versionUnconfirmed).toBe(true);
    // Settings têm versão (222) mas os produtos não têm versão pareada:
    // divergência — os settings não são confirmados neste snapshot (#512).
    expect(snapshot.storefrontSettings).toBeUndefined();
  });

  it('permite cache HTTP/CDN na leitura da vitrine e extrai bootstrap JSON com segurança', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ products: [], storefrontSettings: { catalogStoreName: 'Luisices' } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { getPublicCatalogSnapshot, readBootstrappedStoreSettings } = await import('../../src/app/utils/publicCatalogApi');

    await getPublicCatalogSnapshot();
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/public-catalog-products', { method: 'GET' });

    vi.stubGlobal('document', {
      getElementById: (id: string) => (id === 'luisices-store-bootstrap'
        ? { textContent: '{"catalogStoreName":"Luisices","catalogBanners":[{"id":"b1","imageUrl":"https://cdn.test/b.webp"}]}' }
        : null),
    });
    expect(readBootstrappedStoreSettings()).toEqual({
      catalogStoreName: 'Luisices',
      catalogBanners: [{ id: 'b1', imageUrl: 'https://cdn.test/b.webp' }],
    });

    vi.stubGlobal('document', {
      getElementById: () => ({ textContent: '[1, 2, 3]' }),
    });
    expect(readBootstrappedStoreSettings()).toBeNull();

    vi.stubGlobal('document', {
      getElementById: () => ({ textContent: '{invalid-json' }),
    });
    expect(readBootstrappedStoreSettings()).toBeNull();
    vi.unstubAllGlobals();
  });

  it('fetchPublicCatalogSnapshotFresh não memoiza e propaga catalogVersion do payload', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ products: [{ id: 'p1' }], catalogVersion: 100 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ products: [{ id: 'p2' }], catalogVersion: 101 }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('../../src/app/utils/publicCatalogApi');

    const first = await mod.fetchPublicCatalogSnapshotFresh();
    const second = await mod.fetchPublicCatalogSnapshotFresh();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first).toEqual({ products: [{ id: 'p1' }], catalogVersion: 100 });
    expect(second).toEqual({ products: [{ id: 'p2' }], catalogVersion: 101 });
  });

  it('(P1) refresh por versão fura cache HTTP do navegador com ?v=<versão> e cache: no-store', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ products: [{ id: 'p1', status: 'paused' }], catalogVersion: 101 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('../../src/app/utils/publicCatalogApi');

    await mod.fetchPublicCatalogSnapshotFresh({ version: 101 });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.test/api/public-catalog-products?v=101',
      { method: 'GET', cache: 'no-store' },
    );
  });

  it('subscribeCatalogVersion emite só quando catalogVersion muda e silencia escritas de outros campos', async () => {
    let snapshotCallback: ((snap: { exists: () => boolean; data: () => Record<string, unknown>; metadata?: { fromCache?: boolean } }) => void) | null = null;
    const unsubscribeMock = vi.fn();
    onSnapshotMock.mockImplementation((_ref: unknown, onNext: typeof snapshotCallback) => {
      snapshotCallback = onNext;
      return unsubscribeMock;
    });

    const onVersion = vi.fn();
    const onHeartbeat = vi.fn();
    const mod = await import('../../src/app/utils/publicCatalogApi');
    const unsubscribe = mod.subscribeCatalogVersion(onVersion, onHeartbeat);

    await vi.waitFor(() => expect(onSnapshotMock).toHaveBeenCalledTimes(1));

    // Primeira emissão fixa versão 10
    snapshotCallback!({ exists: () => true, data: () => ({ catalogVersion: 10, catalogStoreName: 'A' }), metadata: { fromCache: false } });
    // Escrita de outro campo sem mudar versão -> silêncio (mas conta heartbeat)
    snapshotCallback!({ exists: () => true, data: () => ({ catalogVersion: 10, catalogStoreName: 'B' }), metadata: { fromCache: false } });
    // Snapshot de cache local não conta como heartbeat
    snapshotCallback!({ exists: () => true, data: () => ({ catalogVersion: 10, catalogStoreName: 'C' }), metadata: { fromCache: true } });
    // Mudança real de versão -> emite 11
    snapshotCallback!({ exists: () => true, data: () => ({ catalogVersion: 11, catalogStoreName: 'B' }), metadata: { fromCache: false } });

    expect(onVersion).toHaveBeenCalledTimes(2);
    expect(onVersion).toHaveBeenNthCalledWith(1, 10);
    expect(onVersion).toHaveBeenNthCalledWith(2, 11);
    expect(onHeartbeat).toHaveBeenCalledTimes(3);

    unsubscribe();
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  it('readPublicCatalogVersion lê a versão do doc público via getDoc', async () => {
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogVersion: 555 }),
    });
    const mod = await import('../../src/app/utils/publicCatalogApi');
    await expect(mod.readPublicCatalogVersion()).resolves.toBe(555);
  });
});
