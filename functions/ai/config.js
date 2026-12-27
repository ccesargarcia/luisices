/**
 * Configurações Centrais do Subsistema de IA - Luisices
 */

const BUSINESS_TIMEZONE = 'America/Sao_Paulo';
const PROVIDER_TIMEZONE = 'America/Los_Angeles'; // Fuso de reset das cotas da API Gemini (Pacific Time)

// Orçamento de tempo por operação (ms)
const TIMEOUTS = {
  // Conversa interativa: usa o orçamento total de 48s em duas janelas
  // equilibradas (23s + 250ms + 22s = 45,25s no pior caso), deixando 12s de
  // margem para setup e reconciliação abaixo do maxDuration=60 de /api/ai-chat
  // (Vercel) e dos 120s da callable no Firebase Functions.
  CHAT_TOTAL_MS: 48000,
  CHAT_ATTEMPT_MS: 23000,
  CHAT_FALLBACK_ATTEMPT_MS: 22000,
  CHAT_FALLBACK_DELAY_MS: 250,
  VISION_TOTAL_MS: 60000,
  // Teto SOMADO das tentativas dos provedores na visão da lojinha
  // (Gemma + tentativas do Gemini): restaura o invariante anterior a esta
  // frente, quando o Gemini sozinho somava no máximo 23s + 250ms + 22s
  // ≈ 45,25s. Dentro da janela de 60s (VISION_TOTAL_MS) sobram ~15s para
  // o que roda FORA das chamadas de provedor — autenticação, download da
  // imagem, reserva e reconciliação de orçamento — folga que a rota
  // Vercel (maxDuration=60 de /api/ai-chat) exige para não matar um
  // fallback recuperável; na callable do Firebase (120s) o teto é inócuo
  // e mantém um invariante só nas duas rotas.
  VISION_PROVIDER_BUDGET_MS: 45000,
  STORE_COPY_TOTAL_MS: 40000,
  FETCH_STREAM_MS: 35000,
  IMAGE_DOWNLOAD_MS: 10000,
  DB_QUERY_MS: 5000,
};

// Modelos Gemini utilizáveis no Luisices: somente Flash da geração 3.
// Flash-Lite não está disponível para o projeto e versões anteriores ao
// Gemini 3 não devem ser usadas nem como fallback.
function isSupportedGeminiModel(model) {
  return typeof model === 'string'
    && /^gemini-3\.\d+-flash(?:-|$)/.test(model)
    && !model.includes('flash-lite');
}

const requestedPrimaryModel = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const PRIMARY_GEMINI_MODEL = isSupportedGeminiModel(requestedPrimaryModel)
  ? requestedPrimaryModel
  : 'gemini-3.8-flash';

const MODEL_CONFIG = {
  PRIMARY_CHAT_MODEL: PRIMARY_GEMINI_MODEL,
  FALLBACK_CHAT_MODELS: ['gemini-3.6-flash'],
  FALLBACK_CHAT_MODEL: 'gemini-3.6-flash',
  CHAT_THINKING_LEVEL: 'LOW',
  PRIMARY_VISION_MODEL: PRIMARY_GEMINI_MODEL,
  FALLBACK_VISION_MODEL: 'gemini-3.6-flash',
  MAX_FALLBACK_ATTEMPTS: 1,
  CIRCUIT_BREAKER_FAIL_THRESHOLD: 3,
  CIRCUIT_BREAKER_COOLDOWN_MS: 60000,
};

