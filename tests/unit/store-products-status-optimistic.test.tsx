// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  subscribeCallback: null as null | ((list: any[]) => void),
  bulkUpdateStatus: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ userProfile: { role: 'admin', permissions: {} } }),
}));
vi.mock('../../src/contexts/StoreSettingsContext', () => ({
  useStoreSettings: () => ({ settings: { storePublished: true }, updateSettings: vi.fn() }),
}));
vi.mock('../../src/hooks/useUserSettings', () => ({
  useUserSettings: () => ({ settings: { storePublished: true }, updateSettings: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: {
    subscribeToStoreProducts: vi.fn((cb: (list: any[]) => void) => {
      mocks.subscribeCallback = cb;
      return () => {};
    }),
    bulkUpdateStatus: mocks.bulkUpdateStatus,
    deleteStoreProduct: vi.fn(),
  },
}));
vi.mock('../../src/app/components/store/StoreProductDialog', () => ({
  StoreProductDialog: () => null,
}));
vi.mock('../../src/app/components/store/BulkStoreProductsDialog', () => ({
  BulkStoreProductsDialog: () => null,
}));
vi.mock('../../src/app/components/store/BulkDeleteStoreProductsDialog', () => ({
  BulkDeleteStoreProductsDialog: () => null,
}));
vi.mock('../../src/app/components/store/ImportFromAtelierDialog', () => ({
  ImportFromAtelierDialog: () => null,
}));
vi.mock('../../src/app/components/store/SingleDeleteStoreProductDialog', () => ({
  SingleDeleteStoreProductDialog: () => null,
}));
vi.mock('../../src/app/components/catalog/CatalogProductImage', () => ({
  CatalogProductImage: ({ alt }: { alt: string }) => <img alt={alt} />,
}));
vi.mock('../../src/app/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select
      data-testid="status-select"
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => <option value={value}>{children}</option>,
}));

import { StoreProducts } from '../../src/app/pages/StoreProducts';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement;

const pausedProduct = {
  id: 'p1',
  name: 'Chinelo Personalizado Ilustrado - Edição Especial',
  price: 59.9,
  category: 'Presentes',
  description: 'Feito sob encomenda',
  leadTimeDays: 5,
  isCustomizable: true,
  active: true,
  status: 'paused' as const,
  order: 0,
  galleryRevision: 4,
  images: [],
  createdAt: '2026-12-01T12:00:00Z',
};

function getProductStatusSelect(): HTMLSelectElement {
  const selects = Array.from(document.body.querySelectorAll<HTMLSelectElement>('select[data-testid="status-select"]'));
  // O último select com opção "paused" é o seletor do card/linha do produto (os filtros ficam acima).
  return selects.find((el) => Array.from(el.options).some((opt) => opt.value === 'paused'))!;
}

async function changeSelectValue(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.subscribeCallback = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container.remove();
});

describe('StoreProducts — troca de status otimista no card e na lista', () => {
  it('mostra Ativo imediatamente no card antes da resposta/snapshot, resiste a snapshot velho e mantém após sucesso', async () => {
    let resolveWrite!: () => void;
    mocks.bulkUpdateStatus.mockImplementation(() => new Promise<void>((resolve) => {
      resolveWrite = resolve;
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    expect(getProductStatusSelect().value).toBe('paused');

    // Usuário troca para Ativo em conexão lenta (escrita pendente, sem novo snapshot)
    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(mocks.bulkUpdateStatus).toHaveBeenCalledTimes(1);
    expect(mocks.bulkUpdateStatus).toHaveBeenCalledWith(['p1'], 'active');
    expect(getProductStatusSelect().value).toBe('active');

    // Snapshot atrasado com o valor antigo ainda chega durante o voo: não pode reverter
    await act(async () => {
      mocks.subscribeCallback!([{ ...pausedProduct, status: 'paused', active: true }]);
    });
    expect(getProductStatusSelect().value).toBe('active');

    // Escrita resolve antes do snapshot atualizado: deve permanecer Ativo
    await act(async () => {
      resolveWrite();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('active');

    // Snapshot confirmado chega com Ativo
    await act(async () => {
      mocks.subscribeCallback!([{ ...pausedProduct, status: 'active', active: true }]);
    });
    expect(getProductStatusSelect().value).toBe('active');
  });

  it('reverte o seletor para Pausado e exibe toast de erro quando a escrita falha', async () => {
    let rejectWrite!: (err: Error) => void;
    mocks.bulkUpdateStatus.mockImplementation(() => new Promise<void>((_resolve, reject) => {
      rejectWrite = reject;
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(getProductStatusSelect().value).toBe('active');

    await act(async () => {
      rejectWrite(new Error('network error'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getProductStatusSelect().value).toBe('paused');
    expect(mocks.toast.error).toHaveBeenCalledWith('Erro ao alternar status da publicação');
  });

  it('também atualiza imediatamente na visão em lista/tabela', async () => {
    let resolveWrite!: () => void;
    mocks.bulkUpdateStatus.mockImplementation(() => new Promise<void>((resolve) => {
      resolveWrite = resolve;
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    const listBtn = document.body.querySelector<HTMLButtonElement>('button[title*="Lista"], button[title*="lista"]')
      ?? Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.querySelector('.lucide-list'));
    if (listBtn) {
      await act(async () => { listBtn.click(); });
    }

    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(mocks.bulkUpdateStatus).toHaveBeenCalledWith(['p1'], 'active');
    expect(getProductStatusSelect().value).toBe('active');

    await act(async () => {
      resolveWrite();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('active');
  });
});
