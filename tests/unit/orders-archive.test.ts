import { describe, it, expect, vi, beforeEach } from 'vitest';
import { firebaseOrderService } from '../../src/services/firebaseOrderService';
import { Order, canAccessArchivedOrders, ADMIN_PERMISSIONS, DEFAULT_USER_PERMISSIONS, EMPLOYEE_PERMISSIONS, Permission } from '../../src/app/types';

const mockGetDoc = vi.fn();
const mockAddDoc = vi.fn();
const mockRunTransaction = vi.fn();
const mockTransactionUpdate = vi.fn();
const mockTransactionSet = vi.fn();
const mockRecordOrderSale = vi.fn();

vi.mock('../../src/lib/firebase', () => ({
  db: { id: 'mock-db' },
  auth: { currentUser: { uid: 'user-archive-123' } },
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ name })),
  doc: vi.fn((_db, coll, id) => ({ coll, id })),
  addDoc: (...args: any[]) => mockAddDoc(...args),
  query: vi.fn((coll, ...clauses) => ({ coll, clauses })),
  where: vi.fn((field, op, val) => ({ field, op, val })),
  orderBy: vi.fn((field, dir) => ({ field, dir })),
  Timestamp: {
    now: () => ({ toDate: () => new Date(), toISOString: () => '2026-10-06T02:00:00.000Z' }),
  },
  getDoc: (...args: any[]) => mockGetDoc(...args),
  runTransaction: (db: any, fn: any) => mockRunTransaction(db, fn),
}));

vi.mock('../../src/services/firebaseLedgerService', () => ({
  firebaseLedgerService: {
    mapOrderToSaleRecord: vi.fn(() => ({})),
    recordOrderSale: (...args: any[]) => mockRecordOrderSale(...args),
    markOrderDeletedFromOrders: vi.fn(),
  },
}));

