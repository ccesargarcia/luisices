/** Serviços específicos de geração visual para os enrichments. */

const config = require('./config');
const { AiBudgetManager } = require('./budget');
const { GeminiClient } = require('./geminiClient');
const { GemmaVisionClient } = require('./gemmaClient');
const { createStoreVisionProvider, createGalleryVisionProvider } = require('./storeVisionProvider');
const {
  createEnrichGalleryItemHandler,
  createEnrichStoreProductHandler,
} = require('./handlers');

function createAiEnrichmentServices(adminInstance, apiKey, options = {}) {
  const db = adminInstance?.firestore ? adminInstance.firestore() : null;
  const storage = adminInstance?.storage ? adminInstance.storage() : null;
  const geminiClient = new GeminiClient({
    apiKey: apiKey || (typeof process.env.GEMINI_API_KEY === 'string' ? process.env.GEMINI_API_KEY : ''),
    primaryModel: config.MODEL_CONFIG.PRIMARY_CHAT_MODEL,
    fallbackModels: config.MODEL_CONFIG.FALLBACK_CHAT_MODELS,
    vertexAi: options.vertexAi || null,
  });
  const budgetManager = new AiBudgetManager(db);

  // Os enriquecimentos de visão (lojinha, ponto 3, e galeria) ganham o
  // Gemma 4 como provedor primário, cada um atrás da sua flag
  // (GEMMA_VISION_STORE_ENABLED / GEMMA_VISION_GALLERY_ENABLED) e com o
  // contrato do seu ponto. Sem a flag do ponto, sem token ou sem
  // account id, o handler daquele ponto recebe um provider que delega
  // direto ao GeminiClient — comportamento idêntico ao anterior a esta
  // frente. Na rota Vercel, token e account id vêm de process.env; nas
  // Functions, o token chega por options.gemma.apiToken (secret
  // CLOUDFLARE_WORKERS_AI_TOKEN).
  const gemmaOptions = options.gemma || {};
  const gemmaClient = new GemmaVisionClient({
    apiToken: gemmaOptions.apiToken !== undefined
      ? gemmaOptions.apiToken
      : (process.env[config.GEMMA_CONFIG.TOKEN_ENV] || ''),
    accountId: gemmaOptions.accountId !== undefined
      ? gemmaOptions.accountId
      : (process.env[config.GEMMA_CONFIG.ACCOUNT_ID_ENV] || ''),
    fetchFn: gemmaOptions.fetchFn,
  });
  const storeVisionProvider = createStoreVisionProvider({
    geminiClient,
    gemmaClient,
    enabled: gemmaOptions.enabled !== undefined
      ? gemmaOptions.enabled
      : config.isGemmaStoreVisionFlagOn(),
  });
  const galleryVisionProvider = createGalleryVisionProvider({
    geminiClient,
    gemmaClient,
    enabled: gemmaOptions.galleryEnabled !== undefined
      ? gemmaOptions.galleryEnabled
      : config.isGemmaGalleryVisionFlagOn(),
  });

  return {
    handlers: {
      enrichGalleryItemWithAi: createEnrichGalleryItemHandler({
        geminiClient: galleryVisionProvider,
        db,
        storage,
        budgetManager,
      }),
      enrichStoreProductWithAi: createEnrichStoreProductHandler({
        geminiClient: storeVisionProvider,
        db,
        budgetManager,
      }),
    },
  };
}

module.exports = { createAiEnrichmentServices };
