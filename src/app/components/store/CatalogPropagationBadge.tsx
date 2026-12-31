import { AlertTriangle, CheckCircle2, Clock, Loader2, RefreshCw } from 'lucide-react';
import { cn } from '../ui/utils';
import {
  formatPropagationElapsed,
  type PropagationEntry,
} from '../../utils/catalogPropagationController';

export interface CatalogPropagationBadgeProps {
  entry: PropagationEntry;
  onRetry?: (key: string) => void;
  className?: string;
}

/**
 * Visible propagation status badge for admin product updates.
 * Always displays icon + text (never color alone) using design system tokens.
 */
export function CatalogPropagationBadge({
  entry,
  onRetry,
  className,
}: CatalogPropagationBadgeProps) {
  const prefix = entry.kind === 'bulk' && typeof entry.count === 'number'
    ? `${entry.count} ${entry.count === 1 ? 'produto' : 'produtos'} · `
    : '';

  if (entry.status === 'propagating') {
    return (
      <span
        role="status"
        aria-live="polite"
        data-propagation-status="propagating"
        className={cn(
          'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold leading-tight min-w-0 max-w-full',
          'bg-muted text-muted-foreground border-border',
          className,
        )}
      >
        <Loader2 className="size-3 animate-spin shrink-0" aria-hidden="true" />
        <span className="break-words">{prefix}propagando…</span>
      </span>
    );
  }

  if (entry.status === 'slow') {
    return (
      <span
        role="status"
        aria-live="polite"
        data-propagation-status="slow"
        className={cn(
          'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold leading-tight min-w-0 max-w-full',
          'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
          className,
        )}
      >
        <Clock className="size-3 shrink-0" aria-hidden="true" />
        <span className="break-words">{prefix}ainda propagando — pode levar até 30s</span>
      </span>
    );
  }

  if (entry.status === 'confirmed') {
    return (
      <span
        role="status"
        aria-live="polite"
        data-propagation-status="confirmed"
        className={cn(
          'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold leading-tight min-w-0 max-w-full',
          'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
          className,
        )}
      >
        <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
        <span className="break-words tabular-nums">
          {prefix}na loja em {formatPropagationElapsed(entry.elapsedMs)}
        </span>
      </span>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      data-propagation-status="unconfirmed"
      className={cn(
        'inline-flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-semibold leading-tight min-w-0 max-w-full',
        'bg-destructive/10 text-destructive border-destructive/30',
        className,
      )}
    >
      <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
      <span className="break-words">{prefix}não confirmou</span>
      {onRetry && entry.expectedVersion !== null && (
        <button
          type="button"
          disabled={entry.retrying}
          onClick={(e) => {
            e.stopPropagation();
            onRetry(entry.key);
          }}
          className="inline-flex items-center gap-1 underline underline-offset-2 font-bold cursor-pointer hover:opacity-80 disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
        >
          <RefreshCw
            className={cn('size-3 shrink-0', entry.retrying && 'animate-spin')}
            aria-hidden="true"
          />
          <span>verificar de novo</span>
        </button>
      )}
    </span>
  );
}
