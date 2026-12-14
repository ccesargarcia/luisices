/**
 * Firebase Quote Service
 *
 * Gerencia orçamentos. Cada orçamento pode ser convertido em pedido ao ser aprovado.
 * Armazena em coleção 'quotes' com campo userId, mesmo padrão dos pedidos.
 */

import {
  collection,
  doc,
  addDoc,
  deleteDoc,
  getDoc,
  getDocs,
  updateDoc,
  query,
  where,
  orderBy,
  Timestamp,
  runTransaction,
} from 'firebase/firestore';
import { db, auth } from '../lib/firebase';
import { Quote, QuoteStatus } from '../app/types';
import { calculateQuoteTotals, validateQuoteMath } from '../app/components/quotes/quoteHelpers';

const QUOTES_COLLECTION = 'quotes';

export class FirebaseQuoteService {
  private getCurrentUserId(): string {
    const user = auth.currentUser;
    if (!user) throw new Error('É necessário estar autenticado para realizar esta operação');
    return user.uid;
  }

  /**
   * Garantir que um valor monetário nunca seja negativo
   */
  private ensurePositive(value: number | undefined | null): number {
    return Math.max(0, value ?? 0);
  }

  /**
   * Validar e limpar items do orçamento
   */
  private sanitizeQuoteItems(items: any[]): any[] {
    return items.map(item => ({
      name: String(item.name).trim(),
      unitPrice: this.ensurePositive(item.unitPrice),
      quantity: item.quantity,
    }));
  }

  // ─── Número sequencial (mesmo mecanismo dos pedidos, contador separado) ─────
  private async generateQuoteNumber(userId: string): Promise<string> {
    const counterRef = doc(db, 'users', userId, 'metadata', 'quoteCounters');
    const quoteNumber = await runTransaction(db, async (transaction) => {
      const counterSnap = await transaction.get(counterRef);
      const current = counterSnap.exists() ? counterSnap.data().quoteCount || 0 : 0;
      const next = current + 1;
      transaction.set(counterRef, { quoteCount: next }, { merge: true });
      return `ORC-${String(next).padStart(4, '0')}`;
    });
    return quoteNumber;
  }

  // ─── Mapper ──────────────────────────────────────────────────────────────────
  private mapDoc(id: string, data: Record<string, any>): Quote {
    return {
      id,
      quoteNumber: data.quoteNumber,
      userId: data.userId,
      customerName: data.customerName,
      customerPhone: data.customerPhone,
      customerId: data.customerId || undefined,
      items: data.items || [],
      totalPrice: data.totalPrice ?? 0,
      discount: data.discount ?? undefined,
      discountType: data.discountType || undefined,
      paymentCondition: data.paymentCondition || undefined,
      deliveryType: data.deliveryType || undefined,
      deliveryAddress: data.deliveryAddress || undefined,
      status: data.status as QuoteStatus,
      deliveryDate: data.deliveryDate,
      validUntil: data.validUntil || undefined,
      notes: data.notes || undefined,
      tags: data.tags || undefined,
      cardColor: data.cardColor || undefined,
      isExchange: data.isExchange || false,
      exchangeNotes: data.exchangeNotes || undefined,
      orderId: data.orderId || undefined,
      orderNumber: data.orderNumber || undefined,
      createdAt: data.createdAt?.toDate?.()?.toISOString() ?? new Date().toISOString(),
      sentAt: data.sentAt?.toDate?.()?.toISOString() ?? undefined,
      approvedAt: data.approvedAt?.toDate?.()?.toISOString() ?? undefined,
      rejectedAt: data.rejectedAt?.toDate?.()?.toISOString() ?? undefined,
      expiredAt: data.expiredAt?.toDate?.()?.toISOString() ?? undefined,
      updatedAt: data.updatedAt?.toDate?.()?.toISOString() ?? undefined,
    };
  }

