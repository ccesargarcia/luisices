const { HttpsError } = require('../common/runtimeCompat');
const { normalizeScopeResult } = require('./chatScope');

const COMPOSITE_SYNC_BLOCKED_MESSAGE =
  'Sincronização de histórico indisponível neste telefone porque existem conversas separadas entre parceiros.';
const SYNC_BATCH_MAX_WRITES = 400;

async function syncWhatsAppChatMessagesCore({
  request,
  db,
  chatScope,
  normalizePhone,
  apiKey,
  apiUrl,
  instance,
  serverTimestamp,
  fetchImpl = fetch,
}) {
  const { phone, chatId } = request.data || {};
  if (!phone || typeof phone !== 'string' || !phone.trim()) {
    throw new HttpsError('invalid-argument', 'Telefone do contato é obrigatório.');
  }

  if (!apiKey) {
    throw new HttpsError('failed-precondition', 'Chave EVOLUTION_API_KEY não configurada no Firebase Secret Manager.');
  }

  const cleanPhone = normalizePhone(phone);
  if (!/^55\d{10,11}$/.test(cleanPhone)) {
    throw new HttpsError('invalid-argument', 'Número de WhatsApp inválido.');
  }
  const scope = chatId != null && chatId !== ''
    ? await chatScope(request, cleanPhone, { chatId })
    : await chatScope(request, cleanPhone);
  const { owner: chatOwner, chatId: targetChatId } = normalizeScopeResult(scope, cleanPhone);
  // P1 (fail-closed): fios compostos (<phone>__<uid>) existem porque o
  // mesmo telefone já pertence a outro parceiro na instância compartilhada
  // do Evolution. Como /chat/findMessages consulta apenas por remoteJid sem
  // autoria de parceiro, NÃO há prova verificável de quais mensagens
  // pertencem ao solicitante — portanto nunca importamos histórico
  // compartilhado para um fio composto.
  if (targetChatId !== cleanPhone) {
    return {
      success: false,
      count: 0,
      message: 'Sincronização de histórico indisponível neste fio separado para proteger a privacidade entre parceiros.',
    };
  }
  // P1 espelho (fail-closed nos dois sentidos): mesmo quando o dono do fio
  // legado sincroniza, se existir qualquer fio composto (<phone>__<uid>)
  // para este telefone na instância compartilhada, /chat/findMessages
  // devolve também os envios do outro parceiro sem autoria verificável.
  const chatsCol = db.collection('whatsapp_chats');
  const phoneChatsQuery = typeof chatsCol.where === 'function'
    ? chatsCol.where('phone', '==', cleanPhone).limit(5)
    : null;
  if (phoneChatsQuery) {
    const phoneChatsSnap = await phoneChatsQuery.get();
    const hasCompositeChat = phoneChatsSnap.docs.some((d) => d.id !== cleanPhone);
    if (hasCompositeChat) {
      return {
        success: false,
        count: 0,
        message: COMPOSITE_SYNC_BLOCKED_MESSAGE,
      };
    }
  }
  const remoteJid = cleanPhone.includes('@') ? cleanPhone : `${cleanPhone}@s.whatsapp.net`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const response = await fetchImpl(
      `${apiUrl}/chat/findMessages/${encodeURIComponent(instance)}`,
      {
        method: 'POST',
        headers: {
          apikey: apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          where: {
            key: {
              remoteJid,
            },
          },
          limit: 50,
        }),
        signal: controller.signal,
      }
    );
    clearTimeout(timeout);

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn('[syncWhatsAppChatMessages] Erro ao consultar mensagens:', response.status, errText);
      return { success: false, message: `Não foi possível sincronizar histórico (${response.status}).` };
    }

    const data = await response.json().catch(() => []);
    const messagesList = Array.isArray(data) ? data : data?.messages?.records || data?.records || [];

    let customerName = cleanPhone;
    let customerId = null;
    try {
      const custSnap = await db.collection('customers')
        .where('userId', '==', chatOwner || '__unassigned__')
        .limit(100)
        .get();
      for (const customerDoc of custSnap.docs) {
        const customer = customerDoc.data();
        const customerPhone = String(customer.phone || '').replace(/\D/g, '');
        if (customerPhone && (cleanPhone.endsWith(customerPhone) || customerPhone.endsWith(cleanPhone))) {
          customerName = customer.name || customerName;
          customerId = customerDoc.id;
          break;
        }
      }
    } catch (error) {
      console.warn('[syncWhatsAppChatMessages] Erro ao buscar cliente:', error);
    }

    const candidates = [];
    for (const item of messagesList) {
      const key = item?.key;
      const message = item?.message;
      if (!key?.id) continue;

      const fromMe = Boolean(key?.fromMe);
      const text =
        message?.conversation ||
        message?.extendedTextMessage?.text ||
        message?.imageMessage?.caption ||
        message?.videoMessage?.caption ||
        message?.documentMessage?.caption ||
        (message?.imageMessage ? '📷 [Foto]' : message?.audioMessage ? '🎵 [Áudio]' : message?.documentMessage ? '📄 [Documento]' : '');

      if (!text) continue;

      const epochSec = item.messageTimestamp || key.messageTimestamp;
      const timestamp = epochSec ? new Date(Number(epochSec) * 1000).toISOString() : new Date().toISOString();

      const messageDocId = targetChatId === cleanPhone
        ? `wa_${key.id}`
        : `wa_${targetChatId}_${key.id}`;
      const messageRef = db.collection('whatsapp_messages').doc(messageDocId);
      const messagePayload = {
        userId: chatOwner,
        chatId: targetChatId,
        phone: cleanPhone,
        customerName,
        customerId,
        sender: fromMe ? 'me' : 'customer',
        text,
        status: fromMe ? 'sent' : 'received',
        timestamp,
        evolutionMessageId: key.id,
        createdAt: serverTimestamp(),
      };
      candidates.push({
        messageDocId,
        messageRef,
        messagePayload,
        text,
        timestamp,
        sender: fromMe ? 'me' : 'customer',
      });
    }

    const canWriteMessage = (existingData) => {
      if (!existingData) return true;
      const existingChatId = existingData.chatId;
      const existingOwner = existingData.userId;
      return !(
        (existingChatId && existingChatId !== targetChatId) ||
        (existingOwner !== undefined && (existingOwner || null) !== (chatOwner || null))
      );
    };

    let syncedCount = 0;

    if (candidates.length > 0) {
      // Fail-closed: nunca importamos sem a query transacional de fio composto.
      if (!phoneChatsQuery || typeof db.runTransaction !== 'function') {
        return {
          success: false,
          count: 0,
          message: COMPOSITE_SYNC_BLOCKED_MESSAGE,
        };
      }

      // Fechamento real da janela TOCTOU (P1 rodada 5/6): importamos em lotes
      // transacionais de no máximo SYNC_BATCH_MAX_WRITES (400 mensagens + 1
      // resumo <= 401 escritas, abaixo do limite de 500 do Firestore). Em cada
      // lote, a query de existência de fio composto (<phone>__<uid>), a leitura
      // de posse das mensagens candidatas e a leitura do chat acontecem ANTES
      // de qualquer escrita dentro da mesma transação serializável. Se um
      // composto já existir após o fetch, surgir entre a leitura e o commit
      // (retry automático do Firestore) ou aparecer entre lotes, o lote atual
      // e todos os restantes abortam sem gravar nenhuma mensagem nova.
      const chatRef = db.collection('whatsapp_chats').doc(targetChatId);

      for (let offset = 0; offset < candidates.length; offset += SYNC_BATCH_MAX_WRITES) {
        const batch = candidates.slice(offset, offset + SYNC_BATCH_MAX_WRITES);
        const uniqueMessageRefs = new Map();
        for (const candidate of batch) {
          if (!uniqueMessageRefs.has(candidate.messageDocId)) {
            uniqueMessageRefs.set(candidate.messageDocId, candidate.messageRef);
          }
        }
        const txResult = await db.runTransaction(async (transaction) => {
          const currentPhoneChatsSnap = await transaction.get(phoneChatsQuery);
          if (currentPhoneChatsSnap.docs.some((d) => d.id !== cleanPhone)) {
            return { aborted: true, count: 0 };
          }

          const existingMessages = new Map();
          const messageEntries = Array.from(uniqueMessageRefs.entries());
          const messageSnaps = await Promise.all(
            messageEntries.map(([, ref]) => transaction.get(ref))
          );
          for (let i = 0; i < messageEntries.length; i++) {
            const [docId] = messageEntries[i];
            const snap = messageSnaps[i];
            existingMessages.set(docId, snap.exists ? (snap.data() || {}) : null);
          }

          const chatSnap = await transaction.get(chatRef);

          const writableCandidates = [];
          let latestMessageText = '';
          let latestTimestamp = '';
          let latestSender = 'me';

          for (const candidate of batch) {
            const existingData = existingMessages.get(candidate.messageDocId);
            if (!canWriteMessage(existingData)) continue;
            writableCandidates.push(candidate);
            existingMessages.set(candidate.messageDocId, candidate.messagePayload);
            // Máximo por timestamp entre os itens com texto; em empate,
            // vence o último da lista.
            if (!latestTimestamp || candidate.timestamp >= latestTimestamp) {
              latestMessageText = candidate.text;
              latestTimestamp = candidate.timestamp;
              latestSender = candidate.sender;
            }
          }

          for (const candidate of writableCandidates) {
            transaction.set(candidate.messageRef, candidate.messagePayload, { merge: true });
          }

          if (writableCandidates.length > 0 && latestMessageText) {
            // Guarda monotônica transacional: se o webhook ou um lote anterior
            // já gravou um resumo real mais novo, o resumo não regride. O
            // placeholder de inicialização do ensure grava só
            // `lastMessageTimestamp` (sem `lastMessageText`), então só
            // seguramos quando há resumo real (`lastMessageText !== undefined`).
            const existingChatData = chatSnap.exists ? chatSnap.data() : undefined;
            const hasRealSummary = existingChatData?.lastMessageText !== undefined;
            const existingTimestamp = existingChatData?.lastMessageTimestamp;
            if (!(hasRealSummary && typeof existingTimestamp === 'string' && existingTimestamp > latestTimestamp)) {
              transaction.set(chatRef, {
                id: targetChatId,
                phone: cleanPhone,
                customerName,
                customerId,
                lastMessageText: latestMessageText,
                lastMessageTimestamp: latestTimestamp,
                lastMessageSender: latestSender,
                updatedAt: serverTimestamp(),
              }, { merge: true });
            }
          }

          return { aborted: false, count: writableCandidates.length };
        });

        if (txResult.aborted) {
          return {
            success: false,
            count: syncedCount,
            message: COMPOSITE_SYNC_BLOCKED_MESSAGE,
          };
        }
        syncedCount += txResult.count;
      }
    }

    return {
      success: true,
      count: syncedCount,
      message: `${syncedCount} mensagem(ns) sincronizada(s) com sucesso!`,
    };
  } catch (error) {
    console.error('[syncWhatsAppChatMessages] Erro:', error);
    throw new HttpsError('internal', error.message || 'Erro ao sincronizar mensagens.');
  }
}

module.exports = { syncWhatsAppChatMessagesCore };
