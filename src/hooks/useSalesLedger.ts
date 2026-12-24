import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  onSnapshot,
  QuerySnapshot,
  DocumentData,
} from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { SaleRecord, LedgerPeriod, Tag } from '../app/types';
import { firebaseLedgerService, getSalesLedgerQuery, getSalesLedgerDateRangeQuery } from '../services/firebaseLedgerService';
import { getReportDateRange } from '../app/utils/reportDateRange';
import { calculatePaymentBalance } from '../app/utils/financialMath';
import { isSaleFinanciallyVoided, isMonetarySale } from '../app/utils/saleFinancialDisposition';

export interface DateRange {
  start: Date;
  end: Date;
}

export function getLedgerDateRange(
  period: LedgerPeriod,
  customRange?: { start?: string; end?: string },
  now = new Date(),
): DateRange {
  if (period === 'yesterday') return getReportDateRange('today', 1, undefined, now);
  return getReportDateRange(period, 0, customRange, now);
}

/** Serialize the same date boundaries used by ledger calculations for Firestore queries. */
export function getLedgerDateRangeQueryInput(
  period: LedgerPeriod,
  customRange?: { start?: string; end?: string },
  now = new Date(),
): { start: string; end: string } {
  const { start, end } = getLedgerDateRange(period, customRange, now);
  return { start: start.toISOString(), end: end.toISOString() };
}

export function shouldAutoBackfillLedger(salesCount: number, hasAlreadySynced: boolean, enabled: boolean): boolean {
  return enabled && salesCount === 0 && !hasAlreadySynced;
}