  /**
   * Validar integridade e regras de negócio de orçamento
   */
  private validateQuotePayload(data: Partial<Quote>, isCreate = false, validateMath = isCreate): void {
    if (isCreate || data.customerName !== undefined) {
      if (!data.customerName || typeof data.customerName !== 'string' || !data.customerName.trim()) {
        throw new Error('Nome do cliente é obrigatório.');
      }
      if (data.customerName.trim().length > 200) {
        throw new Error('Nome do cliente deve ter no máximo 200 caracteres.');
      }
    }
    if (data.totalPrice !== undefined && (typeof data.totalPrice !== 'number' || !Number.isFinite(data.totalPrice) || data.totalPrice < 0)) {
      throw new Error('Preço total não pode ser negativo.');
    }
    if (data.status !== undefined && !['draft', 'sent', 'approved', 'rejected', 'expired'].includes(data.status)) {
      throw new Error('Status do orçamento inválido.');
    }
    if (validateMath) {
      const totals = validateQuoteMath(data.items || [], data.discount ?? 0, data.discountType ?? 'percent');
      if (data.totalPrice === undefined || !Number.isFinite(data.totalPrice) || Math.abs(data.totalPrice - totals.total) >= 0.005) {
        throw new Error('O total informado não confere com os itens e o desconto.');
      }
    }
  }

