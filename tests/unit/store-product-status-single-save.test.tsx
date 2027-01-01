// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  updateDoc: vi.fn(),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  doc: vi.fn((_db: unknown, col: string, id: string) => ({ path: `${col}/${id}`, id })),
  commitCallable: vi.fn(),
  httpsCallable: vi.fn(() => mocks.commitCallable),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  randomCounter: 0,
  // Sentinela do incremento atômico de catalogVersion (Fase 1 — status em
  // tempo real): a versão sobe dentro do mesmo batch da escrita do produto.
  increment: (n: number) => ({ __incrementSentinel: n }),
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ userProfile: { role: 'admin', permissions: {} } }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'admin-1' } },
  functions: {},
}));
vi.mock('firebase/firestore', () => ({
  doc: mocks.doc,
  updateDoc: mocks.updateDoc,
  setDoc: mocks.setDoc,
  getDoc: mocks.getDoc,
  getDocs: vi.fn(),
  addDoc: vi.fn(),
  collection: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  onSnapshot: vi.fn(),
  writeBatch: vi.fn(() => {
    const ops: Array<{ type: 'update' | 'set'; ref: any; data: any; options?: any }> = [];
    return {
      update: (ref: any, data: any) => ops.push({ type: 'update', ref, data }),
      set: (ref: any, data: any, options?: any) => ops.push({ type: 'set', ref, data, options }),
      commit: async () => {
        for (const op of ops) {
          if (op.type === 'set') await mocks.setDoc(op.ref, op.data, op.options);
          else await mocks.updateDoc(op.ref, op.data);
        }
      },
    };
  }),
  increment: mocks.increment,
  Timestamp: { now: () => ({ seconds: 1700000000, nanoseconds: 0 }) },
}));
vi.mock('firebase/functions', () => ({
  httpsCallable: mocks.httpsCallable,
}));
vi.mock('../../src/app/utils/random', () => ({
  secureRandomId: () => `op-${++mocks.randomCounter}`,
}));
vi.mock('../../src/app/components/FormattedDescription', () => ({
  FormattedDescription: () => <div />,
}));

import { StoreProductDialog } from '../../src/app/components/store/StoreProductDialog';
import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

const require = createRequire(import.meta.url);
const { handleCommitStoreProductGallery } = require('../../functions/orders/storeProductGalleryCore.js');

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
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => {};
if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = () => false;
if (!HTMLElement.prototype.setPointerCapture) HTMLElement.prototype.setPointerCapture = () => {};
if (!HTMLElement.prototype.releasePointerCapture) HTMLElement.prototype.releasePointerCapture = () => {};

function makeFourPhotoProduct(overrides: Record<string, any> = {}) {
  return {
    id: 'prod-4fotos',
    name: 'Caixa Floral',
    price: 29.9,
    category: 'Papelaria',
    description: 'Produto com 4 fotos',
    leadTimeDays: 5,
    isCustomizable: true,
    active: true,
    status: 'paused' as const,
    galleryRevision: 4,
    images: [1, 2, 3, 4].map((n) => ({
      id: `asset-${n}`,
      url: `https://cdn.luisices.com.br/store/products/store_product_prod-4fotos_asset-${String(n).padStart(32, '0')}.webp`,
      storagePath: `store/products/store_product_prod-4fotos_asset-${String(n).padStart(32, '0')}.webp`,
    })),
    ...overrides,
  };
}

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.randomCounter = 0;
  mocks.updateDoc.mockResolvedValue(undefined);
  mocks.setDoc.mockResolvedValue(undefined);
  mocks.commitCallable.mockResolvedValue({
    data: { success: true, productId: 'prod-4fotos', galleryRevision: 5, catalogVersion: 123 },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container.remove();
});

async function selectStatusByLabel(label: string) {
  const triggers = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="combobox"]'));
  const statusTrigger = triggers[triggers.length - 1]!;
  await act(async () => {
    statusTrigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    statusTrigger.click();
  });
  const option = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
    .find((el) => el.textContent?.includes(label))!;
  expect(option).toBeTruthy();
  await act(async () => {
    option.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0 }));
    option.click();
  });
}

function findButtonByText(text: string) {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
    .find((el) => el.textContent?.includes(text))!;
}

