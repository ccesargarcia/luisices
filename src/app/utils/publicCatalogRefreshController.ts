import {
  normalizeCatalogVersion,
  type CatalogVersionToken,
  type PublicCatalogSnapshot,
} from './publicCatalogApi';

export interface CatalogRefreshControllerOptions {
  fetchInitial: () => Promise<PublicCatalogSnapshot>;
  /**
   * Requisição NÃO memoizada usada SOMENTE no retry manual
   * (retryInitialLoad). A carga inicial automática pode reusar a promise
   * memoizada de getPublicCatalogSnapshot — mas ela retém a rejeição pra
   * sempre, então o "tentar de novo" precisa buscar de verdade (Codex
   * #505). Sem esta opção, o retry reusa fetchInitial.
   */
  fetchInitialRetry?: () => Promise<PublicCatalogSnapshot>;
  fetchInitialFallback?: () => Promise<PublicCatalogSnapshot>;
  fetchFresh: (version: CatalogVersionToken) => Promise<PublicCatalogSnapshot>;
  applyStorefrontSettings?: (settings: Record<string, unknown>) => void;
  applySnapshot: (snapshot: PublicCatalogSnapshot, appliedVersion: CatalogVersionToken | null) => void;
  onInitialError?: (error: unknown) => void;
  onRefreshError?: (error: unknown, targetVersion: CatalogVersionToken) => void;
  isMounted: () => boolean;
}

export interface CatalogRefreshController {
  startInitialLoad: () => Promise<void>;
  retryInitialLoad: () => Promise<void>;
  onVersion: (version: CatalogVersionToken, options?: { retryIfUnapplied?: boolean }) => void;
  getAppliedVersion: () => CatalogVersionToken | null;
}

/**
 * Decides whether a newly applied payload should rewrite the localStorage v2 seed.
 * Prevents stale or identical versions from renewing the 6h TTL.
 */
export function shouldWriteCatalogCacheSeed(
  existingCacheRaw: string | null,
  nextVersion: CatalogVersionToken | null | undefined,
): boolean {
  const normalizedNext = normalizeCatalogVersion(nextVersion);
  if (!existingCacheRaw) return true;

  try {
    const parsed = JSON.parse(existingCacheRaw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return true;
    }
    const existingVersion = normalizeCatalogVersion((parsed as { catalogVersion?: unknown }).catalogVersion);
    if (existingVersion === null) {
      // Migração transparente do formato v2 antigo sem catalogVersion.
      return true;
    }
    if (normalizedNext === null) {
      // Não sobrescreve seed versionado com payload sem versão durante transição.
      return false;
    }
    return existingVersion !== normalizedNext;
  } catch {
    return true;
  }
}

/**
 * Coordinates initial load and realtime catalogVersion-triggered refreshes with:
 * - baseline handling (first listener emission does not duplicate initial fetch)
 * - dedupe by version token (same version never refetches)
 * - single-slot coalescing (at most 1 extra refresh pending during bursts)
 * - sequence-based last-request-wins and version coherence check (R6)
 */
