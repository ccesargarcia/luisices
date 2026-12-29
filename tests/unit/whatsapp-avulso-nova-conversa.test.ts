import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { buildWhatsAppConversationList } from '../../src/app/utils/whatsappConversationMerge';
import type { WhatsAppConversation } from '../../src/app/types';

const require = createRequire(import.meta.url);
const chatScopeModule = require('../../functions/whatsapp/chatScope.js');
const {
  ensureWhatsAppConversationCore,
  markWhatsAppChatReadCore,
} = require('../../functions/whatsapp/conversationCore.js');
const { syncWhatsAppChatMessagesCore } = require('../../functions/whatsapp/syncCore.js');
const { recomputeWhatsAppChatSummary } = require('../../functions/whatsapp/deleteCore.js');

const normalizePhone = (value: string) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.startsWith('55') ? digits : `55${digits}`;
};
const serverTimestamp = () => 'server-time';

const PHONE = '5511975526876';
const OWNER_A = 'partner-a';
const OWNER_B = 'partner-b';
const ADMIN_UID = 'admin-1';

function createInMemoryDb(initial: Record<string, Record<string, Record<string, any>>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [col, docs] of Object.entries(initial)) {
    const map = new Map<string, Record<string, any>>();
    for (const [id, data] of Object.entries(docs)) {
      map.set(id, { ...data });
    }
    store.set(col, map);
  }

  const getCollection = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };

  const makeRef = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    get: async () => {
      const data = getCollection(col).get(id);
      return { id, exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const existing = getCollection(col).get(id);
      getCollection(col).set(id, opts?.merge && existing ? { ...existing, ...data } : { ...data });
    },
    update: async (data: Record<string, any>) => {
      const existing = getCollection(col).get(id);
      if (!existing) throw Object.assign(new Error('not-found'), { code: 'not-found' });
      getCollection(col).set(id, { ...existing, ...data });
    },
  });

  const makeQuery = (col: string, filters: Array<[string, any]> = [], orderField?: string, limitN?: number) => ({
    where: (field: string, _op: string, value: any) =>
      makeQuery(col, [...filters, [field, value]], orderField, limitN),
    orderBy: (field: string) => makeQuery(col, filters, field, limitN),
    limit: (n: number) => makeQuery(col, filters, orderField, n),
    get: async () => {
      let docs = Array.from(getCollection(col).entries()).map(([id, data]) => ({
        id,
        data: () => ({ ...data }),
        ref: makeRef(col, id),
      }));
      for (const [field, value] of filters) {
        docs = docs.filter((d) => d.data()[field] === value);
      }
      if (orderField) {
        docs.sort((a, b) => String(b.data()[orderField] || '').localeCompare(String(a.data()[orderField] || '')));
      }
      if (typeof limitN === 'number') docs = docs.slice(0, limitN);
      return { empty: docs.length === 0, docs };
    },
  });

  const db = {
    collection: (name: string) => ({
      doc: (id: string) => makeRef(name, id),
      where: (field: string, op: string, value: any) => makeQuery(name, [[field, value]]),
    }),
    runTransaction: async (cb: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (target: any) => target.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          const [col, id] = ref.path.split('/');
          const existing = getCollection(col).get(id);
          getCollection(col).set(id, opts?.merge && existing ? { ...existing, ...data } : { ...data });
        },
      };
      return cb(tx);
    },
    read: (col: string, id: string) => getCollection(col).get(id),
    listIds: (col: string) => Array.from(getCollection(col).keys()),
  };

  return db;
}

const sessionFor = (uid: string, role: 'user' | 'funcionario' | 'admin' = 'user') => async () => ({
  uid,
  profile: { role, permissions: { whatsapp: true } },
});

