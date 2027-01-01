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

  it('aplica configurações públicas junto com o catálogo no refresh em tempo real', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');
    const applySnapshot = vi.fn();
    const applyStorefrontSettings = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1' }],
      storefrontSettings: { catalogBanners: [{ id: 'banner-a' }], catalogBannerAutoPlay: true },
      catalogVersion: 20,
    });
    const fetchFresh = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1' }],
      storefrontSettings: { catalogBanners: [{ id: 'banner-b' }], catalogBannerAutoPlay: false },
      catalogVersion: 21,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      applyStorefrontSettings,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(20);
    controller.onVersion(21);
    await vi.waitFor(() => expect(applyStorefrontSettings).toHaveBeenCalledTimes(2));

    expect(applyStorefrontSettings).toHaveBeenNthCalledWith(1, { catalogBanners: [{ id: 'banner-a' }], catalogBannerAutoPlay: true });
    expect(applyStorefrontSettings).toHaveBeenNthCalledWith(2, { catalogBanners: [{ id: 'banner-b' }], catalogBannerAutoPlay: false });
    expect(applySnapshot).toHaveBeenCalledTimes(2);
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

  it('(P2-a) primeira versão emitida durante a carga inicial reconcilia sem regredir e aplica a mais nova', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveInitial!: (value: PublicCatalogSnapshot) => void;
    const initialPromise = new Promise<PublicCatalogSnapshot>((resolve) => {
      resolveInitial = resolve;
    });

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockReturnValue(initialPromise);
    const fetchFresh = vi.fn<(version: number | string) => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'v101-fresh' }],
      catalogVersion: 101,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    const initialLoad = controller.startInitialLoad();

    // Listener emite v101 enquanto a carga inicial (que vai trazer v100) ainda está em voo
    controller.onVersion(101);

    // Carga inicial resolve com v100 atrasada -> não deve aplicar v100 nem perder v101
    resolveInitial({
      products: [{ id: 'p1', status: 'v100-stale' }],
      catalogVersion: 100,
    });
    await initialLoad;

    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(1));
    expect(fetchFresh).toHaveBeenCalledTimes(1);
    expect(fetchFresh).toHaveBeenCalledWith(101);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 101, products: [expect.objectContaining({ status: 'v101-fresh' })] }),
      101,
    );
  });

  it('(P2-b) fallback inicial tardio não sobrescreve v102 já aplicada nem marca erro após recuperação', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveFallback!: (value: PublicCatalogSnapshot) => void;
    const fallbackPromise = new Promise<PublicCatalogSnapshot>((resolve) => {
      resolveFallback = resolve;
    });

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockRejectedValue(new Error('edge down'));
    const fetchInitialFallback = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockReturnValue(fallbackPromise);
    const fetchFresh = vi.fn<(version: number | string) => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'v102-fresh' }],
      catalogVersion: 102,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchInitialFallback,
      fetchFresh,
      applySnapshot,
      onInitialError,
      isMounted: () => true,
    });

    const initialLoad = controller.startInitialLoad();
    await vi.waitFor(() => expect(fetchInitialFallback).toHaveBeenCalledTimes(1));

    // Listener emite v102 enquanto o fallback inicial ainda está pendente
    controller.onVersion(102);

    // Fallback resolve com dados velhos (v100) -> não deve sobrescrever nem bloquear v102
    resolveFallback({
      products: [{ id: 'p1', status: 'v100-fallback' }],
      catalogVersion: 100,
    });
    await initialLoad;

    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(1));
    expect(onInitialError).not.toHaveBeenCalled();
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 102, products: [expect.objectContaining({ status: 'v102-fresh' })] }),
      102,
    );
  });

  it('(P2-b2) erro tardio do fallback inicial não marca erro quando existe versão mais nova pendente', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let rejectFallback!: (err: unknown) => void;
    const fallbackPromise = new Promise<PublicCatalogSnapshot>((_resolve, reject) => {
      rejectFallback = reject;
    });

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockRejectedValue(new Error('edge down'));
    const fetchInitialFallback = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockReturnValue(fallbackPromise);
    const fetchFresh = vi.fn<(version: number | string) => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', status: 'v103-recovered' }],
      catalogVersion: 103,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchInitialFallback,
      fetchFresh,
      applySnapshot,
      onInitialError,
      isMounted: () => true,
    });

    const initialLoad = controller.startInitialLoad();
    await vi.waitFor(() => expect(fetchInitialFallback).toHaveBeenCalledTimes(1));

    controller.onVersion(103);
    rejectFallback(new Error('fallback down'));
    await initialLoad;

    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(1));
    expect(onInitialError).not.toHaveBeenCalled();
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 103 }),
      103,
    );
  });

  it('(Correção 2 - erro de rede) finaliza carga inicial exatamente uma vez quando refresh de reconciliação rejeita e permite retry futuro', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveInitial!: (value: PublicCatalogSnapshot) => void;
    const initialPromise = new Promise<PublicCatalogSnapshot>((resolve) => {
      resolveInitial = resolve;
    });

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const onRefreshError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockReturnValue(initialPromise);
    const fetchFresh = vi.fn<(version: number | string) => Promise<PublicCatalogSnapshot>>()
      .mockRejectedValueOnce(new Error('network down during reconciliation'));

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      onInitialError,
      onRefreshError,
      isMounted: () => true,
    });

    const initialLoad = controller.startInitialLoad();
    controller.onVersion(101);
    resolveInitial({ products: [{ id: 'p1', status: 'v100-stale' }], catalogVersion: 100 });
    await initialLoad;

    // A carga inicial DEVE finalizar (sair do skeleton) mesmo com erro de rede na reconciliação
    await vi.waitFor(() => expect(onInitialError).toHaveBeenCalledTimes(1));
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(onRefreshError).not.toHaveBeenCalled();
    expect(controller.getAppliedVersion()).toBeNull();

    // Retry posterior (ex.: safety net visibilitychange) continua vivo e recupera sem chamar onInitialError de novo
    fetchFresh.mockResolvedValueOnce({ products: [{ id: 'p1', status: 'v101-recovered' }], catalogVersion: 101 });
    controller.onVersion(101, { retryIfUnapplied: true });
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(1));
    expect(onInitialError).toHaveBeenCalledTimes(1);
    expect(controller.getAppliedVersion()).toBe(101);
  });

  it('(Correção 2 - descarte R6) finaliza carga inicial exatamente uma vez quando refresh de reconciliação devolve versão divergente', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveInitial!: (value: PublicCatalogSnapshot) => void;
    const initialPromise = new Promise<PublicCatalogSnapshot>((resolve) => {
      resolveInitial = resolve;
    });

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockReturnValue(initialPromise);
    const fetchFresh = vi.fn<(version: number | string) => Promise<PublicCatalogSnapshot>>().mockResolvedValueOnce({
      products: [{ id: 'p1', status: 'stale-99' }],
      catalogVersion: 99,
    });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      onInitialError,
      isMounted: () => true,
    });

    const initialLoad = controller.startInitialLoad();
    controller.onVersion(101);
    resolveInitial({ products: [{ id: 'p1', status: 'v100-stale' }], catalogVersion: 100 });
    await initialLoad;

    await vi.waitFor(() => expect(onInitialError).toHaveBeenCalledTimes(1));
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(controller.getAppliedVersion()).toBeNull();
  });

  it('(Correção 2 - erro após coalescência) finaliza carga inicial apenas uma vez no desfecho da última versão pendente', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    let resolveInitial!: (value: PublicCatalogSnapshot) => void;
    let rejectFirstRefresh!: (err: unknown) => void;
    const initialPromise = new Promise<PublicCatalogSnapshot>((resolve) => { resolveInitial = resolve; });
    const firstRefreshPromise = new Promise<PublicCatalogSnapshot>((_resolve, reject) => { rejectFirstRefresh = reject; });

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const onRefreshError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockReturnValue(initialPromise);
    const fetchFresh = vi.fn<(version: number | string) => Promise<PublicCatalogSnapshot>>()
      .mockReturnValueOnce(firstRefreshPromise)
      .mockRejectedValueOnce(new Error('network down on v102'));

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      onInitialError,
      onRefreshError,
      isMounted: () => true,
    });

    const initialLoad = controller.startInitialLoad();
    controller.onVersion(101);
    resolveInitial({ products: [{ id: 'p1', status: 'v100' }], catalogVersion: 100 });
    await initialLoad;

    // Enquanto v101 está em voo, chega v102 (coalescida)
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(1));
    controller.onVersion(102);

    // v101 falha, mas há v102 pendente -> não deve finalizar erro antes de tentar v102
    rejectFirstRefresh(new Error('network down on v101'));

    // v102 também falha -> agora sim finaliza exatamente uma vez
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onInitialError).toHaveBeenCalledTimes(1));
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(onRefreshError).not.toHaveBeenCalled();
    expect(controller.getAppliedVersion()).toBeNull();
  });

  it('(g) (P2 #502) refresh com snapshot NÃO confirmado exibe, mas NÃO aplica a versão alvo nem mata o retry', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', name: 'Caderno', status: 'active' }],
      catalogVersion: 111,
    });
    const fetchFresh = vi.fn<(version: unknown) => Promise<PublicCatalogSnapshot>>()
      .mockResolvedValueOnce({
        // Fallback sem versão pareada: produtos possivelmente velhos, marcados.
        products: [{ id: 'p1', name: 'Caderno', status: 'active' }],
        versionUnconfirmed: true,
      } as PublicCatalogSnapshot)
      .mockResolvedValueOnce({
        products: [{ id: 'p1', name: 'Caderno', status: 'paused' }],
        catalogVersion: 222,
      });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    expect(controller.getAppliedVersion()).toBe(111);

    controller.onVersion(111); // baseline
    controller.onVersion(222); // refresh servido pelo fallback não confirmado
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(2));

    // Exibiu os produtos, mas SEM carimbar 222: a versão aplicada segue 111
    // (o seed recebe 111 e não é regravado como 222).
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ versionUnconfirmed: true }),
      111,
    );
    expect(controller.getAppliedVersion()).toBe(111);

    // A rede de segurança/retry continua capaz de recuperar a 222.
    controller.onVersion(222, { retryIfUnapplied: true });
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(controller.getAppliedVersion()).toBe(222));
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 222 }),
      222,
    );
  });

  it('(h) (Núcleo A item 18) carga inicial falha por completo → appliedVersion null → a 1ª emissão NÃO é baseline: dispara o refresh da versão', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>()
      .mockRejectedValue(new Error('rede indisponível'));
    const fetchFresh = vi.fn<(version: unknown) => Promise<PublicCatalogSnapshot>>()
      .mockResolvedValue({
        products: [{ id: 'p9', name: 'Caneca', status: 'active' }],
        catalogVersion: 777,
      });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      onInitialError,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    expect(onInitialError).toHaveBeenCalledTimes(1);
    expect(controller.getAppliedVersion()).toBeNull();
    expect(applySnapshot).not.toHaveBeenCalled();

    // Sem o conserto, esta emissão seria consumida como baseline e a
    // vitrine ficaria presa no erro com appliedVersion nula.
    controller.onVersion(777);
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(applySnapshot).toHaveBeenCalledTimes(1));
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 777 }),
      777,
    );
    expect(controller.getAppliedVersion()).toBe(777);
  });

  it('(i) (Núcleo A item 18) snapshot inicial SEM versão (appliedVersion null) → a 1ª emissão dispara o refresh', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1', name: 'Caderno', status: 'active' }],
      // sem catalogVersion: transição/fallback sem versão pareada
    } as PublicCatalogSnapshot);
    const fetchFresh = vi.fn<(version: unknown) => Promise<PublicCatalogSnapshot>>()
      .mockResolvedValue({
        products: [{ id: 'p2', name: 'Agenda', status: 'active' }],
        catalogVersion: 50,
      });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    expect(controller.getAppliedVersion()).toBeNull();

    controller.onVersion(50);
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(controller.getAppliedVersion()).toBe(50));
  });

  it('(j) (Núcleo A item 18, regressão) baseline normal: appliedVersion definida e MESMA versão na 1ª emissão NÃO dispara refresh', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>().mockResolvedValue({
      products: [{ id: 'p1' }],
      catalogVersion: 42,
    });
    const fetchFresh = vi.fn<(version: unknown) => Promise<PublicCatalogSnapshot>>()
      .mockResolvedValue({ products: [{ id: 'p1' }], catalogVersion: 43 });

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    controller.onVersion(42);
    await Promise.resolve();
    expect(fetchFresh).not.toHaveBeenCalled();

    controller.onVersion(43);
    await vi.waitFor(() => expect(fetchFresh).toHaveBeenCalledTimes(1));
  });

  it('(k) (Núcleo A item 18) retryInitialLoad reexecuta a carga inicial após o erro (botão tentar de novo)', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>()
      .mockRejectedValueOnce(new Error('rede caiu'))
      .mockResolvedValue({ products: [{ id: 'p7' }], catalogVersion: 9 });
    const fetchFresh = vi.fn<(version: unknown) => Promise<PublicCatalogSnapshot>>();

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchFresh,
      applySnapshot,
      onInitialError,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    expect(onInitialError).toHaveBeenCalledTimes(1);
    expect(applySnapshot).not.toHaveBeenCalled();

    await (controller as any).retryInitialLoad();
    expect(fetchInitial).toHaveBeenCalledTimes(2);
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 9 }),
      9,
    );
    expect(controller.getAppliedVersion()).toBe(9);
  });

  it('(l) (Codex #505) retry manual NÃO reutiliza a promise rejeitada memoizada da carga inicial', async () => {
    const { createCatalogRefreshController } = await import('../../src/app/utils/publicCatalogRefreshController');

    const applySnapshot = vi.fn();
    const onInitialError = vi.fn();
    // fetchInitial memoizado como o getPublicCatalogSnapshot de produção:
    // a primeira promise é retida pra sempre — se ela rejeita, toda
    // chamada seguinte devolve a MESMA rejeição sem tocar na rede.
    let networkCalls = 0;
    let memoized: Promise<PublicCatalogSnapshot> | null = null;
    const fetchInitial = vi.fn<() => Promise<PublicCatalogSnapshot>>(() => {
      if (!memoized) {
        networkCalls += 1;
        memoized = Promise.reject(new Error('borda fora do ar'));
      }
      return memoized;
    });
    // Requisição NÃO memoizada (fetchPublicCatalogSnapshotFresh): cada
    // tentativa manual busca de verdade.
    const fetchInitialRetry = vi.fn<() => Promise<PublicCatalogSnapshot>>(async () => {
      networkCalls += 1;
      return { products: [{ id: 'p9' }], catalogVersion: 33 };
    });
    const fetchFresh = vi.fn<(version: unknown) => Promise<PublicCatalogSnapshot>>();

    const controller = createCatalogRefreshController({
      fetchInitial,
      fetchInitialRetry,
      fetchFresh,
      applySnapshot,
      onInitialError,
      isMounted: () => true,
    });

    await controller.startInitialLoad();
    expect(onInitialError).toHaveBeenCalledTimes(1);
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(networkCalls).toBe(1);

    await controller.retryInitialLoad();
    // O retry foi à rede de novo PELA requisição fresh (não pela promise
    // memoizada rejeitada) e a vitrine recuperou.
    expect(fetchInitialRetry).toHaveBeenCalledTimes(1);
    expect(networkCalls).toBe(2);
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ catalogVersion: 33 }),
      33,
    );
    expect(controller.getAppliedVersion()).toBe(33);
  });
});
