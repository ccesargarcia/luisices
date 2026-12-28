// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { GalleryItem } from '../../src/app/types';

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'u1', email: 'test@example.com' },
    isAdmin: true,
    hasPermission: () => true,
  }),
}));

vi.mock('../../src/services/firebaseGalleryService', () => ({
  firebaseGalleryService: {
    enrichItemWithAi: vi.fn(),
  },
}));

vi.mock('../../src/app/components/gallery/GalleryImage', () => ({
  GalleryImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ''} />,
}));

import { GalleryLightbox } from '../../src/app/components/gallery/GalleryLightbox';

const SAMPLE_ITEMS: GalleryItem[] = [
  {
    id: 'img-1',
    title: 'Caderneta Teste',
    imageUrl: 'gallery/u1/img-1.jpg',
    createdAt: '2026-01-01T12:00:00.000Z',
    tags: [],
  } as GalleryItem,
];

describe('Esc em camadas — GalleryLightbox + AlertDialog REAL do Radix', () => {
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

  it('com AlertDialog de exclusão aberto sobre o Lightbox, um Escape fecha somente a confirmação (onClose 0x)', async () => {
    const onClose = vi.fn();
    const onDelete = vi.fn();

    await mount(
      <GalleryLightbox
        items={SAMPLE_ITEMS}
        initialIndex={0}
        onClose={onClose}
        onDelete={onDelete}
      />,
    );

    // Abre a confirmação real de exclusão no Lightbox
    const deleteBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Excluir arte"]',
    ) ?? Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.getAttribute('title')?.toLowerCase().includes('excluir') ||
      b.getAttribute('aria-label')?.toLowerCase().includes('excluir') ||
      b.getAttribute('title')?.toLowerCase().includes('remover'),
    );
    expect(deleteBtn).toBeTruthy();

    await act(async () => {
      deleteBtn!.click();
    });

    const alertDialog = document.body.querySelector('[role="alertdialog"]');
    expect(alertDialog).not.toBeNull();
    expect(alertDialog!.textContent).toContain('Remover arte da galeria?');

    // Dispara UM único Escape dentro do AlertDialog
    const target =
      document.activeElement instanceof HTMLElement ? document.activeElement : alertDialog!;
    await act(async () => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });

    // Só a confirmação fecha; o Lightbox permanece aberto (onClose 0x)
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(0);

    // Segundo Escape fecha o Lightbox normalmente
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('com apenas o GalleryLightbox aberto, um Escape fecha o lightbox normalmente', async () => {
    const onClose = vi.fn();

    await mount(
      <GalleryLightbox
        items={SAMPLE_ITEMS}
        initialIndex={0}
        onClose={onClose}
        onDelete={vi.fn()}
      />,
    );

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();

    const target =
      document.activeElement instanceof HTMLElement ? document.activeElement : dialog!;
    await act(async () => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