describe('Número avulso abre conversa NOVA do próprio parceiro (sem cruzar dados)', () => {
  it('1. não-admin abrindo telefone com doc de outro parceiro (create: true) cria fio composto novo sem tocar no original', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: {
          id: PHONE,
          phone: PHONE,
          userId: OWNER_A,
          customerName: 'Cliente da Parceira A',
          lastMessageText: 'Histórico secreto da A',
          lastMessageTimestamp: '2026-12-28T10:00:00.000Z',
        },
      },
    });

    expect(typeof chatScopeModule.resolveAuthorizedChat).toBe('function');
    const resolved = await chatScopeModule.resolveAuthorizedChat({}, PHONE, {
      db,
      assertActiveSession: sessionFor(OWNER_B),
      create: true,
    });

    const expectedChatId = `${PHONE}__${OWNER_B}`;
    expect(resolved).toEqual({ owner: OWNER_B, chatId: expectedChatId });

    // Fio novo pertence ao parceiro B.
    expect(db.read('whatsapp_chats', expectedChatId)).toMatchObject({
      id: expectedChatId,
      phone: PHONE,
      userId: OWNER_B,
    });

    // Fio original da parceira A permanece 100% intocado.
    expect(db.read('whatsapp_chats', PHONE)).toMatchObject({
      id: PHONE,
      phone: PHONE,
      userId: OWNER_A,
      customerName: 'Cliente da Parceira A',
      lastMessageText: 'Histórico secreto da A',
    });
  });

  it('2. reabrir o mesmo número (com create: true ou create: false) cai no fio composto existente do parceiro B', async () => {
    const scopedId = `${PHONE}__${OWNER_B}`;
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, customerName: 'Parceira A' },
        [scopedId]: { id: scopedId, phone: PHONE, userId: OWNER_B, customerName: 'Avulso B' },
      },
    });

    expect(typeof chatScopeModule.resolveAuthorizedChat).toBe('function');
    const r1 = await chatScopeModule.resolveAuthorizedChat({}, PHONE, {
      db,
      assertActiveSession: sessionFor(OWNER_B),
      create: true,
    });
    const r2 = await chatScopeModule.resolveAuthorizedChat({}, PHONE, {
      db,
      assertActiveSession: sessionFor(OWNER_B),
      create: false,
    });

    expect(r1).toEqual({ owner: OWNER_B, chatId: scopedId });
    expect(r2).toEqual({ owner: OWNER_B, chatId: scopedId });
  });

  it('3. portão do servidor bloqueia chatId explícito de outro parceiro ou de outro telefone', async () => {
    const foreignScopedId = `${PHONE}__${OWNER_A}`;
    const wrongPhoneScopedId = `5511900000000__${OWNER_B}`;
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A },
        [foreignScopedId]: { id: foreignScopedId, phone: PHONE, userId: OWNER_A },
      },
    });

    expect(typeof chatScopeModule.resolveAuthorizedChat).toBe('function');

    await expect(
      chatScopeModule.resolveAuthorizedChat({}, PHONE, {
        db,
        assertActiveSession: sessionFor(OWNER_B),
        chatId: PHONE,
        create: true,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      chatScopeModule.resolveAuthorizedChat({}, PHONE, {
        db,
        assertActiveSession: sessionFor(OWNER_B),
        chatId: foreignScopedId,
        create: true,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      chatScopeModule.resolveAuthorizedChat({}, PHONE, {
        db,
        assertActiveSession: sessionFor(OWNER_B),
        chatId: wrongPhoneScopedId,
        create: true,
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('4. ensureWhatsAppConversationCore devolve chatId composto e markWhatsAppChatReadCore atualiza só o fio novo', async () => {
    const scopedId = `${PHONE}__${OWNER_B}`;
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, unreadCount: 5, lastMessageText: 'da A' },
      },
    });

    const resolveChatScope = (request: any, phone: string, opts: any = {}) =>
      chatScopeModule.resolveAuthorizedChat(request, phone, {
        db,
        assertActiveSession: sessionFor(OWNER_B),
        ...opts,
      });

    const ensured = await ensureWhatsAppConversationCore({
      request: { data: { phone: '(11) 97552-6876', customerName: 'Novo Contato B' } },
      db,
      chatScope: resolveChatScope,
      normalizePhone,
      serverTimestamp,
    });

    expect(ensured).toEqual({ success: true, chatId: scopedId });
    expect(db.read('whatsapp_chats', scopedId)).toMatchObject({
      id: scopedId,
      phone: PHONE,
      userId: OWNER_B,
      customerName: 'Novo Contato B',
      lastMessageTimestamp: expect.any(String),
    });
    expect(db.read('whatsapp_chats', PHONE)?.unreadCount).toBe(5);
    expect(db.read('whatsapp_chats', PHONE)?.userId).toBe(OWNER_A);

    await markWhatsAppChatReadCore({
      request: { data: { phone: PHONE, chatId: scopedId } },
      db,
      chatScope: resolveChatScope,
      normalizePhone,
      serverTimestamp,
    });
    expect(db.read('whatsapp_chats', scopedId)?.unreadCount).toBe(0);
    expect(db.read('whatsapp_chats', PHONE)?.unreadCount).toBe(5);
  });

  it('5. P1 (fail-closed): sync em fio composto NÃO consulta Evolution nem importa histórico da instância compartilhada', async () => {
    const scopedId = `${PHONE}__${OWNER_B}`;
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Original A' },
        [scopedId]: { id: scopedId, phone: PHONE, userId: OWNER_B, lastMessageText: 'Msg própria B' },
      },
      whatsapp_messages: {
        wa_EVO1: { chatId: PHONE, phone: PHONE, userId: OWNER_A, text: 'Segredo da parceira A' },
      },
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          key: { id: 'EVO_LEAK', fromMe: true },
          message: { conversation: 'Histórico secreto da parceira A na Evolution' },
          messageTimestamp: 1735390000,
        },
        {
          key: { id: 'EVO1', fromMe: false },
          message: { conversation: 'Resposta recebida na conversa da A' },
          messageTimestamp: 1735390100,
        },
      ],
    });

    const res = await syncWhatsAppChatMessagesCore({
      request: { data: { phone: PHONE, chatId: scopedId } },
      db,
      chatScope: (request: any, phone: string, opts: any = {}) =>
        chatScopeModule.resolveAuthorizedChat(request, phone, {
          db,
          assertActiveSession: sessionFor(OWNER_B),
          ...opts,
        }),
      normalizePhone,
      apiKey: 'secret',
      apiUrl: 'https://example.invalid',
      instance: 'inst',
      serverTimestamp,
      fetchImpl: fetchMock,
    });

    expect(res).toMatchObject({ success: false, count: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    // Nenhuma mensagem da instância compartilhada entrou no fio de B.
    expect(db.listIds('whatsapp_messages')).toEqual(['wa_EVO1']);
    expect(db.read('whatsapp_messages', 'wa_EVO1')).toMatchObject({
      chatId: PHONE,
      userId: OWNER_A,
      text: 'Segredo da parceira A',
    });
    // Resumos de A e B permanecem intactos.
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Original A');
    expect(db.read('whatsapp_chats', scopedId)?.lastMessageText).toBe('Msg própria B');
  });

  it('5b. P1 regressão: fio legado (sem colisão) continua sincronizando normalmente', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: '' },
      },
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          key: { id: 'EVO_LEGACY', fromMe: true },
          message: { conversation: 'Histórico legado da A' },
          messageTimestamp: 1735390000,
        },
      ],
    });

    const res = await syncWhatsAppChatMessagesCore({
      request: { data: { phone: PHONE } },
      db,
      chatScope: (request: any, phone: string, opts: any = {}) =>
        chatScopeModule.resolveAuthorizedChat(request, phone, {
          db,
          assertActiveSession: sessionFor(OWNER_A),
          ...opts,
        }),
      normalizePhone,
      apiKey: 'secret',
      apiUrl: 'https://example.invalid',
      instance: 'inst',
      serverTimestamp,
      fetchImpl: fetchMock,
    });

    expect(res).toMatchObject({ success: true, count: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.read('whatsapp_messages', 'wa_EVO_LEGACY')).toMatchObject({
      chatId: PHONE,
      phone: PHONE,
      userId: OWNER_A,
      text: 'Histórico legado da A',
    });
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Histórico legado da A');
  });

  it('6. recomputeWhatsAppChatSummary recalcula apenas o chatId informado sem cruzar com o outro fio', async () => {
    const scopedId = `${PHONE}__${OWNER_B}`;
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A' },
        [scopedId]: { id: scopedId, phone: PHONE, userId: OWNER_B, lastMessageText: 'Velho B' },
      },
      whatsapp_messages: {
        m1: { chatId: PHONE, phone: PHONE, userId: OWNER_A, text: 'Msg A', sender: 'me', timestamp: '2026-12-28T12:00:00.000Z' },
        m2: { chatId: scopedId, phone: PHONE, userId: OWNER_B, text: 'Msg B', sender: 'me', timestamp: '2026-12-28T11:00:00.000Z' },
      },
    });

    await recomputeWhatsAppChatSummary({
      db,
      cleanNumber: PHONE,
      chatId: scopedId,
      serverTimestamp,
    });

    expect(db.read('whatsapp_chats', scopedId)?.lastMessageText).toBe('Msg B');
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Resumo A');
  });

  it('7. admin abrindo o número sem chatId continua vendo o doc legado com somente leitura (sem duplicar fio)', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, customerName: 'Parceira A' },
      },
    });

    expect(typeof chatScopeModule.resolveAuthorizedChat).toBe('function');
    await expect(
      chatScopeModule.resolveAuthorizedChat({}, PHONE, {
        db,
        assertActiveSession: sessionFor(ADMIN_UID, 'admin'),
        create: true,
      })
    ).rejects.toMatchObject({
      code: 'permission-denied',
      message: expect.stringMatching(/somente leitura/i),
    });

    expect(db.listIds('whatsapp_chats')).toEqual([PHONE]);
  });

  it('8. merge da lista: admin vê os dois fios distintos sem colidir; não-admin vê só o próprio fio', () => {
    const scopedId = `${PHONE}__${OWNER_B}`;
    const conversations: WhatsAppConversation[] = [
      {
        id: PHONE,
        phone: PHONE,
        customerName: 'Cliente da A',
        userId: OWNER_A,
        lastMessageText: 'Oi da A',
        lastMessageTimestamp: '2026-12-28T10:00:00.000Z',
        lastMessageSender: 'me',
        unreadCount: 0,
      },
      {
        id: scopedId,
        phone: PHONE,
        customerName: 'Avulso da B',
        userId: OWNER_B,
        lastMessageText: 'Oi da B',
        lastMessageTimestamp: '2026-12-28T11:00:00.000Z',
        lastMessageSender: 'me',
        unreadCount: 0,
      },
    ];

    const adminList = buildWhatsAppConversationList({
      conversations,
      customers: [],
      orders: [],
      isAdmin: true,
      currentUserId: ADMIN_UID,
      isFilterActive: false,
    });
    expect(adminList.map((c) => c.id)).toEqual([scopedId, PHONE]);
    expect(adminList.every((c) => c.readOnly === true)).toBe(true);

    const partnerBList = buildWhatsAppConversationList({
      conversations,
      customers: [],
      orders: [],
      isAdmin: false,
      currentUserId: OWNER_B,
      isFilterActive: false,
    });
    expect(partnerBList.map((c) => c.id)).toEqual([scopedId]);
    expect(partnerBList[0].readOnly).toBe(false);
  });

  it('9. P2: fio composto herda enriquecimento de pedidos do cliente do viewer e aparece no filtro with_orders', async () => {
    const { mergeWhatsAppConversations } = await import('../../src/app/utils/whatsappConversationMerge');
    const scopedId = `${PHONE}__${OWNER_B}`;
    const conversations: WhatsAppConversation[] = [
      {
        id: PHONE,
        phone: PHONE,
        customerName: 'Cliente da A',
        customerId: 'cust-a',
        userId: OWNER_A,
        lastMessageText: 'Oi da A',
        lastMessageTimestamp: '2026-12-28T10:00:00.000Z',
        lastMessageSender: 'me',
        unreadCount: 0,
      },
      {
        id: scopedId,
        phone: PHONE,
        customerName: 'Cliente da B',
        customerId: 'cust-b',
        userId: OWNER_B,
        lastMessageText: 'Oi da B',
        lastMessageTimestamp: '2026-12-28T11:00:00.000Z',
        lastMessageSender: 'me',
        unreadCount: 0,
      },
    ];
    const customers = [
      {
        id: 'cust-b',
        name: 'Cliente da B',
        phone: PHONE,
        userId: OWNER_B,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ] as any[];
    const orders = [
      {
        id: 'ord-b-1',
        customerId: 'cust-b',
        customerPhone: PHONE,
        productName: 'Topo de bolo',
        quantity: 2,
      },
    ] as any[];

    const partnerBWithOrders = mergeWhatsAppConversations({
      conversations,
      customers,
      orders,
      filterMode: 'with_orders',
      searchQuery: '',
      isAdmin: false,
      currentUserId: OWNER_B,
      isFilterActive: false,
    });

    expect(partnerBWithOrders).toHaveLength(1);
    expect(partnerBWithOrders[0]).toMatchObject({
      id: scopedId,
      phone: PHONE,
      orderCount: 1,
      lastOrderSummary: 'Topo de bolo (2 un)',
      readOnly: false,
    });

    // No admin, o cliente/pedido de B enriquece o fio de B sem cruzar para o fio legado de A.
    const adminList = buildWhatsAppConversationList({
      conversations,
      customers,
      orders,
      isAdmin: true,
      currentUserId: ADMIN_UID,
      isFilterActive: false,
    });
    const adminRowB = adminList.find((c) => c.id === scopedId);
    const adminRowA = adminList.find((c) => c.id === PHONE);
    expect(adminRowB).toMatchObject({ orderCount: 1, lastOrderSummary: 'Topo de bolo (2 un)' });
    expect(adminRowA?.orderCount).toBeUndefined();
  });
});
