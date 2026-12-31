const HOST_REMAP = new Map([
  ['cdn-dev.luisices.com.br', 'cdn.luisices.com.br'],
  ['luisices-dev.firebasestorage.app', 'papelaria-dashboard.firebasestorage.app'],
  ['luisices-dev.appspot.com', 'papelaria-dashboard.firebasestorage.app'],
]);
const KNOWN_HTTP_HOSTS = new Set([
  ...HOST_REMAP.keys(),
  'cdn.luisices.com.br',
  'papelaria-dashboard.firebasestorage.app',
  'papelaria-dashboard.appspot.com',
]);

export function normalizeUrlToProd(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return value;
  let url;
  try {
    url = new URL(value);
  } catch {
    if (/^http:\/\//i.test(value)) throw new Error('Migração abortada: URL HTTP inválida.');
    return value;
  }
  if (url.protocol === 'http:' && !KNOWN_HTTP_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(`Migração abortada: URL HTTP de domínio não reconhecido (${url.hostname}).`);
  }
  const replacement = HOST_REMAP.get(url.hostname.toLowerCase());
  if (replacement) url.hostname = replacement;
  if (url.protocol === 'http:') url.protocol = 'https:';
  return url.toString().replaceAll('luisices-dev.appspot.com', 'papelaria-dashboard.firebasestorage.app');
}

export function normalizeObjectUrls(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(normalizeObjectUrls);
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    typeof child === 'string' ? normalizeUrlToProd(child) : normalizeObjectUrls(child),
  ]));
}

export function findTombstonedGalleryPath(images, tombstonedPaths) {
  if (!Array.isArray(images)) return null;
  return images.find((image) => typeof image?.storagePath === 'string' && tombstonedPaths.has(image.storagePath))?.storagePath || null;
}
