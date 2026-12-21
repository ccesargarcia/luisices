// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderWhatsAppNoticesSection } from '../../src/app/components/orders/OrderWhatsAppNoticesSection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver =
  (globalThis as any).ResizeObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
for (const name of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'] as const) {
  if (!(Element.prototype as any)[name]) (Element.prototype as any)[name] = () => {};
}

let root: ReturnType<typeof createRoot> | undefined;
const fetchBackup = globalThis.fetch;
const navBackup = globalThis.navigator;

function setNavigator(value: any) {
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
}

const okFetch = () =>
  vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['jpeg'], { type: 'image/jpeg' }) });
const failFetch = () => vi.fn().mockResolvedValue({ ok: false, blob: async () => new Blob([]) });

const baseOrder: any = {
  id: 'ord-1',
  orderNumber: '2026-0001',
  customerName: 'Mariana Silva',
  customerPhone: '11999998888',
  productName: 'Agenda Personalizada 2026',
  price: 135,
  deliveryDate: '2026-12-31',
  status: 'pending',
  payment: { status: 'pending', notes: null },
  notes: '',
};

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

/** Promessa resolvida manualmente pelo teste (controla o timing da pré-carga). */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function mount(order: any) {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  await act(async () => {
    root!.render(<OrderWhatsAppNoticesSection order={order} />);
  });
  await flush();
}

const pev = (type: string, init: any = {}) =>
  new (globalThis as any).PointerEvent(type, {
    bubbles: true,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    ctrlKey: false,
    ...init,
  });

const clickEl = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

/** Abre um Select do Radix pelo gatilho e escolhe o item pelo texto (sequência real de ponteiro). */
async function chooseSelectItem(triggerSelector: string, itemText: string) {
  const trigger = document.querySelector(triggerSelector);
  expect(trigger, `gatilho ${triggerSelector}`).toBeTruthy();
  await act(async () => {
    trigger!.dispatchEvent(pev('pointerdown'));
  });
  const item = Array.from(document.querySelectorAll('[data-slot="select-item"]')).find(
    (el) => el.textContent?.trim() === itemText,
  );
  expect(item, `item "${itemText}" do menu suspenso`).toBeTruthy();
  await act(async () => {
    item!.dispatchEvent(pev('pointerdown'));
    item!.dispatchEvent(pev('pointerup'));
    item!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

const suggestionHint = () =>
  Array.from(document.querySelectorAll('p')).find(
    (p) => p.textContent?.trim() === 'Sugerido pelo status do pedido',
  );
const checkbox = () => document.querySelector('#order-notice-send-with-text')!;
const textarea = () => document.querySelector('#order-notice-message') as HTMLTextAreaElement;
const kindTrigger = () => document.querySelector('#order-notice-kind')!;
const imageTrigger = () => document.querySelector('#order-notice-image')!;
const badgeTexts = () =>
  Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent?.trim());
const bodyText = () => document.body.textContent || '';

beforeEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = okFetch() as any;
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  globalThis.fetch = fetchBackup;
  setNavigator(navBackup);
});