// Gemma 4 via Cloudflare Workers AI como provedor primário de VISÃO dos
// enriquecimentos da lojinha e da galeria — cada ponto atrás da sua
// própria flag (ENABLED_ENV e GALLERY_ENABLED_ENV) —, com o caminho
// Gemini atual como fallback automático. Medido em 2026-12-26 na conta do Luisices: com o
// thinking desligado (chat_template_kwargs.enable_thinking=false) a mesma
// pergunta visual respondeu em 0,6–0,9s, contra 18,9s com thinking ligado.
// ATTEMPT_TIMEOUT_MS=30s: a pergunta leve media 0,6–0,9s, mas com o
// prompt completo da lojinha a latência real medida foi 2,6–9,5s e o
// caminho frio pode passar disso — 15s derrubava o primário pro Gemini
// à toa. Somado às tentativas do Gemini no fallback, o tempo
// de provedor fica limitado por TIMEOUTS.VISION_PROVIDER_BUDGET_MS
// (~45s), preservando a folga da janela de visão de 60s
// (TIMEOUTS.VISION_TOTAL_MS). MAX_TOKENS enxuto basta para o JSON do
// cadastro (nome, categoria, descrição, prazo, selo e tags) com thinking
// desligado. A flag é desligada por padrão: sem flag, sem token ou sem
// account id, o comportamento é idêntico ao atual (Gemini direto).
const GEMMA_CONFIG = {
  MODEL: '@cf/google/gemma-4-26b-a4b-it',
  PROVIDER: 'cloudflare-workers-ai',
  ATTEMPT_TIMEOUT_MS: 30000,
  MAX_TOKENS: 1024,
  // Sucesso do Gemma SEM metadados de uso (`usage` ausente na resposta):
  // o total reconciliado no orçamento é a reserva da operação de visão,
  // não zero — espelho da regra conservadora do settleFailedReservation.
  // O valor é a reserva que os handlers de visão passam ao reserveBudget
  // (e o default `estimatedTokens` do AiBudgetManager); se ela mudar lá,
  // muda aqui junto.
  UNKNOWN_USAGE_RESERVE_TOKENS: 2000,
  ENABLED_ENV: 'GEMMA_VISION_STORE_ENABLED',
  GALLERY_ENABLED_ENV: 'GEMMA_VISION_GALLERY_ENABLED',
  ACCOUNT_ID_ENV: 'CLOUDFLARE_ACCOUNT_ID',
  TOKEN_ENV: 'CLOUDFLARE_WORKERS_AI_TOKEN',
};

function isGemmaStoreVisionFlagOn(env = process.env) {
  const raw = env?.[GEMMA_CONFIG.ENABLED_ENV];
  return typeof raw === 'string' && ['true', '1'].includes(raw.trim().toLowerCase());
}

function isGemmaGalleryVisionFlagOn(env = process.env) {
  const raw = env?.[GEMMA_CONFIG.GALLERY_ENABLED_ENV];
  return typeof raw === 'string' && ['true', '1'].includes(raw.trim().toLowerCase());
}

// Gemma 4 via Cloudflare Workers AI como provedor primário do CHAT do
// Copiloto (atrás da flag própria GEMMA_CHAT_ENABLED, desligada por
// padrão), com o caminho Gemini atual como fallback automático por rodada.
// ATTEMPT_TIMEOUT_MS=18s deixa ~30s dentro de CHAT_TOTAL_MS (48s) para
// fallback Gemini na mesma rodada ou síntese, mantendo a folga de 12s
// abaixo do maxDuration=60 da Vercel.
const GEMMA_CHAT_CONFIG = {
  MODEL: GEMMA_CONFIG.MODEL,
  PROVIDER: GEMMA_CONFIG.PROVIDER,
  ATTEMPT_TIMEOUT_MS: 18000,
  MAX_TOKENS: 1536,
  SYNTHESIS_MAX_TOKENS: 768,
  UNKNOWN_USAGE_RESERVE_TOKENS: 2000,
  ENABLED_ENV: 'GEMMA_CHAT_ENABLED',
  ACCOUNT_ID_ENV: GEMMA_CONFIG.ACCOUNT_ID_ENV,
  TOKEN_ENV: GEMMA_CONFIG.TOKEN_ENV,
};

function isGemmaChatFlagOn(env = process.env) {
  const raw = env?.[GEMMA_CHAT_CONFIG.ENABLED_ENV];
  return typeof raw === 'string' && ['true', '1'].includes(raw.trim().toLowerCase());
}

