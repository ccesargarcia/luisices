const { HttpsError } = require('../common/runtimeCompat');

const SCOPED_CHAT_SEPARATOR = '__';

function buildOwnerChatDocId(phone, ownerUid) {
  return `${phone}${SCOPED_CHAT_SEPARATOR}${ownerUid}`;
}

function isValidChatIdForPhone(chatId, phone) {
  if (typeof chatId !== 'string' || !chatId || chatId.includes('/') || chatId.length > 256) {
    return false;
  }
  if (chatId === phone) return true;
  const prefix = `${phone}${SCOPED_CHAT_SEPARATOR}`;
  return chatId.startsWith(prefix) && chatId.length > prefix.length;
}

function normalizeScopeResult(scope, fallbackChatId) {
  if (scope && typeof scope === 'object') {
    return { owner: scope.owner ?? null, chatId: scope.chatId || fallbackChatId };
  }
  return { owner: scope ?? null, chatId: fallbackChatId };
}

/**
 * Resolve e autoriza o documento de conversa (`whatsapp_chats/<chatId>`).
 *
 * Modelo composto não-destrutivo:
 * - Documentos existentes/legados ficam em `whatsapp_chats/<phone>`.
 * - Quando um não-admin abre/envia com `create: true` para um telefone cujo
 *   documento legado pertence a OUTRO parceiro (`owner !== uid`), nasce um
 *   novo documento separado em `whatsapp_chats/<phone>__<uid>` — sem ler,
 *   alterar ou apagar o documento do outro parceiro.
 * - Admin sem `chatId` explícito continua apontando para `<phone>` (nunca
 *   duplica fio para admin); com `chatId` explícito válido para o telefone,
 *   acessa aquele documento específico com as mesmas regras de somente-leitura.
 * - `chatId` explícito passado por não-admin é aceito apenas se for `<phone>`
 *   ou `<phone>__<uid>` — nunca o fio de outro parceiro.
 */
async function resolveAuthorizedChat(
  request,
  phone,
  { db, assertActiveSession, customerId, chatId, create = false }
) {
  const { uid, profile } = await assertActiveSession(request);
  const admin = profile.role === 'admin';
  if (!admin && (!['user', 'funcionario'].includes(profile.role) || profile.permissions?.whatsapp !== true)) {
    throw new HttpsError('permission-denied', 'Sem permissão de WhatsApp.');
  }
  let explicitChatId = null;
  if (chatId != null && chatId !== '') {
    if (!isValidChatIdForPhone(chatId, phone)) {
      throw new HttpsError('invalid-argument', 'Identificador de conversa inválido para este telefone.');
    }
    explicitChatId = chatId;
  }
  let customerOwner = null;
  if (customerId) {
    if (typeof customerId !== 'string' || customerId.includes('/') || customerId.length > 128) {
      throw new HttpsError('invalid-argument', 'Cliente inválido.');
    }
    const customer = await db.collection('customers').doc(customerId).get();
    if (!customer.exists) throw new HttpsError('not-found', 'Cliente não encontrado.');
    customerOwner = customer.data().userId;
    if (!customerOwner || (!admin && customerOwner !== uid)) {
      throw new HttpsError('permission-denied', 'Cliente fora do seu parceiro.');
    }
  }

  const assertDocAccess = (snapshot, targetId) => {
    const owner = snapshot.data().userId;
    // Fase 2: admin em conversa de OUTRO parceiro é somente leitura —
    // nenhuma operação de escrita (envio, exclusão, sincronização,
    // marcar como lida) passa por este portão.
    if (admin && typeof owner === 'string' && owner && owner !== uid) {
      throw new HttpsError('permission-denied', 'Somente leitura: conversa de outro parceiro.');
    }
    if ((!admin && owner !== uid) || (customerOwner && customerOwner !== owner)) {
      throw new HttpsError('permission-denied', 'Conversa fora do parceiro ou sem vínculo confirmado.');
    }
    return { owner: owner || null, chatId: targetId };
  };

  if (admin || explicitChatId) {
    const targetId = explicitChatId || phone;
    if (!admin && targetId !== phone && targetId !== buildOwnerChatDocId(phone, uid)) {
      throw new HttpsError('permission-denied', 'Conversa fora do parceiro ou sem vínculo confirmado.');
    }
    const ref = db.collection('whatsapp_chats').doc(targetId);
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        return assertDocAccess(snapshot, targetId);
      }
      if (!create) throw new HttpsError('not-found', 'Conversa não encontrada.');
      const owner = customerOwner || uid;
      transaction.set(ref, { id: targetId, phone, userId: owner });
      return { owner, chatId: targetId };
    });
  }

  const legacyRef = db.collection('whatsapp_chats').doc(phone);
  const scopedId = buildOwnerChatDocId(phone, uid);
  const scopedRef = db.collection('whatsapp_chats').doc(scopedId);

  return db.runTransaction(async (transaction) => {
    const legacySnap = await transaction.get(legacyRef);
    const scopedSnap = await transaction.get(scopedRef);

    if (legacySnap.exists && legacySnap.data().userId === uid) {
      return assertDocAccess(legacySnap, phone);
    }

    if (scopedSnap.exists) {
      return assertDocAccess(scopedSnap, scopedId);
    }

    if (legacySnap.exists) {
      const legacyOwner = legacySnap.data().userId;
      const isForeignOwned = typeof legacyOwner === 'string' && legacyOwner && legacyOwner !== uid;
      if (create && isForeignOwned) {
        const owner = customerOwner || uid;
        transaction.set(scopedRef, { id: scopedId, phone, userId: owner });
        return { owner, chatId: scopedId };
      }
      // create=false ou doc legado sem dono válido: mantém fail-closed.
      throw new HttpsError('permission-denied', 'Conversa fora do parceiro ou sem vínculo confirmado.');
    }

    if (!create) throw new HttpsError('not-found', 'Conversa não encontrada.');
    const owner = customerOwner || uid;
    transaction.set(legacyRef, { id: phone, phone, userId: owner });
    return { owner, chatId: phone };
  });
}

async function authorizeChat(request, phone, options) {
  const resolved = await resolveAuthorizedChat(request, phone, options);
  return resolved.owner;
}

module.exports = {
  authorizeChat,
  resolveAuthorizedChat,
  buildOwnerChatDocId,
  isValidChatIdForPhone,
  normalizeScopeResult,
  SCOPED_CHAT_SEPARATOR,
};
