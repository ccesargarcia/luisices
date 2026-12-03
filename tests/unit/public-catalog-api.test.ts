import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getPublicProducts, getPublicSettings } = vi.hoisted(() => ({
  getPublicProducts: vi.fn(),
  getPublicSettings: vi.fn(),
}));

vi.mock('../../src/app/utils/betaHost', () => ({
  getEdgePublicApiUrl: (path: string) => `https://api.test${path}`,
}));

vi.mock('../../src/services/firebaseCatalogOrderService', () => ({
  firebaseCatalogOrderService: { getPublicCatalogProducts: getPublicProducts },
}));

vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => args,
  getDoc: getPublicSettings,
}));

vi.mock('../../src/lib/firebase', () => ({ db: {} }));

describe('public catalog snapshot', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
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

  it('uses the existing GCP product fallback and public Firestore settings when the edge API fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    getPublicProducts.mockResolvedValue([{ id: 'fallback-product' }]);
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogBanner: 'https://cdn.test/fallback-banner.jpg' }),
    });
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    await expect(getPublicCatalogSnapshot()).resolves.toEqual({
      products: [{ id: 'fallback-product' }],
      storefrontSettings: { catalogBanner: 'https://cdn.test/fallback-banner.jpg' },
    });
    expect(getPublicProducts).toHaveBeenCalledOnce();
    expect(getPublicSettings).toHaveBeenCalledOnce();
  });

  it('uses Firebase Emulator fixtures without requesting the Edge API', async () => {
    vi.stubEnv('VITE_USE_FIREBASE_EMULATOR', 'true');
    vi.stubGlobal('fetch', vi.fn());
    getPublicProducts.mockResolvedValue([{ id: 'emulator-product' }]);
    getPublicSettings.mockResolvedValue({
      exists: () => true,
      data: () => ({ catalogBanner: 'https://cdn.test/emulator-banner.jpg' }),
    });
    const { getPublicCatalogSnapshot } = await import('../../src/app/utils/publicCatalogApi');

    await expect(getPublicCatalogSnapshot()).resolves.toEqual({
      products: [{ id: 'emulator-product' }],
      storefrontSettings: { catalogBanner: 'https://cdn.test/emulator-banner.jpg' },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(getPublicProducts).toHaveBeenCalledOnce();
    expect(getPublicSettings).toHaveBeenCalledOnce();
  });
});
