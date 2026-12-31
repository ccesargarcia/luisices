// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bulkDelete: vi.fn(),
  deleteOne: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: { bulkDeleteStoreProducts: mocks.bulkDelete, deleteStoreProduct: mocks.deleteOne },
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
vi.mock('lucide-react', () => ({ Loader2: () => null, Trash2: () => null }));
vi.mock('../../src/app/components/ui/alert-dialog', () => ({
  AlertDialog: ({ children, onOpenChange }: any) => <div>
    <button data-testid="simulate-escape" onClick={() => onOpenChange(false)}>simulate Escape</button>
    {children}
  </div>,
  AlertDialogContent: ({ children }: any) => <section>{children}</section>,
  AlertDialogCancel: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  AlertDialogDescription: ({ children }: any) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: any) => <footer>{children}</footer>,
  AlertDialogHeader: ({ children }: any) => <header>{children}</header>,
  AlertDialogTitle: ({ children }: any) => <h2>{children}</h2>,
}));
vi.mock('../../src/app/components/ui/button', () => ({ Button: ({ children, ...props }: any) => <button {...props}>{children}</button> }));

import { BulkDeleteStoreProductsDialog } from '../../src/app/components/store/BulkDeleteStoreProductsDialog';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bulkDelete.mockRejectedValueOnce(new Error('falha do servidor')).mockResolvedValue(undefined);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
});

describe('BulkDeleteStoreProductsDialog', () => {
  it('mantém modal/seleção após erro e não faz fallback para delete unitário', async () => {
    const onSuccess = vi.fn();
    const onOpenChange = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(
      <BulkDeleteStoreProductsDialog
        open
        onOpenChange={onOpenChange}
        selectedIds={['p1', 'p2']}
        products={[
          { id: 'p1', name: 'Cartão', price: 3, category: 'Geral' } as any,
          { id: 'p2', name: 'Planner', price: 20, category: 'Geral' } as any,
        ]}
        onSuccess={onSuccess}
      />,
    ));
    const confirm = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Confirmar Exclusão'))!;
    await act(async () => confirm.click());
    expect(mocks.bulkDelete).toHaveBeenCalledOnce();
    expect(mocks.bulkDelete).toHaveBeenCalledWith(['p1', 'p2']);
    expect(mocks.deleteOne).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(container.textContent).toContain('Remover 2 itens');
    expect(mocks.toastError).toHaveBeenCalledWith('falha do servidor');
    await act(async () => confirm.click());
    expect(mocks.bulkDelete).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('ignora Escape enquanto a exclusão em lote está em voo', async () => {
    let rejectRequest!: (error: Error) => void;
    const onOpenChange = vi.fn();
    const onSuccess = vi.fn();
    mocks.bulkDelete.mockReset().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRequest = reject; }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(
      <BulkDeleteStoreProductsDialog open onOpenChange={onOpenChange} selectedIds={['p1']} products={[{ id: 'p1', name: 'Cartão' } as any]} onSuccess={onSuccess} />,
    ));
    const confirm = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Confirmar Exclusão'))!;
    await act(async () => confirm.click());
    const escape = container.querySelector('[data-testid="simulate-escape"]')!;
    await act(async () => escape.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    await act(async () => rejectRequest(new Error('falha')));
    expect(container.textContent).toContain('Remover 1 item');
  });
});
