/**
 * Centralização de Secrets gerenciados via Google Secret Manager / Firebase Params.
 */

let defineSecret;
try {
  ({ defineSecret } = require('firebase-functions/params'));
} catch {
  defineSecret = (name) => ({ value: () => process.env[name] || '' });
}

const RESEND_API_KEY = defineSecret('RESEND_API_KEY');
const EVOLUTION_API_KEY = defineSecret('EVOLUTION_API_KEY');
const RESEND_WEBHOOK_SECRET = defineSecret('RESEND_WEBHOOK_SECRET');
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
// Keep this key stable: it encrypts recoverable URLs for customer tracking links.
const ORDER_TRACKING_ENCRYPTION_KEY = defineSecret('ORDER_TRACKING_ENCRYPTION_KEY');

// SUPERFRETE_SANDBOX_TOKEN é exclusivo de dev/sandbox (luisices-dev) e emulador.
// Em produção (papelaria-dashboard), não declaramos via defineSecret para evitar
// bloqueio pelo Firebase CLI exigindo o secret no Secret Manager de produção.
const isDevOrEmulator =
  process.env.GCLOUD_PROJECT === 'luisices-dev' ||
  process.env.FUNCTIONS_EMULATOR === 'true' ||
  !process.env.GCLOUD_PROJECT;

const SUPERFRETE_SANDBOX_TOKEN = isDevOrEmulator
  ? defineSecret('SUPERFRETE_SANDBOX_TOKEN')
  : { value: () => process.env.SUPERFRETE_SANDBOX_TOKEN || '' };

// COPILOT_TELEMETRY_SALT (Fases A/B do aprendizado do Copiloto) foi
// provisionado só no dev (luisices-dev). Mesmo cuidado do SUPERFRETE:
// em produção (papelaria-dashboard) o secret não existe no Secret Manager,
// então nada de defineSecret lá — o hash de telemetria fica null por
// desenho até provisionarem o salt em produção.
const COPILOT_TELEMETRY_SALT = isDevOrEmulator
  ? defineSecret('COPILOT_TELEMETRY_SALT')
  : { value: () => process.env.COPILOT_TELEMETRY_SALT || '' };

// CLOUDFLARE_WORKERS_AI_TOKEN (Gemma 4 como provedor primário de visão
// dos enriquecimentos da lojinha e da galeria) é provisionado primeiro
// só no dev (luisices-dev). Mesmo cuidado do COPILOT_TELEMETRY_SALT: em
// produção (papelaria-dashboard) o secret ainda não existe no Secret
// Manager, então nada de defineSecret lá — sem token e com as flags
// GEMMA_VISION_STORE_ENABLED e GEMMA_VISION_GALLERY_ENABLED desligadas
// por padrão, o comportamento em produção segue idêntico (Gemini
// direto) até provisionarem o token.
const CLOUDFLARE_WORKERS_AI_TOKEN = isDevOrEmulator
  ? defineSecret('CLOUDFLARE_WORKERS_AI_TOKEN')
  : { value: () => process.env.CLOUDFLARE_WORKERS_AI_TOKEN || '' };

const { ORIGIN_SECRET } = require('../originProtection');

module.exports = {
  RESEND_API_KEY,
  EVOLUTION_API_KEY,
  RESEND_WEBHOOK_SECRET,
  GEMINI_API_KEY,
  ORDER_TRACKING_ENCRYPTION_KEY,
  SUPERFRETE_SANDBOX_TOKEN,
  COPILOT_TELEMETRY_SALT,
  CLOUDFLARE_WORKERS_AI_TOKEN,
  ORIGIN_SECRET,
};
