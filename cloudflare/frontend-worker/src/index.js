import { buildProductSlug, findProductBySlug } from './productSlug.js';

const CANONICAL_STORE_URL = 'https://luisices.com.br/loja';
const PUBLIC_CATALOG_API_URL = 'https://api.luisices.com.br/api/public-catalog-products';
const DEFAULT_STORE_TITLE = 'Luisices Papelaria Personalizada | Loja Online';
const DEFAULT_STORE_DESCRIPTION =
  'Papelaria personalizada de afeto Luisices. Cadernos, planners, agendas e presentes artesanais feitos sob encomenda. Faça seu pedido online!';
const DEFAULT_STORE_IMAGE = 'https://luisices.com.br/icon-512.png';
const STORE_CDN_ORIGIN = 'https://cdn.luisices.com.br';
const DYNAMIC_SITEMAP_STORAGE_KEY = 'dynamic-sitemap-v1';
const DYNAMIC_SITEMAP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DYNAMIC_SITEMAP_MAX_QUEUE = 16;
const STOREFRONT_PREVIEW_CONFIGS = Object.freeze({
  dev: Object.freeze({
    apiUrl: 'https://api.dev.luisices.com.br/api/public-catalog-products',
    apiFallbackUrl: 'https://api.beta.luisices.com.br/api/public-catalog-products',
    cdnOrigin: 'https://cdn-dev.luisices.com.br',
    timeoutMs: 1500,
  }),
  beta: Object.freeze({
    apiUrl: 'https://api.beta.luisices.com.br/api/public-catalog-products',
    cdnOrigin: 'https://cdn-dev.luisices.com.br',
    timeoutMs: 1500,
  }),
});
const ALLOWED_STORE_CDN_ORIGINS = new Set([
  'https://cdn.luisices.com.br',
  'https://cdn-dev.luisices.com.br',
]);

function resolveStorefrontConfig(env = {}) {
  if (!env.STOREFRONT_PREVIEW_ENV) {
    return {
      apiUrl: PUBLIC_CATALOG_API_URL,
      apiOrigin: new URL(PUBLIC_CATALOG_API_URL).origin,
      cdnOrigin: STORE_CDN_ORIGIN,
      timeoutMs: 1500,
      isPreview: false,
    };
  }

  const config = STOREFRONT_PREVIEW_CONFIGS[env.STOREFRONT_PREVIEW_ENV];
  if (!config) {
    return { apiUrl: null, apiOrigin: null, cdnOrigin: null, isPreview: true };
  }
  return {
    ...config,
    apiOrigin: new URL(config.apiUrl).origin,
    isPreview: true,
  };
}

function resolvePreloadImageUrl(value, cdnOrigin = STORE_CDN_ORIGIN) {
  try {
    const imageUrl = new URL(value || '');
    if (imageUrl.protocol !== 'https:') return null;
    if (ALLOWED_STORE_CDN_ORIGINS.has(imageUrl.origin)) {
      if (cdnOrigin !== STORE_CDN_ORIGIN && ALLOWED_STORE_CDN_ORIGINS.has(cdnOrigin)) {
        imageUrl.hostname = new URL(cdnOrigin).hostname;
      }
      return imageUrl;
    }
    if (imageUrl.hostname !== 'firebasestorage.googleapis.com') return null;
    if (!ALLOWED_STORE_CDN_ORIGINS.has(cdnOrigin)) return null;

    const encodedPath = imageUrl.pathname.match(/\/o\/(.+)$/)?.[1];
    const storagePath = encodedPath
      ? decodeURIComponent(encodedPath)
      : imageUrl.searchParams.get('name');
    if (!storagePath || storagePath.includes('\\')) return null;
    const segments = storagePath.split('/');
    if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;

    // Match toCdnUrl(): it preserves these characters in the path, and the
    // browser normalizes the final request URL the same way for both tags.
    return new URL(`${cdnOrigin}/${storagePath}${imageUrl.search}`);
  } catch {
    return null;
  }
}

function normalizeBootstrapMediaUrl(value, cdnOrigin) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return '';
  return resolvePreloadImageUrl(trimmed, cdnOrigin)?.toString() || trimmed;
}

