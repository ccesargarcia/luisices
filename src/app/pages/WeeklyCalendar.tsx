import { useState, useMemo, useEffect, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { parseLocalDate, formatDateDayMonth } from '../utils/date';
import { Order, OrderStatus, WeekDay } from '../types';
import { OrderDetailsDialog } from '../components/OrderDetailsDialog';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import {
  ChevronLeft,
  ChevronRight,
  Calendar as CalendarIcon,
  Loader2,
  TrendingUp,
  Users,
  UserCheck,
  Repeat2,
  CalendarDays,
  Package,
  Tag as TagIcon,
  MessageCircle,
  ExternalLink,
  Eye,
  EyeOff,
  ArrowLeft,
  AlertTriangle,
} from 'lucide-react';
import { isOrderCompletedUnpaid } from '../utils/orderArchiveGate';
import { useFirebaseOrders } from '../../hooks/useFirebaseOrders';
import { useTickingToday } from '../../hooks/useTickingToday';
import { AgendaFreshnessIndicator } from '../components/agenda/AgendaFreshnessIndicator';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useHideFinancialValues } from '../../hooks/useHideFinancialValues';
import { normalizePhoneForWhatsApp, openWhatsAppForOrder } from '../utils/whatsapp';
import { orderToIllustratedNoteQuote } from '../utils/quoteIllustratedNote';
import { QuoteIllustratedNoteDialog } from '../components/quotes/QuoteIllustratedNoteDialog';
import { applyColorTheme, type ColorThemeKey } from '../utils/colorThemes';
import { AdminTeamFilter } from '../components/AdminTeamFilter';
import { firebaseOrderService } from '../../services/firebaseOrderService';
import { toast } from 'sonner';
import { cn } from '../components/ui/utils';
import { useAuth } from '../../contexts/AuthContext';
import { getTextColor } from '../utils/tagColors';
import {
  ALL_ORDER_TAGS_FILTER_VALUE,
  getOrderTagFilterValue,
  getUniqueOrderTags,
  orderMatchesTag,
} from '../utils/orderTagFilters';
import {
  buildUpcomingOrderGroups,
  countNextWeekDeliveries,
  UpcomingHorizonDays,
} from '../utils/weeklyCalendarUpcoming';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';

