import { describe, expect, it, vi } from 'vitest';
import { syncWhatsAppChatMessagesCore } from '../../functions/whatsapp/syncCore';

const normalizePhone = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.startsWith('55') ? digits : `55${digits}`;
};

function createHarness({
  customerDocs = [{ id: 'customer-1', name: 'Ana', phone: '(11) 99999-8888' }],
  customerQueryError,
  existingChat,
}: {
  customerDocs?: Array<{ id: string; name: string; phone: string }>;
  customerQueryError?: Error;
  existingChat?: Record<string, unknown>;
} = {}) {
  const messageWrites: Array<{ id: string; data: Record<string, unknown>; options: unknown }> = [];
  const chatWrites: Array<{ id: string; data: Record<string, unknown>; options: unknown }> = [];
  let chatState: Record<string, unknown> | undefined = existingChat ? { ...existingChat } : undefined;
  const serverTimestamp = vi.fn(() => 'server-time');
  const customerGet = vi.fn(async () => {
    if (customerQueryError) throw customerQueryError;
    return { docs: customerDocs.map((item) => ({ id: item.id, data: () => item })) };
  });
  const setChat = async (id: string, data: Record<string, unknown>, options: unknown) => {
    chatWrites.push({ id, data, options });
    chatState = { ...(chatState ?? {}), ...data };
  };
  const messageDocs = new Map<string, Record<string, unknown>>();
  const chatQueryGet = vi.fn(async () => ({ empty: true, docs: [] }));
  const makeQuery = () => ({
    where: vi.fn(() => makeQuery()),
    limit: vi.fn(() => makeQuery()),
    get: chatQueryGet,
  });
  const db = {
    runTransaction: vi.fn(async (callback: (tx: any) => Promise<any>) => {
      const tx = {
        get: vi.fn(async (target: any) => target.get()),
        set: vi.fn(async (ref: { id: string; col?: string }, data: Record<string, unknown>, options: unknown) => {
          if (ref.col === 'whatsapp_messages') {
            messageWrites.push({ id: ref.id, data, options });
            const existing = messageDocs.get(ref.id);
            messageDocs.set(ref.id, options && (options as any).merge && existing ? { ...existing, ...data } : { ...data });
          } else {
            await setChat(ref.id, data, options);
          }
        }),
      };
      return callback(tx);
    }),
    collection: (name: string) => {
      if (name === 'customers') {
        return {
          where: vi.fn(() => ({ limit: vi.fn(() => ({ get: customerGet })) })),
        };
      }
      return {
        where: vi.fn(() => makeQuery()),
        doc: (id: string) => ({
          id,
          col: name,
          get: vi.fn(async () => {
            if (name === 'whatsapp_messages') {
              const existing = messageDocs.get(id);
              return { exists: existing !== undefined, data: () => (existing ? { ...existing } : undefined) };
            }
            return { exists: chatState !== undefined, data: () => (chatState ? { ...chatState } : undefined) };
          }),
          set: vi.fn(async (data: Record<string, unknown>, options: unknown) => {
            if (name === 'whatsapp_messages') {
              messageWrites.push({ id, data, options });
              const existing = messageDocs.get(id);
              messageDocs.set(id, options && (options as any).merge && existing ? { ...existing, ...data } : { ...data });
            } else {
              await setChat(id, data, options);
            }
          }),
        }),
      };
    },
  };
  const chatScope = vi.fn().mockResolvedValue('partner-1');
  const fetchImpl = vi.fn();
  const dependencies = {
    request: { auth: { uid: 'staff-1' }, data: { phone: '(11) 99999-8888' as unknown } },
    db,
    chatScope,
    normalizePhone,
    apiKey: 'api-secret',
    apiUrl: 'https://evolution.example',
    instance: 'atelier main',
    serverTimestamp,
    fetchImpl,
  };
  return {
    dependencies,
    db,
    chatScope,
    fetchImpl,
    customerGet,
    messageWrites,
    chatWrites,
    serverTimestamp,
    setExistingChat: (next: Record<string, unknown>) => {
      chatState = { ...next };
    },
  };
}

