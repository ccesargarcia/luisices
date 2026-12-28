const { HttpsError } = require('../common/runtimeCompat');

const MAX_OWNERSHIP_CHECK_PHONES = 100;
const VALID_WHATSAPP_PHONE = /^55\d{10,11}$/;

/**
 * Consulta somente-leitura de posse de conversas (`whatsapp_chats/<phone>`).
 *
 * Motivação (adendo do isolamento WhatsApp, 2026-12-28): nas Firestore Rules,
 * um parceiro comum recebe `permission-denied` tanto para documento inexistente
 * quanto para documento pertencente a outro parceiro. Sem uma resposta
 * server-side, o front não distingue `absent` de `other`.
 *
 * Contrato mínimo e sem vazamento:
 * - Portão idêntico ao estágio inicial do `authorizeChat`: sessão ativa E
 *   (admin OU role `user`/`funcionario` com `permissions.whatsapp === true`).
 * - Entrada: `{ phones: string[] }` — normaliza, deduplica, ignora inválidos
 *   (não derruba o lote) e aplica teto de 100 telefones distintos.
 * - Saída: `{ ownership: { [phoneNormalizado]: 'absent' | 'own' | 'other' } }`.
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

  const uniquePhones = [];
  const seen = new Set();
  for (const raw of rawPhones) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const cleanPhone = normalizePhone(raw);
    if (!VALID_WHATSAPP_PHONE.test(cleanPhone)) continue;
    if (seen.has(cleanPhone)) continue;
    seen.add(cleanPhone);
    uniquePhones.push(cleanPhone);
  }

  if (uniquePhones.length > MAX_OWNERSHIP_CHECK_PHONES) {
    throw new HttpsError(
      'invalid-argument',
      `Limite máximo de ${MAX_OWNERSHIP_CHECK_PHONES} telefones por consulta.`
    );
  }

  if (uniquePhones.length === 0) {
    return { ownership: {} };
  }

  const refs = uniquePhones.map((phone) => db.collection('whatsapp_chats').doc(phone));
  const snapshots = typeof db.getAll === 'function'
    ? await db.getAll(...refs)
    : await Promise.all(refs.map((ref) => ref.get()));

  const ownership = {};
  for (let i = 0; i < uniquePhones.length; i += 1) {
    const phone = uniquePhones[i];
    const snap = snapshots[i];
    if (!snap || !snap.exists) {
      ownership[phone] = 'absent';
      continue;
    }
    const owner = snap.data()?.userId;
    if (typeof owner === 'string' && owner && owner === uid) {
      ownership[phone] = 'own';
    } else {
      // Dono diferente OU ausente/inválido em documento existente: fail-closed.
      ownership[phone] = 'other';
    }
  }

  return { ownership };
}

module.exports = {
  checkWhatsAppChatOwnershipCore,
  MAX_OWNERSHIP_CHECK_PHONES,
};
