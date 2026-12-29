async function recomputeWhatsAppChatSummary({ db, cleanNumber, chatId = cleanNumber, serverTimestamp }) {
  const targetChatId = chatId || cleanNumber;
  const chatRef = db.collection('whatsapp_chats').doc(targetChatId);
  const lastMsgQuery = db
    .collection('whatsapp_messages')
    .where('chatId', '==', targetChatId)
    .orderBy('timestamp', 'desc')
    .limit(1);

  await db.runTransaction(async (transaction) => {
    // Todas as leituras antes das escritas.
    // Ler `chatRef` antes da query coloca o documento no read-set e
    // fecha o phantom: se o webhook (persistIncomingMessage) persistir
    // uma mensagem nova em paralelo, ele toca `chatRef` na própria
    // transação e força retry aqui para que a query reexecute já
    // enxergando a mensagem nova.
    await transaction.get(chatRef);
    const lastMsgSnap = await transaction.get(lastMsgQuery);

    if (!lastMsgSnap.empty) {
      const lastMsg = lastMsgSnap.docs[0].data();
      // Não fabrica timestamp atual para mensagem legada sem timestamp:
      // usa `null` (mantém o documento visível na query ordenada por
      // lastMessageTimestamp sem reordená-lo falsamente para o topo).
      const hasTimestamp = typeof lastMsg.timestamp === 'string' && lastMsg.timestamp.length > 0;
      transaction.set(chatRef, {
        lastMessageText: lastMsg.text || '',
        lastMessageTimestamp: hasTimestamp ? lastMsg.timestamp : null,
        lastMessageSender: lastMsg.sender || 'me',
        updatedAt: serverTimestamp(),
      }, { merge: true });
    } else {
      transaction.set(chatRef, {
        lastMessageText: '',
        lastMessageTimestamp: null,
        updatedAt: serverTimestamp(),
      }, { merge: true });
    }
  });
}

module.exports = { recomputeWhatsAppChatSummary };
