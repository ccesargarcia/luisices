// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enrichStoreProductWithAi: vi.fn(),
  prepareStoreProductPhoto: vi.fn(),
  optimizeImageForAi: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  randomCounter: 0,
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ userProfile: { role: 'admin', permissions: {} } }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: {
    createStoreProduct: vi.fn(),
    updateStoreProduct: vi.fn(),
    getStoreProductDraft: vi.fn(),
    getStoreProduct: vi.fn(),
    stageStoreProductGalleryPhoto: vi.fn(),
    commitStoreProductGallery: vi.fn(),
    enrichStoreProductWithAi: mocks.enrichStoreProductWithAi,
  },
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: {
    prepareStoreProductPhoto: mocks.prepareStoreProductPhoto,
  },
}));
vi.mock('../../src/app/utils/imageOptimizer', () => ({
  optimizeImageForAi: mocks.optimizeImageForAi,
}));
vi.mock('../../src/app/utils/random', () => ({
  secureRandomId: () => `id-${++mocks.randomCounter}`,
}));
vi.mock('../../src/app/components/FormattedDescription', () => ({
  FormattedDescription: () => <div />,
}));

import { StoreProductDialog } from '../../src/app/components/store/StoreProductDialog';
import { StoreProductGalleryEditor, type StoreProductGalleryDraftImage } from '../../src/app/components/store/StoreProductGalleryEditor';
import { Dialog, DialogContent, DialogTitle } from '../../src/app/components/ui/dialog';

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
let backSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.randomCounter = 0;
  mocks.prepareStoreProductPhoto.mockImplementation(async (file: File) => file);
  mocks.optimizeImageForAi.mockImplementation(async (file: File) => file);
  mocks.enrichStoreProductWithAi.mockResolvedValue({
    name: 'Produto Sugerido',
    category: 'Papelaria',
    description: 'Descrição gerada',
  });
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
    revokeObjectURL: vi.fn(),
  });
  window.history.replaceState(null, '', '/produtos-lojinha');
  backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container.remove();
  backSpy.mockRestore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function chooseFiles(files: File[]) {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
}

function findButtonByText(text: string) {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.includes(text));
}

