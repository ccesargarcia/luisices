import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicCatalogSnapshot } from '../../src/app/utils/publicCatalogApi';

describe('publicCatalogRefreshController (Fase 2B)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('(a) mudança de versão dispara refresh e aplica a lista nova sem reload nem desmontar', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', name: 'Caderno', status: 'active' }],
      catalogVersion: 100,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', name: 'Caderno', status: 'paused' }],
      catalogVersion: 101,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 100, products: [expect.objectContaining({ status: 'active' })] }),
      100,
    );

    // Primeira emissão do listener só fixa a linha de base
    controller.onVersion(100);
    await Promise.resolve();
    expect(fetchFresh).not.toHaveBeenCalled();

    // Mudança de versão dispara refresh fresh e aplica nova lista
    controller.onVersion(101);
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));
    expect(fetchFresh).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 101, products: [expect.objectContaining({ status: 'paused' })] }),
      101,
    );
  });

  it('(b) mesma versão não dispara refetch', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1' }],
      catalogVersion: 200,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>();

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(200);
    controller.onVersion(200);
    controller.onVersion(200);
    await Promise.resolve();

    expect(fetchFresh).not.toHaveBeenCalled();
    expect(applySnapshot).toHaveBeenCalledTimes(1);
  });

  it('(c) resposta fora de ordem (versão anterior / divergente) é descartada sem aplicar', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'active' }],
      catalogVersion: 300,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      // Resposta velha montada sob versão anterior (corrida R6)
      products: [{ id: 'p1', status: 'old-stale' }],
      catalogVersion: 299,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(300);
    controller.onVersion(301);

    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    // Não deve ter aplicado o payload 299
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 300 }),
      300,
    );
  });

  it('(c2) resposta fora de ordem de fetch tardio é descartada (last-request-wins por sequência)', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveV1!: (value: PublicCatalogSnapshot) => void;
    let resolveV2!: (value: PublicCatalogSnapshot) => void;
    const pV1 = new Promise<PublicCatalogSnapshot>((resolve) => { resolveV1 = resolve; });
    const pV2 = new Promise<PublicCatalogSnapshot>((resolve) => { resolveV2 = resolve; });

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'initial' }],
      catalogVersion: 1,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>()
      .mockReturnValueOnce(pV1)
      .mockReturnValueOnce(pV2);

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(1);

    // Dispara V2, e enquanto V2 está em voo chega V3 (coalescido)
    controller.onVersion(2);
    controller.onVersion(3);
    expect(fetchFresh).toHaveBeenCalledTimes(1);

    // V2 resolve depois que V3 já foi pedido -> não deve aplicar V2, deve disparar V3
    resolveV1({ products: [{ id: 'p1', status: 'v2-stale' }], catalogVersion: 2 });
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(2));
    expect(applySnapshot).toHaveBeenCalledTimes(1);

    resolveV2({ products: [{ id: 'p1', status: 'v3-fresh' }], catalogVersion: 3 });
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 3, products: [expect.objectContaining({ status: 'v3-fresh' })] }),
      3,
    );
  });

  it('(d) seed com payload velho ou mesma versão NÃO é regravado (TTL de 6h não renova)', async () => {
    const { shouldWriteCatalogCacheSeed } = await import('../../src/app/utils/publicCatalogRefreshController');

    // Sem seed prévio -> grava
    expect(shouldWriteCatalogCacheSeed(null, 100)).toBe(true);

    // Seed legado v2 sem catalogVersion -> migra e grava
    expect(shouldWriteCatalogCacheSeed(JSON.stringify({ version: 2, savedAt: 1000, products: [] }), 100)).toBe(true);

    // Mesmo catalogVersion -> NÃO regrava (não renova TTL)
    expect(
      shouldWriteCatalogCacheSeed(JSON.stringify({ version: 2, savedAt: 1000, catalogVersion: 100, products: [] }), 100),
    ).toBe(false);

    // Payload sem versão quando já existe seed versionado -> NÃO regrava
    expect(
      shouldWriteCatalogCacheSeed(JSON.stringify({ version: 2, savedAt: 1000, catalogVersion: 100, products: [] }), null),
    ).toBe(false);

    // Nova versão -> grava e renova
    expect(
      shouldWriteCatalogCacheSeed(JSON.stringify({ version: 2, savedAt: 1000, catalogVersion: 100, products: [] }), 101),
    ).toBe(true);
  });

  it('(e) rajada de mudanças coalesce em no máximo 1 refresh extra pendente', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveFirst!: (value: PublicCatalogSnapshot) => void;
    let resolveExtra!: (value: PublicCatalogSnapshot) => void;
    const first = new Promise<PublicCatalogSnapshot>((resolve) => { resolveFirst = resolve; });
    const extra = new Promise<PublicCatalogSnapshot>((resolve) => { resolveExtra = resolve; });

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'v1' }],
      catalogVersion: 10,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(extra);

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(10);

    // Rajada: 11 dispara; 12, 13, 14, 15 chegam enquanto 11 está em voo
    controller.onVersion(11);
    controller.onVersion(12);
    controller.onVersion(13);
    controller.onVersion(14);
    controller.onVersion(15);

    expect(fetchFresh).toHaveBeenCalledTimes(1);

    resolveFirst({ products: [{ id: 'p1', status: 'v11' }], catalogVersion: 11 });
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(2));

    resolveExtra({ products: [{ id: 'p1', status: 'v15' }], catalogVersion: 15 });
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));

    // Apenas 1 refresh extra (2 no total: 11 e 15), nunca 5!
    expect(fetchFresh).toHaveBeenCalledTimes(2);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 15 }),
      15,
    );
  });

  it('(f) erro de refresh mantém a lista exibida e não chama onInitialError', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const onRefreshError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'active' }],
      catalogVersion: 50,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>()
      .mockRejectedValueOnce(new Error('network blip'));

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      onInitialError,
      onRefreshError,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(50);
    controller.onVersion(51);

    await vi.waitFor(() => expect(onRefreshError).toHaveBeenCalledTimes(1));
    expect(onInitialError).not.toHaveBeenCalled();
    expect(applySnapshot).toHaveBeenCalledTimes(1);

    // Safety net (visibilitychange throttled) pode tentar novamente a versão não aplicada
    fetchFresh.mockResolvedValueOnce({
      products: [{ id: 'p1', status: 'paused' }],
      catalogVersion: 51,
    });
    controller.onVersion(51, { retryIfUnapplied: true });
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 51 }),
      51,
    );
  });

  it('(g) payload sem catalogVersion (transição pré-Fase 2) degrada para sequência-only', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'v1' }],
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'v2' }],
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(10);
    controller.onVersion(11);

    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ products: [expect.objectContaining({ status: 'v2' })] }),
      11,
    );
  });
});
