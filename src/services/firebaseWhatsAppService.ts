import { collection, doc, query, where, orderBy, onSnapshot, limit } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions, auth } from '../lib/firebase';
import { WhatsAppMessage, WhatsAppConversation } from '../app/types';
import { normalizePhoneForWhatsApp } from '../app/utils/whatsapp';
import { getVercelApiUrl } from '../app/utils/betaHost';
import { WhatsAppChatOwnershipStatus } from '../app/utils/whatsappConversationAccess';
import { executeWithGcpFallback, VercelInfraError } from './backendRoutingService';

async function callBetaWhatsAppApi<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error('Entre na sua conta para utilizar o WhatsApp.');
  const idToken = await user.getIdToken();
  const response = await fetch(getVercelApiUrl('/api/communications-admin'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    cache: 'no-store',
    body: JSON.stringify({ action, ...payload }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status >= 500) {
      throw new VercelInfraError(`Erro no WhatsApp (${response.status}).`, response.status);
    }
    const err = new Error(data?.error?.message || `Erro no WhatsApp (${response.status}).`);
    if (data?.error?.code) Object.assign(err, { code: data.error.code });
    if (data?.error?.details !== undefined) Object.assign(err, { details: data.error.details });
    Object.assign(err, { status: response.status });
    throw err;
  }
  return data as T;
}

export interface WhatsAppStatusResult {
  connected: boolean;
  state?: string;
  instance?: string;
  serverUrl?: string;
  message?: string;
  error?: string;
}

