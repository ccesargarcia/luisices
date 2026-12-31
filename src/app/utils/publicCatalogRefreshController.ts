import {
  normalizeCatalogVersion,
  type CatalogVersionToken,
  type PublicCatalogSnapshot,
} from './publicCatalogApi';

export interface CatalogRefreshControllerOptions {
  fetchInitial: () => Promise<PublicCatalogSnapshot>;
  fetchFresh: () => Promise<PublicCatalogSnapshot>;
  applySnapshot: (snapshot: PublicCatalogSnapshot, appliedVersion: CatalogVersionToken | null) => void;
  onInitialError?: (error: unknown) => void;
  onRefreshError?: (error: unknown, targetVersion: CatalogVersionToken) => void;
  isMounted: () => boolean;
}

export interface CatalogRefreshController {
  startInitialLoad: () => Promise<void>;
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
    fetchFresh,
    applySnapshot,
    onInitialError,
    onRefreshError,
    isMounted,
  } = options;

  let hasBaselineVersion = false;
  let lastSeenVersion: CatalogVersionToken | null = null;
  let appliedVersion: CatalogVersionToken | null = null;
  let inFlight = false;
  let hasPending = false;
  let pendingVersion: CatalogVersionToken | null = null;
  let latestSeq = 0;

  const flushPending = () => {
    if (!isMounted() || !hasPending) return;
    const nextVersion = pendingVersion;
    hasPending = false;
    pendingVersion = null;
    if (nextVersion !== null && nextVersion !== appliedVersion) {
      void runRefresh(nextVersion);
    }
  };

  const runRefresh = async (targetVersion: CatalogVersionToken): Promise<void> => {
    const seq = ++latestSeq;
    inFlight = true;

    try {
      const snapshot = await fetchFresh();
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
          return;
        }
        appliedVersion = responseVersion;
        applySnapshot(snapshot, responseVersion);
        return;
      }

      // Degradação graciosa (transição pré-Fase 2): sem catalogVersion no payload, vale só a guarda de sequência.
      appliedVersion = targetVersion;
      applySnapshot(snapshot, targetVersion);
    } catch (error) {
      if (!isMounted()) return;
      onRefreshError?.(error, targetVersion);
    } finally {
      if (seq === latestSeq) {
        inFlight = false;
        flushPending();
      }
    }
  };

  const startInitialLoad = async (): Promise<void> => {
    const seq = ++latestSeq;
    inFlight = true;

    try {
      const snapshot = await fetchInitial();
      if (!isMounted()) return;
      if (seq !== latestSeq) return;

      const responseVersion = normalizeCatalogVersion(snapshot.catalogVersion);
      if (!hasBaselineVersion && responseVersion !== null) {
        hasBaselineVersion = true;
        lastSeenVersion = responseVersion;
      }
      appliedVersion = responseVersion;
      applySnapshot(snapshot, responseVersion);
    } catch (error) {
      if (!isMounted()) return;
      if (seq === latestSeq) {
        onInitialError?.(error);
      }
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
      // Se o fetch inicial já concluiu com outra versão, precisa atualizar.
      if (!inFlight && appliedVersion !== null && appliedVersion !== normalized) {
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

  return {
    startInitialLoad,
    onVersion,
    getAppliedVersion: () => appliedVersion,
  };
}
