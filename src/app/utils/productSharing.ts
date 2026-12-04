import { CANONICAL_STORE_URL } from './storeSeo';
import { buildProductSlug } from './productSlug';
import { resolveStorefrontShareBaseUrl } from './betaHost';

export function buildProductStoreUrl(productId: string, productName: string): string {
  const baseUrl = resolveStorefrontShareBaseUrl(CANONICAL_STORE_URL);
  const slug = buildProductSlug(productId, productName);
  return slug ? `${baseUrl}/${slug}` : baseUrl;
}

export function buildWhatsAppProductShareUrl(productId: string, productName: string): string {
  const productUrl = buildProductStoreUrl(productId, productName);
  const message = `Olha este produto da Luisices: ${productName}\n${productUrl}`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
