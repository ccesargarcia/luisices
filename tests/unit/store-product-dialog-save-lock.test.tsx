/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createStoreProduct: vi.fn(),
  updateStoreProduct: vi.fn(),
  prepareStoreProductPhoto: vi.fn(),
  enrichStoreProductWithAi: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => ({ userProfile: null }) }));
vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: {
    createStoreProduct: mocks.createStoreProduct,
    updateStoreProduct: mocks.updateStoreProduct,
    enrichStoreProductWithAi: mocks.enrichStoreProductWithAi,
  },
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: { prepareStoreProductPhoto: mocks.prepareStoreProductPhoto },
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));

import { StoreProductDialog } from '../../src/app/components/store/StoreProductDialog';

function ControlledStoreProductDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [open, setOpen] = React.useState(true);
  return (
    <StoreProductDialog
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
        setOpen(nextOpen);
      }}
      existingCategories={['Papelaria']}
    />
  );
}

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver = (globalThis as any).ResizeObserver ?? class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
(globalThis as any).PointerEvent = (globalThis as any).PointerEvent ?? class extends MouseEvent {
  pointerId = 1;
  pointerType = 'mouse';
};

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<div id="root"></div>';
  container = document.getElementById('root')!;
});

afterEach(() => {
  // Replace state first so unmounting the modal cannot schedule a delayed Back
  // that would be consumed by the next test's popstate listener.
  window.history.replaceState(null, '', '/');
  act(() => root?.unmount());
  root = undefined;
});

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function click(element: Element) {
  act(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
}

describe('StoreProductDialog — salvamento protegido contra corrida', () => {
  it('ignora segundo clique e impede fechar antes da resposta do save', async () => {
    let finishSave!: () => void;
    mocks.createStoreProduct.mockImplementation(() => new Promise((resolve) => {
      finishSave = () => resolve({ id: 'created-product', galleryRevision: 0, images: [] });
    }));
    const onOpenChange = vi.fn();
    root = createRoot(container);
    act(() => root!.render(
      <StoreProductDialog open onOpenChange={onOpenChange} existingCategories={['Papelaria']} />,
    ));

    await setInputValue(document.getElementById('sp-name') as HTMLInputElement, 'Caderno personalizado');
    await setInputValue(document.getElementById('sp-price') as HTMLInputElement, '45,00');
    const saveButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('Publicar na Vitrine'))!;
    act(() => {
      saveButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      saveButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(mocks.createStoreProduct).toHaveBeenCalledTimes(1);
    expect(document.querySelector('fieldset')?.disabled).toBe(true);
    expect((document.getElementById('sp-name') as HTMLInputElement).matches(':disabled')).toBe(true);
    expect((document.getElementById('sp-price') as HTMLInputElement).matches(':disabled')).toBe(true);

    await act(async () => {
      document.querySelector('[role="dialog"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    await act(async () => finishSave());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('mantém a entrada de histórico ao pressionar Voltar durante o salvamento', async () => {
    let finishSave!: () => void;
    mocks.createStoreProduct.mockImplementation(() => new Promise((resolve) => {
      finishSave = () => resolve({ id: 'created-product', galleryRevision: 0, images: [] });
    }));
    const onOpenChange = vi.fn();
    const underlyingState = { routeState: 'products' };
    window.history.replaceState(underlyingState, '', window.location.href);
    const programmaticBack = vi.spyOn(window.history, 'back').mockImplementation(() => {
      window.history.replaceState(underlyingState, '', window.location.href);
      window.dispatchEvent(new PopStateEvent('popstate', { state: underlyingState }));
    });
    root = createRoot(container);
    act(() => root!.render(
      <ControlledStoreProductDialog onOpenChange={onOpenChange} />,
    ));

    await setInputValue(document.getElementById('sp-name') as HTMLInputElement, 'Caderno personalizado');
    await setInputValue(document.getElementById('sp-price') as HTMLInputElement, '45,00');
    const saveButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes('Publicar na Vitrine'))!;
    click(saveButton);
    expect(mocks.createStoreProduct).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    expect(window.history.state).toMatchObject({ routeState: 'products', __modalId: expect.any(String) });

    await act(async () => {
      window.history.replaceState(underlyingState, '', window.location.href);
      window.dispatchEvent(new PopStateEvent('popstate', { state: underlyingState }));
    });

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(window.history.state).toMatchObject({ routeState: 'products', __modalId: expect.any(String) });

    await act(async () => {
      window.history.replaceState(underlyingState, '', window.location.href);
      window.dispatchEvent(new PopStateEvent('popstate', { state: underlyingState }));
    });

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(window.history.state).toMatchObject({ routeState: 'products', __modalId: expect.any(String) });

    await act(async () => finishSave());
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(programmaticBack).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual(underlyingState);

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: underlyingState }));
    });
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual(underlyingState);
    programmaticBack.mockRestore();
  });
});
