// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, WhatsAppConversation } from '../../src/app/types';
import { FOREIGN_CHAT_OWNER_SENTINEL } from '../../src/app/utils/whatsappConversationAccess';
import { buildWhatsAppConversationList } from '../../src/app/utils/whatsappConversationMerge';

const { subscribeConversationMock, checkChatOwnershipMock, deferredState } = vi.hoisted(() => ({
  subscribeConversationMock: vi.fn(),
  checkChatOwnershipMock: vi.fn(),
  deferredState: {
    active: false,
    updaters: [] as Array<(prev: any) => any>,
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: any) => {
      const [state, realSetter] = actual.useState(initial);
      if (!deferredState.active) return [state, realSetter];
      const deferredSetter = (update: any) => {
        if (typeof update === 'function') {
          deferredState.updaters.push(update);
        } else {
          realSetter(update);
        }
      };
      return [state, deferredSetter];
    },
  };
});

vi.mock('../../src/services/firebaseWhatsAppService', () => ({
  firebaseWhatsAppService: {
    subscribeConversation: subscribeConversationMock,
    checkChatOwnership: checkChatOwnershipMock,
  },
}));

import { useWhatsAppMissingChatDocs } from '../../src/app/hooks/useWhatsAppMissingChatDocs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const PHONE = '5511975526876';
const OWNER_A = 'partner-a';
const OWNER_B = 'partner-b';
const OWNER_C = 'partner-c';
const SCOPED_B = `${PHONE}__${OWNER_B}`;

const makeCustomer = (id: string, userId: string): Customer =>
  ({
    id,
    name: `Cliente ${id}`,
    phone: PHONE,
    userId,
    createdAt: '2026-12-01T00:00:00.000Z',
  }) as Customer;

const legacyDocA: WhatsAppConversation = {
  id: PHONE,
  phone: PHONE,
  customerName: 'Cliente da A',
  customerId: 'cust-a',
  userId: OWNER_A,
  lastMessageText: 'Oi da A',
  lastMessageTimestamp: '2026-12-20T10:00:00.000Z',
  lastMessageSender: 'me',
  unreadCount: 0,
};

const compositeDocB: WhatsAppConversation = {
  id: SCOPED_B,
  phone: PHONE,
  customerName: 'Cliente da B',
  customerId: 'cust-b',
  userId: OWNER_B,
  lastMessageText: 'Oi da B',
  lastMessageTimestamp: '2026-12-19T10:00:00.000Z',
  lastMessageSender: 'me',
  unreadCount: 0,
};

