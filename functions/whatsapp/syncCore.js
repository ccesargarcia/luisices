const { HttpsError } = require('../common/runtimeCompat');
const { normalizeScopeResult } = require('./chatScope');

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
  if (typeof chatsCol.where === 'function') {
    const phoneChatsSnap = await chatsCol.where('phone', '==', cleanPhone).limit(5).get();
    const hasCompositeChat = phoneChatsSnap.docs.some((d) => d.id !== cleanPhone);
    if (hasCompositeChat) {
      return {
        success: false,
        count: 0,
        message: 'Sincronização de histórico indisponível neste telefone porque existem conversas separadas entre parceiros.',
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

    let syncedCount = 0;
    let latestMessageText = '';
    let latestTimestamp = '';
    let latestSender = 'me';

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
      // Defesa em profundidade: posse existente vence sempre — o sync
      // nunca sobrescreve nem reivindica mensagem já pertencente a outro
      // fio ou dono.
      if (typeof messageRef.get === 'function') {
        const written = await db.runTransaction(async (transaction) => {
          const existingSnap = await transaction.get(messageRef);
          if (existingSnap.exists) {
            const existingData = existingSnap.data() || {};
            const existingChatId = existingData.chatId;
            const existingOwner = existingData.userId;
            if (
              (existingChatId && existingChatId !== targetChatId) ||
              (existingOwner !== undefined && (existingOwner || null) !== (chatOwner || null))
            ) {
              return false;
            }
          }
          transaction.set(messageRef, messagePayload, { merge: true });
          return true;
        });
        if (!written) continue;
      } else {
        await messageRef.set(messagePayload, { merge: true });
      }

      syncedCount++;
      // Máximo por timestamp entre os itens com texto; em empate,
      // vence o último da lista (preserva o comportamento em lotes
      // crescentes sem regredir em lotes decrescentes da API).
      if (!latestTimestamp || timestamp >= latestTimestamp) {
        latestMessageText = text;
        latestTimestamp = timestamp;
        latestSender = fromMe ? 'me' : 'customer';
      }
    }

    if (syncedCount > 0 && latestMessageText) {
      const chatRef = db.collection('whatsapp_chats').doc(targetChatId);
      // Guarda monotônica transacional: o fetch + escritas das mensagens
      // pode levar segundos; se o webhook gravou um resumo real mais novo
      // nesse intervalo, o resumo não regride (as mensagens do lote
      // continuam sincronizadas normalmente). O placeholder de inicialização
      // do ensure grava só `lastMessageTimestamp` (sem `lastMessageText`),
      // então só seguramos quando há resumo real (`lastMessageText !== undefined`).
      await db.runTransaction(async (transaction) => {
        const chatSnap = await transaction.get(chatRef);
        const existingData = chatSnap.exists ? chatSnap.data() : undefined;
        const hasRealSummary = existingData?.lastMessageText !== undefined;
        const existingTimestamp = existingData?.lastMessageTimestamp;
        if (hasRealSummary && typeof existingTimestamp === 'string' && existingTimestamp > latestTimestamp) {
          return;
        }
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
      });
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