describe('Seção Avisos de WhatsApp — nova UX (menu suspenso + checkbox de modo)', () => {
  it('PADRÃO só-imagem: checkbox nasce desmarcado, caixa com o texto fica desabilitada e o selo diz "Só a arte"', async () => {
    await mount(baseOrder);

    expect(checkbox().getAttribute('data-state')).toBe('unchecked');
    expect(checkbox().hasAttribute('disabled')).toBe(false);
    expect(bodyText()).toContain('Enviar com o texto');
    expect(bodyText()).toContain('Só a arte será enviada. O texto fica guardado na caixa, sem apagar.');
    expect(badgeTexts()).toContain('Só a arte');

    // O texto NÃO foi apagado: continua na caixa (desabilitada), interpolado.
    expect(textarea().disabled).toBe(true);
    expect(textarea().value).toContain('Mariana Silva');
    expect(textarea().value).toContain('está pronto');

    // Menus suspensos no lugar da grade: gatilhos com alvo de toque de 44px.
    expect(kindTrigger().textContent).toContain('Pedido pronto');
    expect(kindTrigger().className).toContain('min-h-11');
    expect(imageTrigger().className).toContain('min-h-11');
    // Menu da arte desabilitado nos avisos fixos, exibindo a arte oficial.
    expect(imageTrigger().hasAttribute('disabled')).toBe(true);
    expect(imageTrigger().textContent).toContain('Pedido pronto');

    // Slot da arte em altura fixa com a prévia carregada.
    const slotImg = document.querySelector('section img') as HTMLImageElement | null;
    expect(slotImg?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');
  });

  it('OPT-IN do texto: marcar o checkbox (pela linha/rótulo ou pela caixa) libera a edição e muda selo e microcópia', async () => {
    await mount(baseOrder);

    // Clicar no RÓTULO marca (a linha inteira é o alvo de toque).
    const label = document.querySelector('label[for="order-notice-send-with-text"]')!;
    await clickEl(label);
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(bodyText()).toContain('A arte vai junto com o texto da caixa.');
    expect(badgeTexts()).toContain('Arte + texto');
    expect(textarea().disabled).toBe(false);

    // Clicar na caixa desmarca e volta ao padrão só-imagem.
    await clickEl(checkbox());
    expect(checkbox().getAttribute('data-state')).toBe('unchecked');
    expect(badgeTexts()).toContain('Só a arte');
    expect(textarea().disabled).toBe(true);
  });

  it('trocar de aviso no MESMO pedido NÃO reseta a escolha do modo', async () => {
    await mount(baseOrder);
    await clickEl(checkbox());
    expect(checkbox().getAttribute('data-state')).toBe('checked');

    await chooseSelectItem('#order-notice-kind', 'Lembrete de retirada');
    expect(kindTrigger().textContent).toContain('Lembrete de retirada');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(badgeTexts()).toContain('Arte + texto');
  });

  it('TRAVA sem imagem: no Personalizado sem imagem, o checkbox fica marcado e desabilitado, com selo "Somente texto"', async () => {
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Personalizado');

    expect(imageTrigger().hasAttribute('disabled')).toBe(false);
    expect(imageTrigger().textContent).toContain('Sem imagem');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(bodyText()).toContain('Sem imagem, o aviso vai só com o texto.');
    expect(badgeTexts()).toContain('Somente texto');
    expect(textarea().disabled).toBe(false);

    // Escolher uma arte no segundo menu DESTRAVA o modo (volta ao padrão só-imagem).
    await chooseSelectItem('#order-notice-image', 'Pedido pronto');
    expect(checkbox().hasAttribute('disabled')).toBe(false);
    expect(checkbox().getAttribute('data-state')).toBe('unchecked');
    expect(badgeTexts()).toContain('Só a arte');
    expect(bodyText()).toContain('Só a arte será enviada.');
  });

  it('TRAVA arte quebrada: pré-carga falhou → checkbox marcado e desabilitado, slot mostra "A arte não carregou"', async () => {
    globalThis.fetch = failFetch() as any;
    await mount({ ...baseOrder, id: 'ord-falha', status: 'completed', updatedAt: new Date().toISOString() });

    expect(bodyText()).toContain('A arte não carregou');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(bodyText()).toContain('A arte não carregou, então o aviso vai só com o texto.');
    expect(badgeTexts()).toContain('Somente texto');
    expect(textarea().disabled).toBe(false);
  });

  it('SUGESTÃO pelo status: microcópia visível enquanto a seleção é a sugerida; na troca manual, fica invisível mas MONTADA (espaço reservado)', async () => {
    // Pago e ainda não pronto → sugestão "Pagamento recebido".
    await mount({ ...baseOrder, id: 'ord-pago', payment: { status: 'paid', notes: null } });
    expect(kindTrigger().textContent).toContain('Pagamento recebido');
    const hintBefore = suggestionHint();
    expect(hintBefore, 'indicação de sugestão montada').toBeTruthy();
    expect(hintBefore!.className).not.toContain('invisible');
    expect(hintBefore!.getAttribute('aria-hidden')).not.toBe('true');

    await chooseSelectItem('#order-notice-kind', 'Pedido pronto');
    expect(kindTrigger().textContent).toContain('Pedido pronto');
    // Zero deslocamento: a indicação NÃO sai do fluxo — continua montada,
    // só invisível, reservando a mesma altura de antes da troca.
    const hintAfter = suggestionHint();
    expect(hintAfter, 'indicação continua montada após a troca').toBeTruthy();
    expect(hintAfter!.className).toContain('invisible');
    expect(hintAfter!.getAttribute('aria-hidden')).toBe('true');
  });

  it('sem sugestão aplicável, a microcópia NÃO é montada (nenhum espaço vazio reservado)', async () => {
    await mount(baseOrder); // pending sem pagamento → nenhuma sugestão
    expect(kindTrigger().textContent).toContain('Pedido pronto');
    expect(suggestionHint()).toBeUndefined();
    expect(bodyText()).not.toContain('Sugerido pelo status do pedido');
  });

  it('TEXTO EFETIVO por modo no envio: padrão abre a conversa SEM text=; com opt-in, abre COM o texto interpolado', async () => {
    const openSpy = vi.fn().mockReturnValue({});
    const originalOpen = window.open;
    (window as any).open = openSpy;
    (URL as any).createObjectURL = vi.fn(() => 'blob:mock');
    (URL as any).revokeObjectURL = vi.fn();
    setNavigator({ canShare: () => false, userAgent: 'desktop-test', clipboard: undefined });
    try {
      await mount(baseOrder);
      const sendButton = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Enviar aviso no WhatsApp'),
      )!;
      expect(sendButton).toBeTruthy();

      // Padrão (só a arte): fallback desktop baixa a arte e abre a conversa sem texto.
      await clickEl(sendButton);
      await flush();
      expect(openSpy).toHaveBeenCalledTimes(1);
      const urlImageOnly = String(openSpy.mock.calls[0][0]);
      expect(urlImageOnly).toContain('5511999998888');
      expect(urlImageOnly).not.toContain('text=');

      // Opt-in: a mesma conversa abre com o texto já interpolado.
      await clickEl(checkbox());
      await clickEl(sendButton);
      await flush();
      expect(openSpy).toHaveBeenCalledTimes(2);
      const urlWithText = String(openSpy.mock.calls[1][0]);
      expect(urlWithText).toContain('text=');
      expect(urlWithText).toContain(encodeURIComponent('Mariana Silva'));
    } finally {
      (window as any).open = originalOpen;
    }
  });

  it('REGRESSÃO (Codex #391): envio clicado com a pré-carga pendente que depois FALHA sai só com o texto, sem erro de "mensagem vazia"', async () => {
    const pendingFetch = deferred<any>();
    globalThis.fetch = vi.fn(() => pendingFetch.promise) as any;
    const openSpy = vi.fn().mockReturnValue({});
    const originalOpen = window.open;
    (window as any).open = openSpy;
    setNavigator({ canShare: () => false, userAgent: 'desktop-test', clipboard: undefined });
    try {
      // Modo padrão (só a arte, checkbox desmarcado) e pré-carga em voo:
      // no clique, a mensagem efetiva ainda seria vazia e a falha da arte
      // ainda não era conhecida.
      await mount(baseOrder);
      const sendButton = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Enviar aviso no WhatsApp'),
      )!;
      expect(sendButton).toBeTruthy();
      await clickEl(sendButton);

      // A pré-carga falha DURANTE a espera do handler de envio.
      await act(async () => {
        pendingFetch.resolve({ ok: false, blob: async () => new Blob([]) });
      });
      await flush();

      // O modo efetivo é resolvido após a falha: o envio cai para o
      // fallback só-texto com a mensagem do rascunho interpolada — a
      // conversa abre COM text=, em vez de bloquear com "mensagem vazia".
      expect(openSpy).toHaveBeenCalledTimes(1);
      const url = String(openSpy.mock.calls[0][0]);
      expect(url).toContain('5511999998888');
      expect(url).toContain('text=');
      expect(url).toContain(encodeURIComponent('Mariana Silva'));
    } finally {
      (window as any).open = originalOpen;
    }
  });
});
