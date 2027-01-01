/**
 * Firebase Store Product Service
 *
 * Gerencia os produtos da vitrine da lojinha pública online.
 * Armazenados na coleção 'storeProducts' isolados dos produtos internos do ateliê.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  onSnapshot,
  query,
  orderBy,
  Timestamp,
  writeBatch,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, functions } from '../lib/firebase';
import { StoreProduct, Product } from '../app/types';
import { firebaseStorageService } from './firebaseStorageService';
import { toPublicCdnUrl } from '../app/utils/cdnUtils';
import { getVercelApiUrl } from '../app/utils/betaHost';
import { executeWithGcpFallback, VercelInfraError } from './backendRoutingService';
import { secureRandomId } from '../app/utils/random';

const STORE_PRODUCTS_COLLECTION = 'storeProducts';

function stableLegacyGalleryId(url: string): string {
  let hash = 0xcbf29ce484222325n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= BigInt(url.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & mask;
  }
  return `legacy-${hash.toString(16).padStart(16, '0')}`;
}

/** Caminho gerenciado de uma URL pública (CDN próprio ou Firebase Storage); null fora dos hosts gerenciados. Espelha managedStoragePathFromUrl do core da galeria. */
function managedStoragePathFromUrl(value: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const hostname = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (hostname === 'cdn.luisices.com.br' || hostname === 'cdn-dev.luisices.com.br') {
    try { return decodeURIComponent(url.pathname.replace(/^\/+/, '')); } catch { return ''; }
  }
  if (hostname === 'firebasestorage.googleapis.com') {
    const match = url.pathname.match(/\/o\/(.+)$/);
    if (!match) return '';
    try { return decodeURIComponent(match[1]); } catch { return ''; }
  }
  return null;
}

/**
 * Identidade canônica de uma foto a partir da URL: caminho gerenciado
 * canônico DESTE produto → { assetId, storagePath }. Produto nascido só
 * com `imageUrl` (ex.: create via MCP) guarda a foto gerenciada sem
 * entry: sem esta recuperação, a normalização a transformava em
 * `legacy-<hash>` com storagePath null, o normalizeGallery do core
 * recuperava o caminho da URL e REJEITAVA a entry porque o id não era o
 * assetId (invalid-argument) — editar a galeria preservando a foto
 * original era impossível (Codex #505). URL de outro produto não
 * parseia pro productId e segue legada (o core rejeita, como hoje).
 */
function canonicalGalleryIdentityFromUrl(
  url: string,
  productId: string,
): { assetId: string; storagePath: string } | null {
  if (!productId) return null;
  const managedPath = managedStoragePathFromUrl(url);
  if (!managedPath) return null;
  const match = managedPath.match(/^store\/products\/store_product_([A-Za-z0-9_-]{1,128})_asset-([a-f0-9]{32})\.webp$/);
  if (!match || match[1] !== productId) return null;
  return { assetId: match[2], storagePath: managedPath };
}

function sameCreatePayload(existing: Record<string, any>, payload: Record<string, any>): boolean {
  return Object.entries(payload)
    .filter(([key]) => !['createdAt', 'updatedAt', 'imageUrl', 'images', 'galleryRevision'].includes(key))
    .every(([key, value]) => JSON.stringify(existing[key]) === JSON.stringify(value));
}

export interface StoreProductGalleryImage {
  id: string;
  url: string;
  storagePath: string | null;
}

export interface StoreProductGalleryCommitResult {
  success: true;
  productId: string;
  galleryRevision: number;
  catalogVersion: number;
}

/**
 * Intenção de salvamento da galeria (Núcleo A, item 15): o chamador gera
 * o operationId e congela o payload-alvo (lista `images` pretendida +
 * revisão base) quando um salvamento com galeria COMEÇA. Retries da
 * MESMA intenção reenviam exatamente este commit — o recibo do core
 * (storeProductGalleryOperations) responde sem reaplicar — em vez de
 * reler o produto e reconstruir a lista do estado atual (a reconstrução
 * relativa fazia o retry de uma remoção de capa apagar a foto seguinte).
 * Qualquer edição na galeria ou sucesso encerra a intenção: o próximo
 * salvamento prepara uma intenção nova.
 */
