import { useEffect, useRef } from 'react';

interface UseCatalogDialogA11yOptions {
  open: boolean;
  onClose: () => void;
  /** Permite bloquear Escape quando há diálogo interno aberto ou ação em voo. */
  escapeEnabled?: boolean;
}

/**
 * Acessibilidade compartilhada para os modais/drawers customizados do catálogo público:
 * - Move foco para o diálogo ao abrir e restaura ao fechar;
 * - Fecha com Escape apenas quando `escapeEnabled` for verdadeiro (por padrão, igual a `open`).
 */
export function useCatalogDialogA11y({
  open,
  onClose,
  escapeEnabled = open,
}: UseCatalogDialogA11yOptions) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const container = dialogRef.current;
    if (container && !container.contains(document.activeElement)) {
      const focusable = container.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (focusable ?? container).focus({ preventScroll: true });
    }

    return () => {
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous && document.contains(previous)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || !escapeEnabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, escapeEnabled]);

  return dialogRef;
}
