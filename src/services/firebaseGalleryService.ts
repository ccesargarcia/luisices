/**
 * Firebase Gallery Service
 *
 * CRUD para itens da galeria de artes
 */

import {
  collection,
  addDoc,
  updateDoc,
  getDoc,
  doc,
  getDocs,
  query,
  where,
  orderBy,
  Timestamp,
  limit,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, auth, functions } from '../lib/firebase';
import type { GalleryItem } from '../app/types';
import { firebaseStorageService } from './firebaseStorageService';
import { extractGalleryStoragePath } from './firebaseGalleryImageService';
import { getVercelApiUrl } from '../app/utils/betaHost';
import { executeWithGcpFallback, VercelInfraError } from './backendRoutingService';

const storageService = firebaseStorageService;

export interface CustomerGalleryPage {
  items: GalleryItem[];
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export class FirebaseGalleryService {
  private collectionName = 'gallery';

  private getCurrentUserId(): string {
    const user = auth.currentUser;
    if (!user) throw new Error('É necessário estar autenticado para realizar esta operação');
    return user.uid;
  }

  private async canModifyItem(
    itemUserId: string,
    currentUserId: string,
    action: 'edit' | 'delete',
  ): Promise<boolean> {
    if (itemUserId === currentUserId) return true;
    try {
      const profileSnap = await getDoc(doc(db, 'userProfiles', currentUserId));
      if (!profileSnap.exists()) return false;
      const profile = profileSnap.data();
      if (profile.role === 'admin') return true;
      const tenantOwnerId = 'createdBy' in profile ? profile.createdBy : profile.invitedBy;
      return profile.role === 'funcionario'
        && profile.active
        && tenantOwnerId === itemUserId
        && profile.permissions?.gallery?.[action] === true;
    } catch {
      return false;
    }
  }

  // ─── Read ────────────────────────────────────────────────────────────────────

  async getItems(userId: string, isAdmin: boolean = false, tenantOwnerId?: string): Promise<GalleryItem[]> {
    const q = isAdmin
      ? query(
          collection(db, this.collectionName),
          orderBy('createdAt', 'desc')
        )
      : query(
          collection(db, this.collectionName),
          where(
            'userId',
            tenantOwnerId && tenantOwnerId !== userId ? 'in' : '==',
            tenantOwnerId && tenantOwnerId !== userId ? [userId, tenantOwnerId] : userId,
          ),
          orderBy('createdAt', 'desc')
        );
    const snapshot = await getDocs(q);
    return snapshot.docs
      .filter(d => !d.data().deletedAt)
      .map(d => this.fromFirestore(d.id, d.data()));
  }

  /**
   * Buscar itens da galeria associados a um cliente específico com filtro direcionado.
   * Evita leitura completa da coleção (otimização de custo e performance).
   */
  async getItemsByCustomer(userId: string, customerId: string, limitCount: number = 50): Promise<GalleryItem[]> {
    return (await this.getCustomerPage(userId, customerId, limitCount)).items;
  }

  async getCustomerPage(
    userId: string,
    customerId: string,
    pageSize: number = 30,
    cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  ): Promise<CustomerGalleryPage> {
    if (!userId || !customerId) return { items: [], cursor: null, hasMore: false };
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new Error('O tamanho da página deve estar entre 1 e 100.');
    }
    const q = query(
      collection(db, this.collectionName),
      where('userId', '==', userId),
      where('customerId', '==', customerId),
      orderBy('createdAt', 'desc'),
      ...(cursor ? [startAfter(cursor)] : []),
      limit(pageSize),
    );
    const snapshot = await getDocs(q);
    const items = snapshot.docs.filter((d) => !d.data().deletedAt)
      .map((d) => this.fromFirestore(d.id, d.data()));
    return {
      items,
      // Avança também sobre documentos excluídos, evitando páginas repetidas.
      cursor: snapshot.docs.at(-1) || null,
      hasMore: snapshot.docs.length === pageSize,
    };
  }

  // ─── Create ───────────────────────────────────────────────────────────────────

  async createItem(
    userId: string,
    data: {
      title: string;
      description?: string;
      imageUrl: string;
      customerId?: string;
      customerName?: string;
      orderId?: string;
      orderNumber?: string;
      tags?: GalleryItem['tags'];
    }
  ): Promise<GalleryItem> {
    const now = Timestamp.now();
    const docRef = await addDoc(collection(db, this.collectionName), {
      userId,
      title: data.title,
      description: data.description ?? '',
      imageUrl: data.imageUrl,
      customerId: data.customerId ?? null,
      customerName: data.customerName ?? null,
      orderId: data.orderId ?? null,
      orderNumber: data.orderNumber ?? null,
      tags: data.tags ?? [],
      createdAt: now,
      deletedAt: null,
    });
    return {
      id: docRef.id,
      userId,
      title: data.title,
      description: data.description,
      imageUrl: data.imageUrl,
      customerId: data.customerId,
      customerName: data.customerName,
      orderId: data.orderId,
      orderNumber: data.orderNumber,
      tags: data.tags ?? [],
      createdAt: now.toDate().toISOString(),
    };
  }

