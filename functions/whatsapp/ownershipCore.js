const { HttpsError } = require('../common/runtimeCompat');
const { SCOPED_CHAT_SEPARATOR, buildOwnerChatDocId } = require('./chatScope');

const MAX_OWNERSHIP_CHECK_PHONES = 100;
const VALID_WHATSAPP_PHONE = /^55\d{10,11}$/;
const MAX_UID_LENGTH = 128;

function parseOwnershipTarget(raw, normalizePhone) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const sepIdx = trimmed.indexOf(SCOPED_CHAT_SEPARATOR);
  if (sepIdx !== -1) {
    const rawPhonePart = trimmed.slice(0, sepIdx);
    const uidPart = trimmed.slice(sepIdx + SCOPED_CHAT_SEPARATOR.length);
    if (
      !uidPart ||
      uidPart.length > MAX_UID_LENGTH ||
      uidPart.includes('/') ||
      uidPart.includes(SCOPED_CHAT_SEPARATOR)
    ) {
      return null;
    }
    const cleanPhone = normalizePhone(rawPhonePart);
    if (!VALID_WHATSAPP_PHONE.test(cleanPhone)) return null;
    return {
      key: buildOwnerChatDocId(cleanPhone, uidPart),
      isComposite: true,
      ownerUid: uidPart,
    };
  }

  const cleanPhone = normalizePhone(trimmed);
  if (!VALID_WHATSAPP_PHONE.test(cleanPhone)) return null;
  return {
    key: cleanPhone,
    isComposite: false,
    ownerUid: null,
  };
}

/**
 * Consulta somente-leitura de posse de conversas (`whatsapp_chats/<chatId>`).
 *
 * Motivação (adendo do isolamento WhatsApp, 2026-12-28): nas Firestore Rules,
 * um parceiro comum recebe `permission-denied` tanto para documento inexistente
 * quanto para documento pertencente a outro parceiro. Sem uma resposta
 * server-side, o front não distingue `absent` de `other`.
 *
 * Contrato mínimo e sem vazamento:
 * - Portão idêntico ao estágio inicial do `authorizeChat`: sessão ativa E
 *   (admin OU role `user`/`funcionario` com `permissions.whatsapp === true`).
 * - Entrada: `{ phones: string[] }` — aceita telefones puros (`<phone>`) e
 *   IDs compostos (`<phone>__<uid>`). Normaliza, deduplica, ignora inválidos
 *   (não derruba o lote) e aplica teto de 100 alvos distintos.
 * - Isolamento de fio composto:
 *   - `<phone>__<uid>` com `uid === caller.uid` consulta o documento composto
 *     do próprio solicitante (`own` se `userId === caller.uid`, `absent` se
 *     inexistente, `other` se existir com outro dono).
 *   - `<phone>__<uid>` com `uid !== caller.uid` NUNCA é consultado no Firestore
 *     nem expõe existência — responde sempre `'other'`.
 * - Saída: `{ ownership: { [targetId]: 'absent' | 'own' | 'other' } }`.
 *   Nunca expõe `userId`, nome, timestamp ou qualquer campo do documento.
 * - Leitura pura, sem escrita e sem log de conteúdo.
 */
async function checkWhatsAppChatOwnershipCore({
  request,
  db,
  assertActiveSession,
  normalizePhone,
}) {
  const { uid, profile } = await assertActiveSession(request);
  const admin = profile.role === 'admin';
  if (!admin && (!['user', 'funcionario'].includes(profile.role) || profile.permissions?.whatsapp !== true)) {
    throw new HttpsError('permission-denied', 'Sem permissão de WhatsApp.');
  }

  const rawPhones = request.data?.phones;
  if (!Array.isArray(rawPhones)) {
    throw new HttpsError('invalid-argument', 'Lista de telefones inválida.');
  }

  const uniqueTargets = [];
  const seen = new Set();
  for (const raw of rawPhones) {
    const parsed = parseOwnershipTarget(raw, normalizePhone);
    if (!parsed) continue;
    if (seen.has(parsed.key)) continue;
    seen.add(parsed.key);
    uniqueTargets.push(parsed);
  }

  if (uniqueTargets.length > MAX_OWNERSHIP_CHECK_PHONES) {
    throw new HttpsError(
      'invalid-argument',
      `Limite máximo de ${MAX_OWNERSHIP_CHECK_PHONES} telefones por consulta.`
    );
  }

  if (uniqueTargets.length === 0) {
    return { ownership: {} };
  }

  const ownership = {};
  const targetsToRead = [];
  for (const target of uniqueTargets) {
    if (target.isComposite && target.ownerUid !== uid) {
      // Sem vazamento: fio composto de terceiro nunca é consultado no Firestore
      // nem revela existência/metadados.
      ownership[target.key] = 'other';
      continue;
    }
    targetsToRead.push(target);
  }

  if (targetsToRead.length === 0) {
    return { ownership };
  }

  const refs = targetsToRead.map((target) => db.collection('whatsapp_chats').doc(target.key));
  const snapshots = typeof db.getAll === 'function'
    ? await db.getAll(...refs)
    : await Promise.all(refs.map((ref) => ref.get()));

  for (let i = 0; i < targetsToRead.length; i += 1) {
    const targetKey = targetsToRead[i].key;
    const snap = snapshots[i];
    if (!snap || !snap.exists) {
      ownership[targetKey] = 'absent';
      continue;
    }
    const owner = snap.data()?.userId;
    if (typeof owner === 'string' && owner && owner === uid) {
      ownership[targetKey] = 'own';
    } else {
      // Dono diferente OU ausente/inválido em documento existente: fail-closed.
      ownership[targetKey] = 'other';
    }
  }

  return { ownership };
}

module.exports = {
  checkWhatsAppChatOwnershipCore,
  MAX_OWNERSHIP_CHECK_PHONES,
};
