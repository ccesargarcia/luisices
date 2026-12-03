const STORE_ROUTES = new Set(['/loja', '/catalogo']);
const CANONICAL_STORE_URL = 'https://luisices.com.br/loja';
const PUBLIC_CATALOG_API_URL = 'https://api.luisices.com.br/api/public-catalog-products';
const DEFAULT_STORE_TITLE = 'Luisices Papelaria Personalizada | Loja Online';
const DEFAULT_STORE_DESCRIPTION =
  'Papelaria personalizada de afeto Luisices. Cadernos, planners, agendas e presentes artesanais feitos sob encomenda. Faça seu pedido online!';
const DEFAULT_STORE_IMAGE = 'https://luisices.com.br/icon-512.png';

function normalizePathname(pathname) {
  if (!pathname || pathname === '/') return '/';
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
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

function isValidHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

export async function resolveStorePreviewMetadata() {
  let image = DEFAULT_STORE_IMAGE;
  try {
    const res = await fetch(PUBLIC_CATALOG_API_URL, {
      method: 'GET',
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(800)
        : undefined,
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    if (res.ok) {
      const data = await res.json();
      const products = Array.isArray(data?.products) ? data.products : [];
      const firstWithImage = products.find(
        (p) => p && p.status !== 'paused' && isValidHttpUrl(p.imageUrl),
      );
      if (firstWithImage) {
        image = firstWithImage.imageUrl.trim();
      }
    }
  } catch {
    // Fallback imediato para ícone padrão da marca se a API demorar ou falhar
  }

  return {
    title: DEFAULT_STORE_TITLE,
    description: DEFAULT_STORE_DESCRIPTION,
    url: CANONICAL_STORE_URL,
    image,
  };
}

function buildInjectedHeadTags(meta) {
  const safeTitle = escapeHtmlAttr(meta.title);
  const safeDesc = escapeHtmlAttr(meta.description);
  const safeUrl = escapeHtmlAttr(meta.url);
  const safeImage = escapeHtmlAttr(meta.image);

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
  ].join('\n    ');
}

export function rewriteStoreHtmlResponse(assetResponse, meta) {
  if (typeof HTMLRewriter !== 'undefined') {
    const removeTag = {
      element(el) {
        el.remove();
      },
    };
    return new HTMLRewriter()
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
      .on('head', {
        element(el) {
          el.append(`\n    ${buildInjectedHeadTags(meta)}\n  `, { html: true });
        },
      })
      .transform(assetResponse);
  }

  return assetResponse.text().then((html) => {
    const cleaned = html
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(meta.title)}</title>`)
      .replace(/<meta\s+name=["']description["'][^>]*>\s*/gi, '')
      .replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, '')
      .replace(/<meta\s+property=["']og:(title|description|url|image)["'][^>]*>\s*/gi, '')
      .replace(/<meta\s+name=["']twitter:(title|description|image)["'][^>]*>\s*/gi, '');
    const withHead = cleaned.replace(/<\/head>/i, `    ${buildInjectedHeadTags(meta)}\n  </head>`);
    return new Response(withHead, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers: assetResponse.headers,
    });
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return env.ASSETS.fetch(request);
    }

    const url = new URL(request.url);
    const normalizedPath = normalizePathname(url.pathname);
    if (!STORE_ROUTES.has(normalizedPath)) {
      return env.ASSETS.fetch(request);
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const contentType = assetResponse.headers.get('content-type') || '';
    if (!assetResponse.ok || !contentType.toLowerCase().includes('text/html')) {
      return assetResponse;
    }

    if (request.method === 'HEAD') {
      return assetResponse;
    }

    const meta = await resolveStorePreviewMetadata();
    return rewriteStoreHtmlResponse(assetResponse, meta);
  },
};
