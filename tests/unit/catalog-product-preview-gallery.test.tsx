// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../src/app/components/FormattedDescription', () => ({ FormattedDescription: () => <div /> }));
vi.mock('../../src/app/utils/productSharing', () => ({
  buildProductStoreUrl: () => 'https://luisices.com.br/loja/produto',
  buildWhatsAppProductShareUrl: () => 'https://wa.me/5511999999999',
}));
vi.mock('../../src/app/utils/whatsapp', () => ({
  normalizePhoneForWhatsApp: () => '5511999999999',
  generateProductInquiryWhatsAppMessage: () => 'Tenho interesse',
}));
vi.mock('../../src/app/components/ui/responsive-dialog', () => ({
  ResponsiveDialog: ({ children }: any) => <div>{children}</div>,
  ResponsiveDialogClose: ({ children }: any) => children,
  ResponsiveDialogContent: ({ children, ...props }: any) => <section {...props}>{children}</section>,
}));

import { CatalogProductPreviewModal } from '../../src/app/components/catalog/CatalogProductPreviewModal';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
});

function render(product: any) {
  act(() => root!.render(
    <CatalogProductPreviewModal
      product={product}
      onClose={vi.fn()}
      previewCustomName=""
      setPreviewCustomName={vi.fn()}
      businessInfo={{ name: 'Ateliê' }}
      enableOnlineOrders
      buttonStyle={{}}
      onAddToCart={vi.fn()}
    />,
  ));
}

const product = {
  id: 'product-1', name: 'Caderno floral', category: 'Papelaria', price: 32,
  description: 'Feito à mão', leadTimeDays: 5, imageUrl: 'https://cdn.example/cover.webp',
  images: [
    { id: 'cover', url: 'https://cdn.example/cover.webp' },
    { id: 'detail', url: 'https://cdn.example/detail.webp' },
  ],
};

describe('carrossel da prévia de produto', () => {
  it('navega por botão e teclado, mantendo contador e texto alternativo', () => {
    render(product);
    expect(container!.querySelector('[aria-roledescription="carrossel"]')).toBeTruthy();
    expect(container!.textContent).toContain('1 de 2');
    expect(container!.querySelector('img')?.getAttribute('alt')).toBe('Caderno floral, foto 1 de 2');

    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Ver próxima foto"]')!.click());
    expect(container!.textContent).toContain('2 de 2');
    expect(container!.querySelector('img')?.getAttribute('src')).toBe('https://cdn.example/detail.webp');

    const region = container!.querySelector<HTMLElement>('[aria-roledescription="carrossel"]')!;
    act(() => region.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(container!.textContent).toContain('1 de 2');
  });

  it('mantém a posição e mostra estado acessível quando a imagem falha', () => {
    render(product);
    const image = container!.querySelector('img')!;
    act(() => image.dispatchEvent(new Event('error', { bubbles: false })));

    expect(container!.textContent).toContain('1 de 2');
    expect(container!.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Não foi possível carregar a foto 1 de 2');
    expect(container!.querySelector('img')).toBeNull();
    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Ver próxima foto"]')!.click());
    expect(container!.querySelector('img')?.getAttribute('src')).toBe('https://cdn.example/detail.webp');
  });

  it('preserva swipe horizontal sobre a foto sem abrir o lightbox e permite clique curto para ampliar', () => {
    render(product);
    const expandButton = container!.querySelector<HTMLButtonElement>('[aria-label="Ampliar foto 1 de 2 de Caderno floral"]')!;
    expect(expandButton).toBeTruthy();

    const makeTouchEvent = (type: string, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: [{ clientX, clientY }] });
      Object.defineProperty(event, 'changedTouches', { value: [{ clientX, clientY }] });
      return event;
    };

    // Swipe para a esquerda sobre a foto: navega para foto 2 e suprime o clique residual
    act(() => {
      expandButton.dispatchEvent(makeTouchEvent('touchstart', 220, 120));
      expandButton.dispatchEvent(makeTouchEvent('touchend', 120, 120));
      expandButton.click();
    });
    expect(container!.textContent).toContain('2 de 2');
    expect(document.body.querySelector('[aria-label="Fechar visualização"]')).toBeNull();

    // Seta esquerda com foco no botão de ampliação volta para foto 1
    const expandButton2 = container!.querySelector<HTMLButtonElement>('[aria-label="Ampliar foto 2 de 2 de Caderno floral"]')!;
    act(() => {
      expandButton2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container!.textContent).toContain('1 de 2');

    // Clique curto (sem swipe) abre o lightbox
    const expandButton1 = container!.querySelector<HTMLButtonElement>('[aria-label="Ampliar foto 1 de 2 de Caderno floral"]')!;
    act(() => {
      expandButton1.click();
    });
    expect(document.body.querySelector('[aria-label="Fechar visualização"]')).toBeTruthy();
  });
});
