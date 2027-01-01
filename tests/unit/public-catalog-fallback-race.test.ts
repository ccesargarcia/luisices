import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * (P2 #512) Corrida banners × versão no fallback do catálogo público,
 * ponta a ponta: API real (fetchPublicCatalogSnapshotFresh com borda fora
 * do ar) ligada ao controlador real de refresh.
 *
 * Cenário: banners V1 aplicados → salvamento leva o catálogo a V2 → o
 * refresh de V2 cai no fallback, onde o getDoc de settings resolveu ANTES
 * do salvamento (settings ainda em V1) e o callable DEPOIS (produtos +
 * versão pareada em V2). O snapshot divergente NÃO pode marcar V2 como
 * aplicada nem aplicar os banners de V1 como se fossem os de V2 — e o
 * sinal de V2 (safety net com retryIfUnapplied) precisa recuperar a ordem
 * nova depois. Antes da correção, V2 ficava marcada como aplicada com os
 * banners velhos e nenhuma busca nova acontecia: a ordem antiga ficava
 * presa até outra alteração ou reload.
 */

const { getPublicProductsWithVersion, getPublicSettings, cleanupState } = vi.hoisted(() => ({
  getPublicProductsWithVersion: vi.fn(),
  getPublicSettings: vi.fn(),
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
  onSnapshot: vi.fn(),
}));

vi.mock('../../src/lib/firebasePublicCatalog', () => ({
  publicCatalogDb: {},
  get legacyFirestoreCacheCleanup() { return cleanupState.current; },
}));

const SETTINGS_V1 = { catalogVersion: 100, catalogBanners: [{ id: 'banner-1' }, { id: 'banner-2' }] };
const SETTINGS_V2 = { catalogVersion: 200, catalogBanners: [{ id: 'banner-2' }, { id: 'banner-1' }] };

describe('(P2 #512) corrida banners × versão — API real + controlador real', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    cleanupState.current = Promise.resolve();
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'false');
    // Borda fora do ar em todo o cenário: TODA leitura cai no fallback.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  });

  it('refresh divergente não marca V2 nem reaplica banners velhos; o sinal de V2 recupera a ordem nova', async () => {
    const { fetchPublicCatalogSnapshotFresh } = await import('../../src/app/utils/publicCatalogApi');
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    // Estado inicial coerente em V1: callable e settings concordam.
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p1' }], catalogVersion: 100 });
    getPublicSettings.mockResolvedValue({ exists: () => true, data: () => SETTINGS_V1 });

    const applySnapshot = vi.fn();
    const applyStorefrontSettings = vi.fn();
    const controller = createCatalogRefreshController({
      fetchInitial: () => fetchPublicCatalogSnapshotFresh(),
      fetchFresh: (version) => fetchPublicCatalogSnapshotFresh({ version }),
      applySnapshot,
      applyStorefrontSettings,
      isMounted: () => true,
    });

    // Carga inicial: banners V1 aplicados e V1 marcada como aplicada.
    await controller.startInitialLoad();
    expect(applyStorefrontSettings).toHaveBeenCalledTimes(1);
    expect(applyStorefrontSettings).toHaveBeenLastCalledWith(SETTINGS_V1);
    expect(controller.getAppliedVersion()).toBe(100);

    // Linha de base do listener.
    controller.onVersion(100);

    // Salvamento leva o catálogo a V2. No refresh, o callable já responde
    // em V2, mas a leitura de settings é a de ANTES do salvamento (V1):
    // snapshot divergente.
    getPublicProductsWithVersion.mockResolvedValue({ products: [{ id: 'p1' }, { id: 'p2' }], catalogVersion: 200 });
    getPublicSettings.mockResolvedValue({ exists: () => true, data: () => SETTINGS_V1 });

    controller.onVersion(200);
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));

    // Os produtos de V2 são exibidos, MAS: V2 NÃO foi marcada como
    // aplicada e os banners de V1 NÃO foram reaplicados como conteúdo
    // confirmado de V2 (nenhuma nova chamada a applyStorefrontSettings).
    expect(controller.getAppliedVersion()).toBe(100);
    expect(applyStorefrontSettings).toHaveBeenCalledTimes(1);

    // A leitura de settings alcança o salvamento (agora concorda em V2) e
    // o safety net repete o sinal de V2: como V2 nunca foi aplicada, o
    // refresh busca de novo e aplica a ordem nova dos banners.
    getPublicSettings.mockResolvedValue({ exists: () => true, data: () => SETTINGS_V2 });
    controller.onVersion(200, { retryIfUnapplied: true });

    await vi.waitFor(() => expect(applyStorefrontSettings).toHaveBeenCalledTimes(2));
    expect(applyStorefrontSettings).toHaveBeenLastCalledWith(SETTINGS_V2);
    expect(controller.getAppliedVersion()).toBe(200);
  });
});
