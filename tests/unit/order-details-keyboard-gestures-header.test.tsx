// @vitest-environment jsdom
/**
 * Regressões dos três pedidos do Caio sobre o vídeo de 2026-12-21 15:33
 * (dev, celular, pedido #2026-0097):
 *
 * 1) TECLADO — ao editar, adicionar itens e fechar o teclado, a folha
 *    NÃO voltava à tela cheia: ficava presa em ~55% da altura.
 *    Causa raiz: o `repositionInputs` do vaul (padrão ligado) escuta o
 *    `visualViewport` e fixa `height` inline na gaveta com a altura
 *    capturada no primeiro evento de resize — no meio da animação de
 *    abertura do teclado (o app usa `resizes-content`, então o layout
 *    viewport já encolheu parcialmente) — sobrescrevendo o `h-dvh`
 *    para sempre. Correção: a raiz do diálogo recebe
 *    `repositionInputs={false}` (quem acomoda o teclado é o layout:
 *    dvh + resizes-content). A geometria em si é provada com
 *    renderização real via Playwright (antes: inline de 473px/437px
 *    persistente após o ciclo; depois: nenhum inline e altura ==
 *    viewport em todas as etapas, 390×844 e 360×780). Aqui ficam as
 *    travas de fonte/fiação.
 *
 * 2) GESTO — ele quer "descer o modal quando quiser", como na barra
 *    superior do Copiloto. O vaul recusa o arraste iniciado dentro de
 *    um ancestral rolável com `scrollTop ≠ 0` (medido: com o contêiner
 *    rolado, nem o cabeçalho nem uma faixa dentro dele arrastam). Por
 *    isso a variante de tela cheia do ResponsiveDialog renderiza a
 *    faixa de arraste FORA do contêiner rolável, como filha direta da
 *    superfície: arrasta sempre, fecha além do limiar e volta (snap)
 *    abaixo dele, pelo canal normal de fechamento — o mesmo do botão
 *    Voltar e do Cancelar (que hoje descartam sem confirmação; o gesto
 *    não cria nenhum desvio). Provado no Playwright; aqui, a trava
 *    estrutural (a faixa é irmã do rolador, nunca filha dele).
 *
 * 3) AÇÕES NO TOPO — no modo edição, o cabeçalho ganha Salvar e
 *    Excluir ligados aos MESMOS handlers/estado do rodapé do
 *    formulário, e a confirmação de exclusão passa a viver fora do
 *    ramo de visualização para existir também durante a edição.
 *    Provado aqui renderizando o diálogo real (ramo desktop, que
 *    compartilha o mesmo cabeçalho).
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/firebase', () => ({
  app: {},
  auth: {},
  authPersistenceReady: Promise.resolve(),
  db: {},
  storage: {},
  functions: {},
  realtimeDb: {},
}));

const updateOrderMock = vi.fn().mockResolvedValue(undefined);
const getOrderByIdFromServerMock = vi.fn();

vi.mock('../../src/services/firebaseOrderService', () => ({
  firebaseOrderService: {
    updateOrder: (...args: unknown[]) => updateOrderMock(...args),
    getOrderByIdFromServer: (...args: unknown[]) => getOrderByIdFromServerMock(...args),
    addAttachment: vi.fn().mockResolvedValue(undefined),
    removeAttachment: vi.fn().mockResolvedValue(undefined),
    duplicateOrder: vi.fn().mockResolvedValue(undefined),
    archiveOrder: vi.fn().mockResolvedValue(undefined),
    unarchiveOrder: vi.fn().mockResolvedValue(undefined),
    assignOrder: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../../src/services/firebaseUserService', () => ({
  firebaseUserService: {
    listUsers: vi.fn().mockResolvedValue([]),
    getUserProfile: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock('../../src/services/firebaseGalleryService', () => ({
  firebaseGalleryService: {
    getItems: vi.fn().mockResolvedValue([]),
    createItem: vi.fn(),
  },
}));
vi.mock('../../src/services/firebaseProductService', () => ({
  firebaseProductService: { getProducts: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: { uploadOrderAttachment: vi.fn() },
}));
vi.mock('../../src/services/orderTrackingService', () => ({
  orderTrackingService: { createLink: vi.fn(), revokeLink: vi.fn() },
}));
vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'user-1', displayName: 'Caio', email: 'caio@luisices.com.br' },
    userProfile: { role: 'admin' },
    isAdmin: true,
    hasPermission: () => true,
  }),
}));
vi.mock('../../src/contexts/OrdersContext', () => ({
  useOrders: () => ({
    teamMembers: [],
    convertedCatalogOrderIds: new Set(),
    convertedCatalogOrderIdsState: 'ready',
  }),
}));
vi.mock('../../src/hooks/useUserSettings', () => ({
  useUserSettings: () => ({ settings: { businessName: 'Luisices' } }),
}));
vi.mock('../../src/hooks/useFirebaseCustomers', () => ({
  useFirebaseCustomers: () => ({ customers: [] }),
}));
vi.mock('../../src/app/components/emails/SendEmailDialog', () => ({
  SendEmailDialog: () => null,
}));
vi.mock('../../src/app/components/quotes/QuoteIllustratedNoteDialog', () => ({
  QuoteIllustratedNoteDialog: () => null,
}));
vi.mock('../../src/app/components/orders/OrderWhatsAppNoticesSection', () => ({
  OrderWhatsAppNoticesSection: () => null,
}));
vi.mock('../../src/app/components/orders/OrderInfoView', () => ({
  OrderInfoView: () => null,
}));
vi.mock('../../src/app/components/orders/OrderGallerySection', () => ({
  OrderGallerySection: () => null,
}));
vi.mock('../../src/app/components/orders/OrderAttachmentsSection', () => ({
  OrderAttachmentsSection: () => null,
}));
vi.mock('../../src/app/utils/exportPdf', () => ({ exportOrderPDF: vi.fn() }));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(() => 'toast-id'),
  }),
}));

import { OrderDetailsDialog } from '../../src/app/components/OrderDetailsDialog';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
} from '../../src/app/components/ui/responsive-dialog';
import type { Order } from '../../src/app/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver =
  (globalThis as any).ResizeObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!(globalThis as any).PointerEvent) {
  (globalThis as any).PointerEvent = class extends MouseEvent {
    pointerId = 1;
    pointerType = 'mouse';
  };
}

const responsiveDialogSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/ui/responsive-dialog.tsx'),
  'utf8',
);
const dialogSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/OrderDetailsDialog.tsx'),
  'utf8',
);

function mockMatchMedia(desktop: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('min-width: 768px') ? desktop : !desktop,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
  updateOrderMock.mockResolvedValue(undefined);
});

function mount(node: React.ReactNode) {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(node));
}

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

function buttonByText(scope: ParentNode, text: string, exact = false) {
  return Array.from(scope.querySelectorAll('button')).find((b) =>
    exact ? b.textContent?.trim() === text : b.textContent?.includes(text),
  );
}

describe('fonte — teclado (repositionInputs) e faixa de arraste', () => {
  it('ResponsiveDialog declara repositionInputs e o repassa SÓ ao Drawer (mobile)', () => {
    expect(responsiveDialogSource).toContain('repositionInputs?: boolean');
    expect(responsiveDialogSource).toContain('repositionInputs={repositionInputs}');
    const dialogDesktopBlock = responsiveDialogSource.slice(
      responsiveDialogSource.indexOf('<Dialog open={open}'),
      responsiveDialogSource.indexOf('</Dialog>'),
    );
    expect(dialogDesktopBlock).not.toContain('repositionInputs');
  });

  it('a faixa de arraste só existe sob fullScreenOnMobile', () => {
    // A ocorrência no JSX (a primeira menção é no comentário da prop).
    const stripIndex = responsiveDialogSource.indexOf(
      'className="flex shrink-0 justify-center py-2"',
    );
    expect(stripIndex).toBeGreaterThan(-1);
    const before = responsiveDialogSource.slice(Math.max(0, stripIndex - 300), stripIndex);
    expect(before).toContain('fullScreenOnMobile &&');
    expect(before).toContain('data-slot="responsive-dialog-drag-strip"');
    // pill discreta, mesmo elemento visual da barra do Copiloto
    expect(responsiveDialogSource).toContain(
      'h-1 w-10 rounded-full bg-muted-foreground/40',
    );
  });

  it('OrderDetailsDialog desliga o reposicionamento do vaul na raiz', () => {
    expect(dialogSource).toContain(
      '<ResponsiveDialog open={open} onOpenChange={onOpenChange} repositionInputs={false}>',
    );
  });

  it('cabeçalho da edição liga Salvar/Excluir aos handlers e a confirmação é única', () => {
    const header = dialogSource.slice(
      dialogSource.indexOf('<ResponsiveDialogHeader'),
      dialogSource.indexOf('</ResponsiveDialogHeader>'),
    );
    expect(header).toContain('onClick={handleSaveEdit}');
    expect(header).toContain('onClick={() => setDeleteDialogOpen(true)}');
    expect(header).toContain('canDeleteOrder');
    expect(header).toContain('Salvar');
    expect(header).toContain('Excluir');
    // Um único diálogo de confirmação de exclusão no arquivo inteiro:
    // ele precisa servir aos dois modos (visualização e edição).
    expect(dialogSource.match(/open=\{deleteDialogOpen\}/g)).toHaveLength(1);
  });
});

describe('composição mobile — a faixa vive fora do contêiner rolável', () => {
  beforeEach(() => mockMatchMedia(false));

  it('com fullScreenOnMobile, a faixa é filha da superfície e irmã do rolador', () => {
    mount(
      <ResponsiveDialog open onOpenChange={() => {}}>
        <ResponsiveDialogContent fullScreenOnMobile>
          <p>conteúdo</p>
        </ResponsiveDialogContent>
      </ResponsiveDialog>,
    );
    const surface = document.querySelector('[data-slot="drawer-content"]');
    expect(surface).not.toBeNull();
    const strip = document.querySelector('[data-slot="responsive-dialog-drag-strip"]');
    expect(strip).not.toBeNull();
    // Filha direta da superfície (irmã do rolador): é isso que a tira da
    // regra do vaul que bloqueia o arraste com o conteúdo rolado.
    expect(strip!.parentElement).toBe(surface);
    const scroller = Array.from(surface!.querySelectorAll('*')).find((el) =>
      el.className.includes('overflow-y-auto'),
    );
    expect(scroller).toBeTruthy();
    expect(scroller!.contains(strip)).toBe(false);
    expect(strip!.nextElementSibling).toBe(scroller);
  });

  it('sem fullScreenOnMobile, nenhuma faixa é renderizada', () => {
    mount(
      <ResponsiveDialog open onOpenChange={() => {}}>
        <ResponsiveDialogContent>
          <p>conteúdo</p>
        </ResponsiveDialogContent>
      </ResponsiveDialog>,
    );
    expect(
      document.querySelector('[data-slot="responsive-dialog-drag-strip"]'),
    ).toBeNull();
  });
});

const orderFixture: Order = {
  id: 'order-1',
  orderNumber: '2026-0097',
  userId: 'user-1',
  customerName: 'Amanda',
  customerPhone: '11975526312',
  productName: 'Vaca, Galinha',
  quantity: 2,
  price: 51,
  items: [
    { name: 'Vaca', quantity: 1, unitPrice: 10 },
    { name: 'Galinha', quantity: 1, unitPrice: 5 },
  ],
  status: 'in-progress',
  deliveryDate: '2026-12-19',
  notes: '',
  createdAt: '2026-12-18T13:50:00.000Z',
  createdByName: 'Caio',
  tags: [],
  attachments: [],
  payment: {
    status: 'partial',
    method: 'pix',
    totalAmount: 51,
    paidAmount: 7.5,
    remainingAmount: 43.5,
    paymentDate: null,
    notes: null,
    history: null,
  },
  version: 1,
};

describe('diálogo real — ações de edição no cabeçalho', () => {
  beforeEach(() => {
    mockMatchMedia(true); // desktop: mesmo cabeçalho, sem vaul
    getOrderByIdFromServerMock.mockResolvedValue(orderFixture);
  });

  function mountDialog(onDeleteOrder = vi.fn()) {
    mount(
      <OrderDetailsDialog
        order={orderFixture}
        open
        onOpenChange={() => {}}
        onUpdateStatus={() => {}}
        onDeleteOrder={onDeleteOrder}
      />,
    );
    return onDeleteOrder;
  }

  const headerEl = () => document.querySelector('[data-slot="dialog-header"]');

  it('na visualização, o cabeçalho NÃO tem Salvar/Excluir da edição', () => {
    mountDialog();
    expect(headerEl()).not.toBeNull();
    expect(buttonByText(headerEl()!, 'Salvar', true)).toBeUndefined();
    expect(buttonByText(headerEl()!, 'Excluir', true)).toBeUndefined();
    expect(buttonByText(headerEl()!, 'Editar')).toBeTruthy();
  });

  it('na edição, cabeçalho e rodapé oferecem Salvar ao mesmo tempo', () => {
    mountDialog();
    click(buttonByText(headerEl()!, 'Editar')!);
    const headerSave = buttonByText(headerEl()!, 'Salvar', true);
    expect(headerSave).toBeTruthy();
    expect(headerSave!.hasAttribute('disabled')).toBe(false);
    expect(buttonByText(headerEl()!, 'Excluir', true)).toBeTruthy();
    // O rodapé do formulário continua com a ação completa.
    expect(buttonByText(document.body, 'Salvar Alterações')).toBeTruthy();
  });

  it('Excluir do cabeçalho da edição abre a MESMA confirmação e exclui', () => {
    const onDeleteOrder = mountDialog();
    click(buttonByText(headerEl()!, 'Editar')!);
    click(buttonByText(headerEl()!, 'Excluir', true)!);
    const alert = document.querySelector('[role="alertdialog"]');
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toContain('Excluir pedido?');
    click(buttonByText(alert!, 'Excluir', true)!);
    expect(onDeleteOrder).toHaveBeenCalledWith('order-1');
  });

  it('Salvar do cabeçalho executa o mesmo salvamento do rodapé', async () => {
    mountDialog();
    click(buttonByText(headerEl()!, 'Editar')!);
    // Clique em act síncrono + espera por timers reais: o `act` assíncrono
    // do React 19 não settle nesta árvore (trabalho interno contínuo do
    // Radix), então quem prova a chamada é o waitFor sobre o mock.
    click(buttonByText(headerEl()!, 'Salvar', true)!);
    await vi.waitFor(
      () => {
        expect(updateOrderMock).toHaveBeenCalled();
      },
      { timeout: 3000, interval: 50 },
    );
    expect(updateOrderMock.mock.calls[0][0]).toBe('order-1');
  });
});