function sanitizeStorefrontBootstrapSettings(rawSettings, cdnOrigin) {
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    return null;
  }
  const entries = Object.entries(rawSettings);
  if (entries.length === 0) return null;

  const sanitized = { ...rawSettings };
  for (const field of ['catalogBanner', 'catalogLogo', 'catalogHeaderBackground', 'catalogAboutImageUrl']) {
    if (typeof sanitized[field] === 'string') {
      sanitized[field] = normalizeBootstrapMediaUrl(sanitized[field], cdnOrigin);
    }
  }
  if (Array.isArray(sanitized.catalogBanners)) {
    sanitized.catalogBanners = sanitized.catalogBanners.map((banner) => (
      banner && typeof banner === 'object' && !Array.isArray(banner)
        ? {
          ...banner,
          imageUrl: normalizeBootstrapMediaUrl(banner.imageUrl, cdnOrigin),
          ...(typeof banner.mobileImageUrl === 'string'
            ? { mobileImageUrl: normalizeBootstrapMediaUrl(banner.mobileImageUrl, cdnOrigin) }
            : {}),
        }
        : banner
    ));
  }
  return sanitized;
}

function serializeSafeJsonForHtml(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function normalizePathname(pathname) {
  if (!pathname || pathname === '/') return '/';
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

function parseStoreRoute(pathname) {
  const normalized = normalizePathname(pathname);
  if (normalized === '/loja' || normalized === '/catalogo') {
    return { isStore: true, productSlug: null };
  }
  const match = normalized.match(/^\/(?:loja|catalogo)\/([^/]+)$/i);
  if (match) {
    return { isStore: true, productSlug: match[1] };
  }
  return { isStore: false, productSlug: null };
}

function escapeHtmlAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isValidHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

async function fetchPublicCatalogProductsEdge(config = resolveStorefrontConfig(), ctx = null) {
  const apiUrls = [config.apiUrl, config.apiFallbackUrl].filter(Boolean);
  const edgeCache = typeof caches !== 'undefined' && caches?.default ? caches.default : null;

  for (const apiUrl of apiUrls) {
    const cacheKey = edgeCache
      ? new Request(`https://luisices.com.br/__edge-cache/public-catalog?url=${encodeURIComponent(apiUrl)}`, { method: 'GET' })
      : null;

    if (edgeCache && cacheKey) {
      try {
        const hit = await edgeCache.match(cacheKey);
        if (hit && hit.ok) {
          const cachedData = await hit.json();
          if (Array.isArray(cachedData?.products)) {
            return {
              products: cachedData.products,
              storefrontSettings: cachedData?.storefrontSettings && typeof cachedData.storefrontSettings === 'object'
                ? cachedData.storefrontSettings
                : null,
            };
          }
        }
      } catch {
        // Fallback to upstream API fetch when edge cache read fails.
      }
    }

    try {
      const res = await fetch(apiUrl, {
        method: 'GET',
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(config.timeoutMs || 350)
          : undefined,
        cf: { cacheTtl: 60, cacheEverything: true },
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (!Array.isArray(data?.products)) continue;

      const payload = {
        products: data.products,
        storefrontSettings: data?.storefrontSettings && typeof data.storefrontSettings === 'object'
          ? data.storefrontSettings
          : null,
      };
      if (edgeCache && cacheKey) {
        const cacheResponse = new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=60',
          },
        });
        const putPromise = edgeCache.put(cacheKey, cacheResponse).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(putPromise);
        } else {
          await putPromise;
        }
      }
      return payload;
    } catch {
      // Try the explicitly configured preview fallback, if one exists.
    }
  }
  return null;
}