export interface StoreProductGallerySaveIntent {
  operationId: string;
  expectedGalleryRevision: number;
  images: StoreProductGalleryImage[];
}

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
  private pendingDeleteOperations = new Map<string, string>();
  private createPhotoDraftIds = new WeakMap<File, string>();
  private createPhotoUploadedUrls = new WeakMap<File, { productId: string; url: string }>();
  private pendingPhotoOperations = new WeakMap<File, {
    productId: string;
    assetId: string;
    operationId: string;
    uploaded?: StoreProductGalleryImage;
    commitInput?: { revision: number; images: StoreProductGalleryImage[] };
  }>();

  private getDeleteOperationId(ids: string[]): { key: string; operationId: string } {
    const normalizedIds = [...ids].sort();
    const key = `${auth.currentUser?.uid || 'anonymous'}:${JSON.stringify(normalizedIds)}`;
    const storageKey = `luisices:store-product-delete:${key}`;
    let operationId = this.pendingDeleteOperations.get(key);
    if (!operationId) {
      try { operationId = sessionStorage.getItem(storageKey) || undefined; } catch { /* private browsing may disable session storage */ }
    }
    operationId ||= secureRandomId(32);
    this.pendingDeleteOperations.set(key, operationId);
    try { sessionStorage.setItem(storageKey, operationId); } catch { /* in-memory retry remains available */ }
    return { key, operationId };
  }

  private clearDeleteOperation(key: string): void {
    this.pendingDeleteOperations.delete(key);
    try { sessionStorage.removeItem(`luisices:store-product-delete:${key}`); } catch { /* ignore unavailable session storage */ }
  }

  private mapDoc(id: string, data: Record<string, any>): StoreProduct {
    const images = this.normalizeStoredGalleryImages(data, id);
    return {
      id,
      name: data.name || '',
      price: Number(data.price ?? data.unitPrice ?? 0),
      category: data.category || 'Geral',
      description: data.description || '',
      imageUrl: toPublicCdnUrl(images[0]?.url || data.imageUrl || data.photoUrl) || undefined,
      images,
      galleryRevision: Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0 ? data.galleryRevision : 0,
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

  async getStoreProductDraft(id: string): Promise<StoreProduct | null> {
    const currentUid = auth.currentUser?.uid || null;
    if (!currentUid) throw new Error('Sessão necessária para recuperar o rascunho do produto.');
    let snapshot: DocumentSnapshot;
    try {
      snapshot = await getDoc(doc(db, STORE_PRODUCTS_COLLECTION, id));
    } catch (error) {
      // Mesma classe do createStoreProduct: pro perfil só-criação, a
      // leitura de um rascunho inexistente (ou alheio) é negada — não há
      // rascunho recuperável, e a tentativa de criação decide o resto.
      if ((error as { code?: string })?.code === 'permission-denied') return null;
      throw error;
    }
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    if (data.userId !== currentUid) throw new Error('Este rascunho não pertence à sessão atual.');
    return this.mapDoc(id, data);
  }

  async getStoreProduct(id: string): Promise<StoreProduct | null> {
    const snapshot = await getDoc(doc(db, STORE_PRODUCTS_COLLECTION, id));
    return snapshot.exists() ? this.mapDoc(id, snapshot.data()) : null;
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

  /**
   * Registra o incremento de `catalogVersion` no MESMO batch da escrita do
   * produto (Fase 1 — status em tempo real). O sinal de invalidação do
   * catálogo é consequência atômica da gravação: ou os dois pousam juntos,
   * ou nenhum dos dois pousa — nunca existe produto gravado sem versão
   * subida, nem versão subida sem o produto. O incremento usa o
   * `FieldValue.increment(1)` do Firestore (atômico e monotônico sob
   * concorrência), nunca ler-e-escrever um valor calculado pelo cliente.
   * Falha do commit se propaga para o chamador: erro de propagação
   * silencioso é defeito (spec catalog-status-realtime, D1/CA-6).
   */
  private addCatalogVersionIncrement(batch: ReturnType<typeof writeBatch>): void {
    batch.set(
      doc(db, 'storeSettings', 'public'),
      { catalogVersion: increment(1) },
      { merge: true }
    );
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

  private normalizeStoredGalleryImages(product: Record<string, any>, productId?: string): StoreProductGalleryImage[] {
    const rawImages = Array.isArray(product.images) ? product.images : [];
    const images: StoreProductGalleryImage[] = [];
    const seenUrls = new Set<string>();
    const seenIds = new Set<string>();
    for (const value of rawImages) {
      let image: StoreProductGalleryImage | null = null;
      if (typeof value === 'string') {
        // Representação de commit: a URL persistida é preservada EXATA — a
        // function compara a foto legada com a string gravada. Normalizar
        // pra CDN aqui reescreveria a capa e o commit seria rejeitado como
        // "remoção de legada" (achado #499 P2). CDN é só exibição (mapDoc).
        image = { id: stableLegacyGalleryId(value), url: value, storagePath: null };
        const canonical = productId ? canonicalGalleryIdentityFromUrl(value, productId) : null;
        if (canonical) {
          image = { id: canonical.assetId, url: value, storagePath: canonical.storagePath };
        }
      } else if (value && typeof value === 'object' && !Array.isArray(value)
        && typeof value.id === 'string' && typeof value.url === 'string'
        && (typeof value.storagePath === 'string' || value.storagePath === null)) {
        image = { id: value.id, url: value.url, storagePath: value.storagePath };
      }
      if (!image || seenIds.has(image.id) || seenUrls.has(image.url)) continue;
      try { if (new URL(image.url).protocol !== 'https:') continue; } catch { continue; }
      seenIds.add(image.id);
      seenUrls.add(image.url);
      images.push(image);
      if (images.length === 6) break;
    }
    const legacyCover = typeof product.imageUrl === 'string' ? product.imageUrl : product.photoUrl;
    const hasCanonicalObjects = rawImages.some((value: unknown) => value && typeof value === 'object' && !Array.isArray(value));
    if (!hasCanonicalObjects && typeof legacyCover === 'string') {
      const url = legacyCover;
      try {
        if (new URL(url).protocol === 'https:') {
          const existingIndex = images.findIndex((image) => image.url === url);
          let synthesizedCover: StoreProductGalleryImage | null = null;
          if (existingIndex < 0) {
            synthesizedCover = { id: stableLegacyGalleryId(url), url, storagePath: null };
            // Capa que vive só em imageUrl/photoUrl de produto nascido
            // sem galeria: se a URL é a canônica do produto, a entry
            // promovida já nasce com a identidade canônica (Codex #505).
            const canonical = productId ? canonicalGalleryIdentityFromUrl(url, productId) : null;
            if (canonical) {
              synthesizedCover = { id: canonical.assetId, url, storagePath: canonical.storagePath };
            }
          }
          const cover = images[existingIndex] || synthesizedCover!;
          if (existingIndex >= 0) images.splice(existingIndex, 1);
          images.unshift(cover);
        }
      } catch { /* invalid legacy cover is omitted */ }
    }
    return images;
  }

  async stageStoreProductGalleryPhoto(productId: string, file: File): Promise<StoreProductGalleryImage> {
    let pending = this.pendingPhotoOperations.get(file);
    if (!pending || pending.productId !== productId) {
      pending = { productId, assetId: secureRandomId(32).toLowerCase(), operationId: secureRandomId(32) };
      this.pendingPhotoOperations.set(file, pending);
    }
    if (!pending.uploaded) {
      pending.uploaded = await firebaseStorageService.uploadStoreProductGalleryPhoto(file, productId, pending.assetId);
    }
    return pending.uploaded;
  }

  async createStoreProduct(data: Partial<StoreProduct>, stableDraftId?: string): Promise<StoreProduct> {
    const payload = this.buildStoreProductPayload(data);
    const currentUid = auth.currentUser?.uid || null;
    if (stableDraftId !== undefined && !/^[A-Za-z0-9_-]{8,128}$/.test(stableDraftId)) {
      throw new Error('Identificador de rascunho inválido.');
    }
    let productRef;
    if (stableDraftId) {
      productRef = doc(db, STORE_PRODUCTS_COLLECTION, stableDraftId);
      // A checagem de existência é uma LEITURA, e a regra de leitura de um
      // perfil só-criação exige o documento e o dono (resource.data.userId):
      // pra documento inexistente — e pra produto de outro usuário — o
      // getDoc é NEGADO. Nos dois casos quem decide é a tentativa de
      // criação logo abaixo: set em documento novo é `create` (permitido
      // ao perfil); set sobre produto alheio é `update` (negado pelas
      // Rules, sem vazar nem sobrescrever). Erro que não seja
      // permission-denied continua propagando.
      let existing: DocumentSnapshot | null = null;
      try {
        existing = await getDoc(productRef);
      } catch (error) {
        if ((error as { code?: string })?.code !== 'permission-denied') throw error;
        existing = null;
      }
      if (existing?.exists()) {
        const existingData = existing.data();
        if (existingData.userId !== currentUid) throw new Error('O identificador deste rascunho já pertence a outro produto.');
        if (!sameCreatePayload(existingData, payload)) {
          throw new Error('Este rascunho já criou um produto com dados diferentes. Abra o produto existente para salvar novas alterações.');
        }
        if (!('images' in existingData) && !('galleryRevision' in existingData)) {
          // Recuperação de uma criação cuja confirmação se perdeu: o produto
          // já existe, mas foi criado por um caminho que não subiu a versão.
          // O incremento é a única escrita desta chamada e vai sozinho no
          // batch — a falha do commit agora é visível, não mais engolida.
          const batch = writeBatch(db);
          this.addCatalogVersionIncrement(batch);
          await batch.commit();
        }
        return this.mapDoc(productRef.id, existingData);
      }
      const batch = writeBatch(db);
      batch.set(productRef, payload);
      this.addCatalogVersionIncrement(batch);
      await batch.commit();
    } else {
      productRef = doc(collection(db, STORE_PRODUCTS_COLLECTION));
      const batch = writeBatch(db);
      batch.set(productRef, payload);
      this.addCatalogVersionIncrement(batch);
      await batch.commit();
    }
    return this.mapDoc(productRef.id, payload);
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

  async createStoreProductWithPhoto(data: Partial<StoreProduct>, file: File, stableDraftId?: string): Promise<StoreProduct> {
    this.validateStoreProductPayload(data, true);
    if (stableDraftId !== undefined && !/^[A-Za-z0-9_-]{8,128}$/.test(stableDraftId)) {
      throw new Error('Identificador de rascunho inválido.');
    }
    const pendingDraftId = this.createPhotoDraftIds.get(file);
    if (stableDraftId && pendingDraftId && stableDraftId !== pendingDraftId) {
      throw new Error('Este arquivo já pertence a outro rascunho de produto em andamento. Reutilize o mesmo identificador para tentar novamente.');
    }
    const allocatedId = stableDraftId || pendingDraftId || doc(collection(db, STORE_PRODUCTS_COLLECTION)).id;
    const confirmedUpload = this.createPhotoUploadedUrls.get(file);
    if (confirmedUpload && confirmedUpload.productId !== allocatedId) {
      throw new Error('A foto confirmada pertence a outro rascunho de produto. Reutilize o identificador original para tentar novamente.');
    }
    this.createPhotoDraftIds.set(file, allocatedId);
    const product = await this.createStoreProduct(data, allocatedId);
    try {
      const imageUrl = confirmedUpload?.url || await this.uploadPhoto(allocatedId, file);
      this.createPhotoUploadedUrls.set(file, { productId: allocatedId, url: imageUrl });
      const saved = await this.getStoreProduct(allocatedId);
      this.createPhotoDraftIds.delete(file);
      this.createPhotoUploadedUrls.delete(file);
      return saved ?? { ...product, imageUrl };
    } catch (error) {
      throw new Error(
        'Não foi possível confirmar o resultado da criação com foto. Repita a operação com o mesmo rascunho para evitar criar outro produto.',
        { cause: error },
      );
    }
  }

  async updateStoreProductWithPhoto(id: string, changes: Partial<StoreProduct>, file: File, galleryIntent?: StoreProductGallerySaveIntent): Promise<string> {
    this.validateStoreProductPayload(changes, false);
    const imageUrl = await firebaseStorageService.uploadStoreProductPhoto(file, id);
    try {
      await this.updateStoreProduct(id, { ...changes, imageUrl }, galleryIntent);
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

  /**
   * Prepara a intenção de salvamento da galeria para uma troca/remoção de
   * capa: lê o produto UMA vez e congela { operationId, revisão base,
   * lista-alvo }. É a ÚNICA leitura que monta a lista — retries reusam a
   * intenção devolvida (ver StoreProductGallerySaveIntent).
   */
  async prepareStoreProductGallerySaveIntent(id: string, imageUrl: string | null): Promise<StoreProductGallerySaveIntent> {
    const productSnapshot = await getDoc(doc(db, STORE_PRODUCTS_COLLECTION, id));
    if (!productSnapshot.exists()) throw new Error('Produto da vitrine não encontrado.');
    const product = productSnapshot.data();
    const currentImages = this.normalizeStoredGalleryImages(product, id);
    const normalizedCover = typeof imageUrl === 'string' ? toPublicCdnUrl(imageUrl) : null;
    // A capa pode chegar na forma CDN enquanto a foto persistida está na
    // URL crua (ou vice-versa): o casamento é pela forma CDN (chave de
    // equivalência), mas a entrada encontrada mantém a URL PERSISTIDA —
    // é ela que a function confere no commit.
    const isCover = (image: StoreProductGalleryImage) => normalizedCover !== null
      && toPublicCdnUrl(image.url) === normalizedCover;
    const images = normalizedCover
      ? [
        currentImages.find(isCover)
          || { id: `external-${secureRandomId(24)}`, url: normalizedCover, storagePath: null },
        ...currentImages.filter((image) => !isCover(image)),
      ].slice(0, 6)
      : currentImages.slice(1, 6);
    const revision = Number.isSafeInteger(product.galleryRevision) && product.galleryRevision >= 0 ? product.galleryRevision : 0;
    return { operationId: secureRandomId(32), expectedGalleryRevision: revision, images };
  }

  async updateStoreProduct(id: string, changes: Partial<StoreProduct>, galleryIntent?: StoreProductGallerySaveIntent): Promise<void> {
    this.validateStoreProductPayload(changes, false);
    const { id: _id, createdAt: _ca, imageUrl, ...rest } = changes as any;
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
    if (imageUrl === undefined && Object.keys(sanitized).length > 1) {
      const batch = writeBatch(db);
      batch.update(doc(db, STORE_PRODUCTS_COLLECTION, id), sanitized);
      this.addCatalogVersionIncrement(batch);
      await batch.commit();
    }
    if (imageUrl !== undefined) {
      // Com intenção, o commit é EXATAMENTE o payload congelado — sem
      // reler nem reconstruir (item 15). Sem intenção, a intenção é
      // preparada agora, a partir de uma única leitura.
      const intent = galleryIntent
        ?? await this.prepareStoreProductGallerySaveIntent(id, typeof imageUrl === 'string' ? imageUrl : null);
      await this.commitStoreProductGallery(id, intent.expectedGalleryRevision, intent.images, intent.operationId, sanitized);
    }
  }

  async toggleStoreProductActive(id: string, active: boolean): Promise<void> {
    const batch = writeBatch(db);
    batch.update(doc(db, STORE_PRODUCTS_COLLECTION, id), {
      active,
      status: active ? 'active' : 'hidden',
      updatedAt: Timestamp.now(),
    });
    this.addCatalogVersionIncrement(batch);
    await batch.commit();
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
      // Cada chunk carrega o próprio incremento no mesmo commit: nenhuma
      // escrita de produto pousa sem a versão subir junto, mesmo se um
      // chunk vizinho falhar depois.
      this.addCatalogVersionIncrement(b);
      await b.commit();
    });
    await Promise.all(promises);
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
      this.addCatalogVersionIncrement(batch);
      await batch.commit();
    }
  }

  async bulkDeleteStoreProducts(ids: string[]): Promise<void> {
    if (!ids || ids.length === 0) return;
    if (ids.length > 60) throw new Error('Selecione até 60 produtos por exclusão.');
    const normalizedIds = [...ids].sort();
    const { key: operationKey, operationId } = this.getDeleteOperationId(normalizedIds);
    await httpsCallable(functions, 'deleteStoreProductsWithGallery')({ productIds: normalizedIds, operationId });
    this.clearDeleteOperation(operationKey);
  }

  async deleteStoreProduct(id: string): Promise<void> {
    const { key: operationKey, operationId } = this.getDeleteOperationId([id]);
    await httpsCallable(functions, 'deleteStoreProductsWithGallery')({ productId: id, operationId });
    this.clearDeleteOperation(operationKey);
  }

  async commitStoreProductGallery(
    productId: string,
    expectedGalleryRevision: number,
    images: StoreProductGalleryImage[],
    operationId = secureRandomId(32),
    additionalProductUpdates: Partial<StoreProduct> = {},
  ): Promise<StoreProductGalleryCommitResult> {
    const callable = httpsCallable<{
      productId: string;
      expectedGalleryRevision: number;
      images: StoreProductGalleryImage[];
      operationId: string;
      additionalProductUpdates: Partial<StoreProduct>;
    }, StoreProductGalleryCommitResult>(functions, 'commitStoreProductGallery');
    const result = await callable({ productId, expectedGalleryRevision, images, operationId, additionalProductUpdates });
    return result.data;
  }

  async uploadPhoto(productId: string, file: File): Promise<string> {
    const uploaded = await this.stageStoreProductGalleryPhoto(productId, file);
    const pending = this.pendingPhotoOperations.get(file)!;
    if (!pending.commitInput) {
      const productRef = doc(db, STORE_PRODUCTS_COLLECTION, productId);
      const snapshot = await getDoc(productRef);
      if (!snapshot.exists()) throw new Error('Produto da vitrine não encontrado.');
      const data = snapshot.data();
      const legacyUrl = typeof data.imageUrl === 'string' ? data.imageUrl : undefined;
      const currentImages = this.normalizeStoredGalleryImages({ ...data, imageUrl: legacyUrl }, productId);
      const images = [uploaded, ...currentImages.filter((image) => image.url !== uploaded.url)].slice(0, 6);
      const revision = Number.isSafeInteger(data.galleryRevision) && data.galleryRevision >= 0 ? data.galleryRevision : 0;
      pending.commitInput = { revision, images };
    }
    const commitInput = pending.commitInput!;
    try {
      await this.commitStoreProductGallery(productId, commitInput.revision, commitInput.images, pending.operationId);
      const url = uploaded.url;
      this.pendingPhotoOperations.delete(file);
      return url;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'aborted' || code === 'functions/aborted') {
        pending.commitInput = undefined;
        pending.operationId = secureRandomId(32);
      }
      throw error;
    }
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
