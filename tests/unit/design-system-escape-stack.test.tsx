// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useCatalogDialogA11y } from '../../src/app/components/catalog/useCatalogDialogA11y';

function DialogHarness({
  label,
  onClose,
}: {
  label: string;
  onClose: () => void;
}) {
  const ref = useCatalogDialogA11y({ open: true, onClose });
  return (
    <div ref={ref} role="dialog" aria-label={label} tabIndex={-1}>
      <button type="button">{label}</button>
    </div>
  );
}

function StackedDialogsHarness({
  onCloseCart,
  onCloseSuccess,
}: {
  onCloseCart: () => void;
  onCloseSuccess: () => void;
}) {
  const [showSuccess, setShowSuccess] = useState(true);
  return (
    <>
      <DialogHarness label="Carrinho" onClose={onCloseCart} />
      {showSuccess && (
        <DialogHarness
          label="Sucesso"
          onClose={() => {
            onCloseSuccess();
            setShowSuccess(false);
          }}
        />
      )}
    </>
  );
}

describe('Design System — Rodada 8 (Codex P2): Escape fecha apenas o diálogo do topo', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
  });

  it('com carrinho montado sob o modal de sucesso, um Escape fecha somente o topo e impede propagação para window', async () => {
    const onCloseCart = vi.fn();
    const onCloseSuccess = vi.fn();
    const windowKeydownSpy = vi.fn();

    window.addEventListener('keydown', windowKeydownSpy);
    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);

      await act(async () => {
        root!.render(
          <StackedDialogsHarness
            onCloseCart={onCloseCart}
            onCloseSuccess={onCloseSuccess}
          />,
        );
      });

      // Primeiro Escape: fecha SOMENTE o modal de sucesso (topo)
      await act(async () => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });

      expect(onCloseSuccess).toHaveBeenCalledTimes(1);
      expect(onCloseCart).toHaveBeenCalledTimes(0);
      expect(windowKeydownSpy).toHaveBeenCalledTimes(0);

      // Segundo Escape: agora o carrinho é o topo e fecha normalmente
      await act(async () => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });

      expect(onCloseCart).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', windowKeydownSpy);
    }
  });
});
