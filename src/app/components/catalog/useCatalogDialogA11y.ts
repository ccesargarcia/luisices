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

interface DialogStackEntry {
  id: symbol;
  getContainer: () => HTMLElement | null;
}

interface SavedScrollStyles {
  bodyOverflow: string;
  htmlOverflow: string;
  bodyPaddingRight: string;
}

const escapeStack: EscapeStackEntry[] = [];
const dialogStack: DialogStackEntry[] = [];
const activeScrollLocks = new Set<symbol>();
let savedScrollStyles: SavedScrollStyles | null = null;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementVisible(el: HTMLElement): boolean {
  let current: HTMLElement | null = el;
  while (current) {
    if (current.hidden) return false;
    if (current.getAttribute('aria-hidden') === 'true') return false;
    if (current.hasAttribute('inert')) return false;
    const style = window.getComputedStyle(current);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    current = current.parentElement;
  }
  return true;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled')) return false;
    if (el.tabIndex < 0) return false;
    if (typeof el.matches === 'function') {
      try {
        if (el.matches(':disabled')) return false;
      } catch {
        // Ignora caso o ambiente não suporte o seletor :disabled no elemento.
      }
    }
    return isElementVisible(el);
  });
}

function lockScroll() {
  if (savedScrollStyles !== null) return;
  const body = document.body;
  const html = document.documentElement;

  savedScrollStyles = {
    bodyOverflow: body.style.overflow,
    htmlOverflow: html.style.overflow,
    bodyPaddingRight: body.style.paddingRight,
  };

  // Em jsdom clientWidth pode ser 0 mesmo com innerWidth > 0; só compensa quando clientWidth > 0.
  const scrollbarWidth = html.clientWidth > 0 ? window.innerWidth - html.clientWidth : 0;
  if (scrollbarWidth > 0) {
    const currentPaddingRight = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
    body.style.paddingRight = `${currentPaddingRight + scrollbarWidth}px`;
  }

  body.style.overflow = 'hidden';
  html.style.overflow = 'hidden';
}

function unlockScroll() {
  if (savedScrollStyles === null) return;
  const body = document.body;
  const html = document.documentElement;

  body.style.overflow = savedScrollStyles.bodyOverflow;
  html.style.overflow = savedScrollStyles.htmlOverflow;
  body.style.paddingRight = savedScrollStyles.bodyPaddingRight;
  savedScrollStyles = null;
}

/**
 * Gerenciador único de scroll-lock compartilhado entre o efeito de janela de suspense
 * do `PublicCatalog` e o `useCatalogDialogA11y`:
 * - Salva os estilos originais e aplica o lock/compensação apenas na primeira aquisição (0 -> 1);
 * - Restaura os estilos originais somente quando o último dono libera (1 -> 0),
 *   independente da ordem de cleanup pai/filho;
 * - Retorna uma função de liberação idempotente.
 */
export function acquireCatalogScrollLock(): () => void {
  if (typeof document === 'undefined') return () => {};

  const token = Symbol('catalog-scroll-lock');
  if (activeScrollLocks.size === 0) {
    lockScroll();
  }
  activeScrollLocks.add(token);

  return () => {
    if (!activeScrollLocks.delete(token)) return;
    if (activeScrollLocks.size === 0) {
      unlockScroll();
    }
  };
}

function handleGlobalTabKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  const top = dialogStack[dialogStack.length - 1];
  if (!top) return;

  const container = top.getContainer();
  if (!container) return;

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  // Não interfere quando o foco está dentro de outro modal/alertdialog externo aberto por cima
  // (ex.: AlertDialog do Radix no CatalogCartDrawer). Se o foco estiver em um diálogo inferior
  // da própria pilha LIFO, o diálogo do topo puxa o foco de volta.
  if (active && !container.contains(active)) {
    const otherModal = active.closest('[role="dialog"], [role="alertdialog"]');
    if (otherModal && otherModal !== container) {
      const isLowerStackedDialog = dialogStack.some(
        (entry) => entry !== top && entry.getContainer() === otherModal,
      );
      if (!isLowerStackedDialog) {
        return;
      }
    }
  }

  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    event.preventDefault();
    container.focus({ preventScroll: true });
    return;
  }

  const first = focusables[0];
  const last = focusables[focusables.length - 1];

  if (!active || !container.contains(active) || active === container) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
    return;
  }

  if (event.shiftKey) {
    if (active === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    }
  } else if (active === last) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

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
 * - Prende Tab/Shift+Tab dentro do diálogo do topo (pilha LIFO);
 * - Trava a rolagem da página enquanto houver diálogo aberto e restaura ao fechar o último;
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

    const releaseScrollLock = acquireCatalogScrollLock();
    const entry: DialogStackEntry = {
      id: Symbol('catalog-dialog-stack'),
      getContainer: () => dialogRef.current,
    };

    if (dialogStack.length === 0) {
      document.addEventListener('keydown', handleGlobalTabKeyDown);
    }
    dialogStack.push(entry);

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const container = dialogRef.current;
    if (container && !container.contains(document.activeElement)) {
      const focusable = getFocusableElements(container)[0];
      (focusable ?? container).focus({ preventScroll: true });
    }

    return () => {
      const index = dialogStack.findIndex((item) => item.id === entry.id);
      if (index !== -1) {
        dialogStack.splice(index, 1);
      }
      if (dialogStack.length === 0) {
        document.removeEventListener('keydown', handleGlobalTabKeyDown);
      }
      releaseScrollLock();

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