describe('syncWhatsAppChatMessagesCore', () => {
  it.each([undefined, '', 'telefone inválido'])('rejeita telefone inválido sem consultar o chat nem a API: %s', async (phone) => {
    const harness = createHarness();
    harness.dependencies.request.data.phone = phone;

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    expect(harness.chatScope).not.toHaveBeenCalled();
    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.messageWrites).toHaveLength(0);
  });

  it('exige a chave antes de acessar o chat ou a Evolution API', async () => {
    const harness = createHarness();
    harness.dependencies.apiKey = '';

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    expect(harness.chatScope).not.toHaveBeenCalled();
    expect(harness.fetchImpl).not.toHaveBeenCalled();
  });

  it('bloqueia acesso fora do parceiro antes de chamar a API ou gravar mensagens', async () => {
    const harness = createHarness();
    harness.chatScope.mockRejectedValue(Object.assign(new Error('chat fora do parceiro'), {
      code: 'permission-denied',
    }));

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.messageWrites).toHaveLength(0);
    expect(harness.chatWrites).toHaveLength(0);
  });

  it('consulta o histórico e persiste somente mensagens identificáveis e com texto', async () => {
    const harness = createHarness();
    harness.fetchImpl.mockResolvedValue({
      ok: true,
      json: async () => ({ messages: { records: [
        {
          key: { id: 'message-1', fromMe: false },
          message: { conversation: 'Olá' },
          messageTimestamp: 1761000000,
        },
        {
          key: { id: 'message-2', fromMe: true },
          message: { imageMessage: { caption: 'Pedido pronto' } },
          messageTimestamp: 1761000100,
        },
        { key: { id: 'message-3', fromMe: false }, message: { audioMessage: {} } },
        { key: { fromMe: false }, message: { conversation: 'sem id' } },
        { key: { id: 'message-empty', fromMe: false }, message: {} },
      ] } }),
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 3,
      message: '3 mensagem(ns) sincronizada(s) com sucesso!',
    });

    expect(harness.fetchImpl).toHaveBeenCalledWith(
      'https://evolution.example/chat/findMessages/atelier%20main',
      expect.objectContaining({
        method: 'POST',
        headers: { apikey: 'api-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ where: { key: { remoteJid: '5511999998888@s.whatsapp.net' } }, limit: 50 }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(harness.chatScope).toHaveBeenCalledWith(harness.dependencies.request, '5511999998888');
    expect(harness.messageWrites).toHaveLength(3);
    expect(harness.messageWrites[0]).toMatchObject({
      id: 'wa_message-1',
      data: {
        userId: 'partner-1', chatId: '5511999998888', customerName: 'Ana', customerId: 'customer-1',
        sender: 'customer', text: 'Olá', status: 'received',
        timestamp: new Date(1761000000 * 1000).toISOString(), evolutionMessageId: 'message-1',
      },
      options: { merge: true },
    });
    expect(harness.messageWrites[1].data).toMatchObject({ sender: 'me', text: 'Pedido pronto', status: 'sent' });
    expect(harness.messageWrites[2].data).toMatchObject({ text: '🎵 [Áudio]', status: 'received' });
    expect(harness.chatWrites).toHaveLength(1);
    expect(harness.chatWrites[0]).toMatchObject({
      id: '5511999998888',
      data: {
        customerName: 'Ana', customerId: 'customer-1', lastMessageText: '🎵 [Áudio]',
        lastMessageSender: 'customer', updatedAt: 'server-time',
      },
      options: { merge: true },
    });
  });

  it('retorna erro do provedor sem iniciar gravações no Firestore', async () => {
    const harness = createHarness();
    harness.fetchImpl.mockResolvedValue({ ok: false, status: 503, text: async () => 'maintenance' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toEqual({
      success: false,
      message: 'Não foi possível sincronizar histórico (503).',
    });
    expect(harness.customerGet).not.toHaveBeenCalled();
    expect(harness.messageWrites).toHaveLength(0);
    expect(harness.chatWrites).toHaveLength(0);
    warn.mockRestore();
  });

  it('continua sem vínculo de cliente se a consulta de clientes falhar e aceita lista vazia', async () => {
    const harness = createHarness({ customerQueryError: new Error('Firestore indisponível') });
    harness.fetchImpl.mockResolvedValue({ ok: true, json: async () => ({ records: [] }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 0,
    });
    expect(harness.messageWrites).toHaveLength(0);
    expect(harness.chatWrites).toHaveLength(0);
    warn.mockRestore();
  });

  it('converte falhas de rede em erro callable internal', async () => {
    const harness = createHarness();
    harness.fetchImpl.mockRejectedValue(new Error('network down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).rejects.toMatchObject({
      code: 'internal',
      message: 'network down',
    });
    error.mockRestore();
  });

  it('lote decrescente grava o resumo da mensagem de MAIOR timestamp, não da última da lista', async () => {
    const harness = createHarness();
    const OLD_SEC = 1761000000;
    const MID_SEC = 1761000100;
    const MAX_SEC = 1761000200;
    harness.fetchImpl.mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: {
          records: [
            { key: { id: 'newest', fromMe: false }, message: { conversation: 'Mais nova' }, messageTimestamp: MAX_SEC },
            { key: { id: 'middle', fromMe: true }, message: { conversation: 'Do meio' }, messageTimestamp: MID_SEC },
            { key: { id: 'oldest', fromMe: false }, message: { conversation: 'Mais velha' }, messageTimestamp: OLD_SEC },
          ],
        },
      }),
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 3,
    });

    expect(harness.chatWrites).toHaveLength(1);
    expect(harness.chatWrites[0].data).toMatchObject({
      lastMessageText: 'Mais nova',
      lastMessageTimestamp: new Date(MAX_SEC * 1000).toISOString(),
      lastMessageSender: 'customer',
    });
  });

  it('empate de timestamp: vence a última mensagem da lista', async () => {
    const harness = createHarness();
    const SAME_SEC = 1761000200;
    harness.fetchImpl.mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: {
          records: [
            { key: { id: 'first', fromMe: false }, message: { conversation: 'Primeira' }, messageTimestamp: SAME_SEC },
            { key: { id: 'second', fromMe: true }, message: { conversation: 'Segunda' }, messageTimestamp: SAME_SEC },
          ],
        },
      }),
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 2,
    });

    expect(harness.chatWrites).toHaveLength(1);
    expect(harness.chatWrites[0].data).toMatchObject({
      lastMessageText: 'Segunda',
      lastMessageTimestamp: new Date(SAME_SEC * 1000).toISOString(),
      lastMessageSender: 'me',
    });
  });

  it('não sobrescreve resumo quando mensagem mais nova foi commitada entre o fetch e a escrita', async () => {
    const harness = createHarness();
    const OLD_SEC = 1761000000;
    const NEWER_TS = '2026-12-28T16:45:00.000Z';
    harness.fetchImpl.mockImplementation(async () => {
      // Simula o webhook gravando uma mensagem mais nova após o fetch iniciar.
      harness.setExistingChat({
        lastMessageText: 'Chegou do webhook',
        lastMessageTimestamp: NEWER_TS,
        lastMessageSender: 'customer',
      });
      return {
        ok: true,
        json: async () => ({
          messages: {
            records: [
              { key: { id: 'old-1', fromMe: false }, message: { conversation: 'Lote velho' }, messageTimestamp: OLD_SEC },
            ],
          },
        }),
      };
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 1,
    });

    // A mensagem continua sincronizada, mas o resumo mais novo NÃO é regredido.
    expect(harness.messageWrites).toHaveLength(1);
    expect(harness.db.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.chatWrites).toHaveLength(0);
  });

  it('grava resumo do lote quando lastMessageTimestamp existente é null (pós-exclusão)', async () => {
    const harness = createHarness({
      existingChat: { lastMessageText: '', lastMessageTimestamp: null },
    });
    const SEC = 1761000200;
    harness.fetchImpl.mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: {
          records: [
            { key: { id: 'm1', fromMe: true }, message: { conversation: 'Restaurada' }, messageTimestamp: SEC },
          ],
        },
      }),
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 1,
    });

    expect(harness.db.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.chatWrites).toHaveLength(1);
    expect(harness.chatWrites[0].data).toMatchObject({
      lastMessageText: 'Restaurada',
      lastMessageTimestamp: new Date(SEC * 1000).toISOString(),
    });
  });

  it('ensure → sync: placeholder com lastMessageTimestamp mais novo (sem lastMessageText) não bloqueia o resumo do lote (PR #449)', async () => {
    const harness = createHarness({
      existingChat: {
        id: '5511999998888',
        phone: '5511999998888',
        userId: 'partner-1',
        // Placeholder gravado pelo ensure: tem timestamp, mas NÃO tem lastMessageText.
        lastMessageTimestamp: '2026-12-28T17:00:00.000Z',
      },
    });
    const OLD_SEC = 1761000100;
    const MAX_SEC = 1761000200;
    harness.fetchImpl.mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: {
          records: [
            { key: { id: 'm1', fromMe: false }, message: { conversation: 'Antiga' }, messageTimestamp: OLD_SEC },
            { key: { id: 'm2', fromMe: true }, message: { conversation: 'Mais nova do histórico' }, messageTimestamp: MAX_SEC },
          ],
        },
      }),
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 2,
    });

    expect(harness.db.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.chatWrites).toHaveLength(1);
    expect(harness.chatWrites[0].data).toMatchObject({
      lastMessageText: 'Mais nova do histórico',
      lastMessageTimestamp: new Date(MAX_SEC * 1000).toISOString(),
      lastMessageSender: 'me',
    });
  });

  it('resumo real com lastMessageText vazio (mídia) mais novo continua segurando a guarda monotônica', async () => {
    const harness = createHarness({
      existingChat: {
        id: '5511999998888',
        phone: '5511999998888',
        userId: 'partner-1',
        lastMessageText: '',
        lastMessageTimestamp: '2026-12-28T17:00:00.000Z',
        lastMessageSender: 'customer',
      },
    });
    const OLD_SEC = 1761000100;
    harness.fetchImpl.mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: {
          records: [
            { key: { id: 'm1', fromMe: false }, message: { conversation: 'Antiga' }, messageTimestamp: OLD_SEC },
          ],
        },
      }),
    });

    await expect(syncWhatsAppChatMessagesCore(harness.dependencies)).resolves.toMatchObject({
      success: true,
      count: 1,
    });

    expect(harness.db.runTransaction).toHaveBeenCalledTimes(1);
    expect(harness.messageWrites).toHaveLength(1);
    expect(harness.chatWrites).toHaveLength(0);
  });
});
