import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { markWhatsAppChatReadCore, ensureWhatsAppConversationCore } = require('../../functions/whatsapp/conversationCore.js');
const normalizePhone = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.startsWith('55') ? digits : `55${digits}`;
};
const serverTimestamp = () => 'server-time';

function database({ customerExists = true, customerPhone = '(11) 99999-8888', chatExists = false, chatData = undefined as any } = {}) {
  const update = vi.fn().mockResolvedValue(undefined);
  const set = vi.fn().mockResolvedValue(undefined);
  const customerGet = vi.fn().mockResolvedValue({
    exists: customerExists,
    data: () => ({ phone: customerPhone }),
  });
  const chatGet = vi.fn().mockResolvedValue({
    exists: chatExists,
    data: () => chatData,
  });
  const runTransaction = vi.fn(async (callback: (tx: any) => Promise<any>) => {
    const tx = {
      get: (ref: any) => ref.get(),
      set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
    };
    return callback(tx);
  });
  const db = {
    runTransaction,
    collection: (name: string) => ({
      doc: (id: string) => name === 'customers'
        ? { get: customerGet }
        : { update, set, get: chatGet, id },
    }),
  };
  return { db, update, set, customerGet, chatGet, runTransaction };
}

describe('WhatsApp conversation callables core', () => {
  it('marks a scoped chat as read and resets only its unread count', async () => {
    const { db, update } = database();
    const chatScope = vi.fn().mockResolvedValue('partner-a');
    await expect(markWhatsAppChatReadCore({
      request: { data: { phone: '(11) 99999-8888' } }, db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });
    expect(chatScope).toHaveBeenCalledWith(expect.anything(), '5511999998888');
    expect(update).toHaveBeenCalledWith({ unreadCount: 0, updatedAt: 'server-time' });
  });

  it.each([undefined, '', 'abc'])('rejects an invalid phone before reading or writing: %s', async (phone) => {
    const { db, update } = database();
    const chatScope = vi.fn();
    await expect(markWhatsAppChatReadCore({
      request: { data: { phone } }, db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(chatScope).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('does not update a chat when ownership scope denies access', async () => {
    const { db, update } = database();
    const chatScope = vi.fn().mockRejectedValue(Object.assign(new Error('foreign chat'), { code: 'permission-denied' }));
    await expect(markWhatsAppChatReadCore({
      request: { data: { phone: '5511999998888' } }, db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(update).not.toHaveBeenCalled();
  });

  it('creates or updates conversation only after validating and reserving the scoped phone', async () => {
    const { db, set } = database();
    const chatScope = vi.fn().mockResolvedValue('partner-a');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '(11) 99999-8888', customerName: 'Ana', customerId: 'customer-1' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });
    expect(chatScope).toHaveBeenCalledWith(expect.anything(), '5511999998888', {
      customerId: 'customer-1', create: true,
    });
    expect(set).toHaveBeenCalledWith({
      userId: 'partner-a', id: '5511999998888', phone: '5511999998888',
      customerName: 'Ana', customerId: 'customer-1', updatedAt: 'server-time',
      lastMessageTimestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    }, { merge: true });
  });

  it('creates a custom-number conversation already carrying lastMessageTimestamp (Codex PR #440)', async () => {
    // Número Avulso: sem cliente e sem conversa existente. A listagem
    // (subscribeConversations) ordena por lastMessageTimestamp e o
    // Firestore exclui da query documentos sem o campo ordenado — sem
    // ele, a conversa nascia invisível para TODAS as fontes do selo e a
    // conversa aberta do próprio criador fail-clausurava, bloqueando a
    // primeira mensagem (que gravaria o campo). Deadlock do selo.
    const { db, set } = database();
    const chatScope = vi.fn().mockResolvedValue('admin-1');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '(11) 98888-7777', customerName: 'Número Avulso' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });
    expect(chatScope).toHaveBeenCalledWith(expect.anything(), '5511988887777', {
      customerId: undefined, create: true,
    });
    const payload = set.mock.calls[0][0];
    expect(payload.userId).toBe('admin-1');
    expect(payload.customerId).toBeNull();
    expect(payload.lastMessageTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Number.isNaN(new Date(payload.lastMessageTimestamp).getTime())).toBe(false);
  });

  it('fills lastMessageTimestamp for the bare chat created by authorizeChat before ensure reads it', async () => {
    // Estado real de produção do Número Avulso: o authorizeChat
    // (create: true) cria, na própria transação, o documento pelado
    // { id, phone, userId } ANTES de o ensure fazer o get seguinte.
    // Portanto a branch exercitada é exists: true com
    // lastMessageTimestamp ausente — não exists: false.
    const { db, set } = database({
      chatExists: true,
      chatData: { id: '5511988887777', phone: '5511988887777', userId: 'admin-1' },
    });
    const chatScope = vi.fn().mockResolvedValue('admin-1');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '(11) 98888-7777', customerName: 'Número Avulso' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });
    expect(chatScope).toHaveBeenCalledWith(expect.anything(), '5511988887777', {
      customerId: undefined, create: true,
    });
    const payload = set.mock.calls[0][0];
    expect(payload.userId).toBe('admin-1');
    expect(payload.customerId).toBeNull();
    expect(payload.lastMessageTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Number.isNaN(new Date(payload.lastMessageTimestamp).getTime())).toBe(false);
  });

  it('does not overwrite an existing lastMessageTimestamp when re-ensuring a conversation', async () => {
    // Ensure sobre conversa que já tem mensagens NÃO pode reordenar a
    // lista: o campo já gravado fica intocado.
    const { db, set } = database({
      chatExists: true,
      chatData: { userId: 'partner-a', lastMessageTimestamp: '2020-01-01T00:00:00.000Z' },
    });
    const chatScope = vi.fn().mockResolvedValue('partner-a');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '(11) 99999-8888', customerName: 'Ana', customerId: 'customer-1' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });
    const payload = set.mock.calls[0][0];
    expect(payload).not.toHaveProperty('lastMessageTimestamp');
  });

  it('does not fill lastMessageTimestamp recorded as null (post-deletion state)', async () => {
    // null é um estado deliberado (delete.js grava null quando a
    // conversa fica sem mensagens; o campo EXISTE e o documento segue
    // na query). Só a AUSÊNCIA do campo é o defeito da criação.
    const { db, set } = database({
      chatExists: true,
      chatData: { userId: 'partner-a', lastMessageTimestamp: null },
    });
    const chatScope = vi.fn().mockResolvedValue('partner-a');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '(11) 99999-8888', customerName: 'Ana', customerId: 'customer-1' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });
    const payload = set.mock.calls[0][0];
    expect(payload).not.toHaveProperty('lastMessageTimestamp');
  });

  it('rejects mismatched customer phone before reserving the chat', async () => {
    const { db, customerGet } = database({ customerPhone: '11911112222' });
    const chatScope = vi.fn();
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerId: 'customer-1' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(customerGet).toHaveBeenCalledOnce();
    expect(chatScope).not.toHaveBeenCalled();
  });

  it('rejects a missing customer and never creates an unlinked conversation', async () => {
    const { db, customerGet, set } = database({ customerExists: false });
    const chatScope = vi.fn();
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerId: 'missing' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(customerGet).toHaveBeenCalledOnce();
    expect(chatScope).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('does not persist a conversation when partner ownership validation rejects the scope', async () => {
    const { db, set } = database();
    const chatScope = vi.fn().mockRejectedValue(Object.assign(new Error('foreign customer'), {
      code: 'permission-denied',
    }));
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(chatScope).toHaveBeenCalledWith(expect.anything(), '5511999998888', {
      customerId: undefined, create: true,
    });
    expect(set).not.toHaveBeenCalled();
  });

  it('validates optional fields and phone before accessing Firestore', async () => {
    const { db, customerGet, set } = database();
    const chatScope = vi.fn();
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerName: 'x'.repeat(201) } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerId: 'x'.repeat(129) } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerId: 'nested/customer' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(customerGet).not.toHaveBeenCalled();
    expect(chatScope).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('does not overwrite a real message timestamp written between read and write (Codex PR #447)', async () => {
    const WEBHOOK_TIMESTAMP = '2026-12-28T16:30:00.000Z';
    let webhookCommitted = false;
    let store: Record<string, any> = {
      id: '5511999998888',
      phone: '5511999998888',
      userId: 'partner-a',
    };
    let attempts = 0;

    const commitWebhookIfNeeded = () => {
      if (webhookCommitted) return false;
      webhookCommitted = true;
      store = {
        ...store,
        lastMessageText: 'Oi, chegou!',
        lastMessageTimestamp: WEBHOOK_TIMESTAMP,
        lastMessageSender: 'customer',
      };
      return true;
    };

    const readSnapshot = () => {
      const frozen = { ...store };
      return { exists: true, data: () => frozen };
    };

    const chatRef = {
      id: '5511999998888',
      get: vi.fn(async () => {
        const snap = readSnapshot();
        // Simula o webhook gravando a mensagem real entre o get() e o set().
        commitWebhookIfNeeded();
        return snap;
      }),
      set: vi.fn(async (data: Record<string, any>) => {
        store = { ...store, ...data };
      }),
    };

    const runTransaction = vi.fn(async (callback: (tx: any) => Promise<any>) => {
      while (true) {
        attempts += 1;
        let versionAtRead = webhookCommitted ? 1 : 0;
        const bufferedWrites: Record<string, any>[] = [];
        const tx = {
          get: vi.fn(async () => {
            const snap = readSnapshot();
            versionAtRead = webhookCommitted ? 1 : 0;
            // Simula o webhook commitando após a leitura da 1ª tentativa.
            commitWebhookIfNeeded();
            return snap;
          }),
          set: vi.fn((_ref: any, data: Record<string, any>) => {
            bufferedWrites.push(data);
          }),
        };
        const result = await callback(tx);
        const currentVersion = webhookCommitted ? 1 : 0;
        if (currentVersion !== versionAtRead) {
          // Conflito otimista: o Firestore aborta os writes da tentativa e reexecuta.
          continue;
        }
        for (const write of bufferedWrites) {
          store = { ...store, ...write };
        }
        return result;
      }
    });

    const db = {
      runTransaction,
      collection: (name: string) => ({
        doc: (id: string) => name === 'customers'
          ? { get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ phone: '5511999998888' }) }) }
          : chatRef,
      }),
    };

    const chatScope = vi.fn().mockResolvedValue('partner-a');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerName: 'Ana', customerId: 'customer-1' } },
      db, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });

    // O timestamp real gravado pelo webhook vence; a transação reexecutou após conflito.
    expect(store.lastMessageTimestamp).toBe(WEBHOOK_TIMESTAMP);
    expect(runTransaction).toHaveBeenCalledTimes(1);
    expect(attempts).toBe(2);
    expect(chatRef.get).not.toHaveBeenCalled();
    expect(chatRef.set).not.toHaveBeenCalled();
  });

  it('performs all reads before writes inside runTransaction', async () => {
    const ops: string[] = [];
    const { db } = database({
      chatExists: true,
      chatData: { id: '5511999998888', phone: '5511999998888', userId: 'partner-a' },
    });
    const trackedDb = {
      ...db,
      runTransaction: vi.fn(async (callback: (tx: any) => Promise<any>) => {
        const tx = {
          get: vi.fn(async (ref: any) => {
            ops.push('get');
            return ref.get();
          }),
          set: vi.fn((ref: any, data: any, opts?: any) => {
            ops.push('set');
            return ref.set(data, opts);
          }),
        };
        return callback(tx);
      }),
    };
    const chatScope = vi.fn().mockResolvedValue('partner-a');
    await expect(ensureWhatsAppConversationCore({
      request: { data: { phone: '5511999998888', customerName: 'Ana' } },
      db: trackedDb, chatScope, normalizePhone, serverTimestamp,
    })).resolves.toEqual({ success: true });

    expect(trackedDb.runTransaction).toHaveBeenCalledTimes(1);
    expect(ops).toEqual(['get', 'set']);
  });
});
