import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { recomputeWhatsAppChatSummary } = require('../../functions/whatsapp/deleteCore.js');

const PHONE = '5511999998888';
const serverTimestamp = () => 'server-time';

interface MsgRecord {
  chatId: string;
  text: string;
  sender: string;
  timestamp?: string | null;
}

function createTransactionalDb({
  initialMessages,
  initialChat = {},
  onAfterQuery,
}: {
  initialMessages: MsgRecord[];
  initialChat?: Record<string, any>;
  onAfterQuery?: (state: { messages: MsgRecord[]; chat: Record<string, any>; bumpChatVersion: () => void }) => void;
}) {
  let messages: MsgRecord[] = [...initialMessages];
  let chat: Record<string, any> = { ...initialChat };
  let chatVersion = 0;
  let injected = false;
  let attempts = 0;

  const bumpChatVersion = () => {
    chatVersion += 1;
  };

  const queryLastMessage = () => {
    const filtered = messages
      .filter((m) => m.chatId === PHONE)
      .sort((a, b) => String(b.timestamp ?? '').localeCompare(String(a.timestamp ?? '')));
    const top = filtered[0] ? { ...filtered[0] } : undefined;
    return {
      empty: !top,
      docs: top ? [{ data: () => top }] : [],
    };
  };

  const lastMsgQuery = {
    kind: 'query' as const,
    get: vi.fn(async () => {
      const snap = queryLastMessage();
      if (!injected && onAfterQuery) {
        injected = true;
        onAfterQuery({ messages, chat, bumpChatVersion });
      }
      return snap;
    }),
  };

  const chatRef = {
    kind: 'doc' as const,
    id: PHONE,
    get: vi.fn(async () => ({
      exists: Object.keys(chat).length > 0,
      data: () => ({ ...chat }),
    })),
    set: vi.fn(async (data: Record<string, any>) => {
      chat = { ...chat, ...data };
      chatVersion += 1;
    }),
  };

  const ops: string[] = [];
  const runTransaction = vi.fn(async (callback: (tx: any) => Promise<any>) => {
    while (true) {
      attempts += 1;
      let readChatVersion: number | null = null;
      let chatRead = false;
      const bufferedWrites: Array<Record<string, any>> = [];

      const tx = {
        get: vi.fn(async (target: any) => {
          if (target.kind === 'query') {
            ops.push('query');
            const snap = queryLastMessage();
            if (!injected && onAfterQuery) {
              injected = true;
              onAfterQuery({ messages, chat, bumpChatVersion });
            }
            return snap;
          }
          ops.push('get-chat');
          chatRead = true;
          readChatVersion = chatVersion;
          return {
            exists: Object.keys(chat).length > 0,
            data: () => ({ ...chat }),
          };
        }),
        set: vi.fn((_ref: any, data: Record<string, any>) => {
          ops.push('set-chat');
          bufferedWrites.push(data);
        }),
      };

      const result = await callback(tx);
      if (chatRead && readChatVersion !== chatVersion) {
        // Conflito no read-set (chatRef alterado por webhook concorrente): aborta e reexecuta.
        continue;
      }
      for (const write of bufferedWrites) {
        chat = { ...chat, ...write };
        chatVersion += 1;
      }
      return result;
    }
  });

  const db = {
    runTransaction,
    collection: (name: string) => {
      if (name === 'whatsapp_messages') {
        return {
          where: () => ({
            orderBy: () => ({
              limit: () => lastMsgQuery,
            }),
          }),
        };
      }
      return {
        doc: () => chatRef,
      };
    },
  };

  return {
    db,
    runTransaction,
    chatRef,
    lastMsgQuery,
    ops,
    getChat: () => chat,
    getAttempts: () => attempts,
  };
}

describe('recomputeWhatsAppChatSummary (delete.js)', () => {
  it('re-executa a transação quando o webhook grava mensagem nova entre a query e o set (ramo não vazio)', async () => {
    const OLD_TS = '2026-12-28T10:00:00.000Z';
    const NEW_TS = '2026-12-28T16:45:00.000Z';
    const harness = createTransactionalDb({
      initialMessages: [{ chatId: PHONE, text: 'Penúltima', sender: 'me', timestamp: OLD_TS }],
      initialChat: { id: PHONE, phone: PHONE, lastMessageText: 'Apagada', lastMessageTimestamp: '2026-12-28T12:00:00.000Z' },
      onAfterQuery: ({ messages, chat, bumpChatVersion }) => {
        messages.push({ chatId: PHONE, text: 'Nova do webhook', sender: 'customer', timestamp: NEW_TS });
        chat.lastMessageText = 'Nova do webhook';
        chat.lastMessageTimestamp = NEW_TS;
        chat.lastMessageSender = 'customer';
        bumpChatVersion();
      },
    });

    await recomputeWhatsAppChatSummary({ db: harness.db, cleanNumber: PHONE, serverTimestamp });

    expect(harness.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.getAttempts()).toBe(2);
    expect(harness.getChat().lastMessageText).toBe('Nova do webhook');
    expect(harness.getChat().lastMessageTimestamp).toBe(NEW_TS);
    expect(harness.getChat().lastMessageSender).toBe('customer');
  });

  it('re-executa a transação quando o webhook grava mensagem nova após query vazia (não sobrescreve com null)', async () => {
    const NEW_TS = '2026-12-28T16:46:00.000Z';
    const harness = createTransactionalDb({
      initialMessages: [],
      initialChat: { id: PHONE, phone: PHONE, lastMessageText: 'Apagada', lastMessageTimestamp: '2026-12-28T12:00:00.000Z' },
      onAfterQuery: ({ messages, chat, bumpChatVersion }) => {
        messages.push({ chatId: PHONE, text: 'Chegou agora', sender: 'customer', timestamp: NEW_TS });
        chat.lastMessageText = 'Chegou agora';
        chat.lastMessageTimestamp = NEW_TS;
        chat.lastMessageSender = 'customer';
        bumpChatVersion();
      },
    });

    await recomputeWhatsAppChatSummary({ db: harness.db, cleanNumber: PHONE, serverTimestamp });

    expect(harness.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.getAttempts()).toBe(2);
    expect(harness.getChat().lastMessageText).toBe('Chegou agora');
    expect(harness.getChat().lastMessageTimestamp).toBe(NEW_TS);
    expect(harness.getChat().lastMessageSender).toBe('customer');
  });

  it('grava resumo vazio com lastMessageTimestamp null quando não restam mensagens', async () => {
    const harness = createTransactionalDb({
      initialMessages: [],
      initialChat: { id: PHONE, phone: PHONE, lastMessageText: 'Apagada', lastMessageTimestamp: '2026-12-28T12:00:00.000Z' },
    });

    await recomputeWhatsAppChatSummary({ db: harness.db, cleanNumber: PHONE, serverTimestamp });

    expect(harness.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.getChat()).toMatchObject({
      lastMessageText: '',
      lastMessageTimestamp: null,
      updatedAt: 'server-time',
    });
  });

  it('não fabrica timestamp atual quando a última mensagem restante não tem timestamp', async () => {
    const harness = createTransactionalDb({
      initialMessages: [{ chatId: PHONE, text: 'Legada sem data', sender: 'customer', timestamp: null }],
      initialChat: { id: PHONE, phone: PHONE },
    });

    await recomputeWhatsAppChatSummary({ db: harness.db, cleanNumber: PHONE, serverTimestamp });

    expect(harness.getChat().lastMessageText).toBe('Legada sem data');
    expect(harness.getChat().lastMessageTimestamp).toBeNull();
  });
});
