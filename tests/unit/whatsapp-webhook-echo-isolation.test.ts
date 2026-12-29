import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const webhookCore = require('../../functions/whatsapp/webhookCore.js');

const PHONE = '5511975526876';
const OWNER_A = 'partner-a';
const OWNER_B = 'partner-b';
const SCOPED_B = `${PHONE}__${OWNER_B}`;
const serverTimestamp = () => 'server-time';
const increment = (n: number) => ({ __increment: n });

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
  const applyValue = (prev: any, next: any) => {
    if (next && typeof next === 'object' && typeof next.__increment === 'number') {
      return (typeof prev === 'number' ? prev : 0) + next.__increment;
    }
    return next;
  };
  const mergeDoc = (existing: Record<string, any> | undefined, data: Record<string, any>, merge: boolean) => {
    const base = merge && existing ? { ...existing } : {};
    for (const [k, v] of Object.entries(data)) {
      base[k] = applyValue(existing?.[k], v);
    }
    return base;
  };
  const makeRef = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    get: async () => {
      const data = getCol(col).get(id);
      return { id, exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      getCol(col).set(id, mergeDoc(getCol(col).get(id), data, Boolean(opts?.merge)));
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
          getCol(col).set(id, mergeDoc(getCol(col).get(id), data, Boolean(opts?.merge)));
        },
      };
      return cb(tx);
    },
    read: (col: string, id: string) => getCol(col).get(id),
    listIds: (col: string) => Array.from(getCol(col).keys()),
  };
}

