import { buildProductSlug } from './productSlug';

export interface StoreSeoProductInput {
  id: string;
  name: string;
  description?: string;
  price?: number;
  image?: string;
  imageUrl?: string;
  images?: string[];
  isAvailable?: boolean;
  status?: string;
  category?: string;
}

export interface StoreSeoInput {
  storeName: string;
  tagline?: string;
  logo?: string;
  banner?: string;
  instagram?: string;
  website?: string;
  products?: StoreSeoProductInput[];
  activeProduct?: StoreSeoProductInput | null;
}

export const CANONICAL_STORE_URL = 'https://luisices.com.br/loja';
const DEFAULT_APP_TITLE = 'Luisices | Papelaria Personalizada de Afeto';
const DEFAULT_APP_DESCRIPTION =
  'Papelaria personalizada de afeto Luisices. Conheça nossa loja online com cadernos, planners, agendas e presentes artesanais feitos sob encomenda.';
const JSON_LD_SCRIPT_ID = 'luisices-store-jsonld';
const STORE_SEO_ATTR = 'data-store-seo';

function upsertMetaTag(
  attrName: 'name' | 'property',
  attrValue: string,
  content: string,
  ownedByStore = false,
): void {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    if (ownedByStore) el.setAttribute(STORE_SEO_ATTR, 'true');
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string): void {
  if (typeof document === 'undefined') return;
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    link.setAttribute(STORE_SEO_ATTR, 'true');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function isValidHttpUrl(url: string | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

function resolveProductImages(product: StoreSeoProductInput): string[] {
  return [
    ...(product.imageUrl ? [product.imageUrl] : []),
    ...(product.image ? [product.image] : []),
    ...(Array.isArray(product.images) ? product.images : []),
  ].filter(isValidHttpUrl);
}

function isProductAvailableForSeo(product: StoreSeoProductInput): boolean {
  if (!product || !product.name) return false;
  if (product.isAvailable === false) return false;
  if (product.status && product.status !== 'active') return false;
  return true;
}

function buildProductSchemaItem(
  product: StoreSeoProductInput,
  storeName: string,
  productUrl: string,
): Record<string, unknown> {
  const productImages = resolveProductImages(product);
  const price = Number(product.price);
  const hasPrice = Number.isFinite(price) && price > 0;
  const available = isProductAvailableForSeo(product);

  return {
    '@type': 'Product',
    name: product.name.trim(),
    brand: {
      '@type': 'Brand',
      name: storeName,
    },
    ...(product.description?.trim() ? { description: product.description.trim().slice(0, 300) } : {}),
    ...(productImages.length > 0 ? { image: productImages[0] } : {}),
    ...(product.category?.trim() ? { category: product.category.trim() } : {}),
    url: productUrl,
    ...(hasPrice && available
      ? {
          offers: {
            '@type': 'Offer',
            price: price.toFixed(2),
            priceCurrency: 'BRL',
            availability: 'https://schema.org/InStock',
            url: productUrl,
            hasMerchantReturnPolicy: {
              '@type': 'MerchantReturnPolicy',
              applicableCountry: 'BR',
              returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
              merchantReturnDays: 7,
              returnMethod: 'https://schema.org/ReturnByMail',
              returnFees: 'https://schema.org/FreeReturn',
            },
          },
        }
      : {}),
  };
}

export function resolveStoreSeoCanonicalUrl(activeProduct?: StoreSeoProductInput | null): string {
  if (!activeProduct?.id) return CANONICAL_STORE_URL;
  const slug = buildProductSlug(activeProduct.id, activeProduct.name);
  return slug ? `${CANONICAL_STORE_URL}/${slug}` : CANONICAL_STORE_URL;
}

export function buildStoreJsonLd(input: StoreSeoInput): Record<string, unknown> {
  const storeName = input.storeName.trim() || 'Luisices Papelaria Personalizada';
  const description =
    input.tagline?.trim() ||
    'Papelaria personalizada de afeto, cadernos, planners, agendas e presentes artesanais feitos sob encomenda.';

  if (input.activeProduct?.id && input.activeProduct?.name) {
    const productUrl = resolveStoreSeoCanonicalUrl(input.activeProduct);
    return {
      '@context': 'https://schema.org',
      ...buildProductSchemaItem(input.activeProduct, storeName, productUrl),
    };
  }

  const sameAs: string[] = [];
  if (input.instagram?.trim()) {
    const cleanHandle = input.instagram.trim().replace(/^@/, '');
    if (cleanHandle) sameAs.push(`https://www.instagram.com/${cleanHandle}/`);
  }
  if (isValidHttpUrl(input.website)) {
    sameAs.push(input.website.trim());
  }

  const availableProducts = (input.products || [])
    .filter(isProductAvailableForSeo)
    .slice(0, 30);

  const itemListElement = availableProducts.map((product, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    item: buildProductSchemaItem(
      product,
      storeName,
      resolveStoreSeoCanonicalUrl(product),
    ),
  }));

  const storeImage = isValidHttpUrl(input.banner)
    ? input.banner.trim()
    : isValidHttpUrl(input.logo)
      ? input.logo.trim()
      : undefined;

  return {
    '@context': 'https://schema.org',
    '@type': 'Store',
    name: storeName,
    description,
    url: CANONICAL_STORE_URL,
    ...(storeImage ? { image: storeImage } : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
    ...(itemListElement.length > 0
      ? {
          hasOfferCatalog: {
            '@type': 'OfferCatalog',
            name: `Catálogo ${storeName}`,
            itemListElement,
          },
        }
      : {}),
  };
}

export function applyStoreSeoMetadata(input: StoreSeoInput): void {
  if (typeof document === 'undefined') return;
  const storeName = input.storeName.trim() || 'Luisices Papelaria Personalizada';
  const activeProduct = input.activeProduct;
  const canonicalUrl = resolveStoreSeoCanonicalUrl(activeProduct);
  const description =
    activeProduct?.description?.trim() ||
    input.tagline?.trim() ||
    `${storeName} — Papelaria personalizada de afeto, cadernos, planners e presentes artesanais sob encomenda.`;
  const title = activeProduct?.name?.trim()
    ? `${activeProduct.name.trim()} | ${storeName}`
    : `${storeName} | Loja Online`;

  document.title = title;
  upsertCanonicalLink(canonicalUrl);
  upsertMetaTag('name', 'description', description, false);
  upsertMetaTag('property', 'og:title', title, true);
  upsertMetaTag('property', 'og:description', description, true);
  upsertMetaTag('property', 'og:url', canonicalUrl, true);

  const availableProducts = (input.products || []).filter(isProductAvailableForSeo);
  const previewImage = [
    ...(activeProduct ? resolveProductImages(activeProduct) : []),
    input.banner,
    input.logo,
    ...availableProducts.flatMap(resolveProductImages),
  ].find(isValidHttpUrl);
  if (previewImage) {
    upsertMetaTag('property', 'og:image', previewImage, true);
  } else {
    document.head.querySelector(`meta[property="og:image"][${STORE_SEO_ATTR}="true"]`)?.remove();
  }

  let scriptEl = document.getElementById(JSON_LD_SCRIPT_ID) as HTMLScriptElement | null;
  if (!scriptEl) {
    scriptEl = document.createElement('script');
    scriptEl.id = JSON_LD_SCRIPT_ID;
    scriptEl.type = 'application/ld+json';
    document.head.appendChild(scriptEl);
  }
  scriptEl.textContent = JSON.stringify(buildStoreJsonLd(input));
}

export function resetStoreSeoMetadata(): void {
  if (typeof document === 'undefined') return;
  document.title = DEFAULT_APP_TITLE;
  upsertMetaTag('name', 'description', DEFAULT_APP_DESCRIPTION, false);
  document.head.querySelectorAll(`[${STORE_SEO_ATTR}="true"]`).forEach((el) => el.remove());
  document.getElementById(JSON_LD_SCRIPT_ID)?.remove();
}
