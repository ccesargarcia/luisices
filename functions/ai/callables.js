const moduleInitializationStartedAt = process.hrtime.bigint();

/**
 * Endpoint Callable do copiloto de IA (Cloud Functions v2).
 */

const { getFirestore } = require('firebase-admin/firestore');
const getAuth = () => require('firebase-admin/auth').getAuth();
const { onCall } = require('../common/sentryFunctions');
const { GEMINI_API_KEY, COPILOT_TELEMETRY_SALT, CLOUDFLARE_WORKERS_AI_TOKEN } = require('../common/secrets');
const { assertActiveSession } = require('../common/helpers');
const { createAiServices } = require('./index');
const { mapToHttpsError } = require('./httpsError');
const { withFirstInvocationSpan } = require('../common/sentry');

let moduleInitializationMs = null;

/**
 * Endpoint Callable Seguro do Copiloto de IA Interno (Luisices)
 */
// Em produção o salt não é um defineSecret (secret inexistente lá): o
// objeto fallback não tem `name` e incluí-lo no array quebraria o deploy.
// Só vincula quando é um secret de verdade (dev/emulador).
function getCloudflareWorkersAiToken() {
  try {
    return (typeof CLOUDFLARE_WORKERS_AI_TOKEN?.value === 'function'
      ? CLOUDFLARE_WORKERS_AI_TOKEN.value()
      : process.env.CLOUDFLARE_WORKERS_AI_TOKEN) || '';
  } catch {
    return '';
  }
}

const copilotSaltSecrets = typeof COPILOT_TELEMETRY_SALT?.name === 'string'
  ? [COPILOT_TELEMETRY_SALT]
  : [];

// Mesmo padrão de enrichmentCallables.js: em produção o token do Workers AI
// ainda não é um defineSecret (o objeto fallback não tem `name`), então só
// vincula quando é um secret real (dev/emulador).
const cloudflareWorkersAiSecrets = typeof CLOUDFLARE_WORKERS_AI_TOKEN?.name === 'string'
  ? [CLOUDFLARE_WORKERS_AI_TOKEN]
  : [];

const aiAgentChat = onCall(
  { cors: true, timeoutSeconds: 120, memory: '1GiB', maxInstances: 10, secrets: [GEMINI_API_KEY, ...copilotSaltSecrets, ...cloudflareWorkersAiSecrets] },
  withFirstInvocationSpan('aiAgentChat', async (request) => {
    const rawKey =
      (typeof GEMINI_API_KEY?.value === 'function' ? GEMINI_API_KEY.value() : process.env.GEMINI_API_KEY) || '';
    const aiServices = createAiServices(
      { firestore: getFirestore, auth: getAuth },
      rawKey,
      { gemma: { apiToken: getCloudflareWorkersAiToken() } },
    );
    try {
      const { profile } = await assertActiveSession(request);
      request.authProfile = profile;
      return await aiServices.handlers.aiAgentChat(request);
    } catch (err) {
      throw mapToHttpsError(err);
    }
  }, () => moduleInitializationMs)
);

moduleInitializationMs = Number((Number(process.hrtime.bigint() - moduleInitializationStartedAt) / 1e6).toFixed(2));

/**
 * Endpoint Callable do feedback do Copiloto (Fase B do aprendizado).
 * Grava veredito/motivo e, só com opt-in, a pergunta mascarada no backend.
 * O salt entra nos secrets para o questionHash agrupável.
 */
const aiCopilotFeedback = onCall(
  { cors: true, timeoutSeconds: 30, memory: '256MiB', maxInstances: 5, secrets: [...copilotSaltSecrets] },
  withFirstInvocationSpan('aiCopilotFeedback', async (request) => {
    const aiServices = createAiServices({ firestore: getFirestore, auth: getAuth }, '');
    try {
      const { profile } = await assertActiveSession(request);
      request.authProfile = profile;
      return await aiServices.handlers.submitCopilotFeedback(request);
    } catch (err) {
      throw mapToHttpsError(err);
    }
  }, () => moduleInitializationMs)
);

module.exports = { aiAgentChat, aiCopilotFeedback };