export function useSalesLedger(options?: {
  defaultPeriod?: LedgerPeriod;
  teamUserIds?: string[]; // IDs de usuários filtrados pelo AdminTeamFilter
  dateRange?: { start: string; end: string }; // Intervalo opcional para consulta filtrada no Firestore
  autoBackfill?: boolean;
}) {
  const { user, userProfile } = useAuth();
  const [allSales, setAllSales] = useState<SaleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<LedgerPeriod>(options?.defaultPeriod || 'month');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const hasAutoSyncedRef = useRef(false);

  // Escuta o ledger do Firestore
  useEffect(() => {
    if (!user) {
      setAllSales([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    setAllSales([]);

    const isAdmin = userProfile?.role === 'admin';
    const isEmployee = userProfile?.role === 'funcionario';
    const startDate = options?.dateRange?.start;
    const endDate = options?.dateRange?.end;
    const autoBackfillEnabled = options?.autoBackfill !== false;

    const baseQuery = startDate && endDate
      ? getSalesLedgerDateRangeQuery(user.uid, isAdmin ? 'all' : 'own', startDate, endDate)
      : getSalesLedgerQuery(user.uid, isAdmin ? 'all' : 'own');

    const mapSnapshot = (snapshot: QuerySnapshot<DocumentData>): SaleRecord[] =>
      snapshot.docs.map((d) => {
        const raw = d.data();
        let dateVal = raw.date;
        if (dateVal && typeof dateVal === 'object' && typeof dateVal.toDate === 'function') {
          dateVal = dateVal.toDate().toISOString();
        } else if (dateVal instanceof Date) {
          dateVal = dateVal.toISOString();
        } else {
          dateVal = String(dateVal || new Date().toISOString());
        }

        // Normaliza tags mantendo o contrato Tag[] — preserva objetos com name/color,
        // converte strings para { name: string }. Não destrói atributos de Tag de pedidos web.
        const tags: Tag[] = Array.isArray(raw.tags)
          ? raw.tags.map((t: unknown) => {
              if (t && typeof t === 'object' && 'name' in t) return t as Tag;
              if (typeof t === 'string') return { name: t } as Tag;
              return { name: String(t) } as Tag;
            })
          : [];

        return {
          ...raw,
          id: d.id,
          date: dateVal,
          tags,
        } as SaleRecord;
      });

    let ownSales: SaleRecord[] = [];
    let assignedSales: SaleRecord[] = [];
    let ownLoaded = false;
    let assignedLoaded = !isEmployee;

    const publish = () => {
      // Aguarda resposta inicial de todas as consultas ativas para evitar salto visual
      if (!ownLoaded || !assignedLoaded) {
        return;
      }

      const map = new Map<string, SaleRecord>();
      [...ownSales, ...assignedSales].forEach((s) => map.set(s.id, s));
      const list = [...map.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
      setAllSales(list);
      setLoading(false);

      // Se o ledger estiver vazio e ainda não tiver feito sync, sincroniza pedidos existentes
      if (shouldAutoBackfillLedger(list.length, hasAutoSyncedRef.current, autoBackfillEnabled)) {
        hasAutoSyncedRef.current = true;
        firebaseLedgerService.syncExistingOrdersToLedger().catch((err) => {
          console.warn('Erro ao sincronizar pedidos existentes com o ledger:', err);
        });
      }
    };

    const unsubscribers = [
      onSnapshot(
        baseQuery,
        (snapshot) => {
          ownSales = mapSnapshot(snapshot);
          ownLoaded = true;
          publish();
        },
        (err) => {
          setError('Não foi possível carregar o histórico financeiro.');
          console.error('useSalesLedger: erro ao escutar vendas:', err);
          ownLoaded = true;
          setLoading(false);
        }
      ),
    ];

    if (isEmployee) {
      const assignedQuery = startDate && endDate
        ? getSalesLedgerDateRangeQuery(user.uid, 'assigned', startDate, endDate)
        : getSalesLedgerQuery(user.uid, 'assigned');

      unsubscribers.push(
        onSnapshot(
          assignedQuery,
          (snapshot) => {
            assignedSales = mapSnapshot(snapshot);
            assignedLoaded = true;
            publish();
          },
          (err) => {
            setError('Não foi possível carregar o histórico financeiro atribuído.');
            console.error('useSalesLedger: erro nas vendas atribuídas:', err);
            assignedLoaded = true;
            setLoading(false);
          }
        )
      );
    }

    return () => unsubscribers.forEach((u) => u());
  }, [user, userProfile?.role, options?.dateRange?.start, options?.dateRange?.end, options?.autoBackfill]);

  // Filtro de equipe (multi-usuário)
  const teamFilteredSales = useMemo(() => {
    const filterIds = options?.teamUserIds;
    if (!filterIds || filterIds.length === 0 || filterIds.includes('all')) {
      return allSales;
    }

    return allSales.filter((sale) => {
      if (filterIds.includes('unassigned') && !sale.assignedTo) return true;
      if (sale.assignedTo && filterIds.includes(sale.assignedTo)) return true;
      if (sale.userId && filterIds.includes(sale.userId)) return true;
      return false;
    });
  }, [allSales, options?.teamUserIds]);

  // Intervalo de datas para o período atual
  const dateRange = useMemo(
    () => getLedgerDateRange(period, { start: customStart, end: customEnd }),
    [period, customStart, customEnd]
  );

  // Vendas filtradas por período e equipe
  const salesInPeriod = useMemo(() => {
    return teamFilteredSales.filter((sale) => {
      if (isSaleFinanciallyVoided(sale)) return false;
      const d = new Date(sale.date);
      return d >= dateRange.start && d <= dateRange.end;
    });
  }, [teamFilteredSales, dateRange]);

  // Vendas válidas: DESCARTA pedidos cancelados!
  const validSales = useMemo(() => {
    return salesInPeriod.filter((s) => s.status !== 'cancelled');
  }, [salesInPeriod]);

  // Métricas calculadas para o período (permutas não afetam indicadores monetários nem ticket médio)
  const stats = useMemo(() => {
    const monetarySales = validSales.filter(isMonetarySale);
    const exchangeSales = validSales.filter((s) => s.isExchange === true);
    const totalCount = monetarySales.length;
    const completedSales = monetarySales.filter((s) => s.status === 'completed');

    // Faturamento realizado (pedidos monetários concluídos)
    const completedRevenue = completedSales.reduce((sum, s) => sum + (s.amount || 0), 0);

    // Total de vendas monetárias válidas (inclui andamento e concluídos)
    const totalValidAmount = monetarySales.reduce((sum, s) => sum + (s.amount || 0), 0);

    // Total efetivamente recebido/pago (somente vendas monetárias)
    const totalPaid = monetarySales.reduce((sum, s) => sum + calculatePaymentBalance(
      s.amount,
      s.paidAmount,
      s.paymentStatus,
    ).paidAmount, 0);

    // Ticket Médio monetário no período
    const averageTicket = totalCount > 0 ? totalValidAmount / totalCount : 0;
    const completedAverageTicket = completedSales.length > 0 ? completedRevenue / completedSales.length : 0;

    // Métricas de cancelados (descartados)
    const cancelledSales = salesInPeriod.filter((s) => s.status === 'cancelled' && s.isExchange !== true);
    const cancelledCount = cancelledSales.length;
    const cancelledAmount = cancelledSales.reduce((sum, s) => sum + (s.amount || 0), 0);

    return {
      totalSalesCount: totalCount,
      completedCount: completedSales.length,
      completedRevenue,
      totalValidAmount,
      totalPaid,
      averageTicket,
      completedAverageTicket,
      cancelledCount,
      cancelledAmount,
      exchangeCount: exchangeSales.length,
    };
  }, [validSales, salesInPeriod]);

  // Métricas históricas globais (somente vendas monetárias válidas)
  const allTimeStats = useMemo(() => {
    const validAllTime = teamFilteredSales.filter(isMonetarySale);
    const totalAllTimeRevenue = validAllTime
      .filter((s) => s.status === 'completed')
      .reduce((sum, s) => sum + (s.amount || 0), 0);
    const totalAllTimeAmount = validAllTime.reduce((sum, s) => sum + (s.amount || 0), 0);
    const totalAllTimeCount = validAllTime.length;
    const allTimeAverageTicket = totalAllTimeCount > 0 ? totalAllTimeAmount / totalAllTimeCount : 0;

    return {
      totalAllTimeRevenue,
      totalAllTimeAmount,
      totalAllTimeCount,
      allTimeAverageTicket,
    };
  }, [teamFilteredSales]);

  const setCustomDateRange = useCallback((start: string, end: string) => {
    setCustomStart(start);
    setCustomEnd(end);
    setPeriod('custom');
  }, []);

  return {
    allSales,
    teamFilteredSales,
    sales: teamFilteredSales,
    salesInPeriod,
    validSales,
    period,
    setPeriod,
    customStart,
    customEnd,
    setCustomDateRange,
    dateRange,
    stats,
    allTimeStats,
    loading,
    error,
  };
}