  // ─── Update ───────────────────────────────────────────────────────────────────

  async updateItem(
    id: string,
    updates: Partial<Pick<GalleryItem, 'title' | 'description' | 'customerId' | 'customerName' | 'orderId' | 'orderNumber' | 'tags'>>
  ): Promise<void> {
    const userId = this.getCurrentUserId();
    const snap = await getDoc(doc(db, this.collectionName, id));
    if (!snap.exists()) throw new Error('Item da galeria não encontrado');
    if (!(await this.canModifyItem(snap.data().userId, userId, 'edit'))) {
      throw new Error('Você não tem permissão para editar este item');
    }
    await updateDoc(doc(db, this.collectionName, id), updates);
  }

  // ─── Delete (soft) ────────────────────────────────────────────────────────────

  async deleteItem(id: string): Promise<void> {
    const userId = this.getCurrentUserId();
    const snap = await getDoc(doc(db, this.collectionName, id));
    if (!snap.exists()) throw new Error('Item da galeria não encontrado');
    if (!(await this.canModifyItem(snap.data().userId, userId, 'delete'))) {
      throw new Error('Você não tem permissão para excluir este item');
    }
    await updateDoc(doc(db, this.collectionName, id), {
      deletedAt: Timestamp.now(),
    });
  }

  // ─── Upload image ─────────────────────────────────────────────────────────────

  async uploadImage(file: File, userId: string, tempId: string): Promise<string> {
    return storageService.uploadGalleryImage(file, userId, tempId);
  }

  // ─── Delete storage file ──────────────────────────────────────────────────────

  async deleteStorageFile(imageUrl: string): Promise<void> {
    try {
      await storageService.deleteImage(imageUrl);
    } catch {
      // best-effort: file might already be deleted
    }
  }

  // ─── AI Vision Enrichment ──────────────────────────────────────────────────

  async enrichItemWithAi(itemId: string): Promise<{
    success: boolean;
    aiDescription: string;
    productType?: string;
    colors?: string[];
    suggestedTags?: string[];
  }> {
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
          body: JSON.stringify({ action: 'enrichGalleryItem', itemId }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 413 && payload?.error?.code === 'vercel-payload-too-large') {
            throw new VercelInfraError('A solicitação excede 4 MiB no gateway. Reduza a imagem ou habilite o fallback GCP.', 413);
          }
          if (response.status >= 500) {
            throw new VercelInfraError(`Erro ao analisar arte com IA (${response.status}).`, response.status);
          }
          const err = new Error(payload?.error?.message || `Erro ao analisar arte com IA (${response.status})`);
          (err as Error & { code?: string }).code = payload?.error?.code;
          throw err;
        }
        return payload;
      },
      async () => {
        const callable = httpsCallable<
          { itemId: string },
          {
            success: boolean;
            aiDescription: string;
            productType?: string;
            colors?: string[];
            suggestedTags?: string[];
          }
        >(functions, 'enrichGalleryItemWithAi');

        const result = await callable({ itemId });
        return result.data;
      },
    );
  }

  // ─── Private ──────────────────────────────────────────────────────────────────

  private fromFirestore(id: string, data: Record<string, unknown>): GalleryItem {
    const ts = data.createdAt as Timestamp | null;
    const aiTs = data.aiAnalyzedAt as Timestamp | null;
    return {
      id,
      userId: data.userId as string,
      title: data.title as string,
      description: (data.description as string) || undefined,
      imageUrl: extractGalleryStoragePath((data.imagePath as string) || (data.imageUrl as string) || ''),
      customerId: (data.customerId as string) || undefined,
      customerName: (data.customerName as string) || undefined,
      orderId: (data.orderId as string) || undefined,
      orderNumber: (data.orderNumber as string) || undefined,
      tags: (data.tags as GalleryItem['tags']) ?? [],
      createdAt: ts ? ts.toDate().toISOString() : new Date().toISOString(),
      aiDescription: (data.aiDescription as string) || undefined,
      aiTags: (data.aiTags as string[]) || undefined,
      productType: (data.productType as string) || undefined,
      colors: (data.colors as string[]) || undefined,
      aiAnalyzedAt: aiTs ? (typeof (aiTs as any).toDate === 'function' ? (aiTs as any).toDate().toISOString() : String(aiTs)) : (data.aiAnalyzedAt as string) || undefined,
    };
  }
}

export const firebaseGalleryService = new FirebaseGalleryService();
