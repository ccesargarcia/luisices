import { getEdgePublicApiUrl } from './betaHost';

export type CatalogVersionToken = number | string;

export interface PublicCatalogSnapshot {
  products: Array<Record<string, unknown> & { id: string }>;
  storefrontSettings?: Record<string, unknown>;
  catalogVersion?: CatalogVersionToken;
  /**
   * Marcado SOMENTE pelo fallback (callable/Firestore) quando a resposta
   * não trouxe a catalogVersion pareada aos produtos OU quando a versão
   * dos settings lidos separadamente diverge da pareada (P2 da #512 —
   * nesse caso o snapshot também sai SEM storefrontSettings): o conteúdo
   * é exibível, mas nenhuma versão pode ser dada como aplicada a partir
   * dele (P2 da #502). Payloads da rota primária nunca trazem o marcador
   * — a degradação legada deles segue intacta no controlador.
   */
  versionUnconfirmed?: boolean;
}

const STORE_BOOTSTRAP_SCRIPT_ID = 'luisices-store-bootstrap';
let publicCatalogRequest: Promise<PublicCatalogSnapshot> | null = null;

/** Normalizes catalogVersion token from Edge, callable or Firestore settings doc. */
export function normalizeCatalogVersion(raw: unknown): CatalogVersionToken | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const asNumber = Number(trimmed);
    return Number.isFinite(asNumber) ? asNumber : trimmed;
  }
  return null;
}

