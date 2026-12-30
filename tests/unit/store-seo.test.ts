import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyStoreSeoMetadata,
  buildStoreJsonLd,
  CANONICAL_STORE_URL,
  resetStoreSeoMetadata,
} from '../../src/app/utils/storeSeo';

function createMockDocument() {
  const elements: Array<{
    tagName: string;
    id: string;
    type: string;
    textContent: string;
    attrs: Record<string, string>;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    remove: () => void;
  }> = [];

  const matchesSelector = (el: (typeof elements)[number], selector: string) => {
    if (selector === 'link[rel="canonical"]') return el.tagName === 'LINK' && el.attrs.rel === 'canonical';
    const metaMatch = selector.match(/^meta\[(name|property)="([^"]+)"\](?:\[([^=]+)="([^"]+)"\])?$/);
    if (metaMatch) {
      const [, attrName, attrValue, extraAttr, extraVal] = metaMatch;
      return (
        el.tagName === 'META'
        && el.attrs[attrName] === attrValue
        && (!extraAttr || el.attrs[extraAttr] === extraVal)
      );
    }
    const attrOnlyMatch = selector.match(/^\[([^=]+)="([^"]+)"\]$/);
    if (attrOnlyMatch) {
      return el.attrs[attrOnlyMatch[1]] === attrOnlyMatch[2];
    }
    return false;
  };

  const head = {
    appendChild: (el: (typeof elements)[number]) => {
      elements.push(el);
      return el;
    },
    querySelector: (selector: string) => elements.find((el) => matchesSelector(el, selector)) || null,
    querySelectorAll: (selector: string) => elements.filter((el) => matchesSelector(el, selector)),
  };

  return {
    title: '',
    head,
    createElement: (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        textContent: '',
        attrs: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => {
          el.attrs[k] = v;
        },
        getAttribute: (k: string) => el.attrs[k] ?? null,
        remove: () => {
          const idx = elements.indexOf(el);
          if (idx >= 0) elements.splice(idx, 1);
        },
      };
      return el;
    },
    getElementById: (id: string) => elements.find((el) => el.id === id) || null,
    _elements: elements,
  };
}

describe('SEO da Loja Pública (seo-loja-indexacao)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fallback estático do sitemap contém somente a página canônica da loja', () => {
    const sitemap = readFileSync(resolve(process.cwd(), 'public/sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://luisices.com.br/loja</loc>');
    expect(sitemap).not.toContain('/catalogo');
    expect(sitemap).not.toContain('/login');
    expect(sitemap).not.toContain('/registrar');
    expect(sitemap).not.toContain('/recuperar-senha');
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

  it('buildStoreJsonLd usa imageUrl do CatalogProduct e exclui produtos pausados', () => {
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
          imageUrl: 'https://cdn.luisices.com.br/planner.webp',
          status: 'active',
          category: 'Planners',
        },
        {
          id: 'p2',
          name: 'Caderno Pausado',
          price: 50,
          imageUrl: 'https://cdn.luisices.com.br/pausado.webp',
          status: 'paused',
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
      brand: {
        '@type': 'Brand',
        name: 'Luisices Papelaria',
      },
      image: 'https://cdn.luisices.com.br/planner.webp',
      offers: {
        '@type': 'Offer',
        price: '129.90',
        priceCurrency: 'BRL',
        availability: 'https://schema.org/InStock',
        hasMerchantReturnPolicy: {
          '@type': 'MerchantReturnPolicy',
          applicableCountry: 'BR',
        },
      },
    });
    expect(jsonLd.hasOfferCatalog.itemListElement[0].item.offers.shippingDetails).toBeUndefined();
  });

  it('applyStoreSeoMetadata aplica canonical/OG/JSON-LD com imageUrl e resetStoreSeoMetadata remove todas as tags da loja', () => {
    const mockDoc = createMockDocument();
    vi.stubGlobal('document', mockDoc);

    applyStoreSeoMetadata({
      storeName: 'Luisices Ateliê',
      products: [
        {
          id: 'p1',
          name: 'Agenda 2027',
          price: 89.9,
          imageUrl: 'https://cdn.luisices.com.br/agenda.webp',
          status: 'active',
        },
      ],
    });

    expect(mockDoc.title).toBe('Luisices Ateliê | Loja Online');
    expect(mockDoc.head.querySelector('link[rel="canonical"]')?.attrs.href).toBe(CANONICAL_STORE_URL);
    expect(mockDoc.head.querySelector('meta[property="og:image"]')?.attrs.content).toBe(
      'https://cdn.luisices.com.br/agenda.webp',
    );
    expect(mockDoc.getElementById('luisices-store-jsonld')).not.toBeNull();

    resetStoreSeoMetadata();

    expect(mockDoc.title).toBe('Luisices | Papelaria Personalizada de Afeto');
    expect(mockDoc.head.querySelector('link[rel="canonical"]')).toBeNull();
    expect(mockDoc.head.querySelector('meta[property="og:title"]')).toBeNull();
    expect(mockDoc.head.querySelector('meta[property="og:description"]')).toBeNull();
    expect(mockDoc.head.querySelector('meta[property="og:url"]')).toBeNull();
    expect(mockDoc.head.querySelector('meta[property="og:image"]')).toBeNull();
    expect(mockDoc.getElementById('luisices-store-jsonld')).toBeNull();
  });

  it('applyStoreSeoMetadata e buildStoreJsonLd focam no produto individual quando activeProduct está definido', () => {
    const mockDoc = createMockDocument();
    vi.stubGlobal('document', mockDoc);

    const activeProduct = {
      id: 'OmtaiSpXqeuDc3weE4Ff',
      name: 'Chaveiro Teacher',
      description: 'Lindo chaveiro artesanal',
      price: 3.5,
      imageUrl: 'https://cdn.luisices.com.br/chaveiro.png',
      status: 'active',
    };

    applyStoreSeoMetadata({
      storeName: 'Luisices Ateliê',
      activeProduct,
      products: [activeProduct],
    });

    expect(mockDoc.title).toBe('Chaveiro Teacher | Luisices Ateliê');
    expect(mockDoc.head.querySelector('link[rel="canonical"]')?.attrs.href).toBe(
      'https://luisices.com.br/loja/chaveiro-teacher--OmtaiSpXqeuDc3weE4Ff',
    );
    const jsonLd = buildStoreJsonLd({
      storeName: 'Luisices Ateliê',
      activeProduct,
    }) as any;
    expect(jsonLd['@type']).toBe('Product');
    expect(jsonLd.name).toBe('Chaveiro Teacher');
    expect(jsonLd.url).toBe('https://luisices.com.br/loja/chaveiro-teacher--OmtaiSpXqeuDc3weE4Ff');
  });
});