describe('Diagnóstico: produto com 4 fotos pausado → ativo em UMA salvada', () => {
  it('StoreProductDialog + updateStoreProduct: pausado → ativo (sem mexer na galeria) persiste na 1ª salvada', async () => {
    const product = makeFourPhotoProduct({ status: 'paused', active: true });
    const onOpenChange = vi.fn();

    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={onOpenChange} editing={product as any} existingCategories={['Papelaria']} />,
      );
    });

    await selectStatusByLabel('Ativo');
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'active', active: true }),
    );
    expect(mocks.commitCallable).not.toHaveBeenCalled();
    expect(mocks.setDoc).toHaveBeenCalledWith(
      { path: 'storeSettings/public', id: 'public' },
      expect.objectContaining({ catalogVersion: { __incrementSentinel: 1 } }),
      { merge: true },
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('StoreProductDialog + updateStoreProduct: ativo → pausado persiste na 1ª salvada', async () => {
    const product = makeFourPhotoProduct({ status: 'active', active: true });
    const onOpenChange = vi.fn();

    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={onOpenChange} editing={product as any} existingCategories={['Papelaria']} />,
      );
    });

    await selectStatusByLabel('Pausado');
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'paused', active: true }),
    );
    expect(mocks.commitCallable).not.toHaveBeenCalled();
  });

  it('StoreProductDialog + commit de galeria: pausado → ativo COM reordenação das 4 fotos envia status e active na 1ª salvada', async () => {
    const product = makeFourPhotoProduct({ status: 'paused', active: true });
    const onOpenChange = vi.fn();

    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={onOpenChange} editing={product as any} existingCategories={['Papelaria']} />,
      );
    });

    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Mover foto 3 para antes"]')!.click();
    });
    await selectStatusByLabel('Ativo');
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.commitCallable).toHaveBeenCalledTimes(1);
    expect(mocks.commitCallable).toHaveBeenCalledWith(
      expect.objectContaining({
        productId: 'prod-4fotos',
        expectedGalleryRevision: 4,
        additionalProductUpdates: expect.objectContaining({ status: 'active', active: true }),
      }),
    );
  });

  it('StoreProductDialog: se o produto legado tiver status pausado e active false, mudar para ativo corrige ambos na 1ª salvada', async () => {
    const product = makeFourPhotoProduct({ status: 'paused', active: false });

    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={product as any} existingCategories={['Papelaria']} />,
      );
    });

    await selectStatusByLabel('Ativo');
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.updateDoc).toHaveBeenCalledWith(
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'active', active: true }),
    );
  });

  it('handleCommitStoreProductGallery (backend): persiste status=active e active=true atomicamente com as 4 fotos', async () => {
    const baseProduct = makeFourPhotoProduct({ status: 'paused', active: true });
    const records = new Map<string, any>([
      ['userProfiles/admin-1', { role: 'admin', active: true }],
      ['storeProducts/prod-4fotos', {
        ...baseProduct,
        images: baseProduct.images.map((img, i) => ({
          ...img,
          id: String(i + 1).padStart(32, '0'),
        })),
      }],
      ['storeSettings/public', { catalogVersion: 10 }],
    ]);
    const ref = (path: string) => ({ path, get: async () => ({ exists: records.has(path), data: () => records.get(path) }) });
    const db = {
      doc: ref,
      runTransaction: async (fn: any) => fn({
        get: async (r: any) => ({ exists: records.has(r.path), data: () => records.get(r.path) }),
        update: (r: any, data: any) => records.set(r.path, { ...records.get(r.path), ...data }),
        set: (r: any, data: any) => records.set(r.path, { ...records.get(r.path), ...data }),
        create: (r: any, data: any) => records.set(r.path, data),
      }),
    };
    const storage = {
      bucket: () => ({
        name: 'luisices-dev.appspot.com',
        file: (storagePath: string) => ({
          getMetadata: async () => {
            const match = storagePath.match(/asset-([a-f0-9]{32})\.webp$/);
            return [{ contentType: 'image/webp', metadata: { productId: 'prod-4fotos', assetId: match?.[1], userId: 'admin-1' } }];
          },
        }),
      }),
    };

    const images = records.get('storeProducts/prod-4fotos').images;
    await handleCommitStoreProductGallery({
      auth: { uid: 'admin-1', token: { auth_time: 100 } },
      data: {
        productId: 'prod-4fotos',
        expectedGalleryRevision: 4,
        operationId: 'status-commit-op-01',
        images,
        additionalProductUpdates: { status: 'active', active: true },
      },
    }, db, storage);

    expect(records.get('storeProducts/prod-4fotos').status).toBe('active');
    expect(records.get('storeProducts/prod-4fotos').active).toBe(true);
    expect(records.get('storeProducts/prod-4fotos').galleryRevision).toBe(5);
  });

  it('bulkUpdateStatus (dropdown da lista): pausado → ativo grava ambos consistentemente na 1ª chamada', async () => {
    await firebaseStoreProductService.bulkUpdateStatus(['prod-4fotos'], 'active');
    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'active', active: true }),
    );
  });

  it('StoreProductDialog: snapshot com status pausado durante a edição não sobrescreve mudança local para ativo', async () => {
    const product = makeFourPhotoProduct({ status: 'paused', active: true });
    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={product as any} existingCategories={['Papelaria']} />,
      );
    });
    await selectStatusByLabel('Ativo');
    // Snapshot novo do mesmo produto chega com status ainda pausado
    await act(async () => {
      root!.render(
        <StoreProductDialog open onOpenChange={vi.fn()} editing={{ ...product, name: 'Caixa Floral v2' } as any} existingCategories={['Papelaria']} />,
      );
    });
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'active', active: true }),
    );
  });

  it('StoreProductDialog: toggleStoreProductActive grava status/active consistentes', async () => {
    await firebaseStoreProductService.toggleStoreProductActive('prod-4fotos', true);
    await firebaseStoreProductService.toggleStoreProductActive('prod-4fotos', false);
    expect(mocks.updateDoc).toHaveBeenNthCalledWith(
      1,
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'active', active: true }),
    );
    expect(mocks.updateDoc).toHaveBeenNthCalledWith(
      2,
      { path: 'storeProducts/prod-4fotos', id: 'prod-4fotos' },
      expect.objectContaining({ status: 'hidden', active: false }),
    );
  });

  it('StoreProductDialog coordena onProductStatusSave nos DOIS subcaminhos (updateStoreProduct direto e commit de galeria)', async () => {
    const events: string[] = [];
    const onProductStatusSave = vi.fn((productId: string, status: string) => {
      events.push(`start:${productId}:${status}`);
      return {
        commit: () => events.push(`commit:${productId}:${status}`),
        finish: () => events.push(`finish:${productId}:${status}`),
      };
    });
    mocks.updateDoc.mockImplementationOnce(async () => { events.push('write:updateDoc'); });
    mocks.commitCallable.mockImplementationOnce(async () => {
      events.push('write:commitGallery');
      return { data: { success: true, productId: 'prod-4fotos', galleryRevision: 5, catalogVersion: 124 } };
    });

    // Subcaminho (a): updateStoreProduct direto (sem mexer na galeria)
    const productA = makeFourPhotoProduct({ status: 'paused', active: true });
    await act(async () => {
      root!.render(
        <StoreProductDialog
          open
          onOpenChange={vi.fn()}
          editing={productA as any}
          existingCategories={['Papelaria']}
          onProductStatusSave={onProductStatusSave}
        />,
      );
    });
    await selectStatusByLabel('Oculto');
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(events).toEqual([
      'start:prod-4fotos:hidden',
      'write:updateDoc',
      'commit:prod-4fotos:hidden',
      'finish:prod-4fotos:hidden',
    ]);

    // Subcaminho (b): commitStoreProductGallery com additionalProductUpdates carregando status
    events.length = 0;
    await act(async () => { root!.render(null); });
    const productB = makeFourPhotoProduct({ status: 'paused', active: true });
    await act(async () => {
      root!.render(
        <StoreProductDialog
          open
          onOpenChange={vi.fn()}
          editing={productB as any}
          existingCategories={['Papelaria']}
          onProductStatusSave={onProductStatusSave}
        />,
      );
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Mover foto 3 para antes"]')!.click();
    });
    await selectStatusByLabel('Oculto');
    await act(async () => {
      findButtonByText('Salvar Alterações').click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(events).toEqual([
      'start:prod-4fotos:hidden',
      'write:commitGallery',
      'commit:prod-4fotos:hidden',
      'finish:prod-4fotos:hidden',
    ]);
  });
});
