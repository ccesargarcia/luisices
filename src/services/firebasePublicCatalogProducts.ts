import { httpsCallable } from 'firebase/functions';
import { publicFunctions } from '../lib/firebasePublicFunctions';

export interface PublicCatalogCallableSnapshot {
  products: Array<Record<string, unknown> & { id: string }>;
  catalogVersion: unknown;
}

/** Fallback callable da vitrine sem importar os serviços administrativos de pedidos. */
export async function getPublicCatalogProductsWithVersion(): Promise<PublicCatalogCallableSnapshot> {
  const getProducts = httpsCallable<void, { products?: unknown; catalogVersion?: unknown }>(
    publicFunctions,
    'getPublicCatalogProducts',
  );

  try {
    const response = await getProducts();
    return {
      products: Array.isArray(response.data?.products)
        ? response.data.products as PublicCatalogCallableSnapshot['products']
        : [],
      catalogVersion: response.data?.catalogVersion,
    };
  } catch (error) {
    if (import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE_EMULATOR !== 'true') {
      const devResponse = await fetch('/api/public-catalog-products', { method: 'GET', cache: 'no-store' });
      if (devResponse.ok) {
        const data = await devResponse.json();
        return {
          products: Array.isArray(data?.products) ? data.products : [],
          catalogVersion: data?.catalogVersion,
        };
      }
    }
    throw error;
  }
}
