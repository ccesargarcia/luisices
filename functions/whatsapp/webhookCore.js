const { persistIncomingMessage } = require('./persistMessage');

function buildEvolutionMessageDocId(evolutionMessageId) {
  if (typeof evolutionMessageId !== 'string') return null;
  const trimmed = evolutionMessageId.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.length > 200) return null;
  return `wa_${trimmed}`;
}

/**
 * Processa um evento messages.upsert do webhook com correlação de eco `fromMe`
 * e guarda fail-closed quando existe fio composto (<phone>__<uid>):
 *
 * 1. Se `fromMe` e já existe `whatsapp_messages/wa_<key.id>`, o eco pertence
 *    ao fio daquele registro (dedupe): não duplica, não infla contador e não
 *    toca o documento legado de outro parceiro.
 * 2. Se `fromMe` e NÃO existe correlação ainda (ex.: corrida eco × salvamento
 *    do envio, ou envio externo via WhatsApp Web), verifica se existe algum
 *    fio composto (`doc.id !== cleanPhone`) para este telefone. Havendo fio
 *    composto, NÃO arquiva no legado (fail-closed — evita vazamento de texto
 *    entre parceiros). Sem fio composto, preserva o comportamento atual.
 * 3. Mensagens do cliente (`fromMe=false`) mantêm o roteamento legado atual
 *    (decisão A).
 */
async function processWebhookUpsertMessage({
  db,
  cleanPhone,
  fromMe,
  messageText,
  evolutionMessageId,
  nowIso,
  increment,
  serverTimestamp,
}) {
  const msgDocId = buildEvolutionMessageDocId(evolutionMessageId);
  if (!msgDocId) {
    return { stored: false, ignored: 'missing_message_id', chatId: null };
  }

  const msgRef = db.collection('whatsapp_messages').doc(msgDocId);

  if (fromMe) {
    const existingMsg = await msgRef.get();
    if (existingMsg.exists) {
      return {
        stored: false,
        ignored: 'duplicate_correlated_echo',
        chatId: existingMsg.data()?.chatId || null,
      };
    }

    const phoneChatsSnap = await db
      .collection('whatsapp_chats')
      .where('phone', '==', cleanPhone)
      .limit(5)
      .get();
    const hasCompositeChat = phoneChatsSnap.docs.some((d) => d.id !== cleanPhone);
    if (hasCompositeChat) {
      return {
        stored: false,
        ignored: 'uncorrelated_from_me_with_composite_chat',
        chatId: null,
      };
    }
  }

  const chatRef = db.collection('whatsapp_chats').doc(cleanPhone);
  const scopedChat = await chatRef.get();
  const chatData = scopedChat.exists ? scopedChat.data() : {};
  const chatOwner = chatData.userId || null;
  // Instância compartilhada: contatos sem vínculo permanecem administrativos.
  const customerName = chatData.customerName || cleanPhone;
  const customerId = chatData.customerId || null;

  const stored = await persistIncomingMessage({
    db,
    messageRef: msgRef,
    chatRef,
    message: {
      userId: chatOwner,
      chatId: cleanPhone,
      phone: cleanPhone,
      customerName,
      customerId,
      sender: fromMe ? 'me' : 'customer',
      text: messageText,
      status: fromMe ? 'sent' : 'received',
      timestamp: nowIso,
      evolutionMessageId,
    },
    increment,
    serverTimestamp,
  });

  return {
    stored,
    ignored: stored ? null : 'duplicate',
    chatId: cleanPhone,
  };
}

module.exports = {
  buildEvolutionMessageDocId,
  processWebhookUpsertMessage,
};
