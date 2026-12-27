import { useState, useEffect, useMemo, useRef, Fragment } from 'react';
import { formatCurrency } from '../utils/currency';
import { Order } from '../types';
import { OrderDetailsDialog } from '../components/OrderDetailsDialog';
import { NewOrderDialog } from '../components/NewOrderDialog';
import { ExchangeReturnDialog } from '../components/exchanges/ExchangeReturnDialog';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import {
  ArrowLeftRight,
  Download,
  Printer,
  Search,
  TrendingUp,
  TrendingDown,
  Scale,
  Package,
  ChevronDown,
  ChevronRight,
  Loader2,
  MessageCircle,
  Users,
  Plus,
  Eye,
  EyeOff,
  CheckCircle2,
  Clock,
  LayoutGrid,
  List,
  HelpCircle,
} from 'lucide-react';
import { useFirebaseOrders } from '../../hooks/useFirebaseOrders';
import { firebaseOrderService } from '../../services/firebaseOrderService';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useHideFinancialValues } from '../../hooks/useHideFinancialValues';
import { openWhatsAppForExchange, generateExchangeSummaryMessage, normalizePhoneForWhatsApp, openWhatsApp } from '../utils/whatsapp';
import { PaginationControls } from '../components/common/PaginationControls';
import { toast } from 'sonner';
import { OrderStatus } from '../types';
import {
  buildPartnerExchangeAccounts,
  csvCell,
  escapeHtml,
  ExchangeCompensationStatus,
  formatExchangeItems,
  getCompensationStatusLabel,
  getExchangeOrderCompensationDetail,
  getExchangeOrderCompensationStatus,
  getExchangePromisedItems,
  getExchangePromisedItemsValue,
  getExchangeReceivedItems,
  getExchangeReceivedItemsValue,
  isExchangeDateInRange,
  PartnerExchangeAccount,
  stripExchangeSettledMarker,
} from '../utils/exchanges';
import { cn } from '../components/ui/utils';

type Period = 'all' | 'month' | 'quarter' | 'year';

const PERIOD_LABELS: Record<Period, string> = {
  all:     'Todos os períodos',
  month:   'Último mês',
  quarter: 'Último trimestre',
  year:    'Último ano',
};

const STATUS_LABELS: Record<OrderStatus, string> = {
  pending:     'Pendente',
  'in-progress': 'Em Produção',
  completed:   'Concluído',
  cancelled:   'Cancelado',
};

const STATUS_COLORS: Record<OrderStatus, string> = {
  pending:     'bg-amber-500/10 text-amber-700 border-amber-500/30 dark:text-amber-300',
  'in-progress': 'bg-sky-500/10 text-sky-700 border-sky-500/30 dark:text-sky-300',
  completed:   'bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-300',
  cancelled:   'bg-destructive/10 text-destructive border-destructive/30',
};

const COMPENSATION_LABELS: Record<ExchangeCompensationStatus, string> = {
  awaiting_return: 'Aguardando retorno',
  partial: 'Parcial',
  settled: 'Compensada',
};

const COMPENSATION_BADGE_CLASSES: Record<ExchangeCompensationStatus, string> = {
  awaiting_return: 'bg-amber-500/10 text-amber-700 border-amber-500/30 dark:text-amber-300',
  partial: 'bg-primary/10 text-primary border-primary/30',
  settled: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-300',
};

type CompensationFilter = 'all' | 'open' | 'settled';
type ExchangesViewMode = 'partners' | 'list';

function formatDateBR(str: string) {
  return new Date(str + 'T12:00:00').toLocaleDateString('pt-BR');
}

