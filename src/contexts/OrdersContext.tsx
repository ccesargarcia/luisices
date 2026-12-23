// @refresh reset
/**
 * OrdersContext
 *
 * Mantém um único listener onSnapshot para pedidos, compartilhado por
 * todas as páginas (Dashboard, Agenda, Relatórios, NotificationBell…).
 * Suporta filtragem por equipe/responsável para o Admin (individual ou múltipla).
 */

import { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef, ReactNode } from 'react';
import { collection, query, where, orderBy, onSnapshot, QuerySnapshot, DocumentData, QueryDocumentSnapshot, limit, getDocs, startAfter } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from './AuthContext';
import { Order, UserProfile } from '../app/types';
import {
  CONVERTED_CATALOG_ORDER_IDS_PAGE_SIZE,
  loadAllConvertedCatalogOrderIds,
  ConvertedCatalogOrderIdsLoadState,
} from '../app/utils/convertedCatalogOrderIds';
import { normalizeOrderItems } from '../app/utils/normalizeOrderItems';
import { AGENDA_TICK_MS, ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS, createOrdersRefreshGuard, type OrdersListenerSource } from '../app/utils/agendaRefresh';
import { toast } from 'sonner';

export interface TeamMemberOption {
  uid: string;
  displayName: string;
  email?: string;
  role?: string;
  orderCount: number;
}

export interface OrdersContextValue {
  orders: Order[];
  allOrders: Order[];
  archivedOrders: Order[];
  activeOrders: Order[];
  loading: boolean;
  error: string | null;
  refreshOrders: () => void;
  /** Timestamp (ms) do último snapshot de pedidos publicado; null = nenhum até agora. */
  lastOrdersSnapshotAt: number | null;
  /**
   * Rede de segurança: reassina os listeners de pedidos, mas só se a guarda
   * permitir. Cada reassunção concedida abre uma TENTATIVA (geração nova):
   * enquanto ela não resolve (publish completo, erro de listener ou timeout
   * de 30s), nenhum outro gatilho — automático ou manual — abre outra.
   * Automático exige staleness > 120s + aba visível e para após 3 falhas
   * consecutivas (erro, publish degradado ou timeout). Com { manual: true }
   * ignora staleness/visibilidade/teto. Retorna true se a reassunção foi
   * disparada.
   */
  forceRefreshOrders: (options?: { manual?: boolean }) => boolean;
  /** Há uma tentativa de reassunção de pedidos ainda não resolvida? */
  ordersRefreshInFlight: boolean;
  /** Gate de exibição do erro das telas (INV-1e, correção do veto do
   *  PR #411): true ⟺ P do escopo corrente (houve publish resolutivo)
   *  ∧ a lista PUBLICADA carimbada do escopo (allOrders do escopo, NÃO
   *  a lista filtrada por seleção de equipe nem qualquer derivada de
   *  consumidor) tem length > 0. Calculado sobre o estado carimbado do
   *  escopo: desencontro de carimbo ⇒ false. As telas usam ESTE
   *  booleano no ramo de erro — nunca `orders.length` do consumidor. */
  hasDisplayablePublishedOrders: boolean;
  selectedUserIds: string[];
  setSelectedUserIds: (ids: string[]) => void;
  selectSoloUser: (id: string) => void;
  toggleUserId: (id: string) => void;
  selectAllUsers: () => void;
  clearUserFilter: () => void;
  teamMembers: TeamMemberOption[];
  unassignedCount: number;
  isFilterActive: boolean;
  selectedFilterLabel: string;
  activePartnerId: string | null;
  matchesSelectedUser: (userId?: string | null) => boolean;
  /** Ids de pedidos de produção já convertidos a partir da lojinha
   *  (`catalogOrders.convertedOrderId`), carregados uma única vez e
   *  cacheados aqui — vínculo reverso usado pelo gate dos avisos de
   *  WhatsApp no modal do pedido. Somente leitura. Só é um conjunto
   *  COMPLETO (paginado até esgotar) quando
   *  `convertedCatalogOrderIdsState === 'ready'`; nos demais estados
   *  está vazio e não deve ser tratado como conjunto válido. */
  convertedCatalogOrderIds: ReadonlySet<string>;
  /** Estado da carga do vínculo reverso: `loading` (ainda carregando),
   *  `denied` (sem permissão de leitura da lojinha), `ready` (conjunto
   *  completo carregado, possivelmente vazio) ou `error` (falha em
   *  alguma página da carga). O gate dos avisos é fail-closed: a seção
   *  só aparece com `ready`. */
  convertedCatalogOrderIdsState: ConvertedCatalogOrderIdsLoadState;
}

const EMPTY_CONVERTED_IDS: ReadonlySet<string> = new Set<string>();

const STORAGE_KEY = 'luisices_admin_selected_users';

