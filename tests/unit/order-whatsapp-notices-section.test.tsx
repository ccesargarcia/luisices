// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderWhatsAppNoticesSection } from '../../src/app/components/orders/OrderWhatsAppNoticesSection';

const storageServiceMocks = vi.hoisted(() => ({
  uploadNoticeCustomImage: vi.fn(),
  uploadNoticeTemplateImage: vi.fn(),
  deleteNoticeTemplateImage: vi.fn(),
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: storageServiceMocks,
}));

const templateServiceMocks = vi.hoisted(() => ({
  listTemplates: vi.fn(),
  createTemplate: vi.fn(),
  deleteTemplate: vi.fn(),
}));
vi.mock('../../src/services/firebaseNoticeTemplateService', () => ({
  firebaseNoticeTemplateService: templateServiceMocks,
}));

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
  userId: 'user-1',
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
const buttonByText = (text: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
const slotImg = () => document.querySelector('section img') as HTMLImageElement | null;

/** Seleciona um arquivo no input (oculto) da imagem personalizada. */
async function pickCustomImageFile(file: File) {
  const input = document.querySelector('#order-notice-custom-image-file') as HTMLInputElement | null;
  expect(input, 'input de arquivo da imagem personalizada').toBeTruthy();
  Object.defineProperty(input!, 'files', { value: [file], configurable: true });
  await act(async () => {
    input!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}

const UPLOADED_URL =
  'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fuser-1%2Fwhatsapp-notices%2Fabc.webp?alt=media&token=t';
const UPLOAD_RESULT = { url: UPLOADED_URL, hash: 'a'.repeat(64), deduplicated: false, storagePath: 'users/user-1/whatsapp-notices/abc.webp' };
const checkbox = () => document.querySelector('#order-notice-send-with-text')!;
const textarea = () => document.querySelector('#order-notice-message') as HTMLTextAreaElement;
const kindTrigger = () => document.querySelector('#order-notice-kind')!;
const imageTrigger = () => document.querySelector('#order-notice-image')!;
const badgeTexts = () =>
  Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent?.trim());
const bodyText = () => document.body.textContent || '';

/** Contador das tentativas de upload da cópia: cada chamada do mock
 * gera o SEU sufixo, como o serviço real de Storage. */
let templateUploadAttempt = 0;
const attemptPath = (userId: string, templateId: string, attempt: number) =>
  `users/${userId}/whatsapp-notices/templates/${templateId}-${String(attempt).padStart(32, '0')}.webp`;

beforeEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = okFetch() as any;
  templateUploadAttempt = 0;
  // Padrão: nenhum modelo salvo — os testes de modelos configuram a lista.
  templateServiceMocks.listTemplates.mockResolvedValue([]);
  templateServiceMocks.deleteTemplate.mockResolvedValue(undefined);
  // Padrão do upload da cópia do modelo: caminho único por tentativa —
  // o ID determinístico que o componente derivou do nome mais o sufixo
  // da tentativa, como no serviço real de Storage.
  storageServiceMocks.uploadNoticeTemplateImage.mockImplementation(
    async (_file: File, userId: string, templateId: string) => {
      templateUploadAttempt += 1;
      return {
        url: UPLOADED_URL,
        path: attemptPath(userId, templateId, templateUploadAttempt),
      };
    },
  );
  storageServiceMocks.deleteNoticeTemplateImage.mockResolvedValue(undefined);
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
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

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

describe('Seção Avisos de WhatsApp — imagem personalizada enviada (upload com hash)', () => {
  it('o controle de envio só existe no Personalizado; sem imagem, a trava "Somente texto" continua', async () => {
    await mount(baseOrder);
    expect(document.querySelector('#order-notice-custom-image-file')).toBeNull();
    expect(buttonByText('Enviar imagem')).toBeUndefined();

    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    expect(document.querySelector('#order-notice-custom-image-file')).toBeTruthy();
    expect(buttonByText('Enviar imagem')).toBeTruthy();
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(badgeTexts()).toContain('Somente texto');
  });

  it('enviar uma imagem destrava os modos (padrão só-arte) e a prévia mostra a imagem enviada', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    const file = new File(['png'], 'minha-arte.png', { type: 'image/png' });
    await pickCustomImageFile(file);

    // O serviço é chamado com o arquivo e o userId dono do pedido.
    expect(storageServiceMocks.uploadNoticeCustomImage).toHaveBeenCalledTimes(1);
    expect(storageServiceMocks.uploadNoticeCustomImage).toHaveBeenCalledWith(file, 'user-1');

    // A imagem enviada vira a arte: prévia no slot e modos destravados.
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(bodyText()).toContain('Imagem personalizada ativa');
    expect(checkbox().getAttribute('data-state')).toBe('unchecked');
    expect(checkbox().hasAttribute('disabled')).toBe(false);
    expect(badgeTexts()).toContain('Só a arte');
    expect(textarea().disabled).toBe(true);
  });

  it('a imagem enviada SUBSTITUI a arte oficial; trocar a arte no seletor descarta a personalizada', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await chooseSelectItem('#order-notice-image', 'Pedido pronto');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');

    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(bodyText()).toContain('Imagem personalizada ativa');

    // Trocar a arte oficial no seletor limpa a personalizada (fonte única).
    await chooseSelectItem('#order-notice-image', 'Lembrete de retirada');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/lembrete-retirada.jpg');
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(badgeTexts()).toContain('Só a arte');
  });

  it('remover a imagem personalizada volta para a trava sem imagem', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(badgeTexts()).toContain('Só a arte');

    await clickEl(buttonByText('Remover')!);
    await flush();
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(slotImg()).toBeNull();
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(badgeTexts()).toContain('Somente texto');
  });

  it('REGRESSÃO (Codex #397): remover após upload com arte oficial escolhida antes volta a "Sem imagem" — a arte antiga NÃO ressurge', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    // A operadora escolhe uma arte oficial ANTES de enviar a própria.
    await chooseSelectItem('#order-notice-image', 'Pedido pronto');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');

    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(bodyText()).toContain('Imagem personalizada ativa');
    // Ativar o upload zera a escolha oficial: o seletor mostra "Sem imagem".
    expect(imageTrigger().textContent).toContain('Sem imagem');

    // Remover a personalizada cai no estado sem imagem de verdade — a arte
    // oficial escolhida antes do upload não pode ressurgir.
    await clickEl(buttonByText('Remover')!);
    await flush();
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(slotImg()).toBeNull();
    expect(imageTrigger().textContent).toContain('Sem imagem');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(badgeTexts()).toContain('Somente texto');
  });

  it('REGRESSÃO (Codex #397): trocar a arte com o upload em voo invalida o resultado — ele não sobrescreve a escolha mais nova', async () => {
    const pending = deferred<any>();
    storageServiceMocks.uploadNoticeCustomImage.mockReturnValue(pending.promise);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    // Upload começa e fica pendente (promessa sob controle do teste).
    const input = document.querySelector('#order-notice-custom-image-file') as HTMLInputElement;
    const file = new File(['png'], 'arte.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(storageServiceMocks.uploadNoticeCustomImage).toHaveBeenCalledTimes(1);

    // Com o upload AINDA em voo, a operadora escolhe uma arte oficial.
    await chooseSelectItem('#order-notice-image', 'Pedido pronto');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');

    // O upload tardio conclui: o resultado é descartado e a escolha mais
    // nova (arte oficial) continua sendo a arte vigente.
    await act(async () => {
      pending.resolve(UPLOAD_RESULT);
    });
    await flush();
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');
    expect(badgeTexts()).toContain('Só a arte');
    // E o botão de enviar imagem destravou (o upload não está mais "em voo").
    const uploadButton = buttonByText('Enviar imagem') as HTMLButtonElement | undefined;
    expect(uploadButton).toBeTruthy();
    expect(uploadButton!.disabled).toBe(false);
  });

  it('falha no upload mostra o erro na seção e não destrava nem quebra o restante', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockRejectedValue(
      new Error('Formato não suportado. Envie JPEG, PNG, WebP, GIF ou PDF.'),
    );
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['txt'], 'nota.png', { type: 'image/png' }));

    expect(bodyText()).toContain('Formato não suportado. Envie JPEG, PNG, WebP, GIF ou PDF.');
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(badgeTexts()).toContain('Somente texto');
    // O restante da seção segue utilizável: dá para escrever o texto do aviso.
    expect(textarea().disabled).toBe(false);
  });

  it('upload em voo de outro pedido não cai no pedido novo nem deixa o botão travado girando', async () => {
    const pending = deferred<any>();
    storageServiceMocks.uploadNoticeCustomImage.mockReturnValue(pending.promise);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    const input = document.querySelector('#order-notice-custom-image-file') as HTMLInputElement;
    const file = new File(['png'], 'arte.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Troca de pedido com o upload ainda em andamento.
    await act(async () => {
      root!.render(<OrderWhatsAppNoticesSection order={{ ...baseOrder, id: 'ord-2' }} />);
    });
    await flush();
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    const uploadButton = buttonByText('Enviar imagem') as HTMLButtonElement | undefined;
    expect(uploadButton).toBeTruthy();
    expect(uploadButton!.disabled).toBe(false);

    // O upload tardio do pedido anterior resolve: nada é ativado aqui.
    await act(async () => {
      pending.resolve(UPLOAD_RESULT);
    });
    await flush();
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(badgeTexts()).toContain('Somente texto');
  });

  it('trocar de pedido descarta a imagem personalizada do pedido anterior', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(bodyText()).toContain('Imagem personalizada ativa');

    // Remonta com outro pedido: o estado da seção renasce sem a imagem.
    if (root) act(() => root!.unmount());
    root = undefined;
    await mount({ ...baseOrder, id: 'ord-2' });
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    expect(bodyText()).not.toContain('Imagem personalizada ativa');
    expect(badgeTexts()).toContain('Somente texto');
  });
});

