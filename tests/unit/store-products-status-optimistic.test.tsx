// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  subscribeCallback: null as null | ((list: any[]) => void),
  bulkUpdateStatus: vi.fn(),
  dialogProps: null as null | Record<string, any>,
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
  StoreProductDialog: (props: Record<string, any>) => {
    mocks.dialogProps = props;
    return null;
  },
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
  mocks.dialogProps = null;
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

  it('intercalação Codex: individual (Ativo) em voo → lote (Ocultar) no mesmo produto → individual conclui depois sem sobrescrever Oculto', async () => {
    const pending: Array<{ ids: string[]; status: string; resolve: () => void; reject: (err: Error) => void }> = [];
    mocks.bulkUpdateStatus.mockImplementation((ids: string[], status: string) => new Promise<void>((resolve, reject) => {
      pending.push({ ids, status, resolve, reject });
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    // 1. Ativa pelo seletor do card (escrita individual em voo)
    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(getProductStatusSelect().value).toBe('active');
    expect(pending[0]).toMatchObject({ ids: ['p1'], status: 'active' });

    // 2. Seleciona o mesmo produto e oculta pela barra de ações em massa antes da 1ª concluir
    const selectBtn = document.body.querySelector<HTMLButtonElement>('button[title="Selecionar para ações em lote"], button[title="Selecionar"]')
      ?? Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.includes('Selecionar todos'))!;
    expect(selectBtn).toBeTruthy();
    await act(async () => { selectBtn.click(); });
    const hideBulkBtn = document.body.querySelector<HTMLButtonElement>('button[title="Ocultar publicações da vitrine"]')!;
    expect(hideBulkBtn).toBeTruthy();
    await act(async () => { hideBulkBtn.click(); });
    expect(pending[1]).toMatchObject({ ids: ['p1'], status: 'hidden' });
    expect(getProductStatusSelect().value).toBe('hidden');

    // 3. Snapshot do lote chega antes da individual resolver
    await act(async () => {
      mocks.subscribeCallback!([{ ...pausedProduct, status: 'hidden', active: false }]);
    });
    expect(getProductStatusSelect().value).toBe('hidden');

    // 4. Conclusão tardia da escrita individual NÃO pode sobrescrever o snapshot mais novo (Oculto)
    await act(async () => {
      pending[0].resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('hidden');

    // 5. Conclusão do lote mantém Oculto
    await act(async () => {
      pending[1].resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('hidden');
  });

  it('intercalação inversa: lote (Ocultar) em voo → individual (Ativo) no mesmo produto → lote conclui depois sem sobrescrever Ativo', async () => {
    const pending: Array<{ ids: string[]; status: string; resolve: () => void; reject: (err: Error) => void }> = [];
    mocks.bulkUpdateStatus.mockImplementation((ids: string[], status: string) => new Promise<void>((resolve, reject) => {
      pending.push({ ids, status, resolve, reject });
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    // 1. Oculta pela barra de ações em massa (em voo)
    const selectBtn = document.body.querySelector<HTMLButtonElement>('button[title="Selecionar para ações em lote"], button[title="Selecionar"]')
      ?? Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.includes('Selecionar todos'))!;
    await act(async () => { selectBtn.click(); });
    const hideBulkBtn = document.body.querySelector<HTMLButtonElement>('button[title="Ocultar publicações da vitrine"]')!;
    await act(async () => { hideBulkBtn.click(); });
    expect(getProductStatusSelect().value).toBe('hidden');

    // 2. Ativa pelo seletor individual antes do lote concluir
    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(getProductStatusSelect().value).toBe('active');

    // 3. Conclusão tardia do lote NÃO pode sobrescrever o status mais novo (Ativo)
    await act(async () => {
      pending[0].resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('active');

    // 4. Conclusão da individual mantém Ativo
    await act(async () => {
      pending[1].resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('active');
  });

  it('intercalação Codex (diálogo): individual (Ativo) em voo → diálogo salva Oculto → individual conclui depois sem sobrescrever Oculto', async () => {
    const pending: Array<{ ids: string[]; status: string; resolve: () => void; reject: (err: Error) => void }> = [];
    mocks.bulkUpdateStatus.mockImplementation((ids: string[], status: string) => new Promise<void>((resolve, reject) => {
      pending.push({ ids, status, resolve, reject });
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    // 1. Ativa pelo seletor individual (escrita em voo)
    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(getProductStatusSelect().value).toBe('active');

    // 2. Diálogo inicia salvamento de Oculto para o mesmo produto (antes da individual concluir)
    let dialogCoord: { commit: () => void; finish: () => void } | undefined;
    await act(async () => {
      dialogCoord = mocks.dialogProps?.onProductStatusSave?.('p1', 'hidden');
    });
    expect(dialogCoord).toBeTruthy();
    expect(getProductStatusSelect().value).toBe('hidden');

    // 3. Snapshot do diálogo chega com Oculto
    await act(async () => {
      mocks.subscribeCallback!([{ ...pausedProduct, status: 'hidden', active: false }]);
    });
    expect(getProductStatusSelect().value).toBe('hidden');

    // 4. Conclusão tardia da individual NÃO pode sobrescrever Oculto
    await act(async () => {
      pending[0].resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('hidden');

    // 5. Conclusão do diálogo confirma e limpa overlay mantendo Oculto
    await act(async () => {
      dialogCoord!.commit();
      dialogCoord!.finish();
    });
    expect(getProductStatusSelect().value).toBe('hidden');
  });

  it('rollback do diálogo: falha no salvamento de Oculto limpa overlay sem alterar o status anterior', async () => {
    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    let dialogCoord: { commit: () => void; finish: () => void } | undefined;
    await act(async () => {
      dialogCoord = mocks.dialogProps?.onProductStatusSave?.('p1', 'hidden');
    });
    expect(dialogCoord).toBeTruthy();
    expect(getProductStatusSelect().value).toBe('hidden');

    // Diálogo falhou: chama apenas finish() sem commit()
    await act(async () => {
      dialogCoord!.finish();
    });
    expect(getProductStatusSelect().value).toBe('paused');
  });

  it('intercalação entre abas (Codex PRRT_kwDORTbd5s7K5UX0): escrita local (Ativo) em voo → outra aba oculta (snapshot Oculto) → conclusão local preserva Oculto', async () => {
    const pending: Array<{ ids: string[]; status: string; resolve: () => void }> = [];
    mocks.bulkUpdateStatus.mockImplementation((ids: string[], status: string) => new Promise<void>((resolve) => {
      pending.push({ ids, status, resolve });
    }));

    await act(async () => {
      root!.render(<StoreProducts />);
    });
    await act(async () => {
      mocks.subscribeCallback!([pausedProduct]);
    });

    // 1. Nesta aba, usuário ativa pelo seletor (escrita local em voo)
    await changeSelectValue(getProductStatusSelect(), 'active');
    expect(getProductStatusSelect().value).toBe('active');

    // 2. Outra aba oculta o mesmo produto; snapshot com Oculto chega nesta aba
    await act(async () => {
      mocks.subscribeCallback!([{ ...pausedProduct, status: 'hidden', active: false }]);
    });

    // 3. Escrita local conclui: NÃO pode sobrescrever o snapshot mais novo de outra aba (Oculto)
    await act(async () => {
      pending[0].resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getProductStatusSelect().value).toBe('hidden');
  });
});
