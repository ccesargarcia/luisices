/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createStoreProduct: vi.fn(),
  uploadPhoto: vi.fn(),
  prepareStoreProductPhoto: vi.fn(),
  enrichStoreProductWithAi: vi.fn(),
  userProfile: null as null | { role: string },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => ({ userProfile: mocks.userProfile }) }));
vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: {
    createStoreProduct: mocks.createStoreProduct,
    uploadPhoto: mocks.uploadPhoto,
    enrichStoreProductWithAi: mocks.enrichStoreProductWithAi,
  },
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: { prepareStoreProductPhoto: mocks.prepareStoreProductPhoto },
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../src/app/utils/imageOptimizer', () => ({ optimizeImageForAi: vi.fn(async (file: File) => file) }));

import { BulkStoreProductsDialog } from '../../src/app/components/store/BulkStoreProductsDialog';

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
  mocks.userProfile = null;
  vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:test-photo'), revokeObjectURL: vi.fn() });
  mocks.prepareStoreProductPhoto.mockImplementation(async (file: File) => file);
  mocks.createStoreProduct.mockResolvedValue({ id: 'created-product' });
  mocks.uploadPhoto.mockResolvedValue('https://cdn.example/photo.webp');
  document.body.innerHTML = '<div id="root"></div>';
  container = document.getElementById('root')!;
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('BulkStoreProductsDialog — caminhos de entrada de fotos', () => {
  it.each(['seletor de arquivos', 'arrastar e soltar'] as const)('%s cria um rascunho estável e depois envia a foto para a galeria', async (path) => {
    root = createRoot(container);
    act(() => root!.render(
      <BulkStoreProductsDialog open onOpenChange={vi.fn()} existingCategories={['Papelaria']} />,
    ));
    const file = new File(['synthetic-heic'], 'caderno-heic.heic', { type: 'image/heic' });

    if (path === 'seletor de arquivos') {
      const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    } else {
      const body = document.body.querySelector('[data-slot="dialog-body"]')!;
      const drop = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
      await act(async () => body.dispatchEvent(drop));
    }

    const priceInput = document.body.querySelector('input[placeholder="0,00"]') as HTMLInputElement;
    await setInputValue(priceInput, '42,00');
    const publish = Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent?.includes('Publicar (1)'))!;
    await act(async () => {
      publish.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.createStoreProduct).toHaveBeenCalledTimes(1);
    expect(mocks.createStoreProduct).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Caderno Heic', price: 42, category: 'Papelaria' }),
      expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
    );
    expect(mocks.uploadPhoto).toHaveBeenCalledWith('created-product', file);
  });

  it('bloqueia publicar enquanto a análise por IA está em voo e publica os dados analisados depois', async () => {
    mocks.userProfile = { role: 'admin' };
    let resolveAnalysis!: (value: { name: string; category: string; description: string; leadTimeDays: number }) => void;
    mocks.enrichStoreProductWithAi.mockImplementation(() => new Promise((resolve) => {
      resolveAnalysis = resolve;
    }));

    root = createRoot(container);
    act(() => root!.render(
      <BulkStoreProductsDialog open onOpenChange={vi.fn()} existingCategories={['Papelaria']} />,
    ));
    const file = new File(['synthetic-heic'], 'caderno-heic.heic', { type: 'image/heic' });
    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));

    const priceInput = document.body.querySelector('input[placeholder="0,00"]') as HTMLInputElement;
    await setInputValue(priceInput, '42,00');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.enrichStoreProductWithAi).not.toHaveBeenCalled();

    const analyzeBtn = document.body.querySelector<HTMLButtonElement>('button[title="Analisar foto com IA"]')!;
    expect(analyzeBtn).toBeTruthy();
    await act(async () => {
      analyzeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(mocks.enrichStoreProductWithAi).toHaveBeenCalledTimes(1));

    const publish = () => Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Publicar (1)'))!;
    await act(async () => publish().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));

    expect(mocks.createStoreProduct).not.toHaveBeenCalled();

    await act(async () => resolveAnalysis({
      name: 'Caderno identificado pela IA',
      category: 'Cadernos',
      description: 'Descrição analisada',
      leadTimeDays: 7,
    }));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Caderno identificado pela IA'));
    await act(async () => publish().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));

    expect(mocks.createStoreProduct).toHaveBeenCalledTimes(1);
    expect(mocks.createStoreProduct).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Caderno identificado pela IA', description: 'Descrição analisada' }),
      expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
    );
    expect(mocks.uploadPhoto).toHaveBeenCalledWith('created-product', file);
  });
});