describe('Seção Avisos de WhatsApp — prévia completa da arte (lightbox)', () => {
  const enlargeButton = () =>
    document.querySelector('button[aria-label^="Ampliar imagem do aviso"]') as HTMLButtonElement | null;
  const lightbox = () =>
    Array.from(document.querySelectorAll('[data-slot="dialog-content"]')).find((el) =>
      el.querySelector('img'),
    ) as HTMLElement | undefined;
  const lightboxImg = () => lightbox()?.querySelector('img') as HTMLImageElement | null;

  it('a miniatura carregada é um botão de verdade, com o rótulo de ampliar', async () => {
    await mount(baseOrder);

    const button = enlargeButton();
    expect(button).toBeTruthy();
    expect(button!.getAttribute('aria-label')).toBe('Ampliar imagem do aviso Pedido pronto');
    // A miniatura continua cortada no slot (object-cover); quem mostra a
    // imagem inteira é a prévia ampliada.
    const thumb = button!.querySelector('img');
    expect(thumb?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');
    expect(thumb?.className).toContain('object-cover');
    expect(lightbox()).toBeUndefined();
  });

  it('clicar na miniatura abre a prévia com a imagem INTEIRA (object-contain), sobre o modal', async () => {
    await mount(baseOrder);
    await clickEl(enlargeButton()!);
    await flush();

    const box = lightbox();
    expect(box).toBeDefined();
    const img = lightboxImg();
    expect(img?.getAttribute('src')).toBe('/images/whatsapp-avisos/pedido-pronto.jpg');
    expect(img?.className).toContain('object-contain');
    expect(img?.className).not.toContain('object-cover');
    // A seção continua montada por baixo (o modal do pedido não fechou).
    expect(document.querySelector('section[aria-label="Avisos de WhatsApp do pedido"]')).toBeTruthy();
  });

  it('fechar pelo botão X devolve à seção com o estado preservado (seleção e modo)', async () => {
    await mount(baseOrder);
    // Estado que precisa sobreviver ao abre/fecha da prévia.
    await clickEl(checkbox());
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    await chooseSelectItem('#order-notice-kind', 'Lembrete de retirada');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/lembrete-retirada.jpg');

    await clickEl(enlargeButton()!);
    await flush();
    expect(lightbox()).toBeDefined();
    expect(lightboxImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/lembrete-retirada.jpg');

    const close = lightbox()!.querySelector('[data-slot="dialog-close"]') as HTMLElement;
    expect(close).toBeTruthy();
    await clickEl(close);
    await flush();

    expect(lightbox()).toBeUndefined();
    // Nada da seção se perdeu: seleção, arte e modo seguem os mesmos.
    expect(kindTrigger().textContent).toContain('Lembrete de retirada');
    expect(slotImg()?.getAttribute('src')).toBe('/images/whatsapp-avisos/lembrete-retirada.jpg');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(enlargeButton()).toBeTruthy();
  });

  it('Esc fecha só a prévia (a seção continua montada)', async () => {
    await mount(baseOrder);
    await clickEl(enlargeButton()!);
    await flush();
    expect(lightbox()).toBeDefined();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();

    expect(lightbox()).toBeUndefined();
    expect(document.querySelector('section[aria-label="Avisos de WhatsApp do pedido"]')).toBeTruthy();
  });

  it('sem arte carregada não há botão de ampliar (falha de carga e slot vazio)', async () => {
    globalThis.fetch = failFetch() as any;
    await mount({ ...baseOrder, id: 'ord-falha-2', status: 'completed', updatedAt: new Date().toISOString() });
    expect(bodyText()).toContain('A arte não carregou');
    expect(enlargeButton()).toBeNull();

    // Personalizado sem imagem: slot vazio (ícone), sem botão.
    globalThis.fetch = okFetch() as any;
    if (root) act(() => root!.unmount());
    root = undefined;
    await mount({ ...baseOrder, id: 'ord-custom' });
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    expect(enlargeButton()).toBeNull();
  });

  it('a prévia também vale para a imagem PERSONALIZADA enviada', async () => {
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(bodyText()).toContain('Imagem personalizada ativa');

    const button = enlargeButton();
    expect(button).toBeTruthy();
    await clickEl(button!);
    await flush();
    expect(lightboxImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(lightboxImg()?.className).toContain('object-contain');
  });
});

describe('Seção Avisos de WhatsApp — modelos salvos do Personalizado', () => {
  const SAVED_NATAL = {
    id: 'tpl-natal',
    name: 'Natal',
    text: 'Feliz Natal, {nome}! 🎄\n\nSeu pedido de {produto} está pronto para retirada.',
    image: null,
    createdAt: '2026-12-01T10:00:00.000Z',
  };
  const SAVED_MAES = {
    id: 'tpl-maes',
    name: 'Dia das Mães',
    text: 'Olá, {nome}! Seu pedido está pronto.',
    image: { url: UPLOADED_URL, path: 'users/user-1/whatsapp-notices/templates/tpl-maes.webp' },
    createdAt: '2026-12-02T10:00:00.000Z',
  };

  /** Digita num input/textarea controlado do React (setter nativo + evento input). */
  async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
    await act(async () => {
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
  }

  /** Abre o menu do tipo de aviso e devolve os textos dos itens, na ordem. */
  async function listKindMenuItems(): Promise<string[]> {
    await act(async () => {
      kindTrigger().dispatchEvent(pev('pointerdown'));
    });
    await flush();
    const items = Array.from(document.querySelectorAll('[data-slot="select-item"]')).map(
      (el) => el.textContent?.trim() ?? '',
    );
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();
    return items;
  }

  const nameInput = () => document.querySelector('#order-notice-template-name') as HTMLInputElement | null;
  const saveModelButton = () => buttonByText('Salvar modelo');

  /** Serviço de modelos com uma "base" mutável, como o Firestore real. */
  function mockTemplateStore(initial: any[]) {
    let stored = [...initial];
    templateServiceMocks.listTemplates.mockImplementation(async () => [...stored]);
    templateServiceMocks.createTemplate.mockImplementation(async (_userId: string, input: any) => {
      const created = {
        id: `tpl-${stored.length + 1}-${input.name}`,
        name: input.name,
        text: input.text,
        image: input.image ?? null,
        createdAt: null,
      };
      stored = [...stored, created];
      return created;
    });
    templateServiceMocks.deleteTemplate.mockImplementation(async (_userId: string, template: any) => {
      stored = stored.filter((t) => t.id !== template.id);
    });
    return () => stored;
  }

  it('o menu lista os modelos salvos PELO NOME, entre os fixos e o "Novo personalizado…"', async () => {
    templateServiceMocks.listTemplates.mockResolvedValue([SAVED_NATAL, SAVED_MAES]);
    await mount(baseOrder);

    expect(templateServiceMocks.listTemplates).toHaveBeenCalledWith('user-1');
    expect(await listKindMenuItems()).toEqual([
      'Pedido pronto',
      'Lembrete de retirada',
      'Pagamento recebido',
      'Natal',
      'Dia das Mães',
      'Novo personalizado…',
    ]);
  });

  it('selecionar um modelo carrega o texto dele (interpolado) e some o bloco de escolha de arte', async () => {
    templateServiceMocks.listTemplates.mockResolvedValue([SAVED_NATAL, SAVED_MAES]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');

    expect(kindTrigger().textContent).toContain('Natal');
    // Sem imagem no modelo: trava "Somente texto", caixa habilitada com o texto do modelo.
    expect(badgeTexts()).toContain('Somente texto');
    expect(checkbox().getAttribute('data-state')).toBe('checked');
    expect(checkbox().hasAttribute('disabled')).toBe(true);
    expect(textarea().disabled).toBe(false);
    expect(textarea().value).toContain('Feliz Natal, Mariana Silva!');
    expect(textarea().value).toContain('Agenda Personalizada 2026');
    // A arte é a do modelo (nenhuma): o bloco de escolha/envio de imagem não existe.
    expect(document.querySelector('#order-notice-image')).toBeNull();
    expect(document.querySelector('#order-notice-custom-image-file')).toBeNull();
    expect(bodyText()).toContain('Modelo salvo — editar o texto vale só para este envio');
    expect(buttonByText('Excluir modelo')).toBeTruthy();
  });

  it('modelo COM imagem: a arte do modelo vira a arte da seção e destrava os modos', async () => {
    templateServiceMocks.listTemplates.mockResolvedValue([SAVED_NATAL, SAVED_MAES]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Dia das Mães');

    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(checkbox().getAttribute('data-state')).toBe('unchecked');
    expect(checkbox().hasAttribute('disabled')).toBe(false);
    expect(badgeTexts()).toContain('Só a arte');
    const enlarge = document.querySelector('button[aria-label^="Ampliar imagem do aviso"]');
    expect(enlarge?.getAttribute('aria-label')).toBe('Ampliar imagem do aviso Dia das Mães');
  });

  it('editar o texto do envio NÃO altera o modelo salvo (remontar mostra o texto original)', async () => {
    templateServiceMocks.listTemplates.mockResolvedValue([SAVED_NATAL]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');
    expect(textarea().value).toContain('Feliz Natal, Mariana Silva!');

    await typeInto(textarea(), 'Texto mexido só para este envio');
    expect(textarea().value).toBe('Texto mexido só para este envio');
    expect(templateServiceMocks.createTemplate).not.toHaveBeenCalled();

    // Remonta a seção (novo modal): o modelo continua com o texto original.
    if (root) act(() => root!.unmount());
    root = undefined;
    await mount({ ...baseOrder, id: 'ord-2' });
    await chooseSelectItem('#order-notice-kind', 'Natal');
    expect(textarea().value).toContain('Feliz Natal, Mariana Silva!');
    expect(textarea().value).not.toContain('Texto mexido');
  });

  it('CRIAR: "Novo personalizado…" + nome + texto → salvar chama o serviço e o modelo entra SELECIONADO na lista', async () => {
    const getStored = mockTemplateStore([]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    await typeInto(nameInput()!, 'Volta às aulas');
    await typeInto(textarea(), 'Olá, {nome}! Seu material de {produto} está pronto.');
    await clickEl(saveModelButton()!);
    await flush();

    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Volta às aulas',
      text: 'Olá, {nome}! Seu material de {produto} está pronto.',
      image: null,
    });
    expect(getStored()).toHaveLength(1);
    // Já selecionado: o gatilho mostra o nome e a caixa traz o texto do modelo.
    expect(kindTrigger().textContent).toContain('Volta às aulas');
    expect(textarea().value).toContain('Olá, Mariana Silva!');
    expect(await listKindMenuItems()).toContain('Volta às aulas');
  });

  it('CRIAR com imagem enviada: o modelo guarda a imagem (texto pode ficar vazio)', async () => {
    mockTemplateStore([]);
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(bodyText()).toContain('Imagem personalizada ativa');

    await typeInto(nameInput()!, 'Aniversário');
    await clickEl(saveModelButton()!);
    await flush();

    // A imagem gravada no modelo é a CÓPIA PRÓPRIA da tentativa: o
    // salvamento subiu o arquivo retido para o caminho único dela —
    // o ID determinístico do nome ('Aniversário' → anivers_c3_a1rio)
    // mais o sufixo da tentativa.
    expect(storageServiceMocks.uploadNoticeTemplateImage).toHaveBeenCalledWith(
      expect.any(File),
      'user-1',
      'anivers_c3_a1rio',
    );
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Aniversário',
      text: '',
      image: {
        url: UPLOADED_URL,
        path: 'users/user-1/whatsapp-notices/templates/anivers_c3_a1rio-' + '0'.repeat(31) + '1.webp',
      },
    });
    // Selecionado ao salvar: a arte do modelo aparece no slot.
    expect(kindTrigger().textContent).toContain('Aniversário');
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
  });

  it('REGRESSÃO (Codex #402): com o upload da imagem EM ANDAMENTO, "Salvar modelo" não salva — o modelo nasceria sem a imagem, sem conserto', async () => {
    mockTemplateStore([]);
    const upload = deferred<any>();
    storageServiceMocks.uploadNoticeCustomImage.mockReturnValue(upload.promise);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(nameInput()!, 'Natal');
    await typeInto(textarea(), 'Feliz Natal, {nome}!');

    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    // Upload em voo: o botão está desabilitado E, mesmo que um clique
    // chegue ao handler, a guarda dele impede a gravação sem a imagem.
    expect(bodyText()).toContain('Aguarde o envio da imagem terminar para salvar');
    expect(saveModelButton()!.hasAttribute('disabled')).toBe(true);
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).not.toHaveBeenCalled();

    // Upload concluído: salvar destrava e o modelo nasce COM a imagem.
    await act(async () => {
      upload.resolve(UPLOAD_RESULT);
    });
    await flush();
    expect(saveModelButton()!.hasAttribute('disabled')).toBe(false);
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Natal',
      text: 'Feliz Natal, {nome}!',
      image: {
        url: UPLOADED_URL,
        path: 'users/user-1/whatsapp-notices/templates/natal-' + '0'.repeat(31) + '1.webp',
      },
    });
  });

  it('REGRESSÃO (Codex #402): com o SALVAMENTO do modelo EM ANDAMENTO, alterar a imagem é bloqueado — o upload novo seria descartado ao fim do salvamento', async () => {
    // Loja mutável como a do serviço real: o modelo criado entra na
    // lista que a recarga pós-salvamento lê.
    let stored: any[] = [];
    templateServiceMocks.listTemplates.mockImplementation(async () => [...stored]);
    const saving = deferred<null>();
    templateServiceMocks.createTemplate.mockImplementation((_userId: string, input: any) => {
      const created = {
        id: 'tpl-natal',
        name: input.name,
        text: input.text,
        image: input.image ?? null,
        createdAt: null,
      };
      return saving.promise.then(() => {
        stored = [...stored, created];
        return created;
      });
    });
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    // Imagem enviada ANTES de salvar: os controles viram Trocar/Remover.
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    expect(storageServiceMocks.uploadNoticeCustomImage).toHaveBeenCalledTimes(1);
    expect(bodyText()).toContain('Imagem personalizada ativa');
    await typeInto(nameInput()!, 'Natal');

    // Salvar entra em voo e fica pendurado na promessa do serviço.
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Natal',
      text: '',
      image: {
        url: UPLOADED_URL,
        path: 'users/user-1/whatsapp-notices/templates/natal-' + '0'.repeat(31) + '1.webp',
      },
    });

    // Durante o salvamento, TODOS os controles de alteração da imagem
    // estão desabilitados (é o inverso da guarda do upload em voo)…
    const swapButton = buttonByText('Trocar imagem') as HTMLButtonElement | undefined;
    const removeButton = buttonByText('Remover') as HTMLButtonElement | undefined;
    const fileInput = document.querySelector('#order-notice-custom-image-file') as HTMLInputElement;
    expect(swapButton!.hasAttribute('disabled')).toBe(true);
    expect(removeButton!.hasAttribute('disabled')).toBe(true);
    expect(fileInput.hasAttribute('disabled')).toBe(true);
    // …e mesmo um change disparado direto no input é ignorado pela
    // guarda do handler: nenhum upload novo começa (ele seria descartado
    // pelo incremento de geração ao fim do salvamento, e o modelo
    // persistiria com a imagem anterior). O upload AVULSO continua em 1
    // (o do envio inicial): o upload que o salvamento faz é o da CÓPIA
    // do modelo, outro método (uploadNoticeTemplateImage) — e o change
    // bloqueado não anda nenhum dos dois contadores.
    await pickCustomImageFile(new File(['png'], 'outra.png', { type: 'image/png' }));
    expect(storageServiceMocks.uploadNoticeCustomImage).toHaveBeenCalledTimes(1);

    // Salvamento conclui: a seleção cai no modelo criado, com a imagem.
    await act(async () => {
      saving.resolve(null);
    });
    await flush();
    expect(kindTrigger().textContent).toContain('Natal');
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);

    // De volta ao editor, alterar a imagem volta a funcionar.
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    expect((buttonByText('Enviar imagem') as HTMLButtonElement).hasAttribute('disabled')).toBe(false);
    await pickCustomImageFile(new File(['png'], 'nova.png', { type: 'image/png' }));
    expect(storageServiceMocks.uploadNoticeCustomImage).toHaveBeenCalledTimes(2);
  });

  it('REGRESSÃO (Codex #402): se a RECARGA da lista falhar logo após salvar, o modelo criado continua selecionado com a arte e o texto DELE — nunca a arte oficial', async () => {
    const created = {
      id: 'tpl-criado',
      name: 'Natal',
      text: 'Feliz Natal, {nome}!',
      image: {
        url: UPLOADED_URL,
        path: 'users/user-1/whatsapp-notices/templates/natal-' + '0'.repeat(31) + '1.webp',
      },
      createdAt: null,
    };
    // A carga da montagem funciona; TODA leitura depois disso falha —
    // inclusive a recarga que o salvamento dispara.
    templateServiceMocks.listTemplates
      .mockResolvedValueOnce([])
      .mockRejectedValue(new Error('firestore indisponível'));
    templateServiceMocks.createTemplate.mockResolvedValue(created);
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);

    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();

    // A degradação da recarga aparece, MAS o modelo recém-criado foi
    // preservado no estado local: segue selecionado, na lista e com a
    // imagem DELE no slot (no código antigo, o slot caía na arte oficial
    // de "Pedido pronto" e a mensagem ficava vazia).
    expect(bodyText()).toContain('Não foi possível carregar seus modelos salvos');
    expect(kindTrigger().textContent).toContain('Natal');
    expect(await listKindMenuItems()).toContain('Natal');
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(badgeTexts()).toContain('Só a arte');
  });

  it('nome DUPLICADO (mesmo com caixa diferente) é bloqueado com mensagem clara e NÃO chama o serviço', async () => {
    templateServiceMocks.listTemplates.mockResolvedValue([SAVED_NATAL]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    await typeInto(nameInput()!, 'natal');
    await typeInto(textarea(), 'Outro texto qualquer');
    await clickEl(saveModelButton()!);
    await flush();

    expect(bodyText()).toContain('Já existe um modelo chamado "Natal". Escolha outro nome.');
    expect(templateServiceMocks.createTemplate).not.toHaveBeenCalled();
  });

  it('salvar sem nome ou sem texto (e sem imagem) mostra o erro e NÃO chama o serviço', async () => {
    mockTemplateStore([]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');

    await typeInto(textarea(), 'Texto sem nome de modelo');
    await clickEl(saveModelButton()!);
    await flush();
    expect(bodyText()).toContain('Dê um nome ao modelo para salvá-lo.');
    expect(templateServiceMocks.createTemplate).not.toHaveBeenCalled();

    await typeInto(nameInput()!, 'Sem texto');
    await typeInto(textarea(), '');
    await clickEl(saveModelButton()!);
    await flush();
    expect(bodyText()).toContain('Escreva o texto do aviso ou envie uma imagem para salvar o modelo.');
    expect(templateServiceMocks.createTemplate).not.toHaveBeenCalled();
  });

  it('EXCLUIR: confirmar apaga o modelo, ele some da lista e a seleção volta ao aviso fixo', async () => {
    mockTemplateStore([SAVED_NATAL, SAVED_MAES]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');
    expect(buttonByText('Excluir modelo')).toBeTruthy();

    await clickEl(buttonByText('Excluir modelo')!);
    await flush();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog, 'confirmação de exclusão aberta').toBeTruthy();
    expect(dialog!.textContent).toContain('Natal');

    const confirm = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Excluir',
    )!;
    await clickEl(confirm);
    await flush();

    expect(templateServiceMocks.deleteTemplate).toHaveBeenCalledWith('user-1', SAVED_NATAL);
    expect(kindTrigger().textContent).toContain('Pedido pronto');
    const items = await listKindMenuItems();
    expect(items).not.toContain('Natal');
    expect(items).toContain('Dia das Mães');
  });

  it('cancelar a exclusão mantém o modelo e a seleção', async () => {
    mockTemplateStore([SAVED_NATAL]);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');

    await clickEl(buttonByText('Excluir modelo')!);
    await flush();
    const dialog = document.querySelector('[role="alertdialog"]');
    const cancel = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cancelar',
    )!;
    await clickEl(cancel);
    await flush();

    expect(templateServiceMocks.deleteTemplate).not.toHaveBeenCalled();
    expect(kindTrigger().textContent).toContain('Natal');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('ERRO ao carregar os modelos degrada: fixos e o editor continuam, com o aviso discreto', async () => {
    templateServiceMocks.listTemplates.mockRejectedValue(new Error('firestore indisponível'));
    await mount(baseOrder);

    expect(bodyText()).toContain('Não foi possível carregar seus modelos salvos');
    expect(await listKindMenuItems()).toEqual([
      'Pedido pronto',
      'Lembrete de retirada',
      'Pagamento recebido',
      'Novo personalizado…',
    ]);
    // A seção segue utilizável: dá para abrir o editor e escrever.
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    expect(nameInput()).toBeTruthy();
    expect(textarea().disabled).toBe(false);
  });

  it('REGRESSÃO (revisor interno #402): salvamento EM VOO × troca de pedido — a conclusão tardia NÃO cai sobre o pedido novo', async () => {
    // Porte do teste do revisor interno: o salvamento não tinha a
    // guarda de dono/geração que o upload e a carga da lista já têm.
    const pending = deferred<any>();
    templateServiceMocks.createTemplate.mockImplementation(() => pending.promise);
    const otherOrder = {
      ...baseOrder,
      id: 'ord-2',
      orderNumber: '2026-0002',
      customerName: 'Outra Cliente',
    };
    /** Re-renderiza a MESMA seção com outro pedido (a troca dentro do modal aberto). */
    const rerenderOrder = async (order: any) => {
      await act(async () => {
        root!.render(<OrderWhatsAppNoticesSection order={order} />);
      });
      await flush();
    };

    // Pedido 1: abre o editor, escreve texto e nome e clica em Salvar
    // (a criação fica EM VOO, pendente no serviço).
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Texto do aviso do pedido 1');
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);

    // A operadora TROCA de pedido com o salvamento em voo e começa a
    // compor outro aviso no pedido 2.
    await rerenderOrder(otherOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Rascunho do pedido 2');
    await typeInto(nameInput()!, 'Páscoa');

    // SÓ AGORA a criação do pedido 1 conclui.
    const created = { id: 'tpl-natal', name: 'Natal', text: 'Texto do aviso do pedido 1', image: null, createdAt: null };
    templateServiceMocks.listTemplates.mockResolvedValue([created]);
    await act(async () => {
      pending.resolve(created);
    });
    await flush();

    // Contrato: o pedido 2 não pode ser contaminado pela conclusão
    // tardia — nem a seleção, nem o que a operadora digitou nele. (O
    // modelo entra na lista do dono de qualquer forma: ele é do dono,
    // não do pedido.)
    expect(kindTrigger().textContent, 'a seleção do pedido 2 continua no editor').toContain('Novo personalizado');
    expect(textarea().value, 'o texto digitado no pedido 2 sobrevive').toBe('Rascunho do pedido 2');
    expect(nameInput()?.value, 'o nome digitado no pedido 2 sobrevive').toBe('Páscoa');
  });

  it('REGRESSÃO (desenho simplificado #402): cada salvamento sobe a CÓPIA PRÓPRIA da tentativa para o caminho único dela — e salvar DEPOIS de excluir o modelo anterior, da mesma imagem-fonte, funciona normalmente', async () => {
    // No desenho anterior, o modelo referenciava o objeto COMPARTILHADO
    // por hash do upload avulso, e a exclusão de outro modelo podia
    // apagar esse objeto entre montar e salvar (o achado A1 do revisor
    // interno). No desenho simplificado, a imagem do modelo só nasce
    // NO salvamento, do arquivo retido no editor, num caminho que é só
    // daquela tentativa (ID do nome + sufixo único) — a corrida some
    // por construção, e é isso que este teste trava.
    const getStored = mockTemplateStore([]);
    const arte = new File(['png'], 'arte.png', { type: 'image/png' });
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);

    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(arte);
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();

    expect(storageServiceMocks.uploadNoticeTemplateImage).toHaveBeenCalledWith(arte, 'user-1', 'natal');
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Natal',
      text: '',
      image: { url: UPLOADED_URL, path: 'users/user-1/whatsapp-notices/templates/natal-' + '0'.repeat(31) + '1.webp' },
    });
    expect(kindTrigger().textContent).toContain('Natal');
    const natalDisplayed = getStored()[0];

    // A operadora EXCLUI esse modelo (a exclusão apaga a cópia dele —
    // semântica provada na suíte do serviço)…
    await clickEl(buttonByText('Excluir modelo')!);
    await flush();
    const dialog = document.querySelector('[role="alertdialog"]');
    const confirm = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Excluir',
    )!;
    await clickEl(confirm);
    await flush();
    expect(templateServiceMocks.deleteTemplate).toHaveBeenCalledWith('user-1', natalDisplayed);
    expect(getStored()).toHaveLength(0);

    // …e salva OUTRO modelo a partir da MESMA imagem-fonte: funciona
    // normalmente, e a cópia do novo modelo vai para o caminho único
    // DELE — o caminho do modelo excluído não é reaproveitado nem faz
    // falta.
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(arte);
    await typeInto(nameInput()!, 'Páscoa');
    await clickEl(saveModelButton()!);
    await flush();

    expect(storageServiceMocks.uploadNoticeTemplateImage).toHaveBeenCalledWith(arte, 'user-1', 'p_c3_a1scoa');
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Páscoa',
      text: '',
      image: { url: UPLOADED_URL, path: 'users/user-1/whatsapp-notices/templates/p_c3_a1scoa-' + '0'.repeat(31) + '2.webp' },
    });
    expect(kindTrigger().textContent).toContain('Páscoa');
  });

  it('REGRESSÃO (Codex #402): criação REJEITADA depois do upload apaga a PRÓPRIA cópia em melhor esforço — a tentativa não deixa órfão', async () => {
    // Bucket falso: o upload da tentativa escreve no caminho único
    // dela e a limpeza da tentativa apaga exatamente esse caminho.
    const bucket = new Map<string, string>();
    storageServiceMocks.uploadNoticeTemplateImage.mockImplementation(
      async (file: File, userId: string, templateId: string) => {
        templateUploadAttempt += 1;
        const path = attemptPath(userId, templateId, templateUploadAttempt);
        bucket.set(path, file.name);
        return { url: UPLOADED_URL, path };
      },
    );
    storageServiceMocks.deleteNoticeTemplateImage.mockImplementation(async (path: string) => {
      bucket.delete(path);
    });
    // A lista desta aba está desatualizada (não mostra o modelo que já
    // existe), então quem rejeita é a criação — DEPOIS do upload.
    templateServiceMocks.createTemplate.mockRejectedValue(
      new Error('Já existe um modelo chamado "Natal". Escolha outro nome.'),
    );
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);

    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();

    const attempt = attemptPath('user-1', 'natal', 1);
    expect(storageServiceMocks.deleteNoticeTemplateImage).toHaveBeenCalledTimes(1);
    expect(storageServiceMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(attempt);
    expect(bucket.size).toBe(0);
    expect(bodyText()).toContain('Já existe um modelo chamado "Natal". Escolha outro nome.');
  });

  it('REGRESSÃO (Codex #402): se a limpeza da cópia da tentativa rejeitada FALHAR, o órfão é o caminho dela e nenhum documento o referencia — o erro exibido continua sendo o da criação', async () => {
    const bucket = new Map<string, string>();
    storageServiceMocks.uploadNoticeTemplateImage.mockImplementation(
      async (file: File, userId: string, templateId: string) => {
        templateUploadAttempt += 1;
        const path = attemptPath(userId, templateId, templateUploadAttempt);
        bucket.set(path, file.name);
        return { url: UPLOADED_URL, path };
      },
    );
    storageServiceMocks.deleteNoticeTemplateImage.mockRejectedValue(new Error('storage indisponível'));
    templateServiceMocks.createTemplate.mockRejectedValue(
      new Error('Já existe um modelo chamado "Natal". Escolha outro nome.'),
    );
    storageServiceMocks.uploadNoticeCustomImage.mockResolvedValue(UPLOAD_RESULT);

    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await pickCustomImageFile(new File(['png'], 'arte.png', { type: 'image/png' }));
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();

    const attempt = attemptPath('user-1', 'natal', 1);
    // O órfão é exatamente o caminho desta tentativa — e, como a
    // criação foi rejeitada, documento nenhum aponta para ele.
    expect(bucket.get(attempt)).toBe('arte.png');
    expect(bucket.size).toBe(1);
    expect(bodyText()).toContain('Já existe um modelo chamado "Natal". Escolha outro nome.');
    expect(bodyText()).not.toContain('storage indisponível');
  });

  it('REGRESSÃO (Codex #402): trocar de pedido DURANTE a recarga pendente do salvamento — a conclusão tardia não limpa o editor nem seleciona o modelo no pedido novo', async () => {
    const created = { id: 'tpl-natal', name: 'Natal', text: 'Feliz Natal, {nome}!', image: null, createdAt: null };
    const reload = deferred<any[]>();
    templateServiceMocks.listTemplates
      .mockResolvedValueOnce([])
      .mockImplementation(() => reload.promise);
    templateServiceMocks.createTemplate.mockResolvedValue(created);
    const otherOrder = { ...baseOrder, id: 'ord-2', orderNumber: '2026-0002', customerName: 'Outra Cliente' };
    const rerenderOrder = async (order: any) => {
      await act(async () => {
        root!.render(<OrderWhatsAppNoticesSection order={order} />);
      });
      await flush();
    };

    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Feliz Natal, {nome}!');
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();
    // A criação concluiu e a RECARGA está pendente: é esse await que a
    // troca de pedido atravessa.
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);
    expect(templateServiceMocks.listTemplates).toHaveBeenCalledTimes(2);

    await rerenderOrder(otherOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Rascunho do pedido 2');
    await typeInto(nameInput()!, 'Páscoa');

    await act(async () => {
      reload.resolve([created]);
    });
    await flush();

    // A revalidação DEPOIS do await barra a conclusão antiga: editor
    // do pedido novo intacto, sem seleção do modelo do pedido anterior.
    expect(kindTrigger().textContent).toContain('Novo personalizado');
    expect(textarea().value).toBe('Rascunho do pedido 2');
    expect(nameInput()?.value).toBe('Páscoa');
  });

  it('REGRESSÃO (Codex #402): trocar de TENANT durante a recarga pendente, com a recarga antiga voltando false — nenhum modelo do tenant anterior entra na lista atual', async () => {
    const created = { id: 'tpl-natal', name: 'Natal', text: 'Feliz Natal, {nome}!', image: null, createdAt: null };
    const tenant2Template = { id: 'tpl-ano-novo', name: 'Ano Novo', text: 'Feliz ano novo, {nome}!', image: null, createdAt: null };
    const reload = deferred<any[]>();
    let user1Loads = 0;
    templateServiceMocks.listTemplates.mockImplementation(async (ownerId: string) => {
      if (ownerId === 'user-2') return [tenant2Template];
      user1Loads += 1;
      if (user1Loads === 1) return [];
      return reload.promise;
    });
    templateServiceMocks.createTemplate.mockResolvedValue(created);
    const rerenderOrder = async (order: any) => {
      await act(async () => {
        root!.render(<OrderWhatsAppNoticesSection order={order} />);
      });
      await flush();
    };

    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Feliz Natal, {nome}!');
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);

    // MESMO pedido, outro tenant (userId muda, o id do pedido não):
    // a geração do salvamento não avança — quem barra a conclusão é a
    // revalidação do DONO depois do await.
    await rerenderOrder({ ...baseOrder, userId: 'user-2' });
    await typeInto(textarea(), 'Rascunho do tenant 2');
    await typeInto(nameInput()!, 'Páscoa');

    // A recarga do tenant anterior volta FALHANDO (false): no código
    // anterior, a reinclusão injetava o modelo do tenant 1 na lista do
    // tenant 2 e a conclusão limpava/selecionava sobre esta tela.
    await act(async () => {
      reload.reject(new Error('firestore indisponível'));
    });
    await flush();

    expect(kindTrigger().textContent).toContain('Novo personalizado');
    expect(textarea().value).toBe('Rascunho do tenant 2');
    expect(nameInput()?.value).toBe('Páscoa');
    const items = await listKindMenuItems();
    expect(items).toContain('Ano Novo');
    expect(items).not.toContain('Natal');
  });

  it('REGRESSÃO (Codex #402): exclusão EM VOO × troca de pedido — a conclusão tardia NÃO reseta a seleção nem o editor do pedido novo', async () => {
    // O furo simétrico ao do salvamento, no caminho da EXCLUSÃO: a
    // conclusão não tinha guarda nenhuma — com o deleteTemplate
    // pendente, trocar de pedido fazia a conclusão tardia resetar a
    // seleção do pedido NOVO e recarregar a lista por cima dele.
    const pending = deferred<void>();
    templateServiceMocks.listTemplates.mockResolvedValue([SAVED_NATAL, SAVED_MAES]);
    templateServiceMocks.deleteTemplate.mockImplementation(() => pending.promise);
    const otherOrder = {
      ...baseOrder,
      id: 'ord-2',
      orderNumber: '2026-0002',
      customerName: 'Outra Cliente',
    };
    const rerenderOrder = async (order: any) => {
      await act(async () => {
        root!.render(<OrderWhatsAppNoticesSection order={order} />);
      });
      await flush();
    };

    // Pedido 1: seleciona o modelo e confirma a exclusão — o serviço
    // fica EM VOO, pendente.
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');
    await clickEl(buttonByText('Excluir modelo')!);
    await flush();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog, 'confirmação de exclusão aberta').toBeTruthy();
    const confirm = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Excluir',
    )!;
    await clickEl(confirm);
    await flush();
    expect(templateServiceMocks.deleteTemplate).toHaveBeenCalledTimes(1);
    expect(templateServiceMocks.deleteTemplate).toHaveBeenCalledWith('user-1', SAVED_NATAL);

    // A operadora TROCA de pedido com a exclusão em voo e começa a
    // compor outro aviso no pedido 2.
    await rerenderOrder(otherOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Rascunho do pedido 2');
    await typeInto(nameInput()!, 'Páscoa');

    // SÓ AGORA a exclusão do pedido 1 conclui.
    await act(async () => {
      pending.resolve();
    });
    await flush();

    // Contrato: a conclusão descartada não reseta a seleção nem limpa
    // o que a operadora está compondo no pedido novo. (A exclusão em
    // si aconteceu no serviço — ela é do dono, não do pedido.)
    expect(kindTrigger().textContent, 'a seleção do pedido 2 continua no editor').toContain('Novo personalizado');
    expect(textarea().value, 'o texto digitado no pedido 2 sobrevive').toBe('Rascunho do pedido 2');
    expect(nameInput()?.value, 'o nome digitado no pedido 2 sobrevive').toBe('Páscoa');
  });

  it('REGRESSÃO (Codex #402): exclusão EM VOO × troca de TENANT — a conclusão tardia NÃO recarrega a lista com o dono antigo nem toca na tela atual', async () => {
    // Pior que a troca de pedido: a conclusão antiga chamava
    // loadSavedTemplates com o dono ANTERIOR — essa chamada reivindica
    // o ref de dono da carga, a resposta passa pela guarda e a lista
    // do tenant anterior SUBSTITUI a do tenant atual na tela.
    const pending = deferred<void>();
    const tenant2Template = { id: 'tpl-ano-novo', name: 'Ano Novo', text: 'Feliz ano novo, {nome}!', image: null, createdAt: null };
    templateServiceMocks.listTemplates.mockImplementation(async (ownerId: string) =>
      ownerId === 'user-2' ? [tenant2Template] : [SAVED_NATAL],
    );
    templateServiceMocks.deleteTemplate.mockImplementation(() => pending.promise);
    const rerenderOrder = async (order: any) => {
      await act(async () => {
        root!.render(<OrderWhatsAppNoticesSection order={order} />);
      });
      await flush();
    };

    // Tenant 1 (user-1): seleciona o modelo dele e confirma a
    // exclusão — pendente no serviço.
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');
    await clickEl(buttonByText('Excluir modelo')!);
    await flush();
    const dialog = document.querySelector('[role="alertdialog"]');
    const confirm = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Excluir',
    )!;
    await clickEl(confirm);
    await flush();
    expect(templateServiceMocks.deleteTemplate).toHaveBeenCalledWith('user-1', SAVED_NATAL);

    // MESMO pedido, outro tenant (userId muda, o id do pedido não): a
    // geração da exclusão não avança — quem barra a conclusão é a
    // revalidação do DONO EXIBIDO depois do await. A seção do tenant 2
    // carrega a lista DELE e a operadora seleciona o modelo dele.
    await rerenderOrder({ ...baseOrder, userId: 'user-2' });
    await chooseSelectItem('#order-notice-kind', 'Ano Novo');
    expect(kindTrigger().textContent).toContain('Ano Novo');
    const user1LoadsBeforeResolve = templateServiceMocks.listTemplates.mock.calls.filter(
      (call: any[]) => call[0] === 'user-1',
    ).length;

    // SÓ AGORA a exclusão do tenant 1 conclui.
    await act(async () => {
      pending.resolve();
    });
    await flush();

    // Nenhuma recarga com o dono antigo foi disparada pela conclusão,
    // a seleção do tenant atual sobrevive e a lista continua sendo a
    // DELE (o modelo do tenant 1 não aparece).
    const user1LoadsAfterResolve = templateServiceMocks.listTemplates.mock.calls.filter(
      (call: any[]) => call[0] === 'user-1',
    ).length;
    expect(user1LoadsAfterResolve, 'nenhuma recarga com o dono antigo depois da troca').toBe(user1LoadsBeforeResolve);
    expect(kindTrigger().textContent, 'a seleção do tenant atual sobrevive').toContain('Ano Novo');
    const items = await listKindMenuItems();
    expect(items).toContain('Ano Novo');
    expect(items).not.toContain('Natal');
  });

  it('REGRESSÃO (Codex #402): carga inicial PENDENTE × salvamento conclui e recarrega × carga inicial resolve POR ÚLTIMO — a lista mantém o modelo criado e a seleção fica nele', async () => {
    // As respostas da carga eram guardadas só pelo DONO: duas cargas
    // do MESMO dono se entrelaçam e a ANTIGA, resolvendo por último,
    // sobrescrevia a lista com a leitura de antes da criação — o
    // modelo recém-criado sumia e o efeito de correção trocava a
    // seleção pro aviso fixo sugerido. A guarda agora é por GERAÇÃO de
    // carga: só a mais recente aplica lista e estado.
    const created = { id: 'tpl-natal', name: 'Natal', text: 'Feliz Natal, {nome}!', image: null, createdAt: null };
    const initialLoad = deferred<any[]>();
    const reloadLoad = deferred<any[]>();
    let loads = 0;
    templateServiceMocks.listTemplates.mockImplementation(() => {
      loads += 1;
      return loads === 1 ? initialLoad.promise : reloadLoad.promise;
    });
    templateServiceMocks.createTemplate.mockResolvedValue(created);

    // Monta com a carga inicial PENDENTE (a lista ainda não voltou).
    await mount(baseOrder);
    expect(templateServiceMocks.listTemplates).toHaveBeenCalledTimes(1);

    // A operadora não espera a lista: abre o editor, compõe e SALVA.
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Feliz Natal, {nome}!');
    await typeInto(nameInput()!, 'Natal');
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);
    // A criação concluiu e a RECARGA pós-salvamento foi disparada:
    // ela é a carga mais recente; a inicial ficou superada.
    expect(templateServiceMocks.listTemplates).toHaveBeenCalledTimes(2);

    // A recarga conclui PRIMEIRO, já com o modelo novo: a conclusão
    // do salvamento seleciona o modelo.
    await act(async () => {
      reloadLoad.resolve([created]);
    });
    await flush();
    expect(kindTrigger().textContent).toContain('Natal');

    // SÓ AGORA a carga inicial resolve, com a lista de ANTES da
    // criação (sem o modelo). Superada, é descartada sem tocar na
    // lista nem na seleção.
    await act(async () => {
      initialLoad.resolve([]);
    });
    await flush();
    expect(kindTrigger().textContent, 'a seleção continua no modelo criado').toContain('Natal');
    expect(await listKindMenuItems(), 'o modelo criado continua na lista').toContain('Natal');
  });

  it('REGRESSÃO (Codex #402): com o SALVAMENTO pendente, os campos de nome e de texto do editor NÃO aceitam edição — o digitado na espera seria descartado em silêncio pela conclusão', async () => {
    // A caixa de texto do editor continuava habilitada durante
    // savingTemplate: a operadora seguia digitando e a conclusão
    // limpava a caixa e selecionava o modelo com o texto capturado no
    // clique. O padrão da seção é TRAVAR os controles durante o
    // salvamento (foi assim com a imagem, nos dois sentidos) — nome e
    // texto do editor seguem o mesmo desenho.
    const saving = deferred<any>();
    templateServiceMocks.createTemplate.mockImplementation(() => saving.promise);
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    await typeInto(textarea(), 'Feliz Natal, {nome}!');
    await typeInto(nameInput()!, 'Natal');

    // Salvar entra em voo e fica pendurado na promessa do serviço,
    // com o texto e o nome capturados no clique.
    await clickEl(saveModelButton()!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledWith('user-1', {
      name: 'Natal',
      text: 'Feliz Natal, {nome}!',
      image: null,
    });

    // Os DOIS campos do editor estão travados durante o voo.
    expect(textarea().disabled, 'a caixa de texto trava durante o salvamento').toBe(true);
    expect(nameInput()!.disabled, 'o campo de nome trava durante o salvamento').toBe(true);

    // E mesmo um evento de edição disparado direto nos campos é
    // ignorado pelas guardas: o estado do editor não muda na espera —
    // a pré-visualização (que lê o estado) segue com o texto do clique
    // e os campos voltam ao valor capturado.
    await typeInto(textarea(), 'Texto digitado durante a espera');
    await typeInto(nameInput()!, 'Outro nome');
    expect(bodyText(), 'a prévia segue com o texto capturado no clique').toContain('Feliz Natal, Mariana Silva!');
    expect(bodyText()).not.toContain('Texto digitado durante a espera');
    expect(textarea().value, 'o texto do editor não muda durante o salvamento').toBe('Feliz Natal, {nome}!');
    expect(nameInput()!.value, 'o nome do editor não muda durante o salvamento').toBe('Natal');

    // O salvamento conclui com o que foi capturado no clique: a
    // seleção cai no modelo "Natal", com o texto DELE na caixa.
    const created = { id: 'tpl-natal', name: 'Natal', text: 'Feliz Natal, {nome}!', image: null, createdAt: null };
    templateServiceMocks.listTemplates.mockResolvedValue([created]);
    await act(async () => {
      saving.resolve(created);
    });
    await flush();
    expect(kindTrigger().textContent).toContain('Natal');
    expect(textarea().value).toContain('Feliz Natal, Mariana Silva!');
  });
});

