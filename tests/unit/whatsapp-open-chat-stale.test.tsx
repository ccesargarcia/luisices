// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: any) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mocks = vi.hoisted(() => ({
  ensureConversation: vi.fn(),
  subscribeConversations: vi.fn(() => () => {}),
  subscribeMessages: vi.fn(() => () => {}),
  getInstanceStatus: vi.fn().mockResolvedValue({ connected: true }),
  markChatAsRead: vi.fn().mockResolvedValue({ success: true }),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
  chatAreaProps: null as any,
  chatSidebarProps: null as any,
  newChatModalProps: null as any,
  auth: { user: { uid: 'partner-b' }, isAdmin: false },
}));

vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastError,
    warning: mocks.toastWarning,
    success: mocks.toastSuccess,
  },
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => mocks.auth,
}));

vi.mock('../../src/hooks/useFirebaseCustomers', () => ({
  useFirebaseCustomers: () => ({
    customers: [
      { id: 'cust-1', name: 'Cliente Um', phone: '11999990001' },
      { id: 'cust-2', name: 'Cliente Dois', phone: '11999990002' },
    ],
    loading: false,
  }),
}));

vi.mock('../../src/contexts/OrdersContext', () => ({
  useOrders: () => ({
    orders: [],
    selectedUserIds: [],
    isFilterActive: false,
    selectedFilterLabel: '',
    clearUserFilter: vi.fn(),
  }),
}));

vi.mock('../../src/services/firebaseWhatsAppService', () => ({
  firebaseWhatsAppService: {
    ensureConversation: mocks.ensureConversation,
    subscribeConversations: mocks.subscribeConversations,
    subscribeMessages: mocks.subscribeMessages,
    getInstanceStatus: mocks.getInstanceStatus,
    markChatAsRead: mocks.markChatAsRead,
  },
}));

vi.mock('../../src/app/hooks/useWhatsAppMissingChatDocs', () => ({
  useWhatsAppMissingChatDocs: () => new Map(),
}));

vi.mock('../../src/app/utils/whatsappConversationAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/app/utils/whatsappConversationAccess')>();
  return {
    ...actual,
    subscribeSelectedWhatsAppChatDoc: vi.fn(() => ({ unsubscribe: vi.fn(), retry: vi.fn() })),
  };
});

vi.mock('../../src/app/components/whatsapp/ChatSidebar', () => ({
  ChatSidebar: (props: any) => {
    mocks.chatSidebarProps = props;
    return <div data-testid="sidebar" />;
  },
}));

vi.mock('../../src/app/components/whatsapp/ChatArea', () => ({
  ChatArea: (props: any) => {
    mocks.chatAreaProps = props;
    return <div data-testid="chat-area">{props.selectedPhone || 'none'}</div>;
  },
}));

vi.mock('../../src/app/components/whatsapp/NewChatModal', () => ({
  NewChatModal: (props: any) => {
    mocks.newChatModalProps = props;
    return <div data-testid="new-chat-modal" data-open={String(props.open)} />;
  },
}));

import { WhatsAppChat } from '../../src/app/pages/WhatsAppChat';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function renderChat() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<WhatsAppChat />);
  });
}

