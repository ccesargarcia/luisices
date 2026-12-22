import { describe, expect, it, vi } from 'vitest';

const { AiDataRepositories } = require('../../functions/ai/repositories');
const { AiToolsExecutor } = require('../../functions/ai/tools');
const { getCallerScope } = require('../../functions/ai/authorization');

type FakeDoc = {
  id: string;
  data: () => Record<string, any>;
};

function makeFakeTimestamp(iso: string) {
  const ms = Date.parse(iso);
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1000000,
    toDate: () => new Date(ms),
  };
}

function isTimestampLike(val: any): boolean {
  return Boolean(val && typeof val === 'object' && typeof val.toDate === 'function');
}

function createOrdersFirestoreMock(
  docs: FakeDoc[],
  options: { failOnDeliveryIndex?: boolean; failOnCreatedAtRangeIndex?: boolean } = {},
) {
  const recordedQueries: Array<{ filters: Array<[string, string, any]>; orderBy?: Array<[string, string]>; limit?: number }> = [];

  const makeQuery = (
    filters: Array<[string, string, any]> = [],
    orderBySpec: Array<[string, string]> = [],
    limitVal?: number,
    cursorDoc?: FakeDoc,
  ) => ({
    where: (field: string, op: string, value: any) =>
      makeQuery([...filters, [field, op, value]], orderBySpec, limitVal, cursorDoc),
    orderBy: (field: string, dir = 'asc') =>
      makeQuery(filters, [...orderBySpec, [field, dir]], limitVal, cursorDoc),
    limit: (n: number) =>
      makeQuery(filters, orderBySpec, n, cursorDoc),
    startAfter: (cursor: FakeDoc) =>
      makeQuery(filters, orderBySpec, limitVal, cursor),
    get: async () => {
      recordedQueries.push({ filters, orderBy: orderBySpec, limit: limitVal });

      const hasDeliveryRange = filters.some(([f]) => f === 'deliveryDate');
      const hasCreatedAtRange = filters.some(([f]) => f === 'createdAt');

      if (options.failOnDeliveryIndex && hasDeliveryRange) {
        const err = new Error('The query requires an index (FAILED_PRECONDITION)');
        (err as any).code = 'failed-precondition';
        throw err;
      }
      if (options.failOnCreatedAtRangeIndex && hasCreatedAtRange) {
        const err = new Error('FAILED_PRECONDITION: index building');
        (err as any).code = 9;
        throw err;
      }

      let matched = docs.filter((doc) => {
        const data = doc.data();
        return filters.every(([field, op, val]) => {
          const fieldVal = data[field];
          if (op === '==') {
            return (fieldVal ?? null) === val;
          }
          if (op === '>=' || op === '<=') {
            // Firestore range queries partition strictly by type (Timestamp vs string)
            if (isTimestampLike(val)) {
              if (!isTimestampLike(fieldVal)) return false;
              const a = fieldVal.toDate().getTime();
              const b = val.toDate().getTime();
              return op === '>=' ? a >= b : a <= b;
            }
            if (typeof val === 'string') {
              if (typeof fieldVal !== 'string') return false;
              return op === '>=' ? fieldVal >= val : fieldVal <= val;
            }
            return false;
          }
          return true;
        });
      });

      if (orderBySpec.length) {
        matched = [...matched].sort((a, b) => {
          for (const [field, dir] of orderBySpec) {
            const va = a.data()[field];
            const vb = b.data()[field];
            const na = isTimestampLike(va) ? va.toDate().toISOString() : String(va ?? '');
            const nb = isTimestampLike(vb) ? vb.toDate().toISOString() : String(vb ?? '');
            const cmp = dir === 'desc' ? nb.localeCompare(na) : na.localeCompare(nb);
            if (cmp !== 0) return cmp;
          }
          return 0;
        });
      }

      if (cursorDoc) {
        const idx = matched.findIndex((d) => d.id === cursorDoc.id);
        matched = idx >= 0 ? matched.slice(idx + 1) : [];
      }

      if (typeof limitVal === 'number') {
        matched = matched.slice(0, limitVal);
      }

      return { docs: matched };
    },
  });

  return {
    recordedQueries,
    db: {
      collection: (name: string) => {
        if (name !== 'orders') throw new Error(`Coleção inesperada: ${name}`);
        return makeQuery();
      },
    },
  };
}