async function flushMicrotasks(turns = 5) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('P2 recuperação de fio composto fora do limit(100)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    subscribeConversationMock.mockReset();
    checkChatOwnershipMock.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  function mountHook(
    customers: Customer[],
    uid: string,
    options?: { conversations?: WhatsAppConversation[]; isAdmin?: boolean }
  ) {
    let latest: ReadonlyMap<string, WhatsAppConversation | null> = new Map();
    const conversations = options?.conversations ?? [];
    const isAdmin = options?.isAdmin ?? false;
    function Harness() {
      latest = useWhatsAppMissingChatDocs({
        conversations,
        customers,
        viewer: { uid, isAdmin },
      });
      return null;
    }
    return {
      render: async () => {
        await act(async () => {
          root.render(<Harness />);
          await flushMicrotasks();
        });
      },
      getResolved: () => latest,
    };
  }

  it('B recupera seu fio composto fora da janela; legado de A segue invisível', async () => {
    subscribeConversationMock.mockImplementation((docId: string, onUpdate: any, onError: any) => {
      queueMicrotask(() => {
        if (docId === PHONE) onError(new Error('permission-denied'));
        else if (docId === SCOPED_B) onUpdate(compositeDocB);
        else onError(new Error('permission-denied'));
      });
      return () => {};
    });
    checkChatOwnershipMock.mockResolvedValue({ [PHONE]: 'other' });

    const customers = [makeCustomer('cust-b', OWNER_B)];
    const hook = mountHook(customers, OWNER_B);
    await hook.render();
    await act(async () => {
      await flushMicrotasks(10);
    });

    expect(hook.getResolved().get(PHONE)).toEqual(compositeDocB);

    const list = buildWhatsAppConversationList({
      conversations: [],
      customers,
      orders: [],
      isAdmin: false,
      currentUserId: OWNER_B,
      isFilterActive: false,
      resolvedChatDocs: hook.getResolved(),
    });
    expect(list.map((c) => c.id)).toEqual([SCOPED_B]);
    expect(list[0].readOnly).toBe(false);
  });

  it('A vê apenas seu legado fora da janela', async () => {
    subscribeConversationMock.mockImplementation((docId: string, onUpdate: any) => {
      queueMicrotask(() => {
        if (docId === PHONE) onUpdate(legacyDocA);
      });
      return () => {};
    });

    const customers = [makeCustomer('cust-a', OWNER_A)];
    const hook = mountHook(customers, OWNER_A);
    await hook.render();
    await act(async () => {
      await flushMicrotasks(10);
    });

    expect(hook.getResolved().get(PHONE)).toEqual(legacyDocA);
    expect(checkChatOwnershipMock).not.toHaveBeenCalled();

    const list = buildWhatsAppConversationList({
      conversations: [],
      customers,
      orders: [],
      isAdmin: false,
      currentUserId: OWNER_A,
      isFilterActive: false,
      resolvedChatDocs: hook.getResolved(),
    });
    expect(list.map((c) => c.id)).toEqual([PHONE]);
  });

  it('terceiro parceiro C (sem composto) continua recebendo marcador other e não vê nenhum dos dois', async () => {
    subscribeConversationMock.mockImplementation((_docId: string, _onUpdate: any, onError: any) => {
      queueMicrotask(() => onError(new Error('permission-denied')));
      return () => {};
    });
    checkChatOwnershipMock.mockResolvedValue({ [PHONE]: 'other' });

    const customers = [makeCustomer('cust-c', OWNER_C)];
    const hook = mountHook(customers, OWNER_C);
    await hook.render();
    await act(async () => {
      await flushMicrotasks(10);
    });

    expect(hook.getResolved().get(PHONE)?.userId).toBe(FOREIGN_CHAT_OWNER_SENTINEL);

    const list = buildWhatsAppConversationList({
      conversations: [],
      customers,
      orders: [],
      isAdmin: false,
      currentUserId: OWNER_C,
      isFilterActive: false,
      resolvedChatDocs: hook.getResolved(),
    });
    expect(list).toEqual([]);
  });

  it('updater adiado (batching do React): assinatura do fio composto começa mesmo sem executar setState sincronamente', async () => {
    deferredState.active = true;
    deferredState.updaters.length = 0;

    try {
      const subscribedDocIds: string[] = [];
      subscribeConversationMock.mockImplementation((docId: string, onUpdate: any, onError: any) => {
        subscribedDocIds.push(docId);
        queueMicrotask(() => {
          if (docId === PHONE) onError(new Error('permission-denied'));
          else if (docId === SCOPED_B) onUpdate(compositeDocB);
          else onError(new Error('permission-denied'));
        });
        return () => {};
      });
      checkChatOwnershipMock.mockResolvedValue({ [PHONE]: 'other' });

      const customers = [makeCustomer('cust-b', OWNER_B)];
      const hook = mountHook(customers, OWNER_B);
      await hook.render();
      await act(async () => {
        await flushMicrotasks(10);
      });

      // Nenhum updater foi executado ainda, mas a assinatura do composto já deve ter começado!
      expect(deferredState.updaters.length).toBeGreaterThan(0);
      expect(subscribedDocIds).toContain(SCOPED_B);
    } finally {
      deferredState.active = false;
      deferredState.updaters.length = 0;
    }
  });

  it('correção 14 (admin): legado na janela + composto de parceiro fora dela + cliente carregado recupera o composto com selo somente-leitura', async () => {
    const subscribedDocIds: string[] = [];
    subscribeConversationMock.mockImplementation((docId: string, onUpdate: any) => {
      subscribedDocIds.push(docId);
      queueMicrotask(() => {
        if (docId === SCOPED_B) onUpdate(compositeDocB);
        else onUpdate(null);
      });
      return () => {};
    });

    const customers = [makeCustomer('cust-a', OWNER_A), makeCustomer('cust-b', OWNER_B)];
    const hook = mountHook(customers, 'admin-1', {
      conversations: [legacyDocA],
      isAdmin: true,
    });
    await hook.render();
    await act(async () => {
      await flushMicrotasks(10);
    });

    expect(subscribedDocIds).toContain(SCOPED_B);
    expect(hook.getResolved().get(SCOPED_B)).toEqual(compositeDocB);

    const list = buildWhatsAppConversationList({
      conversations: [legacyDocA],
      customers,
      orders: [],
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
      resolvedChatDocs: hook.getResolved(),
    });
    expect(list.map((c) => c.id)).toEqual([PHONE, SCOPED_B]);
    const compositeRow = list.find((c) => c.id === SCOPED_B);
    expect(compositeRow).toBeDefined();
    expect(compositeRow!.userId).toBe(OWNER_B);
    expect(compositeRow!.readOnly).toBe(true);
    expect(compositeRow!.lastMessageText).toBe('Oi da B');
  });

  it('correção 14 (não-admin): mesmo cenário nunca assina composto alheio', async () => {
    const subscribedDocIds: string[] = [];
    subscribeConversationMock.mockImplementation((docId: string, _onUpdate: any, onError: any) => {
      subscribedDocIds.push(docId);
      queueMicrotask(() => onError(new Error('permission-denied')));
      return () => {};
    });
    checkChatOwnershipMock.mockResolvedValue({ [PHONE]: 'other' });

    const customers = [makeCustomer('cust-b', OWNER_B)];
    const hook = mountHook(customers, OWNER_A, {
      conversations: [legacyDocA],
      isAdmin: false,
    });
    await hook.render();
    await act(async () => {
      await flushMicrotasks(10);
    });

    expect(subscribedDocIds).not.toContain(SCOPED_B);
    expect(hook.getResolved().has(SCOPED_B)).toBe(false);
  });

  it('correção 14 (admin): sem cliente carregado para o telefone ou composto já listado, não assina composto', async () => {
    const subscribedDocIds: string[] = [];
    subscribeConversationMock.mockImplementation((docId: string, onUpdate: any) => {
      subscribedDocIds.push(docId);
      queueMicrotask(() => onUpdate(null));
      return () => {};
    });

    const hookNoCustomer = mountHook([], 'admin-1', {
      conversations: [legacyDocA],
      isAdmin: true,
    });
    await hookNoCustomer.render();
    await act(async () => {
      await flushMicrotasks(5);
    });
    expect(subscribedDocIds).toEqual([]);

    const hookAlreadyListed = mountHook([makeCustomer('cust-b', OWNER_B)], 'admin-1', {
      conversations: [legacyDocA, compositeDocB],
      isAdmin: true,
    });
    await hookAlreadyListed.render();
    await act(async () => {
      await flushMicrotasks(5);
    });
    expect(subscribedDocIds).not.toContain(SCOPED_B);
  });

  it('correção 15 (admin): legado na janela com userId = dono do cliente não impede recuperação do composto desse mesmo dono', async () => {
    const legacyDocB: WhatsAppConversation = {
      ...legacyDocA,
      id: PHONE,
      userId: OWNER_B,
      customerId: 'cust-b-legacy',
      customerName: 'Legado da B',
      lastMessageText: 'Legado da B',
    };
    const subscribedDocIds: string[] = [];
    subscribeConversationMock.mockImplementation((docId: string, onUpdate: any) => {
      subscribedDocIds.push(docId);
      queueMicrotask(() => {
        if (docId === SCOPED_B) onUpdate(compositeDocB);
        else onUpdate(null);
      });
      return () => {};
    });

    const customers = [makeCustomer('cust-b', OWNER_B)];
    const hook = mountHook(customers, 'admin-1', {
      conversations: [legacyDocB],
      isAdmin: true,
    });
    await hook.render();
    await act(async () => {
      await flushMicrotasks(10);
    });

    expect(subscribedDocIds).toContain(SCOPED_B);
    expect(hook.getResolved().get(SCOPED_B)).toEqual(compositeDocB);

    const list = buildWhatsAppConversationList({
      conversations: [legacyDocB],
      customers,
      orders: [],
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
      resolvedChatDocs: hook.getResolved(),
    });
    expect(list.map((c) => c.id)).toEqual([PHONE, SCOPED_B]);
  });
});