describe('StoreProductDialog — pergunta antes de (re)analisar com IA', () => {
  const sampleProduct = {
    id: 'prod-ai-1',
    name: 'Caixa',
    price: 15,
    category: 'Papelaria',
    description: 'Desc',
    leadTimeDays: 5,
    active: true,
    galleryRevision: 1,
    images: [
      { id: 'img-1', url: 'https://cdn.example/1.webp', storagePath: null },
      { id: 'img-2', url: 'https://cdn.example/2.webp', storagePath: null },
    ],
  } as any;

  it('ao incluir várias fotos de uma vez faz UMA pergunta; recusar exibe aviso manual e não chama a IA', async () => {
    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={null} existingCategories={['Papelaria']} />,
      );
    });

    chooseFiles([
      new File(['foto-1'], 'foto-1.webp', { type: 'image/webp' }),
      new File(['foto-2'], 'foto-2.webp', { type: 'image/webp' }),
    ]);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.enrichStoreProductWithAi).not.toHaveBeenCalled();
    expect(document.body.querySelector('#auto-ai-photo')).toBeNull();
    const dialogs = document.body.querySelectorAll('[data-slot="alert-dialog-content"]');
    expect(dialogs).toHaveLength(1);

    const declineBtn = findButtonByText('Não, preencher manualmente')!;
    expect(declineBtn).toBeTruthy();
    await act(async () => { declineBtn.click(); });

    expect(mocks.enrichStoreProductWithAi).not.toHaveBeenCalled();
    expect(mocks.toast.info).toHaveBeenCalledWith('O preenchimento será realizado manualmente.');
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain('O preenchimento será realizado manualmente.');
    expect(document.body.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();
  });

  it('trocar a capa pergunta antes; aceitar chama a IA uma vez; erro exibe motivo e aviso manual', async () => {
    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={sampleProduct} existingCategories={['Papelaria']} />,
      );
    });

    // Botão explícito chama direto, sem perguntar
    const analyzeBtn = findButtonByText('Analisar foto e preencher com IA')!;
    await act(async () => {
      analyzeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();
    expect(mocks.enrichStoreProductWithAi).toHaveBeenCalledTimes(1);

    // Trocar a capa NÃO chama direto — abre pergunta
    const promoteBtn = document.body.querySelector<HTMLButtonElement>('[aria-label="Mover foto 2 para antes e definir como capa"]')!;
    await act(async () => { promoteBtn.click(); });
    expect(mocks.enrichStoreProductWithAi).toHaveBeenCalledTimes(1);
    expect(document.body.querySelectorAll('[data-slot="alert-dialog-content"]')).toHaveLength(1);

    // Aceitar dispara análise para a nova capa (simulando erro deadline-exceeded)
    mocks.enrichStoreProductWithAi.mockRejectedValueOnce(new Error('Tempo limite excedido (deadline-exceeded).'));
    const confirmBtn = findButtonByText('Sim, analisar com IA')!;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.enrichStoreProductWithAi).toHaveBeenCalledTimes(2);
    expect(mocks.enrichStoreProductWithAi).toHaveBeenLastCalledWith(
      expect.objectContaining({ imageUrl: 'https://cdn.example/2.webp' }),
    );
    expect(mocks.toast.error).toHaveBeenCalledWith(
      'Tempo limite excedido (deadline-exceeded). O preenchimento será realizado manualmente.',
    );
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Tempo limite excedido (deadline-exceeded). O preenchimento será realizado manualmente.',
    );

    // Remover a capa NÃO pergunta nem chama IA
    const removeBtn = document.body.querySelector<HTMLButtonElement>('[aria-label="Remover foto 1 e usar a próxima como capa"]')!;
    await act(async () => {
      removeBtn.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();
    expect(mocks.enrichStoreProductWithAi).toHaveBeenCalledTimes(2);
  });

  it('recusar a pergunta de troca de capa não re-pergunta para a mesma capa na sessão', async () => {
    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={sampleProduct} existingCategories={['Papelaria']} />,
      );
    });

    const getPromoteBtn = () => document.body.querySelector<HTMLButtonElement>('[aria-label="Mover foto 2 para antes e definir como capa"]')!;
    await act(async () => { getPromoteBtn().click(); });
    await act(async () => { findButtonByText('Não, preencher manualmente')!.click(); });
    expect(mocks.enrichStoreProductWithAi).not.toHaveBeenCalled();

    // Volta para foto 1 como capa (pergunta para img-1) e recusa; depois volta para img-2 (já recusada) → não re-pergunta
    await act(async () => { getPromoteBtn().click(); });
    await act(async () => { findButtonByText('Não, preencher manualmente')!.click(); });
    await act(async () => { getPromoteBtn().click(); });
    expect(document.body.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();
    expect(mocks.enrichStoreProductWithAi).not.toHaveBeenCalled();
  });

  it('não empilha pergunta nem segunda chamada de IA quando já existe análise em voo', async () => {
    let resolveAi!: (val: { name: string }) => void;
    mocks.enrichStoreProductWithAi.mockImplementation(() => new Promise((resolve) => {
      resolveAi = resolve;
    }));

    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={sampleProduct} existingCategories={['Papelaria']} />,
      );
    });

    const analyzeBtn = findButtonByText('Analisar foto e preencher com IA')!;
    const promoteBtn = document.body.querySelector<HTMLButtonElement>('[aria-label="Mover foto 2 para antes e definir como capa"]')!;

    await act(async () => {
      analyzeBtn.click();
      promoteBtn.click();
      analyzeBtn.click();
    });

    expect(mocks.enrichStoreProductWithAi).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();

    await act(async () => {
      resolveAi({ name: 'Nome final' });
      await Promise.resolve();
      await Promise.resolve();
    });
  });
});

