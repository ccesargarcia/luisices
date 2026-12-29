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

  it('(a2) defesa em profundidade: mesmo sem doc composto, sync nunca sobrescreve wa_<id> de outro dono/fio', async () => {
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

  it('(d) corrida TOCTOU: composto de B criado durante fetch em voo aborta importação sem gravar msg nem resumo', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A' },
      },
    });

    let resolveFetch!: (value: any) => void;
    const fetchPromise = new Promise((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi.fn(() => fetchPromise);

    const syncPromise = syncWhatsAppChatMessagesCore({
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

    // Aguarda o fetch iniciar (checagem pré-fetch já passou).
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // Enquanto o fetch de A está em voo, B cria o fio composto e "envia"
    // uma mensagem que ainda NÃO existe em whatsapp_messages.
    await db.collection('whatsapp_chats').doc(SCOPED_B).set({
      id: SCOPED_B,
      phone: PHONE,
      userId: OWNER_B,
      lastMessageText: 'Envio B em corrida',
    });

    resolveFetch({
      ok: true,
      json: async () => [
        {
          key: { id: 'B_RACE_1', fromMe: true },
          message: { conversation: 'Mensagem privada de B em corrida' },
          messageTimestamp: 1735390200,
        },
      ],
    });

    const res = await syncPromise;

    expect(res).toMatchObject({ success: false, count: 0 });
    expect(db.listIds('whatsapp_messages')).toEqual([]);
    expect(db.read('whatsapp_messages', 'wa_B_RACE_1')).toBeUndefined();
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Resumo A');
    expect(db.read('whatsapp_chats', SCOPED_B)?.lastMessageText).toBe('Envio B em corrida');
  });

  it('(e) corrida TOCTOU no commit: composto criado entre leitura da query e commit força retry e aborta sem gravar', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A' },
      },
    });
    const origRunTransaction = db.runTransaction.bind(db);
    let injected = false;
    let attempts = 0;

    // Simula a semântica serializável do Firestore: se o documento composto
    // surgir depois de transaction.get(query) e antes do commit, a tentativa
    // é descartada e reexecutada do zero.
    db.runTransaction = async (cb: (tx: any) => Promise<any>) => {
      while (true) {
        attempts += 1;
        const bufferedWrites: Array<{ ref: any; data: Record<string, any>; opts?: { merge?: boolean } }> = [];
        let queriedComposite = false;
        const tx = {
          get: async (target: any) => {
            if (typeof target.where === 'function') {
              queriedComposite = true;
            }
            return target.get();
          },
          set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
            bufferedWrites.push({ ref, data, opts });
          },
        };
        const result = await cb(tx);
        if (queriedComposite && !injected) {
          injected = true;
          await db.collection('whatsapp_chats').doc(SCOPED_B).set({
            id: SCOPED_B,
            phone: PHONE,
            userId: OWNER_B,
            lastMessageText: 'Envio B concorrente',
          });
          // Conflito de range detectado pelo Firestore -> descarta writes e faz retry.
          continue;
        }
        await origRunTransaction(async (realTx) => {
          for (const w of bufferedWrites) {
            realTx.set(w.ref, w.data, w.opts);
          }
        });
        return result;
      }
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          key: { id: 'B_COMMIT_RACE', fromMe: true },
          message: { conversation: 'Não pode vazar para A' },
          messageTimestamp: 1735390300,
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

    expect(injected).toBe(true);
    expect(attempts).toBe(2);
    expect(res).toMatchObject({ success: false, count: 0 });
    expect(db.listIds('whatsapp_messages')).toEqual([]);
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Resumo A');
  });

  it('(f) fallback sem chatsCol.where com candidatas falha fechado (zero gravações)', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A' },
      },
    });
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
          key: { id: 'MSG_NO_WHERE_1', fromMe: true },
          message: { conversation: 'Não pode gravar sem revalidação' },
          messageTimestamp: 1735390400,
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

    expect(res).toMatchObject({ success: false, count: 0 });
    expect(db.listIds('whatsapp_messages')).toEqual([]);
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Resumo A');
  });

  it('(g) sync com mais de 500 candidatas importa em lotes transacionais de <= 400 escritas (sem estourar 500)', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: '' },
      },
    });
    const origRunTransaction = db.runTransaction.bind(db);
    const writesPerTx: number[] = [];
    db.runTransaction = async (cb: (tx: any) => Promise<any>) => {
      let writeCount = 0;
      const result = await origRunTransaction(async (realTx) => {
        const countingTx = {
          get: (target: any) => realTx.get(target),
          set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
            writeCount += 1;
            if (writeCount > 500) {
              throw new Error('Too many writes in transaction (>500)');
            }
            return realTx.set(ref, data, opts);
          },
        };
        return cb(countingTx);
      });
      writesPerTx.push(writeCount);
      return result;
    };

    const TOTAL = 550;
    const records = Array.from({ length: TOTAL }, (_, i) => ({
      key: { id: `BULK_${i}`, fromMe: i % 2 === 0 },
      message: { conversation: `Msg ${i}` },
      messageTimestamp: 1735390000 + i,
    }));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => records,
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

    expect(res).toMatchObject({ success: true, count: TOTAL });
    expect(writesPerTx.length).toBeGreaterThanOrEqual(2);
    for (const count of writesPerTx) {
      expect(count).toBeLessThanOrEqual(401);
    }
    expect(db.listIds('whatsapp_messages')).toHaveLength(TOTAL);
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe(`Msg ${TOTAL - 1}`);
  });

  it('(h) composto criado entre lote 1 e lote 2 aborta lote 2 e não grava mensagens posteriores', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: '' },
      },
    });
    const origRunTransaction = db.runTransaction.bind(db);
    let txCalls = 0;
    db.runTransaction = async (cb: (tx: any) => Promise<any>) => {
      txCalls += 1;
      const result = await origRunTransaction(cb);
      if (txCalls === 1) {
        // B cria fio composto entre o commit do lote 1 e o início do lote 2.
        await db.collection('whatsapp_chats').doc(SCOPED_B).set({
          id: SCOPED_B,
          phone: PHONE,
          userId: OWNER_B,
          lastMessageText: 'Envio B entre lotes',
        });
      }
      return result;
    };

    const TOTAL = 450;
    const records = Array.from({ length: TOTAL }, (_, i) => ({
      key: { id: `RACE_BATCH_${i}`, fromMe: true },
      message: { conversation: `Msg ${i}` },
      messageTimestamp: 1735390000 + i,
    }));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => records,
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

    expect(txCalls).toBe(2);
    expect(res).toMatchObject({ success: false, count: 400 });
    expect(db.listIds('whatsapp_messages')).toHaveLength(400);
    expect(db.read('whatsapp_messages', 'wa_RACE_BATCH_399')).toBeDefined();
    expect(db.read('whatsapp_messages', 'wa_RACE_BATCH_400')).toBeUndefined();
    expect(db.read('whatsapp_messages', 'wa_RACE_BATCH_449')).toBeUndefined();
    expect(db.read('whatsapp_chats', PHONE)?.lastMessageText).toBe('Msg 399');
  });
});