describe('Consultas indexadas MCP (createdAt duplo + deliveryDate com fallback)', () => {
  it('getScopedOrders com createdAtRange executa queries duplas (Timestamp + string ISO) sem perda nem duplicação', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'ord-ts-in',
        data: () => ({
          orderNumber: '#101',
          userId: 'owner-1',
          assignedTo: 'owner-1', // presente em mais de uma partição para testar deduplicação
          deletedAt: null,
          price: 120,
          status: 'completed',
          createdAt: makeFakeTimestamp('2026-05-10T15:00:00.000Z'),
        }),
      },
      {
        id: 'ord-iso-in',
        data: () => ({
          orderNumber: '#102',
          createdBy: 'owner-1',
          userId: 'other-owner',
          deletedAt: null,
          price: 80,
          status: 'pending',
          createdAt: '2026-05-12T18:30:00.000Z',
        }),
      },
      {
        id: 'ord-iso-out',
        data: () => ({
          orderNumber: '#103',
          userId: 'owner-1',
          deletedAt: null,
          price: 200,
          status: 'completed',
          createdAt: '2026-04-30T23:59:59.000Z',
        }),
      },
      {
        id: 'ord-deleted',
        data: () => ({
          orderNumber: '#104',
          userId: 'owner-1',
          deletedAt: '2026-05-11T10:00:00.000Z',
          price: 99,
          status: 'pending',
          createdAt: '2026-05-11T10:00:00.000Z',
        }),
      },
    ];

    const { db, recordedQueries } = createOrdersFirestoreMock(docs);
    const repos = new AiDataRepositories(db);
    const scope = getCallerScope('owner-1', { role: 'user', active: true });

    const start = new Date('2026-05-01T00:00:00.000-03:00');
    const end = new Date('2026-05-31T23:59:59.999-03:00');

    const orders = await repos.getScopedOrders(scope, {
      skipCache: true,
      createdAtRange: { start, end },
    });

    // 3 partições (userId, assignedTo, createdBy) x 2 tipos (Timestamp, ISO) = 6 queries
    expect(recordedQueries).toHaveLength(6);
    expect(orders.map((o: any) => o.orderId)).toEqual(['ord-iso-in', 'ord-ts-in']);
  });

  it('getScopedOrders com createdAtRange aplica fallback em memória quando Firestore retorna FAILED_PRECONDITION', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'ord-1',
        data: () => ({
          orderNumber: '#201',
          userId: 'admin-1',
          deletedAt: null,
          price: 150,
          status: 'completed',
          createdAt: makeFakeTimestamp('2026-06-15T12:00:00.000Z'),
        }),
      },
      {
        id: 'ord-out',
        data: () => ({
          orderNumber: '#202',
          userId: 'admin-1',
          deletedAt: null,
          price: 300,
          status: 'completed',
          createdAt: '2026-07-05T12:00:00.000Z',
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs, { failOnCreatedAtRangeIndex: true });
    const repos = new AiDataRepositories(db);
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const orders = await repos.getScopedOrders(adminScope, {
      skipCache: true,
      createdAtRange: {
        start: new Date('2026-06-01T00:00:00.000-03:00'),
        end: new Date('2026-06-30T23:59:59.999-03:00'),
      },
    });

    expect(orders).toHaveLength(1);
    expect(orders[0].orderId).toBe('ord-1');
  });

  it('getScopedOrdersByDeliveryDate usa os novos índices (deletedAt == null + deliveryDate range) e deduplica escopos', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'del-1',
        data: () => ({
          orderNumber: '#301',
          userId: 'user-1',
          assignedTo: 'user-1',
          deletedAt: null,
          deliveryDate: '2026-08-12',
          status: 'producao',
        }),
      },
      {
        id: 'del-2',
        data: () => ({
          orderNumber: '#302',
          createdBy: 'user-1',
          userId: 'other',
          deletedAt: null,
          deliveryDate: '2026-08-10',
          status: 'pending',
        }),
      },
      {
        id: 'del-deleted',
        data: () => ({
          orderNumber: '#303',
          userId: 'user-1',
          deletedAt: '2026-08-01T00:00:00.000Z',
          deliveryDate: '2026-08-11',
          status: 'pending',
        }),
      },
      {
        id: 'del-out-of-range',
        data: () => ({
          orderNumber: '#304',
          userId: 'user-1',
          deletedAt: null,
          deliveryDate: '2026-08-25',
          status: 'pending',
        }),
      },
    ];

    const { db, recordedQueries } = createOrdersFirestoreMock(docs);
    const repos = new AiDataRepositories(db);
    const scope = getCallerScope('user-1', { role: 'user', active: true });

    const results = await repos.getScopedOrdersByDeliveryDate(scope, {
      startDate: '2026-08-10',
      endDate: '2026-08-15',
      limit: 50,
    });

    expect(recordedQueries).toHaveLength(3);
    for (const q of recordedQueries) {
      expect(q.filters).toContainEqual(['deletedAt', '==', null]);
      expect(q.filters).toContainEqual(['deliveryDate', '>=', '2026-08-10']);
      expect(q.filters).toContainEqual(['deliveryDate', '<=', '2026-08-15']);
      expect(q.orderBy).toEqual([['deliveryDate', 'asc'], ['orderNumber', 'asc']]);
    }
    expect(results.map((o: any) => o.orderId)).toEqual(['del-2', 'del-1']);
  });

  it('getScopedOrdersByDeliveryDate faz fallback automático para getScopedOrders em FAILED_PRECONDITION', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'fb-1',
        data: () => ({
          orderNumber: '#401',
          userId: 'admin-1',
          deletedAt: null,
          deliveryDate: '2026-09-05',
          createdAt: '2026-09-01T10:00:00.000Z',
          status: 'pending',
        }),
      },
      {
        id: 'fb-2',
        data: () => ({
          orderNumber: '#402',
          userId: 'admin-1',
          deletedAt: null,
          deliveryDate: '2026-09-20',
          createdAt: '2026-09-01T10:00:00.000Z',
          status: 'pending',
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs, { failOnDeliveryIndex: true });
    const repos = new AiDataRepositories(db);
    const fallbackSpy = vi.spyOn(repos, 'getScopedOrders');
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const results = await repos.getScopedOrdersByDeliveryDate(adminScope, {
      startDate: '2026-09-01',
      endDate: '2026-09-10',
      limit: 20,
    });

    expect(fallbackSpy).toHaveBeenCalledWith(adminScope, { skipCache: true });
    expect(results).toHaveLength(1);
    expect(results[0].orderId).toBe('fb-1');
  });

  it('executeFinancialSummary envia createdAtRange em America/Sao_Paulo para períodos definidos e omite para period="all"', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'fin-ts',
        data: () => ({
          orderNumber: '#501',
          userId: 'admin-1',
          deletedAt: null,
          price: 100,
          paidAmount: 100,
          status: 'completed',
          // 2026-05-01T01:30:00Z é 2026-04-30T22:30:00-03:00 (abril em SP!)
          createdAt: makeFakeTimestamp('2026-05-01T01:30:00.000Z'),
        }),
      },
      {
        id: 'fin-iso',
        data: () => ({
          orderNumber: '#502',
          userId: 'admin-1',
          deletedAt: null,
          price: 250,
          paidAmount: 100,
          status: 'completed',
          createdAt: '2026-05-15T14:00:00.000Z',
        }),
      },
      {
        id: 'fin-ts-may',
        data: () => ({
          orderNumber: '#503',
          userId: 'admin-1',
          deletedAt: null,
          price: 150,
          paidAmount: 150,
          status: 'completed',
          createdAt: makeFakeTimestamp('2026-05-20T14:00:00.000Z'),
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs);
    const repos = new AiDataRepositories(db);
    const getScopedOrdersSpy = vi.spyOn(repos, 'getScopedOrders');
    const executor = new AiToolsExecutor(repos);
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const maySummary = await executor.executeFinancialSummary({ period: '2026-05' }, adminScope);

    expect(getScopedOrdersSpy).toHaveBeenCalledWith(adminScope, {
      skipCache: true,
      createdAtRange: {
        start: new Date('2026-05-01T00:00:00.000-03:00'),
        end: new Date('2026-05-31T23:59:59.999-03:00'),
      },
      includeMissingCreatedAt: true,
    });
    expect(maySummary.faturamentoRealizado).toBe(400);
    expect(maySummary.totalPedidosValidos).toBe(2);

    getScopedOrdersSpy.mockClear();
    const allSummary = await executor.executeFinancialSummary({ period: 'all' }, adminScope);
    expect(getScopedOrdersSpy).toHaveBeenCalledWith(adminScope, { skipCache: true });
    expect(allSummary.faturamentoRealizado).toBe(500);
    expect(allSummary.totalPedidosValidos).toBe(3);
  });

  it('executeQueryDeliverySchedule usa getScopedOrdersByDeliveryDate e suporta fallback seguro', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'sched-1',
        data: () => ({
          orderNumber: '#601',
          userId: 'user-1',
          customerName: 'Ana',
          productName: 'Topo',
          quantity: 2,
          price: 90,
          paidAmount: 45,
          deletedAt: null,
          deliveryDate: '2026-10-05',
          createdAt: '2026-10-01T10:00:00.000Z',
          status: 'producao',
        }),
      },
      {
        id: 'sched-2',
        data: () => ({
          orderNumber: '#602',
          userId: 'user-1',
          customerName: 'Bia',
          productName: 'Kit',
          quantity: 1,
          price: 120,
          paidAmount: 120,
          deletedAt: null,
          deliveryDate: '2026-10-06',
          createdAt: '2026-10-01T11:00:00.000Z',
          status: 'completed',
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs, { failOnDeliveryIndex: true });
    const repos = new AiDataRepositories(db);
    const deliverySpy = vi.spyOn(repos, 'getScopedOrdersByDeliveryDate');
    const executor = new AiToolsExecutor(repos);
    const scope = {
      ...getCallerScope('user-1', { role: 'user', active: true, permissions: { orders: { view: true } } }),
      permissions: { orders: { view: true } },
      mcpScopes: ['orders:read', 'payments:read'],
    };

    const res = await executor.executeQueryDeliverySchedule({
      startDate: '2026-10-01',
      endDate: '2026-10-10',
      status: 'in-progress',
    }, scope);

    expect(deliverySpy).toHaveBeenCalledWith(scope, {
      startDate: '2026-10-01',
      endDate: '2026-10-10',
      limit: 100,
    });
    expect(res.totalFound).toBe(1);
    expect(res.orders[0]).toMatchObject({
      orderNumber: '#601',
      customerName: 'Ana',
      status: 'in-progress',
      totalPrice: 90,
      paidAmount: 45,
      remainingAmount: 45,
    });
  });

  it('executeQueryDeliverySchedule: excludeStatuses é opt-in e o default segue mostrando cancelados', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'sched-cancelled',
        data: () => ({
          orderNumber: '#611',
          userId: 'user-1',
          customerName: 'Ana',
          productName: 'Topo',
          quantity: 1,
          price: 90,
          paidAmount: 0,
          deletedAt: null,
          deliveryDate: '2026-10-05',
          createdAt: '2026-10-01T10:00:00.000Z',
          status: 'cancelado',
        }),
      },
      {
        id: 'sched-completed',
        data: () => ({
          orderNumber: '#612',
          userId: 'user-1',
          customerName: 'Bia',
          productName: 'Kit',
          quantity: 1,
          price: 120,
          paidAmount: 120,
          deletedAt: null,
          deliveryDate: '2026-10-06',
          createdAt: '2026-10-01T11:00:00.000Z',
          status: 'completed',
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs);
    const repos = new AiDataRepositories(db);
    const executor = new AiToolsExecutor(repos);
    const scope = {
      ...getCallerScope('user-1', { role: 'user', active: true, permissions: { orders: { view: true } } }),
      permissions: { orders: { view: true } },
      mcpScopes: ['orders:read', 'payments:read'],
    };
    const windowArgs = { startDate: '2026-10-01', endDate: '2026-10-10' };

    // Sem o argumento (MCP/Gemini): comportamento de sempre, 'all'
    // inclui o cancelado.
    const all = await executor.executeQueryDeliverySchedule(windowArgs, scope);
    expect(all.totalFound).toBe(2);
    expect(all.orders.map((o: any) => o.status)).toContain('cancelled');

    // Com o opt-in do planner do Copiloto: cancelado some da agenda e
    // do total; concluído continua, com status.
    const filtered = await executor.executeQueryDeliverySchedule(
      { ...windowArgs, excludeStatuses: ['cancelled'] },
      scope,
    );
    expect(filtered.totalFound).toBe(1);
    expect(filtered.orders).toHaveLength(1);
    expect(filtered.orders[0]).toMatchObject({ orderNumber: '#612', status: 'completed' });
  });

  it('executeQueryDeliverySchedule: exclusão ativa repõe a janela de leitura até o teto (review Codex PR #376)', async () => {
    // 100 cancelados ocupam a primeira janela de leitura (teto padrão
    // de 100) e a única entrega válida está além deles: sem reposição,
    // a exclusão devolveria "nenhum pedido" escondendo a entrega.
    const docs: FakeDoc[] = Array.from({ length: 100 }, (_, i) => ({
      id: `sched-cancelled-${i}`,
      data: () => ({
        orderNumber: `#7${String(i).padStart(2, '0')}`,
        userId: 'user-1',
        customerName: 'Ana',
        productName: 'Topo',
        quantity: 1,
        price: 10,
        paidAmount: 0,
        deletedAt: null,
        deliveryDate: '2026-10-05',
        createdAt: '2026-10-01T10:00:00.000Z',
        status: 'cancelado',
      }),
    }));
    docs.push({
      id: 'sched-pending-late',
      data: () => ({
        orderNumber: '#799',
        userId: 'user-1',
        customerName: 'Bia',
        productName: 'Kit',
        quantity: 1,
        price: 120,
        paidAmount: 0,
        deletedAt: null,
        deliveryDate: '2026-10-06',
        createdAt: '2026-10-01T11:00:00.000Z',
        status: 'pending',
      }),
    });

    const { db } = createOrdersFirestoreMock(docs);
    const repos = new AiDataRepositories(db);
    const deliverySpy = vi.spyOn(repos, 'getScopedOrdersByDeliveryDate');
    const executor = new AiToolsExecutor(repos);
    const scope = {
      ...getCallerScope('user-1', { role: 'user', active: true, permissions: { orders: { view: true } } }),
      permissions: { orders: { view: true } },
      mcpScopes: ['orders:read', 'payments:read'],
    };

    const res = await executor.executeQueryDeliverySchedule(
      { startDate: '2026-10-01', endDate: '2026-10-10', excludeStatuses: ['cancelled'] },
      scope,
    );
    // A leitura foi reposta até o teto de segurança, não parou nos 100.
    expect(deliverySpy).toHaveBeenCalledWith(scope, {
      startDate: '2026-10-01',
      endDate: '2026-10-10',
      limit: 5000,
    });
    expect(res.totalFound).toBe(1);
    expect(res.orders).toHaveLength(1);
    expect(res.orders[0]).toMatchObject({ orderNumber: '#799', status: 'pending' });
    expect(res.isPartial).toBe(false);
  });

  it('executeFinancialSummary preserva excludedMissingCreationDate para period !== "all" com createdAt null/"" sem ler outros meses', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'fin-may-valid',
        data: () => ({
          orderNumber: '#701',
          userId: 'user-1',
          deletedAt: null,
          price: 200,
          paidAmount: 200,
          status: 'completed',
          createdAt: makeFakeTimestamp('2026-05-15T14:00:00.000Z'),
        }),
      },
      {
        id: 'fin-other-month',
        data: () => ({
          orderNumber: '#702',
          userId: 'user-1',
          deletedAt: null,
          price: 999,
          paidAmount: 999,
          status: 'completed',
          createdAt: '2026-04-10T12:00:00.000Z',
        }),
      },
      {
        id: 'fin-missing-null',
        data: () => ({
          orderNumber: '#703',
          userId: 'user-1',
          assignedTo: 'user-1', // presente em duas partições para validar deduplicação
          deletedAt: null,
          price: 150,
          paidAmount: 50,
          status: 'pending',
          createdAt: null,
        }),
      },
      {
        id: 'fin-missing-empty',
        data: () => ({
          orderNumber: '#704',
          createdBy: 'user-1',
          userId: 'other-owner',
          deletedAt: null,
          price: 300,
          paidAmount: 100,
          status: 'completed',
          createdAt: '',
        }),
      },
      {
        id: 'fin-missing-cancelled',
        data: () => ({
          orderNumber: '#705',
          userId: 'user-1',
          deletedAt: null,
          price: 400,
          paidAmount: 0,
          status: 'cancelled',
          createdAt: null,
        }),
      },
      {
        id: 'fin-missing-deleted',
        data: () => ({
          orderNumber: '#706',
          userId: 'user-1',
          deletedAt: '2026-05-16T10:00:00.000Z',
          price: 500,
          paidAmount: 0,
          status: 'pending',
          createdAt: '',
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs);
    const repos = new AiDataRepositories(db);
    const executor = new AiToolsExecutor(repos);
    const userScope = getCallerScope('user-1', { role: 'user', active: true });

    const summary = await executor.executeFinancialSummary({ period: '2026-05' }, userScope);
    expect(summary.faturamentoRealizado).toBe(200);
    expect(summary.totalPedidosValidos).toBe(1);
    expect(summary.excludedMissingCreationDate).toBe(2);
    expect(summary.selectionDateField).toBe('createdAt');

    const allSummary = await executor.executeFinancialSummary({ period: 'all' }, userScope);
    expect(allSummary.excludedMissingCreationDate).toBe(0);
  });

  it('executeFinancialSummary preserva excludedMissingCreationDate no fallback FAILED_PRECONDITION', async () => {
    const docs: FakeDoc[] = [
      {
        id: 'fb-may',
        data: () => ({
          orderNumber: '#801',
          userId: 'admin-1',
          deletedAt: null,
          price: 120,
          paidAmount: 120,
          status: 'completed',
          createdAt: makeFakeTimestamp('2026-05-20T12:00:00.000Z'),
        }),
      },
      {
        id: 'fb-missing-null',
        data: () => ({
          orderNumber: '#802',
          userId: 'admin-1',
          deletedAt: null,
          price: 80,
          paidAmount: 0,
          status: 'pending',
          createdAt: null,
        }),
      },
      {
        id: 'fb-missing-cancelled',
        data: () => ({
          orderNumber: '#803',
          userId: 'admin-1',
          deletedAt: null,
          price: 50,
          paidAmount: 0,
          status: 'cancelled',
          createdAt: '',
        }),
      },
    ];

    const { db } = createOrdersFirestoreMock(docs, { failOnCreatedAtRangeIndex: true });
    const repos = new AiDataRepositories(db);
    const executor = new AiToolsExecutor(repos);
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const summary = await executor.executeFinancialSummary({ period: '2026-05' }, adminScope);
    expect(summary.faturamentoRealizado).toBe(120);
    expect(summary.totalPedidosValidos).toBe(1);
    expect(summary.excludedMissingCreationDate).toBe(1);
  });
});