export function createCatalogRefreshController(
  options: CatalogRefreshControllerOptions,
): CatalogRefreshController {
  const {
    fetchInitial,
    fetchInitialRetry,
    fetchInitialFallback,
    fetchFresh,
    applyStorefrontSettings,
    applySnapshot,
    onInitialError,
    onRefreshError,
    isMounted,
  } = options;

  let hasBaselineVersion = false;
  let lastSeenVersion: CatalogVersionToken | null = null;
  let appliedVersion: CatalogVersionToken | null = null;
  let initialLoadFinalized = false;
  let inFlight = false;
  let hasPending = false;
  let pendingVersion: CatalogVersionToken | null = null;
  let latestSeq = 0;

  const applyAcceptedSnapshot = (
    snapshot: PublicCatalogSnapshot,
    version: CatalogVersionToken | null,
  ) => {
    if (snapshot.storefrontSettings) {
      applyStorefrontSettings?.(snapshot.storefrontSettings);
    }
    applySnapshot(snapshot, version);
  };

  const finalizeInitialLoadAsApplied = () => {
    initialLoadFinalized = true;
  };

  const finalizeInitialLoadWithError = (error: unknown) => {
    if (initialLoadFinalized || !isMounted()) return;
    initialLoadFinalized = true;
    onInitialError?.(error);
  };

  const flushPending = () => {
    if (!isMounted() || !hasPending) return;
    const nextVersion = pendingVersion;
    hasPending = false;
    pendingVersion = null;
    if (nextVersion !== null && nextVersion !== appliedVersion) {
      void runRefresh(nextVersion);
      return;
    }
    if (!initialLoadFinalized) {
      finalizeInitialLoadWithError(
        new Error('Carga inicial sem versão aplicável para reconciliação.'),
      );
    }
  };

  const applyInitialOrFallbackSnapshot = (snapshot: PublicCatalogSnapshot) => {
    const responseVersion = normalizeCatalogVersion(snapshot.catalogVersion);

    // Reconciliação com versão já observada durante carga inicial ou fallback em voo (P2-a / P2-b).
    if (hasPending && pendingVersion !== null) {
      if (responseVersion !== null && responseVersion === pendingVersion) {
        hasPending = false;
        pendingVersion = null;
        appliedVersion = responseVersion;
        finalizeInitialLoadAsApplied();
        applyAcceptedSnapshot(snapshot, responseVersion);
      }
      // Se divergir (ou não tiver versão), descarta para não regredir nem sujar o seed;
      // o flushPending() no finally buscará pendingVersion.
      return;
    }

    if (!hasBaselineVersion && responseVersion !== null) {
      hasBaselineVersion = true;
      lastSeenVersion = responseVersion;
    }
    appliedVersion = responseVersion;
    finalizeInitialLoadAsApplied();
    applyAcceptedSnapshot(snapshot, responseVersion);
  };

  const runRefresh = async (targetVersion: CatalogVersionToken): Promise<void> => {
    const seq = ++latestSeq;
    inFlight = true;

    try {
      const snapshot = await fetchFresh(targetVersion);
      if (!isMounted()) return;

      // Last-request-wins: resposta de sequência superada é descartada sem tocar UI nem seed.
      if (seq !== latestSeq) return;

      // Coalescência: se já há versão mais nova aguardando, evita aplicar/gravar seed intermediário.
      if (hasPending && pendingVersion !== null && pendingVersion !== targetVersion) {
        return;
      }

      const responseVersion = normalizeCatalogVersion(snapshot.catalogVersion);
      if (responseVersion !== null) {
        // Guarda de coerência (R6): payload montado sob outra versão é descartado.
        if (responseVersion !== targetVersion) {
          console.warn(
            `Payload de catálogo descartado: esperado versão ${String(targetVersion)}, recebido ${String(responseVersion)}.`,
          );
          if (!initialLoadFinalized && !hasPending) {
            finalizeInitialLoadWithError(
              new Error(
                `Versão divergente na reconciliação inicial: esperado ${String(targetVersion)}, recebido ${String(responseVersion)}.`,
              ),
            );
          }
          return;
        }
        appliedVersion = responseVersion;
        finalizeInitialLoadAsApplied();
        applyAcceptedSnapshot(snapshot, responseVersion);
        return;
      }

      if (snapshot.versionUnconfirmed) {
        // Fallback NÃO confirmado (P2 da #502): os produtos são exibidos,
        // mas a versão alvo NÃO é dada como aplicada — appliedVersion não
        // avança, applySnapshot recebe a versão vigente (o seed não é
        // regravado como a alvo) e listener/retry/safety-net recuperam a
        // alvo depois. Não confundir com a degradação legada abaixo,
        // que é dos payloads primários antigos sem versão.
        finalizeInitialLoadAsApplied();
        applyAcceptedSnapshot(snapshot, appliedVersion);
        return;
      }

      // Degradação graciosa (transição pré-Fase 2): sem catalogVersion no payload, vale só a guarda de sequência.
      appliedVersion = targetVersion;
      finalizeInitialLoadAsApplied();
      applyAcceptedSnapshot(snapshot, targetVersion);
    } catch (error) {
      if (!isMounted()) return;
      if (!initialLoadFinalized) {
        // Se não há versão mais nova pendente, finaliza a carga inicial para sair do skeleton
        // (sem marcar appliedVersion, permitindo nova tentativa via listener/safety net).
        if (!hasPending) {
          finalizeInitialLoadWithError(error);
        }
        return;
      }
      onRefreshError?.(error, targetVersion);
    } finally {
      if (seq === latestSeq) {
        inFlight = false;
        flushPending();
      }
    }
  };

  const runInitialLoad = async (
    fetcher: () => Promise<PublicCatalogSnapshot>,
  ): Promise<void> => {
    const seq = ++latestSeq;
    inFlight = true;

    try {
      const snapshot = await fetcher();
      if (!isMounted() || seq !== latestSeq) return;
      applyInitialOrFallbackSnapshot(snapshot);
    } catch (error) {
      if (!isMounted() || seq !== latestSeq) return;

      if (fetchInitialFallback) {
        try {
          const fallbackSnapshot = await fetchInitialFallback();
          if (!isMounted() || seq !== latestSeq) return;
          applyInitialOrFallbackSnapshot(fallbackSnapshot);
          return;
        } catch (fallbackError) {
          if (!isMounted() || seq !== latestSeq) return;
          if (hasPending) return;
          finalizeInitialLoadWithError(fallbackError);
          return;
        }
      }

      if (hasPending) return;
      finalizeInitialLoadWithError(error);
    } finally {
      if (seq === latestSeq) {
        inFlight = false;
        flushPending();
      }
    }
  };

  const onVersion = (version: CatalogVersionToken, onVersionOptions?: { retryIfUnapplied?: boolean }) => {
    if (!isMounted()) return;
    const normalized = normalizeCatalogVersion(version);
    if (normalized === null) return;

    if (!hasBaselineVersion) {
      hasBaselineVersion = true;
      lastSeenVersion = normalized;
      if (inFlight) {
        // Reconcilia quando startInitialLoad/fallback resolver (evita perder versão mais nova).
        hasPending = true;
        pendingVersion = normalized;
        return;
      }
      // Núcleo A, item 18: com appliedVersion NULA (a carga inicial falhou
      // por completo ou aplicou snapshot sem versão), a 1ª emissão NÃO é
      // baseline — não há versão aplicada pra comparar. Consumir a
      // emissão como baseline deixava a vitrine presa no erro/skeleton
      // sem retry: a versão emitida dispara o refresh da versão vigente.
      if (appliedVersion === null || appliedVersion !== normalized) {
        void runRefresh(normalized);
      }
      return;
    }

    const canRetryUnapplied = Boolean(onVersionOptions?.retryIfUnapplied && appliedVersion !== normalized);
    if (normalized === lastSeenVersion && !canRetryUnapplied) return;
    lastSeenVersion = normalized;

    if (inFlight) {
      hasPending = true;
      pendingVersion = normalized;
      return;
    }

    void runRefresh(normalized);
  };

  const startInitialLoad = async (): Promise<void> => runInitialLoad(fetchInitial);

  const retryInitialLoad = async (): Promise<void> => {
    // Botão "tentar de novo" da vitrine (item 18): reabre a carga inicial.
    // Sem resetar o flag, uma nova falha nunca voltaria a sinalizar
    // onInitialError (finalizeInitialLoadWithError é bloqueado por ele).
    initialLoadFinalized = false;
    // Retry manual busca de verdade: a requisição NÃO memoizada
    // (fetchInitialRetry). Reusar a promise memoizada de
    // getPublicCatalogSnapshot devolveria a rejeição retida sem tocar
    // na borda restaurada (Codex #505).
    await runInitialLoad(fetchInitialRetry ?? fetchInitial);
  };

  return {
    startInitialLoad,
    retryInitialLoad,
    onVersion,
    getAppliedVersion: () => appliedVersion,
  };
}
