import { getEdgePublicApiUrl } from './betaHost';
import { normalizeCatalogVersion, type CatalogVersionToken } from './publicCatalogApi';

export const SLOW_THRESHOLD_MS = 2_000;
export const TIMEOUT_MS = 30_000;
export const POLL_INTERVAL_MS = 750;
export const DISMISS_AFTER_MS = 6_000;
/**
 * Teto das leituras/sondas pontuais do selo (Núcleo A, item 19): uma
 * promise que nunca assenta (getDoc/fetch com a conexão zumbi) não pode
 * prender o track() antes de armar os timers nem o retry() com
 * `retrying` preso. Estoura o teto ⇒ a leitura conta como FALHADA e o
 * fluxo segue pelos caminhos de recuperação existentes.
 */
export const READ_TIMEOUT_MS = 10_000;
export const BULK_PROPAGATION_KEY = '__bulk__';

export type PropagationStatus = 'propagating' | 'slow' | 'confirmed' | 'unconfirmed';

export interface PropagationTrackMeta {
  kind: 'single' | 'bulk';
  label?: string;
  count?: number;
}

export interface PropagationEntry {
  key: string;
  kind: 'single' | 'bulk';
  label?: string;
  count?: number;
  status: PropagationStatus;
  expectedVersion: CatalogVersionToken | null;
  startedAt: number;
  elapsedMs: number;
  retrying: boolean;
}

export interface CatalogPropagationControllerOptions {
  readTargetVersion: () => Promise<CatalogVersionToken | null>;
  probeEdgeVersion: (version: CatalogVersionToken) => Promise<CatalogVersionToken | null>;
  onChange: (entries: Record<string, PropagationEntry>) => void;
  now?: () => number;
  slowThresholdMs?: number;
  timeoutMs?: number;
  pollIntervalMs?: number;
  dismissAfterMs?: number;
  readTimeoutMs?: number;
}

export interface CatalogPropagationController {
  track: (key: string, meta: PropagationTrackMeta, knownVersion?: CatalogVersionToken | null) => Promise<void>;
  retry: (key: string) => Promise<void>;
  cancel: (key: string) => void;
  dispose: () => void;
  getEntries: () => Record<string, PropagationEntry>;
}

/** Formats elapsed propagation time in pt-BR seconds with 1 decimal (e.g. "1,2s"). */
export function formatPropagationElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, elapsedMs) / 1000;
  return `${seconds.toFixed(1).replace('.', ',')}s`;
}

/**
 * Edge-only version probe used by the admin propagation badge.
 * Never falls back to Firestore and never invokes a Cloud Function:
 * only an actual echo from the public edge payload confirms "na loja".
 */