export async function resolveStorePreviewMetadata(productSlug = null, config = resolveStorefrontConfig(), ctx = null) {
  let title = DEFAULT_STORE_TITLE;
  let description = DEFAULT_STORE_DESCRIPTION;
  let url = CANONICAL_STORE_URL;
  let image = DEFAULT_STORE_IMAGE;

  const catalog = await fetchPublicCatalogProductsEdge(config, ctx);
  const products = Array.isArray(catalog) ? catalog : catalog?.products;
  const storefrontSettings = Array.isArray(catalog) ? null : catalog?.storefrontSettings;
  const bootstrapSettings = sanitizeStorefrontBootstrapSettings(
    storefrontSettings,
    config.cdnOrigin || STORE_CDN_ORIGIN,
  );
  let preloadImage = '';
  let preloadMobileImage = '';
  let noindex = false;
  if (productSlug) {
    url = `${CANONICAL_STORE_URL}/${productSlug}`;
  }
  if (Array.isArray(products)) {
    const activeProducts = products.filter((p) => p && p.status !== 'paused');
    const matched = productSlug ? findProductBySlug(activeProducts, productSlug) : null;
    noindex = Boolean(productSlug && !matched);

    if (matched) {
      noindex = false;
      const slug = buildProductSlug(matched.id, matched.name);
      title = `${String(matched.name || 'Produto').trim()} | Luisices Papelaria Personalizada`;
      if (typeof matched.description === 'string' && matched.description.trim()) {
        description = matched.description.trim().slice(0, 240);
      }
      if (slug) {
        url = `${CANONICAL_STORE_URL}/${slug}`;
      }
      if (isValidHttpUrl(matched.imageUrl)) {
        image = matched.imageUrl.trim();
        preloadImage = image;
      }
    } else {
      const firstWithImage = activeProducts.find((p) => isValidHttpUrl(p.imageUrl));
      if (firstWithImage) {
        image = firstWithImage.imageUrl.trim();
      }

      const firstBanner = Array.isArray(storefrontSettings?.catalogBanners)
        ? storefrontSettings.catalogBanners.find((banner) => isValidHttpUrl(banner?.imageUrl))
        : null;
      if (firstBanner && isValidHttpUrl(firstBanner.imageUrl)) {
        preloadImage = firstBanner.imageUrl.trim();
        if (isValidHttpUrl(firstBanner.mobileImageUrl)) preloadMobileImage = firstBanner.mobileImageUrl.trim();
      } else if (isValidHttpUrl(storefrontSettings?.catalogBanner)) preloadImage = storefrontSettings.catalogBanner.trim();
      else if (firstWithImage) preloadImage = firstWithImage.imageUrl.trim();
    }
  }

  return { title, description, url, image, preloadImage, preloadMobileImage, bootstrapSettings, noindex };
}