/** Reads sanitized storefront settings embedded in HTML by the frontend worker on first paint. */
export function readBootstrappedStoreSettings(): Record<string, unknown> | null {
  if (typeof document === 'undefined') return null;
  try {
    const el = document.getElementById(STORE_BOOTSTRAP_SCRIPT_ID);
    const raw = el?.textContent?.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface FetchPublicCatalogOptions {
  /** Requested catalogVersion for refreshes; bypasses browser HTTP cache with ?v= and cache: 'no-store'. */
  version?: CatalogVersionToken | null;
}

/** Fetches a fresh, unmemoized public catalog snapshot (edge API -> GCP/Firestore fallback). */
export function fetchPublicCatalogSnapshotFresh(
  options?: FetchPublicCatalogOptions,
): Promise<PublicCatalogSnapshot> {
  const requestedVersion = normalizeCatalogVersion(options?.version);
  const path = requestedVersion !== null
    ? `/api/public-catalog-products?v=${encodeURIComponent(String(requestedVersion))}`
    : '/api/public-catalog-products';
  const fetchInit: RequestInit = requestedVersion !== null
    ? { method: 'GET', cache: 'no-store' }
    : { method: 'GET' };

  const apiRequest = import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true'
    ? Promise.reject(new Error('Catálogo de teste deve usar o Firebase Emulator.'))
    : fetch(getEdgePublicApiUrl(path), fetchInit).then(async (response) => {
        if (!response.ok) {
          throw new Error(`Falha ao carregar a vitrine (${response.status}).`);
        }
        const data = await response.json();
        const catalogVersion = normalizeCatalogVersion(data?.catalogVersion);
        const snapshot: PublicCatalogSnapshot = {
          products: Array.isArray(data?.products) ? data.products : [],
          storefrontSettings: data?.storefrontSettings && typeof data.storefrontSettings === 'object'
            ? data.storefrontSettings
            : undefined,
        };
        if (catalogVersion !== null) {
          snapshot.catalogVersion = catalogVersion;
        }
        return snapshot;
      });

  return apiRequest.catch(async (apiError) => {
    // Dev pode desligar Vercel no Worker; reaproveita o fallback GCP já mantido pelo serviço.
    const [{ getPublicCatalogProductsWithVersion }, { doc, getDoc }, { db, legacyFirestoreCacheCleanup }] = await Promise.all([
      import('../../services/firebasePublicCatalogProducts'),
      import('firebase/firestore'),
      import('../../lib/firebasePublicCatalog').then(({ publicCatalogDb: db, legacyFirestoreCacheCleanup }) => ({ db, legacyFirestoreCacheCleanup })),
    ]);
    await legacyFirestoreCacheCleanup;
    const [paired, settingsSnapshot] = await Promise.all([
      getPublicCatalogProductsWithVersion(),
      getDoc(doc(db, 'storeSettings', 'public')),
    ]);
    const products = paired.products;
    if (!settingsSnapshot.exists() && products.length === 0) throw apiError;
    const settingsData = settingsSnapshot.exists() ? settingsSnapshot.data() : undefined;
    const snapshot: PublicCatalogSnapshot = {
      products: products.map((product) => ({ ...product })),
    };
    // O carimbo é SOMENTE a versão pareada aos produtos (lida na mesma
    // resposta). Carimbar a versão da leitura separada de settings nestes
    // produtos marcaria como aplicada uma versão que eles não refletem
    // (P2 da #499).
    const catalogVersion = normalizeCatalogVersion(paired.catalogVersion);
    const settingsVersion = normalizeCatalogVersion(settingsData?.catalogVersion);
    if (catalogVersion !== null && settingsVersion === catalogVersion) {
      // Concordância: os settings lidos pertencem à MESMA versão pareada
      // aos produtos — o snapshot confirma a versão COM os settings.
      snapshot.catalogVersion = catalogVersion;
      snapshot.storefrontSettings = settingsData;
    } else if (catalogVersion === null && settingsVersion === null) {
      // Legado: nenhuma versão existe em nenhuma das leituras — não há
      // versão a confirmar nem divergência a proteger. Os settings são
      // exibíveis, mas o snapshot se declara NÃO confirmado (P2 da #502 —
      // o ramo de degradação do controlador carimbava a alvo sobre
      // produtos não confirmados).
      snapshot.storefrontSettings = settingsData;
      snapshot.versionUnconfirmed = true;
    } else {
      // DIVERGÊNCIA (P2 da #512): a versão dos PRÓPRIOS settings difere da
      // pareada aos produtos — inclui settings sem catalogVersion com
      // versão pareada presente e o inverso. Corrida real: o getDoc
      // resolve ANTES de um salvamento de banners e o callable DEPOIS; os
      // settings lidos são da versão ANTERIOR. O snapshot sai NÃO
      // confirmado e SEM os settings divergentes: o controlador aplica
      // storefrontSettings de qualquer snapshot aceito (confirmado ou
      // não), então anexá-los aplicaria os banners da versão errada — e
      // carimbar a versão nova os deixaria presos, porque o listener
      // deduplica pelo token e essa versão nunca dispara nova busca. Sem
      // carimbo, a recuperação normal (listener/retry/safety net) busca
      // de novo e confirma quando as leituras concordarem.
      snapshot.versionUnconfirmed = true;
    }
    return snapshot;
  });
}

/** Shares only concurrent initial requests for catalog and storefront presentation data. */
export function getPublicCatalogSnapshot(): Promise<PublicCatalogSnapshot> {
  if (!publicCatalogRequest) {
    const request = fetchPublicCatalogSnapshotFresh();
    publicCatalogRequest = request;
    // Deduplica somente chamadas simultâneas. Manter uma Promise já concluída
    // serviria dados obsoletos se a rota da vitrine fosse reaberta no SPA.
    void request.then(
      () => {
        if (publicCatalogRequest === request) publicCatalogRequest = null;
      },
      () => {
        if (publicCatalogRequest === request) publicCatalogRequest = null;
      },
    );
  }
  return publicCatalogRequest;
}

/** Reads only the current public catalogVersion token (used by the visibilitychange safety net). */
export async function readPublicCatalogVersion(): Promise<CatalogVersionToken | null> {
  try {
    const [{ doc, getDoc }, { db, legacyFirestoreCacheCleanup }] = await Promise.all([
      import('firebase/firestore'),
      import('../../lib/firebasePublicCatalog').then(({ publicCatalogDb: db, legacyFirestoreCacheCleanup }) => ({ db, legacyFirestoreCacheCleanup })),
    ]);
    await legacyFirestoreCacheCleanup;
    const settingsSnapshot = await getDoc(doc(db, 'storeSettings', 'public'));
    if (!settingsSnapshot.exists()) return null;
    return normalizeCatalogVersion(settingsSnapshot.data()?.catalogVersion);
  } catch (error) {
    console.warn('Falha ao conferir catalogVersion:', error);
    return null;
  }
}

/**
 * Subscribes directly to storeSettings/public via Firestore SDK (no Cloud Function cold start).
 * Emits only when catalogVersion actually changes; unrelated settings writes are silent.
 */
export function subscribeCatalogVersion(
  onVersion: (version: CatalogVersionToken) => void,
  onHeartbeat?: () => void,
): () => void {
  let cancelled = false;
  let unsubscribe: (() => void) | null = null;
  let hasEmitted = false;
  let lastVersion: CatalogVersionToken | null = null;

  Promise.all([
    import('firebase/firestore'),
    import('../../lib/firebasePublicCatalog').then(({ publicCatalogDb: db, legacyFirestoreCacheCleanup }) => ({ db, legacyFirestoreCacheCleanup })),
  ])
    .then(async ([{ doc, onSnapshot }, { db, legacyFirestoreCacheCleanup }]) => {
      await legacyFirestoreCacheCleanup;
      if (cancelled) return;
      unsubscribe = onSnapshot(
        doc(db, 'storeSettings', 'public'),
        (snapshot) => {
          if (cancelled) return;
          if (!snapshot.metadata?.fromCache) {
            onHeartbeat?.();
          }
          if (!snapshot.exists()) return;
          const version = normalizeCatalogVersion(snapshot.data()?.catalogVersion);
          if (version === null) return;
          if (!hasEmitted || version !== lastVersion) {
            hasEmitted = true;
            lastVersion = version;
            onVersion(version);
          }
        },
        (error) => {
          console.warn('Listener de versão do catálogo indisponível:', error);
        },
      );
    })
    .catch((error) => {
      console.warn('Falha ao iniciar listener de versão do catálogo:', error);
    });

  return () => {
    cancelled = true;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
}
