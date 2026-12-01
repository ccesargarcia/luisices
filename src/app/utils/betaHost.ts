const VERCEL_BETA_HOSTS = new Set([
  'beta.luisices.com.br',
  'loja.beta.luisices.com.br',
]);

// Rollback visual imediato: defina como false para voltar ao dashboard clássico no Beta.
const BETA_DASHBOARD_REDESIGN_ENABLED = true;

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

export function isVercelBetaHost(): boolean {
  const host = getBrowserHostname();
  return host !== null && VERCEL_BETA_HOSTS.has(host);
}

export function isBetaDashboardRedesignEnabled(): boolean {
  return BETA_DASHBOARD_REDESIGN_ENABLED && isVercelBetaHost();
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
  if (isVercelBetaHost()) return `https://api.beta.luisices.com.br${normalizedPath}`;
  if (isVercelDevHost()) return `https://api.dev.luisices.com.br${normalizedPath}`;
  return normalizedPath;
}

/** @deprecated Use getVercelApiUrl for both Beta and Dev deployments. */
export const getVercelBetaApiUrl = getVercelApiUrl;
