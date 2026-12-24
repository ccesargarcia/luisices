import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  updateDoc: vi.fn(),
  getDoc: vi.fn(),
  deleteDoc: vi.fn(),
  createQuoteCallable: vi.fn(),
  updateQuoteCallable: vi.fn(),
}));

vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'owner-1' } },
  functions: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ name })),
  doc: vi.fn((_db: unknown, ...parts: string[]) => ({ id: parts.at(-1), path: parts.join('/') })),
  updateDoc: mocks.updateDoc,
  getDoc: mocks.getDoc,
  deleteDoc: mocks.deleteDoc,
  getDocs: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  Timestamp: { now: () => 'mock-timestamp' },
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn((_functions: unknown, name: string) =>
    name === 'createQuote' ? mocks.createQuoteCallable : mocks.updateQuoteCallable),
}));

import { firebaseQuoteService } from '../../src/services/firebaseQuoteService';

describe('Validação e transporte do serviço de orçamentos (Alternativa B)', () => {
  const storedQuote = {
    userId: 'owner-1',
    customerName: 'Cliente',
    status: 'draft',
    version: 4,
    items: [{ name: 'Produto', quantity: 1, unitPrice: 100 }],
    discount: 0,
    discountType: 'percent',
    totalPrice: 100,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDoc.mockResolvedValue({ exists: () => true, id: 'quote-1', data: () => storedQuote });
    mocks.updateQuoteCallable.mockResolvedValue({ data: { success: true, quoteId: 'quote-1', version: 5 } });
    mocks.updateDoc.mockResolvedValue(undefined);
  });

  it('bloqueia criação com total incompatível antes de qualquer escrita', async () => {
    await expect(firebaseQuoteService.createQuote({
      customerName: 'Cliente',
      items: storedQuote.items,
      totalPrice: 99,
    })).rejects.toThrow(/total informado não confere/i);

    expect(mocks.createQuoteCallable).not.toHaveBeenCalled();
  });

  it('cria pela callable e monta o retorno do documento completo, sem releitura', async () => {
    const createdDoc = {
      userId: 'owner-1',
      quoteNumber: 'ORC-0007',
      customerName: 'Cliente',
      customerPhone: '11999990000',
      customerId: null,
      items: [{ name: 'Produto', quantity: 1, unitPrice: 100 }],
      totalPrice: 100,
      discount: 0,
      discountType: 'percent',
      status: 'draft',
      deliveryDate: '2026-12-30',
      isExchange: false,
      orderId: null,
      orderNumber: null,
      version: 1,
      createdAt: '2026-12-23T10:00:00.000Z',
      updatedAt: '2026-12-23T10:00:00.000Z',
    };
    mocks.createQuoteCallable.mockResolvedValue({
      data: { success: true, quoteId: 'quote-new', quote: createdDoc },
    });

    const quote = await firebaseQuoteService.createQuote({
      customerName: 'Cliente',
      customerPhone: '11999990000',
      items: storedQuote.items,
      totalPrice: 100,
      deliveryDate: '2026-12-30',
    });

    expect(mocks.createQuoteCallable).toHaveBeenCalledWith({
      quoteData: expect.objectContaining({
        userId: 'owner-1',
        customerName: 'Cliente',
        items: [{ name: 'Produto', quantity: 1, unitPrice: 100 }],
        totalPrice: 100,
        status: 'draft',
      }),
    });
    expect(quote.id).toBe('quote-new');
    expect(quote.quoteNumber).toBe('ORC-0007');
    expect(quote.version).toBe(1);
    expect(quote.totalPrice).toBe(100);
    expect(quote.createdAt).toBe('2026-12-23T10:00:00.000Z');
    // Sem releitura: createQuote não chama getDoc em nenhum ponto do caminho.
    expect(mocks.getDoc).not.toHaveBeenCalled();
  });

  it('traduz unauthenticated da callable createQuote como sessão expirada', async () => {
    mocks.createQuoteCallable.mockRejectedValue(
      Object.assign(new Error('Unauthenticated'), { code: 'functions/unauthenticated' }),
    );
    await expect(firebaseQuoteService.createQuote({
      customerName: 'Cliente',
      items: storedQuote.items,
      totalPrice: 100,
    })).rejects.toThrow(/sessão expirou/i);
  });

  it('traduz unauthenticated da callable updateQuote como sessão expirada', async () => {
    mocks.updateQuoteCallable.mockRejectedValue(
      Object.assign(new Error('Unauthenticated'), { code: 'functions/unauthenticated' }),
    );
    await expect(firebaseQuoteService.updateQuote('quote-1', { notes: 'Revisado' }))
      .rejects.toThrow('Sua sessão expirou. Entre novamente.');

    expect(mocks.updateQuoteCallable).toHaveBeenCalled();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('bloqueia edição financeira cujo total não corresponde aos itens', async () => {
    await expect(firebaseQuoteService.updateQuote('quote-1', {
      items: [{ name: 'Produto', quantity: 2, unitPrice: 100 }],
      totalPrice: 150,
    })).rejects.toThrow(/total informado não confere/i);

    expect(mocks.updateQuoteCallable).not.toHaveBeenCalled();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('edita pela callable com expectedVersion do documento lido e itens sanitizados, sem status no payload', async () => {
    await firebaseQuoteService.updateQuote('quote-1', {
      items: [{ name: '  Produto novo  ', quantity: 2, unitPrice: 50, price: 100 } as any],
      discount: 10,
      discountType: 'percent',
      totalPrice: 90,
    });

    expect(mocks.updateQuoteCallable).toHaveBeenCalledWith({
      quoteId: 'quote-1',
      expectedVersion: 4,
      updates: {
        items: [{ name: 'Produto novo', quantity: 2, unitPrice: 50 }],
        discount: 10,
        discountType: 'percent',
        totalPrice: 90,
      },
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('usa expectedVersion 1 para quote legado sem version', async () => {
    const { version: _v, ...legacy } = storedQuote;
    mocks.getDoc.mockResolvedValue({ exists: () => true, id: 'quote-1', data: () => legacy });

    await firebaseQuoteService.updateQuote('quote-1', { notes: 'Legado' });

    expect(mocks.updateQuoteCallable).toHaveBeenCalledWith(
      expect.objectContaining({ expectedVersion: 1 }),
    );
  });

  it('traduz conflito de versão (failed-precondition/not-applied) para a mensagem de conflito', async () => {
    mocks.updateQuoteCallable.mockRejectedValue(Object.assign(
      new Error('O orçamento foi alterado. Atualize a tela e tente novamente.'),
      { code: 'functions/failed-precondition', details: { operationState: 'not-applied' } },
    ));

    await expect(firebaseQuoteService.updateQuote('quote-1', { notes: 'x' }))
      .rejects.toThrow('O orçamento foi alterado. Atualize os dados e tente novamente.');
  });

  it('ordem padrão: callable primeiro e updateStatus (direto) depois, quando o status muda', async () => {
    await firebaseQuoteService.updateQuote('quote-1', { notes: 'Revisado', status: 'sent' });

    expect(mocks.updateQuoteCallable).toHaveBeenCalledWith({
      quoteId: 'quote-1',
      expectedVersion: 4,
      updates: { notes: 'Revisado' },
    });
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'quote-1' }),
      expect.objectContaining({ status: 'sent', sentAt: 'mock-timestamp' }),
    );
    expect(mocks.updateQuoteCallable.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.updateDoc.mock.invocationCallOrder[0]);
  });

  it('troca somente de status não chama a callable', async () => {
    await firebaseQuoteService.updateQuote('quote-1', { status: 'sent' });

    expect(mocks.updateQuoteCallable).not.toHaveBeenCalled();
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'quote-1' }),
      expect.objectContaining({ status: 'sent' }),
    );
  });

  it('permite que funcionário ativo com permissão quotes.edit edite pela callable', async () => {
    mocks.getDoc.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'quotes/quote-other') {
        return {
          exists: () => true,
          id: 'quote-other',
          data: () => ({ ...storedQuote, userId: 'another-owner' }),
        };
      }
      if (ref.path === 'userProfiles/owner-1') {
        return {
          exists: () => true,
          data: () => ({
            role: 'funcionario',
            active: true,
            createdBy: 'another-owner',
            permissions: { quotes: { view: true, edit: true, delete: false } },
          }),
        };
      }
      return { exists: () => false, data: () => undefined };
    });

    await firebaseQuoteService.updateQuote('quote-other', { notes: 'Revisado pela equipe' });
    expect(mocks.updateQuoteCallable).toHaveBeenCalledWith(
      expect.objectContaining({ quoteId: 'quote-other', updates: { notes: 'Revisado pela equipe' } }),
    );
  });

  describe('F10 — revivência de rejected (B2)', () => {
    const rejectedQuote = { ...storedQuote, status: 'rejected', version: 3 };

    beforeEach(() => {
      mocks.getDoc.mockResolvedValue({ exists: () => true, id: 'quote-1', data: () => rejectedQuote });
    });

    it('(a) rejected + status draft + campos válidos: updateStatus primeiro, callable depois, save completo', async () => {
      await firebaseQuoteService.updateQuote('quote-1', { notes: 'Revivido', status: 'draft' });

      expect(mocks.updateDoc).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'quote-1' }),
        expect.objectContaining({ status: 'draft' }),
      );
      expect(mocks.updateQuoteCallable).toHaveBeenCalledWith({
        quoteId: 'quote-1',
        expectedVersion: 3,
        updates: { notes: 'Revivido' },
      });
      expect(mocks.updateDoc.mock.invocationCallOrder[0])
        .toBeLessThan(mocks.updateQuoteCallable.mock.invocationCallOrder[0]);
    });

    it('(b) rejected sem troca de status: recusa de editabilidade e nenhuma escrita', async () => {
      await expect(firebaseQuoteService.updateQuote('quote-1', { notes: 'Sem reviver' }))
        .rejects.toThrow(/não é possível editar um orçamento cancelado ou rejeitado/i);

      expect(mocks.updateDoc).not.toHaveBeenCalled();
      expect(mocks.updateQuoteCallable).not.toHaveBeenCalled();
    });

    it('(b2) rejected para status não editável (approved): recusa e nenhuma escrita', async () => {
      await expect(firebaseQuoteService.updateQuote('quote-1', { notes: 'x', status: 'approved' }))
        .rejects.toThrow(/não é possível editar/i);

      expect(mocks.updateDoc).not.toHaveBeenCalled();
      expect(mocks.updateQuoteCallable).not.toHaveBeenCalled();
    });

    it('(c) callable falha após o status aplicado: quote fica em draft com campos antigos e o retry sucede pela ordem padrão', async () => {
      mocks.updateQuoteCallable.mockRejectedValueOnce(
        Object.assign(new Error('Serviço indisponível'), { code: 'functions/unavailable' }),
      );

      await expect(firebaseQuoteService.updateQuote('quote-1', { notes: 'Revivido', status: 'draft' }))
        .rejects.toThrow(/indisponível/i);
      // O status foi aplicado (única escrita); nenhum campo foi gravado.
      expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
      expect(mocks.updateDoc).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'quote-1' }),
        expect.objectContaining({ status: 'draft' }),
      );

      // Retry do mesmo payload: o quote já está em draft, logo a ordem padrão
      // (callable, sem nova troca de status) completa o save.
      mocks.getDoc.mockResolvedValue({
        exists: () => true,
        id: 'quote-1',
        data: () => ({ ...rejectedQuote, status: 'draft' }),
      });
      await firebaseQuoteService.updateQuote('quote-1', { notes: 'Revivido', status: 'draft' });

      expect(mocks.updateQuoteCallable).toHaveBeenCalledTimes(2);
      expect(mocks.updateQuoteCallable).toHaveBeenLastCalledWith({
        quoteId: 'quote-1',
        expectedVersion: 3,
        updates: { notes: 'Revivido' },
      });
      expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    });
  });

  it('quote aprovado não é editável pelo serviço (D1) e nada é escrito', async () => {
    mocks.getDoc.mockResolvedValue({
      exists: () => true,
      id: 'quote-1',
      data: () => ({ ...storedQuote, status: 'approved' }),
    });

    await expect(firebaseQuoteService.updateQuote('quote-1', { notes: 'x' }))
      .rejects.toThrow(/já foi aprovado ou convertido/i);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.updateQuoteCallable).not.toHaveBeenCalled();
  });
});