describe('Isolamento de eco fromMe no webhook (PR #458 rodada 2)', () => {
  it('1. B envia pelo fio composto -> eco fromMe chega -> mensagem fica SÓ no fio de B; legado de A intacto', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A', unreadCount: 2 },
        [SCOPED_B]: { id: SCOPED_B, phone: PHONE, userId: OWNER_B, lastMessageText: 'Msg de B', unreadCount: 0 },
      },
      whatsapp_messages: {
        wa_ECHO_B_1: {
          chatId: SCOPED_B,
          phone: PHONE,
          userId: OWNER_B,
          sender: 'me',
          text: 'Msg de B',
          evolutionMessageId: 'ECHO_B_1',
        },
      },
    });

    const result = await webhookCore.processWebhookUpsertMessage({
      db,
      cleanPhone: PHONE,
      fromMe: true,
      messageText: 'Msg de B',
      evolutionMessageId: 'ECHO_B_1',
      nowIso: '2026-12-29T01:00:00.000Z',
      increment,
      serverTimestamp,
    });

    expect(result).toMatchObject({ stored: false, ignored: 'duplicate_correlated_echo', chatId: SCOPED_B });
    expect(db.listIds('whatsapp_messages')).toEqual(['wa_ECHO_B_1']);
    expect(db.read('whatsapp_messages', 'wa_ECHO_B_1')).toMatchObject({
      chatId: SCOPED_B,
      userId: OWNER_B,
      text: 'Msg de B',
    });
    expect(db.read('whatsapp_chats', PHONE)).toMatchObject({
      lastMessageText: 'Resumo A',
      unreadCount: 2,
    });
  });

  it('2. eco fromMe sem correlação (ex.: corrida eco × send) + existe fio composto -> nada é arquivado no legado', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A', unreadCount: 1 },
        [SCOPED_B]: { id: SCOPED_B, phone: PHONE, userId: OWNER_B, lastMessageText: '' },
      },
    });

    const result = await webhookCore.processWebhookUpsertMessage({
      db,
      cleanPhone: PHONE,
      fromMe: true,
      messageText: 'Eco rápido de B antes do send salvar',
      evolutionMessageId: 'RACE_ECHO_1',
      nowIso: '2026-12-29T01:00:00.000Z',
      increment,
      serverTimestamp,
    });

    expect(result).toMatchObject({
      stored: false,
      ignored: 'uncorrelated_from_me_with_composite_chat',
    });
    expect(db.listIds('whatsapp_messages')).toEqual([]);
    expect(db.read('whatsapp_chats', PHONE)).toMatchObject({
      lastMessageText: 'Resumo A',
      unreadCount: 1,
    });
  });

  it('3. eco fromMe sem correlação + SEM fio composto -> comportamento atual preservado (arquiva no legado)', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Antigo', unreadCount: 3 },
      },
    });

    const result = await webhookCore.processWebhookUpsertMessage({
      db,
      cleanPhone: PHONE,
      fromMe: true,
      messageText: 'Enviado pelo WhatsApp Web da A',
      evolutionMessageId: 'LEGACY_ECHO_1',
      nowIso: '2026-12-29T01:00:00.000Z',
      increment,
      serverTimestamp,
    });

    expect(result).toMatchObject({ stored: true, ignored: null, chatId: PHONE });
    expect(db.read('whatsapp_messages', 'wa_LEGACY_ECHO_1')).toMatchObject({
      chatId: PHONE,
      userId: OWNER_A,
      sender: 'me',
      text: 'Enviado pelo WhatsApp Web da A',
    });
    expect(db.read('whatsapp_chats', PHONE)).toMatchObject({
      lastMessageText: 'Enviado pelo WhatsApp Web da A',
      unreadCount: 3, // fromMe não mexe no unreadCount
    });
  });

  it('4. resposta do cliente (fromMe=false) com fio composto existente -> cai no legado (decisão A)', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A', unreadCount: 1 },
        [SCOPED_B]: { id: SCOPED_B, phone: PHONE, userId: OWNER_B, lastMessageText: 'Resumo B', unreadCount: 0 },
      },
    });

    const result = await webhookCore.processWebhookUpsertMessage({
      db,
      cleanPhone: PHONE,
      fromMe: false,
      messageText: 'Resposta da cliente',
      evolutionMessageId: 'CUST_MSG_1',
      nowIso: '2026-12-29T01:01:00.000Z',
      increment,
      serverTimestamp,
    });

    expect(result).toMatchObject({ stored: true, ignored: null, chatId: PHONE });
    expect(db.read('whatsapp_messages', 'wa_CUST_MSG_1')).toMatchObject({
      chatId: PHONE,
      userId: OWNER_A,
      sender: 'customer',
      text: 'Resposta da cliente',
    });
    expect(db.read('whatsapp_chats', PHONE)).toMatchObject({
      lastMessageText: 'Resposta da cliente',
      unreadCount: 2,
    });
    expect(db.read('whatsapp_chats', SCOPED_B)?.lastMessageText).toBe('Resumo B');
  });

  it('5. dedupe: eco repetido da mesma mensagem não duplica registro nem infla contador', async () => {
    const db = createInMemoryDb({
      whatsapp_chats: {
        [PHONE]: { id: PHONE, phone: PHONE, userId: OWNER_A, lastMessageText: 'Resumo A', unreadCount: 1 },
      },
    });

    const first = await webhookCore.processWebhookUpsertMessage({
      db,
      cleanPhone: PHONE,
      fromMe: true,
      messageText: 'Primeira entrega',
      evolutionMessageId: 'DUP_1',
      nowIso: '2026-12-29T01:00:00.000Z',
      increment,
      serverTimestamp,
    });
    const second = await webhookCore.processWebhookUpsertMessage({
      db,
      cleanPhone: PHONE,
      fromMe: true,
      messageText: 'Primeira entrega',
      evolutionMessageId: 'DUP_1',
      nowIso: '2026-12-29T01:00:05.000Z',
      increment,
      serverTimestamp,
    });

    expect(first).toMatchObject({ stored: true, chatId: PHONE });
    expect(second).toMatchObject({ stored: false, ignored: 'duplicate_correlated_echo', chatId: PHONE });
    expect(db.listIds('whatsapp_messages')).toEqual(['wa_DUP_1']);
    expect(db.read('whatsapp_chats', PHONE)?.unreadCount).toBe(1);
  });

  it('6. buildEvolutionMessageDocId sanitiza IDs inválidos e aceita IDs válidos', () => {
    expect(webhookCore.buildEvolutionMessageDocId('ABC_123')).toBe('wa_ABC_123');
    expect(webhookCore.buildEvolutionMessageDocId('bad/id')).toBeNull();
    expect(webhookCore.buildEvolutionMessageDocId('')).toBeNull();
    expect(webhookCore.buildEvolutionMessageDocId(null)).toBeNull();
  });
});