export const firebaseWhatsAppService = {
  /**
   * Envia mensagem para o WhatsApp e armazena no Firestore.
   */
  async sendMessage(
    phone: string,
    text: string,
    customerName?: string,
    customerId?: string,
    chatId?: string
  ): Promise<{ success: boolean; message?: string; chatId?: string }> {
    const cleanPhone = normalizePhoneForWhatsApp(phone);
    if (!cleanPhone) throw new Error('Número de WhatsApp inválido.');
    if (!text.trim()) throw new Error('Mensagem não pode estar vazia.');

    const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `wa_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    const payload = {
      phone: cleanPhone,
      text: text.trim(),
      customerName: customerName || undefined,
      customerId: customerId || undefined,
      chatId: chatId || undefined,
      requestId,
    };

    const data = await executeWithGcpFallback(
      'communicationsAdmin',
      () => callBetaWhatsAppApi<{ success: boolean; message: string; chatId?: string; data: any }>('sendWhatsAppDirectMessage', payload),
      async () => {
        const sendCallable = httpsCallable<
          typeof payload,
          { success: boolean; message: string; chatId?: string; data: any }
        >(functions, 'sendWhatsAppDirectMessage');
        const result = await sendCallable(payload);
        return result.data;
      },
    );

    return {
      success: data.success,
      message: data.message || 'Mensagem enviada com sucesso!',
      chatId: data.chatId,
    };
  },

  /**
   * Apaga uma mensagem do WhatsApp (para todos) e remove do Firestore.
   */
  async deleteMessage(
    phone: string,
    messageDocId?: string,
    evolutionMessageId?: string,
    chatId?: string
  ): Promise<{ success: boolean; message?: string }> {
    const cleanPhone = normalizePhoneForWhatsApp(phone);
    if (!cleanPhone) throw new Error('Número de WhatsApp inválido.');
    if (!messageDocId && !evolutionMessageId) throw new Error('Identificador da mensagem não informado.');

    const payload = {
      phone: cleanPhone,
      messageDocId,
      evolutionMessageId,
      chatId: chatId || undefined,
    };
    const data = await executeWithGcpFallback(
      'communicationsAdmin',
      () => callBetaWhatsAppApi<{ success: boolean; message: string }>('deleteWhatsAppMessage', payload),
      async () => {
        const deleteCallable = httpsCallable<
          typeof payload,
          { success: boolean; message: string }
        >(functions, 'deleteWhatsAppMessage');
        const result = await deleteCallable(payload);
        return result.data;
      },
    );

    return {
      success: data.success,
      message: data.message || 'Mensagem apagada com sucesso!',
    };
  },

  /**
   * Sincroniza o histórico recente de mensagens de um contato.
   */
  async syncMessages(phone: string, chatId?: string): Promise<{ success: boolean; count?: number; message?: string }> {
    const cleanPhone = normalizePhoneForWhatsApp(phone);
    if (!cleanPhone) throw new Error('Número de WhatsApp inválido.');

    const payload = { phone: cleanPhone, chatId: chatId || undefined };
    const data = await executeWithGcpFallback(
      'communicationsAdmin',
      () => callBetaWhatsAppApi<{ success: boolean; count: number; message: string }>('syncWhatsAppChatMessages', payload),
      async () => {
        const syncCallable = httpsCallable<
          typeof payload,
          { success: boolean; count: number; message: string }
        >(functions, 'syncWhatsAppChatMessages');
        const result = await syncCallable(payload);
        return result.data;
      },
    );

    return {
      success: data.success,
      count: data.count,
      message: data.message || 'Mensagens sincronizadas!',
    };
  },

  /**
   * Escuta mensagens de uma conversa específica em tempo real.
   */
  subscribeMessages(
    phone: string,
    onUpdate: (messages: WhatsAppMessage[]) => void,
    onError?: (err: any) => void,
    msgLimit: number = 50,
    adminScope: boolean = false,
    chatId?: string
  ) {
    const cleanPhone = normalizePhoneForWhatsApp(phone);
    const targetChatId = chatId && chatId.includes('__') ? chatId : cleanPhone;
    if (!targetChatId) {
      onUpdate([]);
      return () => {};
    }

    const messagesRef = collection(db, 'whatsapp_messages');
    const q = query(
      messagesRef,
      where('chatId', '==', targetChatId),
      ...(!adminScope ? [where('userId', '==', auth.currentUser?.uid || '__unauthenticated__')] : []),
      orderBy('timestamp', 'desc'),
      limit(msgLimit)
    );

    return onSnapshot(
      q,
      (snapshot) => {
        const msgs = snapshot.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        })) as WhatsAppMessage[];
        // Reverse so the newest messages are at the bottom
        onUpdate(msgs.reverse());
      },
      (err) => {
        console.error('[firebaseWhatsAppService] Erro ao carregar mensagens:', err);
        onError?.(err);
      }
    );
  },

  /**
   * Escuta a lista de conversas em tempo real.
   */
  subscribeConversations(
    onUpdate: (conversations: WhatsAppConversation[]) => void,
    onError?: (err: any) => void,
    adminScope: boolean = false
  ) {
    const chatsRef = collection(db, 'whatsapp_chats');
    const q = query(chatsRef, ...(!adminScope ? [where('userId', '==', auth.currentUser?.uid || '__unauthenticated__')] : []), orderBy('lastMessageTimestamp', 'desc'), limit(100));

    return onSnapshot(
      q,
      (snapshot) => {
        const chats = snapshot.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        })) as WhatsAppConversation[];
        onUpdate(chats);
      },
      (err) => {
        console.error('[firebaseWhatsAppService] Erro ao carregar conversas:', err);
        onError?.(err);
      }
    );
  },

  /**
   * Escuta UMA conversa pelo ID do documento (`whatsapp_chats/<phone>`),
   * sem passar pela consulta com teto da lista. É a fonte dedicada da
   * decisão de somente-leitura da conversa aberta: listas perdem itens
   * (limite, ordenação, filtro), o documento pelo ID não. Entrega `null`
   * quando o documento não existe (conversa ainda não registrada) e
   * chama `onError` em erro terminal da assinatura. Erro NÃO equivale
   * a documento ausente para o admin (que lê qualquer documento —
   * inexistente chega como snapshot `exists=false`, sem erro): a
   * página mantém a fonte não resolvida para ele e o selo fica
   * fechado; só o parceiro comum, cuja leitura de documento
   * inexistente ou alheio as regras negam, trata o erro como ausente
   * (ver `resolveWhatsAppChatDocStateOnSubscriptionError`).
   */
  subscribeConversation(
    phone: string,
    onUpdate: (chat: WhatsAppConversation | null) => void,
    onError?: (err: any) => void
  ) {
    const docId =
      typeof phone === 'string' && phone.includes('__')
        ? phone.trim()
        : normalizePhoneForWhatsApp(phone);
    if (!docId || docId.includes('/')) {
      onUpdate(null);
      return () => {};
    }

    const chatRef = doc(db, 'whatsapp_chats', docId);
    return onSnapshot(
      chatRef,
      (snapshot) => {
        onUpdate(
          snapshot.exists()
            ? ({ id: snapshot.id, ...snapshot.data() } as WhatsAppConversation)
            : null
        );
      },
      (err) => {
        console.error('[firebaseWhatsAppService] Erro ao carregar conversa:', err);
        onError?.(err);
      }
    );
  },

  /**
   * Consulta somente-leitura de posse de conversas (somente o tri-estado
   * `absent` | `own` | `other`, sem expor dados do documento de outro parceiro).
   * Usado pelo não-admin para distinguir `permission-denied` de documento
   * inexistente vs documento de outro parceiro.
   */
  async checkChatOwnership(
    phones: string[]
  ): Promise<Record<string, WhatsAppChatOwnershipStatus>> {
    const cleanPhones = Array.from(
      new Set(
        phones
          .map((raw) => {
            if (typeof raw !== 'string') return '';
            const trimmed = raw.trim();
            if (!trimmed) return '';
            const sepIdx = trimmed.indexOf('__');
            if (sepIdx !== -1) {
              const phonePart = normalizePhoneForWhatsApp(trimmed.slice(0, sepIdx));
              const uidPart = trimmed.slice(sepIdx + 2);
              if (!phonePart || !uidPart || uidPart.includes('/') || uidPart.includes('__')) {
                return '';
              }
              return `${phonePart}__${uidPart}`;
            }
            return normalizePhoneForWhatsApp(trimmed);
          })
          .filter(Boolean)
      )
    );
    if (cleanPhones.length === 0) return {};

    const payload = { phones: cleanPhones };
    const data = await executeWithGcpFallback<{
      ownership: Record<string, WhatsAppChatOwnershipStatus>;
    }>(
      'communicationsAdmin',
      () =>
        callBetaWhatsAppApi<{
          ownership: Record<string, WhatsAppChatOwnershipStatus>;
        }>('checkWhatsAppChatOwnership', payload),
      async () => {
        const callable = httpsCallable<
          typeof payload,
          { ownership: Record<string, WhatsAppChatOwnershipStatus> }
        >(functions, 'checkWhatsAppChatOwnership');
        const result = await callable(payload);
        return result.data;
      }
    );

    return data?.ownership || {};
  },

  /**
   * Marca uma conversa como lida.
   */
  async markChatAsRead(phone: string, chatId?: string): Promise<void> {
    const cleanPhone = normalizePhoneForWhatsApp(phone);
    if (!cleanPhone) return;

    const payload = { phone: cleanPhone, chatId: chatId || undefined };
    await executeWithGcpFallback<void>(
      'communicationsAdmin',
      async () => {
        await callBetaWhatsAppApi('markWhatsAppChatRead', payload);
      },
      async () => {
        const callable = httpsCallable<typeof payload, { success: boolean }>(functions, 'markWhatsAppChatRead');
        await callable(payload);
      },
    );
  },

  /**
   * Inicializa ou atualiza o contato na listagem de conversas.
   * Retorna `chatId` (legado `<phone>` ou composto `<phone>__<uid>` quando
   * o telefone já possui conversa registrada de outro parceiro).
   */
  async ensureConversation(
    phone: string,
    customerName: string,
    customerId?: string,
    chatId?: string
  ): Promise<{ chatId?: string }> {
    const cleanPhone = normalizePhoneForWhatsApp(phone);
    if (!cleanPhone) return {};

    const payload = {
      phone: cleanPhone,
      customerName: customerName || cleanPhone,
      customerId,
      chatId: chatId || undefined,
    };
    const data = await executeWithGcpFallback<{ success?: boolean; chatId?: string }>(
      'communicationsAdmin',
      () => callBetaWhatsAppApi<{ success?: boolean; chatId?: string }>('ensureWhatsAppConversation', payload),
      async () => {
        const callable = httpsCallable<
          typeof payload,
          { success: boolean; chatId?: string }
        >(functions, 'ensureWhatsAppConversation');
        const result = await callable(payload);
        return result.data;
      },
    );
    return { chatId: data?.chatId };
  },

  /**
   * Consulta o status da conexão da instância com o WhatsApp.
   */
  async getInstanceStatus(): Promise<WhatsAppStatusResult> {
    try {
      return await executeWithGcpFallback(
        'communicationsAdmin',
        () => callBetaWhatsAppApi<WhatsAppStatusResult>('getWhatsAppInstanceStatus'),
        async () => {
          const statusCallable = httpsCallable<void, WhatsAppStatusResult>(
            functions,
            'getWhatsAppInstanceStatus'
          );
          const res = await statusCallable();
          return res.data;
        },
      );
    } catch (err: any) {
      console.warn('[firebaseWhatsAppService] Erro ao verificar status da instância:', err);
      return {
        connected: false,
        error: err.message,
      };
    }
  },
};
