import { getEdgePublicApiUrl } from './betaHost';

export interface PublicCatalogSnapshot {
  products: Array<Record<string, unknown> & { id: string }>;
  storefrontSettings?: Record<string, unknown>;
}

let publicCatalogRequest: Promise<PublicCatalogSnapshot> | null = null;

/** Reuses the public API response for catalog data and storefront presentation settings. */
export function getPublicCatalogSnapshot(): Promise<PublicCatalogSnapshot> {
  if (!publicCatalogRequest) {
    publicCatalogRequest = fetch(getEdgePublicApiUrl('/api/public-catalog-products'), {
      method: 'GET',
      cache: 'no-store',
    }).then(async (response) => {
      if (!response.ok) {
        throw new Error(`Falha ao carregar a vitrine (${response.status}).`);
      }
      const data = await response.json();
      return {
        products: Array.isArray(data?.products) ? data.products : [],
        storefrontSettings: data?.storefrontSettings && typeof data.storefrontSettings === 'object'
          ? data.storefrontSettings
          : undefined,
      };
    });
  }
  return publicCatalogRequest;
}
