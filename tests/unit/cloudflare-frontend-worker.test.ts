import { afterEach, describe, expect, it, vi } from 'vitest';
import frontendWorker, { SitemapDurableObject } from '../../cloudflare/frontend-worker/src/index.js';

const SAMPLE_HTML = `<!DOCTYPE html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <meta name="description" content="Descrição padrão" />
    <meta property="og:site_name" content="Luisices" />
    <title>Luisices | Papelaria Personalizada de Afeto</title>
  </head>
  <body><div id="root"></div></body>
</html>`;

function createSitemapEnvironment({ env = {}, assetsFetch, storage = null } = {}) {
  const values = new Map();
  const storageApi = storage || {
    get: vi.fn(async (key) => values.get(key)),
    put: vi.fn(async (key, value) => { values.set(key, structuredClone(value)); }),
  };
  let instance;
  const namespace = {
    idFromName: vi.fn((name) => name),
    get: vi.fn(() => {
      if (!instance) instance = new SitemapDurableObject({ storage: storageApi }, env);
      return instance;
    }),
  };
  const assetBinding = assetsFetch || vi.fn(async () => new Response('<urlset>static</urlset>', {
    status: 200,
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  }));
  return {
    env: { ...env, SITEMAP_STORE: namespace, ASSETS: { fetch: assetBinding } },
    namespace,
    storage: storageApi,
    values,
    assetsFetch: assetBinding,
    get instance() { return instance; },
  };
}

