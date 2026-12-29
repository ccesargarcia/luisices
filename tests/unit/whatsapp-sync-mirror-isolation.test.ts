import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { resolveAuthorizedChat } = require('../../functions/whatsapp/chatScope.js');
const { syncWhatsAppChatMessagesCore } = require('../../functions/whatsapp/syncCore.js');

const normalizePhone = (value: string) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.startsWith('55') ? digits : `55${digits}`;
};
const serverTimestamp = () => 'server-time';

const PHONE = '5511975526876';
const OWNER_A = 'partner-a';
const OWNER_B = 'partner-b';
const SCOPED_B = `${PHONE}__${OWNER_B}`;

function createInMemoryDb(initial: Record<string, Record<string, Record<string, any>>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [col, docs] of Object.entries(initial)) {
    const map = new Map<string, Record<string, any>>();
    for (const [id, data] of Object.entries(docs)) {
      map.set(id, { ...data });
    }
    store.set(col, map);
  }
  const getCol = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const makeRef = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    get: async () => {
      const data = getCol(col).get(id);
      return { id, exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const existing = getCol(col).get(id);
      getCol(col).set(id, opts?.merge && existing ? { ...existing, ...data } : { ...data });
    },
  });
  const makeQuery = (col: string, filters: Array<[string, any]> = [], limitN?: number) => ({
    where: (field: string, _op: string, value: any) =>
      makeQuery(col, [...filters, [field, value]], limitN),
    limit: (n: number) => makeQuery(col, filters, n),
    get: async () => {
      let docs = Array.from(getCol(col).entries()).map(([id, data]) => ({
        id,
        data: () => ({ ...data }),
        ref: makeRef(col, id),
      }));
      for (const [field, value] of filters) {
        docs = docs.filter((d) => d.data()[field] === value);
      }
      if (typeof limitN === 'number') docs = docs.slice(0, limitN);
      return { empty: docs.length === 0, docs };
    },
  });
  return {
    collection: (name: string) => ({
      doc: (id: string) => makeRef(name, id),
      where: (field: string, op: string, value: any) => makeQuery(name, [[field, value]]),
    }),
    runTransaction: async (cb: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (target: any) => target.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          const [col, id] = ref.path.split('/');
          const existing = getCol(col).get(id);
          getCol(col).set(id, opts?.merge && existing ? { ...existing, ...data } : { ...data });
        },
      };
      return cb(tx);
    },
    read: (col: string, id: string) => getCol(col).get(id),
    listIds: (col: string) => Array.from(getCol(col).keys()),
  };
}

const sessionFor = (uid: string) => async () => ({
  uid,
  profile: { role: 'user', permissions: { whatsapp: true } },
});

describe('P1 espelho: sync do legado nunca sobrescreve mensagem do fio composto', () => {
  it('(a) A sincroniza o legado quando existe fio composto de B -> bloqueado fail-closed, msg de B intacta', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A' },
        [SCOPED_B]: { id: SCOPED_B, phone: PHONE, userId: OWNER_B, lastMessageText: 'Envio B' },
      },
      whatsapp_messages: {
        wa_B_MSG_1: {
          chatId: SCOPED_B,
          phone: PHONE,
          userId: OWNER_B,
          sender: 'me',
          text: 'Texto privado de B',
          evolutionMessageId: 'B_MSG_1',
        },
      },
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          key: { id: 'B_MSG_1', fromMe: true },
          message: { conversation: 'Texto privado de B' },
          messageTimestamp: 1735390000,
        },
        {
          key: { id: 'UNATTRIBUTED_1', fromMe: true },
          message: { conversation: 'Mensagem sem autoria verificável' },
          messageTimestamp: 1735390100,
        },
      ],
    });

    const res = await syncWhatsAppChatMessagesCore({
      request: { data: { phone: PHONE } },
      db,
      chatScope: (request: any, phone: string, opts: any = {}) =>
        resolveAuthorizedChat(request, phone, {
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

    expect(res).toMatchObject({ success: false, count: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.listIds('whatsapp_messages')).toEqual(['wa_B_MSG_1']);
    expect(db.read('whatsapp_messages', 'wa_B_MSG_1')).toMatchObject({
      chatId: SCOPED_B,
      userId: OWNER_B,
      text: 'Texto privado de B',
    });
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Resumo A');
  });

  it('(a2) defesa em profundidade: mesmo sem query de composto, sync nunca sobrescreve wa_<id> de outro dono/fio', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A' },
      },
      whatsapp_messages: {
        wa_B_MSG_1: {
          chatId: SCOPED_B,
          phone: PHONE,
          userId: OWNER_B,
          sender: 'me',
          text: 'Texto privado de B',
          evolutionMessageId: 'B_MSG_1',
        },
      },
    });
    // Simula ausência da detecção prévia de fio composto (força a guarda por mensagem).
    const origCollection = db.collection.bind(db);
    db.collection = (name: string) => {
      const col = origCollection(name);
      if (name === 'whatsapp_chats') {
        return { doc: col.doc } as any;
      }
      return col;
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          key: { id: 'B_MSG_1', fromMe: true },
          message: { conversation: 'Texto privado de B' },
          messageTimestamp: 1735390000,
        },
        {
          key: { id: 'A_MSG_1', fromMe: true },
          message: { conversation: 'Mensagem nova da A' },
          messageTimestamp: 1735390100,
        },
      ],
    });

    const res = await syncWhatsAppChatMessagesCore({
      request: { data: { phone: PHONE } },
      db,
      chatScope: vi.fn().mockResolvedValue({ owner: OWNER_A, chatId: PHONE }),
      normalizePhone,
      apiKey: 'secret',
      apiUrl: 'https://example.invalid',
      instance: 'inst',
      serverTimestamp,
      fetchImpl: fetchMock,
    });

    // Posse existente vence: wa_B_MSG_1 fica intacta com B; wa_A_MSG_1 entra para A.
    expect(db.read('whatsapp_messages', 'wa_B_MSG_1')).toMatchObject({
      chatId: SCOPED_B,
      userId: OWNER_B,
      text: 'Texto privado de B',
    });
    expect(db.read('whatsapp_messages', 'wa_A_MSG_1')).toMatchObject({
      chatId: PHONE,
      userId: OWNER_A,
      text: 'Mensagem nova da A',
    });
    expect(res).toMatchObject({ success: true, count: 1 });
  });

  it('(b) B sincroniza o composto -> continua barrado (regressão do P1 original)', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A },
        [SCOPED_B]: { id: SCOPED_B, phone: PHONE, userId: OWNER_B },
      },
    });
    const fetchMock = vi.fn();

    const res = await syncWhatsAppChatMessagesCore({
      request: { data: { phone: PHONE, chatId: SCOPED_B } },
      db,
      chatScope: (request: any, phone: string, opts: any = {}) =>
        resolveAuthorizedChat(request, phone, {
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
  });

  it('(c) telefone SEM fio composto sincroniza como hoje', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: '' },
      },
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          key: { id: 'ONLY_A', fromMe: true },
          message: { conversation: 'Histórico único da A' },
          messageTimestamp: 1735390000,
        },
      ],
    });

    const res = await syncWhatsAppChatMessagesCore({
      request: { data: { phone: PHONE } },
      db,
      chatScope: (request: any, phone: string, opts: any = {}) =>
        resolveAuthorizedChat(request, phone, {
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
    expect(db.read('whatsapp_messages', 'wa_ONLY_A')).toMatchObject({
      chatId: PHONE,
      userId: OWNER_A,
      text: 'Histórico único da A',
    });
  });
});
