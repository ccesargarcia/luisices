// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Drawer } from '../../src/app/components/ui/drawer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mount(node: React.ReactNode) {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(node));
}

const modalPushes = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.filter(
    (call) => (call[0] as { __modalId?: unknown } | null)?.__modalId,
  );

describe('Drawer (gaveta mobile) — histórico do navegador', () => {
  // Este caso roda primeiro de propósito: a pilha global de modais precisa
  // estar vazia para o popstate cair exatamente nesta gaveta.
  it('botão Voltar (popstate) fecha a gaveta aberta em vez de sair da página', () => {
    const onOpenChange = vi.fn();
    mount(<Drawer open onOpenChange={onOpenChange} />);
    expect((window.history.state as { __modalId?: unknown })?.__modalId).toBeTruthy();

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('gaveta aberta registra uma única entrada no histórico', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    mount(<Drawer open onOpenChange={vi.fn()} />);
    expect(modalPushes(pushSpy)).toHaveLength(1);
  });

  it('gaveta fechada não registra nada no histórico', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    mount(<Drawer open={false} onOpenChange={vi.fn()} />);
    expect(modalPushes(pushSpy)).toHaveLength(0);
  });

  it('gaveta não controlada (defaultOpen) também registra ao abrir', () => {
    mount(<Drawer defaultOpen />);
    expect((window.history.state as { __modalId?: unknown })?.__modalId).toBeTruthy();
  });
});