describe('Área de Arquivamento e Ciclo de Vida de Pedidos Concluídos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        userId: 'user-archive-123',
        status: 'completed',
        payment: { status: 'paid' },
        version: 1,
      }),
    });
    mockRunTransaction.mockImplementation(async (_db: any, callback: any) => callback({
      get: (...args: any[]) => mockGetDoc(...args),
      update: (...args: any[]) => mockTransactionUpdate(...args),
      set: (...args: any[]) => mockTransactionSet(...args),
    }));
    mockAddDoc.mockResolvedValue({ id: 'order-duplicated' });
    mockRecordOrderSale.mockResolvedValue(undefined);
  });

  describe('Métodos de Serviço para Arquivamento', () => {
    it('archiveOrder deve gravar isArchived=true, timestamp e userId', async () => {
      await firebaseOrderService.archiveOrder('order-456');

      expect(mockGetDoc).toHaveBeenCalled();
      expect(mockTransactionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ coll: 'orders', id: 'order-456' }),
        expect.objectContaining({
          isArchived: true,
          archivedBy: 'user-archive-123',
          version: 2,
        })
      );
    });

    it('unarchiveOrder deve gravar isArchived=false e limpar campos de arquivamento', async () => {
      await firebaseOrderService.unarchiveOrder('order-456');

      expect(mockGetDoc).toHaveBeenCalled();
      expect(mockTransactionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ coll: 'orders', id: 'order-456' }),
        expect.objectContaining({
          isArchived: false,
          archivedAt: null,
          archivedBy: null,
          version: 2,
        })
      );
    });

    it('archiveOrdersBulk deve incrementar a versão de cada pedido em transação', async () => {
      const ids = ['order-1', 'order-2', 'order-3'];
      await firebaseOrderService.archiveOrdersBulk(ids);

      expect(mockTransactionUpdate).toHaveBeenCalledTimes(3);
      expect(mockRunTransaction).toHaveBeenCalledTimes(1);
      expect(mockTransactionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'order-1' }),
        expect.objectContaining({ isArchived: true, archivedBy: 'user-archive-123', version: 2 })
      );
    });

    it('unarchiveOrdersBulk deve incrementar a versão ao restaurar pedidos em transação', async () => {
      const ids = ['order-1', 'order-2'];
      await firebaseOrderService.unarchiveOrdersBulk(ids);

      expect(mockTransactionUpdate).toHaveBeenCalledTimes(2);
      expect(mockRunTransaction).toHaveBeenCalledTimes(1);
      expect(mockTransactionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'order-1' }),
        expect.objectContaining({ isArchived: false, archivedAt: null, archivedBy: null, version: 2 })
      );
    });

    it('recusa arquivar pedido concluído quando pagamento não está quitado', async () => {
      mockGetDoc.mockResolvedValue({
        exists: () => true,
        data: () => ({ userId: 'user-archive-123', status: 'completed', payment: { status: 'pending' }, version: 1 }),
      });

      await expect(firebaseOrderService.archiveOrder('unpaid-completed'))
        .rejects.toThrow('Apenas pedidos concluídos e pagos podem ser arquivados.');
      expect(mockTransactionUpdate).not.toHaveBeenCalled();
    });

    it('normaliza pedido legado sem versão para a próxima versão 2', async () => {
      mockGetDoc.mockResolvedValue({
        exists: () => true,
        data: () => ({ userId: 'user-archive-123', status: 'completed', payment: { status: 'paid' } }),
      });

      await firebaseOrderService.archiveOrder('legacy-order');

      expect(mockTransactionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ coll: 'orders', id: 'legacy-order' }),
        expect.objectContaining({ version: 2, isArchived: true })
      );
    });

    it('recusa editar um pedido com versão fracionária inválida', async () => {
      mockGetDoc.mockResolvedValue({
        exists: () => true,
        data: () => ({ userId: 'user-archive-123', status: 'completed', payment: { status: 'paid' }, version: 1.5 }),
      });

      await expect(firebaseOrderService.archiveOrder('invalid-version-order'))
        .rejects.toThrow('versão inválida');
      expect(mockTransactionUpdate).not.toHaveBeenCalled();
    });

    it('cria pedidos duplicados começando na versão 1', async () => {
      const sourceOrder = {
        userId: 'user-archive-123',
        orderNumber: '#2026-0001',
        customerName: 'Cliente origem',
        customerPhone: '11999999999',
        productName: 'Produto origem',
        quantity: 1,
        price: 100,
        status: 'completed',
        deliveryDate: '2026-11-20',
      };
      const sourceSnapshot = { id: 'source-order', exists: () => true, data: () => sourceOrder };
      const counterSnapshot = { exists: () => false, data: () => undefined };
      const duplicateSnapshot = {
        id: 'order-duplicated',
        exists: () => true,
        data: () => ({ ...sourceOrder, version: 1, status: 'pending' }),
      };
      mockGetDoc
        .mockResolvedValueOnce(sourceSnapshot)
        .mockResolvedValueOnce(counterSnapshot)
        .mockResolvedValueOnce(duplicateSnapshot);

      await firebaseOrderService.duplicateOrder('source-order');

      const savedDoc = mockAddDoc.mock.calls[0]?.[1] || mockTransactionSet.mock.calls.find(call => call[1]?.orderNumber)?.[1];
      expect(savedDoc).toMatchObject({ version: 1, status: 'pending' });
    });
  });

  describe('Filtros e Lógica de Consulta de Pedidos Arquivados', () => {
    const sampleOrders: Order[] = [
      {
        id: 'ord-1',
        orderNumber: '#2026-0001',
        customerName: 'Maria Silva',
        customerPhone: '11999990001',
        productName: 'Topo de Bolo Floral Luxo',
        quantity: 1,
        price: 85,
        status: 'completed',
        isArchived: true,
        archivedAt: '2026-10-01T10:00:00.000Z',
        deliveryDate: '2026-10-01',
        createdAt: '2026-09-28T14:00:00.000Z',
        userId: 'user-archive-123',
        payment: {
          status: 'paid',
          method: 'pix',
          totalAmount: 85,
          paidAmount: 85,
          remainingAmount: 0,
          paymentDate: '2026-10-01',
          notes: null,
          history: null,
        },
      },
      {
        id: 'ord-2',
        orderNumber: '#2026-0002',
        customerName: 'João Santos',
        customerPhone: '11999990002',
        productName: 'Caixa Shaker Safari',
        quantity: 2,
        price: 120,
        status: 'completed',
        isArchived: true,
        archivedAt: '2026-10-05T16:00:00.000Z',
        deliveryDate: '2026-10-05',
        createdAt: '2026-10-02T10:00:00.000Z',
        userId: 'user-archive-123',
        payment: {
          status: 'pending',
          method: null,
          totalAmount: 120,
          paidAmount: 0,
          remainingAmount: 120,
          paymentDate: null,
          notes: null,
          history: null,
        },
      },
      {
        id: 'ord-3',
        orderNumber: '#2026-0003',
        customerName: 'Ana Clara',
        customerPhone: '11999990003',
        productName: 'Lembrancinhas Batizado',
        quantity: 10,
        price: 250,
        status: 'in-progress',
        isArchived: false,
        deliveryDate: '2026-10-10',
        createdAt: '2026-10-04T08:00:00.000Z',
        userId: 'user-archive-123',
      },
    ];

    it('deve segregar pedidos ativos de pedidos arquivados para não poluir o painel', () => {
      const activeOrders = sampleOrders.filter((o) => !o.isArchived);
      const archivedOrders = sampleOrders.filter((o) => Boolean(o.isArchived));

      expect(activeOrders).toHaveLength(1);
      expect(activeOrders[0].id).toBe('ord-3');

      expect(archivedOrders).toHaveLength(2);
      expect(archivedOrders.map((o) => o.id)).toEqual(['ord-1', 'ord-2']);
    });

    it('deve filtrar pedidos arquivados por busca de texto (cliente, produto, número)', () => {
      const archived = sampleOrders.filter((o) => Boolean(o.isArchived));

      // Busca por nome do cliente
      const byCustomer = archived.filter((o) => o.customerName.toLowerCase().includes('maria'));
      expect(byCustomer).toHaveLength(1);
      expect(byCustomer[0].orderNumber).toBe('#2026-0001');

      // Busca por produto
      const byProduct = archived.filter((o) => o.productName.toLowerCase().includes('safari'));
      expect(byProduct).toHaveLength(1);
      expect(byProduct[0].orderNumber).toBe('#2026-0002');

      // Busca por número de pedido
      const byNumber = archived.filter((o) => o.orderNumber?.includes('2026-0001'));
      expect(byNumber).toHaveLength(1);
    });

    it('deve filtrar pedidos arquivados por intervalo de data', () => {
      const archived = sampleOrders.filter((o) => Boolean(o.isArchived));

      // Filtro entre 2026-10-04 e 2026-10-06
      const inRange = archived.filter((o) => {
        const d = (o.archivedAt || '').slice(0, 10);
        return d >= '2026-10-04' && d <= '2026-10-06';
      });

      expect(inRange).toHaveLength(1);
      expect(inRange[0].id).toBe('ord-2');
    });

    it('deve filtrar pedidos arquivados por status de pagamento', () => {
      const archived = sampleOrders.filter((o) => Boolean(o.isArchived));

      const paidOnly = archived.filter((o) => o.payment?.status === 'paid');
      expect(paidOnly).toHaveLength(1);
      expect(paidOnly[0].id).toBe('ord-1');

      const pendingOnly = archived.filter((o) => !o.payment || o.payment.status === 'pending');
      expect(pendingOnly).toHaveLength(1);
      expect(pendingOnly[0].id).toBe('ord-2');
    });
  });

  describe('Permissões Granulares para Área e Ações de Arquivamento', () => {
    it('ADMIN_PERMISSIONS deve conceder todas as permissões e DEFAULT_USER_PERMISSIONS deve permitir até edição de arquivados sem exclusão', () => {
      expect(canAccessArchivedOrders(ADMIN_PERMISSIONS, 'view')).toBe(true);
      expect(canAccessArchivedOrders(ADMIN_PERMISSIONS, 'create')).toBe(true);
      expect(canAccessArchivedOrders(ADMIN_PERMISSIONS, 'edit')).toBe(true);
      expect(canAccessArchivedOrders(ADMIN_PERMISSIONS, 'delete')).toBe(true);

      expect(canAccessArchivedOrders(DEFAULT_USER_PERMISSIONS, 'view')).toBe(true);
      expect(canAccessArchivedOrders(DEFAULT_USER_PERMISSIONS, 'create')).toBe(true);
      expect(canAccessArchivedOrders(DEFAULT_USER_PERMISSIONS, 'edit')).toBe(true);
      expect(canAccessArchivedOrders(DEFAULT_USER_PERMISSIONS, 'delete')).toBe(false);
    });

    it('EMPLOYEE_PERMISSIONS deve permitir apenas visualização (view=true), sem arquivar, desarquivar ou deletar', () => {
      expect(canAccessArchivedOrders(EMPLOYEE_PERMISSIONS, 'view')).toBe(true);
      expect(canAccessArchivedOrders(EMPLOYEE_PERMISSIONS, 'create')).toBe(false);
      expect(canAccessArchivedOrders(EMPLOYEE_PERMISSIONS, 'edit')).toBe(false);
      expect(canAccessArchivedOrders(EMPLOYEE_PERMISSIONS, 'delete')).toBe(false);
    });

    it('deve respeitar configuração personalizada granular por ação', () => {
      const customPerms: Permission = {
        ...DEFAULT_USER_PERMISSIONS,
        archivedOrders: {
          view: true,
          create: true,   // pode arquivar
          edit: false,    // não pode desarquivar
          delete: false,  // não pode excluir
        },
      };

      expect(canAccessArchivedOrders(customPerms, 'view')).toBe(true);
      expect(canAccessArchivedOrders(customPerms, 'create')).toBe(true);
      expect(canAccessArchivedOrders(customPerms, 'edit')).toBe(false);
      expect(canAccessArchivedOrders(customPerms, 'delete')).toBe(false);
    });

    it('deve herdar de orders para perfis legados sem a chave archivedOrders', () => {
      const legacyPerms = {
        ...DEFAULT_USER_PERMISSIONS,
        orders: {
          view: true,
          create: true,
          edit: false,
          delete: false,
        },
      };
      delete (legacyPerms as any).archivedOrders;

      expect(canAccessArchivedOrders(legacyPerms, 'view')).toBe(true);
      expect(canAccessArchivedOrders(legacyPerms, 'create')).toBe(true);
      expect(canAccessArchivedOrders(legacyPerms, 'edit')).toBe(false);
      expect(canAccessArchivedOrders(legacyPerms, 'delete')).toBe(false);
    });

    it('deve retornar false quando permissions for nulo ou indefinido', () => {
      expect(canAccessArchivedOrders(null, 'view')).toBe(false);
      expect(canAccessArchivedOrders(undefined, 'view')).toBe(false);
    });
  });
});
