const moduleInitializationStartedAt = process.hrtime.bigint();

const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { onCall } = require('../common/sentryFunctions');
const { GEMINI_API_KEY, CLOUDFLARE_WORKERS_AI_TOKEN } = require('../common/secrets');
const { assertActiveSession } = require('../common/helpers');
const { createAiEnrichmentServices } = require('./enrichmentServices');
const { mapToHttpsError } = require('./httpsError');
const { withFirstInvocationSpan } = require('../common/sentry');

let moduleInitializationMs = null;

function getGeminiApiKey() {
  return (typeof GEMINI_API_KEY?.value === 'function' ? GEMINI_API_KEY.value() : process.env.GEMINI_API_KEY) || '';
}

function getCloudflareWorkersAiToken() {
  try {
    return (typeof CLOUDFLARE_WORKERS_AI_TOKEN?.value === 'function'
      ? CLOUDFLARE_WORKERS_AI_TOKEN.value()
      : process.env.CLOUDFLARE_WORKERS_AI_TOKEN) || '';
  } catch {
    return '';
  }
}

// Em produção o token do Workers AI não é um defineSecret (secret ainda
// inexistente lá): o objeto fallback não tem `name` e incluí-lo no array
// quebraria o deploy. Só vincula quando é um secret de verdade
// (dev/emulador), mesmo padrão do COPILOT_TELEMETRY_SALT no chat.
const cloudflareWorkersAiSecrets = typeof CLOUDFLARE_WORKERS_AI_TOKEN?.name === 'string'
  ? [CLOUDFLARE_WORKERS_AI_TOKEN]
  : [];

async function runEnrichment(request, handlerName) {
  // O token é resolvido para as duas callables de enriquecimento de
  // visão (lojinha e galeria): as duas usam o Gemma como provedor
  // primário, cada uma atrás da sua flag.
  const gemma = { apiToken: getCloudflareWorkersAiToken() };
  const services = createAiEnrichmentServices({
    firestore: getFirestore,
    storage: getStorage,
  }, getGeminiApiKey(), { gemma });
  try {
    const { profile } = await assertActiveSession(request);
    request.authProfile = profile;
    return await services.handlers[handlerName](request);
  } catch (err) {
    throw mapToHttpsError(err);
  }
}

const enrichGalleryItemWithAi = onCall(
  { cors: true, timeoutSeconds: 120, memory: '1GiB', maxInstances: 5, secrets: [GEMINI_API_KEY, ...cloudflareWorkersAiSecrets] },
  withFirstInvocationSpan('enrichGalleryItemWithAi', (request) => (
    runEnrichment(request, 'enrichGalleryItemWithAi')
  ), () => moduleInitializationMs),
);

const enrichStoreProductWithAi = onCall(
  { cors: true, timeoutSeconds: 120, memory: '1GiB', maxInstances: 5, secrets: [GEMINI_API_KEY, ...cloudflareWorkersAiSecrets] },
  withFirstInvocationSpan('enrichStoreProductWithAi', (request) => (
    runEnrichment(request, 'enrichStoreProductWithAi')
  ), () => moduleInitializationMs),
);

moduleInitializationMs = Number((Number(process.hrtime.bigint() - moduleInitializationStartedAt) / 1e6).toFixed(2));

module.exports = { enrichGalleryItemWithAi, enrichStoreProductWithAi };
