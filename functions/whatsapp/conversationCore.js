const { HttpsError } = require('../common/runtimeCompat');
const { normalizeScopeResult } = require('./chatScope');

async function markWhatsAppChatReadCore({ request, db, chatScope, normalizePhone, serverTimestamp }) {
  const { phone, chatId } = request.data || {};
  if (typeof phone !== 'string' || !phone.trim()) {
    throw new HttpsError('invalid-argument', 'Telefone do chat é obrigatório.');
  }
  const cleanPhone = normalizePhone(phone);
  if (!/^55\d{10,11}$/.test(cleanPhone)) {
    throw new HttpsError('invalid-argument', 'Número de WhatsApp inválido.');
  }
  const scope = chatId != null && chatId !== ''
    ? await chatScope(request, cleanPhone, { chatId })
    : await chatScope(request, cleanPhone);
  const { chatId: targetChatId } = normalizeScopeResult(scope, cleanPhone);
  await db.collection('whatsapp_chats').doc(targetChatId).update({
    unreadCount: 0,
    updatedAt: serverTimestamp(),
  });
  return { success: true };
}

async function ensureWhatsAppConversationCore({ request, db, chatScope, normalizePhone, serverTimestamp }) {
  const { phone, customerName, customerId, chatId } = request.data || {};
  if (typeof phone !== 'string' || !phone.trim()) {
    throw new HttpsError('invalid-argument', 'Telefone do chat é obrigatório.');
  }
  if (customerName != null && (typeof customerName !== 'string' || customerName.length > 200)) {
    throw new HttpsError('invalid-argument', 'Nome do cliente inválido.');
  }
  if (customerId != null && (typeof customerId !== 'string' || customerId.includes('/') || customerId.length > 128)) {
    throw new HttpsError('invalid-argument', 'Cliente inválido.');
  }
  const cleanPhone = normalizePhone(phone);
  if (!/^55\d{10,11}$/.test(cleanPhone)) {
    throw new HttpsError('invalid-argument', 'Número de WhatsApp inválido.');
  }
  if (customerId) {
    const customer = await db.collection('customers').doc(customerId).get();
    if (!customer.exists) {
      throw new HttpsError('invalid-argument', 'Cliente não encontrado.');
    }
    const customerPhone = normalizePhone(customer.data().phone);
    if (customerPhone !== cleanPhone) {
      throw new HttpsError('invalid-argument', 'Cliente não corresponde ao telefone informado.');
    }
  }
  const scopeOptions = chatId != null && chatId !== ''
    ? { customerId, chatId, create: true }
    : { customerId, create: true };
  const scope = await chatScope(request, cleanPhone, scopeOptions);
  const { owner: chatOwner, chatId: targetChatId } = normalizeScopeResult(scope, cleanPhone);
  const chatRef = db.collection('whatsapp_chats').doc(targetChatId);
  // A assinatura da lista (subscribeConversations) ordena por
  // lastMessageTimestamp, e o Firestore EXCLUI da query documentos sem
  // o campo ordenado: uma conversa criada aqui sem ele nascia invisível
  // para a lista e para todas as fontes do selo de somente-leitura —
  // a conversa aberta do próprio criador (ex.: Número Avulso, sem
  // cliente e sem conversa prévia) fail-clausurava e a primeira
  // mensagem, que gravaria o campo, nunca saía. Completa o documento
  // com o instante da criação (string ISO, o formato de todos os
  // escritores do campo) SOMENTE quando o campo está ausente: quem já
  // tem timestamp gravado (inclusive null, estado pós-exclusão) não é
  // tocado — reinicializar conversa existente não reordena a lista.
  // Leitura-decisão-escrita dentro de transação (P2 do Codex na #447):
  // se o webhook gravar mensagem real em paralelo, o retry relê o
  // snapshot atual e monta um `chatData` limpo preservando o timestamp
  // real.
  await db.runTransaction(async (transaction) => {
    const existingChat = await transaction.get(chatRef);
    const chatData = {
      userId: chatOwner,
      id: targetChatId,
      phone: cleanPhone,
      customerName: customerName || cleanPhone,
      customerId: customerId || null,
      updatedAt: serverTimestamp(),
    };
    if (!existingChat.exists || existingChat.data().lastMessageTimestamp === undefined) {
      chatData.lastMessageTimestamp = new Date().toISOString();
    }
    transaction.set(chatRef, chatData, { merge: true });
  });
  return scope && typeof scope === 'object'
    ? { success: true, chatId: targetChatId }
    : { success: true };
}

module.exports = { markWhatsAppChatReadCore, ensureWhatsAppConversationCore };