function getInitialSelectedUsers(): string[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const OrdersContext = createContext<OrdersContextValue>({
  orders: [],
  allOrders: [],
  archivedOrders: [],
  activeOrders: [],
  loading: true,
  error: null,
  refreshOrders: () => {},
  lastOrdersSnapshotAt: null,
  forceRefreshOrders: () => false,
  ordersRefreshInFlight: false,
  hasDisplayablePublishedOrders: false,
  selectedUserIds: [],
  setSelectedUserIds: () => {},
  selectSoloUser: () => {},
  toggleUserId: () => {},
  selectAllUsers: () => {},
  clearUserFilter: () => {},
  teamMembers: [],
  unassignedCount: 0,
  isFilterActive: false,
  selectedFilterLabel: 'Todos (Tudo)',
  activePartnerId: null,
  matchesSelectedUser: () => true,
  convertedCatalogOrderIds: EMPTY_CONVERTED_IDS,
  convertedCatalogOrderIdsState: 'loading',
});

/** Carimbo de escopo (uid|role) gravado no MESMO batch da escrita de um
 * dado: o gate derivado (INV-1c) compara o carimbo com o escopo corrente
 * na construção do valor exposto — desencontro ⇒ valor vazio neutro,
 * inclusive no 1º render. */
interface ScopedStamp { scope: string | null }

export function OrdersProvider({ children }: { children: ReactNode }) {
  const { user, userProfile, loading: authLoading } = useAuth();
  // INV-1/INV-3 (PR #411): dados, erro e marcadores P/R são DO ESCOPO e
  // carregam o carimbo do escopo em que foram gravados.
  const [allOrdersStamped, setAllOrdersStamped] = useState<ScopedStamp & { orders: Order[] }>({ scope: null, orders: [] });
  const [errorStamped, setErrorStamped] = useState<(ScopedStamp & { message: string }) | null>(null);
  const [profilesStamped, setProfilesStamped] = useState<ScopedStamp & { list: UserProfile[] }>({ scope: null, list: [] });
  const [convertedStamped, setConvertedStamped] = useState<ScopedStamp & { ids: ReadonlySet<string>; state: ConvertedCatalogOrderIdsLoadState }>({ scope: null, ids: EMPTY_CONVERTED_IDS, state: 'loading' });
  // Marcadores do escopo: P = houve publish resolutivo; R = houve desfecho
  // resolutivo (publish resolutivo, erro resolutivo ou timeout
  // resolutivo). Só "resetam" por desencontro de carimbo (troca de
  // escopo) ou desmontagem do provider.
  const [scopeMarks, setScopeMarks] = useState<ScopedStamp & { published: boolean; resolved: boolean }>({ scope: null, published: false, resolved: false });
  const scopeMarksRef = useRef(scopeMarks);
  scopeMarksRef.current = scopeMarks;
  // Espelho síncrono do carimbo de converted: o efeito de carga lê o
  // conjunto prévio para decidir se uma recarga é de MESMO escopo com
  // conjunto válido (preservável) ou primeira carga/troca de escopo.
  const convertedStampedRef = useRef(convertedStamped);
  convertedStampedRef.current = convertedStamped;
  // Escopo corrente: preservação ⟺ user≠null ∧ userProfile≠null ∧
  // userProfile.uid === user.uid. Descasado ≡ "sem perfil do escopo".
  const profileMatched = Boolean(user && userProfile && userProfile.uid === user.uid);
  const currentScope: string | null = profileMatched ? `${user!.uid}|${userProfile!.role}` : null;
  const currentScopeRef = useRef(currentScope);
  currentScopeRef.current = currentScope;
  const setAllOrders = useCallback((orders: Order[]) => {
    setAllOrdersStamped({ scope: currentScopeRef.current, orders });
  }, []);
  const setProfiles = useCallback((list: UserProfile[]) => {
    setProfilesStamped({ scope: currentScopeRef.current, list });
  }, []);
  const setConvertedCatalogOrderIds = useCallback((ids: ReadonlySet<string>) => {
    setConvertedStamped((prev) => ({ scope: currentScopeRef.current, ids, state: prev.scope === currentScopeRef.current ? prev.state : 'loading' }));
  }, []);
  const setConvertedCatalogOrderIdsState = useCallback((state: ConvertedCatalogOrderIdsLoadState) => {
    setConvertedStamped((prev) => ({ scope: currentScopeRef.current, ids: prev.scope === currentScopeRef.current ? prev.ids : EMPTY_CONVERTED_IDS, state }));
  }, []);
  const setError = useCallback((message: string | null) => {
    setErrorStamped(message === null ? null : { scope: currentScopeRef.current, message });
  }, []);
  /** Marca P/R do escopo corrente (batch único). */
  const markScope = useCallback((patch: { published?: boolean; resolved?: boolean }) => {
    const scope = currentScopeRef.current;
    setScopeMarks((prev) => {
      const base = prev.scope === scope ? prev : { scope, published: false, resolved: false };
      const next = { scope, published: patch.published ?? base.published, resolved: patch.resolved ?? base.resolved };
      scopeMarksRef.current = next;
      return next;
    });
  }, []);
  // Valores expostos com gate derivado de escopo (INV-1c).
  const allOrdersRaw = allOrdersStamped.scope === currentScope && currentScope !== null ? allOrdersStamped.orders : [];
  const profiles = profilesStamped.scope === currentScope && currentScope !== null ? profilesStamped.list : [];
  const error = errorStamped && errorStamped.scope === currentScope && currentScope !== null ? errorStamped.message : null;
  const convertedCatalogOrderIds = convertedStamped.scope === currentScope && currentScope !== null ? convertedStamped.ids : EMPTY_CONVERTED_IDS;
  const convertedCatalogOrderIdsState: ConvertedCatalogOrderIdsLoadState = convertedStamped.scope === currentScope && currentScope !== null ? convertedStamped.state : 'loading';
  const marksForScope = scopeMarks.scope === currentScope && currentScope !== null ? scopeMarks : { published: false, resolved: false };
  // Gate das telas (INV-1e): P(escopo) ∧ lista publicada do escopo
  // não-vazia. `allOrdersRaw` já é a lista publicada com gate de
  // carimbo do escopo corrente ([] sob desencontro), e `published` é o
  // marcador P carimbado do mesmo escopo — nenhum dos dois lê a lista
  // filtrada do consumidor (`orders`/`filteredOrders`).
  const hasDisplayablePublishedOrders = marksForScope.published && allOrdersRaw.length > 0;
  // INV-1a/b: abrir geração NÃO altera valor exposto; `loading` = true ⟺
  // escopo corrente (usuário+perfil casados presentes) ainda sem R.
  const loading = currentScope !== null && !marksForScope.resolved;
  const [selectedUserIds, setSelectedUserIdsState] = useState<string[]>(getInitialSelectedUsers);
  const [reloadToken, setReloadToken] = useState(0);
  const [lastOrdersSnapshotAt, setLastOrdersSnapshotAt] = useState<number | null>(null);

  // Guarda da rede de segurança (coalescência + falhas consecutivas) e
  // espelhos em ref para decisões síncronas fora do ciclo de render.
  const refreshGuardRef = useRef(createOrdersRefreshGuard());
  const lastOrdersSnapshotAtRef = useRef<number | null>(null);
  const [ordersRefreshInFlight, setOrdersRefreshInFlight] = useState(false);
  // Geração concedida por forceRefreshOrders ainda não adotada pelo efeito
  // de subscrição (que roda logo após o reloadToken mudar).
  const grantedGenerationRef = useRef(0);

  const syncRefreshInFlight = useCallback(() => {
    setOrdersRefreshInFlight(refreshGuardRef.current.isInFlight());
  }, []);

  // Tradução de UI da resolução por timeout (M-T2), idêntica no timer do
  // efeito (T1) e em forceRefreshOrders (T2): escopo ¬P∧¬R ⇒ encerra o
  // loading (R) e expõe erro visível de tempo-limite; P ligado ⇒
  // silencioso (só ordersRefreshInFlight→false, via sync do chamador).
  // Registrada pelo efeito de subscrição, que conhece o escopo vigente.
  const timeoutTranslationRef = useRef<(() => void) | null>(null);
  const applyTimeoutTranslation = useCallback(() => {
    timeoutTranslationRef.current?.();
  }, []);

  const refreshOrders = useCallback(() => {
    setReloadToken((prev) => prev + 1);
  }, []);

  /**
   * Reassina os listeners de pedidos incrementando o reloadToken (os efeitos
   * de pedidos e de perfis dependem dele), mas apenas quando a guarda de
   * agendaRefresh permite — ver shouldRequestOrdersRefresh.
   */
  const forceRefreshOrders = useCallback((options?: { manual?: boolean }) => {
    // M-T2 — timeout com dono, dois caminhos, sem mudança de API:
    // captura `now` UMA vez e executa PRIMEIRO checkTimeout(now).
    const now = Date.now();
    if (refreshGuardRef.current.checkTimeout(now)) {
      // Desfecho A: a tentativa resolveu por timeout NESTE tick — aplica
      // a tradução de UI do timeout e NÃO chama tryRequest nesta
      // invocação (gatilho consumido).
      applyTimeoutTranslation();
      syncRefreshInFlight();
      return false;
    }
    // Desfecho B: caminho ordinário, com o mesmo `now`.
    const allowed = refreshGuardRef.current.tryRequest(now, {
      lastSnapshotAt: lastOrdersSnapshotAtRef.current,
      isVisible: typeof document === 'undefined' || document.visibilityState === 'visible',
      manual: options?.manual,
      hasAssigned: userProfile?.role === 'funcionario',
    });
    syncRefreshInFlight();
    if (!allowed) return false;
    grantedGenerationRef.current = refreshGuardRef.current.getGeneration();
    setReloadToken((prev) => prev + 1);
    return true;
  }, [syncRefreshInFlight, applyTimeoutTranslation, userProfile?.role]);

  // Gatilhos automáticos da rede de segurança: tick de 60s, retorno à aba
  // (visibilitychange/focus) e reconexão (online). Todos passam pela guarda:
  // só reassina se o último snapshot estiver velho (> 120s), a aba visível e
  // sem loop de erro; gatilhos simultâneos coalescem em uma reassunção.
  useEffect(() => {
    if (!user) return;
    const tryAutoRefresh = () => {
      forceRefreshOrders();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') tryAutoRefresh();
    };
    const interval = setInterval(tryAutoRefresh, AGENDA_TICK_MS);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', tryAutoRefresh);
    window.addEventListener('online', tryAutoRefresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', tryAutoRefresh);
      window.removeEventListener('online', tryAutoRefresh);
    };
  }, [user, forceRefreshOrders]);

  // Detecção de retomada de segundo plano no mobile (sleep / alternância de apps) e reconexão de rede
  useEffect(() => {
    const handleResume = async () => {
      if (document.visibilityState === 'visible' && user) {
        try {
          // Força renovação do token do Firebase caso tenha expirado durante o bloqueio de tela
          await user.getIdToken(false);
        } catch {}
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('online', handleResume);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('online', handleResume);
    };
  }, [user]);

  // Vínculo reverso da lojinha: consulta somente leitura a
  // `catalogOrders` (status 'converted'), PAGINADA até esgotar os
  // resultados, cacheada neste contexto e refeita apenas quando o
  // usuário muda ou refreshOrders() é chamado — nunca por abertura de
  // modal. O estado da carga é explícito e fail-closed: `ready` só
  // quando TODAS as páginas carregaram (conjunto completo); falha em
  // qualquer página vira `error` (nunca `ready` parcial) e
  // permission-denied vira `denied`, distinguível de um `ready` com
  // conjunto legitimamente vazio. Quem não tem permissão de leitura da
  // lojinha (regras exigem canManageCatalogOrders) fica em `denied` —
  // e, pelo gate fail-closed, sem a seção de avisos nem em pedidos
  // manuais (trade-off aceito pelo dono do produto em 2026-12-21).
  //
  // PRESERVAÇÃO sob recarga de MESMO escopo (classe do P1 do PR #411,
  // rodada 2): o reloadToken é compartilhado com a subscrição de
  // pedidos, então TODO refresh — automático (guarda), manual
  // (forceRefreshOrders) ou refreshOrders() puro — reexecuta este
  // efeito. Rebaixar o estado exposto para 'loading' e limpar os ids
  // nessa reexecução desmontava, via gate fail-closed do modal
  // (OrderDetailsDialog), a seção de Avisos de WhatsApp JÁ MONTADA e
  // destruía o rascunho local dela. Regra: recarga de mesmo escopo
  // (uid|role) com conjunto prévio `ready` NÃO rebaixa o estado
  // exposto nem limpa os ids — os valores carimbados do escopo seguem
  // expostos até a recarga RESOLVER; na resolução, sucesso troca pelo
  // conjunto novo e erro/denied assumem o estado final (fail-closed
  // preservado na resolução; só o transitório 'loading' é suprimido).
  // Primeira carga do escopo (sem conjunto prévio `ready`) e troca de
  // escopo seguem em 'loading' normalmente.
  useEffect(() => {
    // Ramo de identidade (INV-1, item 10) — espelho do efeito de
    // pedidos: authLoading ISOLADO, com perfil CASADO presente
    // (user≠null ∧ userProfile≠null ∧ userProfile.uid===user.uid),
    // retorna cedo SEM ESCREVER nada: o estado carimbado vigente de
    // converted (ids + state) é preservado durante o flicker. A
    // limpeza (vazio/'loading') só ocorre no ramo (g) de verdade: sem
    // usuário, sem perfil ou perfil DESCASADO (uid≠) — inclusive sob
    // authLoading, pois aí não há escopo casado a preservar.
    if (authLoading && user && userProfile && userProfile.uid === user.uid) {
      return;
    }
    if (!user || !userProfile || userProfile.uid !== user.uid) {
      setConvertedCatalogOrderIds(EMPTY_CONVERTED_IDS);
      setConvertedCatalogOrderIdsState('loading');
      return;
    }
    let cancelled = false;
    // Recarga de mesmo escopo com conjunto prévio `ready`: preserva os
    // valores expostos durante a recarga (ver regra acima). Sem
    // conjunto prévio válido do MESMO escopo, é primeira carga (ou o
    // estado prévio já era não-ready, sem UI montada a preservar):
    // limpa e volta a 'loading' como sempre.
    const effectScope = `${user.uid}|${userProfile.role}`;
    const priorConverted = convertedStampedRef.current;
    const preservePriorReady = priorConverted.scope === effectScope && priorConverted.state === 'ready';
    if (!preservePriorReady) {
      setConvertedCatalogOrderIds(EMPTY_CONVERTED_IDS);
      setConvertedCatalogOrderIdsState('loading');
    }
    (async () => {
      const result = await loadAllConvertedCatalogOrderIds(async (cursor) => {
        const catalogRef = collection(db, 'catalogOrders');
        const pageQuery = cursor
          ? query(
              catalogRef,
              where('status', '==', 'converted'),
              startAfter(cursor as QueryDocumentSnapshot<DocumentData>),
              limit(CONVERTED_CATALOG_ORDER_IDS_PAGE_SIZE),
            )
          : query(
              catalogRef,
              where('status', '==', 'converted'),
              limit(CONVERTED_CATALOG_ORDER_IDS_PAGE_SIZE),
            );
        const snap = await getDocs(pageQuery);
        const pageIds: string[] = [];
        snap.docs.forEach((d) => {
          const convertedId = d.data()?.convertedOrderId;
          if (typeof convertedId === 'string' && convertedId) pageIds.push(convertedId);
        });
        return {
          convertedOrderIds: pageIds,
          // Página cheia pode ter continuação; página parcial encerra.
          nextCursor: snap.docs.length === CONVERTED_CATALOG_ORDER_IDS_PAGE_SIZE
            ? snap.docs[snap.docs.length - 1]
            : null,
        };
      });
      if (cancelled) return;
      if (result.state === 'error') {
        console.warn('OrdersContext: falha ao carregar vínculos da lojinha; avisos de WhatsApp ocultos (fail-closed).');
      }
      if (result.state === 'ready') {
        setConvertedCatalogOrderIds(result.ids);
        setConvertedCatalogOrderIdsState(result.state);
      } else {
        // Resolução não-ready (error/denied): o estado final assume
        // PRIMEIRO e o conjunto é esvaziado em seguida — na ordem
        // inversa, o setter de ids preservaria o conjunto prévio sob
        // o estado final, violando o contrato de que fora de `ready`
        // o conjunto exposto é vazio.
        setConvertedCatalogOrderIdsState(result.state);
        setConvertedCatalogOrderIds(result.ids);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.uid, userProfile?.role, authLoading, reloadToken]);

  // Carregar perfis em tempo real quando for admin ou funcionário
  useEffect(() => {
    if (!user || !userProfile || (userProfile.role !== 'admin' && userProfile.role !== 'funcionario')) {
      setProfiles([]);
      return;
    }

    const unsub = onSnapshot(
      collection(db, 'userProfiles'),
      (snapshot) => {
        const list = snapshot.docs.map((doc) => ({
          uid: doc.id,
          ...doc.data(),
        } as UserProfile));
        setProfiles(list);
      },
      (err) => {
        if (err?.code !== 'permission-denied' && !String(err?.message).includes('insufficient permissions')) {
          console.warn('OrdersContext: aviso ao escutar userProfiles:', err);
        }
      }
    );

    return () => unsub();
  }, [user, userProfile?.role, reloadToken]);

  // Listener para pedidos no Firestore
  useEffect(() => {
    // Ramo de identidade (INV-1, item 10): preservação ⟺ user≠null ∧
    // userProfile≠null ∧ userProfile.uid === user.uid. Descasado (uid≠)
    // ≡ "sem perfil do escopo" ⇒ ramo (g): limpeza para dados/loading/
    // error. authLoading ISOLADO, com perfil casado presente, NÃO limpa
    // (flicker preservado) — apenas adia a subscrição sem tocar valores.
    if (!user || !userProfile || userProfile.uid !== user.uid) {
      setAllOrders([]);
      setError(null);
      // loading é derivado dos marcadores do escopo: sem escopo
      // corrente, o exposto é false (equivalente ao setLoading(false)
      // local deste ramo).
      timeoutTranslationRef.current = null;
      return;
    }
    if (authLoading) {
      return;
    }
    const effectScope = `${user.uid}|${userProfile.role}`;

    // INV-1a: abrir a geração (montagem, reassunção ou refreshOrders
    // puro) NÃO altera por si só nenhum valor exposto — sem
    // setLoading(true)/setError(null) incondicionais na abertura.
    // Geração desta subscrição: adota a tentativa concedida pelo
    // forceRefreshOrders que disparou esta remontagem; senão (montagem
    // inicial, troca de usuário/papel) substitui a tentativa anterior,
    // abrindo a tentativa desta subscrição.
    const guard = refreshGuardRef.current;
    let myGeneration: number;
    if (grantedGenerationRef.current === guard.getGeneration() && guard.isInFlight()) {
      myGeneration = grantedGenerationRef.current;
      grantedGenerationRef.current = 0;
    } else {
      myGeneration = guard.supersedeAttempt(Date.now(), { hasAssigned: userProfile?.role === 'funcionario' });
    }
    syncRefreshInFlight();
    // Tradução do timeout (T1 = T2, M-T2): escopo ¬P∧¬R ⇒ loading
    // encerra (R) + erro visível de tempo-limite; P ligado ⇒ silencioso.
    timeoutTranslationRef.current = () => {
      if (currentScopeRef.current !== effectScope) return;
      const marks = scopeMarksRef.current.scope === effectScope
        ? scopeMarksRef.current
        : { published: false, resolved: false };
      if (!marks.published && !marks.resolved) {
        markScope({ resolved: true });
        setError('Tempo limite ao carregar pedidos. Tente atualizar novamente.');
      }
    };
    // Timeout da tentativa: se nenhum publish resolutivo resolver em 30s
    // (listener silencioso, que nem entrega nem erra), a guarda resolve a
    // tentativa como falha e ESTE timer (T1) aplica a mesma tradução do
    // forceRefreshOrders (T2).
    const attemptStartedAt = guard.getAttemptStartedAt() ?? Date.now();
    const attemptTimeoutId = setTimeout(() => {
      if (refreshGuardRef.current.checkTimeout(Date.now())) {
        applyTimeoutTranslation();
        syncRefreshInFlight();
      }
    }, Math.max(0, attemptStartedAt + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS - Date.now()) + 50);

    const operationalQuery = userProfile?.role === 'admin'
      ? query(
          collection(db, 'orders'),
          where('deletedAt', '==', null),
          where('status', 'in', ['pending', 'in-progress']),
          limit(1000)
        )
      : query(
          collection(db, 'orders'),
          where('userId', '==', user.uid),
          where('deletedAt', '==', null),
          where('status', 'in', ['pending', 'in-progress']),
          limit(1000)
        );

    const historicalQuery = userProfile?.role === 'admin'
      ? query(
          collection(db, 'orders'),
          where('deletedAt', '==', null),
          where('status', 'in', ['completed', 'cancelled']),
          orderBy('createdAt', 'desc'),
          limit(200)
        )
      : query(
          collection(db, 'orders'),
          where('userId', '==', user.uid),
          where('deletedAt', '==', null),
          where('status', 'in', ['completed', 'cancelled']),
          orderBy('createdAt', 'desc'),
          limit(200)
        );

    const mapSnapshot = (snapshot: QuerySnapshot<DocumentData>): Order[] => snapshot.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        orderNumber: data.orderNumber,
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        customerId: data.customerId,
        productName: data.productName,
        quantity: data.quantity,
        price: data.price,
        pricingMode: data.pricingMode,
        unitPrice: typeof data.unitPrice === 'number' ? data.unitPrice : null,
        items: Array.isArray(data.items) ? normalizeOrderItems(data.items) : (data.items === null ? null : undefined),
        status: data.status,
        deliveryDate: data.deliveryDate,
        notes: data.notes,
        createdAt: data.createdAt?.toDate
          ? data.createdAt.toDate().toISOString()
          : data.createdAt,
        updatedAt: data.updatedAt,
        version: typeof data.version === 'number' ? data.version : 1,
        tags: data.tags,
        payment: data.payment,
        createdByName: data.createdByName || (data.userId === user.uid
          ? user.displayName || user.email || user.uid
          : undefined),
        assignedTo: data.assignedTo,
        assignedToName: data.assignedToName,
        assignedAt: data.assignedAt,
        assignedBy: data.assignedBy,
        productionWorkflow: data.productionWorkflow,
        attachments: data.attachments,
        isExchange: data.isExchange ?? false,
        exchangeNotes: data.exchangeNotes,
        exchangeItems: data.exchangeItems,
        cardColor: data.cardColor,
        userId: data.userId,
        source: data.source,
        catalogOrderId: data.catalogOrderId ?? null,
        idempotencyKey: data.idempotencyKey,
        requiresFinancialApproval: Boolean(data.requiresFinancialApproval),
        financialWarning: data.financialWarning || null,
        shippingTagId: data.shippingTagId ?? null,
        shippingStatus: data.shippingStatus ?? null,
        shippingTrackingNumber: data.shippingTrackingNumber ?? null,
        shippingLabelUrl: data.shippingLabelUrl ?? null,
        shippingServiceId: data.shippingServiceId ?? null,
        shippingServiceName: data.shippingServiceName ?? null,
        shippingCost: typeof data.shippingCost === 'number' ? data.shippingCost : null,
        shippingUpdatedAt: data.shippingUpdatedAt?.toDate
          ? data.shippingUpdatedAt.toDate().toISOString()
          : data.shippingUpdatedAt ?? null,
        isArchived: Boolean(data.isArchived),
        archivedAt: data.archivedAt?.toDate
          ? data.archivedAt.toDate().toISOString()
          : data.archivedAt,
        archivedBy: data.archivedBy,
        hasPublicTracking: Boolean(data.publicTrackingHash)
          && (data.publicTrackingExpiresAt === null
            || (typeof data.publicTrackingExpiresAt === 'string' && Date.parse(data.publicTrackingExpiresAt) > Date.now())),
        publicTrackingExpiresAt: typeof data.publicTrackingExpiresAt === 'string' || data.publicTrackingExpiresAt === null
          ? data.publicTrackingExpiresAt
          : undefined,
      } as Order;
    });

    let operationalOrders: Order[] = [];
    let historicalOrders: Order[] = [];
    let assignedOrders: Order[] = [];
    let isFallbackActive = false;

    let operationalLoaded = false;
    let historicalLoaded = false;
    let assignedLoaded = userProfile?.role !== 'funcionario';
    // Um publish degradado diante de erro pode ser terminal apenas se a
    // geração recebeu ao menos um snapshot confirmado pelo servidor. Cache
    // isolado continua sem P, mesmo quando o erro armazenado é terminal.
    let hasServerConfirmedData = false;

    // Erro ARMAZENADO (slot, INV-1 item 8): variável de closure DESTE
    // efeito/geração (não é estado React; morre na desmontagem/troca de
    // escopo). FIRST-WINS por geração, com a fonte do ocupante
    // registrada. Saídas: (1) exposição na resolução; (2) descarte por
    // troca de geração/escopo; (3) EXCEÇÃO — descarte por substituição
    // restrito a ocupante 'primary' (ver handleQueryError).
    let storedError: { source: OrdersListenerSource; message: string } | null = null;
    const storeError = (source: OrdersListenerSource, message: string) => {
      if (!storedError) storedError = { source, message };
    };
    // O substituto já respondeu (entrega ou erro)?
    let fallbackResponded = false;

    // Conjuntos responderam? (entrega, erro ou selo por substituição)
    const allSetsResponded = (): boolean => {
      const primaryResponded = isFallbackActive
        ? fallbackResponded
        : operationalLoaded && historicalLoaded;
      const assignedResponded = userProfile?.role !== 'funcionario' || assignedLoaded;
      return primaryResponded && assignedResponded;
    };

    // Re-julgamento de resolutividade (INV-1 item 6): um erro é
    // RESOLUTIVO quando, após a ligação da flag do conjunto do callback,
    // TODOS os conjuntos já responderam E nenhuma subscrição pode
    // produzir a primeira resolução — em particular, conjunto em
    // substituting com fallback vivo e não respondido ⇒ NÃO resolutivo.
    // TODO callback de erro re-julga após ligar sua flag, INCLUINDO o
    // ramo absorbedBySubstitution. Resolutivo ⇒ expõe o erro armazenado
    // e invoca recordResolutiveError 1×, sincronamente neste callback;
    // não-resolutivo ⇒ absorção normal (sem publish, sem exposição).
    const judgeResolutiveError = (): boolean => {
      if (!storedError) return false;
      if (isFallbackActive && refreshGuardRef.current.isSubstitutionPending(myGeneration) && !fallbackResponded) {
        return false;
      }
      if (!allSetsResponded()) return false;
      if (refreshGuardRef.current.isInFlight()) {
        setError(storedError.message);
        markScope({ resolved: true });
        refreshGuardRef.current.recordResolutiveError(myGeneration);
        syncRefreshInFlight();
        return true;
      }
      // Estado estacionário (tentativa já resolvida, escopo já com R):
      // erro de background com todos os conjuntos respondidos é exposto
      // sem contar falha (INV-1e/e-rev: após publish de lista vazia, o
      // erro de background é EXPOSTO; com lista não-vazia, quem esconde
      // a tela de erro é o gate dos consumidores, não o contexto).
      const marks = scopeMarksRef.current.scope === effectScope
        ? scopeMarksRef.current
        : { published: false, resolved: false };
      if (marks.resolved) {
        setError(storedError.message);
        return true;
      }
      return false;
    };

    const publish = () => {
      // Enquanto não receber a primeira resposta de todas as consultas ativas,
      // não emite lista parcial na carga inicial para evitar salto visual (ex: 344 -> 373)
      if (!operationalLoaded || !historicalLoaded || !assignedLoaded) {
        return;
      }
      const ordersById = new Map<string, Order>();
      [...operationalOrders, ...historicalOrders, ...assignedOrders].forEach(order => ordersById.set(order.id, order));
      const orders = [...ordersById.values()].sort((a, b) =>
        String(b.createdAt).localeCompare(String(a.createdAt))
      );
      if (storedError && !hasServerConfirmedData) {
        // Preserve a lista em cache para o estado de fundo, mas deixe o
        // julgamento do erro resolver sem afirmar publicação displayable.
        // Este publish pode ser o callback final da geração; sem julgar
        // aqui, um erro anterior ficaria aguardando o timeout.
        setAllOrders(orders);
        judgeResolutiveError();
        return;
      }
      // Frescor honesto: o timestamp só avança quando o publish é COMPLETO
      // (todos os conjuntos da geração limpos E confirmados pelo servidor
      // na guarda — INV-2). A resolutividade do publish degradado é lida
      // da tentativa: estava em voo e deixou de estar ⇒ resolutivo.
      const wasInFlight = refreshGuardRef.current.isInFlight();
      const outcome = refreshGuardRef.current.recordPublish(myGeneration);
      if (outcome === 'ignored') {
        syncRefreshInFlight();
        return;
      }
      setAllOrders(orders);
      const resolutive = outcome === 'complete' || (wasInFlight && !refreshGuardRef.current.isInFlight());
      if (outcome === 'complete') {
        // INV-1d: SÓ publish 'complete' limpa error.
        setError(null);
        const snapshotAt = Date.now();
        lastOrdersSnapshotAtRef.current = snapshotAt;
        setLastOrdersSnapshotAt(snapshotAt);
      } else if (resolutive && storedError) {
        // Degradado-resolutivo: preserva/substitui error pela mensagem
        // do desfecho (o erro armazenado desta geração).
        setError(storedError.message);
      }
      // Publish degradado NÃO-resolutivo (substituindo/não-confirmado)
      // não toca error e NÃO encerra o loading (sem P/R).
      if (resolutive) {
        markScope({ published: true, resolved: true });
      }
      syncRefreshInFlight();
    };

    // Erro de listener desta geração: marca APENAS o conjunto da fonte
    // como em erro na guarda (contabilidade por conjunto — agendaRefresh).
    // Erro NÃO-resolutivo sozinho não resolve a tentativa nem conta
    // falha; a tentativa resolve no publish resolutivo, no timeout de
    // 30s ou no ERRO RESOLUTIVO (recordResolutiveError — EMENDA
    // INV-2-A). Após 3 falhas consecutivas, os gatilhos automáticos
    // param (o botão manual continua) até um publish COMPLETO zerar o
    // contador. Eventos de geração morta são descartados.
    const noteRefreshFailure = (source: OrdersListenerSource = 'primary') => {
      refreshGuardRef.current.recordListenerError(myGeneration, source);
      syncRefreshInFlight();
    };
    const isCurrentGeneration = () => refreshGuardRef.current.isGenerationCurrent(myGeneration);

    const unsubscribers: Array<() => void> = [];

    // source distingue quem o fallback unificado substitui: ele escreve
    // operationalOrders/historicalOrders (primários), mas NÃO substitui os
    // listeners de atribuídos (assignedOrders/assignedLoaded) — ver abaixo.
    const handleQueryError = (queryName: string, err: any, source: 'primary' | 'assigned' = 'primary') => {
      const willActivateFallback = err?.code === 'failed-precondition' && !isFallbackActive;
      // Erro de listener PRIMÁRIO com o fallback já ativo: o primário faz
      // parte do conjunto SUBSTITUÍDO — a guarda ignora eventos 'primary'
      // pós-substituição (absorvido por construção, em qualquer instante:
      // antes ou depois do primeiro publish do fallback). REGRA DE
      // ABSORÇÃO DA UI, idêntica à da guarda: absorção é pela FONTE
      // (conjunto substituído), nunca pelo código do erro.
      const absorbedBySubstitution = !willActivateFallback && source === 'primary' && isFallbackActive;
      if (willActivateFallback) {
        // O FP de um listener de ATRIBUÍDOS também ativa o fallback
        // (comportamento pré-existente da fiação), mas atribuídos NUNCA
        // são substituídos por ele: o erro de assigned marca o conjunto
        // assigned e o publish sai degradado. Já o erro de PRIMÁRIO que
        // dispara a substituição NÃO é marcado: recordSubstitution move
        // o conjunto primary para 'substituting' (sem reiniciar o
        // relógio da tentativa) e a entrega do fallback decide o desfecho.
        if (source === 'assigned') {
          noteRefreshFailure('assigned');
          storeError('assigned', err?.message || String(err));
        }
        // O FP disparador (primário) NUNCA ocupa o slot de erro
        // armazenado. EXCEÇÃO do slot (item 8): no ato de
        // recordSubstitution, slot ocupado por 'primary' é esvaziado sem
        // exposição; ocupante 'fallback' (selado) ou 'assigned' NUNCA é
        // descartado por substituição.
        isFallbackActive = true;
        refreshGuardRef.current.recordSubstitution(myGeneration);
        if (storedError?.source === 'primary') {
          storedError = null;
        }
        syncRefreshInFlight();
        // Re-julgamento (item 6): com o fallback vivo e não respondido,
        // a conjunção vinculante diz NÃO resolutivo — nada é exposto.
        judgeResolutiveError();
        console.warn('OrdersContext: índice composto ausente. Ativando fallback para consulta unificada.');
        const fallbackQuery = userProfile?.role === 'admin'
          ? query(collection(db, 'orders'), where('deletedAt', '==', null), orderBy('createdAt', 'desc'), limit(200))
          : query(collection(db, 'orders'), where('userId', '==', user.uid), where('deletedAt', '==', null), orderBy('createdAt', 'desc'), limit(200));

        unsubscribers.push(onSnapshot(
          fallbackQuery,
          { includeMetadataChanges: true },
          (snapshot) => {
            if (!isCurrentGeneration()) return;
            // Entrega do substituto: move o conjunto primary para limpo
            // e, com fromCache===false, CONFIRMA o conjunto nesta
            // geração (INV-2); o publish() abaixo decide o desfecho.
            refreshGuardRef.current.recordDelivery(myGeneration, 'fallback', { fromCache: snapshot.metadata?.fromCache });
            fallbackResponded = true;
            hasServerConfirmedData ||= snapshot.metadata?.fromCache === false;
            operationalOrders = mapSnapshot(snapshot);
            historicalOrders = [];
            operationalLoaded = true;
            historicalLoaded = true;
            publish();
          },
          (fallbackErr) => {
            if (!isCurrentGeneration()) return;
            // Erro do PRÓPRIO substituto (d4): NÃO passa por
            // handleQueryError nem registra nova substituição — marca o
            // conjunto primary em erro na guarda (selado); NÃO marca
            // flags de loaded (o gate de publish permanece fechado); a
            // resolutividade é julgada APÓS a transição
            // substituting→error. Tente primeiro publicar dados
            // sobreviventes quando o gate local já estiver aberto; se
            // estiver fechado, publish é no-op e o julgamento preserva
            // a regra do PR #413.
            fallbackResponded = true;
            noteRefreshFailure('fallback');
            storeError('fallback', fallbackErr?.message || String(fallbackErr));
            publish();
            judgeResolutiveError();
          }
        ));
        return;
      }
      if (absorbedBySubstitution) {
        // Absorvido também na UI, para QUALQUER código de erro
        // (failed-precondition, unavailable, permission-denied, …):
        // NÃO chama setError, NÃO altera estado visível — erros
        // 'primary' pós-substituição nunca entram no slot. MAS o ramo
        // NÃO retorna antes do RE-JULGAMENTO (item 6): o callback ligou
        // a flag do seu listener (caller) e um erro armazenado de outro
        // conjunto pode ter se tornado resolutivo neste ato.
        judgeResolutiveError();
        syncRefreshInFlight();
        return;
      }
      noteRefreshFailure(source);
      // Erro comum: vai para o SLOT (first-wins) e é re-julgado — NÃO
      // expõe nem encerra loading enquanto não for resolutivo.
      storeError(source, err?.message || String(err));
      if (err?.code !== 'permission-denied' && !String(err?.message).includes('insufficient permissions')) {
        console.warn('OrdersContext: aviso ao escutar query no Firestore:', queryName, err?.message || err);
      }
      publish();
      judgeResolutiveError();
    };

    // Escuta pedidos operacionais (pendentes / em produção)
    unsubscribers.push(onSnapshot(
      operationalQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!isCurrentGeneration()) return;
        // Conjunto primary já substituído: entrega tardia de primário
        // NÃO move mais os dados — só o fallback move o conjunto
        // (recordDelivery da guarda ignora 'primary' pós-substituição).
        // Mesma regra de absorção dos erros, no caminho de dados.
        if (isFallbackActive) return;
        // INV-2: a entrega comunica a origem à guarda — com
        // fromCache===false, confirma o conjunto primary nesta geração.
        refreshGuardRef.current.recordDelivery(myGeneration, 'primary', { fromCache: snapshot.metadata?.fromCache });
        // Notifica a origem autenticada quando um pedido de integração MCP/API entra após a carga inicial.
        if (operationalLoaded) {
          snapshot.docChanges().forEach((change) => {
            if (change.type === 'added') {
              const data = change.doc.data();
              const sourceLabels: Record<string, { label: string; icon: string }> = {
                'chatgpt-mcp': { label: 'conector ChatGPT', icon: '🤖' },
                chatgpt: { label: 'ChatGPT', icon: '🤖' },
                'mcp-api-key': { label: 'chave de API', icon: '🔌' },
                'mcp-external': { label: 'cliente MCP externo', icon: '🔌' },
              };
              const legacyChatGptTag = !data.source
                && Array.isArray(data.tags)
                && data.tags.some((tag: any) => String(tag?.name || '').toLowerCase() === 'chatgpt');
              const source = sourceLabels[data.source || (legacyChatGptTag ? 'chatgpt' : '')];

              if (source) {
                toast.success(`${source.icon} Novo pedido ${data.orderNumber || ''} recebido via ${source.label}.`, {
                  description: `${data.customerName || 'Cliente'} • ${data.productName || 'Personalizado'} • Entrega: ${data.deliveryDate || 'A definir'}`,
                  duration: 8000,
                });
              }
            }
          });
        }

        operationalOrders = mapSnapshot(snapshot);
        hasServerConfirmedData ||= snapshot.metadata?.fromCache === false;
        operationalLoaded = true;
        publish();
      },
      (err) => {
        if (!isCurrentGeneration()) return;
        operationalLoaded = true;
        handleQueryError('pedidos operacionais', err);
      }
    ));

    // Escuta histórico recente (entregues / cancelados)
    unsubscribers.push(onSnapshot(
      historicalQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!isCurrentGeneration()) return;
        // Conjunto primary já substituído: idem ao operacional acima —
        // entrega tardia de primário substituído é absorvida (sem mexer
        // em dados, loading ou erro via publish).
        if (isFallbackActive) return;
        refreshGuardRef.current.recordDelivery(myGeneration, 'primary', { fromCache: snapshot.metadata?.fromCache });
        historicalOrders = mapSnapshot(snapshot);
        hasServerConfirmedData ||= snapshot.metadata?.fromCache === false;
        historicalLoaded = true;
        publish();
      },
      (err) => {
        if (!isCurrentGeneration()) return;
        historicalLoaded = true;
        handleQueryError('histórico recente', err);
      }
    ));

    if (userProfile?.role === 'funcionario') {
      let assignedOperationalOrders: Order[] = [];
      let assignedHistoricalOrders: Order[] = [];
      let assignedOpLoaded = false;
      let assignedHistLoaded = false;
      const publishAssigned = () => {
        assignedOrders = [...assignedOperationalOrders, ...assignedHistoricalOrders];
        assignedLoaded = assignedOpLoaded && assignedHistLoaded;
        // A publicação e o julgamento formam o ato terminal da geração:
        // se o gate estiver aberto, a publicação degradada marca P antes
        // de o erro armazenado poder resolver; com gate fechado, publish
        // é no-op e judge preserva a resolução por erro da #413.
        publish();
        judgeResolutiveError();
      };

      const assignedOperationalQuery = query(
        collection(db, 'orders'),
        where('assignedTo', '==', user.uid),
        where('deletedAt', '==', null),
        where('status', 'in', ['pending', 'in-progress']),
        limit(1000)
      );
      const assignedHistoricalQuery = query(
        collection(db, 'orders'),
        where('assignedTo', '==', user.uid),
        where('deletedAt', '==', null),
        orderBy('createdAt', 'desc'),
        limit(200)
      );

      unsubscribers.push(onSnapshot(
        assignedOperationalQuery,
        { includeMetadataChanges: true },
        (snapshot) => {
          if (!isCurrentGeneration()) return;
          refreshGuardRef.current.recordDelivery(myGeneration, 'assigned', { fromCache: snapshot.metadata?.fromCache });
          assignedOperationalOrders = mapSnapshot(snapshot);
          hasServerConfirmedData ||= snapshot.metadata?.fromCache === false;
          assignedOpLoaded = true;
          publishAssigned();
        },
        (err) => {
          if (!isCurrentGeneration()) return;
          assignedOpLoaded = true;
          assignedLoaded = assignedOpLoaded && assignedHistLoaded;
          handleQueryError('pedidos atribuídos em andamento', err, 'assigned');
        }
      ));
      unsubscribers.push(onSnapshot(
        assignedHistoricalQuery,
        { includeMetadataChanges: true },
        (snapshot) => {
          if (!isCurrentGeneration()) return;
          refreshGuardRef.current.recordDelivery(myGeneration, 'assigned', { fromCache: snapshot.metadata?.fromCache });
          assignedHistoricalOrders = mapSnapshot(snapshot);
          hasServerConfirmedData ||= snapshot.metadata?.fromCache === false;
          assignedHistLoaded = true;
          publishAssigned();
        },
        (err) => {
          if (!isCurrentGeneration()) return;
          assignedHistLoaded = true;
          assignedLoaded = assignedOpLoaded && assignedHistLoaded;
          handleQueryError('histórico de pedidos atribuídos', err, 'assigned');
        }
      ));
    }

    return () => {
      clearTimeout(attemptTimeoutId);
      timeoutTranslationRef.current = null;
      unsubscribers.forEach(unsubscribe => unsubscribe());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, userProfile?.role, userProfile?.uid, authLoading, reloadToken]);

  // Enriquece pedidos com o nome do criador se disponível nos perfis
  const enrichedOrders = useMemo(() => {
    const profileMap = new Map<string, string>();
    profiles.forEach((p) => {
      if (p.uid) {
        const name = p.displayName || p.email;
        if (name) profileMap.set(p.uid, name);
      }
    });

    return allOrdersRaw.map((order) => {
      const existing = order.createdByName;
      if (existing && existing !== 'Usuário proprietário') {
        return order;
      }
      const resolved = (order.userId && profileMap.get(order.userId))
        || (order.userId === user?.uid ? user.displayName || user.email || 'Você' : undefined);

      if (!resolved) return order;
      return { ...order, createdByName: resolved };
    });
  }, [allOrdersRaw, profiles, user]);

  // Lista de membros de equipe para o filtro e resolução de nomes
  const teamMembers = useMemo((): TeamMemberOption[] => {
    if (userProfile?.role !== 'admin' && userProfile?.role !== 'funcionario') return [];

    const memberMap = new Map<string, TeamMemberOption>();

    profiles.forEach((p) => {
      memberMap.set(p.uid, {
        uid: p.uid,
        displayName: p.displayName || p.email || 'Usuário',
        email: p.email,
        role: p.role,
        orderCount: 0,
      });
    });

    enrichedOrders.forEach((o) => {
      if (o.assignedTo && !memberMap.has(o.assignedTo)) {
        memberMap.set(o.assignedTo, {
          uid: o.assignedTo,
          displayName: o.assignedToName || 'Funcionário',
          role: 'funcionario',
          orderCount: 0,
        });
      }
      if (o.userId && !memberMap.has(o.userId)) {
        memberMap.set(o.userId, {
          uid: o.userId,
          displayName: o.createdByName || 'Usuário',
          role: 'user',
          orderCount: 0,
        });
      }
    });

    // Contabiliza pedidos atribuídos ou de responsabilidade
    enrichedOrders.forEach((o) => {
      if (o.assignedTo && memberMap.has(o.assignedTo)) {
        memberMap.get(o.assignedTo)!.orderCount += 1;
      } else if (!o.assignedTo && o.userId && memberMap.has(o.userId)) {
        memberMap.get(o.userId)!.orderCount += 1;
      }
    });

    return Array.from(memberMap.values()).sort((a, b) => {
      if (a.role === 'admin' && b.role !== 'admin') return 1;
      if (a.role !== 'admin' && b.role === 'admin') return -1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [profiles, enrichedOrders, userProfile?.role]);

  const unassignedCount = useMemo(() => {
    // INV-1c: unassignedCount exige AMBOS os carimbos (pedidos E perfis)
    // casando com o escopo corrente; desencontro ⇒ 0.
    if (allOrdersStamped.scope !== currentScope || profilesStamped.scope !== currentScope || currentScope === null) {
      return 0;
    }
    return enrichedOrders.filter(o => !o.assignedTo).length;
  }, [enrichedOrders, allOrdersStamped.scope, profilesStamped.scope, currentScope]);

  const isFilterActive = useMemo(() => {
    if (userProfile?.role !== 'admin') return false;
    if (!selectedUserIds || selectedUserIds.length === 0) return false;
    if (selectedUserIds.length === 1 && selectedUserIds[0] === 'all') return false;
    return true;
  }, [userProfile?.role, selectedUserIds]);

  // Filtra pedidos se o admin tiver selecionado responsáveis específicos
  const filteredOrders = useMemo(() => {
    if (!isFilterActive) {
      return enrichedOrders;
    }

    return enrichedOrders.filter((order) => {
      // 1. "Sem responsável" selecionado
      if (selectedUserIds.includes('unassigned') && !order.assignedTo) {
        return true;
      }

      // 2. Pedido pertence ao parceiro selecionado (ou criador do pedido)
      if (order.userId && selectedUserIds.includes(order.userId)) {
        return true;
      }

      // 3. Responsável atribuído está entre os selecionados
      if (order.assignedTo && selectedUserIds.includes(order.assignedTo)) {
        return true;
      }

      return false;
    });
  }, [enrichedOrders, isFilterActive, selectedUserIds, profiles]);

  const selectedFilterLabel = useMemo(() => {
    if (!isFilterActive) return 'Todos (Tudo)';
    if (selectedUserIds.length === 1) {
      const id = selectedUserIds[0];
      if (id === 'unassigned') return 'Sem responsável';
      const member = teamMembers.find((m) => m.uid === id);
      return member?.displayName || '1 responsável';
    }
    if (selectedUserIds.length === 2) {
      const names = selectedUserIds.map((id) => {
        if (id === 'unassigned') return 'Sem responsável';
        const member = teamMembers.find((m) => m.uid === id);
        return member?.displayName || '1 responsável';
      });
      return names.join(', ');
    }
    return `${selectedUserIds.length} selecionados`;
  }, [isFilterActive, selectedUserIds, teamMembers]);

  const setSelectedUserIds = useCallback((ids: string[]) => {
    const cleanIds = ids.filter(Boolean);
    setSelectedUserIdsState(cleanIds);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(cleanIds));
    } catch {}
  }, []);

  const selectSoloUser = useCallback((id: string) => {
    setSelectedUserIds([id]);
  }, [setSelectedUserIds]);

  const toggleUserId = useCallback((id: string) => {
    setSelectedUserIdsState((prev) => {
      let next: string[];
      if (id === 'all') {
        next = [];
      } else if (prev.includes(id)) {
        next = prev.filter((x) => x !== id && x !== 'all');
      } else {
        next = [...prev.filter((x) => x !== 'all'), id];
      }
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const selectAllUsers = useCallback(() => {
    setSelectedUserIds([]);
  }, [setSelectedUserIds]);

  const clearUserFilter = useCallback(() => {
    setSelectedUserIds([]);
  }, [setSelectedUserIds]);

  const activePartnerId = useMemo(() => {
    if (userProfile?.role !== 'admin' || !isFilterActive) return null;
    if (selectedUserIds.length === 1 && selectedUserIds[0] !== 'unassigned' && selectedUserIds[0] !== 'all') {
      return selectedUserIds[0];
    }
    return null;
  }, [userProfile?.role, isFilterActive, selectedUserIds]);

  const matchesSelectedUser = useCallback((itemUserId?: string | null) => {
    if (userProfile?.role !== 'admin' || !isFilterActive) return true;
    if (!itemUserId) return selectedUserIds.includes('unassigned');
    return selectedUserIds.includes(itemUserId);
  }, [userProfile?.role, isFilterActive, selectedUserIds]);

  const archivedOrders = useMemo(() => filteredOrders.filter(o => Boolean(o.isArchived)), [filteredOrders]);
  const activeOrders = useMemo(() => filteredOrders.filter(o => !o.isArchived), [filteredOrders]);

  return (
    <OrdersContext.Provider
      value={{
        orders: filteredOrders,
        allOrders: enrichedOrders,
        archivedOrders,
        activeOrders,
        loading,
        error,
        refreshOrders,
        lastOrdersSnapshotAt,
        forceRefreshOrders,
        ordersRefreshInFlight,
        hasDisplayablePublishedOrders,
        selectedUserIds,
        setSelectedUserIds,
        selectSoloUser,
        toggleUserId,
        selectAllUsers,
        clearUserFilter,
        teamMembers,
        unassignedCount,
        isFilterActive,
        selectedFilterLabel,
        activePartnerId,
        matchesSelectedUser,
        convertedCatalogOrderIds,
        convertedCatalogOrderIdsState,
      }}
    >
      {children}
    </OrdersContext.Provider>
  );
}

export function useOrders() {
  return useContext(OrdersContext);
}