describe('Seção Avisos de WhatsApp — segregação da lista de modelos por dono (troca de tenant)', () => {
  const NATAL_A = {
    id: 'natal',
    name: 'Natal',
    text: 'Feliz Natal do tenant A, {nome}!',
    image: null,
    createdAt: '2026-12-01T10:00:00.000Z',
  };
  const MAES_A = {
    id: 'tpl-maes',
    name: 'Dia das Mães',
    text: 'Olá do tenant A, {nome}!',
    image: { url: UPLOADED_URL, path: 'users/user-1/whatsapp-notices/templates/tpl-maes.webp' },
    createdAt: '2026-12-02T10:00:00.000Z',
  };
  const NATAL_B = {
    id: 'natal',
    name: 'Natal',
    text: 'Feliz Natal do tenant B, {nome}!',
    image: null,
    createdAt: '2026-12-03T10:00:00.000Z',
  };

  /** Re-renderiza a MESMA seção com outro pedido/dono (a troca dentro do modal aberto). */
  const rerenderOrder = async (order: any) => {
    await act(async () => {
      root!.render(<OrderWhatsAppNoticesSection order={order} />);
    });
    await flush();
  };

  /** Abre o menu do tipo de aviso e devolve os textos dos itens, na ordem. */
  async function listKindMenuItems(): Promise<string[]> {
    await act(async () => {
      kindTrigger().dispatchEvent(pev('pointerdown'));
    });
    await flush();
    const items = Array.from(document.querySelectorAll('[data-slot="select-item"]')).map(
      (el) => el.textContent?.trim() ?? '',
    );
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();
    return items;
  }

  it('REGRESSÃO (Codex #402): trocar de TENANT com a leitura do novo dono PENDENTE — nenhum modelo do dono anterior fica em cena (menu, seleção, arte e texto)', async () => {
    // No código anterior, a troca de dono mantinha `savedTemplates` com
    // a lista do tenant A enquanto a leitura de B estava pendente: o
    // menu continuava habilitado com os modelos de A e a seleção os
    // resolvia — dava para selecionar e ENVIAR a arte/texto de A ao
    // cliente de B.
    const pendingB = deferred<any[]>();
    templateServiceMocks.listTemplates.mockImplementation(async (ownerId: string) => {
      if (ownerId === 'user-2') return pendingB.promise;
      return [NATAL_A, MAES_A];
    });

    // Tenant A: seleciona o modelo COM imagem de A — arte e texto dele em cena.
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Dia das Mães');
    expect(slotImg()?.getAttribute('src')).toBe(UPLOADED_URL);
    expect(textarea().value).toContain('Olá do tenant A, Mariana Silva!');

    // MESMO pedido, outro tenant (userId muda, o id do pedido não), com
    // a leitura de B PENDENTE: a lista de A sai de cena imediatamente.
    await rerenderOrder({ ...baseOrder, userId: 'user-2' });

    // (1) O menu não oferece nenhum modelo de A.
    expect(await listKindMenuItems(), 'o menu não oferece modelo do tenant anterior').toEqual([
      'Pedido pronto',
      'Lembrete de retirada',
      'Pagamento recebido',
      'Novo personalizado…',
    ]);
    // (2) A seleção que apontava para o modelo de A resolve como
    // inexistente: sem a arte dele, sem o texto dele — e sem cair na
    // arte oficial.
    expect(slotImg(), 'a arte do tenant anterior sai do slot').toBeNull();
    expect(textarea().value, 'o texto do tenant anterior sai da caixa').toBe('');
    expect(bodyText()).not.toContain('Olá do tenant A');
    expect(bodyText()).not.toContain('Feliz Natal do tenant A');
    // (3) Sem modelo resolvido, não há bloco de exclusão em cena.
    expect(buttonByText('Excluir modelo')).toBeFalsy();

    // Quando a leitura de B conclui (sem modelos), a seleção pendurada
    // é corrigida para o aviso sugerido/fixo — nunca para conteúdo de A.
    await act(async () => {
      pendingB.resolve([]);
    });
    await flush();
    expect(kindTrigger().textContent).toContain('Pedido pronto');
    expect(await listKindMenuItems()).toEqual([
      'Pedido pronto',
      'Lembrete de retirada',
      'Pagamento recebido',
      'Novo personalizado…',
    ]);
  });

  it('REGRESSÃO (Codex #402): na janela da troca de tenant, NENHUM caminho de exclusão alcança o modelo homônimo do novo dono', async () => {
    // No código anterior: com a lista de A ainda em cena na janela, a
    // operadora selecionava o "Natal" de A, abria a confirmação e
    // confirmava já sob o tenant B — handleDeleteTemplate chamava
    // deleteTemplate com o dono B e o ID 'natal' (determinístico pelo
    // nome), excluindo o "Natal" DE B.
    const pendingB = deferred<any[]>();
    templateServiceMocks.listTemplates.mockImplementation(async (ownerId: string) => {
      if (ownerId === 'user-2') return pendingB.promise;
      return [NATAL_A];
    });

    // Tenant A: seleciona o "Natal" de A e abre a confirmação de exclusão.
    await mount(baseOrder);
    await chooseSelectItem('#order-notice-kind', 'Natal');
    await clickEl(buttonByText('Excluir modelo')!);
    await flush();
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
    expect(bodyText()).toContain('Excluir o modelo “Natal”?');

    // Troca de tenant (mesmo pedido) com a leitura de B pendente: a
    // confirmação do modelo de A não fica de pé e nada é excluído.
    await rerenderOrder({ ...baseOrder, userId: 'user-2' });
    expect(document.querySelector('[role="alertdialog"]'), 'a confirmação de exclusão do dono anterior fecha').toBeNull();
    expect(templateServiceMocks.deleteTemplate).not.toHaveBeenCalled();

    // A leitura de B conclui: o "Natal" DE B está intacto e selecionável,
    // com o texto DELE — a exclusão de A nunca o alcançou.
    await act(async () => {
      pendingB.resolve([NATAL_B]);
    });
    await flush();
    await chooseSelectItem('#order-notice-kind', 'Natal');
    expect(textarea().value).toContain('Feliz Natal do tenant B, Mariana Silva!');
    expect(templateServiceMocks.deleteTemplate).not.toHaveBeenCalled();
  });

  it('REGRESSÃO (Codex #402): recarga do MESMO dono mantém a lista visível durante a recarga (sem flicker)', async () => {
    // A segregação por dono não pode virar "limpa a lista a cada
    // carga": na recarga disparada pelo salvamento (mesmo dono), os
    // modelos que já estavam em cena seguem no menu enquanto a leitura
    // está pendente.
    let loadCount = 0;
    const pendingReload = deferred<any[]>();
    templateServiceMocks.listTemplates.mockImplementation(async () => {
      loadCount += 1;
      return loadCount === 1 ? [NATAL_A] : pendingReload.promise;
    });
    const created = { id: 'tpl-ano-novo', name: 'Ano Novo', text: 'Feliz ano novo, {nome}!', image: null, createdAt: null };
    templateServiceMocks.createTemplate.mockResolvedValue(created);

    await mount(baseOrder);
    expect(await listKindMenuItems()).toContain('Natal');

    // Salva um modelo novo: a criação conclui e a RECARGA do mesmo dono
    // fica pendente — a lista em cena (com o "Natal") continua visível.
    await chooseSelectItem('#order-notice-kind', 'Novo personalizado…');
    const nameInput = document.querySelector('#order-notice-template-name') as HTMLInputElement;
    const nameSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      nameSetter.call(nameInput, 'Ano Novo');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const textSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      textSetter.call(textarea(), 'Feliz ano novo, {nome}!');
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    await clickEl(buttonByText('Salvar modelo')!);
    await flush();
    expect(templateServiceMocks.createTemplate).toHaveBeenCalledTimes(1);
    expect(loadCount).toBe(2);
    expect(await listKindMenuItems(), 'a lista do mesmo dono segue visível durante a recarga').toContain('Natal');

    // A recarga conclui com os dois modelos.
    await act(async () => {
      pendingReload.resolve([NATAL_A, created]);
    });
    await flush();
    const items = await listKindMenuItems();
    expect(items).toContain('Natal');
    expect(items).toContain('Ano Novo');
  });
});
