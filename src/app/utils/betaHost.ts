const VERCEL_BETA_HOSTS = new Set([
  'beta.luisices.com.br',
  'loja.beta.luisices.com.br',
]);

const REDESIGN_DEV_HOSTS = new Set([
  'dev.luisices.com.br',
  'loja.dev.luisices.com.br',
  'catalogo.dev.luisices.com.br',
  'lojinha.dev.luisices.com.br',
  'luisices-dev.vercel.app',
  'luisices-dev.web.app',
  'luisices-dev.firebaseapp.com',
]);

const PRODUCTION_APP_HOSTS = new Set([
  'luisices.com.br',
  'www.luisices.com.br',
  'loja.luisices.com.br',
  'catalogo.luisices.com.br',
  'lojinha.luisices.com.br',
  'papelaria-dashboard.web.app',
  'papelaria-dashboard.firebaseapp.com',
]);

const VERCEL_DEV_HOSTS = new Set(
  (import.meta.env.VITE_VERCEL_DEV_HOSTS || '')
    .split(',')
    .map((host: string) => host.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean),
);

function getBrowserHostname(): string | null {
  if (typeof window === 'undefined') return null;
  return window.location.hostname.toLowerCase().replace(/\.$/, '');
}

function getStorefrontPreviewEnvironment(): 'dev' | 'beta' | null {
  const environment = import.meta.env.VITE_STOREFRONT_PREVIEW_ENV;
  return environment === 'dev' || environment === 'beta' ? environment : null;
}

export function isStorefrontPreviewHost(): boolean {
  return getStorefrontPreviewEnvironment() !== null;
}

export function isVercelBetaHost(): boolean {
  const host = getBrowserHostname();
  return host !== null && VERCEL_BETA_HOSTS.has(host);
}

const BETA_REDESIGN_PREVIEW_STORAGE_KEY = 'luisices-beta-redesign-preview';

function syncBetaRedesignPreviewFromUrl(): boolean | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const param = params.get('betaRedesign');
    if (param === '1') {
      window.localStorage.setItem(BETA_REDESIGN_PREVIEW_STORAGE_KEY, '1');
      return true;
    }
    if (param === '0') {
      window.localStorage.removeItem(BETA_REDESIGN_PREVIEW_STORAGE_KEY);
      return false;
    }
  } catch {
    return null;
  }
  return null;
}

// Sincroniza o parâmetro antes de redirects de rota (ex.: `/` -> `/dashboard`)
syncBetaRedesignPreviewFromUrl();

/**
 * Habilita o redesign Bento Liquid Glass em Beta, Dev e Produção.
 * Em desenvolvimento local (`import.meta.env.DEV`), permite pré-visualização via
 * `?betaRedesign=1` (ou `0` para desativar).
 */
export function isBetaDashboardRedesignEnabled(): boolean {
  if (isStorefrontPreviewHost() || isVercelBetaHost() || isRedesignDevHost() || isProductionAppHost()) return true;
  if (!import.meta.env.DEV || typeof window === 'undefined') return false;

  const fromUrl = syncBetaRedesignPreviewFromUrl();
  if (fromUrl !== null) return fromUrl;

  try {
    return window.localStorage.getItem(BETA_REDESIGN_PREVIEW_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function isProductionAppHost(): boolean {
  const host = getBrowserHostname();
  return host !== null && PRODUCTION_APP_HOSTS.has(host);
}

/** Uses the current environment's storefront host for product sharing, preserving production canonical URLs. */
export function resolveStorefrontShareBaseUrl(canonicalStoreUrl: string): string {
  if (typeof window === 'undefined') return canonicalStoreUrl;
  if (getStorefrontPreviewEnvironment()) return `${window.location.origin}/loja`;

  const host = getBrowserHostname();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1';
  if (isVercelBetaHost() || isRedesignDevHost() || isLocalHost) {
    return `${window.location.origin}/loja`;
  }

  return canonicalStoreUrl;
}

export function isRedesignDevHost(): boolean {
  const host = getBrowserHostname();
  return host !== null && (REDESIGN_DEV_HOSTS.has(host) || VERCEL_DEV_HOSTS.has(host));
}

export function isVercelDevHost(): boolean {
  const host = getBrowserHostname();
  return host !== null && VERCEL_DEV_HOSTS.has(host);
}

export function isVercelFrontendHost(): boolean {
  return isVercelBetaHost() || isVercelDevHost();
}

export function getVercelApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const previewEnvironment = getStorefrontPreviewEnvironment();
  if (previewEnvironment === 'beta') return `https://api.beta.luisices.com.br${normalizedPath}`;
  if (previewEnvironment === 'dev') return `https://api.dev.luisices.com.br${normalizedPath}`;
  if (isVercelBetaHost()) return `https://api.beta.luisices.com.br${normalizedPath}`;
  if (isVercelDevHost()) return `https://api.dev.luisices.com.br${normalizedPath}`;
  return normalizedPath;
}

export function getEdgePublicApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const previewEnvironment = getStorefrontPreviewEnvironment();
  if (previewEnvironment === 'beta') return `https://api.beta.luisices.com.br${normalizedPath}`;
  if (previewEnvironment === 'dev') return `https://api.dev.luisices.com.br${normalizedPath}`;
  if (isVercelBetaHost()) return `https://api.beta.luisices.com.br${normalizedPath}`;
  if (isVercelDevHost()) return `https://api.dev.luisices.com.br${normalizedPath}`;
  if (isProductionAppHost()) return `https://api.luisices.com.br${normalizedPath}`;
  return getVercelApiUrl(normalizedPath);
}

/**
 * `api.beta.luisices.com.br` é o Worker Cloudflare exclusivo para rotas Vercel/MCP (`/api/*`, `/mcp`).
 * Ele não faz proxy de callables Firebase (`/createOrder`, `/createOrderTrackingLink`, etc.).
 * Já as Cloud Functions GCP de `luisices-dev` exigem o `x-origin-secret` injetado pelo Worker
 * `https://api.dev.luisices.com.br` (chamadas diretas a `cloudfunctions.net` retornam 403).
 * Portanto, em hosts Beta, `getFunctions(app)` deve sempre usar `https://api.dev.luisices.com.br`
 * quando `VITE_FUNCTIONS_CUSTOM_DOMAIN` estiver vazio ou apontando para `api.beta.luisices.com.br`.
 */
export function resolveFunctionsCustomDomain(
  rawCustomDomain: string | undefined,
  isBetaHost: boolean = isVercelBetaHost(),
): string | undefined {
  const trimmed = typeof rawCustomDomain === 'string' ? rawCustomDomain.trim() : '';
  if (isBetaHost) {
    if (!trimmed || trimmed.toLowerCase().includes('api.beta.luisices.com.br')) {
      return 'https://api.dev.luisices.com.br';
    }
    return trimmed;
  }
  return trimmed || undefined;
}

/** @deprecated Use getVercelApiUrl for both Beta and Dev deployments. */
export const getVercelBetaApiUrl = getVercelApiUrl;
