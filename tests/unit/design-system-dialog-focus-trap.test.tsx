// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { useCatalogDialogA11y } from '../../src/app/components/catalog/useCatalogDialogA11y';

function TestDialog({
  label,
  open = true,
  onClose,
  escapeEnabled,
  children,
}: {
  label: string;
  open?: boolean;
  onClose: () => void;
  escapeEnabled?: boolean;
  children?: React.ReactNode;
}) {
  const ref = useCatalogDialogA11y({ open, onClose, escapeEnabled });
  if (!open) return null;
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
      {children}
    </div>
  );
}

function dispatchTab(shiftKey = false) {
  const event = new KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
  return event;
}

describe('useCatalogDialogA11y — Focus-trap e scroll-lock', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    document.body.style.paddingRight = '';
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    document.body.style.paddingRight = '';
  });

  async function mount(node: React.ReactNode) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(node);
    });
  }

  it('Tab cicla do último para o primeiro elemento focável e não vaza para a página', async () => {
    function App() {
      return (
        <div>
          <button type="button" data-testid="outside">Fora</button>
          <TestDialog label="Diálogo" onClose={() => {}}>
            <button type="button" data-testid="first">Primeiro</button>
            <input type="text" data-testid="middle" aria-label="Campo" />
            <a href="#link" data-testid="last">Último</a>
          </TestDialog>
        </div>
      );
    }

    await mount(<App />);

    const first = container!.querySelector<HTMLElement>('[data-testid="first"]')!;
    const last = container!.querySelector<HTMLElement>('[data-testid="last"]')!;

    // Foco inicial no primeiro focável
    expect(document.activeElement).toBe(first);

    // Move manualmente para o último e aperta Tab -> volta para o primeiro
    last.focus();
    expect(document.activeElement).toBe(last);

    const event = dispatchTab(false);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  });

  it('Shift+Tab cicla do primeiro para o último elemento focável e não vaza para a página', async () => {
    function App() {
      return (
        <div>
          <button type="button" data-testid="outside">Fora</button>
          <TestDialog label="Diálogo" onClose={() => {}}>
            <button type="button" data-testid="first">Primeiro</button>
            <textarea data-testid="middle" aria-label="Texto" />
            <select data-testid="last" aria-label="Seleção">
              <option value="1">Um</option>
            </select>
          </TestDialog>
        </div>
      );
    }

    await mount(<App />);

    const first = container!.querySelector<HTMLElement>('[data-testid="first"]')!;
    const last = container!.querySelector<HTMLElement>('[data-testid="last"]')!;

    expect(document.activeElement).toBe(first);

    const event = dispatchTab(true);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('ignora elementos desabilitados, tabindex negativo e ocultos, e recalcula a cada Tab', async () => {
    function DynamicDialog() {
      const [showExtra, setShowExtra] = useState(false);
      return (
        <TestDialog label="Carrinho" onClose={() => {}}>
          <button type="button" data-testid="first" onClick={() => setShowExtra(true)}>
            Primeiro
          </button>
          <button type="button" disabled data-testid="disabled">
            Desabilitado
          </button>
          <button type="button" tabIndex={-1} data-testid="neg-tabindex">
            Negativo
          </button>
          <button type="button" style={{ display: 'none' }} data-testid="hidden-css">
            Oculto CSS
          </button>
          <button type="button" hidden data-testid="hidden-attr">
            Oculto attr
          </button>
          <button type="button" data-testid="second">
            Segundo
          </button>
          {showExtra && (
            <button type="button" data-testid="extra">
              Extra
            </button>
          )}
        </TestDialog>
      );
    }

    await mount(<DynamicDialog />);

    const first = container!.querySelector<HTMLElement>('[data-testid="first"]')!;
    const second = container!.querySelector<HTMLElement>('[data-testid="second"]')!;

    second.focus();
    const ev1 = dispatchTab(false);
    expect(ev1.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    // Adiciona item dinâmico ao diálogo
    await act(async () => {
      first.click();
    });
    const extra = container!.querySelector<HTMLElement>('[data-testid="extra"]')!;

    // Agora o último é "extra"
    extra.focus();
    const ev2 = dispatchTab(false);
    expect(ev2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    // Shift+Tab do primeiro vai para "extra"
    const ev3 = dispatchTab(true);
    expect(ev3.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(extra);
  });

  it('se o foco escapou para fora do diálogo, Tab traz para o primeiro e Shift+Tab para o último', async () => {
    function App() {
      return (
        <div>
          <button type="button" data-testid="outside">Fora</button>
          <TestDialog label="Diálogo" onClose={() => {}}>
            <button type="button" data-testid="first">Primeiro</button>
            <button type="button" data-testid="last">Último</button>
          </TestDialog>
        </div>
      );
    }

    await mount(<App />);

    const outside = container!.querySelector<HTMLElement>('[data-testid="outside"]')!;
    const first = container!.querySelector<HTMLElement>('[data-testid="first"]')!;
    const last = container!.querySelector<HTMLElement>('[data-testid="last"]')!;

    outside.focus();
    const ev1 = dispatchTab(false);
    expect(ev1.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    outside.focus();
    const ev2 = dispatchTab(true);
    expect(ev2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('com dois diálogos empilhados, só o do topo prende o foco; ao fechar, o de baixo volta a prender', async () => {
    function Stacked() {
      const [showTop, setShowTop] = useState(true);
      return (
        <>
          <TestDialog label="Carrinho" onClose={() => {}}>
            <button type="button" data-testid="cart-first">Cart 1</button>
            <button type="button" data-testid="cart-last">Cart 2</button>
          </TestDialog>
          {showTop && (
            <TestDialog label="Sucesso" onClose={() => setShowTop(false)}>
              <button type="button" data-testid="top-first">Top 1</button>
              <button type="button" data-testid="top-last">Top 2</button>
            </TestDialog>
          )}
        </>
      );
    }

    await mount(<Stacked />);

    const topFirst = container!.querySelector<HTMLElement>('[data-testid="top-first"]')!;
    const topLast = container!.querySelector<HTMLElement>('[data-testid="top-last"]')!;
    const cartFirst = container!.querySelector<HTMLElement>('[data-testid="cart-first"]')!;
    const cartLast = container!.querySelector<HTMLElement>('[data-testid="cart-last"]')!;

    // Com o topo aberto, Tab no último do topo cicla dentro do topo
    topLast.focus();
    const ev1 = dispatchTab(false);
    expect(ev1.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(topFirst);

    // Mesmo se o foco for colocado no diálogo de baixo, o topo puxa de volta
    cartLast.focus();
    const ev2 = dispatchTab(false);
    expect(ev2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(topFirst);

    // Fecha o topo com Escape
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });

    // Agora o diálogo de baixo prende o foco novamente
    cartLast.focus();
    const ev3 = dispatchTab(false);
    expect(ev3.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(cartFirst);

    const ev4 = dispatchTab(true);
    expect(ev4.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(cartLast);
  });

  it('diálogo sem elementos focáveis mantém foco no container ao pressionar Tab', async () => {
    await mount(
      <TestDialog label="Vazio" onClose={() => {}}>
        <p>Apenas texto</p>
      </TestDialog>,
    );

    const dialog = container!.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.activeElement).toBe(dialog);

    const ev = dispatchTab(false);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog);
  });

  it('scroll-lock aplica ao abrir, não restaura enquanto outro diálogo está aberto e restaura valores anteriores ao fechar o último', async () => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overflow = 'scroll';
    document.body.style.paddingRight = '10px';

    function App() {
      const [firstOpen, setFirstOpen] = useState(false);
      const [secondOpen, setSecondOpen] = useState(false);
      return (
        <div>
          <button type="button" data-testid="open-1" onClick={() => setFirstOpen(true)}>
            Abrir 1
          </button>
          <button type="button" data-testid="open-2" onClick={() => setSecondOpen(true)}>
            Abrir 2
          </button>
          <button type="button" data-testid="close-1" onClick={() => setFirstOpen(false)}>
            Fechar 1
          </button>
          <button type="button" data-testid="close-2" onClick={() => setSecondOpen(false)}>
            Fechar 2
          </button>
          <TestDialog label="Primeiro" open={firstOpen} onClose={() => setFirstOpen(false)}>
            <button type="button">Botão 1</button>
          </TestDialog>
          <TestDialog label="Segundo" open={secondOpen} onClose={() => setSecondOpen(false)}>
            <button type="button">Botão 2</button>
          </TestDialog>
        </div>
      );
    }

    await mount(<App />);

    // Nenhum aberto: estilos originais intactos
    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overflow).toBe('scroll');

    // Abre o primeiro: trava scroll
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="open-1"]')!.click();
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Abre o segundo: continua travado
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="open-2"]')!.click();
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Fecha o segundo: ainda há um aberto -> NÃO restaura
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="close-2"]')!.click();
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    // Fecha o último: restaura valores originais
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="close-1"]')!.click();
    });
    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overflow).toBe('scroll');
    expect(document.body.style.paddingRight).toBe('10px');
  });

  it('compensa paddingRight quando existe barra de rolagem vertical e restaura ao fechar', async () => {
    const origInnerWidth = window.innerWidth;
    const origClientWidth = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'clientWidth',
    );

    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
    Object.defineProperty(document.documentElement, 'clientWidth', {
      value: 1185,
      configurable: true,
    });
    document.body.style.paddingRight = '8px';

    try {
      function App() {
        const [open, setOpen] = useState(true);
        return (
          <TestDialog label="Com Scrollbar" open={open} onClose={() => setOpen(false)}>
            <button type="button" data-testid="close" onClick={() => setOpen(false)}>
              Fechar
            </button>
          </TestDialog>
        );
      }

      await mount(<App />);

      // 8px original + 15px scrollbar = 23px
      expect(document.body.style.paddingRight).toBe('23px');

      await act(async () => {
        container!.querySelector<HTMLButtonElement>('[data-testid="close"]')!.click();
      });

      expect(document.body.style.paddingRight).toBe('8px');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
      if (origClientWidth) {
        Object.defineProperty(document.documentElement, 'clientWidth', origClientWidth);
      } else {
        delete (document.documentElement as { clientWidth?: number }).clientWidth;
      }
    }
  });

  it('retorna foco ao elemento acionador ao fechar o diálogo', async () => {
    function App() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
            Abrir
          </button>
          <TestDialog label="Retorno" open={open} onClose={() => setOpen(false)}>
            <button type="button" data-testid="inside" onClick={() => setOpen(false)}>
              Fechar
            </button>
          </TestDialog>
        </div>
      );
    }

    await mount(<App />);

    const trigger = container!.querySelector<HTMLButtonElement>('[data-testid="trigger"]')!;
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      trigger.click();
    });
    const inside = container!.querySelector<HTMLButtonElement>('[data-testid="inside"]')!;
    expect(document.activeElement).toBe(inside);

    await act(async () => {
      inside.click();
    });
    expect(document.activeElement).toBe(trigger);
  });

  it('não rouba o foco de outro diálogo modal aberto por cima (ex.: AlertDialog do Radix)', async () => {
    function App() {
      return (
        <div>
          <TestDialog label="Drawer" open={true} escapeEnabled={false} onClose={() => {}}>
            <button type="button" data-testid="drawer-btn">Drawer</button>
          </TestDialog>
          <div role="alertdialog" aria-modal="true" aria-label="Confirmar">
            <button type="button" data-testid="alert-btn">Confirmar</button>
          </div>
        </div>
      );
    }

    await mount(<App />);

    const alertBtn = container!.querySelector<HTMLButtonElement>('[data-testid="alert-btn"]')!;
    alertBtn.focus();

    const ev = dispatchTab(false);
    expect(ev.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(alertBtn);
  });
});