export async function probeEdgeCatalogVersion(
  version: CatalogVersionToken,
): Promise<CatalogVersionToken | null> {
  if (import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true') {
    throw new Error('Sonda de borda indisponível no modo Firebase Emulator.');
  }
  const path = `/api/public-catalog-products?v=${encodeURIComponent(String(version))}`;
  const response = await fetch(getEdgePublicApiUrl(path), {
    method: 'GET',
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Falha ao sondar borda (${response.status}).`);
  }
  const data = await response.json();
  return normalizeCatalogVersion(data?.catalogVersion);
}

interface InternalTimers {
  slowTimer: ReturnType<typeof setTimeout> | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setTimeout> | null;
  dismissTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Pure per-operation state machine for catalog propagation feedback:
 * - Reads storeSettings/public once after write completes to annotate expectedVersion V.
 * - Polls the edge payload (?v=V, cache: 'no-store') until echoed catalogVersion === V (strict equality).
 * - Transitions: propagating -> slow (2s) -> unconfirmed (30s), or confirmed (auto-dismiss 6s after confirmation).
 * - retry(key) performs a single manual probe without rewriting or restarting the polling loop.
 * - Concurrent operations on distinct keys are completely isolated; same-key ops supersede previous timers.
 */
export function createCatalogPropagationController(
  options: CatalogPropagationControllerOptions,
): CatalogPropagationController {
  const {
    readTargetVersion,
    probeEdgeVersion,
    onChange,
    now = () => Date.now(),
    slowThresholdMs = SLOW_THRESHOLD_MS,
    timeoutMs = TIMEOUT_MS,
    pollIntervalMs = POLL_INTERVAL_MS,
    dismissAfterMs = DISMISS_AFTER_MS,
    readTimeoutMs = READ_TIMEOUT_MS,
  } = options;

  let disposed = false;
  let seq = 0;
  let cycleSeq = 0;
  const entries = new Map<string, PropagationEntry>();
  const opIds = new Map<string, number>();
  const pollCyclesByKey = new Map<string, number>();
  const timersByKey = new Map<string, InternalTimers>();

  const snapshot = (): Record<string, PropagationEntry> => {
    const result: Record<string, PropagationEntry> = {};
    for (const [key, entry] of entries.entries()) {
      result[key] = { ...entry };
    }
    return result;
  };

  const emit = () => {
    if (disposed) return;
    onChange(snapshot());
  };

  const clearKeyTimers = (key: string) => {
    const timers = timersByKey.get(key);
    if (!timers) return;
    if (timers.slowTimer !== null) clearTimeout(timers.slowTimer);
    if (timers.timeoutTimer !== null) clearTimeout(timers.timeoutTimer);
    if (timers.pollTimer !== null) clearTimeout(timers.pollTimer);
    if (timers.dismissTimer !== null) clearTimeout(timers.dismissTimer);
    timersByKey.delete(key);
  };

  const isCurrentOp = (key: string, opId: number): boolean => (
    !disposed && opIds.get(key) === opId && entries.has(key)
  );

  // Corrida com teto (item 19): rejeita se a leitura não assentar em
  // readTimeoutMs; o timer é limpo assim que a leitura assenta.
  const withReadCeiling = <T,>(read: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Leitura do selo de propagação excedeu o teto de ${readTimeoutMs}ms.`));
    }, readTimeoutMs);
    let pending: Promise<T>;
    try {
      pending = read();
    } catch (error) {
      clearTimeout(timer);
      reject(error);
      return;
    }
    pending.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });

  const isCurrentPollCycle = (key: string, opId: number, cycleId: number): boolean => {
    if (!isCurrentOp(key, opId) || pollCyclesByKey.get(key) !== cycleId) return false;
    const entry = entries.get(key);
    return Boolean(entry && (entry.status === 'propagating' || entry.status === 'slow'));
  };

  const confirmEntry = (key: string, opId: number) => {
    if (!isCurrentOp(key, opId)) return;
    const entry = entries.get(key)!;
    clearKeyTimers(key);
    pollCyclesByKey.delete(key);
    const elapsedMs = Math.max(0, now() - entry.startedAt);
    entries.set(key, {
      ...entry,
      status: 'confirmed',
      elapsedMs,
      retrying: false,
    });
    const dismissTimer = setTimeout(() => {
      if (!isCurrentOp(key, opId)) return;
      clearKeyTimers(key);
      entries.delete(key);
      opIds.delete(key);
      pollCyclesByKey.delete(key);
      emit();
    }, dismissAfterMs);
    timersByKey.set(key, {
      slowTimer: null,
      timeoutTimer: null,
      pollTimer: null,
      dismissTimer,
    });
    emit();
  };

  const markUnconfirmed = (key: string, opId: number) => {
    if (!isCurrentOp(key, opId)) return;
    const entry = entries.get(key)!;
    clearKeyTimers(key);
    pollCyclesByKey.delete(key);
    entries.set(key, {
      ...entry,
      status: 'unconfirmed',
      elapsedMs: Math.max(0, now() - entry.startedAt),
      retrying: false,
    });
    emit();
  };

  const scheduleNextPoll = (
    key: string,
    opId: number,
    cycleId: number,
    expectedVersion: CatalogVersionToken,
  ) => {
    if (!isCurrentPollCycle(key, opId, cycleId)) return;

    const timers = timersByKey.get(key);
    if (!timers) return;
    if (timers.pollTimer !== null) clearTimeout(timers.pollTimer);

    timers.pollTimer = setTimeout(() => {
      void runPoll(key, opId, cycleId, expectedVersion);
    }, pollIntervalMs);
  };

  const runPoll = async (
    key: string,
    opId: number,
    cycleId: number,
    expectedVersion: CatalogVersionToken,
  ) => {
    if (!isCurrentPollCycle(key, opId, cycleId)) return;

    try {
      const echoed = normalizeCatalogVersion(await probeEdgeVersion(expectedVersion));
      if (!isCurrentPollCycle(key, opId, cycleId)) return;
      // Strict token equality: never compare magnitude.
      if (echoed !== null && echoed === expectedVersion) {
        confirmEntry(key, opId);
        return;
      }
    } catch {
      // Transient error during polling keeps waiting until the 30s ceiling.
      if (!isCurrentPollCycle(key, opId, cycleId)) return;
    }

    scheduleNextPoll(key, opId, cycleId, expectedVersion);
  };

  const track = async (
    key: string,
    meta: PropagationTrackMeta,
    knownVersion?: CatalogVersionToken | null,
  ): Promise<void> => {
    if (disposed) return;
    clearKeyTimers(key);
    const opId = ++seq;
    opIds.set(key, opId);
    const startedAt = now();

    entries.set(key, {
      key,
      kind: meta.kind,
      label: meta.label,
      count: meta.count,
      status: 'propagating',
      expectedVersion: knownVersion !== undefined ? normalizeCatalogVersion(knownVersion) : null,
      startedAt,
      elapsedMs: 0,
      retrying: false,
    });
    emit();

    let expectedVersion: CatalogVersionToken | null;
    if (knownVersion !== undefined) {
      expectedVersion = normalizeCatalogVersion(knownVersion);
    } else {
      try {
        // Teto (item 19): leitura pendurada cai no catch como leitura
        // falhada → unconfirmed recuperável, sem prender o selo.
        expectedVersion = normalizeCatalogVersion(await withReadCeiling(readTargetVersion));
      } catch {
        expectedVersion = null;
      }
    }

    if (!isCurrentOp(key, opId)) return;

    if (expectedVersion === null) {
      markUnconfirmed(key, opId);
      return;
    }

    // Align slow/timeout deadlines with startedAt even if readTargetVersion took time.
    const readElapsedMs = Math.max(0, now() - startedAt);
    if (readElapsedMs >= timeoutMs) {
      const current = entries.get(key)!;
      entries.set(key, { ...current, expectedVersion });
      markUnconfirmed(key, opId);
      return;
    }

    const cycleId = ++cycleSeq;
    pollCyclesByKey.set(key, cycleId);

    const remainingSlowMs = Math.max(0, slowThresholdMs - readElapsedMs);
    const remainingTimeoutMs = Math.max(0, timeoutMs - readElapsedMs);
    const current = entries.get(key)!;
    entries.set(key, {
      ...current,
      expectedVersion,
      status: remainingSlowMs === 0 ? 'slow' : 'propagating',
      elapsedMs: readElapsedMs,
    });

    const timers: InternalTimers = {
      slowTimer: remainingSlowMs === 0 ? null : setTimeout(() => {
        if (!isCurrentPollCycle(key, opId, cycleId)) return;
        const entry = entries.get(key);
        if (!entry || entry.status !== 'propagating') return;
        entries.set(key, {
          ...entry,
          status: 'slow',
          elapsedMs: Math.max(0, now() - entry.startedAt),
        });
        emit();
      }, remainingSlowMs),
      timeoutTimer: setTimeout(() => {
        if (!isCurrentPollCycle(key, opId, cycleId)) return;
        markUnconfirmed(key, opId);
      }, remainingTimeoutMs),
      pollTimer: null,
      dismissTimer: null,
    };
    timersByKey.set(key, timers);
    emit();

    // First probe right away (fast feedback when edge already refreshed).
    void runPoll(key, opId, cycleId, expectedVersion);
  };

  const retry = async (key: string): Promise<void> => {
    if (disposed) return;
    const entry = entries.get(key);
    const opId = opIds.get(key);
    if (!entry || opId === undefined || entry.status !== 'unconfirmed' || entry.retrying) return;

    entries.set(key, { ...entry, retrying: true });
    emit();

    try {
      let expectedVersion = entry.expectedVersion;
      if (expectedVersion === null) {
        // Recuperação do estado morto (P2 da #499): a versão alvo nunca foi
        // conhecida — a leitura pós-save falhou ou track() recebeu
        // knownVersion nulo. O retry primeiro RELÊ a alvo; recuperada, ela
        // fica gravada na entry e a sonda da borda decide. Sem recuperar,
        // cai no reset do finally e o botão segue disponível pra nova
        // tentativa.
        expectedVersion = normalizeCatalogVersion(await withReadCeiling(readTargetVersion));
        if (!isCurrentOp(key, opId)) return;
        const current = entries.get(key);
        if (!current || current.status !== 'unconfirmed' || !current.retrying) return;
        if (expectedVersion !== null) {
          entries.set(key, { ...current, expectedVersion });
          emit();
        }
      }
      if (expectedVersion !== null) {
        const echoed = normalizeCatalogVersion(
          await withReadCeiling(() => probeEdgeVersion(expectedVersion)),
        );
        if (!isCurrentOp(key, opId)) return;
        const after = entries.get(key);
        if (!after || after.status !== 'unconfirmed' || !after.retrying) return;
        if (echoed !== null && echoed === expectedVersion) {
          confirmEntry(key, opId);
          return;
        }
      }
    } catch {
      if (!isCurrentOp(key, opId)) return;
    } finally {
      // Item 19: `retrying` SEMPRE volta a false — inclusive quando uma
      // leitura/sonda pendura além do teto ou o fluxo retorna cedo. Os
      // guardas tornam o reset no-op quando a entry já confirmou, foi
      // substituída ou cancelada.
      const latest = entries.get(key);
      if (latest && opIds.get(key) === opId && latest.status === 'unconfirmed' && latest.retrying) {
        entries.set(key, {
          ...latest,
          status: 'unconfirmed',
          elapsedMs: Math.max(0, now() - latest.startedAt),
          retrying: false,
        });
        emit();
      }
    }
  };

  const cancel = (key: string) => {
    clearKeyTimers(key);
    opIds.delete(key);
    pollCyclesByKey.delete(key);
    if (entries.delete(key)) {
      emit();
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const key of Array.from(timersByKey.keys())) {
      clearKeyTimers(key);
    }
    entries.clear();
    opIds.clear();
    pollCyclesByKey.clear();
  };

  return {
    track,
    retry,
    cancel,
    dispose,
    getEntries: snapshot,
  };
}
