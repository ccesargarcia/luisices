import { getEdgePublicApiUrl } from './betaHost';

export interface PublicCatalogSnapshot {
  products: Array<Record<string, unknown> & { id: string }>;
  storefrontSettings?: Record<string, unknown>;
}

let publicCatalogRequest: Promise<PublicCatalogSnapshot> | null = null;

/** Reuses the public API response for catalog data and storefront presentation settings. */
export function getPublicCatalogSnapshot(): Promise<PublicCatalogSnapshot> {
  if (!publicCatalogRequest) {
    const apiRequest = import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true'
      ? Promise.reject(new Error('Catálogo de teste deve usar o Firebase Emulator.'))
      : fetch(getEdgePublicApiUrl('/api/public-catalog-products'), {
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

    publicCatalogRequest = apiRequest.catch(async (apiError) => {
      // Dev pode desligar Vercel no Worker; reaproveita o fallback GCP já mantido pelo serviço.
      const [{ firebaseCatalogOrderService }, { doc, getDoc }, { db }] = await Promise.all([
        import('../../services/firebaseCatalogOrderService'),
        import('firebase/firestore'),
        import('../../lib/firebase'),
      ]);
      const [products, settingsSnapshot] = await Promise.all([
        firebaseCatalogOrderService.getPublicCatalogProducts(),
        getDoc(doc(db, 'storeSettings', 'public')),
      ]);
      if (!settingsSnapshot.exists() && products.length === 0) throw apiError;
      return {
        products: products.map((product) => ({ ...product })),
        storefrontSettings: settingsSnapshot.exists() ? settingsSnapshot.data() : undefined,
      };
    });
  }
  return publicCatalogRequest!;
}
