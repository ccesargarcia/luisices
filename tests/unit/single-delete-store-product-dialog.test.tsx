// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('../../src/app/components/ui/alert-dialog', () => ({
  AlertDialog: ({ children, open, onOpenChange }: any) => <div hidden={!open}>
    <button data-testid="escape" onClick={() => onOpenChange(false)}>simulate Escape</button>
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

import { SingleDeleteStoreProductDialog } from '../../src/app/components/store/SingleDeleteStoreProductDialog';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
});

describe('SingleDeleteStoreProductDialog', () => {
  it('bloqueia Escape durante a operação, mantém retry após falha e fecha só após sucesso', async () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error('falha de rede')).mockResolvedValueOnce(undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(
      <SingleDeleteStoreProductDialog open productName="Cartão" onOpenChange={onOpenChange} onConfirm={onConfirm} />,
    ));

    const confirm = () => [...container!.querySelectorAll('button')].find((button) => button.textContent?.includes('Sim, remover'))!;
    await act(async () => {
      confirm().click();
      await Promise.resolve();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Cartão');

    await act(async () => confirm().click());
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('não permite fechar por Escape enquanto uma exclusão ainda está em voo', async () => {
    let rejectRequest!: (error: Error) => void;
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectRequest = reject; }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(
      <SingleDeleteStoreProductDialog open productName="Planner" onOpenChange={onOpenChange} onConfirm={onConfirm} />,
    ));
    const confirm = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Sim, remover'))!;
    await act(async () => confirm.click());
    const escape = container.querySelector('[data-testid="escape"]')!;
    await act(async () => escape.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => rejectRequest(new Error('falha')));
    expect(container.textContent).toContain('Planner');
  });
});
