import React, { useMemo } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  DollarSign,
  Download,
  Flame,
  Package,
  Sparkles,
  Target,
  TrendingUp,
  Users,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis } from 'recharts';
import { Order } from '../../types';
import { formatCurrency } from '../../utils/currency';
import { formatDateMonthShort, parseLocalDate } from '../../utils/date';
import { isProductionAppHost, isVercelBetaHost } from '../../utils/betaHost';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '../ui/chart';
import { Skeleton } from '../ui/skeleton';
import { SectionErrorBoundary } from '../common/SectionErrorBoundary';
import type {
  DashboardLedgerStats,
  DashboardMetricsStats,
  DashboardMonthlyStats,
} from './DashboardHeaderMetrics';

const weeklyChartConfig = {
  pedidos: { label: 'Pedidos', color: 'var(--primary)' },
} satisfies ChartConfig;

const statusChartConfig = {
  value: { label: 'Pedidos' },
} satisfies ChartConfig;

export interface BetaDashboardViewProps {
  greeting: string;
  firstName?: string;
  lastSignInTime?: string;
  isFilterActive: boolean;
  selectedFilterLabel: string;
  totalOrdersCount: number;
  onClearUserFilter: () => void;
  onExportExcel: () => void;
  canExport: boolean;
  importOrdersAction?: React.ReactNode;
  newOrderAction: React.ReactNode;
  stats: DashboardMetricsStats;
  ledgerStats: DashboardLedgerStats;
  currentMonthStats?: DashboardMonthlyStats;
  ledgerLoading?: boolean;
  visibleCards: string[];
  currentMonthName: string;
  statusChartData: { status: string; value: number; fill: string }[];
  ordersPerWeek: { semana: string; pedidos: number }[];
  deliveryAlertDays: number;
  orders: Order[];
  onOrderClick: (order: Order) => void;
  onViewAllOrders?: () => void;
}

interface UrgentOrderItem {
  order: Order;
  diffDays: number;
  isOverdue: boolean;
  urgencyLabel: string;
}