// Tarifas oficiais de referência por milhão de tokens (USD). O 3.8/3.6 Flash
// dobra em 2027-01-01; cachedContentTokenCount é subconjunto do prompt e tem
// tarifa própria de cache implícito.
const MODEL_PRICING_SCHEDULES_USD = {
  'gemini-3.8-flash': [
    { effectiveFrom: '2026-01-01T00:00:00.000Z', promptPerMillion: 0.75, cachedPromptPerMillion: 0.075, candidatesPerMillion: 3.75 },
    { effectiveFrom: '2027-01-01T00:00:00.000Z', promptPerMillion: 1.50, cachedPromptPerMillion: 0.15, candidatesPerMillion: 7.50 },
  ],
  'gemini-3.6-flash': [
    { effectiveFrom: '2026-01-01T00:00:00.000Z', promptPerMillion: 0.75, cachedPromptPerMillion: 0.075, candidatesPerMillion: 3.75 },
    { effectiveFrom: '2027-01-01T00:00:00.000Z', promptPerMillion: 1.50, cachedPromptPerMillion: 0.15, candidatesPerMillion: 7.50 },
  ],
  default: [
    { effectiveFrom: '2026-01-01T00:00:00.000Z', promptPerMillion: 0.75, cachedPromptPerMillion: 0.075, candidatesPerMillion: 3.75 },
    { effectiveFrom: '2027-01-01T00:00:00.000Z', promptPerMillion: 1.50, cachedPromptPerMillion: 0.15, candidatesPerMillion: 7.50 },
  ],
};

function getModelPricingUsd(model = 'default', at = new Date()) {
  const schedule = MODEL_PRICING_SCHEDULES_USD[model] || MODEL_PRICING_SCHEDULES_USD.default;
  const timestamp = at instanceof Date ? at.getTime() : new Date(at).getTime();
  const effectiveTimestamp = Number.isFinite(timestamp) ? timestamp : Date.now();
  let selected = schedule[0];
  for (const entry of schedule) {
    if (effectiveTimestamp >= new Date(entry.effectiveFrom).getTime()) selected = entry;
  }
  return selected;
}

// Compatibilidade para consumidores que ainda leem um mapa simples. O cálculo
// de custo deve usar getModelPricingUsd para respeitar a data de vigência.
const MODEL_PRICING_USD = Object.fromEntries(
  Object.keys(MODEL_PRICING_SCHEDULES_USD).map((model) => [model, getModelPricingUsd(model)]),
);

// Limites de entrada e segurança
const INPUT_LIMITS = {
  MAX_MESSAGE_CHARS: 4000,
  MAX_HISTORY_MESSAGES: 6, // 3 turnos
  MAX_HISTORY_CHARS: 10000,
  MAX_IMAGE_BASE64_BYTES: 10 * 1024 * 1024, // 10MB
  MAX_IMAGE_DOWNLOAD_BYTES: 10 * 1024 * 1024, // 10MB
  ALLOWED_IMAGE_MIMES: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  ALLOWED_IMAGE_HOSTS: [
    'firebasestorage.googleapis.com',
    'cdn.luisices.com.br',
    'cdn-dev.luisices.com.br',
    'wa.luisices.com.br',
    'images.unsplash.com',
  ],
};

// Limites operacionais de ferramentas
const TOOL_LIMITS = {
  MAX_TOOL_CALLS_PER_REQUEST: 4,
  MAX_MODEL_ROUNDS: 2,
  ORDERS_PAGE_LIMIT: 30,
  CUSTOMERS_PAGE_LIMIT: 30,
  GALLERY_PAGE_LIMIT: 20,
};

// Configurações de Cache
const CACHE_CONFIG = {
  DEFAULT_TTL_MS: 3 * 60 * 1000, // respostas estáticas: 3 minutos
  CATALOG_TTL_MS: 60 * 1000, // catálogo/insumos: janela curta e explícita
  PRICING_SETTINGS_TTL_MS: 60 * 1000,
  REPOSITORY_MAX_ENTRIES: 100,
  MAX_ENTRIES: 200,
  MAX_MEMORY_BYTES: 5 * 1024 * 1024, // 5MB
};

// Limites de Orçamento Distribuído diário
const BUDGET_LIMITS = {
  DAILY_TOKENS_PER_USER: 150000,
  DAILY_REQUESTS_PER_USER: 100,
  DAILY_TOKENS_PROJECT_CEILING: 5000000,
};

module.exports = {
  BUSINESS_TIMEZONE,
  PROVIDER_TIMEZONE,
  TIMEOUTS,
  MODEL_CONFIG,
  GEMMA_CONFIG,
  GEMMA_CHAT_CONFIG,
  isGemmaStoreVisionFlagOn,
  isGemmaGalleryVisionFlagOn,
  isGemmaChatFlagOn,
  MODEL_PRICING_USD,
  MODEL_PRICING_SCHEDULES_USD,
  getModelPricingUsd,
  isSupportedGeminiModel,
  INPUT_LIMITS,
  TOOL_LIMITS,
  CACHE_CONFIG,
  BUDGET_LIMITS,
};
