import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildStoreJsonLd,
  CANONICAL_STORE_URL,
} from '../../src/app/utils/storeSeo';

describe('SEO da Loja Pública (seo-loja-indexacao)', () => {
  it('sitemap.xml inclui /loja e /catalogo sem URLs de redirecionamento 301', () => {
    const sitemap = readFileSync(resolve(process.cwd(), 'public/sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://luisices.com.br/loja</loc>');
    expect(sitemap).toContain('<loc>https://luisices.com.br/catalogo</loc>');
    expect(sitemap).not.toContain('loja.luisices.com.br');
  });

  it('robots.txt libera /loja e bloqueia rotas internas e de acompanhamento', () => {
    const robots = readFileSync(resolve(process.cwd(), 'public/robots.txt'), 'utf8');
    expect(robots).toContain('Disallow: /dashboard');
    expect(robots).toContain('Disallow: /acompanhar');
    expect(robots).toContain('Disallow: /oauth/');
    expect(robots).toContain('Sitemap: https://luisices.com.br/sitemap.xml');
    expect(robots).not.toContain('Disallow: /loja');
  });

  it('buildStoreJsonLd gera schema Store com OfferCatalog em BRL apenas para itens disponíveis', () => {
    const jsonLd = buildStoreJsonLd({
      storeName: 'Luisices Papelaria',
      tagline: 'Cadernos e planners personalizados',
      logo: 'https://cdn.luisices.com.br/logo.png',
      instagram: '@luisices',
      products: [
        {
          id: 'p1',
          name: 'Planner Floral',
          description: 'Planner anual artesanal',
          price: 129.9,
          image: 'https://cdn.luisices.com.br/planner.webp',
          isAvailable: true,
          category: 'Planners',
        },
        {
          id: 'p2',
          name: 'Item Indisponível',
          price: 50,
          isAvailable: false,
        },
      ],
    }) as any;

    expect(jsonLd['@type']).toBe('Store');
    expect(jsonLd.url).toBe(CANONICAL_STORE_URL);
    expect(jsonLd.sameAs).toContain('https://www.instagram.com/luisices/');
    expect(jsonLd.hasOfferCatalog['@type']).toBe('OfferCatalog');
    expect(jsonLd.hasOfferCatalog.itemListElement).toHaveLength(1);
    expect(jsonLd.hasOfferCatalog.itemListElement[0].item).toMatchObject({
      '@type': 'Product',
      name: 'Planner Floral',
      offers: {
        '@type': 'Offer',
        price: '129.90',
        priceCurrency: 'BRL',
        availability: 'https://schema.org/InStock',
      },
    });
  });
});