function getFormattedTodayPtBr(): string {
  const formatted = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date());
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function getCompactTodayPtBr(): string {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' })
    .format(now)
    .replace(/-feira$/i, '');
  const dayMonth = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: 'long',
  }).format(now);
  const label = `${weekday}, ${dayMonth}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function formatLastSignInPtBr(lastSignInTime?: string): string | null {
  if (!lastSignInTime) return null;
  const parsed = new Date(lastSignInTime);
  if (Number.isNaN(parsed.getTime())) return null;

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfLogin = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfLogin) / 86_400_000);
  const timeStr = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(parsed);

  if (diffDays === 0) return `hoje às ${timeStr}`;
  if (diffDays === 1) return `ontem às ${timeStr}`;
  const dateStr = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(parsed);
  return `${dateStr} às ${timeStr}`;
}

export function BetaDashboardView({
  greeting,
  firstName,
  lastSignInTime,
  isFilterActive,
  selectedFilterLabel,
  totalOrdersCount,
  onClearUserFilter,
  onExportExcel,
  canExport,
  importOrdersAction,
  newOrderAction,
  stats,
  ledgerStats,
  currentMonthStats,
  ledgerLoading = false,
  visibleCards,
  currentMonthName,
  statusChartData,
  ordersPerWeek,
  deliveryAlertDays,
  orders,
  onOrderClick,
  onViewAllOrders,
}: BetaDashboardViewProps) {
  const showCard = (id: string) => visibleCards.includes(id);

  const monthlyRevenue = currentMonthStats
    ? currentMonthStats.revenue
    : ledgerStats.completedRevenue > 0
      ? ledgerStats.completedRevenue
      : 0;

  const monthlyCompletedCount = currentMonthStats
    ? currentMonthStats.completedCount
    : ledgerStats.completedCount;

  const monthlyAvgTicket = currentMonthStats
    ? currentMonthStats.avgTicket
    : ledgerStats.averageTicket > 0
      ? ledgerStats.averageTicket
      : 0;

  const monthlyTotalPaid = currentMonthStats
    ? currentMonthStats.totalPaid
    : ledgerStats.totalPaid > 0
      ? ledgerStats.totalPaid
      : 0;

  const { overdueCount, todayCount, urgentItems } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const overdue: UrgentOrderItem[] = [];
    const upcoming: UrgentOrderItem[] = [];
    let dueToday = 0;

    for (const order of orders) {
      if (order.status === 'completed' || order.status === 'cancelled') continue;
      if (!order.deliveryDate) continue;
      const deliveryDate = parseLocalDate(order.deliveryDate);
      if (Number.isNaN(deliveryDate.getTime())) continue;
      deliveryDate.setHours(0, 0, 0, 0);

      const diffDays = Math.round((deliveryDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      if (diffDays < 0) {
        const daysLate = Math.abs(diffDays);
        overdue.push({
          order,
          diffDays,
          isOverdue: true,
          urgencyLabel: daysLate === 1 ? 'Atrasado 1 dia' : `Atrasado ${daysLate} dias`,
        });
      } else if (diffDays <= deliveryAlertDays) {
        if (diffDays === 0) dueToday += 1;
        upcoming.push({
          order,
          diffDays,
          isOverdue: false,
          urgencyLabel:
            diffDays === 0
              ? 'Hoje'
              : diffDays === 1
                ? 'Amanhã'
                : `${formatDateMonthShort(order.deliveryDate)} (${diffDays} dias)`,
        });
      }
    }

    overdue.sort((a, b) => a.diffDays - b.diffDays);
    upcoming.sort((a, b) => a.diffDays - b.diffDays);

    return {
      overdueCount: overdue.length,
      todayCount: dueToday,
      urgentItems: [...overdue, ...upcoming].slice(0, 4),
    };
  }, [orders, deliveryAlertDays]);
  const useCompactMobileHero = !isProductionAppHost();
  const compactDateLabel = useMemo(() => getCompactTodayPtBr(), []);
  const lastSignInLabel = useMemo(() => formatLastSignInPtBr(lastSignInTime), [lastSignInTime]);

  const pipelineGroups = useMemo(() => {
    const pending = orders.filter((o) => o.status === 'pending');
    const inProgress = orders.filter((o) => o.status === 'in-progress');
    const completed = orders.filter((o) => o.status === 'completed');
    return {
      pending: pending.slice(0, 2),
      inProgress: inProgress.slice(0, 2),
      completed: completed.slice(0, 2),
    };
  }, [orders]);

  const totalPipelineCount = Math.max(1, stats.pending + stats.inProgress + stats.completed);
  const paidRatioPct =
    monthlyRevenue > 0 ? Math.min(100, Math.round((monthlyTotalPaid / monthlyRevenue) * 100)) : 0;
  const maxTopProductRevenue = Math.max(1, ...stats.topProducts.map((p) => p.revenue || 0));

  const showUrgencies = showCard('overdue') || showCard('delivery');
  const showFinancial =
    showCard('revenue') ||
    showCard('toReceive') ||
    showCard('avgTicket') ||
    showCard('total') ||
    showCard('open') ||
    showCard('received');
  const showPipeline = showCard('inProgress') || showCard('total');
  const showAnalytics =
    stats.total > 0 && (showCard('weeklyChart') || showCard('statusChart') || showCard('topProducts'));

  const handleScrollToOrders = () => {
    if (onViewAllOrders) {
      onViewAllOrders();
      return;
    }
    const target = document.getElementById('dashboard-orders-section');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="space-y-6" data-testid="beta-dashboard-view">
      {/* Floating Bento Hero Header — Opção 4 (Cartão Afetivo em Camadas & Brilho Quente) */}
      <header
        aria-label="Boas-vindas e status da bancada"
        className="relative overflow-hidden rounded-3xl border border-glass-border bg-card/80 p-5 shadow-[var(--glass-shadow)] backdrop-blur-xl sm:p-7"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 -right-16 size-64 rounded-full bg-[var(--atmospheric-blush)] blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-8 size-56 rounded-full bg-[var(--atmospheric-lavender)] blur-3xl"
        />

        <div className={useCompactMobileHero ? 'relative z-10 space-y-3.5 sm:space-y-5' : 'relative z-10 space-y-5'}>
          {/* Top Strip: Selo Artesanal do Ateliê + Bancada Ativa + Data */}
          <div className={useCompactMobileHero ? 'hidden sm:flex flex-wrap items-center justify-between gap-3' : 'flex flex-wrap items-center justify-between gap-3'}>
            <div className="flex min-w-0 items-center gap-3">
              <div
                aria-hidden="true"
                className="flex size-11 shrink-0 items-center justify-center rounded-full border border-glass-border bg-gradient-to-br from-primary to-primary/80 text-primary-foreground shadow-md"
              >
                <div className="flex size-8 items-center justify-center rounded-full border border-primary-foreground/30">
                  <Sparkles className="size-4" />
                </div>
              </div>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                    <span className="size-1.5 rounded-full bg-primary animate-pulse" />
                    Bancada Ativa
                  </span>
                  {import.meta.env.DEV && !isVercelBetaHost() && (
                    <Badge variant="secondary" className="rounded-full text-[10px] font-semibold">
                      Prévia Beta (Local)
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 truncate text-xs font-medium text-muted-foreground">
                  {getFormattedTodayPtBr()}
                </p>
              </div>
            </div>
          </div>

          {/* Saudação Afetiva + Pulso Imediato */}
          <div className={useCompactMobileHero ? 'grid gap-3.5 sm:gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-center' : 'grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-center'}>
            <div className="min-w-0 space-y-1.5 sm:space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h1 className="truncate text-xl font-extrabold tracking-tight text-foreground sm:text-4xl">
                  {greeting}
                  {firstName ? `, ${firstName}` : ''}!
                </h1>
                {useCompactMobileHero && (
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 sm:hidden">
                    <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    Ateliê ativo
                  </span>
                )}
              </div>
              {useCompactMobileHero && (
                <p className="truncate text-xs font-medium text-muted-foreground sm:hidden">
                  {compactDateLabel}
                  {lastSignInLabel ? ` · Último acesso: ${lastSignInLabel}` : ''}
                </p>
              )}
              <div className={useCompactMobileHero ? 'hidden sm:block border-l-2 border-primary/40 pl-3' : 'border-l-2 border-primary/40 pl-3'}>
                <p className="text-xs leading-relaxed text-muted-foreground sm:text-sm">
                  Visão do Ateliê — acompanhe entregas prioritárias, seu financeiro e a produção em tempo real.
                </p>
              </div>
            </div>

            {useCompactMobileHero && (
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-glass-border bg-background/60 px-3 py-2 text-[11px] font-medium text-foreground backdrop-blur-md sm:hidden">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <span className="size-2 shrink-0 rounded-full bg-destructive" />
                  <span className="truncate">
                    <strong>{overdueCount}</strong> {overdueCount === 1 ? 'Urgente' : 'Urgentes'}
                  </span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                  <span className="truncate">
                    <strong>{todayCount}</strong> Entregas hoje
                  </span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <span className="size-2 shrink-0 rounded-full bg-primary" />
                  <span className="truncate">
                    <strong>{stats.pending + stats.inProgress}</strong> Produção
                  </span>
                </span>
              </div>
            )}

            <div className={useCompactMobileHero ? 'hidden sm:grid grid-cols-3 gap-2 sm:gap-3' : 'grid grid-cols-3 gap-2 sm:gap-3'}>
              <div className="min-w-0 rounded-2xl border border-destructive/25 bg-background/60 p-3 backdrop-blur-md">
                <div className="flex items-center justify-between gap-1">
                  <span className="size-2 shrink-0 rounded-full bg-destructive animate-pulse" />
                  <span className="truncate text-[9px] font-bold uppercase tracking-wider text-destructive">
                    Atenção
                  </span>
                </div>
                <p className="mt-2 text-lg font-extrabold leading-none text-foreground sm:text-xl">
                  {overdueCount}
                </p>
                <p className="mt-1 truncate text-[10px] font-semibold text-muted-foreground sm:text-xs">
                  Urgentes
                </p>
              </div>

              <div className="min-w-0 rounded-2xl border border-amber-500/30 bg-background/60 p-3 backdrop-blur-md">
                <div className="flex items-center justify-between gap-1">
                  <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                  <span className="truncate text-[9px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                    Entregas
                  </span>
                </div>
                <p className="mt-2 text-lg font-extrabold leading-none text-foreground sm:text-xl">
                  {todayCount}
                </p>
                <p className="mt-1 truncate text-[10px] font-semibold text-muted-foreground sm:text-xs">
                  Para hoje
                </p>
              </div>

              <div className="min-w-0 rounded-2xl border border-primary/25 bg-background/60 p-3 backdrop-blur-md">
                <div className="flex items-center justify-between gap-1">
                  <span className="size-2 shrink-0 rounded-full bg-primary" />
                  <span className="truncate text-[9px] font-bold uppercase tracking-wider text-primary">
                    Produção
                  </span>
                </div>
                <p className="mt-2 text-lg font-extrabold leading-none text-foreground sm:text-xl">
                  {stats.pending + stats.inProgress}
                </p>
                <p className="mt-1 truncate text-[10px] font-semibold text-muted-foreground sm:text-xs">
                  No ateliê
                </p>
              </div>
            </div>
          </div>

          {/* Barra de Ações */}
          <div className={useCompactMobileHero ? 'flex items-center gap-2 border-t border-glass-border pt-3 sm:flex-wrap sm:gap-2.5 sm:pt-4' : 'flex flex-wrap items-center gap-2.5 border-t border-glass-border pt-4'}>
            <div className={useCompactMobileHero ? 'min-w-0 flex-1 sm:flex-initial [&>*]:w-full sm:[&>*]:w-auto' : undefined}>
              {newOrderAction}
            </div>
            {importOrdersAction}
            <Button
              variant="outline"
              size="default"
              onClick={onExportExcel}
              disabled={!canExport}
              aria-label="Exportar Excel"
              title="Exportar Excel"
              className={useCompactMobileHero
                ? 'min-h-[44px] shrink-0 rounded-full border-glass-border bg-background/60 px-3 gap-2 backdrop-blur-md sm:min-h-10 sm:rounded-xl sm:px-4'
                : 'min-h-[44px] rounded-xl border-glass-border bg-background/60 gap-2 backdrop-blur-md sm:min-h-10'}
            >
              <Download className="size-4 shrink-0" />
              <span className={useCompactMobileHero ? 'hidden sm:inline' : undefined}>Exportar Excel</span>
            </Button>
          </div>
        </div>
      </header>

      {isFilterActive && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm text-primary shadow-xs backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2.5">
            <Users className="size-4 shrink-0" />
            <span className="truncate">
              Visualizando dados de: <strong>{selectedFilterLabel}</strong> ({totalOrdersCount} pedidos encontrados)
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClearUserFilter}
            className="h-8 shrink-0 font-medium text-primary hover:bg-primary/10"
          >
            Visualizar tudo
          </Button>
        </div>
      )}

      {/* 1. Agenda de Entregas & Urgências */}
      {showUrgencies && (
        <SectionErrorBoundary title="Agenda de Entregas">
          <section
            aria-labelledby="beta-urgencies-heading"
            className="rounded-3xl border border-glass-border bg-card/75 p-5 shadow-sm backdrop-blur-xl sm:p-6"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <Flame className="size-5" />
                </div>
                <div>
                  <h2 id="beta-urgencies-heading" className="text-base font-bold tracking-tight text-foreground sm:text-lg">
                    Agenda de Entregas
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Priorize entregas atrasadas e pacotes programados para hoje.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={overdueCount > 0 ? 'destructive' : 'secondary'}
                  className="gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold"
                >
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>
                    {overdueCount} {overdueCount === 1 ? 'entrega atrasada' : 'entregas atrasadas'}
                  </span>
                </Badge>
                <Badge
                  variant="outline"
                  className="gap-1.5 rounded-full border-glass-border bg-background/60 px-3 py-1.5 text-xs font-semibold text-foreground"
                >
                  <Clock className="size-3.5 shrink-0 text-primary" />
                  <span>{todayCount} para hoje</span>
                </Badge>
              </div>
            </div>

            {urgentItems.length === 0 ? (
              <div className="mt-4 flex items-center gap-3 rounded-2xl border border-glass-border bg-background/55 p-4 text-sm text-muted-foreground">
                <CheckCircle2 className="size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Tudo em dia! Nenhum pedido atrasado ou entrega urgente nos próximos {deliveryAlertDays} dias.</span>
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                {urgentItems.map(({ order, isOverdue, urgencyLabel }) => (
                  <div
                    key={order.id}
                    className="group relative flex items-center justify-between gap-3 rounded-2xl border border-glass-border bg-background/65 p-4 transition-all hover:-translate-y-0.5 hover:bg-card/90 hover:shadow-md"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        aria-hidden="true"
                        className={`mt-1.5 h-8 w-1 shrink-0 rounded-full ${
                          isOverdue ? 'bg-destructive' : 'bg-primary'
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {order.orderNumber ? `Pedido #${order.orderNumber} · ` : ''}
                          {order.productName}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{order.customerName}</p>
                        <span
                          className={`mt-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            isOverdue
                              ? 'bg-destructive/10 text-destructive dark:bg-destructive/20 dark:text-red-300'
                              : 'bg-primary/10 text-primary dark:bg-primary/20'
                          }`}
                        >
                          {isOverdue ? (
                            <AlertCircle className="size-3 shrink-0" />
                          ) : (
                            <Clock className="size-3 shrink-0" />
                          )}
                          {urgencyLabel}
                        </span>
                      </div>
                    </div>

                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => onOrderClick(order)}
                      className="min-h-[44px] shrink-0 rounded-xl px-3.5 text-xs font-semibold sm:min-h-9"
                    >
                      {order.shippingTagId ? 'Etiqueta' : 'Tratar'}
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-4 flex items-center justify-between border-t border-border/50 pt-3">
              <span className="text-xs text-muted-foreground">
                Janela de alerta configurada para {deliveryAlertDays} dias
              </span>
              <button
                type="button"
                onClick={handleScrollToOrders}
                className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-semibold text-primary transition-colors hover:underline sm:min-h-8 cursor-pointer"
              >
                <span>Ver todos os pedidos ({totalOrdersCount})</span>
                <ArrowRight className="size-3.5" />
              </button>
            </div>
          </section>
        </SectionErrorBoundary>
      )}

      {/* 2. Pulso Financeiro em Bento Grid */}
      {showFinancial && (
        <SectionErrorBoundary title="Resumo Financeiro">
          <section aria-labelledby="beta-financial-heading" className="space-y-3">
            <h2
              id="beta-financial-heading"
              className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground"
            >
              Resumo financeiro
            </h2>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {showCard('revenue') && (
                <Card className="relative overflow-hidden rounded-3xl border-primary/20 bg-gradient-to-br from-primary/10 via-card/85 to-card/75 shadow-sm backdrop-blur-xl">
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium text-muted-foreground">
                      Receita ({currentMonthName})
                    </CardTitle>
                    <div className="flex size-8 items-center justify-center rounded-xl bg-primary/15 text-primary">
                      <DollarSign className="size-4" />
                    </div>
                  </CardHeader>
                  <CardContent>
                    {ledgerLoading ? (
                      <div className="space-y-2 py-1">
                        <Skeleton className="h-8 w-36" />
                        <Skeleton className="h-3 w-44" />
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0 break-words text-2xl font-extrabold tracking-tight tabular-nums text-foreground sm:text-3xl">
                          {formatCurrency(monthlyRevenue)}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {monthlyCompletedCount > 0
                            ? `${monthlyCompletedCount} pedido${monthlyCompletedCount !== 1 ? 's' : ''} concluído${monthlyCompletedCount !== 1 ? 's' : ''} no mês`
                            : `Nenhum pedido concluído em ${currentMonthName.toLowerCase()}`}
                        </p>
                        <div className="mt-3 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                            <span>Recebido sobre faturado</span>
                            <span className="font-semibold text-foreground">{paidRatioPct}%</span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-primary/15">
                            <div
                              className="h-full rounded-full bg-primary transition-all"
                              style={{ width: `${paidRatioPct}%` }}
                            />
                          </div>
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              )}

              {showCard('toReceive') && (
                <Card className="rounded-3xl border-glass-border bg-card/75 shadow-sm backdrop-blur-xl">
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium text-muted-foreground">Valores a receber</CardTitle>
                    <div className="flex size-8 items-center justify-center rounded-xl bg-muted text-foreground">
                      <AlertCircle className="size-4 text-primary" />
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="min-w-0 break-words text-2xl font-extrabold tracking-tight tabular-nums text-foreground sm:text-3xl">
                      {formatCurrency(stats.totalPending)}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {stats.pendingPayments} {stats.pendingPayments === 1 ? 'pedido ativo pendente' : 'pedidos ativos pendentes'}
                    </p>
                  </CardContent>
                </Card>
              )}

              {showCard('avgTicket') && (
                <Card className="rounded-3xl border-glass-border bg-card/75 shadow-sm backdrop-blur-xl">
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium text-muted-foreground">
                      Ticket médio ({currentMonthName})
                    </CardTitle>
                    <div className="flex size-8 items-center justify-center rounded-xl bg-muted text-foreground">
                      <Target className="size-4 text-primary" />
                    </div>
                  </CardHeader>
                  <CardContent>
                    {ledgerLoading ? (
                      <div className="space-y-2 py-1">
                        <Skeleton className="h-8 w-28" />
                        <Skeleton className="h-3 w-36" />
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0 break-words text-2xl font-extrabold tracking-tight tabular-nums text-foreground sm:text-3xl">
                          {formatCurrency(monthlyAvgTicket)}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Média por venda válida em {currentMonthName.toLowerCase()}
                        </p>
                      </>
                    )}
                  </CardContent>
                </Card>
              )}
            </div>

            {(showCard('total') || showCard('open') || showCard('received')) && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {showCard('total') && (
                  <Card className="rounded-2xl border-glass-border bg-card/60 backdrop-blur-md">
                    <CardHeader className="flex flex-row items-center justify-between pb-1.5">
                      <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Total de Pedidos
                      </CardTitle>
                      <Package className="size-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-xl font-bold tabular-nums text-foreground">{stats.total}</div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {stats.completed} concluído{stats.completed !== 1 ? 's' : ''} no quadro
                      </p>
                    </CardContent>
                  </Card>
                )}

                {showCard('open') && (
                  <Card className="rounded-2xl border-glass-border bg-card/60 backdrop-blur-md">
                    <CardHeader className="flex flex-row items-center justify-between pb-1.5">
                      <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Total em Aberto
                      </CardTitle>
                      <TrendingUp className="size-4 text-primary" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-xl font-bold tabular-nums text-foreground">
                        {formatCurrency(stats.expectedRevenue)}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {stats.pending + stats.inProgress} pedido{stats.pending + stats.inProgress !== 1 ? 's' : ''} a entregar
                      </p>
                    </CardContent>
                  </Card>
                )}

                {showCard('received') && (
                  <Card className="rounded-2xl border-glass-border bg-card/60 backdrop-blur-md">
                    <CardHeader className="flex flex-row items-center justify-between pb-1.5">
                      <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Recebido ({currentMonthName})
                      </CardTitle>
                      <TrendingUp className="size-4 text-emerald-600 dark:text-emerald-400" />
                    </CardHeader>
                    <CardContent>
                      {ledgerLoading ? (
                        <Skeleton className="h-6 w-28" />
                      ) : (
                        <>
                          <div className="text-xl font-bold tabular-nums text-foreground">
                            {formatCurrency(monthlyTotalPaid)}
                          </div>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Pagamentos confirmados no mês
                          </p>
                        </>
                      )}
                    </CardContent>
                  </Card>
                )}
              </div>
            )}
          </section>
        </SectionErrorBoundary>
      )}

      {/* 3. Esteira de Produção Interativa */}
      {showPipeline && (
        <section aria-labelledby="beta-pipeline-heading" className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 id="beta-pipeline-heading" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Pedidos em produção
            </h2>
            <span className="text-xs font-medium text-muted-foreground">
              {stats.pending + stats.inProgress} ativos em bancada
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {[
              {
                key: 'pending',
                label: 'Pendentes',
                count: stats.pending,
                dotClass: 'bg-muted-foreground',
                barClass: 'bg-muted-foreground/70',
                items: pipelineGroups.pending,
                emptyText: 'Nenhum pedido pendente',
              },
              {
                key: 'inProgress',
                label: 'Em produção',
                count: stats.inProgress,
                dotClass: 'bg-primary',
                barClass: 'bg-primary',
                items: pipelineGroups.inProgress,
                emptyText: 'Nenhum pedido em bancada',
              },
              {
                key: 'completed',
                label: 'Concluídos',
                count: stats.completed,
                dotClass: 'bg-emerald-600 dark:bg-emerald-400',
                barClass: 'bg-emerald-600 dark:bg-emerald-500',
                items: pipelineGroups.completed,
                emptyText: 'Nenhum pedido concluído',
              },
            ].map((stage) => {
              const pct = Math.round((stage.count / totalPipelineCount) * 100);
              return (
                <div
                  key={stage.key}
                  className="flex flex-col justify-between rounded-3xl border border-glass-border bg-card/75 p-4 shadow-sm backdrop-blur-xl sm:p-5"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span aria-hidden="true" className={`size-2.5 rounded-full ${stage.dotClass}`} />
                        <span className="text-sm font-semibold text-foreground">{stage.label}</span>
                      </div>
                      <span className="rounded-full bg-background/70 px-2.5 py-0.5 text-lg font-extrabold tabular-nums text-foreground">
                        {stage.count}
                      </span>
                    </div>

                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div className={`h-full rounded-full ${stage.barClass} transition-all`} style={{ width: `${pct}%` }} />
                    </div>

                    <div className="mt-4 space-y-2">
                      {stage.items.length === 0 ? (
                        <p className="text-xs text-muted-foreground">{stage.emptyText}</p>
                      ) : (
                        stage.items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => onOrderClick(item)}
                            className="w-full rounded-2xl border border-glass-border/70 bg-background/60 px-3.5 py-2.5 text-left transition-all hover:bg-background/95 hover:shadow-xs cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-xs font-semibold text-foreground">
                                {item.orderNumber ? `#${item.orderNumber} · ` : ''}
                                {item.productName}
                              </p>
                              {item.deliveryDate && (
                                <span className="shrink-0 text-[10px] font-medium text-muted-foreground">
                                  {formatDateMonthShort(item.deliveryDate)}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{item.customerName}</p>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Análises (8 colunas) + Mais Vendidos (4 colunas) */}
      {showAnalytics && (
        <section aria-labelledby="beta-analytics-heading" className="space-y-3">
          <h2 id="beta-analytics-heading" className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Análises e produtos mais vendidos
          </h2>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {(showCard('weeklyChart') || showCard('statusChart')) && (
              <div className="space-y-5 lg:col-span-8">
                {showCard('weeklyChart') && (
                  <Card className="rounded-3xl border-glass-border bg-card/75 shadow-sm backdrop-blur-xl">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm font-semibold text-foreground">Pedidos por Semana</CardTitle>
                    </CardHeader>
                    <CardContent className="min-w-0 overflow-hidden">
                      <ChartContainer config={weeklyChartConfig} className="h-[230px] w-full">
                        <BarChart data={ordersPerWeek} margin={{ top: 8, right: 8, left: 0, bottom: 16 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} />
                          <XAxis
                            dataKey="semana"
                            interval="preserveStartEnd"
                            tick={{ fontSize: 10 }}
                            tickMargin={8}
                            tickLine={false}
                            axisLine={false}
                          />
                          <YAxis allowDecimals={false} tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                          <ChartTooltip content={<ChartTooltipContent />} />
                          <Bar dataKey="pedidos" fill="var(--color-pedidos)" radius={[8, 8, 0, 0]} />
                        </BarChart>
                      </ChartContainer>
                    </CardContent>
                  </Card>
                )}

                {showCard('statusChart') && (
                  <Card className="min-w-0 overflow-hidden rounded-3xl border-glass-border bg-card/75 shadow-sm backdrop-blur-xl">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm font-semibold text-foreground">Distribuição de Status</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ChartContainer config={statusChartConfig} className="h-[180px]">
                        <PieChart>
                          <Pie
                            data={statusChartData}
                            cx="50%"
                            cy="50%"
                            innerRadius={50}
                            outerRadius={75}
                            paddingAngle={3}
                            dataKey="value"
                          >
                            {statusChartData.map((entry) => (
                              <Cell key={entry.status} fill={entry.fill} />
                            ))}
                          </Pie>
                          <ChartTooltip content={<ChartTooltipContent nameKey="status" />} />
                        </PieChart>
                      </ChartContainer>
                      <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1.5">
                        {statusChartData.map((entry) => (
                          <div key={entry.status} className="flex items-center gap-1.5 text-xs">
                            <div className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: entry.fill }} />
                            <span className="text-muted-foreground">{entry.status}</span>
                            <span className="font-semibold text-foreground">{entry.value}</span>
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                )}
              </div>
            )}

            {showCard('topProducts') && (
              <div className="lg:col-span-4">
                <Card className="h-full rounded-3xl border-glass-border bg-card/75 shadow-sm backdrop-blur-xl">
                  <CardHeader>
                    <CardTitle className="text-sm font-semibold text-foreground">Mais vendidos</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {stats.topProducts.length === 0 ? (
                      <p className="text-xs text-muted-foreground">Sem vendas registradas para ranking.</p>
                    ) : (
                      <ol className="space-y-3">
                        {stats.topProducts.map((product, index) => {
                          const sharePct = Math.round(((product.revenue || 0) / maxTopProductRevenue) * 100);
                          return (
                            <li
                              key={product.name}
                              className="rounded-2xl border border-glass-border/70 bg-background/55 p-3"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                                    {index + 1}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="truncate text-sm font-semibold text-foreground">{product.name}</p>
                                    <p className="text-[11px] text-muted-foreground">{product.count} pedidos</p>
                                  </div>
                                </div>
                                <span className="shrink-0 text-sm font-bold tabular-nums text-foreground">
                                  {formatCurrency(product.revenue)}
                                </span>
                              </div>
                              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                  className="h-full rounded-full bg-primary/70 transition-all"
                                  style={{ width: `${sharePct}%` }}
                                />
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