describe('P2: WhatsAppChat descarta resultado tardio de abertura cancelada ou substituída', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.chatAreaProps = null;
    mocks.chatSidebarProps = null;
    mocks.newChatModalProps = null;
    mocks.auth = { user: { uid: 'partner-b' }, isAdmin: false };
    mocks.subscribeConversations.mockReturnValue(() => {});
    mocks.subscribeMessages.mockReturnValue(() => {});
    mocks.getInstanceStatus.mockResolvedValue({ connected: true });
    mocks.markChatAsRead.mockResolvedValue({ success: true });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    container?.remove();
    container = undefined;
  });

  it('abertura de cliente cancelada não seleciona conversa quando ensureConversation resolve tarde', async () => {
    const req = deferred<{ success: boolean; chatId: string }>();
    mocks.ensureConversation.mockReturnValueOnce(req.promise);

    await renderChat();

    await act(async () => {
      mocks.newChatModalProps.onOpenChange(true);
    });

    let pending!: Promise<void>;
    await act(async () => {
      pending = mocks.newChatModalProps.onStartCustomerChat({
        id: 'cust-1',
        name: 'Cliente Um',
        phone: '11999990001',
      });
    });

    // Usuário cancela/fecha o modal enquanto ensureConversation ainda está pendente.
    await act(async () => {
      mocks.newChatModalProps.onOpenChange(false);
    });

    await act(async () => {
      req.resolve({ success: true, chatId: '5511999990001__partner-b' });
      await pending;
    });

    expect(mocks.chatAreaProps.selectedPhone).toBeNull();
  });

  it('abertura avulsa cancelada não seleciona conversa nem mostra erro em rejeição tardia', async () => {
    const req = deferred<{ success: boolean; chatId: string }>();
    mocks.ensureConversation.mockReturnValueOnce(req.promise);

    await renderChat();

    await act(async () => {
      mocks.newChatModalProps.onOpenChange(true);
    });

    let pending!: Promise<void>;
    await act(async () => {
      pending = mocks.newChatModalProps.onStartCustomChat('11999990002', 'Avulso Lento');
    });

    await act(async () => {
      mocks.newChatModalProps.onOpenChange(false);
    });

    await act(async () => {
      req.reject(new Error('Falha tardia'));
      await pending;
    });

    expect(mocks.chatAreaProps.selectedPhone).toBeNull();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('abertura A lenta seguida de abertura B: só B seleciona; A tardio é descartado', async () => {
    const reqA = deferred<{ success: boolean; chatId: string }>();
    const reqB = deferred<{ success: boolean; chatId: string }>();
    mocks.ensureConversation
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise);

    await renderChat();

    await act(async () => {
      mocks.newChatModalProps.onOpenChange(true);
    });

    let pendingA!: Promise<void>;
    let pendingB!: Promise<void>;
    await act(async () => {
      pendingA = mocks.newChatModalProps.onStartCustomerChat({
        id: 'cust-1',
        name: 'Cliente A',
        phone: '11999990001',
      });
      pendingB = mocks.newChatModalProps.onStartCustomChat('11999990002', 'Avulso B');
    });

    await act(async () => {
      reqB.resolve({ success: true, chatId: '5511999990002__partner-b' });
      await pendingB;
    });

    expect(mocks.chatAreaProps.selectedPhone).toBe('5511999990002');
    expect(mocks.chatSidebarProps.selectedChatId).toBe('5511999990002__partner-b');

    // Agora o pedido A (antigo) resolve — NÃO pode trocar a conversa de volta.
    await act(async () => {
      reqA.resolve({ success: true, chatId: '5511999990001__partner-b' });
      await pendingA;
    });

    expect(mocks.chatAreaProps.selectedPhone).toBe('5511999990002');
    expect(mocks.chatSidebarProps.selectedChatId).toBe('5511999990002__partner-b');
  });

  it('abertura lenta seguida de navegação para conversa da sidebar descarta o resultado tardio', async () => {
    const req = deferred<{ success: boolean; chatId: string }>();
    mocks.ensureConversation.mockReturnValueOnce(req.promise);

    await renderChat();

    let pending!: Promise<void>;
    await act(async () => {
      pending = mocks.newChatModalProps.onStartCustomChat('11999990002', 'Avulso Lento');
    });

    // Usuário seleciona outro chat na sidebar enquanto ensureConversation está em voo.
    await act(async () => {
      mocks.chatSidebarProps.onSelectChat('5511888887777', 'Outro Chat', undefined, '5511888887777');
    });

    await act(async () => {
      req.resolve({ success: true, chatId: '5511999990002__partner-b' });
      await pending;
    });

    expect(mocks.chatAreaProps.selectedPhone).toBe('5511888887777');
    expect(mocks.chatSidebarProps.selectedChatId).toBe('5511888887777');
  });

  it('selecionar linha sintetizada (synth:) resolve via ensureConversation e nunca usa o ID sintético como documento', async () => {
    const req = deferred<{ success: boolean; chatId: string }>();
    mocks.ensureConversation.mockReturnValueOnce(req.promise);

    await renderChat();

    const synthId = 'synth:5511999990002:cust-2';
    await act(async () => {
      mocks.chatSidebarProps.onSelectChat('5511999990002', 'Cliente Dois', 'cust-2', synthId);
    });

    // Resolve pelo telefone + cliente (nunca passa synthId para ensureConversation).
    expect(mocks.ensureConversation).toHaveBeenCalledTimes(1);
    expect(mocks.ensureConversation).toHaveBeenCalledWith('5511999990002', 'Cliente Dois', 'cust-2');
    // Enquanto pendente, não seleciona synthId nem assina mensagens com synthId.
    expect(mocks.chatSidebarProps.selectedChatId).toBeNull();
    expect(mocks.subscribeMessages).not.toHaveBeenCalled();

    await act(async () => {
      req.resolve({ success: true, chatId: '5511999990002__partner-b' });
      await req.promise;
    });

    expect(mocks.chatAreaProps.selectedPhone).toBe('5511999990002');
    expect(mocks.chatSidebarProps.selectedChatId).toBe('5511999990002__partner-b');
    expect(mocks.subscribeMessages).toHaveBeenCalled();
    const lastSubArgs = mocks.subscribeMessages.mock.calls.at(-1);
    expect(lastSubArgs?.[5]).toBe('5511999990002__partner-b');
    expect(mocks.subscribeMessages.mock.calls.some((call) => String(call[5] || '').startsWith('synth:'))).toBe(false);
  });
});
