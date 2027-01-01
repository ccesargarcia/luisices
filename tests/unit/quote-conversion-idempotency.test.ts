import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockOrderGet = vi.fn();
const mockQuoteGet = vi.fn();
const mockCounterGet = vi.fn();
const mockTransactionUpdate = vi.fn();
const mockTransactionSet = vi.fn();

vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'user-1', email: 'owner@example.com' } },
  functions: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, coll) => ({ coll })),
  doc: vi.fn((_db, ...parts: string[]) => ({
    path: parts.join('/'),
    id: parts[parts.length - 1],
    coll: parts[0],
  })),
  getDocs: vi.fn(),
  getDoc: vi.fn((ref: any) => {
    return Promise.resolve({
      exists: () => true,
      id: ref.id || 'order-123',
      data: () => ({
        userId: 'user-1',
        orderNumber: '#2026-0001',
        status: 'pending',
        price: 100,
        createdAt: { toDate: () => new Date('2026-01-01') },
      }),
    });
  }),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  Timestamp: {
    now: () => ({ toDate: () => new Date('2026-01-01') }),
    fromDate: (d: Date) => ({ toDate: () => d }),
  },
  runTransaction: vi.fn(async (_db, fn) => {
    const fakeTransaction = {
      get: vi.fn(async (ref: any) => {
        if (ref.coll === 'quotes' || ref.path?.startsWith('quotes/')) return mockQuoteGet();
        if (ref.coll === 'orders' || ref.path?.startsWith('orders/')) return mockOrderGet();
        if (ref.id === 'counters' || ref.path?.includes('counters')) return mockCounterGet();
        return { exists: () => false, data: () => ({}) };
      }),
      update: mockTransactionUpdate,
      set: mockTransactionSet,
    };
    return fn(fakeTransaction);
  }),
}));

import { firebaseOrderService } from '../../src/services/firebaseOrderService';

describe('Etapa 5: Aprovação Idempotente de Orçamentos (Achado 8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('converte orçamento em pedido e venda de forma atômica, sem escrever o vínculo no quote', async () => {
    mockQuoteGet.mockReturnValue({
      exists: () => true,
      data: () => ({
        userId: 'user-1',
        quoteNumber: 'ORC-0001',
        status: 'sent',
        totalPrice: 250,
      }),
    });
    mockCounterGet.mockReturnValue({
      exists: () => true,
      data: () => ({ orderCounter: 10 }),
    });

    const order = await firebaseOrderService.createOrder(
      { customerName: 'Cliente Teste', price: 250 },
      undefined,
      'quote-123'
    );

    expect(order).toBeDefined();

    // Contador atualizado
    expect(mockTransactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'counters' }),
      { orderCounter: 11 },
      { merge: true }
    );

    // Pedido e venda gravados na mesma transação (atomicidade do pedido)
      expect(mockTransactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ coll: 'orders' }),
        expect.objectContaining({ orderNumber: `#${new Date().getFullYear()}-0011` })
    );
    expect(mockTransactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ coll: 'salesLedger' }),
      expect.anything()
    );

    // Contrato novo (Q7 removido — SPEC-ALT-B, errata R3/Q7): o serviço NÃO
    // escreve no quote diretamente. Nenhuma chamada de update/set da
    // transação pode ter como alvo a coleção 'quotes'.
    const writesToQuotes = [
      ...mockTransactionUpdate.mock.calls,
      ...mockTransactionSet.mock.calls,
    ].filter(([ref]: any[]) => ref?.coll === 'quotes' || ref?.path?.startsWith('quotes/'));
    expect(writesToQuotes).toEqual([]);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();

    // O vínculo do quote (status 'approved' + convertedOrderId/orderNumber)
    // é responsabilidade exclusiva do backend (Q12): a callable createOrder
    // grava o vínculo via Admin SDK dentro da transação do pedido. A prova
    // desse vínculo vive na integração, não neste unitário:
    // tests/integration/create-order-function.test.ts — casos 'converte
    // orçamento de forma idempotente e atômica' (grava convertedOrderId e
    // repete sem duplicar), it.each([11, 20]) 'converte orçamento com %i
    // itens via createOrder' (grava convertedOrderId) e 'revalida os dados
    // projetados do orçamento antes de criar o pedido' (rejeição mantém o
    // quote em 'sent', sem vínculo e sem pedido).
  });

  it('retorna o pedido existente sem duplicar caso o orçamento já tenha sido convertido', async () => {
    // Orçamento já possui convertedOrderId de uma aprovação anterior / retry
    mockQuoteGet.mockReturnValue({
      exists: () => true,
      data: () => ({
        userId: 'user-1',
        quoteNumber: 'ORC-0001',
        status: 'approved',
        convertedOrderId: 'existing-order-456',
        convertedOrderNumber: '#2026-0005',
      }),
    });

    const order = await firebaseOrderService.createOrder(
      { customerName: 'Cliente Teste', price: 250 },
      undefined,
      'quote-123'
    );

    expect(order).toBeDefined();
    // NÃO deve gerar novas gravações no banco
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it('rejeita aprovação se o orçamento estiver expirado', async () => {
    const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    mockQuoteGet.mockReturnValue({
      exists: () => true,
      data: () => ({
        userId: 'user-1',
        quoteNumber: 'ORC-0001',
        status: 'sent',
        validUntil: pastDate,
      }),
    });

    await expect(
      firebaseOrderService.createOrder(
        { customerName: 'Cliente Teste', price: 250 },
        undefined,
        'quote-expired'
      )
    ).rejects.toThrow('Este orçamento expirou');

    expect(mockTransactionSet).not.toHaveBeenCalled();
  });

  it('rejeita aprovação se o orçamento não estiver em rascunho ou enviado (ex: rejeitado)', async () => {
    mockQuoteGet.mockReturnValue({
      exists: () => true,
      data: () => ({
        userId: 'user-1',
        quoteNumber: 'ORC-0001',
        status: 'rejected',
      }),
    });

    await expect(
      firebaseOrderService.createOrder(
        { customerName: 'Cliente Teste', price: 250 },
        undefined,
        'quote-rejected'
      )
    ).rejects.toThrow('Apenas orçamentos em rascunho ou enviados');

    expect(mockTransactionSet).not.toHaveBeenCalled();
  });

  it('não sobrescreve o pedido nem incrementa contador se o ID do pedido já existir no fallback', async () => {
    mockOrderGet.mockReturnValue({
      exists: () => true,
      data: () => ({
        id: 'order-already-exists',
        orderNumber: '#2026-0001',
        customerName: 'Cliente Existente',
      }),
    });

    const order = await firebaseOrderService.createOrder(
      { customerName: 'Tentativa de Sobrescrita', price: 999 },
      undefined,
      undefined,
      'order-already-exists'
    );

    expect(order).toBeDefined();
    // NÃO deve incrementar contador nem sobrescrever
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });
});
