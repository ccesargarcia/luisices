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
    expect(html).not.toContain('pausado.webp');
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
});