function hexToRgba(hex: string, alpha: number) {
  const cleanHex = hex.replace('#', '');
  const r = parseInt(cleanHex.slice(0, 2), 16) || 0;
  const g = parseInt(cleanHex.slice(2, 4), 16) || 0;
  const b = parseInt(cleanHex.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Converte Date para string "YYYY-MM-DD" local (evita bug de shift UTC à noite no Brasil) */
function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const STATUS_LABELS: Record<OrderStatus, string> = {
  pending: 'Pendente',
  'in-progress': 'Em Produção',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

const STATUS_BADGE_CLASSES: Record<OrderStatus, string> = {
  pending: 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  'in-progress': 'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800',
  completed: 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
  cancelled: 'bg-red-100 text-red-900 border-red-300 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800',
};

type StatusFilter = '' | OrderStatus;
type CalendarViewMode = 'adaptive' | 'board' | 'day' | 'upcoming';
interface WeeklyBoardDrag {
  pointerId: number;
  startX: number;
  startScrollLeft: number;
  dragging: boolean;
}

export function WeeklyCalendar({ standalone = false }: { standalone?: boolean }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { settings } = useUserSettings();
  const [noteOrder, setNoteOrder] = useState<Order | null>(null);
  const { hideValues, toggleHideValues, maskCurrency } = useHideFinancialValues();
  const {
    orders,
    loading,
    error,
    isFilterActive,
    selectedFilterLabel,
    clearUserFilter,
    teamMembers,
    lastOrdersSnapshotAt,
    forceRefreshOrders,
    ordersRefreshInFlight,
    hasDisplayablePublishedOrders,
  } = useFirebaseOrders();

  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [currentWeekOffset, setCurrentWeekOffset] = useState(0);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [onlyExchanges, setOnlyExchanges] = useState(false);
  const [tagFilter, setTagFilter] = useState(ALL_ORDER_TAGS_FILTER_VALUE);
  const initialViewParam = searchParams.get('view');
  const initialHorizonParam = searchParams.get('horizon');
  const [selectedDayIndex, setSelectedDayIndex] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<CalendarViewMode>(
    initialViewParam === 'board' || initialViewParam === 'day' || initialViewParam === 'upcoming'
      ? initialViewParam
      : 'adaptive'
  );
  const [upcomingHorizon, setUpcomingHorizon] = useState<UpcomingHorizonDays>(
    initialHorizonParam === '30' ? 30 : 14
  );

  useEffect(() => {
    if (!standalone) return;
    applyColorTheme((settings?.colorTheme as ColorThemeKey) ?? 'default', settings?.customColorHex);
  }, [standalone, settings?.colorTheme, settings?.customColorHex]);
  const [hasWeeklyBoardOverflow, setHasWeeklyBoardOverflow] = useState(false);
  const weeklyBoardViewportRef = useRef<HTMLDivElement>(null);
  const weeklyBoardContentRef = useRef<HTMLDivElement>(null);
  const weeklyBoardDragRef = useRef<WeeklyBoardDrag | null>(null);
  const suppressBoardClickRef = useRef(false);

  const handleWeeklyBoardPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !hasWeeklyBoardOverflow) return;
    weeklyBoardDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: event.currentTarget.scrollLeft,
      dragging: false,
    };
  };

  const handleWeeklyBoardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.buttons & 1) === 0) {
      weeklyBoardDragRef.current = null;
      return;
    }
    const drag = weeklyBoardDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    if (!drag.dragging && Math.abs(deltaX) > 5) {
      drag.dragging = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (drag.dragging) {
      event.currentTarget.scrollLeft = drag.startScrollLeft - deltaX;
      event.preventDefault();
    }
  };

  const handleWeeklyBoardPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = weeklyBoardDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.dragging) {
      suppressBoardClickRef.current = true;
      window.setTimeout(() => {
        suppressBoardClickRef.current = false;
      }, 0);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
    weeklyBoardDragRef.current = null;
  };

  const handleWeeklyBoardClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressBoardClickRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    suppressBoardClickRef.current = false;
  };

  useEffect(() => {
    const viewport = weeklyBoardViewportRef.current;
    const content = weeklyBoardContentRef.current;
    if (!viewport || !content) return;

    const updateOverflow = () => {
      setHasWeeklyBoardOverflow(viewport.scrollWidth > viewport.clientWidth + 1);
    };
    updateOverflow();

    const observer = new ResizeObserver(updateOverflow);
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [viewMode, loading, error]);

  // Hoje no horário local — tick de 60s: o valor só muda na virada do dia.
  // A semana exibida é (semana corrente + currentWeekOffset): com offset 0 a
  // vista acompanha a virada; com offset ≠ 0 mantém o mesmo deslocamento
  // relativo à nova semana corrente (o offset do usuário nunca é resetado).
  const todayStr = useTickingToday();

  // Calcula os 7 dias da semana (Segunda a Domingo) no fuso local
  const weekDays = useMemo((): WeekDay[] => {
    const today = parseLocalDate(todayStr);
    // Normaliza para meio-dia para neutralizar qualquer DST ou drift de meia-noite
    today.setHours(12, 0, 0, 0);

    // Ajusta para a segunda-feira da semana (0 = seg, ..., 6 = dom)
    const dayOfWeek = (today.getDay() + 6) % 7;
    const startOfWeek = new Date(today);
    startOfWeek.setDate(today.getDate() - dayOfWeek + currentWeekOffset * 7);

    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(startOfWeek);
      date.setDate(startOfWeek.getDate() + i);
      const dateStr = toLocalDateStr(date);
      return {
        date: dateStr,
        dayName: date.toLocaleDateString('pt-BR', { weekday: 'long' }),
        orders: orders.filter((o) => o.deliveryDate === dateStr && !o.isArchived),
      };
    });
  }, [orders, currentWeekOffset, todayStr]);

  // Se o usuário estiver na semana atual, foca no dia de hoje por padrão na visão mobile
  const activeDayIndex = useMemo(() => {
    if (selectedDayIndex !== null && selectedDayIndex >= 0 && selectedDayIndex < 7) {
      return selectedDayIndex;
    }
    const todayIdx = weekDays.findIndex((d) => d.date === todayStr);
    if (todayIdx !== -1) return todayIdx;
    // Se hoje não estiver nessa semana, escolhe o primeiro dia com pedidos ou segunda-feira (0)
    const firstWithOrders = weekDays.findIndex((d) => d.orders.length > 0);
    return firstWithOrders !== -1 ? firstWithOrders : 0;
  }, [weekDays, todayStr, selectedDayIndex]);

  const upcomingGroups = useMemo(
    () => buildUpcomingOrderGroups(orders, todayStr, upcomingHorizon),
    [orders, todayStr, upcomingHorizon],
  );

  const nextWeekDeliveriesCount = useMemo(
    () => countNextWeekDeliveries(orders, todayStr),
    [orders, todayStr],
  );

  const activeScopeOrders = useMemo(
    () =>
      viewMode === 'upcoming'
        ? upcomingGroups.flatMap((group) => group.orders)
        : weekDays.flatMap((day) => day.orders),
    [viewMode, upcomingGroups, weekDays],
  );

  const weekStats = useMemo(() => {
    const total = activeScopeOrders.length;
    const value = activeScopeOrders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + (o.price ?? 0), 0);
    return { total, value };
  }, [activeScopeOrders]);

  const weekTags = useMemo(
    () => getUniqueOrderTags(activeScopeOrders),
    [activeScopeOrders],
  );

  useEffect(() => {
    if (tagFilter !== ALL_ORDER_TAGS_FILTER_VALUE && !weekTags.some((tag) => getOrderTagFilterValue(tag.name) === tagFilter)) {
      setTagFilter(ALL_ORDER_TAGS_FILTER_VALUE);
    }
  }, [weekTags, tagFilter]);

  const matchesTagFilter = (order: Order) => orderMatchesTag(order, tagFilter);
  const matchesScopeFilters = (order: Order) => matchesTagFilter(order) && (!onlyExchanges || Boolean(order.isExchange));

  const filterDayOrders = (dayOrders: Order[]) => dayOrders.filter(
    (order) => matchesScopeFilters(order) && (!statusFilter || order.status === statusFilter)
  );

  const getWeekRange = () => {
    if (!weekDays.length) return '';
    const fmt = (d: Date, year?: boolean) =>
      d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', ...(year ? { year: 'numeric' } : {}) });
    const first = parseLocalDate(weekDays[0].date);
    const last = parseLocalDate(weekDays[6].date);
    return `${fmt(first)} \u2013 ${fmt(last, true)}`;
  };

  const handleUpdateStatus = async (orderId: string, status: OrderStatus) => {
    try {
      const order = orders.find((o) => o.id === orderId);
      await firebaseOrderService.updateOrderStatus(orderId, status, order?.version);
      if (selectedOrder) setSelectedOrder({ ...selectedOrder, status, version: (selectedOrder.version || 1) + 1 });
    } catch (err) {
      console.error('Erro ao atualizar status:', err);
      const code = (err as { code?: string })?.code;
      toast.error(
        code === 'permission-denied'
          ? 'Você não tem permissão para alterar o status deste pedido.'
          : 'Erro ao atualizar status do pedido'
      );
    }
  };

  const handleDeleteOrder = async (orderId: string) => {
    try {
      await firebaseOrderService.deleteOrder(orderId);
      setDetailsOpen(false);
      setSelectedOrder(null);
    } catch (err) {
      console.error('Erro ao deletar pedido:', err);
      const code = (err as { code?: string })?.code;
      toast.error(
        code === 'permission-denied'
          ? 'Você não tem permissão para excluir este pedido.'
          : 'Não foi possível remover o pedido. Tente novamente.'
      );
    }
  };

  const handleOrderClick = (order: Order) => {
    const creatorName = (order.createdByName && order.createdByName !== 'Usuário proprietário')
      ? order.createdByName
      : teamMembers.find(m => m.uid === order.userId)?.displayName
        || (order.userId === user?.uid ? user.displayName || user.email || 'Você' : undefined)
        || (order.createdByName !== 'Usuário proprietário' ? order.createdByName : undefined);

    setSelectedOrder({
      ...order,
      createdByName: creatorName,
    });
    setDetailsOpen(true);
  };

  const renderWhatsAppButton = (order: Order) => {
    // Com a ação illustrated_note, o botão abre a Nota Ilustrada — que não
    // precisa de telefone — e renderiza mesmo sem telefone, mas só para
    // NÃO-permuta: o ramo da Nota exclui permuta no onClick, então sem
    // telefone o clique seria no-op. O ramo de WhatsApp depende do
    // telefone normalizado.
    if (!(settings?.whatsappOrderAction === 'illustrated_note' && !order.isExchange)
      && !normalizePhoneForWhatsApp(order.customerPhone)) return null;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Enviar WhatsApp para ${order.customerName}`}
        title="Enviar mensagem no WhatsApp"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (settings?.whatsappOrderAction === 'illustrated_note' && !order.isExchange) {
            setNoteOrder(order);
          } else {
            openWhatsAppForOrder(order, settings?.whatsappOrderTemplate, settings?.businessName);
          }
        }}
        className="size-7 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400 shrink-0"
      >
        <MessageCircle className="size-3.5" />
      </Button>
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // INV-1e (PR #411): a tela de erro só aparece quando error≠null E NÃO
  // há dados exibíveis no escopo — predicado sobre o ESTADO DO ESCOPO
  // (hasDisplayablePublishedOrders = P ∧ lista PUBLICADA carimbada do
  // escopo não-vazia), nunca sobre a lista filtrada do consumidor:
  // publish só de cache (¬P) que populou a lista NÃO esconde o erro
  // resolutivo, e filtro de equipe que zera a lista filtrada NÃO expõe
  // a tela de erro quando P ∧ lista publicada não-vazia. Com dados
  // exibíveis, erro de background não substitui a UI nem desmonta
  // diálogos; publish completo de lista vazia é UI válida, mas erro
  // posterior a ele É exposto (lista vazia ⇒ sem dados exibíveis).
  if (error && !hasDisplayablePublishedOrders) {
    return (
      <div className="flex items-center justify-center h-96 text-center">
        <div>
          <p className="text-lg font-semibold text-destructive">Erro ao carregar pedidos</p>
          <p className="text-sm text-muted-foreground mt-2">{error}</p>
          {/* INV-3: TODO estado terminal sem dados exibidos por erro
              (standalone e embutida) traz o AgendaFreshnessIndicator com
              EXATAMENTE a fiação do cabeçalho. Durante a tentativa
              disparada daqui, a mensagem de erro permanece visível até o
              desfecho (a abertura não limpa o erro); tentativa que falha
              de novo mantém esta tela com o controle reabilitado. */}
          <div className="mt-4 flex justify-center">
            <AgendaFreshnessIndicator
              lastSnapshotAt={lastOrdersSnapshotAt}
              onRefresh={() => forceRefreshOrders({ manual: true })}
              refreshInFlight={ordersRefreshInFlight}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-full">
      {/* Header Principal */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Agenda Semanal</h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Acompanhe o cronograma de entregas e capacidade de produção
          </p>
        </div>

        {/* Controles de Semana e Filtro de Equipe */}
        <div className="flex flex-wrap items-center gap-2">
          <AgendaFreshnessIndicator
            lastSnapshotAt={lastOrdersSnapshotAt}
            onRefresh={() => forceRefreshOrders({ manual: true })}
            refreshInFlight={ordersRefreshInFlight}
          />

          <AdminTeamFilter variant="inline" />

          {/* Navegador de Semanas ou Horizonte Próximos */}
          {viewMode === 'upcoming' ? (
            <div className="inline-flex items-center gap-1 rounded-lg border bg-card/80 p-1 shadow-xs" role="group" aria-label="Horizonte de dias">
              {([14, 30] as UpcomingHorizonDays[]).map((days) => (
                <Button
                  key={days}
                  type="button"
                  size="sm"
                  variant={upcomingHorizon === days ? 'secondary' : 'ghost'}
                  aria-pressed={upcomingHorizon === days}
                  onClick={() => setUpcomingHorizon(days)}
                  className={cn(
                    'h-8 px-2.5 text-xs',
                    upcomingHorizon === days && 'bg-primary/15 text-primary font-semibold'
                  )}
                >
                  {days} dias
                </Button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-1 sm:gap-1.5 bg-card/80 border rounded-lg p-1 shadow-xs">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Semana anterior"
                onClick={() => setCurrentWeekOffset((o) => o - 1)}
                className="size-8"
              >
                <ChevronLeft className="size-4" />
              </Button>

              <div className="flex items-center gap-1.5 px-2.5 py-1 text-xs sm:text-sm font-medium">
                <CalendarIcon className="size-3.5 text-primary" />
                <span className="truncate whitespace-nowrap">{getWeekRange()}</span>
              </div>

              <Button
                variant="ghost"
                size="icon"
                aria-label="Próxima semana"
                onClick={() => setCurrentWeekOffset((o) => o + 1)}
                className="size-8"
              >
                <ChevronRight className="size-4" />
              </Button>

              {currentWeekOffset !== 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentWeekOffset(0)}
                  className="h-7 px-2 text-xs font-medium ml-1"
                >
                  Hoje
                </Button>
              )}
            </div>
          )}

          {nextWeekDeliveriesCount > 0 && viewMode !== 'upcoming' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setViewMode('upcoming')}
              className="h-9 rounded-lg border-primary/30 bg-primary/5 px-3 text-xs font-medium text-primary hover:bg-primary/10"
            >
              Próx. semana: {nextWeekDeliveriesCount}{' '}
              {nextWeekDeliveriesCount === 1 ? 'entrega' : 'entregas'}
            </Button>
          )}

          <Button
            type="button"
            variant={hideValues ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={hideValues}
            onClick={toggleHideValues}
            className={cn(
              'h-9 gap-1.5 px-3 text-xs font-medium',
              hideValues && 'bg-primary/15 text-primary border-primary/30'
            )}
          >
            {hideValues ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            <span>{hideValues ? 'Mostrar valores' : 'Ocultar valores'}</span>
          </Button>

          {standalone ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigate('/agenda')}
              className="h-9 gap-1.5 px-3 text-xs font-medium"
            >
              <ArrowLeft className="size-3.5" />
              <span>Abrir painel</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const params = new URLSearchParams();
                if (viewMode !== 'adaptive') params.set('view', viewMode);
                if (viewMode === 'upcoming') params.set('horizon', String(upcomingHorizon));
                const query = params.toString();
                const targetUrl = `/agenda/janela${query ? `?${query}` : ''}`;
                const availW = window.screen?.availWidth || window.innerWidth;
                const availH = window.screen?.availHeight || window.innerHeight;
                const features = `popup=yes,width=${availW},height=${availH},left=0,top=0,resizable=yes,scrollbars=yes`;
                const popup = window.open(targetUrl, 'luisices-agenda', features);
                if (!popup) {
                  navigate(targetUrl);
                } else {
                  popup.focus();
                }
              }}
              className="h-9 gap-1.5 px-3 text-xs font-medium"
              title="Abrir agenda em uma nova janela separada"
            >
              <ExternalLink className="size-3.5" />
              <span>Nova janela</span>
            </Button>
          )}
        </div>
      </div>

      {/* Alerta de Filtro de Equipe Ativo */}
      {isFilterActive && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs sm:text-sm text-primary shadow-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="size-4 shrink-0" />
            <span className="truncate">
              Agenda filtrada por: <strong>{selectedFilterLabel}</strong> ({weekStats.total} {weekStats.total === 1 ? 'entrega' : 'entregas'} na semana)
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={clearUserFilter}
            className="h-6 text-xs text-primary hover:bg-primary/10 shrink-0 font-medium"
          >
            Ver tudo
          </Button>
        </div>
      )}

      {/* Barra de Resumo e Filtro de Status */}
      <div className="flex flex-col gap-3 bg-muted/30 border rounded-xl p-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex items-center gap-3 text-xs sm:text-sm text-muted-foreground flex-wrap">
          <span className="flex items-center gap-1.5">
            <TrendingUp className="size-4 text-primary" />
            <span>
              <strong className="text-foreground">{weekStats.total}</strong>
              {weekStats.total === 1 ? ' entrega' : ' entregas'}
            </span>
          </span>
          {weekStats.value > 0 && (
            <span className="text-muted-foreground/60 hidden xs:inline">•</span>
          )}
          {weekStats.value > 0 && (
            <span>
              <strong className="text-foreground">{maskCurrency(weekStats.value)}</strong> em produção
            </span>
          )}
        </div>

        {/* Filtros de Status (Touch-friendly) */}
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto pb-1 sm:pb-0 scrollbar-none">
            <Button
              size="sm"
              variant={statusFilter === '' ? 'secondary' : 'ghost'}
              onClick={() => setStatusFilter('')}
              className={cn(
                'h-7 text-xs px-2.5 rounded-full shrink-0',
                statusFilter === '' && 'bg-primary/10 text-primary font-medium'
              )}
            >
              Todos ({activeScopeOrders.filter(matchesScopeFilters).length})
            </Button>
            {(Object.keys(STATUS_LABELS) as OrderStatus[]).map((s) => {
              const count = activeScopeOrders.filter((o) => matchesScopeFilters(o) && o.status === s).length;
              if (count === 0 && statusFilter !== s) return null;
              return (
                <Button
                  key={s}
                  size="sm"
                  variant={statusFilter === s ? 'secondary' : 'ghost'}
                  onClick={() => setStatusFilter(statusFilter === s ? '' : s)}
                  className={cn(
                    'h-7 text-xs px-2.5 rounded-full shrink-0',
                    statusFilter === s && 'bg-primary/10 text-primary font-medium'
                  )}
                >
                  {STATUS_LABELS[s]} {count > 0 ? `(${count})` : ''}
                </Button>
              );
            })}
            {(() => {
              const exchangeCount = activeScopeOrders.filter(
                (o) => matchesTagFilter(o) && (!statusFilter || o.status === statusFilter) && Boolean(o.isExchange),
              ).length;
              if (exchangeCount === 0 && !onlyExchanges) return null;
              return (
                <Button
                  type="button"
                  size="sm"
                  variant={onlyExchanges ? 'secondary' : 'ghost'}
                  aria-pressed={onlyExchanges}
                  onClick={() => setOnlyExchanges((prev) => !prev)}
                  className={cn(
                    'h-7 text-xs px-2.5 rounded-full shrink-0 gap-1',
                    onlyExchanges && 'bg-primary/15 text-primary font-medium'
                  )}
                >
                  <Repeat2 className="size-3" />
                  Permutas {exchangeCount > 0 ? `(${exchangeCount})` : ''}
                </Button>
              );
            })()}
          </div>

          <Select
            value={weekTags.length > 0 ? tagFilter : ''}
            onValueChange={setTagFilter}
            disabled={weekTags.length === 0}
          >
            <SelectTrigger
              aria-label="Filtrar agenda por tag"
              className="h-9 w-full shrink-0 bg-background/80 text-xs sm:w-44"
            >
              <TagIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <SelectValue
                placeholder={
                  weekTags.length > 0
                    ? 'Todas as tags'
                    : viewMode === 'upcoming'
                      ? 'Sem tags no período'
                      : 'Sem tags nesta semana'
                }
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ORDER_TAGS_FILTER_VALUE}>Todas as tags</SelectItem>
              {weekTags.map((tag) => (
                <SelectItem key={getOrderTagFilterValue(tag.name)} value={getOrderTagFilterValue(tag.name)}>
                  {tag.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="inline-flex shrink-0 items-center gap-1 rounded-lg border bg-background/70 p-1" role="group" aria-label="Visualização da agenda">
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'board' ? 'secondary' : 'ghost'}
              aria-pressed={viewMode === 'board'}
              onClick={() => setViewMode('board')}
              className="h-8 px-2.5 text-xs"
            >
              Semana
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'day' ? 'secondary' : 'ghost'}
              aria-pressed={viewMode === 'day'}
              onClick={() => setViewMode('day')}
              className="h-8 px-2.5 text-xs"
            >
              Apenas o dia
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'upcoming' ? 'secondary' : 'ghost'}
              aria-pressed={viewMode === 'upcoming'}
              onClick={() => setViewMode('upcoming')}
              className="h-8 px-2.5 text-xs"
            >
              Próximos
            </Button>
          </div>
        </div>
      </div>

      {/* VISÃO CONTÍNUA DE PRÓXIMOS PEDIDOS (14 ou 30 dias) */}
      {viewMode === 'upcoming' && (() => {
        const visibleGroups = upcomingGroups
          .map((group) => ({
            ...group,
            visibleOrders: filterDayOrders(group.orders),
          }))
          .filter((group) => group.visibleOrders.length > 0);

        if (visibleGroups.length === 0) {
          return (
            <Card className="border-dashed bg-card/60">
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                <CalendarDays className="size-8 mx-auto mb-2 opacity-30" />
                Nenhuma entrega prevista para os próximos {upcomingHorizon} dias
                {(statusFilter || onlyExchanges || tagFilter !== ALL_ORDER_TAGS_FILTER_VALUE) ? ' com os filtros atuais' : ''}.
              </CardContent>
            </Card>
          );
        }

        return (
          <div className="space-y-5">
            {visibleGroups.map((group, index) => {
              const showSectionHeader =
                index === 0 || visibleGroups[index - 1].section !== group.section;
              const shortWeekday = group.dayName.split('-')[0];
              const dayPrefix = group.isToday
                ? 'Hoje · '
                : group.isTomorrow
                  ? 'Amanhã · '
                  : '';

              return (
                <section key={group.date} className="space-y-2.5">
                  {showSectionHeader && (
                    <div className="flex items-center gap-3 pt-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {group.sectionLabel}
                      </span>
                      <div className="h-px flex-1 bg-border/60" />
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={cn(
                          'size-2 rounded-full shrink-0',
                          group.isToday ? 'bg-primary' : 'bg-muted-foreground/50'
                        )}
                      />
                      <h2 className="text-sm sm:text-base font-semibold text-foreground capitalize truncate">
                        {dayPrefix}
                        {shortWeekday}, {formatDateDayMonth(group.date)}
                      </h2>
                    </div>
                    <Badge variant="outline" className="text-xs font-medium shrink-0">
                      {group.visibleOrders.length}{' '}
                      {group.visibleOrders.length === 1 ? 'entrega' : 'entregas'}
                    </Badge>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {group.visibleOrders.map((order) => (
                      <div
                        key={order.id}
                        onClick={() => handleOrderClick(order)}
                        className={cn(
                          'p-3.5 rounded-xl border bg-card hover:bg-muted/40 hover:border-primary/40 cursor-pointer transition-all shadow-xs space-y-2',
                          order.status === 'cancelled' && 'opacity-60'
                        )}
                        style={
                          order.cardColor
                            ? {
                                backgroundColor: hexToRgba(order.cardColor, 0.12),
                                borderColor: order.cardColor,
                                borderWidth: 1.5,
                              }
                            : undefined
                        }
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            {order.orderNumber && (
                              <div className="text-[11px] font-mono text-muted-foreground">
                                {order.orderNumber}
                              </div>
                            )}
                            <div
                              className={cn(
                                'font-semibold text-sm leading-tight truncate text-foreground',
                                order.status === 'cancelled' && 'line-through'
                              )}
                            >
                              {order.customerName}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {renderWhatsAppButton(order)}
                            <Badge
                              className={cn(
                                'text-[10px] px-2 py-0.5 border font-medium shrink-0',
                                STATUS_BADGE_CLASSES[order.status]
                              )}
                            >
                              {STATUS_LABELS[order.status]}
                            </Badge>
                            {isOrderCompletedUnpaid(order) && (
                              <Badge
                                variant="outline"
                                title="Pedido concluído, mas o pagamento ainda não foi quitado"
                                className="text-[10px] px-1.5 py-0.5 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700 gap-0.5 shrink-0"
                              >
                                <AlertTriangle className="size-2.5" />
                                {order.payment?.status === 'partial' ? 'Pgto parcial' : 'Não pago'}
                              </Badge>
                            )}
                          </div>
                        </div>

                        <div className="text-xs text-muted-foreground line-clamp-2">
                          {order.productName}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="text-[11px] text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full">
                              {order.quantity} un.
                            </span>
                            {order.tags?.slice(0, 2).map((tag, tagIdx) => (
                              <span
                                key={`${tag.name}-${tagIdx}`}
                                className="max-w-full truncate rounded-full px-2 py-0.5 text-[10px] font-medium leading-tight"
                                style={{ backgroundColor: tag.color, color: getTextColor(tag.color) }}
                              >
                                {tag.name}
                              </span>
                            ))}
                            {order.tags && order.tags.length > 2 && (
                              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                +{order.tags.length - 2}
                              </span>
                            )}
                          </div>

                          {order.price != null && !order.isExchange && (
                            <span className="text-xs font-semibold text-foreground tabular-nums shrink-0">
                              {maskCurrency(order.price)}
                            </span>
                          )}
                          {order.isExchange && (
                            <span className="text-[11px] text-purple-600 dark:text-purple-300 font-medium shrink-0">
                              Permuta
                            </span>
                          )}
                        </div>

                        {order.assignedToName && (
                          <div className="flex items-center gap-1 text-[11px] text-muted-foreground truncate">
                            <UserCheck className="size-3 text-primary shrink-0" />
                            <span className="truncate">{order.assignedToName}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        );
      })()}

      {/* SELETOR DE DIAS DA SEMANA (Especialmente incrível no Celular e Tablet) */}
      <div className={cn('space-y-3', (viewMode === 'board' || viewMode === 'upcoming') ? 'hidden' : viewMode === 'day' ? 'block' : 'block lg:hidden')}>
        {/* Barra Horizontal de Dias */}
        <div className="grid grid-cols-7 gap-1 bg-muted/40 p-1.5 rounded-xl border border-border/60">
          {weekDays.map((day, idx) => {
            const isSelected = idx === activeDayIndex;
            const isToday = day.date === todayStr;
            const dayNum = day.date.split('-')[2];
            const shortWeekday = day.dayName.slice(0, 3).toUpperCase();
            const count = filterDayOrders(day.orders).length;

            return (
              <button
                key={day.date}
                type="button"
                onClick={() => setSelectedDayIndex(idx)}
                className={cn(
                  'flex flex-col items-center justify-center py-2 px-1 rounded-lg text-center transition-all relative',
                  isSelected
                    ? 'bg-background shadow-xs text-foreground font-semibold ring-1 ring-primary/40'
                    : 'text-muted-foreground hover:bg-background/60 hover:text-foreground',
                  isToday && !isSelected && 'bg-primary/5 text-primary'
                )}
              >
                <span className="text-[10px] uppercase font-bold tracking-tight opacity-75">
                  {shortWeekday}
                </span>
                <span className={cn('text-sm font-bold mt-0.5 leading-none', isToday && 'text-primary')}>
                  {dayNum}
                </span>
                {count > 0 ? (
                  <span
                    className={cn(
                      'mt-1 flex size-4 items-center justify-center rounded-full text-[9px] font-bold leading-none',
                      isSelected ? 'bg-primary text-primary-foreground' : 'bg-primary/20 text-primary'
                    )}
                  >
                    {count}
                  </span>
                ) : (
                  <span className="mt-1 size-4 flex items-center justify-center text-[10px] text-muted-foreground/40 font-light">
                    -
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Visualização dos Pedidos do Dia Ativo no Mobile */}
        {(() => {
          const activeDay = weekDays[activeDayIndex];
          if (!activeDay) return null;
          const visibleOrders = filterDayOrders(activeDay.orders);
          const isToday = activeDay.date === todayStr;

          return (
            <Card className={cn('border shadow-xs', isToday && 'border-primary/40 ring-1 ring-primary/20')}>
              <CardHeader className="p-4 pb-2 border-b bg-muted/20 flex flex-row items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-base font-semibold capitalize">
                      {activeDay.dayName}
                    </CardTitle>
                    {isToday && (
                      <Badge variant="default" className="text-[10px] px-1.5 py-0 bg-primary">
                        Hoje
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {formatDateDayMonth(activeDay.date)} • {visibleOrders.length}{' '}
                    {visibleOrders.length === 1 ? 'entrega agendada' : 'entregas agendadas'}
                  </p>
                </div>

              </CardHeader>

              {viewMode !== 'board' && (
                <CardContent className="p-3.5 space-y-2.5">
                  {visibleOrders.length === 0 ? (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      <Package className="size-8 mx-auto mb-2 opacity-30" />
                      {statusFilter || onlyExchanges || tagFilter !== ALL_ORDER_TAGS_FILTER_VALUE ? 'Nenhum pedido encontrado com esses filtros neste dia.' : 'Nenhuma entrega agendada para este dia.'}
                    </div>
                  ) : (
                    visibleOrders.map((order) => (
                      <div
                        key={order.id}
                        onClick={() => handleOrderClick(order)}
                        className={cn(
                          'p-3 rounded-xl border bg-card hover:bg-muted/40 cursor-pointer transition-all shadow-2xs space-y-1.5',
                          order.status === 'cancelled' && 'opacity-60'
                        )}
                        style={
                          order.cardColor
                            ? {
                                backgroundColor: hexToRgba(order.cardColor, 0.12),
                                borderColor: order.cardColor,
                                borderWidth: 1.5,
                              }
                            : undefined
                        }
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className={cn('font-semibold text-sm leading-tight truncate', order.status === 'cancelled' && 'line-through')}>
                              {order.customerName}
                            </h4>
                            <p className="text-xs text-muted-foreground truncate mt-0.5">
                              {order.productName}
                            </p>
                            {order.tags && order.tags.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1" aria-label="Tags do pedido">
                                {order.tags.slice(0, 3).map((tag, index) => (
                                  <span
                                    key={`${tag.name}-${index}`}
                                    className="max-w-full truncate rounded-full px-2 py-0.5 text-[10px] font-medium"
                                    style={{ backgroundColor: tag.color, color: getTextColor(tag.color) }}
                                  >
                                    {tag.name}
                                  </span>
                                ))}
                                {order.tags.length > 3 && (
                                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                    +{order.tags.length - 3}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                          {order.price != null && !order.isExchange && (
                            <span className="font-semibold text-sm text-foreground tabular-nums shrink-0">
                              {maskCurrency(order.price)}
                            </span>
                          )}
                          {order.isExchange && (
                            <Badge variant="outline" className="text-[10px] text-purple-600 border-purple-300 dark:text-purple-300 shrink-0">
                              <Repeat2 className="size-2.5 mr-0.5" /> Permuta
                            </Badge>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/40 text-xs">
                          <div className="flex items-center gap-1 flex-wrap">
                            <Badge className={cn('text-[11px] px-2 py-0.5 border font-medium', STATUS_BADGE_CLASSES[order.status])}>
                              {STATUS_LABELS[order.status]}
                            </Badge>
                            {isOrderCompletedUnpaid(order) && (
                              <Badge
                                variant="outline"
                                title="Pedido concluído, mas o pagamento ainda não foi quitado"
                                className="text-[10px] px-1.5 py-0.5 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700 gap-0.5"
                              >
                                <AlertTriangle className="size-2.5" />
                                {order.payment?.status === 'partial' ? 'Pgto parcial' : 'Não pago'}
                              </Badge>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 min-w-0">
                            {order.assignedToName && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground truncate">
                                <UserCheck className="size-3 text-primary shrink-0" />
                                <span className="truncate">{order.assignedToName}</span>
                              </span>
                            )}
                            {renderWhatsAppButton(order)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              )}
            </Card>
          );
        })()}
      </div>

      {/* QUADRO SEMANAL COMPLETO (Sempre visível em Desktop e opcional no Mobile) */}
      <div className={cn(viewMode === 'board' ? 'block' : (viewMode === 'day' || viewMode === 'upcoming') ? 'hidden' : 'hidden lg:block')}>
        <div
          ref={weeklyBoardViewportRef}
          onPointerDown={handleWeeklyBoardPointerDown}
          onPointerMove={handleWeeklyBoardPointerMove}
          onPointerUp={handleWeeklyBoardPointerEnd}
          onPointerCancel={handleWeeklyBoardPointerEnd}
          onClickCapture={handleWeeklyBoardClickCapture}
          onDragStart={(event) => event.preventDefault()}
          className={cn(
            'overflow-x-auto pb-4 pt-1 -mx-2 px-2 touch-pan-x snap-x snap-mandatory lg:snap-none',
            hasWeeklyBoardOverflow
              ? 'calendar-horizontal-scrollbar cursor-grab select-none active:cursor-grabbing'
              : 'scrollbar-none'
          )}
        >
          {/* No celular/tablet, cada dia ocupa um cartão legível; no desktop (xl+), os 7 dias preenchem a tela. */}
          <div ref={weeklyBoardContentRef} className="flex w-max items-start gap-3 xl:grid xl:w-full xl:grid-cols-7 xl:gap-2.5">
            {weekDays.map((day) => {
              const visibleOrders = filterDayOrders(day.orders);
              const isToday = day.date === todayStr;

              return (
                <Card
                  key={day.date}
                  className={cn(
                    'flex w-[min(82vw,20rem)] shrink-0 snap-start flex-col border shadow-xs transition-all xl:w-auto xl:min-w-0',
                    standalone ? 'min-h-[calc(100vh-14rem)]' : 'min-h-[480px]',
                    isToday
                      ? 'border-primary/60 ring-2 ring-primary/20 bg-primary/[0.02]'
                      : 'border-border/70 hover:border-border'
                  )}
                >
                  <CardHeader className="p-3.5 pb-2.5 border-b bg-muted/20">
                    <CardTitle className="text-sm font-semibold flex items-center justify-between gap-1">
                      <span className="capitalize truncate text-foreground">{day.dayName.split('-')[0]}</span>
                      {isToday && (
                        <Badge variant="default" className="text-[10px] px-1.5 py-0 bg-primary font-bold shrink-0">
                          Hoje
                        </Badge>
                      )}
                    </CardTitle>
                    <div className="flex items-baseline justify-between mt-1 text-muted-foreground">
                      <span className="text-xs font-medium text-foreground">
                        {formatDateDayMonth(day.date)}
                      </span>
                      <span className="text-xs">
                        {visibleOrders.length} ped.
                      </span>
                    </div>
                  </CardHeader>

                  <CardContent className={cn('p-2.5 space-y-2.5 flex-1 overflow-y-auto', standalone ? 'max-h-[calc(100vh-19rem)]' : 'max-h-[560px]')}>
                    {visibleOrders.length === 0 ? (
                      <div className="text-xs text-muted-foreground text-center py-8 opacity-60">
                        {statusFilter || onlyExchanges || tagFilter !== ALL_ORDER_TAGS_FILTER_VALUE ? 'Nenhum pedido' : 'Sem entregas'}
                      </div>
                    ) : (
                      visibleOrders.map((order) => (
                        <div
                          key={order.id}
                          className={cn(
                            'p-3 rounded-lg border bg-card hover:bg-muted/50 cursor-pointer transition-all shadow-2xs space-y-2',
                            order.status === 'cancelled' && 'opacity-60'
                          )}
                          style={
                            order.cardColor
                              ? {
                                  backgroundColor: hexToRgba(order.cardColor, 0.12),
                                  borderColor: order.cardColor,
                                  borderWidth: 1.5,
                                }
                              : undefined
                          }
                          onClick={() => handleOrderClick(order)}
                        >
                          <div className="min-w-0">
                            <div
                              className={cn(
                                'font-semibold text-sm leading-snug truncate text-foreground',
                                order.status === 'cancelled' && 'line-through'
                              )}
                              title={order.customerName}
                            >
                              {order.customerName}
                            </div>
                            <div
                              className="text-xs text-muted-foreground line-clamp-2 mt-0.5 leading-snug"
                              title={order.productName}
                            >
                              {order.productName}
                            </div>
                            {order.tags && order.tags.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1" aria-label="Tags do pedido">
                                {order.tags.slice(0, 2).map((tag, index) => (
                                  <span
                                    key={`${tag.name}-${index}`}
                                    className="max-w-full truncate rounded-full px-2 py-0.5 text-[10px] font-medium leading-tight"
                                    style={{ backgroundColor: tag.color, color: getTextColor(tag.color) }}
                                  >
                                    {tag.name}
                                  </span>
                                ))}
                                {order.tags.length > 2 && (
                                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                    +{order.tags.length - 2}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-border/40">
                            <div className="flex items-center gap-1 flex-wrap">
                              <Badge
                                className={cn(
                                  'text-[11px] px-2 py-0.5 border font-medium truncate max-w-[100px]',
                                  STATUS_BADGE_CLASSES[order.status]
                                )}
                              >
                                {STATUS_LABELS[order.status]}
                              </Badge>
                              {isOrderCompletedUnpaid(order) && (
                                <Badge
                                  variant="outline"
                                  title="Pedido concluído, mas o pagamento ainda não foi quitado"
                                  className="text-[10px] px-1.5 py-0.5 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700 gap-0.5"
                                >
                                  <AlertTriangle className="size-2.5" />
                                  {order.payment?.status === 'partial' ? 'Pgto parcial' : 'Não pago'}
                                </Badge>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              {order.price != null && !order.isExchange && (
                                <span className="text-xs font-semibold text-foreground tabular-nums shrink-0">
                                  {maskCurrency(order.price)}
                                </span>
                              )}
                              {order.isExchange && (
                                <span className="text-[11px] text-purple-600 dark:text-purple-300 font-medium shrink-0">
                                  Permuta
                                </span>
                              )}
                              {renderWhatsAppButton(order)}
                            </div>
                          </div>

                          {order.assignedToName && (
                            <div className="flex items-center gap-1 text-[11px] text-muted-foreground pt-0.5 truncate">
                              <UserCheck className="size-3 text-primary shrink-0" />
                              <span className="truncate">{order.assignedToName}</span>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </div>

      <OrderDetailsDialog
        order={selectedOrder}
        open={detailsOpen}
        onOpenChange={(open) => {
          setDetailsOpen(open);
          if (!open) {
            setTimeout(() => setSelectedOrder(null), 300);
          }
        }}
        onUpdateStatus={handleUpdateStatus}
        onDeleteOrder={handleDeleteOrder}
        onOrderUpdated={(updatedOrder) => setSelectedOrder((current) => current?.id === updatedOrder.id ? updatedOrder : current)}
      />

      {noteOrder && (
        <QuoteIllustratedNoteDialog
          quote={orderToIllustratedNoteQuote(noteOrder)}
          customerPhone={noteOrder.customerPhone}
          businessName={settings?.businessName}
          pixKey={settings?.pixKey}
          open={Boolean(noteOrder)}
          onOpenChange={(isOpen) => {
            if (!isOpen) setNoteOrder(null);
          }}
        />
      )}
    </div>
  );
}

export default WeeklyCalendar;
