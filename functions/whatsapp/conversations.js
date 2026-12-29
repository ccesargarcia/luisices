const moduleInitializationStartedAt = process.hrtime.bigint();

const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { HttpsError } = require('../common/runtimeCompat');
const { withFirstInvocationSpan } = require('../common/sentry');
const { onCall: onCallWithTelemetry } = require('../common/sentryFunctions');
const { normalizeWhatsAppNumber, assertActiveSession } = require('../common/helpers');
const { isAuthorizedForWhatsApp } = require('./authorization');
const { resolveAuthorizedChat } = require('./chatScope');
const { markWhatsAppChatReadCore, ensureWhatsAppConversationCore } = require('./conversationCore');
const { checkWhatsAppChatOwnershipCore } = require('./ownershipCore');

let moduleInitializationMs = null;
const chatScope = (request, phone, options = {}) => resolveAuthorizedChat(request, phone, {
  db: getFirestore(), assertActiveSession, ...options,
});

const withWhatsAppAuthorization = (name, core) => onCallWithTelemetry(withFirstInvocationSpan(name, async (request) => {
  if (!(await isAuthorizedForWhatsApp(request))) {
    throw new HttpsError('permission-denied', 'Sem permissão para utilizar o módulo de Atendimento (WhatsApp).');
  }
  return core({
    request,
    db: getFirestore(),
    chatScope,
    normalizePhone: normalizeWhatsAppNumber,
    serverTimestamp: FieldValue.serverTimestamp,
  });
}, () => moduleInitializationMs));

const markWhatsAppChatRead = withWhatsAppAuthorization('markWhatsAppChatRead', markWhatsAppChatReadCore);
const ensureWhatsAppConversation = withWhatsAppAuthorization('ensureWhatsAppConversation', ensureWhatsAppConversationCore);
const checkWhatsAppChatOwnership = onCallWithTelemetry(withFirstInvocationSpan('checkWhatsAppChatOwnership', async (request) => {
  return checkWhatsAppChatOwnershipCore({
    request,
    db: getFirestore(),
    assertActiveSession,
    normalizePhone: normalizeWhatsAppNumber,
  });
}, () => moduleInitializationMs));

moduleInitializationMs = Number((Number(process.hrtime.bigint() - moduleInitializationStartedAt) / 1e6).toFixed(2));

module.exports = { markWhatsAppChatRead, ensureWhatsAppConversation, checkWhatsAppChatOwnership };