function getPeriodStart(period: Period): Date | null {
  if (period === 'all') return null;
  const now = new Date();
  const days = { month: 30, quarter: 90, year: 365 };
  const d = new Date(now);
  d.setDate(now.getDate() - days[period]);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function Exchanges() {
  const { orders, loading, isFilterActive, selectedFilterLabel, clearUserFilter } = useFirebaseOrders();
  const { settings } = useUserSettings();
  const { hideValues, toggleHideValues, maskCurrency } = useHideFinancialValues();
  const [period, setPeriod] = useState<Period>('all');
  const [search, setSearch] = useState('');
  const [customerFilter, setCustomerFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [compensationFilter, setCompensationFilter] = useState<CompensationFilter>('all');
  const [viewMode, setViewMode] = useState<ExchangesViewMode>('partners');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number | 'all'>(10);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [newExchangeOpen, setNewExchangeOpen] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [returnTarget, setReturnTarget] = useState<{
    partnerName: string;
    orders: Order[];
    initialOrderId?: string | null;
  } | null>(null);
  const printRef = useRef<HTMLDivElement>(null);

  const businessName = settings?.businessName || '';

  // Unique customers that appear in any exchange order (derived before filtering)
  const exchangeCustomers = useMemo(() => {
    const seen = new Map<string, string>();
    orders
      .filter(o => o.isExchange)
      .forEach(o => { if (o.customerId && !seen.has(o.customerId)) seen.set(o.customerId, o.customerName); });
    return Array.from(seen.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [orders]);

  const exchangeOrders = useMemo(() => {
    const periodStart = getPeriodStart(period);
    return orders
      .filter(o => o.isExchange)
      .filter(o => customerFilter === 'all' || o.customerId === customerFilter)
      .filter(o => statusFilter === 'all' || o.status === statusFilter)
      .filter(o => {
        if (compensationFilter === 'all') return true;
        const comp = getExchangeOrderCompensationStatus(o);
        return compensationFilter === 'settled' ? comp === 'settled' : comp !== 'settled';
      })
      .filter(o => {
        if (!periodStart) return true;
        return isExchangeDateInRange(o.deliveryDate, periodStart);
      })
      .filter(o => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          o.customerName.toLowerCase().includes(q) ||
          o.productName.toLowerCase().includes(q) ||
          stripExchangeSettledMarker(o.exchangeNotes).toLowerCase().includes(q)
        );
      })
      .sort((a, b) => new Date(b.deliveryDate).getTime() - new Date(a.deliveryDate).getTime());
  }, [orders, period, search, customerFilter, statusFilter, compensationFilter]);

  const openStats = useMemo(() => {
    const activeFiltered = exchangeOrders.filter(o => o.status !== 'cancelled');
    const awaiting = activeFiltered.filter(o => getExchangeOrderCompensationStatus(o) !== 'settled');
    const awaitingPartners = new Set(awaiting.map(o => o.customerId || o.customerName)).size;
    return {
      openCount: awaiting.length,
      openPartners: awaitingPartners,
      openCost: awaiting.reduce((s, o) => s + (o.price || 0), 0),
    };
  }, [exchangeOrders]);

  const partnerAccounts = useMemo<PartnerExchangeAccount[]>(() => {
    return buildPartnerExchangeAccounts(exchangeOrders);
  }, [exchangeOrders]);

  // Group filtered orders by customer
  const groupedOrders = useMemo(() => {
    return partnerAccounts.map(account => ({
      key: account.key,
      customerName: account.customerName,
      customerPhone: account.customerPhone,
      orders: account.orders,
    }));
  }, [partnerAccounts]);

  useEffect(() => {
    setCurrentPage(1);
  }, [period, search, customerFilter, statusFilter, compensationFilter, viewMode, pageSize]);

  const effectivePageSize = pageSize === 'all' ? groupedOrders.length : pageSize;
  const totalPages = Math.ceil(groupedOrders.length / (effectivePageSize || 1));
  const paginatedPartnerAccounts = useMemo(() => {
    if (pageSize === 'all') return partnerAccounts;
    const start = (currentPage - 1) * pageSize;
    return partnerAccounts.slice(start, start + pageSize);
  }, [partnerAccounts, currentPage, pageSize]);
  const paginatedGroupedOrders = useMemo(() => {
    if (pageSize === 'all') return groupedOrders;
    const start = (currentPage - 1) * pageSize;
    return groupedOrders.slice(start, start + pageSize);
  }, [groupedOrders, currentPage, pageSize]);

  const stats = useMemo(() => {
    const active = exchangeOrders.filter(o => o.status !== 'cancelled');
    const totalDelivered = active.reduce((s, o) => s + (o.price || 0), 0);
    const totalPromised = active.reduce((s, o) => s + getExchangePromisedItemsValue(o.exchangeItems), 0);
    const totalReceived = active.reduce((s, o) => s + getExchangeReceivedItemsValue(o.exchangeItems), 0);
    return {
      count: active.length,
      partnersCount: partnerAccounts.length,
      totalDelivered,
      totalPromised,
      totalReceived,
      balance: totalReceived - totalDelivered,
    };
  }, [exchangeOrders, partnerAccounts.length]);

  const toggleRow = (id: string) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const handleUpdateStatus = async (orderId: string, status: OrderStatus) => {
    try {
      const order = orders.find((o) => o.id === orderId);
      await firebaseOrderService.updateOrderStatus(orderId, status, order?.version);
      if (selectedOrder) setSelectedOrder({ ...selectedOrder, status, version: (selectedOrder.version || 1) + 1 });
    } catch {
      toast.error('Erro ao atualizar status');
    }
  };

  const handleDeleteOrder = async (orderId: string) => {
    try {
      await firebaseOrderService.deleteOrder(orderId);
      setDetailsOpen(false);
      setSelectedOrder(null);
    } catch {
      toast.error('Não foi possível remover o pedido. Tente novamente.');
    }
  };

  // ─── Per-partner PDF ──────────────────────────────────────────────────────────
  const printPartnerExchanges = (
    account: PartnerExchangeAccount,
    scope: 'filtered' | 'open' | 'settled',
  ) => {
    const scopeLabels: Record<'filtered' | 'open' | 'settled', string> = {
      filtered: 'Todas as permutas exibidas',
      open: 'Permutas em aberto (aguardando retorno / parcial)',
      settled: 'Permutas compensadas / concluídas',
    };

    const scopedOrders = account.orders.filter((order) => {
      if (scope === 'filtered') return true;
      if (order.status === 'cancelled') return false;
      const comp = getExchangeOrderCompensationStatus(order);
      return scope === 'open' ? comp !== 'settled' : comp === 'settled';
    });

    if (scopedOrders.length === 0) {
      toast.info('Nenhuma permuta encontrada para este filtro do parceiro.');
      return;
    }

    const activeScoped = scopedOrders.filter((o) => o.status !== 'cancelled');
    const delivered = activeScoped.reduce((s, o) => s + Math.max(0, Number(o.price) || 0), 0);
    const received = activeScoped.reduce((s, o) => s + getExchangeReceivedItemsValue(o.exchangeItems), 0);
    const balance = received - delivered;

    const pw = window.open('', '_blank');
    if (!pw) return;
    const now = new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
    pw.document.write(`
      <!DOCTYPE html><html lang="pt-BR"><head>
      <meta charset="UTF-8" />
      <title>Extrato de Permutas — ${escapeHtml(account.customerName)}</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: Arial, sans-serif; font-size: 12px; color: #111; padding: 28px; max-width: 820px; margin: auto; }
        h1 { font-size: 20px; margin-bottom: 4px; }
        .meta { color: #666; font-size: 11px; margin-bottom: 18px; }
        .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 20px; }
        .kpi { border: 1px solid #e5e5e5; border-radius: 8px; padding: 10px 14px; background: #fafafa; }
        .kpi-label { font-size: 10px; text-transform: uppercase; letter-spacing: .04em; color: #777; margin-bottom: 4px; }
        .kpi-value { font-size: 16px; font-weight: 700; }
        table { width: 100%; border-collapse: collapse; margin-top: 8px; }
        th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .04em; color: #666; border-bottom: 2px solid #ddd; padding: 8px 6px; }
        td { border-bottom: 1px solid #eee; padding: 8px 6px; vertical-align: top; }
        .num { text-align: right; white-space: nowrap; }
        .muted { color: #666; font-size: 11px; margin-top: 3px; }
        .footer { margin-top: 28px; text-align: center; font-size: 10px; color: #999; border-top: 1px solid #eee; padding-top: 10px; }
        @media print { body { padding: 14px; } }
      </style></head><body>
      <h1>🔄 Extrato de Permutas — ${escapeHtml(account.customerName)}</h1>
      <div class="meta">${escapeHtml(businessName || 'Ateliê')} • ${escapeHtml(scopeLabels[scope])} • Emitido em ${now}</div>
      <div class="kpis">
        <div class="kpi"><div class="kpi-label">Entregamos</div><div class="kpi-value">${escapeHtml(formatCurrency(delivered))}</div></div>
        <div class="kpi"><div class="kpi-label">Recebemos</div><div class="kpi-value">${escapeHtml(formatCurrency(received))}</div></div>
        <div class="kpi"><div class="kpi-label">Saldo</div><div class="kpi-value">${balance >= 0 ? '+' : ''}${escapeHtml(formatCurrency(balance))}</div></div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Entrega</th>
            <th>O que entregamos</th>
            <th>Contrapartida</th>
            <th>Status</th>
            <th class="num">Entregue</th>
            <th class="num">Recebido</th>
          </tr>
        </thead>
        <tbody>
          ${scopedOrders.map((order) => {
            const detail = getExchangeOrderCompensationDetail(order);
            const compLabel = getCompensationStatusLabel(detail.status, detail.settlementType);
            const cleanNotes = stripExchangeSettledMarker(order.exchangeNotes);
            const promisedList = getExchangePromisedItems(order.exchangeItems);
            const receivedList = getExchangeReceivedItems(order.exchangeItems);
            const itemsParts: string[] = [];
            if (promisedList.length > 0) {
              itemsParts.push(`<div><strong>Combinado:</strong> ${escapeHtml(formatExchangeItems(promisedList, formatCurrency)).replace(/\n/g, '<br>')}</div>`);
            }
            if (receivedList.length > 0) {
              itemsParts.push(`<div><strong>Recebido:</strong> ${escapeHtml(formatExchangeItems(receivedList, formatCurrency)).replace(/\n/g, '<br>')}</div>`);
            }
            const itemsText = itemsParts.length > 0
              ? itemsParts.join('')
              : '<span class="muted">Sem itens registrados</span>';
            return `<tr>
              <td style="white-space:nowrap">${escapeHtml(formatDateBR(order.deliveryDate))}</td>
              <td>
                <strong>${escapeHtml(order.productName)}</strong>
                ${order.orderNumber ? `<div class="muted">${escapeHtml(order.orderNumber)}</div>` : ''}
              </td>
              <td>
                ${itemsText}
                ${cleanNotes ? `<div class="muted">${escapeHtml(cleanNotes)}</div>` : ''}
              </td>
              <td>
                <div>${escapeHtml(compLabel)}</div>
                <div class="muted">Prod.: ${escapeHtml(STATUS_LABELS[order.status])}</div>
              </td>
              <td class="num">${escapeHtml(formatCurrency(order.price || 0))}</td>
              <td class="num">${escapeHtml(formatCurrency(detail.receivedTotal))}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      <div class="footer">${escapeHtml(businessName || 'Luisices')} • ${scopedOrders.length} permuta(s) listada(s)</div>
      </body></html>`);
    pw.document.close();
    pw.focus();
    setTimeout(() => pw.print(), 300);
  };

  // ─── Per-order PDF ────────────────────────────────────────────────────────────
  const printSingleOrder = (order: Order) => {
    const pw = window.open('', '_blank');
    if (!pw) return;
    const now = new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
    const promisedList = getExchangePromisedItems(order.exchangeItems);
    const receivedList = getExchangeReceivedItems(order.exchangeItems);
    pw.document.write(`
      <!DOCTYPE html><html lang="pt-BR"><head>
      <meta charset="UTF-8" />
      <title>Permuta — ${escapeHtml(order.customerName)}</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: Arial, sans-serif; font-size: 13px; color: #111; padding: 32px; max-width: 600px; margin: auto; }
        h1 { font-size: 20px; margin-bottom: 2px; }
        .meta { color: #666; font-size: 11px; margin-bottom: 24px; }
        .section { margin-bottom: 20px; }
        .label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #888; margin-bottom: 4px; }
        .value { font-size: 15px; font-weight: 600; }
        .row { display: flex; gap: 32px; margin-bottom: 16px; }
        .footer { margin-top: 40px; text-align: center; font-size: 10px; color: #aaa; border-top: 1px solid #eee; padding-top: 12px; }
        .notes { background: #fafafa; border: 1px solid #eee; border-radius: 6px; padding: 10px 14px; font-style: italic; color: #555; }
        @media print { body { padding: 16px; } }
      </style></head><body>
      <h1>🔄 Comprovante de Permuta</h1>
      <div class="meta">${escapeHtml(businessName)} — ${now}</div>
      <div class="row">
        <div><div class="label">Cliente</div><div class="value">${escapeHtml(order.customerName)}</div><div style="color:#666;font-size:11px">${escapeHtml(order.customerPhone)}</div></div>
        <div><div class="label">Data de entrega</div><div class="value">${formatDateBR(order.deliveryDate)}</div></div>
      </div>
      <div class="row">
        <div><div class="label">Produto</div><div class="value">${escapeHtml(order.productName)}</div></div>
        <div><div class="label">Custo</div><div class="value">R$ ${(order.price || 0).toFixed(2).replace('.', ',')}</div></div>
      </div>
      ${promisedList.length ? `<div class="section"><div class="label">Contrapartida combinada (aguardando confirmação)</div><div class="notes">${escapeHtml(formatExchangeItems(promisedList, formatCurrency)).replace(/\n/g, '<br>')}</div></div>` : ''}
      ${receivedList.length ? `<div class="section"><div class="label">Itens efetivamente recebidos</div><div class="notes">${escapeHtml(formatExchangeItems(receivedList, formatCurrency)).replace(/\n/g, '<br>')}</div></div>` : ''}
      ${stripExchangeSettledMarker(order.exchangeNotes) ? `<div class="section"><div class="label">Observações</div><div class="notes">${escapeHtml(stripExchangeSettledMarker(order.exchangeNotes))}</div></div>` : ''}
      <div class="footer">${escapeHtml(businessName)} • Documento gerado automaticamente</div>
      </body></html>`);
    pw.document.close();
    pw.focus();
    setTimeout(() => pw.print(), 300);
  };

  // ─── Export CSV ───────────────────────────────────────────────────────────────
  const exportCSV = () => {
    const header = [
      'Data Entrega',
      'N° Pedido',
      'Cliente',
      'Telefone',
      'Produto',
      'Custo (R$)',
      'Status',
      'Itens combinados',
      'Valor combinado (R$)',
      'Itens recebidos',
      'Valor recebido (R$)',
      'Observações',
    ];

    const rows = exchangeOrders.map(o => {
      const promisedList = getExchangePromisedItems(o.exchangeItems);
      const receivedList = getExchangeReceivedItems(o.exchangeItems);
      return [
        formatDateBR(o.deliveryDate),
        o.orderNumber || '',
        o.customerName,
        o.customerPhone,
        o.productName,
        (o.price || 0).toFixed(2),
        STATUS_LABELS[o.status],
        formatExchangeItems(promisedList, value => value.toFixed(2)),
        getExchangePromisedItemsValue(o.exchangeItems).toFixed(2),
        formatExchangeItems(receivedList, value => value.toFixed(2)),
        getExchangeReceivedItemsValue(o.exchangeItems).toFixed(2),
        stripExchangeSettledMarker(o.exchangeNotes),
      ].map(csvCell).join(',');
    });

    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `permutas_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('CSV exportado com sucesso!');
  };

  // ─── Print / PDF ─────────────────────────────────────────────────────────────
  const handlePrint = () => {
    const content = printRef.current;
    if (!content) return;

    const printWindow = window.open('', '_blank');
    if (!printWindow) return;

    const now = new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });

    printWindow.document.write(`
      <!DOCTYPE html>
      <html lang="pt-BR">
      <head>
        <meta charset="UTF-8" />
        <title>Relatório de Permutas — ${escapeHtml(businessName)}</title>
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body { font-family: Arial, sans-serif; font-size: 12px; color: #111; padding: 24px; }
          h1 { font-size: 20px; margin-bottom: 4px; }
          .meta { color: #666; font-size: 11px; margin-bottom: 20px; }
          .stats { display: flex; gap: 16px; margin-bottom: 20px; flex-wrap: wrap; }
          .stat { border: 1px solid #ddd; border-radius: 6px; padding: 10px 16px; min-width: 140px; }
          .stat-label { font-size: 10px; color: #666; text-transform: uppercase; letter-spacing: 0.05em; }
          .stat-value { font-size: 16px; font-weight: bold; margin-top: 2px; }
          table { width: 100%; border-collapse: collapse; }
          thead { background: #f3f4f6; }
          th { text-align: left; padding: 8px 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #555; border-bottom: 2px solid #ddd; }
          td { padding: 8px 10px; border-bottom: 1px solid #eee; vertical-align: top; }
          tr:nth-child(even) td { background: #fafafa; }
          .items-list { font-size: 11px; color: #444; margin-top: 3px; }
          .items-list li { list-style: disc; margin-left: 14px; }
          .badge { display: inline-block; padding: 1px 8px; border-radius: 20px; font-size: 10px; font-weight: 600; border: 1px solid; }
          .badge-pending    { background:#fef9c3; color:#854d0e; border-color:#fde68a; }
          .badge-progress   { background:#dbeafe; color:#1e40af; border-color:#bfdbfe; }
          .badge-completed  { background:#dcfce7; color:#166534; border-color:#bbf7d0; }
          .badge-cancelled  { background:#fee2e2; color:#991b1b; border-color:#fecaca; }
          .positive { color: #166534; font-weight: bold; }
          .negative { color: #991b1b; font-weight: bold; }
          .footer { margin-top: 32px; text-align: center; font-size: 10px; color: #999; border-top: 1px solid #eee; padding-top: 12px; }
          @media print { body { padding: 12px; } }
        </style>
      </head>
      <body>
        <h1>📋 Relatório de Permutas</h1>
        <div class="meta">${escapeHtml(businessName)} — Gerado em ${now} • Período: ${PERIOD_LABELS[period]}</div>

        <div class="stats">
          <div class="stat">
            <div class="stat-label">Total de Permutas</div>
            <div class="stat-value">${stats.count}</div>
          </div>
          <div class="stat">
            <div class="stat-label">Valor Entregue</div>
            <div class="stat-value">R$ ${stats.totalDelivered.toFixed(2).replace('.', ',')}</div>
          </div>
          <div class="stat">
            <div class="stat-label">Valor Recebido</div>
            <div class="stat-value">R$ ${stats.totalReceived.toFixed(2).replace('.', ',')}</div>
          </div>
          <div class="stat">
            <div class="stat-label">Saldo</div>
            <div class="stat-value ${stats.balance >= 0 ? 'positive' : 'negative'}">
              ${stats.balance >= 0 ? '+' : ''}${formatCurrency(stats.balance)}
            </div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>Data</th>
              <th>Cliente</th>
              <th>Produto</th>
              <th style="text-align:right">Custo</th>
              <th style="text-align:right">Saldo</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${exchangeOrders.map(o => {
              const statusClass = { pending: 'pending', 'in-progress': 'progress', completed: 'completed', cancelled: 'cancelled' }[o.status];
              const promisedList = getExchangePromisedItems(o.exchangeItems);
              const receivedList = getExchangeReceivedItems(o.exchangeItems);
              const itemsParts: string[] = [];
              if (promisedList.length > 0) {
                itemsParts.push(`<div class="items-list">Combinado: ${escapeHtml(formatExchangeItems(promisedList, formatCurrency)).replace(/\n/g, '<br>')}</div>`);
              }
              if (receivedList.length > 0) {
                itemsParts.push(`<div class="items-list">Recebido: ${escapeHtml(formatExchangeItems(receivedList, formatCurrency)).replace(/\n/g, '<br>')}</div>`);
              }
              const items = itemsParts.join('');
              const cleanNotes = stripExchangeSettledMarker(o.exchangeNotes);
              const notes = cleanNotes ? `<div class="items-list" style="margin-top:4px;font-style:italic">${escapeHtml(cleanNotes)}</div>` : '';
              const receivedValue = getExchangeReceivedItemsValue(o.exchangeItems);
              const balance = receivedValue - (o.price || 0);
              return `
                <tr>
                  <td>${escapeHtml(formatDateBR(o.deliveryDate))}</td>
                  <td><strong>${escapeHtml(o.customerName)}</strong><br><span style="color:#666;font-size:10px">${escapeHtml(o.customerPhone)}</span></td>
                  <td>${escapeHtml(o.productName)}${items}${notes}</td>
                  <td style="text-align:right">${formatCurrency(o.price || 0)}</td>
                  <td style="text-align:right" class="${balance >= 0 ? 'positive' : 'negative'}">${balance >= 0 ? '+' : ''}${formatCurrency(balance)}</td>
                  <td><span class="badge badge-${statusClass}">${STATUS_LABELS[o.status]}</span></td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>

        <div class="footer">${escapeHtml(businessName)} • Relatório gerado automaticamente pelo sistema de gestão</div>
      </body>
      </html>
    `);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => { printWindow.print(); }, 300);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6" ref={printRef}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2">
            <ArrowLeftRight className="size-7 text-primary" />
            Permutas &amp; Parcerias
          </h1>
          <p className="text-sm text-muted-foreground">
            Controle de trocas, contrapartidas e saldo por parceiro
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={showGuide ? 'secondary' : 'outline'}
            size="sm"
            aria-expanded={showGuide}
            onClick={() => setShowGuide((prev) => !prev)}
            className="gap-1.5"
          >
            <HelpCircle className="size-4" />
            <span>{showGuide ? 'Ocultar guia' : 'Como usar'}</span>
          </Button>
          <Button
            type="button"
            variant={hideValues ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={hideValues}
            onClick={toggleHideValues}
            className={cn('gap-1.5', hideValues && 'bg-primary/15 text-primary border-primary/30')}
          >
            {hideValues ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
            <span>{hideValues ? 'Mostrar valores' : 'Ocultar valores'}</span>
          </Button>
          <Button variant="outline" size="sm" onClick={exportCSV} className="gap-1.5">
            <Download className="size-4" />
            CSV
          </Button>
          <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1.5">
            <Printer className="size-4" />
            PDF / Imprimir
          </Button>
          <Button size="sm" onClick={() => setNewExchangeOpen(true)} className="gap-1.5">
            <Plus className="size-4" />
            Nova Permuta
          </Button>
        </div>
      </div>

      {/* Guia rápido de uso e status */}
      {showGuide && (
        <Card className="border-primary/20 bg-card/80 shadow-xs">
          <CardContent className="p-4 grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="font-semibold text-sm text-foreground">Como usar no dia a dia</div>
              <p className="text-muted-foreground leading-relaxed">
                1. Clique em <strong className="text-foreground">+ Nova Permuta</strong> para registrar o que você vai produzir e o que combinou receber.
              </p>
              <p className="text-muted-foreground leading-relaxed">
                2. Quando o parceiro entregar o material ou concluir a divulgação, clique em <strong className="text-foreground">Registrar retorno</strong> no card para atualizar o saldo.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-sm text-foreground">O que significa cada status</div>
              <div className="flex items-start gap-2">
                <Badge className={cn('text-[10px] border shrink-0', COMPENSATION_BADGE_CLASSES.awaiting_return)}>
                  Aguardando retorno
                </Badge>
                <span className="text-muted-foreground">Nenhuma contrapartida registrada ainda.</span>
              </div>
              <div className="flex items-start gap-2">
                <Badge className={cn('text-[10px] border shrink-0', COMPENSATION_BADGE_CLASSES.partial)}>
                  Parcial
                </Badge>
                <span className="text-muted-foreground">Parte do retorno entrou, mas o saldo ainda é menor que o entregue.</span>
              </div>
              <div className="flex items-start gap-2">
                <Badge className={cn('text-[10px] border shrink-0', COMPENSATION_BADGE_CLASSES.settled)}>
                  Compensada
                </Badge>
                <span className="text-muted-foreground">Valor recebido cobriu o entregue ou foi marcada manualmente como quitada.</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-sm text-foreground">Quando usar Permuta vs. Brinde</div>
              <p className="text-muted-foreground leading-relaxed">
                <strong className="text-foreground">Permuta:</strong> troca entre parceiros (influenciadora, gráfica, fotógrafo) sem cobrança financeira no caixa.
              </p>
              <p className="text-muted-foreground leading-relaxed">
                <strong className="text-foreground">Brinde:</strong> item gratuito dentro de um pedido normal que tenha pelo menos um item cobrado.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Indicador de Filtro de Parceiro Ativo para Admin */}
      {isFilterActive && (
        <div className="flex items-center justify-between gap-3 p-3 sm:p-3.5 rounded-xl border border-primary/25 bg-primary/5 text-primary text-sm shadow-sm backdrop-blur-sm animate-in fade-in duration-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex size-7 items-center justify-center rounded-full bg-primary/10 shrink-0">
              <Users className="size-4" />
            </div>
            <span className="truncate">
              Exibindo permutas do parceiro: <strong>{selectedFilterLabel}</strong>
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={clearUserFilter}
            className="h-7 text-xs px-2.5 text-primary hover:bg-primary/10 shrink-0"
            title="Limpar filtro e exibir permutas de todos os parceiros"
          >
            Ver todas as permutas
          </Button>
        </div>
      )}

      {/* Alert card — awaiting return */}
      {openStats.openCount > 0 && (
        <div
          className="flex items-start sm:items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 cursor-pointer hover:bg-amber-500/15 transition-colors"
          onClick={() => setCompensationFilter(compensationFilter === 'open' ? 'all' : 'open')}
          title="Clique para filtrar permutas aguardando retorno"
        >
          <Clock className="size-5 text-amber-600 dark:text-amber-300 shrink-0 mt-0.5 sm:mt-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground">
              {openStats.openCount} permuta{openStats.openCount !== 1 ? 's' : ''} aguardando retorno ({openStats.openPartners} {openStats.openPartners === 1 ? 'parceiro' : 'parceiros'})
            </p>
            <p className="text-xs text-muted-foreground">
              {maskCurrency(openStats.openCost)} em entregas sem compensação total.
              {compensationFilter !== 'open' ? ' Clique para filtrar.' : ''}
            </p>
          </div>
          {compensationFilter !== 'all' && (
            <button
              className="text-xs text-primary underline shrink-0"
              onClick={e => { e.stopPropagation(); setCompensationFilter('all'); }}
            >
              Limpar filtro
            </button>
          )}
        </div>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Em aberto</CardTitle>
            <ArrowLeftRight className="size-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{openStats.openCount}</div>
            <p className="text-xs text-muted-foreground mt-1">
              no filtro atual • {stats.partnersCount} {stats.partnersCount === 1 ? 'parceria' : 'parcerias'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Entregamos</CardTitle>
            <TrendingDown className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{maskCurrency(stats.totalDelivered)}</div>
            <p className="text-xs text-muted-foreground mt-1">valor dos produtos entregues</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Recebemos</CardTitle>
            <TrendingUp className="size-4 text-emerald-600 dark:text-emerald-400" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{maskCurrency(stats.totalReceived)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {stats.totalPromised > 0
                ? `confirmado • ${maskCurrency(stats.totalPromised)} combinado`
                : 'contrapartidas confirmadas'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Saldo das parcerias</CardTitle>
            <Scale className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className={cn(
              'text-2xl font-bold tabular-nums',
              stats.balance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'
            )}>
              {stats.balance >= 0 ? '+' : ''}{maskCurrency(stats.balance)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">recebido − entregue</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              placeholder="Buscar parceiro, produto ou observação..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-10"
            />
          </div>
          <Select value={customerFilter} onValueChange={setCustomerFilter}>
            <SelectTrigger className="w-full sm:w-52">
              <SelectValue placeholder="Todos os parceiros" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os parceiros</SelectItem>
              {exchangeCustomers.map(c => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-44">
              <SelectValue placeholder="Produção: Todos" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Produção: Todos</SelectItem>
              <SelectItem value="pending">Pendente</SelectItem>
              <SelectItem value="in-progress">Em Produção</SelectItem>
              <SelectItem value="completed">Concluído</SelectItem>
              <SelectItem value="cancelled">Cancelado</SelectItem>
            </SelectContent>
          </Select>
          <Select value={period} onValueChange={v => setPeriod(v as Period)}>
            <SelectTrigger className="w-full sm:w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(PERIOD_LABELS) as Period[]).map(p => (
                <SelectItem key={p} value={p}>{PERIOD_LABELS[p]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            {(
              [
                { key: 'all', label: 'Todas' },
                { key: 'open', label: 'Aguardando retorno' },
                { key: 'settled', label: 'Compensadas' },
              ] as const
            ).map((opt) => (
              <Button
                key={opt.key}
                type="button"
                size="sm"
                variant={compensationFilter === opt.key ? 'secondary' : 'ghost'}
                onClick={() => setCompensationFilter(opt.key)}
                className={cn(
                  'h-8 rounded-full px-3 text-xs shrink-0',
                  compensationFilter === opt.key && 'bg-primary/15 text-primary font-semibold'
                )}
              >
                {opt.label}
              </Button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1 rounded-lg border bg-background/70 p-1" role="group" aria-label="Modo de visualização de permutas">
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'partners' ? 'secondary' : 'ghost'}
              onClick={() => setViewMode('partners')}
              className="h-7 gap-1.5 px-2.5 text-xs"
            >
              <LayoutGrid className="size-3.5" />
              Por Parceiro
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'list' ? 'secondary' : 'ghost'}
              onClick={() => setViewMode('list')}
              className="h-7 gap-1.5 px-2.5 text-xs"
            >
              <List className="size-3.5" />
              Lista
            </Button>
          </div>
        </div>
      </div>

      {/* Empty state */}
      {exchangeOrders.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center text-muted-foreground border border-dashed rounded-xl bg-muted/20">
          <ArrowLeftRight className="size-12 opacity-20 mb-4" />
          <p className="font-medium text-foreground">Nenhuma permuta encontrada</p>
          <p className="text-sm mt-1">
            {search || compensationFilter !== 'all' ? 'Tente ajustar os filtros.' : 'Clique em "+ Nova Permuta" para registrar uma parceria.'}
          </p>
          {!search && compensationFilter === 'all' && (
            <Button size="sm" className="mt-4 gap-1.5" onClick={() => setNewExchangeOpen(true)}>
              <Plus className="size-4" /> Nova Permuta
            </Button>
          )}
        </div>
      ) : viewMode === 'partners' ? (
        <div className="space-y-4">
          {paginatedPartnerAccounts.map((account) => (
            <Card key={account.key} className="overflow-hidden border bg-card/90 shadow-xs">
              <CardHeader className="pb-3 border-b bg-muted/20">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base sm:text-lg truncate">
                        {account.customerName}
                      </CardTitle>
                      <Badge className={cn('text-xs border font-medium', COMPENSATION_BADGE_CLASSES[account.compensationStatus])}>
                        {COMPENSATION_LABELS[account.compensationStatus]}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                      <span>Entregamos <strong className="text-foreground">{maskCurrency(account.deliveredTotal)}</strong></span>
                      <span>•</span>
                      <span>Recebemos <strong className="text-foreground">{maskCurrency(account.receivedTotal)}</strong></span>
                      <span>•</span>
                      <span>
                        Saldo{' '}
                        <strong className={cn(account.balance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300')}>
                          {account.balance >= 0 ? '+' : ''}{maskCurrency(account.balance)}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5 text-xs"
                      onClick={() =>
                        setReturnTarget({
                          partnerName: account.customerName,
                          orders: account.orders,
                        })
                      }
                    >
                      <CheckCircle2 className="size-3.5 text-primary" />
                      Registrar retorno
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1.5 text-xs"
                          title="Gerar PDF consolidado do parceiro"
                        >
                          <Printer className="size-3.5" />
                          PDF
                          <ChevronDown className="size-3 opacity-60" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => printPartnerExchanges(account, 'open')}>
                          PDF — Somente em aberto
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => printPartnerExchanges(account, 'settled')}>
                          PDF — Somente compensadas
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => printPartnerExchanges(account, 'filtered')}>
                          PDF — Todas exibidas
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    {normalizePhoneForWhatsApp(account.customerPhone) && (
                      <Button
                        size="icon"
                        variant="outline"
                        className="size-8 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400"
                        title="Enviar resumo por WhatsApp"
                        aria-label={`Enviar resumo no WhatsApp para ${account.customerName}`}
                        onClick={() =>
                          openWhatsApp(
                            account.customerPhone,
                            generateExchangeSummaryMessage(account.customerName, account.orders, businessName),
                          )
                        }
                      >
                        <MessageCircle className="size-4" />
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="p-3 sm:p-4 space-y-3">
                {account.orders.map((order) => {
                  const detail = getExchangeOrderCompensationDetail(order);
                  const promisedItems = getExchangePromisedItems(order.exchangeItems);
                  const receivedItems = getExchangeReceivedItems(order.exchangeItems);
                  const cleanNotes = stripExchangeSettledMarker(order.exchangeNotes);
                  return (
                    <div
                      key={order.id}
                      className="grid grid-cols-1 md:grid-cols-2 gap-3 rounded-xl border bg-background/60 p-3 hover:border-primary/30 transition-colors"
                    >
                      {/* O que entregamos */}
                      <div
                        className="space-y-1.5 cursor-pointer"
                        onClick={() => { setSelectedOrder(order); setDetailsOpen(true); }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            O que entregamos
                          </span>
                          <Badge className={cn('text-[10px] border', STATUS_COLORS[order.status])}>
                            {STATUS_LABELS[order.status]}
                          </Badge>
                        </div>
                        <div className="font-medium text-sm text-foreground">
                          {order.productName}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span>Entrega: {formatDateBR(order.deliveryDate)}</span>
                          <span>•</span>
                          <span className="font-semibold text-foreground tabular-nums">
                            {maskCurrency(order.price || 0)}
                          </span>
                          {order.orderNumber && (
                            <>
                              <span>•</span>
                              <span className="font-mono">{order.orderNumber}</span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Contrapartida */}
                      <div className="space-y-1.5 md:border-l md:pl-3 border-border/50 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                              Contrapartida
                            </span>
                            <Badge className={cn('text-[10px] border', COMPENSATION_BADGE_CLASSES[detail.status])}>
                              {getCompensationStatusLabel(detail.status, detail.settlementType)}
                            </Badge>
                          </div>

                          {order.exchangeItems && order.exchangeItems.length > 0 ? (
                            <div className="mt-1 space-y-1.5 text-xs">
                              {promisedItems.length > 0 && (
                                <div className="space-y-0.5">
                                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                                    Combinado (aguardando confirmação)
                                  </div>
                                  {promisedItems.map((item, idx) => (
                                    <div key={`p-${idx}`} className="flex justify-between gap-2 text-muted-foreground">
                                      <span className="truncate">{item.quantity}× {item.name}</span>
                                      {item.value != null && (
                                        <span className="tabular-nums shrink-0">
                                          {maskCurrency(item.value * item.quantity)}
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                              {receivedItems.length > 0 && (
                                <div className="space-y-0.5">
                                  <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                                    Efetivamente recebido
                                  </div>
                                  {receivedItems.map((item, idx) => (
                                    <div key={`r-${idx}`} className="flex justify-between gap-2 text-foreground">
                                      <span className="truncate">{item.quantity}× {item.name}</span>
                                      {item.value != null && (
                                        <span className="tabular-nums shrink-0 font-medium">
                                          {maskCurrency(item.value * item.quantity)}
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground pt-1 border-t border-border/40 tabular-nums">
                                <span>
                                  Recebido: <strong className="text-foreground">{maskCurrency(detail.receivedTotal)}</strong>
                                </span>
                                <span>
                                  Saldo:{' '}
                                  <strong className={detail.balance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}>
                                    {detail.balance >= 0 ? '+' : ''}{maskCurrency(detail.balance)}
                                  </strong>
                                </span>
                              </div>
                            </div>
                          ) : (
                            <p className="mt-1 text-xs text-muted-foreground italic">
                              Nenhum item/serviço registrado ainda.
                            </p>
                          )}

                          {cleanNotes && (
                            <p className="mt-1.5 text-xs text-muted-foreground border-l-2 border-primary/30 pl-2">
                              {cleanNotes}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            onClick={() =>
                              setReturnTarget({
                                partnerName: account.customerName,
                                orders: account.orders,
                                initialOrderId: order.id,
                              })
                            }
                          >
                            Editar retorno
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs gap-1"
                            onClick={() => printSingleOrder(order)}
                          >
                            <Printer className="size-3.5" /> PDF
                          </Button>
                          {order.customerPhone && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs text-emerald-600 dark:text-emerald-400 gap-1"
                              onClick={() => openWhatsAppForExchange(order, businessName)}
                            >
                              <MessageCircle className="size-3.5" /> WhatsApp
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ))}

          {groupedOrders.length > 0 && (
            <PaginationControls
              currentPage={currentPage}
              totalPages={totalPages}
              pageSize={pageSize}
              totalItems={groupedOrders.length}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
            />
          )}
        </div>
      ) : (
        <Card>
          <CardContent className="p-0">
            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b">
                  <tr>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Data</th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Cliente</th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Produto</th>
                    <th className="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Custo</th>
                    <th className="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Saldo</th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Status</th>
                    <th className="px-4 py-3"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {paginatedGroupedOrders.map(group => {
                    const groupTotal = group.orders.reduce((s, o) => s + (o.price || 0), 0);
                    return (
                      <Fragment key={group.key}>
                        {/* Customer group header */}
                        <tr className="bg-purple-50/60 dark:bg-purple-950/20 border-t-2 border-border">
                          <td colSpan={3} className="px-4 py-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-sm">{group.customerName}</span>
                              <span className="text-xs text-muted-foreground">{group.customerPhone}</span>
                              <Badge variant="secondary" className="text-xs h-5">
                                {group.orders.length} permuta{group.orders.length !== 1 ? 's' : ''}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-4 py-2 text-right text-sm font-semibold">{maskCurrency(groupTotal)}</td>
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2"></td>
                          <td className="px-4 py-2" onClick={e => e.stopPropagation()}>
                            {normalizePhoneForWhatsApp(group.customerPhone) ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 gap-1.5 text-green-600 hover:text-green-700 border-green-200 hover:border-green-400 hover:bg-green-50 whitespace-nowrap"
                                title="Enviar resumo de todas as permutas por WhatsApp"
                                onClick={() => openWhatsApp(group.customerPhone, generateExchangeSummaryMessage(group.customerName, group.orders, businessName))}
                              >
                                <MessageCircle className="size-3.5" />
                                <span className="hidden lg:inline text-xs">Enviar resumo</span>
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                        {/* Individual order rows */}
                        {group.orders.map(order => {
                          const receivedValue = getExchangeReceivedItemsValue(order.exchangeItems);
                          const balance = receivedValue - (order.price || 0);
                          return (
                            <tr
                              key={order.id}
                              className="hover:bg-muted/30 cursor-pointer transition-colors"
                              onClick={() => { setSelectedOrder(order); setDetailsOpen(true); }}
                            >
                              <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                                {formatDateBR(order.deliveryDate)}
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium">{order.customerName}</div>
                                <div className="text-xs text-muted-foreground">{order.customerPhone}</div>
                              </td>
                              <td className="px-4 py-3 max-w-[200px]">
                                <div className="truncate">{order.productName}</div>
                                {stripExchangeSettledMarker(order.exchangeNotes) && (
                                  <div className="text-xs text-muted-foreground italic truncate mt-0.5">{stripExchangeSettledMarker(order.exchangeNotes)}</div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right font-medium">{maskCurrency(order.price || 0)}</td>
                              <td className={`px-4 py-3 text-right font-bold ${balance >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                {balance >= 0 ? '+' : ''}{maskCurrency(balance)}
                              </td>
                              <td className="px-4 py-3">
                                <Badge className={`text-xs ${STATUS_COLORS[order.status]}`}>
                                  {STATUS_LABELS[order.status]}
                                </Badge>
                              </td>
                              <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                                <div className="flex items-center gap-1">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-8 gap-1.5 text-green-600 hover:text-green-700 border-green-200 hover:border-green-400 hover:bg-green-50"
                                    title="Enviar por WhatsApp"
                                    onClick={() => openWhatsAppForExchange(order, businessName)}
                                  >
                                    <MessageCircle className="size-3.5" />
                                    <span className="hidden lg:inline text-xs">WhatsApp</span>
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
                                    title="Exportar PDF"
                                    onClick={() => printSingleOrder(order)}
                                  >
                                    <Printer className="size-3.5" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    );
                  })}
                </tbody>
                {/* Footer totals */}
                <tfoot className="bg-muted/50 border-t font-semibold">
                  <tr>
                    <td colSpan={3} className="px-4 py-3 text-sm">Total ({stats.count} permutas)</td>
                    <td className="px-4 py-3 text-right text-sm">{maskCurrency(stats.totalDelivered)}</td>
                    <td className={`px-4 py-3 text-right text-sm ${stats.balance >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {stats.balance >= 0 ? '+' : ''}{maskCurrency(stats.balance)}
                    </td>
                    <td></td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Mobile cards */}
            <div className="md:hidden divide-y">
              {paginatedGroupedOrders.map(group => {
                const groupTotal = group.orders.reduce((s, o) => s + (o.price || 0), 0);
                return (
                  <div key={group.key}>
                    {/* Customer group header */}
                    <div className="flex items-center justify-between gap-2 px-4 py-2 bg-purple-50/60 dark:bg-purple-950/20 border-b">
                      <div className="min-w-0">
                        <span className="font-semibold text-sm">{group.customerName}</span>
                        <span className="text-xs text-muted-foreground ml-2">{group.orders.length} permuta{group.orders.length !== 1 ? 's' : ''} • {maskCurrency(groupTotal)}</span>
                      </div>
                      {normalizePhoneForWhatsApp(group.customerPhone) ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0 gap-1.5 text-green-600 hover:text-green-700 border-green-200 hover:bg-green-50"
                          onClick={() => openWhatsApp(group.customerPhone, generateExchangeSummaryMessage(group.customerName, group.orders, businessName))}
                        >
                          <MessageCircle className="size-3.5" />
                          Resumo
                        </Button>
                      ) : null}
                    </div>
                    {/* Individual order cards */}
                    {group.orders.map(order => {
                      const receivedValue = getExchangeReceivedItemsValue(order.exchangeItems);
                      const balance = receivedValue - (order.price || 0);
                      const expanded = expandedRows.has(order.id);
                      return (
                        <div key={order.id} className="px-4 py-3 border-b last:border-b-0">
                          <div
                            className="flex items-center justify-between gap-2 cursor-pointer"
                            onClick={() => toggleRow(order.id)}
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate text-sm">{order.productName}</div>
                              <div className="text-xs text-muted-foreground">{formatDateBR(order.deliveryDate)} • {maskCurrency(order.price || 0)}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <Badge className={`text-xs ${STATUS_COLORS[order.status]}`}>
                                {STATUS_LABELS[order.status]}
                              </Badge>
                              {expanded ? <ChevronDown className="size-4 text-muted-foreground" /> : <ChevronRight className="size-4 text-muted-foreground" />}
                            </div>
                          </div>

                          {expanded && (
                            <div className="mt-3 space-y-2 text-sm pl-1">
                              <div className="flex justify-between">
                                <span className="text-muted-foreground flex items-center gap-1"><Package className="size-3" /> Produto</span>
                                <span className="font-medium truncate max-w-[180px] text-right">{order.productName}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">Custo</span>
                                <span className="font-medium">{maskCurrency(order.price || 0)}</span>
                              </div>
                              <div className="flex justify-between border-t pt-2 font-semibold">
                                <span>Saldo</span>
                                <span className={balance >= 0 ? 'text-green-600' : 'text-red-600'}>
                                  {balance >= 0 ? '+' : ''}{maskCurrency(balance)}
                                </span>
                              </div>
                              {stripExchangeSettledMarker(order.exchangeNotes) && (
                                <p className="text-xs text-muted-foreground italic border-l-2 pl-2">{stripExchangeSettledMarker(order.exchangeNotes)}</p>
                              )}
                              <div className="flex gap-2 mt-1">
                                <Button
                                  size="sm"
                                  className="flex-1 gap-1.5 bg-green-600 hover:bg-green-700 text-white"
                                  onClick={() => openWhatsAppForExchange(order, businessName)}
                                >
                                  <MessageCircle className="size-4" /> WhatsApp
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="flex-1 gap-1.5"
                                  onClick={() => printSingleOrder(order)}
                                >
                                  <Printer className="size-4" /> PDF
                                </Button>
                              </div>
                              <Button
                                size="sm"
                                variant="outline"
                                className="w-full mt-1"
                                onClick={() => { setSelectedOrder(order); setDetailsOpen(true); }}
                              >
                                Ver detalhes do pedido
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      <NewOrderDialog
        open={newExchangeOpen}
        onOpenChange={setNewExchangeOpen}
        hideTrigger
        initialIsExchange
      />

      {returnTarget && (
        <ExchangeReturnDialog
          open={Boolean(returnTarget)}
          onOpenChange={(open) => {
            if (!open) setReturnTarget(null);
          }}
          partnerName={returnTarget.partnerName}
          orders={returnTarget.orders}
          initialOrderId={returnTarget.initialOrderId}
        />
      )}

      <OrderDetailsDialog
        order={selectedOrder}
        open={detailsOpen}
        onOpenChange={open => { setDetailsOpen(open); if (!open) setTimeout(() => setSelectedOrder(null), 300); }}
        onUpdateStatus={handleUpdateStatus}
        onDeleteOrder={handleDeleteOrder}
        onOrderUpdated={(updatedOrder) => setSelectedOrder((current) => current?.id === updatedOrder.id ? updatedOrder : current)}
      />
    </div>
  );
}

export default Exchanges;
