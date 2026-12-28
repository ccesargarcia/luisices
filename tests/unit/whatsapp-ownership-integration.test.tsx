// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';
import { buildWhatsAppConversationList } from '../../src/app/utils/whatsappConversationMerge';
import {
  resolveWhatsAppSelectedConversationReadOnly,
  WhatsAppConversationViewer,
} from '../../src/app/utils/whatsappConversationAccess';

const { subscribeConversationMock, checkChatOwnershipMock } = vi.hoisted(() => ({
  subscribeConversationMock: vi.fn(),
  checkChatOwnershipMock: vi.fn(),
}));

vi.mock('../../src/services/firebaseWhatsAppService', () => ({
  firebaseWhatsAppService: {
    subscribeConversation: subscribeConversationMock,
    checkChatOwnership: checkChatOwnershipMock,
  },
}));

import { useWhatsAppMissingChatDocs } from '../../src/app/hooks/useWhatsAppMissingChatDocs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

interface SubRecord {
  phone: string;
  onChat: (chat: WhatsAppConversation | null) => void;
  onError: (err: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

const subRecords: SubRecord[] = [];
const noOrders = [] as Order[];
const PHONE_A = '5511975526876';
const PHONE_B = '5511988887777';

function customerOf(phone: string, owner = 'partner-a', id = `cust-${phone}`): Customer {
  return {
    id,
    name: `Cliente ${phone}`,
    phone,
    createdAt: '2026-12-01T12:00:00.000Z',
    userId: owner,
  } as unknown as Customer;
}

let latestResolved: ReadonlyMap<string, WhatsAppConversation | null> = new Map();
let root: Root | undefined;
let container: HTMLDivElement | undefined;

function Probe(props: {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  viewer: WhatsAppConversationViewer;
}) {
  latestResolved = useWhatsAppMissingChatDocs(props);
  return null;
}

async function renderProbe(props: {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  viewer: WhatsAppConversationViewer;
}) {
  if (!root) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(<Probe {...props} />);
  });
}

async function flushAsync() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  subRecords.length = 0;
  latestResolved = new Map();
  subscribeConversationMock.mockReset();
  checkChatOwnershipMock.mockReset();
  subscribeConversationMock.mockImplementation(
    (phone: string, onChat: SubRecord['onChat'], onError: SubRecord['onError']) => {
      const record: SubRecord = { phone, onChat, onError, unsubscribe: vi.fn() };
      subRecords.push(record);
      return record.unsubscribe;
    }
  );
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

describe('useWhatsAppMissingChatDocs — integração com checkWhatsAppChatOwnership', () => {
  it('other → exclui da lista construída (sem fantasma) e sela a conversa aberta', async () => {
    checkChatOwnershipMock.mockResolvedValue({ [PHONE_A]: 'other' });
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a')],
      viewer: { uid: 'partner-a', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    await flushAsync();

    expect(checkChatOwnershipMock).toHaveBeenCalledTimes(1);
    expect(checkChatOwnershipMock).toHaveBeenCalledWith([PHONE_A]);

    const marker = latestResolved.get(PHONE_A);
    expect(marker).toBeTruthy();

    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
      resolvedChatDocs: latestResolved,
    });
    expect(list.find((c) => c.phone === PHONE_A)).toBeUndefined();

    const openReadOnly = resolveWhatsAppSelectedConversationReadOnly(
      { uid: 'partner-a', isAdmin: false },
      PHONE_A,
      { chatDoc: marker, customer: customerOf(PHONE_A, 'partner-a') }
    );
    expect(openReadOnly).toBe(true);
  });

  it('absent → grava null e sintetiza linha do cliente sem selo', async () => {
    checkChatOwnershipMock.mockResolvedValue({ [PHONE_A]: 'absent' });
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a')],
      viewer: { uid: 'partner-a', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    await flushAsync();

    expect(latestResolved.get(PHONE_A)).toBeNull();

    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
      resolvedChatDocs: latestResolved,
    });
    const item = list.find((c) => c.phone === PHONE_A);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('partner-a');
    expect(item!.readOnly).toBe(false);
  });

  it('own → não sintetiza por cima (não grava null)', async () => {
    checkChatOwnershipMock.mockResolvedValue({ [PHONE_A]: 'own' });
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a')],
      viewer: { uid: 'partner-a', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    await flushAsync();

    expect(latestResolved.has(PHONE_A)).toBe(false);
  });

  it('erro do callable → mantém NÃO resolvido (nunca presume absent)', async () => {
    checkChatOwnershipMock.mockRejectedValue(new Error('network-error'));
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a')],
      viewer: { uid: 'partner-a', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    await flushAsync();

    expect(latestResolved.has(PHONE_A)).toBe(false);
  });

  it('coalesce: múltiplos onError no mesmo tick viram uma única chamada em lote', async () => {
    checkChatOwnershipMock.mockResolvedValue({ [PHONE_A]: 'other', [PHONE_B]: 'absent' });
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'partner-a'), customerOf(PHONE_B, 'partner-a')],
      viewer: { uid: 'partner-a', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
      subRecords[1].onError(new Error('permission-denied'));
    });
    await flushAsync();

    expect(checkChatOwnershipMock).toHaveBeenCalledTimes(1);
    expect(checkChatOwnershipMock).toHaveBeenCalledWith([PHONE_A, PHONE_B]);
    expect(latestResolved.get(PHONE_A)).toBeTruthy();
    expect(latestResolved.get(PHONE_B)).toBeNull();
  });

  it('admin NÃO chama checkChatOwnership', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'admin-1')],
      viewer: { uid: 'admin-1', isAdmin: true },
    });

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    await flushAsync();

    expect(checkChatOwnershipMock).not.toHaveBeenCalled();
    expect(latestResolved.has(PHONE_A)).toBe(false);
  });

  it('troca de papel com callable em voo descarta resposta atrasada do papel antigo', async () => {
    let resolveLate!: (val: Record<string, 'absent' | 'own' | 'other'>) => void;
    checkChatOwnershipMock.mockReturnValue(
      new Promise((resolve) => {
        resolveLate = resolve;
      })
    );

    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'user-1')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    await flushAsync();

    // Promove a admin enquanto a resposta de parceiro ainda está em voo.
    await renderProbe({
      conversations: [],
      customers: [customerOf(PHONE_A, 'user-1')],
      viewer: { uid: 'user-1', isAdmin: true },
    });

    await act(async () => {
      resolveLate({ [PHONE_A]: 'absent' });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Resposta atrasada NÃO pode gravar `null` sob o papel de admin.
    expect(latestResolved.has(PHONE_A)).toBe(false);
  });
});
