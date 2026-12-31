// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ bulkDelete: vi.fn(), toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: { bulkDeleteStoreProducts: mocks.bulkDelete },
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));

import { BulkDeleteStoreProductsDialog } from '../../src/app/components/store/BulkDeleteStoreProductsDialog';
import { SingleDeleteStoreProductDialog } from '../../src/app/components/store/SingleDeleteStoreProductDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  document.body.style.overflow = '';
  document.documentElement.style.overflow = '';
  document.body.style.paddingRight = '';
});

async function mount(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(node));
}

function escape() {
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

describe('exclusão de produto — Escape com AlertDialog real do Radix', () => {
  it('bulk não fecha a confirmação enquanto a exclusão está em voo', async () => {
    let resolveRequest!: () => void;
    mocks.bulkDelete.mockReset().mockImplementationOnce(() => new Promise<void>((resolve) => { resolveRequest = resolve; }));
    const onOpenChange = vi.fn();
    const onSuccess = vi.fn();
    await mount(<BulkDeleteStoreProductsDialog
      open
      onOpenChange={onOpenChange}
      selectedIds={['p1']}
      products={[{ id: 'p1', name: 'Cartão' } as any]}
      onSuccess={onSuccess}
    />);

    const confirm = Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent?.includes('Confirmar Exclusão'));
    expect(confirm).toBeTruthy();
    await act(async () => { confirm!.click(); });
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => escape());
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();

    await act(async () => resolveRequest());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it('exclusão individual mantém a confirmação aberta após Escape enquanto está em voo', async () => {
    let resolveRequest!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => { resolveRequest = resolve; }));
    const onOpenChange = vi.fn();
    await mount(<SingleDeleteStoreProductDialog open productName="Planner" onOpenChange={onOpenChange} onConfirm={onConfirm} />);

    const confirm = Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent?.includes('Sim, remover'));
    expect(confirm).toBeTruthy();
    await act(async () => { confirm!.click(); });
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => escape());
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    await act(async () => resolveRequest());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