describe('Visualizador expandido em carrossel (Radix Dialog real + history)', () => {
  const sampleImages: StoreProductGalleryDraftImage[] = [
    { key: 'k1', id: 'i1', url: 'https://cdn.example/1.webp', storagePath: null },
    { key: 'k2', id: 'i2', url: 'https://cdn.example/2.webp', storagePath: null },
    { key: 'k3', id: 'i3', url: 'https://cdn.example/3.webp', storagePath: null },
  ];

  function NestedHarness({ onParentOpenChange }: { onParentOpenChange: (open: boolean) => void }) {
    const [images, setImages] = useState(sampleImages);
    return (
      <Dialog open onOpenChange={onParentOpenChange}>
        <DialogContent aria-label="Dialogo do produto">
          <DialogTitle>Produto</DialogTitle>
          <StoreProductGalleryEditor images={images} onChange={setImages} />
        </DialogContent>
      </Dialog>
    );
  }

  it('abre na foto clicada, navega por botões/teclado e fecha só o visualizador por Esc, fora e popstate', async () => {
    const onParentOpenChange = vi.fn();
    backSpy.mockClear();

    await act(async () => {
      root!.render(<NestedHarness onParentOpenChange={onParentOpenChange} />);
    });

    // Abre na segunda foto
    const thumb2 = document.body.querySelector<HTMLButtonElement>('[aria-label="Ampliar foto 2 de 3"]')!;
    expect(thumb2).toBeTruthy();
    await act(async () => { thumb2.click(); });
    expect(document.body.textContent).toContain('2 de 3');

    // Navega para a próxima por botão
    const nextBtn = document.body.querySelector<HTMLButtonElement>('[aria-label="Ver próxima foto"]')!;
    await act(async () => { nextBtn.click(); });
    expect(document.body.textContent).toContain('3 de 3');

    // Navega para a anterior por seta esquerda
    const carousel = document.body.querySelector<HTMLElement>('[aria-roledescription="carrossel"]')!;
    await act(async () => {
      carousel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(document.body.textContent).toContain('2 de 3');

    // Fecha por Escape — NÃO fecha o diálogo pai
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[aria-roledescription="carrossel"]')).toBeNull();
    expect(onParentOpenChange).not.toHaveBeenCalled();
    expect(backSpy).toHaveBeenCalled();

    // Reabre e fecha por clique fora (overlay) — NÃO fecha o diálogo pai
    backSpy.mockClear();
    await act(async () => { thumb2.click(); });
    const overlays = document.body.querySelectorAll<HTMLElement>('[data-slot="dialog-overlay"]');
    const topOverlay = overlays[overlays.length - 1]!;
    await act(async () => {
      topOverlay.click();
    });
    expect(document.body.querySelector('[aria-roledescription="carrossel"]')).toBeNull();
    expect(onParentOpenChange).not.toHaveBeenCalled();
    expect(backSpy).toHaveBeenCalled();

    // Reabre e fecha por popstate (botão voltar nativo) — NÃO fecha o diálogo pai nem chama history.back
    backSpy.mockClear();
    await act(async () => { thumb2.click(); });
    expect(document.body.querySelector('[aria-roledescription="carrossel"]')).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    expect(document.body.querySelector('[aria-roledescription="carrossel"]')).toBeNull();
    expect(onParentOpenChange).not.toHaveBeenCalled();
    expect(backSpy).not.toHaveBeenCalled();
  });

  it('sanitiza URL com protocolo inseguro no lightbox usando SafeImg', async () => {
    const unsafeImages: StoreProductGalleryDraftImage[] = [
      { key: 'bad', id: 'bad', url: 'javascript:alert(1)', storagePath: null },
    ];
    await act(async () => {
      root!.render(
        <Dialog open onOpenChange={vi.fn()}>
          <DialogContent aria-label="Dialogo do produto">
            <DialogTitle>Produto</DialogTitle>
            <StoreProductGalleryEditor images={unsafeImages} onChange={vi.fn()} />
          </DialogContent>
        </Dialog>,
      );
    });
    const thumb = document.body.querySelector<HTMLButtonElement>('[aria-label="Ampliar foto 1 de 1"]')!;
    await act(async () => { thumb.click(); });
    const lightboxImg = document.body.querySelector<HTMLImageElement>('[aria-roledescription="carrossel"] img');
    expect(lightboxImg).toBeTruthy();
    expect(lightboxImg?.getAttribute('src') || '').not.toContain('javascript:');
  });
});
