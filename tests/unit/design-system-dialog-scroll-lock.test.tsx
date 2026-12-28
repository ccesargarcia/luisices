// @vitest-environment jsdom
import React, { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  acquireCatalogScrollLock,
  useCatalogDialogA11y,
} from '../../src/app/components/catalog/useCatalogDialogA11y';

function DialogChild({ onClose = () => {} }: { onClose?: () => void }) {
  const ref = useCatalogDialogA11y({ open: true, onClose });
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-label="Diálogo lazy" tabIndex={-1}>
      <button type="button">Fechar</button>
    </div>
  );
}

describe('PR #445 rodada 2 — scroll-lock coordenado (PublicCatalog + useCatalogDialogA11y)', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    document.body.style.paddingRight = '';
  });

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
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    document.body.style.paddingRight = '';
  });

  async function mount(node: React.ReactNode) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(node);
    });
  }

  it('montagem atrasada do diálogo seguida de desmontagem do catálogo (cleanup pai → filho) restaura o overflow original', async () => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overflow = 'scroll';
    document.body.style.paddingRight = '6px';

    function CatalogWithLazyDialog() {
      const [modalOpen] = useState(true);
      const [dialogMounted, setDialogMounted] = useState(false);

      // Efeito do PublicCatalog: trava o scroll ANTES do import lazy resolver
      useEffect(() => {
        if (!modalOpen) return;
        return acquireCatalogScrollLock();
      }, [modalOpen]);

      return (
        <div>
          <button
            type="button"
            data-testid="resolve-lazy"
            onClick={() => setDialogMounted(true)}
          >
            Resolver lazy
          </button>
          {dialogMounted && <DialogChild />}
        </div>
      );
    }

    await mount(<CatalogWithLazyDialog />);

    // Durante a janela de suspense (antes do filho montar), o scroll já está travado
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Import lazy resolve e o filho com useCatalogDialogA11y monta
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="resolve-lazy"]')!.click();
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Usuário navega para fora com o diálogo aberto: React desmonta pai → filho
    await act(async () => {
      root!.unmount();
      root = null;
    });

    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overflow).toBe('scroll');
    expect(document.body.style.paddingRight).toBe('6px');
  });

  it('ordem inversa (filho fecha/desmonta antes do pai): restauração só acontece quando o pai também libera', async () => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overflow = 'visible';

    function CatalogClosingChildFirst() {
      const [modalOpen, setModalOpen] = useState(true);
      const [dialogMounted, setDialogMounted] = useState(true);

      useEffect(() => {
        if (!modalOpen) return;
        return acquireCatalogScrollLock();
      }, [modalOpen]);

      return (
        <div>
          <button
            type="button"
            data-testid="unmount-child"
            onClick={() => setDialogMounted(false)}
          >
            Desmontar filho
          </button>
          <button
            type="button"
            data-testid="close-parent"
            onClick={() => setModalOpen(false)}
          >
            Liberar pai
          </button>
          {dialogMounted && <DialogChild />}
        </div>
      );
    }

    await mount(<CatalogClosingChildFirst />);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Filho desmonta primeiro -> pai ainda detém lock -> permanece travado
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="unmount-child"]')!.click();
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Pai libera por último -> restaura valores originais
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="close-parent"]')!.click();
    });
    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overflow).toBe('visible');
  });

  it('release do gerenciador é idempotente e não libera lock de outro dono', () => {
    document.body.style.overflow = 'auto';

    const releaseParent = acquireCatalogScrollLock();
    const releaseChild = acquireCatalogScrollLock();

    expect(document.body.style.overflow).toBe('hidden');

    // Chamar releaseChild duas vezes não deve liberar releaseParent
    releaseChild();
    releaseChild();
    expect(document.body.style.overflow).toBe('hidden');

    releaseParent();
    expect(document.body.style.overflow).toBe('auto');
  });

  it('PublicCatalog.tsx coordena o scroll-lock via acquireCatalogScrollLock e não escreve diretamente em body.style.overflow', () => {
    const publicCatalogPath = resolve(
      process.cwd(),
      'src/app/pages/PublicCatalog.tsx',
    );
    const source = readFileSync(publicCatalogPath, 'utf8');
    expect(source).toContain('acquireCatalogScrollLock');
    expect(source).not.toMatch(/document\.body\.style\.overflow\s*=/);
  });
});
