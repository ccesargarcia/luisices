/**
 * AgendaFreshnessIndicator
 *
 * Indicador discreto de frescor da Agenda + botão manual de atualização.
 * Mostra "Atualizado às HH:MM" a partir do timestamp do último snapshot
 * COMPLETO de pedidos do OrdersContext (ou "Atualizando…" antes do
 * primeiro snapshot completo) e um botão de ícone (RefreshCw) que pede a
 * reassunção dos listeners.
 *
 * O estado "atualizando" (spin + disabled) deriva do estado REAL da
 * tentativa de reassunção exposto pelo contexto (`refreshInFlight`): o
 * botão só reabilita quando a tentativa resolve (sucesso, falha ou timeout
 * de 30s da guarda) — nunca por um timer local. Sem a prop (uso isolado em
 * testes), cai para um estado local que só limpa quando um novo snapshot
 * chega.
 */

import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '../ui/utils';
import { formatLastUpdatedLabel } from '../../utils/agendaRefresh';

interface AgendaFreshnessIndicatorProps {
  /** Timestamp (ms) do último snapshot completo de pedidos; null = nenhum até agora. */
  lastSnapshotAt: number | null;
  /** Chamado no clique (force-refresh manual dos listeners de pedidos). */
  onRefresh: () => void;
  /**
   * Estado real da tentativa de reassunção (OrdersContext.ordersRefreshInFlight).
   * Quando informado, manda no estado "atualizando" do botão.
   */
  refreshInFlight?: boolean;
}

export function AgendaFreshnessIndicator({ lastSnapshotAt, onRefresh, refreshInFlight }: AgendaFreshnessIndicatorProps) {
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const isFirstRenderRef = useRef(true);

  // Modo não-controlado: novo snapshot chegou → a atualização terminou.
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    setLocalRefreshing(false);
  }, [lastSnapshotAt]);

  const refreshing = refreshInFlight ?? localRefreshing;

  const handleClick = () => {
    if (refreshing) return;
    if (refreshInFlight === undefined) {
      setLocalRefreshing(true);
    }
    onRefresh();
  };

  return (
    <div className="flex items-center gap-1" aria-live="polite">
      <span className="whitespace-nowrap text-[11px] text-muted-foreground sm:text-xs">
        {formatLastUpdatedLabel(lastSnapshotAt)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Atualizar agenda agora"
        title="Atualizar agenda agora"
        onClick={handleClick}
        disabled={refreshing}
        className="size-8 shrink-0"
      >
        <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
      </Button>
    </div>
  );
}
