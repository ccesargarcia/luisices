/**
 * Firebase Store Product Service
 *
 * Gerencia os produtos da vitrine da lojinha pública online.
 * Armazenados na coleção 'storeProducts' isolados dos produtos internos do ateliê.
 */

import {
  collection,
  doc,
  addDoc,
  getDoc,
  deleteDoc,
  setDoc,
  getDocs,
  updateDoc,
  onSnapshot,
  query,
  orderBy,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, functions } from '../lib/firebase';
import { StoreProduct, Product } from '../app/types';
import { firebaseStorageService } from './firebaseStorageService';
import { toPublicCdnUrl } from '../app/utils/cdnUtils';
import { getVercelApiUrl } from '../app/utils/betaHost';
import { executeWithGcpFallback, VercelInfraError } from './backendRoutingService';

const STORE_PRODUCTS_COLLECTION = 'storeProducts';

export interface StoreProductAiSuggestion {
  success: boolean;
  name?: string;
  category?: string;
  description?: string;
  leadTimeDays?: number;
  badge?: string;
  suggestedTags?: string[];
}

export interface EnrichStoreProductParams {
  imageBase64?: string;
  mimeType?: string;
  imageUrl?: string;
  currentName?: string;
  currentCategory?: string;
  currentDescription?: string;
}

class FirebaseStoreProductService {
  private mapDoc(id: string, data: Record<string, any>): StoreProduct {
    return {
      id,
      name: data.name || '',
      price: Number(data.price ?? data.unitPrice ?? 0),
      category: data.category || 'Geral',
      description: data.description || '',
      imageUrl: toPublicCdnUrl(data.imageUrl || data.photoUrl) || undefined,
      leadTimeDays: data.leadTimeDays ? Number(data.leadTimeDays) : 5,
      badge: data.badge || undefined,
      isCustomizable: data.isCustomizable !== undefined ? Boolean(data.isCustomizable) : true,
      active: data.active !== undefined ? Boolean(data.active) : true,
      status: (data.status as 'active' | 'paused' | 'hidden') || (data.active === false ? 'hidden' : 'active'),
      order: data.order !== undefined ? Number(data.order) : 0,
      internalProductId: data.internalProductId || undefined,
      createdAt: data.createdAt?.toDate?.()?.toISOString() ?? new Date().toISOString(),
      updatedAt: data.updatedAt?.toDate?.()?.toISOString() ?? undefined,
    };
  }

  private ensurePositive(value: number | undefined | null): number {
    return Math.max(0, value ?? 0);
  }

  async getStoreProducts(): Promise<StoreProduct[]> {
    try {
      const q = query(
        collection(db, STORE_PRODUCTS_COLLECTION),
        orderBy('createdAt', 'desc')
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => this.mapDoc(d.id, d.data()));
    } catch {
      try {
        // Fallback sem orderBy caso index não esteja pronto
        const snap = await getDocs(collection(db, STORE_PRODUCTS_COLLECTION));
        return snap.docs
          .map((d) => this.mapDoc(d.id, d.data()))
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      } catch (fallbackErr) {
        console.warn('Erro ao obter produtos da lojinha:', fallbackErr);
        return [];
      }
    }
  }

