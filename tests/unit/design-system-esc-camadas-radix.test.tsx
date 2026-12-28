// @vitest-environment jsdom
import React, { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CatalogCartDrawer } from '../../src/app/components/catalog/CatalogCartDrawer';
import type { CartItem } from '../../src/app/pages/PublicCatalog';

const SAMPLE_CART: CartItem[] = [
  {
    id: 'item-1',
    quantity: 1,
    customName: 'Ana',
    product: {
      id: 'prod-1',
      name: 'Caderneta Floral',
      price: 59.9,
      imageUrl: 'https://example.com/item.jpg',
      category: 'Cadernetas',
      description: 'Desc',
      isCustomizable: true,
      leadTimeDays: 5,
    } as CartItem['product'],
  },
];

describe('Esc em camadas — CatalogCartDrawer + AlertDialog REAL do Radix', () => {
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

  it('com sacola aberta e AlertDialog "Limpar toda a sacola?" do Radix por cima, um Escape fecha somente o AlertDialog e NÃO propaga Escape não-prevenido para o window', async () => {
    const onCloseCart = vi.fn();
    const unpreventedWindowEscapes: KeyboardEvent[] = [];

    // Reproduz literalmente o listener legado de window em PublicCatalog.tsx:930-948
    // (sem checar defaultPrevented): se o Escape não for parado antes de chegar no window,
    // UM único Escape fecha as DUAS camadas (AlertDialog + sacola).
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        unpreventedWindowEscapes.push(e);
        onCloseCart();
      }
    };

    window.addEventListener('keydown', handleWindowKeyDown);
    try {
      function Harness() {
        const [isOpen, setIsOpen] = useState(true);
        return (
          <CatalogCartDrawer
            isOpen={isOpen}
            onClose={() => {
              onCloseCart();
              setIsOpen(false);
            }}
            cart={SAMPLE_CART}
            onUpdateQuantity={() => {}}
            onRemoveItem={() => {}}
            onClearCart={() => {}}
            onUpdateCustomName={() => {}}
            customerNotes=""
            onUpdateCustomerNotes={() => {}}
            businessInfo={{}}
            subtotal={59.9}
            submittingOrder={false}
            onSendToWhatsApp={() => {}}
          />
        );
      }

      await mount(<Harness />);

      // Clica no botão real "Limpar sacola" dentro do CatalogCartDrawer
      const clearBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Limpar sacola'),
      );
      expect(clearBtn).toBeTruthy();

      await act(async () => {
        clearBtn!.click();
      });

      // Confirma que o AlertDialog REAL do Radix montou em portal
      const alertDialog = document.body.querySelector('[role="alertdialog"]');
      expect(alertDialog).not.toBeNull();
      expect(alertDialog!.textContent).toContain('Limpar toda a sacola?');

      // Dispara UM único Escape a partir do elemento ativo dentro do AlertDialog
      const target =
        document.activeElement instanceof HTMLElement ? document.activeElement : alertDialog!;
      let escapeEvent!: KeyboardEvent;
      await act(async () => {
        escapeEvent = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(escapeEvent);
      });

      // O AlertDialog deve ter fechado...
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
      // ...e a sacola (CatalogCartDrawer) deve continuar ABERTA!
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
      expect(onCloseCart).toHaveBeenCalledTimes(0);
      expect(unpreventedWindowEscapes).toHaveLength(0);
      expect(escapeEvent.defaultPrevented).toBe(true);

      // Segundo Escape: agora a sacola é a camada do topo e fecha normalmente
      await act(async () => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(onCloseCart).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', handleWindowKeyDown);
    }
  });

  it('PublicCatalog.tsx respeita event.defaultPrevented nos seus listeners de Escape (document e window) e não fecha camadas gerenciadas pelo hook', () => {
    const publicCatalogPath = resolve(process.cwd(), 'src/app/pages/PublicCatalog.tsx');
    const source = readFileSync(publicCatalogPath, 'utf8');

    // Listener de document para dropdown/bottom sheet
    const docEscapeBlock = source.match(
      /function handleKeyDown\(event: KeyboardEvent\)\s*\{[\s\S]{0,220}setIsBottomSheetOpen\(false\);[\s\S]{0,60}\}/,
    );
    expect(docEscapeBlock).not.toBeNull();
    expect(docEscapeBlock![0]).toContain('defaultPrevented');

    // Listener de window no catálogo
    const windowEscapeBlock = source.match(
      /const handleKeyDown = \(e: KeyboardEvent\) => \{[\s\S]{0,420}window\.addEventListener\('keydown', handleKeyDown\);/,
    );
    expect(windowEscapeBlock).not.toBeNull();
    expect(windowEscapeBlock![0]).toContain('defaultPrevented');
    expect(windowEscapeBlock![0]).not.toContain('setIsCartOpen(false)');
  });
});