describe('Cloudflare Frontend Worker — Preview Open Graph (/loja e /catalogo)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('encaminha /sitemap.xml ao armazenamento global do ambiente sem consultar Cache API local', async () => {
    const sitemapXml = '<?xml version="1.0"?><urlset><url><loc>https://luisices.com.br/loja</loc></url></urlset>';
    const doResponse = new Response(sitemapXml, {
      status: 200,
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': 'no-store',
        'x-sitemap-worker-version': 'durable-object-v1',
      },
    });
    const doStub = { fetch: vi.fn(async () => doResponse.clone()) };
    const get = vi.fn(() => doStub);
    const idFromName = vi.fn(() => 'storefront-sitemap-id');
    const localMatch = vi.fn(async () => undefined);
    vi.stubGlobal('caches', { default: { match: localMatch } });
    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>'));

    const response = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      { SITEMAP_STORE: { idFromName, get }, ASSETS: { fetch: assetsFetch } },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(sitemapXml);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(idFromName).toHaveBeenCalledWith('storefront-sitemap-v1');
    expect(get).toHaveBeenCalledWith('storefront-sitemap-id');
    expect(doStub.fetch).toHaveBeenCalledOnce();
    expect(localMatch).not.toHaveBeenCalled();
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('mantém o mesmo LKG global quando invocações simuladas em PoPs diferentes compartilham o Durable Object', async () => {
    let offline = false;
    vi.stubGlobal('fetch', vi.fn(async () => offline
      ? new Response('catalog unavailable', { status: 503 })
      : new Response(JSON.stringify({ products: [{ id: 'p-global', name: 'Planner', status: 'active' }] }), { status: 200 })));
    const shared = createSitemapEnvironment();
    const createEdgeInvocation = () => ({
      SITEMAP_STORE: {
        idFromName: vi.fn((name) => name),
        get: vi.fn((id) => {
          expect(id).toBe('storefront-sitemap-v1');
          return shared.namespace.get('storefront-sitemap-v1');
        }),
      },
      ASSETS: { fetch: shared.assetsFetch },
    });

    const firstPopResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      createEdgeInvocation(),
    );
    expect(await firstPopResponse.text()).toContain('--p-global</loc>');

    offline = true;
    const secondPopResponse = await frontendWorker.fetch(
      new Request('https://www.luisices.com.br/sitemap.xml'),
      createEdgeInvocation(),
    );
    expect(secondPopResponse.status).toBe(200);
    expect(await secondPopResponse.text()).toContain('--p-global</loc>');
    expect(shared.assetsFetch).not.toHaveBeenCalled();
  });

  it('dá margem de cold start à API de catálogo de Produção ao preparar metadados HTML', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ products: [] }), { status: 200 })));
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja'),
      { ASSETS: { fetch: assetsFetch } },
    );

    expect(timeoutSpy).toHaveBeenCalledWith(1500);
  });

  it('dá margem de cold start aos endpoints de catálogo em previews, sem alterar Produção', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ products: [] }), { status: 200 })));
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    await frontendWorker.fetch(new Request('https://preview.workers.dev/loja/'), {
      STOREFRONT_PREVIEW_ENV: 'dev',
      ASSETS: { fetch: assetsFetch },
    });

    expect(timeoutSpy).toHaveBeenCalledWith(1500);
  });

  it('encaminha rotas fora da loja (/login, /assets/*) direto para env.ASSETS sem chamar API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const res = await frontendWorker.fetch(
      new Request('https://luisices.com.br/login', { method: 'GET' }),
      { ASSETS: { fetch: assetsFetch } },
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>Luisices | Papelaria Personalizada de Afeto</title>');
    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reescreve Open Graph e canonical em /loja usando a imagem do primeiro produto ativo', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [
        { id: 'paused-1', status: 'paused', imageUrl: 'https://cdn.luisices.com.br/pausado.webp' },
        { id: 'active-1', status: 'active', imageUrl: 'https://cdn.luisices.com.br/planner.webp' },
      ],
      storefrontSettings: {
        catalogBanners: [{ id: 'banner-1', imageUrl: 'https://cdn.luisices.com.br/loja/banner.webp' }],
      },
    }), { status: 200 })));

    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const res = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja', { method: 'GET' }),
      { ASSETS: { fetch: assetsFetch } },
    );

    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Luisices Papelaria Personalizada | Loja Online</title>');
    expect(html).toContain('<link rel="canonical" href="https://luisices.com.br/loja" data-store-seo="true" />');
    expect(html).toContain('<meta property="og:url" content="https://luisices.com.br/loja" data-store-seo="true" />');
    expect(html).toContain('<meta property="og:image" content="https://cdn.luisices.com.br/planner.webp" data-store-seo="true" />');
    expect(html).toContain('<link rel="preload" as="image" href="https://cdn.luisices.com.br/loja/banner.webp" fetchpriority="high" />');
    expect(html).not.toContain('pausado.webp');
  });

  it('pré-carrega banners do Firebase Storage e não cria preload para origens externas', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      products: [],
      storefrontSettings: {
        catalogBanners: [
          { id: 'firebase-banner', imageUrl: 'https://firebasestorage.googleapis.com/v0/b/store/o/store%2Fcatalog-banner%2Fbanner%2B%402026%2C.webp?alt=media&token=sample' },
        ],
      },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const res = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja'),
      { ASSETS: { fetch: assetsFetch } },
    );

    const html = await res.text();
    expect(html).toContain('href="https://cdn.luisices.com.br/store/catalog-banner/banner+@2026,.webp?alt=media&amp;token=sample" fetchpriority="high"');

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      products: [],
      storefrontSettings: {
        catalogBanners: [{ id: 'external-banner', imageUrl: 'https://images.example.com/banner.webp' }],
      },
    }), { status: 200 }));
    const externalRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(await externalRes.text()).not.toContain('rel="preload"');
  });

  it('pré-carrega cada variante do banner no breakpoint correto sem baixar a arte desktop no celular', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [],
      storefrontSettings: {
        catalogBanners: [{
          id: 'responsive-banner',
          imageUrl: 'https://cdn.luisices.com.br/store/catalog-banner/banner.webp',
          mobileImageUrl: 'https://cdn.luisices.com.br/store/catalog-banner/banner_mobile.webp',
        }],
      },
    }), { status: 200 })));
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const response = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja'),
      { ASSETS: { fetch: assetsFetch } },
    );
    const html = await response.text();

    expect(html).toContain('<link rel="preload" as="image" href="https://cdn.luisices.com.br/store/catalog-banner/banner_mobile.webp" media="(max-width: 639px)" fetchpriority="high" />');
    expect(html).toContain('<link rel="preload" as="image" href="https://cdn.luisices.com.br/store/catalog-banner/banner.webp" media="(min-width: 640px)" fetchpriority="high" />');
  });

  it('mantém o preview Dev no catálogo compartilhado sem usar dados de Produção e não indexa o preview', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'dev api unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        products: [],
        storefrontSettings: {
          catalogBanners: [{
            id: 'dev-banner',
            imageUrl: 'https://firebasestorage.googleapis.com/v0/b/luisices-dev/o/store%2Fcatalog-banner%2Fdev.webp?alt=media',
          }],
        },
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const response = await frontendWorker.fetch(new Request('https://preview.workers.dev/loja'), {
      STOREFRONT_PREVIEW_ENV: 'dev',
      ASSETS: { fetch: assetsFetch },
    });
    const html = await response.text();

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.dev.luisices.com.br/api/public-catalog-products',
      'https://api.beta.luisices.com.br/api/public-catalog-products',
    ]);
    expect(html).toContain('href="https://cdn-dev.luisices.com.br/store/catalog-banner/dev.webp?alt=media" fetchpriority="high"');
    expect(html).toContain('href="https://luisices.com.br/loja" data-store-seo="true"');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive');
  });

  it('usa API Beta e CDN Dev no preview Beta com noindex', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      products: [],
      storefrontSettings: {
        catalogBanners: [{
          id: 'beta-banner',
          imageUrl: 'https://firebasestorage.googleapis.com/v0/b/luisices-dev/o/store%2Fcatalog-banner%2Fbeta.webp?alt=media',
          mobileImageUrl: 'https://firebasestorage.googleapis.com/v0/b/luisices-dev/o/store%2Fcatalog-banner%2Fbeta_mobile.webp?alt=media',
        }],
      },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const response = await frontendWorker.fetch(new Request('https://preview.workers.dev/loja'), {
      STOREFRONT_PREVIEW_ENV: 'beta',
      ASSETS: { fetch: assetsFetch },
    });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.beta.luisices.com.br/api/public-catalog-products',
    ]);
    const html = await response.text();
    expect(html).toContain('<link rel="preload" as="image" href="https://cdn-dev.luisices.com.br/store/catalog-banner/beta.webp?alt=media" media="(min-width: 640px)" fetchpriority="high" />');
    expect(html).toContain('<link rel="preload" as="image" href="https://cdn-dev.luisices.com.br/store/catalog-banner/beta_mobile.webp?alt=media" media="(max-width: 639px)" fetchpriority="high" />');
    expect(html).toContain('"mobileImageUrl":"https://cdn-dev.luisices.com.br/store/catalog-banner/beta_mobile.webp?alt=media"');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive');
  });

  it('aplica noindex a assets fora das rotas da vitrine em previews', async () => {
    const assetsFetch = vi.fn(async () => new Response('<html>app</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const response = await frontendWorker.fetch(new Request('https://preview.workers.dev/index.html'), {
      STOREFRONT_PREVIEW_ENV: 'dev',
      ASSETS: { fetch: assetsFetch },
    });

    expect(await response.text()).toContain('app');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive');
  });

  it('converte preload legado do CDN de Produção para CDN Dev nos previews', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [{ id: 'legacy', name: 'Produto legado', imageUrl: 'https://cdn.luisices.com.br/legacy.webp' }],
      storefrontSettings: {},
    }), { status: 200 })));
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const response = await frontendWorker.fetch(new Request('https://preview.workers.dev/loja'), {
      STOREFRONT_PREVIEW_ENV: 'dev',
      ASSETS: { fetch: assetsFetch },
    });

    expect(await response.text()).toContain('href="https://cdn-dev.luisices.com.br/legacy.webp" fetchpriority="high"');
  });

  it('mantém preview com fallback /icon-512.png em /catalogo/ se a API falhar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network error');
    }));

    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const res = await frontendWorker.fetch(
      new Request('https://luisices.com.br/catalogo/', { method: 'GET' }),
      { ASSETS: { fetch: assetsFetch } },
    );

    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<link rel="canonical" href="https://luisices.com.br/loja" data-store-seo="true" />');
    expect(html).toContain('<meta property="og:image" content="https://luisices.com.br/icon-512.png" data-store-seo="true" />');
  });

  it('reescreve Open Graph e canonical específicos para /loja/<slug> com os dados do produto', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [
        {
          id: 'p1',
          name: 'Planner Floral',
          description: 'Planner artesanal exclusivo',
          status: 'active',
          imageUrl: 'https://cdn.luisices.com.br/planner.webp',
        },
        {
          id: 'p2',
          name: 'Chaveiro Teacher',
          description: 'Lindo chaveiro para professor',
          status: 'active',
          imageUrl: 'https://cdn.luisices.com.br/chaveiro.png',
        },
      ],
    }), { status: 200 })));

    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));

    const res = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja/chaveiro-teacher--p2', { method: 'GET' }),
      { ASSETS: { fetch: assetsFetch } },
    );

    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Chaveiro Teacher | Luisices Papelaria Personalizada</title>');
    expect(html).toContain('<link rel="canonical" href="https://luisices.com.br/loja/chaveiro-teacher--p2" data-store-seo="true" />');
    expect(html).toContain('<meta property="og:image" content="https://cdn.luisices.com.br/chaveiro.png" data-store-seo="true" />');
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
  });

  it('envia noindex para produto pausado e preserva a URL do produto quando a API falha', async () => {
    const assetsFetch = vi.fn(async () => new Response(SAMPLE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [{ id: 'p-paused', name: 'Produto Pausado', status: 'paused' }],
    }), { status: 200 })));

    const pausedResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja/produto-pausado--p-paused'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(pausedResponse.status).toBe(200);
    expect(pausedResponse.headers.get('X-Robots-Tag')).toBe('noindex, follow');
    expect(await pausedResponse.text()).toContain(
      '<link rel="canonical" href="https://luisices.com.br/loja/produto-pausado--p-paused" data-store-seo="true" />',
    );

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [{ id: 'outro-produto', name: 'Outro produto', status: 'active' }],
    }), { status: 200 })));
    const missingResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja/produto-ausente--p-missing'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(missingResponse.headers.get('X-Robots-Tag')).toBe('noindex, follow');
    expect(await missingResponse.text()).toContain(
      '<link rel="canonical" href="https://luisices.com.br/loja/produto-ausente--p-missing" data-store-seo="true" />',
    );

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('catalog unavailable'); }));
    const unavailableResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja/produto-dinamico--p-dynamic'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(unavailableResponse.status).toBe(200);
    expect(unavailableResponse.headers.get('X-Robots-Tag')).toBeNull();
    expect(await unavailableResponse.text()).toContain(
      '<link rel="canonical" href="https://luisices.com.br/loja/produto-dinamico--p-dynamic" data-store-seo="true" />',
    );

    const catalogRouteResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/catalogo/produto-dinamico--p-dynamic'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(catalogRouteResponse.headers.get('X-Robots-Tag')).toBeNull();
    expect(await catalogRouteResponse.text()).toContain(
      '<link rel="canonical" href="https://luisices.com.br/loja/produto-dinamico--p-dynamic" data-store-seo="true" />',
    );
  });

  it('gera sitemap a partir do catálogo atual sem URLs não canônicas nem rotas de autenticação', async () => {
    const catalogVersions = [
      [
        { id: 'p1', name: 'Planner Floral', status: 'active' },
        { id: 'p2', name: 'Item Pausado', status: 'paused' },
        { id: 'p3', name: 'Item Oculto', status: 'hidden' },
      ],
      [
        { id: 'p1', name: 'Planner Floral', status: 'active' },
        { id: 'p2', name: 'Item Pausado', status: 'paused' },
        { id: 'p3', name: 'Item Oculto', status: 'hidden' },
        { id: 'p4', name: 'Novo Produto', status: 'active' },
      ],
    ];
    let catalogRead = 0;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: catalogVersions[Math.min(catalogRead++, catalogVersions.length - 1)],
    }), { status: 200 })));

    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    }));
    const sitemapEnv = createSitemapEnvironment({ assetsFetch });

    const dynamicRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml', { method: 'GET' }),
      sitemapEnv.env,
    );
    expect(dynamicRes.status).toBe(200);
    expect(dynamicRes.headers.get('Content-Type')).toContain('application/xml');
    const firstXml = await dynamicRes.text();
    expect(sitemapEnv.storage.put).toHaveBeenCalledOnce();
    expect(firstXml).toContain('<loc>https://luisices.com.br/loja</loc>');
    expect(firstXml).toContain('<loc>https://luisices.com.br/loja/planner-floral--p1</loc>');
    expect(firstXml).not.toContain('catalogo');
    expect(firstXml).not.toContain('/login');
    expect(firstXml).not.toContain('/registrar');
    expect(firstXml).not.toContain('/recuperar-senha');
    expect(firstXml).not.toContain('item-pausado--p2');
    expect(firstXml).not.toContain('item-oculto--p3');
    expect(firstXml).not.toContain('<changefreq>');
    expect(firstXml).not.toContain('<priority>');
    expect(assetsFetch).not.toHaveBeenCalled();

    const updatedRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml', { method: 'GET' }),
      sitemapEnv.env,
    );
    const updatedXml = await updatedRes.text();
    expect(updatedXml).toContain('<loc>https://luisices.com.br/loja/novo-produto--p4</loc>');
    expect(catalogRead).toBe(2);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('error', { status: 503 })));
    const fallbackRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml', { method: 'GET' }),
      sitemapEnv.env,
    );
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain('<loc>https://luisices.com.br/loja/novo-produto--p4</loc>');
    expect(fallbackRes.headers.get('Cache-Control')).toBe('no-store');
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('preserva o último sitemap dinâmico válido durante falha da API e isola o cache por ambiente', async () => {
    let apiUnavailable = false;
    vi.stubGlobal('fetch', vi.fn(async () => apiUnavailable
      ? new Response('catalog unavailable', { status: 503 })
      : new Response(JSON.stringify({
        products: [{ id: 'p1', name: 'Planner Floral', status: 'active' }],
      }), { status: 200 })));

    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    }));

    const productionEnv = createSitemapEnvironment({ assetsFetch });
    const devEnv = createSitemapEnvironment({ env: { STOREFRONT_PREVIEW_ENV: 'dev' }, assetsFetch });
    const firstRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      productionEnv.env,
    );
    const firstXml = await firstRes.text();
    expect(firstXml).toContain('<loc>https://luisices.com.br/loja/planner-floral--p1</loc>');

    apiUnavailable = true;
    const outageRes = await frontendWorker.fetch(
      new Request('https://www.luisices.com.br/sitemap.xml'),
      productionEnv.env,
    );
    expect(await outageRes.text()).toContain('<loc>https://luisices.com.br/loja/planner-floral--p1</loc>');
    expect(assetsFetch).not.toHaveBeenCalled();

    const previewRes = await frontendWorker.fetch(
      new Request('https://preview.workers.dev/sitemap.xml'),
      devEnv.env,
    );
    expect(await previewRes.text()).toBe('<urlset>static</urlset>');
    expect(productionEnv.namespace.idFromName).toHaveBeenCalledWith('storefront-sitemap-v1');
    expect(devEnv.namespace.idFromName).toHaveBeenCalledWith('storefront-sitemap-v1');
    expect(productionEnv.namespace.get).toHaveBeenCalledTimes(2);
    expect(productionEnv.namespace.get.mock.calls[0][0]).toBe(productionEnv.namespace.get.mock.calls[1][0]);
  });

  it('atualiza o último sitemap ao receber produtos novos ou um catálogo vazio', async () => {
    let mode: 'first' | 'updated' | 'empty' | 'offline' = 'first';
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (mode === 'offline') return new Response('offline', { status: 503 });
      const products = mode === 'first'
        ? [{ id: 'p1', name: 'Planner Floral', status: 'active' }]
        : mode === 'updated'
          ? [{ id: 'p1', name: 'Planner Floral', status: 'active' }, { id: 'p2', name: 'Novo Produto', status: 'active' }]
          : [];
      return new Response(JSON.stringify({ products }), { status: 200 });
    }));
    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', { status: 200 }));
    const request = () => new Request('https://luisices.com.br/sitemap.xml');
    const env = createSitemapEnvironment({ assetsFetch }).env;

    const firstXml = await (await frontendWorker.fetch(request(), env)).text();
    expect(firstXml).toContain('--p1</loc>');
    mode = 'updated';
    const updatedXml = await (await frontendWorker.fetch(request(), env)).text();
    expect(updatedXml).toContain('--p2</loc>');

    mode = 'offline';
    const outageXml = await (await frontendWorker.fetch(request(), env)).text();
    expect(outageXml).toContain('--p2</loc>');

    mode = 'empty';
    const emptyXml = await (await frontendWorker.fetch(request(), env)).text();
    expect(emptyXml).toContain('<loc>https://luisices.com.br/loja</loc>');
    expect(emptyXml).not.toContain('--p1</loc>');
    expect(emptyXml).not.toContain('--p2</loc>');
    mode = 'offline';
    const emptyOutageXml = await (await frontendWorker.fetch(request(), env)).text();
    expect(emptyOutageXml).toContain('<loc>https://luisices.com.br/loja</loc>');
    expect(emptyOutageXml).not.toContain('--p2</loc>');
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('isola o último sitemap de Beta e conserva o fallback Dev que respondeu pela API Beta', async () => {
    let failAll = false;
    let failDevOnly = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (failAll || (failDevOnly && url.includes('api.dev.luisices.com.br'))) {
        return new Response('offline', { status: 503 });
      }
      const name = url.includes('api.beta.luisices.com.br')
        ? (failDevOnly ? 'Produto API Beta no Dev' : 'Produto Beta')
        : 'Produto Dev';
      const id = failDevOnly ? 'dev-fallback' : 'beta-native';
      return new Response(JSON.stringify({ products: [{ id, name, status: 'active' }] }), { status: 200 });
    }));
    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', { status: 200 }));
    const request = () => new Request('https://preview.workers.dev/sitemap.xml');
    const devEnv = createSitemapEnvironment({ env: { STOREFRONT_PREVIEW_ENV: 'dev' }, assetsFetch }).env;
    const betaEnv = createSitemapEnvironment({ env: { STOREFRONT_PREVIEW_ENV: 'beta' }, assetsFetch }).env;

    const devXml = await (await frontendWorker.fetch(request(), devEnv)).text();
    expect(devXml).toContain('--dev-fallback</loc>');
    failDevOnly = false;
    const betaXml = await (await frontendWorker.fetch(request(), betaEnv)).text();
    expect(betaXml).toContain('--beta-native</loc>');

    failAll = true;
    expect(await (await frontendWorker.fetch(request(), devEnv)).text()).toContain('--dev-fallback</loc>');
    expect(await (await frontendWorker.fetch(request(), betaEnv)).text()).toContain('--beta-native</loc>');
    expect(assetsFetch).not.toHaveBeenCalled();
    expect(devEnv.SITEMAP_STORE).not.toBe(betaEnv.SITEMAP_STORE);
  });

  it('respeita HEAD no sitemap dinâmico, no último válido e no fallback estático', async () => {
    let offline = false;
    vi.stubGlobal('fetch', vi.fn(async () => offline
      ? new Response('offline', { status: 503 })
      : new Response(JSON.stringify({ products: [{ id: 'p1', name: 'Planner', status: 'active' }] }), { status: 200 })));
    const assetsFetch = vi.fn(async (request: Request) => new Response(request.method === 'HEAD' ? null : '<urlset>static</urlset>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    }));
    const env = createSitemapEnvironment({ assetsFetch }).env;
    const headRequest = () => new Request('https://luisices.com.br/sitemap.xml', { method: 'HEAD' });

    const generatedHead = await frontendWorker.fetch(headRequest(), env);
    expect(generatedHead.status).toBe(200);
    expect(await generatedHead.text()).toBe('');
    expect(generatedHead.headers.get('Cache-Control')).toBe('no-store');
    offline = true;
    const cachedHead = await frontendWorker.fetch(headRequest(), env);
    expect(cachedHead.status).toBe(200);
    expect(await cachedHead.text()).toBe('');
    expect(assetsFetch).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));
    const fallbackEnv = createSitemapEnvironment({
      env: {},
      assetsFetch,
      storage: {
        get: vi.fn(async () => undefined),
        put: vi.fn(async () => undefined),
      },
    }).env;
    const fallbackHead = await frontendWorker.fetch(headRequest(), fallbackEnv);
    expect(fallbackHead.status).toBe(200);
    expect(await fallbackHead.text()).toBe('');
    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(assetsFetch.mock.calls[0][0].method).toBe('HEAD');
  });

  it('usa o fallback estático apenas com ausência confirmada e responde 503 se o estado não puder ser lido ou gravado', async () => {
    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', { status: 200 }));
    const request = () => new Request('https://luisices.com.br/sitemap.xml');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));
    const confirmedEmptyEnv = createSitemapEnvironment({ assetsFetch }).env;
    const staticResponse = await frontendWorker.fetch(request(), confirmedEmptyEnv);
    expect(staticResponse.status).toBe(200);
    expect(staticResponse.headers.get('Cache-Control')).toBe('no-store');
    expect(await staticResponse.text()).toBe('<urlset>static</urlset>');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ products: [{ id: 'p1', name: 'Planner', status: 'active' }] }), { status: 200 })));
    const failedWriteEnv = createSitemapEnvironment({
      assetsFetch,
      storage: {
        get: vi.fn(async () => undefined),
        put: vi.fn(async () => { throw new Error('durable write failed'); }),
      },
    }).env;
    const failedWriteResponse = await frontendWorker.fetch(request(), failedWriteEnv);
    expect(failedWriteResponse.status).toBe(503);
    expect(failedWriteResponse.headers.get('Retry-After')).toBe('5');
    expect(failedWriteResponse.headers.get('Cache-Control')).toBe('no-store');
    expect(await failedWriteResponse.text()).not.toContain('--p1</loc>');

    const failedReadEnv = createSitemapEnvironment({
      assetsFetch,
      storage: {
        get: vi.fn(async () => { throw new Error('durable read failed'); }),
        put: vi.fn(),
      },
    }).env;
    const failedReadResponse = await frontendWorker.fetch(request(), failedReadEnv);
    expect(failedReadResponse.status).toBe(503);
    expect(await failedReadResponse.text()).not.toContain('<urlset>static</urlset>');
    expect(assetsFetch).toHaveBeenCalledOnce();

    const noBindingResponse = await frontendWorker.fetch(request(), { ASSETS: { fetch: assetsFetch } });
    expect(noBindingResponse.status).toBe(503);
  });

  it('mantém o LKG global válido até 24 horas exatas e trata o estado expirado como ausente', async () => {
    const now = Date.now();
    const lkgXml = '<?xml version="1.0"?><urlset><url><loc>https://luisices.com.br/loja/lkg--p1</loc></url></urlset>';
    const storage = {
      get: vi.fn(async () => ({ xml: lkgXml, storedAt: now - 24 * 60 * 60 * 1000 })),
      put: vi.fn(),
    };
    vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));
    const exactBoundaryEnv = createSitemapEnvironment({ storage }).env;
    const exactBoundaryResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      exactBoundaryEnv,
    );
    expect(exactBoundaryResponse.status).toBe(200);
    expect(await exactBoundaryResponse.text()).toBe(lkgXml);
    expect(exactBoundaryResponse.headers.get('Cache-Control')).toBe('no-store');

    storage.get.mockResolvedValue({ xml: lkgXml, storedAt: now - 24 * 60 * 60 * 1000 - 1 });
    const expiredEnv = createSitemapEnvironment({ storage }).env;
    const expiredResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      expiredEnv,
    );
    expect(expiredResponse.status).toBe(200);
    expect(await expiredResponse.text()).toContain('<urlset>static</urlset>');
  });

  it('não responde 200 até a escrita do primeiro LKG ser confirmada', async () => {
    let finishWrite: () => void = () => {};
    const writePending = new Promise<void>((resolve) => { finishWrite = resolve; });
    const storage = {
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => writePending),
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      products: [{ id: 'p1', name: 'Planner', status: 'active' }],
    }), { status: 200 })));
    const sitemapStore = new SitemapDurableObject({ storage }, {});
    let settled = false;
    const pendingResponse = sitemapStore.fetch(new Request('https://sitemap.internal/sitemap.xml'));
    void pendingResponse.then(() => { settled = true; });
    await vi.waitFor(() => expect(storage.put).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(settled).toBe(false);
    finishWrite();
    expect((await pendingResponse).status).toBe(200);
  });

  it('serializa fetch e persistência no Durable Object e rejeita excesso de fila sem escolher fallback', async () => {
    let releaseFirstFetch: (response: Response) => void = () => {};
    const firstFetch = new Promise<Response>((resolve) => { releaseFirstFetch = resolve; });
    let fetchCount = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      fetchCount += 1;
      if (fetchCount === 1) return firstFetch;
      if (fetchCount === 2) return new Response('catalog unavailable', { status: 503 });
      return new Response(JSON.stringify({ products: [{ id: `p${fetchCount}`, name: 'Produto', status: 'active' }] }), { status: 200 });
    }));
    const stored = new Map();
    const storage = {
      get: vi.fn(async (key) => stored.get(key)),
      put: vi.fn(async (key, value) => { stored.set(key, structuredClone(value)); }),
    };
    const sitemapStore = new SitemapDurableObject({ storage }, {});
    const request = () => new Request('https://sitemap.internal/sitemap.xml');
    const first = sitemapStore.fetch(request());
    await vi.waitFor(() => expect(fetchCount).toBe(1));
    const second = sitemapStore.fetch(request());
    const queuedRequests = Array.from({ length: 15 }, () => sitemapStore.fetch(request()));
    const overloaded = await sitemapStore.fetch(request());
    expect(overloaded.status).toBe(503);
    expect(overloaded.headers.get('Retry-After')).toBe('5');
    expect(fetchCount).toBe(1);

    releaseFirstFetch(new Response(JSON.stringify({ products: [{ id: 'p1', name: 'Produto', status: 'active' }] }), { status: 200 }));
    const firstResponse = await first;
    const secondResponse = await second;
    const secondXml = await secondResponse.text();
    await Promise.all(queuedRequests);
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect(secondXml).toContain('--p1</loc>');
    expect(fetchCount).toBe(17);
    expect(stored.get('dynamic-sitemap-v1').xml).toContain('--p17</loc>');
  });

  it('injeta bootstrap sanitizado de storefrontSettings, reescreve preconnect em preview e usa cache de borda 60s', async () => {
    const htmlWithPreconnect = `<!DOCTYPE html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <link rel="preconnect" href="https://api.luisices.com.br" crossorigin />
    <link rel="preconnect" href="https://cdn.luisices.com.br" crossorigin />
    <title>Luisices | Papelaria Personalizada de Afeto</title>
  </head>
  <body><div id="root"></div></body>
</html>`;
    const cacheStore = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (key: Request | string) => {
          const k = typeof key === 'string' ? key : key.url;
          const stored = cacheStore.get(k);
          return stored ? stored.clone() : undefined;
        }),
        put: vi.fn(async (key: Request | string, value: Response) => {
          const k = typeof key === 'string' ? key : key.url;
          cacheStore.set(k, value.clone());
        }),
      },
    });

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      products: [
        { id: 'paused-only', status: 'paused', imageUrl: 'https://cdn.luisices.com.br/pausado.webp' },
      ],
      storefrontSettings: {
        catalogStoreName: 'Luisices </script><script>alert(1)</script>',
        catalogBanners: [
          {
            id: 'banner-1',
            imageUrl: 'https://firebasestorage.googleapis.com/v0/b/luisices-dev/o/store%2Fcatalog-banner%2Fhero.webp?alt=media',
          },
        ],
      },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const assetsFetch = vi.fn(async () => new Response(htmlWithPreconnect, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));
    const env = { STOREFRONT_PREVIEW_ENV: 'dev', ASSETS: { fetch: assetsFetch } };
    const ctx = { waitUntil: vi.fn((promise: Promise<unknown>) => promise) };

    const res1 = await frontendWorker.fetch(new Request('https://preview.workers.dev/loja'), env, ctx);
    const html = await res1.text();

    expect(html).toContain('href="https://api.dev.luisices.com.br"');
    expect(html).toContain('href="https://cdn-dev.luisices.com.br"');
    expect(html).toContain('<script id="luisices-store-bootstrap" type="application/json" data-store-seo="true">');
    expect(html).toContain('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e');
    expect(html).toContain('https://cdn-dev.luisices.com.br/store/catalog-banner/hero.webp?alt=media');
    expect(html).not.toContain('pausado.webp');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await frontendWorker.fetch(new Request('https://preview.workers.dev/loja'), env, ctx);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