  subscribeToStoreProducts(
    callback: (products: StoreProduct[]) => void,
    onError?: (error: any) => void
  ): () => void {
    const q = query(collection(db, STORE_PRODUCTS_COLLECTION));
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => this.mapDoc(d.id, d.data()))
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        callback(list);
      },
      (err) => {
        console.warn('Erro ao escutar produtos da lojinha:', err);
        if (onError) {
          onError(err);
        }
      }
    );
  }

  private validateStoreProductPayload(data: Partial<StoreProduct>, isCreate = false): void {
    if (isCreate || data.name !== undefined) {
      if (!data.name || typeof data.name !== 'string' || !data.name.trim()) {
        throw new Error('Nome do produto é obrigatório.');
      }
      if (data.name.trim().length > 200) {
        throw new Error('Nome do produto deve ter no máximo 200 caracteres.');
      }
    }
    if (data.price !== undefined && (typeof data.price !== 'number' || data.price < 0)) {
      throw new Error('Preço não pode ser negativo.');
    }
  }

  private async bumpCatalogVersion(): Promise<void> {
    await setDoc(
      doc(db, 'storeSettings', 'public'),
      { catalogVersion: Date.now() },
      { merge: true }
    ).catch(() => {});
  }

  private buildStoreProductPayload(data: Partial<StoreProduct>) {
    this.validateStoreProductPayload(data, true);
    const now = Timestamp.now();
    const currentUid = auth.currentUser?.uid || null;
    return {
      name: data.name!.trim(),
      price: this.ensurePositive(data.price),
      category: data.category?.trim() || 'Geral',
      description: data.description?.trim() || '',
      imageUrl: data.imageUrl || null,
      leadTimeDays: data.leadTimeDays ? Number(data.leadTimeDays) : 5,
      badge: data.badge?.trim() || null,
      isCustomizable: data.isCustomizable !== undefined ? data.isCustomizable : true,
      active: data.status ? data.status !== 'hidden' : (data.active !== undefined ? data.active : true),
      status: data.status || (data.active === false ? 'hidden' : 'active'),
      order: data.order !== undefined ? Number(data.order) : 0,
      internalProductId: data.internalProductId || null,
      userId: currentUid,
      createdAt: now,
      updatedAt: now,
    };
  }

  async createStoreProduct(data: Partial<StoreProduct>): Promise<StoreProduct> {
    const payload = this.buildStoreProductPayload(data);
    const ref = await addDoc(collection(db, STORE_PRODUCTS_COLLECTION), payload);
    await this.bumpCatalogVersion();
    return this.mapDoc(ref.id, payload);
  }

  private async createStoreProductWithAllocatedId(data: Partial<StoreProduct>, allocatedId: string): Promise<StoreProduct> {
    const payload = this.buildStoreProductPayload(data);
    const ref = doc(db, STORE_PRODUCTS_COLLECTION, allocatedId);
    await setDoc(ref, payload);

    await this.bumpCatalogVersion();
    return this.mapDoc(ref.id, payload);
  }

  private isDefinitiveWriteRejection(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && [
      'permission-denied', 'unauthenticated', 'invalid-argument', 'not-found',
      'already-exists', 'failed-precondition', 'out-of-range',
    ].includes(code);
  }

  private async cleanupRejectedPhoto(imageUrl: string): Promise<void> {
    try {
      await firebaseStorageService.deleteImage(imageUrl);
    } catch (cleanupError) {
      console.error('[StoreProduct] Não foi possível remover a foto órfã após rejeição do Firestore.', cleanupError);
    }
  }

  async createStoreProductWithPhoto(data: Partial<StoreProduct>, file: File): Promise<StoreProduct> {
    this.validateStoreProductPayload(data, true);
    const allocatedId = doc(collection(db, STORE_PRODUCTS_COLLECTION)).id;
    const imageUrl = await firebaseStorageService.uploadStoreProductPhoto(file, allocatedId);
    try {
      return await this.createStoreProductWithAllocatedId({ ...data, imageUrl }, allocatedId);
    } catch (error) {
      if (this.isDefinitiveWriteRejection(error)) {
        await this.cleanupRejectedPhoto(imageUrl);
        throw error;
      }
      throw new Error(
        'A foto foi enviada, mas não foi possível confirmar se o produto foi salvo. Verifique a lista de produtos antes de tentar novamente.',
        { cause: error },
      );
    }
  }

  async updateStoreProductWithPhoto(id: string, changes: Partial<StoreProduct>, file: File): Promise<string> {
    this.validateStoreProductPayload(changes, false);
    const imageUrl = await firebaseStorageService.uploadStoreProductPhoto(file, id);
    try {
      await this.updateStoreProduct(id, { ...changes, imageUrl });
      return imageUrl;
    } catch (error) {
      if (this.isDefinitiveWriteRejection(error)) {
        await this.cleanupRejectedPhoto(imageUrl);
        throw error;
      }
      throw new Error(
        'Não foi possível confirmar o salvamento. Verifique o produto antes de tentar novamente para conferir qual foto ficou salva.',
        { cause: error },
      );
    }
  }

  async updateStoreProduct(id: string, changes: Partial<StoreProduct>): Promise<void> {
    this.validateStoreProductPayload(changes, false);
    const { id: _id, createdAt: _ca, ...rest } = changes as any;
    const sanitized: Record<string, any> = {};
    for (const [k, v] of Object.entries(rest)) {
      if (k === 'name' && typeof v === 'string') {
        sanitized[k] = v.trim();
      } else if (k === 'price') {
        sanitized[k] = this.ensurePositive(v as number);
      } else if (v === undefined) {
        sanitized[k] = null;
      } else {
        sanitized[k] = v;
      }
    }
    sanitized.updatedAt = Timestamp.now();
    await updateDoc(doc(db, STORE_PRODUCTS_COLLECTION, id), sanitized);
    await this.bumpCatalogVersion();
  }

  async toggleStoreProductActive(id: string, active: boolean): Promise<void> {
    await updateDoc(doc(db, STORE_PRODUCTS_COLLECTION, id), {
      active,
      status: active ? 'active' : 'hidden',
      updatedAt: Timestamp.now(),
    });
    await this.bumpCatalogVersion();
  }

  
  async bulkUpdateStatus(ids: string[], status: 'active' | 'paused' | 'hidden'): Promise<void> {
    if (!ids || ids.length === 0) return;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 400) {
      chunks.push(ids.slice(i, i + 400));
    }
    const promises = chunks.map(async (chunk) => {
      const b = writeBatch(db);
      chunk.forEach((id) => {
        b.update(doc(db, STORE_PRODUCTS_COLLECTION, id), {
          status,
          active: status !== 'hidden', // backward compatibility
          updatedAt: Timestamp.now(),
        });
      });
      await b.commit();
    });
    await Promise.all(promises);
    await this.bumpCatalogVersion();
  }

  async bulkToggleActive(ids: string[], active: boolean): Promise<void> {
    if (!ids || ids.length === 0) return;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 400) {
      chunks.push(ids.slice(i, i + 400));
    }

    const now = Timestamp.now();
    for (const chunk of chunks) {
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.update(doc(db, STORE_PRODUCTS_COLLECTION, id), {
          active,
          status: active ? 'active' : 'hidden',
          updatedAt: now,
        });
      }
      await batch.commit();
    }
    await this.bumpCatalogVersion();
  }

  async bulkDeleteStoreProducts(ids: string[]): Promise<void> {
    if (!ids || ids.length === 0) return;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 400) {
      chunks.push(ids.slice(i, i + 400));
    }

    for (const chunk of chunks) {
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, STORE_PRODUCTS_COLLECTION, id));
      }
      await batch.commit();
    }
    await this.bumpCatalogVersion();
  }

  async deleteStoreProduct(id: string): Promise<void> {
    await deleteDoc(doc(db, STORE_PRODUCTS_COLLECTION, id));
    await this.bumpCatalogVersion();
  }

  async uploadPhoto(productId: string, file: File): Promise<string> {
    return this.updateStoreProductWithPhoto(productId, {}, file);
  }

  async enrichStoreProductWithAi(params: EnrichStoreProductParams): Promise<StoreProductAiSuggestion> {
    return executeWithGcpFallback(
      'aiChat',
      async () => {
        const user = auth.currentUser;
        if (!user) throw new Error('É necessário estar autenticado.');
        const idToken = await user.getIdToken();
        const response = await fetch(getVercelApiUrl('/api/ai-chat'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ action: 'enrichStoreProduct', ...params }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 413 && payload?.error?.code === 'vercel-payload-too-large') {
            throw new VercelInfraError('A solicitação excede 4 MiB no gateway. Reduza a imagem ou habilite o fallback GCP.', 413);
          }
          if (response.status >= 500) {
            throw new VercelInfraError(`Erro ao enriquecer produto com IA (${response.status}).`, response.status);
          }
          const err = new Error(payload?.error?.message || `Erro ao enriquecer produto com IA (${response.status})`);
          (err as Error & { code?: string }).code = payload?.error?.code;
          throw err;
        }
        return payload as StoreProductAiSuggestion;
      },
      async () => {
        const callable = httpsCallable<EnrichStoreProductParams, StoreProductAiSuggestion>(
          functions,
          'enrichStoreProductWithAi',
          { timeout: 120000 }
        );
        const result = await callable(params);
        return result.data;
      },
    );
  }

  async importFromInternalProduct(prod: Product): Promise<StoreProduct> {
    return this.createStoreProduct({
      name: prod.name,
      price: prod.unitPrice,
      category: prod.category || 'Geral',
      description: prod.description || 'Produto artesanal confeccionado com carinho sob encomenda.',
      imageUrl: prod.photoUrl || undefined,
      leadTimeDays: prod.leadTimeDays ?? 5,
      badge: prod.badge || undefined,
      isCustomizable: prod.isCustomizable ?? true,
      active: true,
      internalProductId: prod.id,
    });
  }
}

export const firebaseStoreProductService = new FirebaseStoreProductService();
