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

export function OrdersProvider({ children }: { children: ReactNode }) {
  const { user, userProfile, loading: authLoading } = useAuth();
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [convertedCatalogOrderIds, setConvertedCatalogOrderIds] = useState<ReadonlySet<string>>(EMPTY_CONVERTED_IDS);
  const [convertedCatalogOrderIdsState, setConvertedCatalogOrderIdsState] = useState<ConvertedCatalogOrderIdsLoadState>('loading');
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

  const refreshOrders = useCallback(() => {
    setReloadToken((prev) => prev + 1);
  }, []);

  /**
   * Reassina os listeners de pedidos incrementando o reloadToken (os efeitos
   * de pedidos e de perfis dependem dele), mas apenas quando a guarda de
   * agendaRefresh permite — ver shouldRequestOrdersRefresh.
   */
  const forceRefreshOrders = useCallback((options?: { manual?: boolean }) => {
    const allowed = refreshGuardRef.current.tryRequest(Date.now(), {
      lastSnapshotAt: lastOrdersSnapshotAtRef.current,
      isVisible: typeof document === 'undefined' || document.visibilityState === 'visible',
      manual: options?.manual,
      hasAssigned: userProfile?.role === 'funcionario',
    });
    // Mesmo negado, o chamado pode ter resolvido uma tentativa por timeout.
    syncRefreshInFlight();
    if (!allowed) return false;
    grantedGenerationRef.current = refreshGuardRef.current.getGeneration();
    setReloadToken((prev) => prev + 1);
    return true;
  }, [syncRefreshInFlight, userProfile?.role]);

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
  useEffect(() => {
    if (!user || !userProfile || authLoading) {
      setConvertedCatalogOrderIds(EMPTY_CONVERTED_IDS);
      setConvertedCatalogOrderIdsState('loading');
      return;
    }
    let cancelled = false;
    setConvertedCatalogOrderIds(EMPTY_CONVERTED_IDS);
    setConvertedCatalogOrderIdsState('loading');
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
      setConvertedCatalogOrderIds(result.ids);
      setConvertedCatalogOrderIdsState(result.state);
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
    if (!user || !userProfile || authLoading) {
      setAllOrders([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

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
    // Timeout da tentativa: se nenhum publish completo resolver em 30s
    // (listener silencioso, que nem entrega nem erra), a guarda resolve a
    // tentativa como falha sozinha.
    const attemptStartedAt = guard.getAttemptStartedAt() ?? Date.now();
    const attemptTimeoutId = setTimeout(() => {
      if (refreshGuardRef.current.checkTimeout(Date.now())) {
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
      setAllOrders(orders);
      setLoading(false);
      setError(null);
      // Frescor honesto: o timestamp só avança quando o publish é COMPLETO
      // (todos os conjuntos da geração limpos na guarda). Publish degradado
      // atualiza os dados exibidos, mas NÃO avança o timestamp — e, se
      // houver conjunto em erro, resolve a tentativa como falha na guarda.
      // Geração morta ('ignored') não mexe na guarda.
      if (refreshGuardRef.current.recordPublish(myGeneration) === 'complete') {
        const snapshotAt = Date.now();
        lastOrdersSnapshotAtRef.current = snapshotAt;
        setLastOrdersSnapshotAt(snapshotAt);
      }
      syncRefreshInFlight();
    };

    // Erro de listener desta geração: marca APENAS o conjunto da fonte
    // como em erro na guarda (contabilidade por conjunto — agendaRefresh).
    // Erro sozinho NÃO resolve a tentativa nem conta falha: a tentativa
    // resolve no publish (completo ⇒ sucesso; degradado ⇒ falha) ou no
    // timeout de 30s. Após 3 falhas consecutivas, os gatilhos automáticos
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
        }
        isFallbackActive = true;
        refreshGuardRef.current.recordSubstitution(myGeneration);
        syncRefreshInFlight();
        console.warn('OrdersContext: índice composto ausente. Ativando fallback para consulta unificada.');
        const fallbackQuery = userProfile?.role === 'admin'
          ? query(collection(db, 'orders'), where('deletedAt', '==', null), orderBy('createdAt', 'desc'), limit(200))
          : query(collection(db, 'orders'), where('userId', '==', user.uid), where('deletedAt', '==', null), orderBy('createdAt', 'desc'), limit(200));

        unsubscribers.push(onSnapshot(
          fallbackQuery,
          (snapshot) => {
            if (!isCurrentGeneration()) return;
            // Entrega do substituto: move o conjunto primary para limpo;
            // o publish() abaixo decide o desfecho pelos conjuntos.
            refreshGuardRef.current.recordDelivery(myGeneration, 'fallback');
            operationalOrders = mapSnapshot(snapshot);
            historicalOrders = [];
            operationalLoaded = true;
            historicalLoaded = true;
            publish();
          },
          (fallbackErr) => {
            if (!isCurrentGeneration()) return;
            // Erro do PRÓPRIO substituto: NÃO passa por handleQueryError nem
            // registra nova substituição — marca o conjunto primary em erro
            // (selado) e a tentativa resolve no publish/timeout, 1×.
            noteRefreshFailure('fallback');
            setError(fallbackErr.message);
            setLoading(false);
          }
        ));
        return;
      }
      if (absorbedBySubstitution) {
        // Absorvido também na UI, para QUALQUER código de erro
        // (failed-precondition, unavailable, permission-denied, …):
        // NÃO chama setError, NÃO mexe em setLoading, NÃO altera estado
        // visível — só sincroniza o estado de refresh em voo. Sem este
        // retorno, um erro tardio comum do primário substituído derruba
        // a agenda inteira para a tela de erro mesmo com o fallback
        // saudável e a guarda íntegra.
        syncRefreshInFlight();
        return;
      }
      noteRefreshFailure(source);
      if (err?.code !== 'permission-denied' && !String(err?.message).includes('insufficient permissions')) {
        console.warn('OrdersContext: aviso ao escutar query no Firestore:', queryName, err?.message || err);
      }
      setError(err?.message || String(err));
      setLoading(false);
    };

    // Escuta pedidos operacionais (pendentes / em produção)
    unsubscribers.push(onSnapshot(
      operationalQuery,
      (snapshot) => {
        if (!isCurrentGeneration()) return;
        // Conjunto primary já substituído: entrega tardia de primário
        // NÃO move mais os dados — só o fallback move o conjunto
        // (recordDelivery da guarda ignora 'primary' pós-substituição).
        // Mesma regra de absorção dos erros, no caminho de dados.
        if (isFallbackActive) return;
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
      (snapshot) => {
        if (!isCurrentGeneration()) return;
        // Conjunto primary já substituído: idem ao operacional acima —
        // entrega tardia de primário substituído é absorvida (sem mexer
        // em dados, loading ou erro via publish).
        if (isFallbackActive) return;
        historicalOrders = mapSnapshot(snapshot);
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
        publish();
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
        (snapshot) => {
          if (!isCurrentGeneration()) return;
          assignedOperationalOrders = mapSnapshot(snapshot);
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
        (snapshot) => {
          if (!isCurrentGeneration()) return;
          assignedHistoricalOrders = mapSnapshot(snapshot);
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
      unsubscribers.forEach(unsubscribe => unsubscribe());
    };
  }, [user, userProfile?.role, authLoading, reloadToken]);

  // Enriquece pedidos com o nome do criador se disponível nos perfis
  const enrichedOrders = useMemo(() => {
    const profileMap = new Map<string, string>();
    profiles.forEach((p) => {
      if (p.uid) {
        const name = p.displayName || p.email;
        if (name) profileMap.set(p.uid, name);
      }
    });

    return allOrders.map((order) => {
      const existing = order.createdByName;
      if (existing && existing !== 'Usuário proprietário') {
        return order;
      }
      const resolved = (order.userId && profileMap.get(order.userId))
        || (order.userId === user?.uid ? user.displayName || user.email || 'Você' : undefined);

      if (!resolved) return order;
      return { ...order, createdByName: resolved };
    });
  }, [allOrders, profiles, user]);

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
    return enrichedOrders.filter(o => !o.assignedTo).length;
  }, [enrichedOrders]);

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
