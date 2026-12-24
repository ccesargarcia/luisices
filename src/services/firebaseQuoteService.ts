/**
 * Firebase Quote Service
 *
 * Gerencia orçamentos. Cada orçamento pode ser convertido em pedido ao ser aprovado.
 * Armazena em coleção 'quotes' com campo userId, mesmo padrão dos pedidos.
 */

import {
  collection,
  doc,
  deleteDoc,
  getDoc,
  getDocs,
  updateDoc,
  query,
  where,
  orderBy,
  Timestamp,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, auth, functions } from '../lib/firebase';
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

  // ─── Callables (Alternativa B) ─────────────────────────────────────────────
  // Create/update com matemática vivem nas Functions createQuote/updateQuote
  // (Admin SDK). Status (updateStatus) e delete continuam diretos (spec §3).

  private callableErrorCode(err: any): string {
    return String(err?.code || '').replace(/^functions\//, '');
  }

  /**
   * Traduz erros das callables de orçamentos:
   * - conflito de versão (failed-precondition com operationState 'not-applied')
   *   vira a mensagem de conflito já usada na conversão;
   * - unauthenticated vira sessão expirada (padrão do serviço de usuários);
   * - demais erros propagam a mensagem do servidor (já em pt-BR).
   */
  private translateQuoteCallableError(err: any): Error {
    const code = this.callableErrorCode(err);
    if (code === 'unauthenticated') {
      return Object.assign(new Error('Sua sessão expirou. Entre novamente.'), { code: 'unauthenticated' });
    }
    if (code === 'failed-precondition'
      && (err?.details?.operationState === 'not-applied'
        || String(err?.message || '').includes('foi alterado'))) {
      return Object.assign(
        new Error('O orçamento foi alterado. Atualize os dados e tente novamente.'),
        { code: 'failed-precondition' },
      );
    }
    if (err instanceof Error) return err;
    return new Error(err?.message || 'Falha de comunicação com o servidor de orçamentos. Tente novamente.');
  }

  private async callCreateQuote(payload: Record<string, unknown>): Promise<{ quoteId: string; quote: Record<string, any> }> {
    try {
      const callable = httpsCallable<typeof payload, { success: boolean; quoteId: string; quote: Record<string, any> }>(
        functions,
        'createQuote',
      );
      const res = await callable(payload);
      if (!res?.data?.quoteId || !res?.data?.quote) {
        throw Object.assign(new Error('Resposta de criação inválida recebida do servidor.'), { code: 'internal' });
      }
      return res.data;
    } catch (err: any) {
      throw this.translateQuoteCallableError(err);
    }
  }

  private async callUpdateQuote(payload: Record<string, unknown>): Promise<{ version: number }> {
    try {
      const callable = httpsCallable<typeof payload, { success: boolean; quoteId: string; version: number }>(
        functions,
        'updateQuote',
      );
      const res = await callable(payload);
      if (res?.data?.success !== true) {
        throw Object.assign(new Error('Não foi possível confirmar a resposta da atualização do orçamento.'), { code: 'internal' });
      }
      return res.data;
    } catch (err: any) {
      throw this.translateQuoteCallableError(err);
    }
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
      version: typeof data.version === 'number' ? data.version : undefined,
      createdAt: data.createdAt?.toDate?.()?.toISOString() ?? data.createdAt ?? new Date().toISOString(),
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
  // Via callable createQuote (spec §2.4/§4.1): o número sai da transação do
  // servidor e o retorno é o documento completo devolvido pela callable,
  // montado a partir da resposta — sem releitura do Firestore.
  async createQuote(quoteData: Partial<Quote>): Promise<Quote> {
    this.validateQuotePayload(quoteData, true);
    const userId = quoteData.userId || this.getCurrentUserId();
    const { quoteId, quote } = await this.callCreateQuote({
      quoteData: {
        userId,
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
      },
    });
    return this.mapDoc(quoteId, quote);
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
  // Campos vão pela callable updateQuote (spec §2.5/§4.1); `status` NÃO vai no
  // payload da callable — ele segue pelo caminho direto updateStatus (Q3).
  // Ordem padrão: callable primeiro, status depois do sucesso.
  // Exceção B2 (revivência de `rejected`): status editável pedido sobre quote
  // `rejected` → updateStatus PRIMEIRO, callable depois. Sem troca de status
  // (ou para status não editável) sobre quote não editável → recusa de
  // editabilidade (D1) sem nenhuma escrita.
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

    const { id: _id, userId: _uid, createdAt: _ca, quoteNumber: _qn, status: requestedStatus, ...rest } = changes as any;
    // Firestore/Callable rejeitam undefined — converte para null e garante valores positivos
    const sanitized = Object.fromEntries(
      Object.entries(rest).map(([k, v]) => {
        if (k === 'totalPrice') return [k, this.ensurePositive(v as number)];
        if (k === 'discount' && v !== null && v !== undefined) return [k, this.ensurePositive(v as number)];
        if (k === 'items' && Array.isArray(v)) return [k, this.sanitizeQuoteItems(v)];
        return [k, v === undefined ? null : v];
      })
    );
    const hasFieldChanges = Object.keys(sanitized).length > 0;
    const currentStatus = quoteData.status as QuoteStatus;
    const statusChange = requestedStatus !== undefined && requestedStatus !== currentStatus;
    const expectedVersion = quoteData.version ?? 1;

    // Espelho de assertQuoteEditable do backend (functions/ai/repositories.js).
    const linkedOrApproved = currentStatus === 'approved' || Boolean(quoteData.orderId || quoteData.convertedOrderId);
    const rejectedOrCancelled = currentStatus === 'rejected' || (currentStatus as string) === 'cancelled';
    const editableStatuses: QuoteStatus[] = ['draft', 'sent', 'expired'];

    if (linkedOrApproved || rejectedOrCancelled) {
      if (currentStatus === 'rejected' && statusChange && editableStatuses.includes(requestedStatus)) {
        // B2: revive pelo caminho direto antes de editar os campos.
        await this.updateStatus(id, requestedStatus);
        if (hasFieldChanges) {
          await this.callUpdateQuote({ quoteId: id, expectedVersion, updates: sanitized });
        }
        return;
      }
      // D1: nenhuma escrita ocorre.
      throw new Error(linkedOrApproved
        ? 'Não é possível editar um orçamento que já foi aprovado ou convertido em pedido.'
        : 'Não é possível editar um orçamento cancelado ou rejeitado.');
    }

    if (hasFieldChanges) {
      await this.callUpdateQuote({ quoteId: id, expectedVersion, updates: sanitized });
    }
    if (statusChange) {
      await this.updateStatus(id, requestedStatus);
    }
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