  // ─── Create ──────────────────────────────────────────────────────────────────
  async createQuote(quoteData: Partial<Quote>): Promise<Quote> {
    this.validateQuotePayload(quoteData, true);
    const userId = quoteData.userId || this.getCurrentUserId();
    const quoteNumber = await this.generateQuoteNumber(userId);
    const ref = await addDoc(collection(db, QUOTES_COLLECTION), {
      userId,
      quoteNumber,
      customerName: quoteData.customerName,
      customerPhone: quoteData.customerPhone,
      customerId: quoteData.customerId || null,
      items: this.sanitizeQuoteItems(quoteData.items || []),
      totalPrice: this.ensurePositive(quoteData.totalPrice),
      discount: quoteData.discount ? this.ensurePositive(quoteData.discount) : null,
      discountType: quoteData.discountType || null,
      paymentCondition: quoteData.paymentCondition || null,
      deliveryType: quoteData.deliveryType || null,
      deliveryAddress: quoteData.deliveryAddress || null,
      status: quoteData.status || 'draft',
      deliveryDate: quoteData.deliveryDate,
      validUntil: quoteData.validUntil || null,
      notes: quoteData.notes || null,
      tags: quoteData.tags || null,
      cardColor: quoteData.cardColor || null,
      isExchange: quoteData.isExchange || false,
      exchangeNotes: quoteData.exchangeNotes || null,
      orderId: null,
      orderNumber: null,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    const snap = await getDoc(ref);
    return this.mapDoc(ref.id, snap.data()!);
  }

  private async getAccessibleQuoteUserIds(userId: string, action: 'view' | 'edit' | 'delete'): Promise<string[] | null> {
    const profileSnap = await getDoc(doc(db, 'userProfiles', userId));
    if (!profileSnap || typeof profileSnap.exists !== 'function' || !profileSnap.exists()) return [userId];
    const profile = profileSnap.data() || {};
    // Mesmo inativo, use uma lista válida; as regras Firestore negam o acesso.
    // `in: []` não é uma consulta válida no SDK.
    if (profile.active === false) return [userId];
    if (profile.role === 'admin') return null;

    const accessibleIds = [userId];
    const quotesPerm = profile.permissions?.quotes;
    const hasQuotePermission = quotesPerm === true
      || (quotesPerm && typeof quotesPerm === 'object' && quotesPerm[action] === true);
    const tenantOwnerId = profile.createdBy || profile.invitedBy;
    if (profile.role === 'funcionario' && hasQuotePermission
      && typeof tenantOwnerId === 'string' && tenantOwnerId && !accessibleIds.includes(tenantOwnerId)) {
      accessibleIds.push(tenantOwnerId);
    }
    return accessibleIds;
  }

  private async hasCrossUserQuotePermission(userId: string, action: 'view' | 'edit' | 'delete', ownerUid: string): Promise<boolean> {
    const accessibleIds = await this.getAccessibleQuoteUserIds(userId, action);
    return accessibleIds === null || Boolean(accessibleIds?.includes(ownerUid));
  }

  // ─── Read all for user ────────────────────────────────────────────────────────
  async getQuotes(): Promise<Quote[]> {
    const userId = this.getCurrentUserId();
    const accessibleIds = await this.getAccessibleQuoteUserIds(userId, 'view').catch(() => [userId]);
    const q = accessibleIds === null
      ? query(collection(db, QUOTES_COLLECTION), orderBy('createdAt', 'desc'))
      : query(
          collection(db, QUOTES_COLLECTION),
          where('userId', 'in', accessibleIds),
          orderBy('createdAt', 'desc')
        );
    const snap = await getDocs(q);
    return snap.docs.map((d) => this.mapDoc(d.id, d.data()));
  }

  // ─── Read single ─────────────────────────────────────────────────────────────
  async getQuoteById(id: string): Promise<Quote> {
    const userId = this.getCurrentUserId();
    const snap = await getDoc(doc(db, QUOTES_COLLECTION, id));
    if (!snap.exists()) throw new Error(`Orçamento ${id} não encontrado`);
    const data = snap.data();
    if (data.userId !== userId) {
      const allowed = await this.hasCrossUserQuotePermission(userId, 'view', data.userId);
      if (!allowed) {
        throw new Error('Você não tem permissão para acessar este orçamento');
      }
    }
    return this.mapDoc(snap.id, data);
  }

  // ─── Update ──────────────────────────────────────────────────────────────────
  async updateQuote(id: string, changes: Partial<Quote>): Promise<void> {
    const userId = this.getCurrentUserId();
    const quoteSnap = await getDoc(doc(db, QUOTES_COLLECTION, id));
    if (!quoteSnap.exists()) throw new Error(`Orçamento ${id} não encontrado`);
    const quoteData = quoteSnap.data();
    const merged = { ...quoteData, ...changes } as Partial<Quote>;
    const mathFields: (keyof Quote)[] = ['items', 'discount', 'discountType', 'totalPrice'];
    this.validateQuotePayload(merged, false, mathFields.some((field) => changes[field] !== undefined));
    if (quoteData.userId !== userId) {
      const allowed = await this.hasCrossUserQuotePermission(userId, 'edit', quoteData.userId);
      if (!allowed) {
        throw new Error('Você não tem permissão para editar este orçamento');
      }
    }

    const { id: _id, userId: _uid, createdAt: _ca, quoteNumber: _qn, ...rest } = changes as any;
    // Firestore rejeita undefined — converte para null e garante valores positivos
    const sanitized = Object.fromEntries(
      Object.entries(rest).map(([k, v]) => {
        if (k === 'totalPrice') return [k, this.ensurePositive(v as number)];
        if (k === 'discount' && v !== null && v !== undefined) return [k, this.ensurePositive(v as number)];
        if (k === 'items' && Array.isArray(v)) return [k, this.sanitizeQuoteItems(v)];
        return [k, v === undefined ? null : v];
      })
    );
    await updateDoc(doc(db, QUOTES_COLLECTION, id), {
      ...sanitized,
      updatedAt: Timestamp.now(),
    });
  }

  // ─── Status helpers ───────────────────────────────────────────────────────────
  async updateStatus(id: string, status: QuoteStatus): Promise<void> {
    if (!['draft', 'sent', 'approved', 'rejected', 'expired'].includes(status)) {
      throw new Error('Status de orçamento inválido.');
    }
    const timestampField: Record<string, string> = {
      sent: 'sentAt',
      approved: 'approvedAt',
      rejected: 'rejectedAt',
      expired: 'expiredAt',
    };
    const extra = timestampField[status] ? { [timestampField[status]]: Timestamp.now() } : {};
    await updateDoc(doc(db, QUOTES_COLLECTION, id), { status, updatedAt: Timestamp.now(), ...extra });
  }

  /** Mark as approved and link the generated orderId/orderNumber */
  async markApproved(id: string, orderId: string, orderNumber: string): Promise<void> {
    await updateDoc(doc(db, QUOTES_COLLECTION, id), {
      status: 'approved',
      orderId,
      orderNumber,
      approvedAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────
  async deleteQuote(id: string): Promise<void> {
    const userId = this.getCurrentUserId();
    const quoteSnap = await getDoc(doc(db, QUOTES_COLLECTION, id));
    if (!quoteSnap.exists()) throw new Error(`Orçamento ${id} não encontrado`);
    const quoteData = quoteSnap.data();
    if (quoteData.userId !== userId) {
      const allowed = await this.hasCrossUserQuotePermission(userId, 'delete', quoteData.userId);
      if (!allowed) {
        throw new Error('Você não tem permissão para excluir este orçamento');
      }
    }
    await deleteDoc(doc(db, QUOTES_COLLECTION, id));
  }
}

export const firebaseQuoteService = new FirebaseQuoteService();