export function buildDynamicSitemapXml(products) {
  const staticUrls = [
    { loc: CANONICAL_STORE_URL },
  ];

  const productUrls = (Array.isArray(products) ? products : [])
    .filter((p) => p && p.id && p.status === 'active')
    .map((p) => {
      const slug = buildProductSlug(p.id, p.name);
      return slug ? { loc: `${CANONICAL_STORE_URL}/${slug}` } : null;
    })
    .filter(Boolean);

  const entries = [...staticUrls, ...productUrls]
    .map((entry) => `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n  </url>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

function buildInjectedHeadTags(meta) {
  const safeTitle = escapeHtmlAttr(meta.title);
  const safeDesc = escapeHtmlAttr(meta.description);
  const safeUrl = escapeHtmlAttr(meta.url);
  const safeImage = escapeHtmlAttr(meta.image);
  let preloadTag = '';
  const preloadUrl = resolvePreloadImageUrl(meta.preloadImage, meta.cdnOrigin);
  const preloadMobileUrl = resolvePreloadImageUrl(meta.preloadMobileImage, meta.cdnOrigin);
  if (preloadUrl && preloadMobileUrl) {
    preloadTag = [
      `<link rel="preload" as="image" href="${escapeHtmlAttr(preloadMobileUrl.toString())}" media="(max-width: 639px)" fetchpriority="high" />`,
      `<link rel="preload" as="image" href="${escapeHtmlAttr(preloadUrl.toString())}" media="(min-width: 640px)" fetchpriority="high" />`,
    ].join('\n    ');
  } else if (preloadUrl) {
    preloadTag = `<link rel="preload" as="image" href="${escapeHtmlAttr(preloadUrl.toString())}" fetchpriority="high" />`;
  }
  const bootstrapTag = meta.bootstrapSettings
    ? `<script id="luisices-store-bootstrap" type="application/json" data-store-seo="true">${serializeSafeJsonForHtml(meta.bootstrapSettings)}</script>`
    : '';

  return [
    `<meta name="description" content="${safeDesc}" />`,
    `<link rel="canonical" href="${safeUrl}" data-store-seo="true" />`,
    `<meta property="og:title" content="${safeTitle}" data-store-seo="true" />`,
    `<meta property="og:description" content="${safeDesc}" data-store-seo="true" />`,
    `<meta property="og:url" content="${safeUrl}" data-store-seo="true" />`,
    `<meta property="og:image" content="${safeImage}" data-store-seo="true" />`,
    `<meta name="twitter:title" content="${safeTitle}" data-store-seo="true" />`,
    `<meta name="twitter:description" content="${safeDesc}" data-store-seo="true" />`,
    `<meta name="twitter:image" content="${safeImage}" data-store-seo="true" />`,
    preloadTag,
    bootstrapTag,
  ]
    .filter(Boolean)
    .join('\n    ');
}

export function rewriteStoreHtmlResponse(assetResponse, meta) {
  if (typeof HTMLRewriter !== 'undefined') {
    const removeTag = {
      element(el) {
        el.remove();
      },
    };
    const rewriter = new HTMLRewriter()
      .on('title', {
        element(el) {
          el.setInnerContent(meta.title);
        },
      })
      .on('meta[name="description"]', removeTag)
      .on('link[rel="canonical"]', removeTag)
      .on('meta[property="og:title"]', removeTag)
      .on('meta[property="og:description"]', removeTag)
      .on('meta[property="og:url"]', removeTag)
      .on('meta[property="og:image"]', removeTag)
      .on('meta[name="twitter:title"]', removeTag)
      .on('meta[name="twitter:description"]', removeTag)
      .on('meta[name="twitter:image"]', removeTag)
      .on('script#luisices-store-bootstrap', removeTag);

    if (meta.isPreview && (meta.apiOrigin || meta.cdnOrigin)) {
      rewriter.on('link[rel="preconnect"]', {
        element(el) {
          const href = el.getAttribute('href');
          if (href === PUBLIC_CATALOG_API_URL.replace('/api/public-catalog-products', '') && meta.apiOrigin) {
            el.setAttribute('href', meta.apiOrigin);
          } else if (href === STORE_CDN_ORIGIN && meta.cdnOrigin) {
            el.setAttribute('href', meta.cdnOrigin);
          }
        },
      });
    }

    return rewriter
      .on('head', {
        element(el) {
          el.append(`\n    ${buildInjectedHeadTags(meta)}\n  `, { html: true });
        },
      })
      .transform(assetResponse);
  }

  return assetResponse.text().then((html) => {
    let cleaned = html
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(meta.title)}</title>`)
      .replace(/<meta\s+name=["']description["'][^>]*>\s*/gi, '')
      .replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, '')
      .replace(/<meta\s+property=["']og:(title|description|url|image)["'][^>]*>\s*/gi, '')
      .replace(/<meta\s+name=["']twitter:(title|description|image)["'][^>]*>\s*/gi, '');

    // The fallback rewrites the original static Vite asset, which has no Worker bootstrap tag.
    // In Cloudflare, HTMLRewriter removes an existing bootstrap structurally above.

    if (meta.isPreview) {
      if (meta.apiOrigin) {
        cleaned = cleaned.replace(
          /(<link\s+rel=["']preconnect["'][^>]*href=["'])https:\/\/api\.luisices\.com\.br(["'][^>]*>)/gi,
          `$1${escapeHtmlAttr(meta.apiOrigin)}$2`,
        );
      }
      if (meta.cdnOrigin) {
        cleaned = cleaned.replace(
          /(<link\s+rel=["']preconnect["'][^>]*href=["'])https:\/\/cdn\.luisices\.com\.br(["'][^>]*>)/gi,
          `$1${escapeHtmlAttr(meta.cdnOrigin)}$2`,
        );
      }
    }

    const withHead = cleaned.replace(/<\/head>/i, `    ${buildInjectedHeadTags(meta)}\n  </head>`);
    return new Response(withHead, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers: assetResponse.headers,
    });
  });
}

async function applyPreviewRobotsHeader(response, isPreview, noindex = false) {
  const resolvedResponse = await response;
  if (!isPreview && !noindex) return resolvedResponse;
  const headers = new Headers(resolvedResponse.headers);
  headers.set('X-Robots-Tag', isPreview ? 'noindex, nofollow, noarchive' : 'noindex, follow');
  return new Response(resolvedResponse.body, {
    status: resolvedResponse.status,
    statusText: resolvedResponse.statusText,
    headers,
  });
}

function sitemapResponse(xml, requestMethod) {
  return new Response(requestMethod === 'HEAD' ? null : xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Sitemap-Worker-Version': 'durable-object-v1',
    },
  });
}

function sitemapUnavailableResponse() {
  return new Response('Sitemap temporariamente indisponível.', {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      'Retry-After': '5',
      'X-Sitemap-Worker-Version': 'durable-object-v1',
    },
  });
}

function isValidSitemapRecord(record, now) {
  return record && typeof record.xml === 'string' && record.xml.length > 0
    && Number.isFinite(record.storedAt)
    && record.storedAt <= now
    && now - record.storedAt <= DYNAMIC_SITEMAP_MAX_AGE_MS;
}

export class SitemapDurableObject {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.pendingRequests = 0;
    this.requestQueue = Promise.resolve();
  }

  fetch(request) {
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('Método não permitido.', {
        status: 405,
        headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
      });
    }
    // The active request is not part of the waiting queue limit.
    if (this.pendingRequests > DYNAMIC_SITEMAP_MAX_QUEUE) {
      return sitemapUnavailableResponse();
    }

    this.pendingRequests += 1;
    const operation = this.requestQueue.then(() => this.resolveSitemap(request.method));
    this.requestQueue = operation.catch(() => undefined);
    return operation
      .catch(() => sitemapUnavailableResponse())
      .finally(() => { this.pendingRequests -= 1; });
  }

  async resolveSitemap(requestMethod) {
    let lastKnownGood;
    const now = Date.now();
    try {
      lastKnownGood = await this.state.storage.get(DYNAMIC_SITEMAP_STORAGE_KEY);
    } catch {
      return sitemapUnavailableResponse();
    }

    const config = resolveStorefrontConfig(this.env);
    const apiUrls = [config.apiUrl, config.apiFallbackUrl].filter(Boolean);
    for (const apiUrl of apiUrls) {
      try {
        const response = await fetch(apiUrl, {
          method: 'GET',
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
            ? AbortSignal.timeout(config.timeoutMs || 350)
            : undefined,
        });
        if (!response.ok) continue;
        const catalog = await response.json();
        if (!Array.isArray(catalog?.products)) continue;

        const xml = buildDynamicSitemapXml(catalog.products);
        try {
          await this.state.storage.put(DYNAMIC_SITEMAP_STORAGE_KEY, { xml, storedAt: Date.now() });
        } catch {
          return sitemapUnavailableResponse();
        }
        return sitemapResponse(xml, requestMethod);
      } catch {
        // Try the explicitly configured fallback API, if one exists.
      }
    }

    if (isValidSitemapRecord(lastKnownGood, now)) {
      return sitemapResponse(lastKnownGood.xml, requestMethod);
    }

    return new Response(null, {
      status: 404,
      headers: {
        'Cache-Control': 'no-store',
        'X-Sitemap-Fallback': 'static',
        'X-Sitemap-Worker-Version': 'durable-object-v1',
      },
    });
  }
}

export default {
  async fetch(request, env, ctx) {
    const config = resolveStorefrontConfig(env);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return applyPreviewRobotsHeader(await env.ASSETS.fetch(request), config.isPreview);
    }

    const url = new URL(request.url);
    const normalizedPath = normalizePathname(url.pathname);

    if (normalizedPath === '/sitemap.xml') {
      if (!env.SITEMAP_STORE) return applyPreviewRobotsHeader(sitemapUnavailableResponse(), config.isPreview);
      try {
        const id = env.SITEMAP_STORE.idFromName('storefront-sitemap-v1');
        const stub = env.SITEMAP_STORE.get(id);
        const storeResponse = await stub.fetch(new Request('https://sitemap.internal/sitemap.xml', {
          method: request.method,
        }));
        if (storeResponse.headers.get('X-Sitemap-Fallback') === 'static') {
          const staticResponse = await env.ASSETS.fetch(request);
          const headers = new Headers(staticResponse.headers);
          headers.set('Cache-Control', 'no-store');
          headers.set('X-Sitemap-Worker-Version', 'durable-object-v1');
          return applyPreviewRobotsHeader(new Response(staticResponse.body, {
            status: staticResponse.status,
            statusText: staticResponse.statusText,
            headers,
          }), config.isPreview);
        }
        return applyPreviewRobotsHeader(storeResponse, config.isPreview);
      } catch {
        return applyPreviewRobotsHeader(sitemapUnavailableResponse(), config.isPreview);
      }
    }

    const storeRoute = parseStoreRoute(url.pathname);
    if (!storeRoute.isStore) {
      return applyPreviewRobotsHeader(await env.ASSETS.fetch(request), config.isPreview);
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const contentType = assetResponse.headers.get('content-type') || '';
    if (!assetResponse.ok || !contentType.toLowerCase().includes('text/html')) {
      return applyPreviewRobotsHeader(assetResponse, config.isPreview);
    }

    if (request.method === 'HEAD') {
      return applyPreviewRobotsHeader(assetResponse, config.isPreview);
    }

    const meta = await resolveStorePreviewMetadata(storeRoute.productSlug, config, ctx);
    meta.cdnOrigin = config.cdnOrigin;
    meta.apiOrigin = config.apiOrigin;
    meta.isPreview = config.isPreview;
    return applyPreviewRobotsHeader(
      rewriteStoreHtmlResponse(assetResponse, meta),
      config.isPreview,
      meta.noindex,
    );
  },
};
