import { useEffect, useRef } from 'react';

interface UseCatalogDialogA11yOptions {
  open: boolean;
  onClose: () => void;
  /** Permite bloquear Escape quando há diálogo interno aberto ou ação em voo. */
  escapeEnabled?: boolean;
}

interface EscapeStackEntry {
  id: symbol;
  onClose: () => void;
}

const escapeStack: EscapeStackEntry[] = [];

function handleGlobalEscapeKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;
  event.preventDefault();
  event.stopPropagation();
  top.onClose();
}

/**
 * Acessibilidade compartilhada para os modais/drawers customizados do catálogo público:
 * - Move foco para o diálogo ao abrir e restaura ao fechar;
 * - Coordena Escape por uma pilha LIFO única para fechar somente o diálogo do topo
 *   e impedir propagação para listeners de window.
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

    const entry: EscapeStackEntry = {
      id: Symbol('catalog-dialog-escape'),
      onClose: () => onCloseRef.current(),
    };

    if (escapeStack.length === 0) {
      document.addEventListener('keydown', handleGlobalEscapeKeyDown);
    }
    escapeStack.push(entry);

    return () => {
      const index = escapeStack.findIndex((item) => item.id === entry.id);
      if (index !== -1) {
        escapeStack.splice(index, 1);
      }
      if (escapeStack.length === 0) {
        document.removeEventListener('keydown', handleGlobalEscapeKeyDown);
      }
    };
  }, [open, escapeEnabled]);

  return dialogRef;
}
