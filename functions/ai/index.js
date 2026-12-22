/**
 * Ponto de Entrada do Módulo de IA - Luisices
 */

const config = require('./config');
const authorization = require('./authorization');
const pricing = require('./pricing/pricingCalculator');
const cache = require('./cache');
const budget = require('./budget');
const schemas = require('./schemas');
const geminiClient = require('./geminiClient');
const repositories = require('./repositories');
const tools = require('./tools');
const handlers = require('./handlers');
const feedback = require('./feedback');

/**
 * Fábrica de serviços de IA para ambiente de produção
 */
function createAiServices(adminInstance, apiKey, options = {}) {
  const db = adminInstance?.firestore ? adminInstance.firestore() : null;
  const auth = adminInstance?.auth ? adminInstance.auth() : null;
  const storage = adminInstance?.storage ? adminInstance.storage() : null;

  const client = new geminiClient.GeminiClient({
    apiKey: apiKey || (typeof process.env.GEMINI_API_KEY === 'string' ? process.env.GEMINI_API_KEY : ''),
    primaryModel: config.MODEL_CONFIG.PRIMARY_CHAT_MODEL,
    fallbackModels: config.MODEL_CONFIG.FALLBACK_CHAT_MODELS,
    vertexAi: options.vertexAi || null,
  });

  const repos = new repositories.AiDataRepositories(db, auth);
  const toolsExec = new tools.AiToolsExecutor(repos);
  const budgetMgr = new budget.AiBudgetManager(db);

  return {
    config,
    authorization,
    pricing,
    cache: cache.globalAiCache,
    budgetManager: budgetMgr,
    schemas,
    geminiClient: client,
    repositories: repos,
    toolsExecutor: toolsExec,
    handlers: {
      aiAgentChat: handlers.createAiAgentChatHandler({
        geminiClient: client,
        repositories: repos,
        toolsExecutor: toolsExec,
        budgetManager: budgetMgr,
        cache: cache.globalAiCache,
        db,
      }),
      enrichGalleryItemWithAi: handlers.createEnrichGalleryItemHandler({
        geminiClient: client,
        db,
        storage,
        budgetManager: budgetMgr,
      }),
      enrichStoreProductWithAi: handlers.createEnrichStoreProductHandler({
        geminiClient: client,
        db,
        budgetManager: budgetMgr,
      }),
      generateStoreCustomizationCopy: handlers.createStoreCustomizationCopyHandler({
        geminiClient: client,
      }),
      submitCopilotFeedback: feedback.createCopilotFeedbackHandler({
        db,
      }),
    },
  };
}

module.exports = {
  config,
  authorization,
  pricing,
  cache,
  budget,
  schemas,
  geminiClient,
  repositories,
  tools,
  handlers,
  createAiServices,
};
