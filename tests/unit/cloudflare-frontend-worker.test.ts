import { afterEach, describe, expect, it, vi } from 'vitest';
import frontendWorker from '../../cloudflare/frontend-worker/src/index.js';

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

describe('Cloudflare Frontend Worker — Preview Open Graph (/loja e /catalogo)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('limita a espera da API de catálogo que prepara os metadados HTML', async () => {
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

    expect(timeoutSpy).toHaveBeenCalledWith(350);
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
    expect(await response.text()).toContain('href="https://cdn-dev.luisices.com.br/store/catalog-banner/beta.webp?alt=media" fetchpriority="high"');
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

  it('envia noindex para URL de produto pausado, mas preserva indexação se a API falhar', async () => {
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

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('catalog unavailable'); }));
    const unavailableResponse = await frontendWorker.fetch(
      new Request('https://luisices.com.br/loja/produto-pausado--p-paused'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(unavailableResponse.status).toBe(200);
    expect(unavailableResponse.headers.get('X-Robots-Tag')).toBeNull();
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

    const dynamicRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml', { method: 'GET' }),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(dynamicRes.status).toBe(200);
    expect(dynamicRes.headers.get('Content-Type')).toContain('application/xml');
    const firstXml = await dynamicRes.text();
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
      { ASSETS: { fetch: assetsFetch } },
    );
    const updatedXml = await updatedRes.text();
    expect(updatedXml).toContain('<loc>https://luisices.com.br/loja/novo-produto--p4</loc>');
    expect(catalogRead).toBe(2);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('error', { status: 503 })));
    const fallbackRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml', { method: 'GET' }),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain('<urlset>static</urlset>');
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });

  it('preserva o último sitemap dinâmico válido durante falha da API e isola o cache por ambiente', async () => {
    let apiUnavailable = false;
    const storedSitemaps = new Map<string, Response>();
    const cacheKeys: string[] = [];
    const edgeCache = {
      match: vi.fn(async (key: Request) => {
        cacheKeys.push(key.url);
        if (!key.url.includes('/__edge-cache/dynamic-sitemap-v1')) return undefined;
        return storedSitemaps.get(key.url)?.clone();
      }),
      put: vi.fn(async (key: Request, response: Response) => {
        if (key.url.includes('/__edge-cache/dynamic-sitemap-v1')) {
          storedSitemaps.set(key.url, response.clone());
        }
      }),
    };
    vi.stubGlobal('caches', { default: edgeCache });
    vi.stubGlobal('fetch', vi.fn(async () => apiUnavailable
      ? new Response('catalog unavailable', { status: 503 })
      : new Response(JSON.stringify({
        products: [{ id: 'p1', name: 'Planner Floral', status: 'active' }],
      }), { status: 200 })));

    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    }));

    const firstRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      { ASSETS: { fetch: assetsFetch } },
    );
    const firstXml = await firstRes.text();
    expect(firstXml).toContain('<loc>https://luisices.com.br/loja/planner-floral--p1</loc>');

    apiUnavailable = true;
    const outageRes = await frontendWorker.fetch(
      new Request('https://luisices.com.br/sitemap.xml'),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(await outageRes.text()).toContain('<loc>https://luisices.com.br/loja/planner-floral--p1</loc>');
    expect(assetsFetch).not.toHaveBeenCalled();

    const previewRes = await frontendWorker.fetch(
      new Request('https://preview.workers.dev/sitemap.xml'),
      { STOREFRONT_PREVIEW_ENV: 'dev', ASSETS: { fetch: assetsFetch } },
    );
    expect(await previewRes.text()).toBe('<urlset>static</urlset>');
    const sitemapKeys = cacheKeys.filter((key) => key.includes('/__edge-cache/dynamic-sitemap-v1'));
    expect(sitemapKeys.some((key) => key.includes(encodeURIComponent('https://api.luisices.com.br/api/public-catalog-products')))).toBe(true);
    expect(sitemapKeys.some((key) => key.includes(encodeURIComponent('https://api.dev.luisices.com.br/api/public-catalog-products')))).toBe(true);
    expect(sitemapKeys).toHaveLength(2);
  });

  it('atualiza o último sitemap ao receber produtos novos ou um catálogo vazio', async () => {
    const storedSitemaps = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (key: Request) => storedSitemaps.get(key.url)?.clone()),
        put: vi.fn(async (key: Request, response: Response) => {
          if (key.url.includes('/__edge-cache/dynamic-sitemap-v1')) {
            storedSitemaps.set(key.url, response.clone());
          }
        }),
      },
    });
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
    const env = { ASSETS: { fetch: assetsFetch } };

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
    const storedSitemaps = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (key: Request) => storedSitemaps.get(key.url)?.clone()),
        put: vi.fn(async (key: Request, response: Response) => {
          if (key.url.includes('/__edge-cache/dynamic-sitemap-v1')) {
            storedSitemaps.set(key.url, response.clone());
          }
        }),
      },
    });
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
    const devEnv = { STOREFRONT_PREVIEW_ENV: 'dev', ASSETS: { fetch: assetsFetch } };
    const betaEnv = { STOREFRONT_PREVIEW_ENV: 'beta', ASSETS: { fetch: assetsFetch } };

    const devXml = await (await frontendWorker.fetch(request(), devEnv)).text();
    expect(devXml).toContain('--dev-fallback</loc>');
    failDevOnly = false;
    const betaXml = await (await frontendWorker.fetch(request(), betaEnv)).text();
    expect(betaXml).toContain('--beta-native</loc>');

    failAll = true;
    expect(await (await frontendWorker.fetch(request(), devEnv)).text()).toContain('--dev-fallback</loc>');
    expect(await (await frontendWorker.fetch(request(), betaEnv)).text()).toContain('--beta-native</loc>');
    expect(assetsFetch).not.toHaveBeenCalled();
    const keys = [...storedSitemaps.keys()];
    expect(keys.some((key) => key.includes(encodeURIComponent('https://api.dev.luisices.com.br/api/public-catalog-products')))).toBe(true);
    expect(keys.some((key) => key.includes(encodeURIComponent('https://api.beta.luisices.com.br/api/public-catalog-products')))).toBe(true);
  });

  it('respeita HEAD no sitemap dinâmico, no último válido e no fallback estático', async () => {
    const storedSitemaps = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (key: Request) => storedSitemaps.get(key.url)?.clone()),
        put: vi.fn(async (key: Request, response: Response) => {
          if (key.url.includes('/__edge-cache/dynamic-sitemap-v1')) {
            storedSitemaps.set(key.url, response.clone());
          }
        }),
      },
    });
    let offline = false;
    vi.stubGlobal('fetch', vi.fn(async () => offline
      ? new Response('offline', { status: 503 })
      : new Response(JSON.stringify({ products: [{ id: 'p1', name: 'Planner', status: 'active' }] }), { status: 200 })));
    const assetsFetch = vi.fn(async (request: Request) => new Response(request.method === 'HEAD' ? null : '<urlset>static</urlset>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    }));
    const env = { ASSETS: { fetch: assetsFetch } };
    const headRequest = () => new Request('https://luisices.com.br/sitemap.xml', { method: 'HEAD' });

    const generatedHead = await frontendWorker.fetch(headRequest(), env);
    expect(generatedHead.status).toBe(200);
    expect(await generatedHead.text()).toBe('');
    expect(generatedHead.headers.get('Cache-Control')).toBe('public, max-age=60');
    offline = true;
    const cachedHead = await frontendWorker.fetch(headRequest(), env);
    expect(cachedHead.status).toBe(200);
    expect(await cachedHead.text()).toBe('');
    expect(assetsFetch).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));
    vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined) } });
    const fallbackHead = await frontendWorker.fetch(headRequest(), env);
    expect(fallbackHead.status).toBe(200);
    expect(await fallbackHead.text()).toBe('');
    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(assetsFetch.mock.calls[0][0].method).toBe('HEAD');
  });

  it('usa o fallback mínimo se o cache falhar, não existir ou não aceitar gravação', async () => {
    const assetsFetch = vi.fn(async () => new Response('<urlset>static</urlset>', { status: 200 }));
    const env = { ASSETS: { fetch: assetsFetch } };
    const request = () => new Request('https://luisices.com.br/sitemap.xml');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));
    vi.stubGlobal('caches', { default: { match: vi.fn(async () => { throw new Error('cache read failed'); }) } });
    expect(await (await frontendWorker.fetch(request(), env)).text()).toBe('<urlset>static</urlset>');

    vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined) } });
    expect(await (await frontendWorker.fetch(request(), env)).text()).toBe('<urlset>static</urlset>');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ products: [{ id: 'p1', name: 'Planner', status: 'active' }] }), { status: 200 })));
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async () => undefined),
        put: vi.fn(async () => { throw new Error('cache write failed'); }),
      },
    });
    expect(await (await frontendWorker.fetch(request(), env)).text()).toContain('--p1</loc>');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));
    expect(await (await frontendWorker.fetch(request(), env)).text()).toBe('<urlset>static</urlset>');
    expect(assetsFetch).toHaveBeenCalledTimes(3);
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
