import { describe, expect, it, vi } from 'vitest';

const { AiDataRepositories } = require('../../functions/ai/repositories');
const { AiToolsExecutor } = require('../../functions/ai/tools');
const { getCallerScope } = require('../../functions/ai/authorization');

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Otimizações de queries MCP com risco zero de desatualização', () => {
  it('paraleliza consultas de candidatos de orderNumber em getScopedOrderDocument', async () => {
    const deferreds: Record<string, ReturnType<typeof createDeferred<any>>> = {};
    const queriedValues: string[] = [];

    const db = {
      collection: (name: string) => {
        if (name !== 'orders') throw new Error(`Coleção inesperada: ${name}`);
        return {
          doc: (id: string) => ({
            id,
            get: async () => ({ exists: false, id, data: () => undefined }),
          }),
          where: (_field: string, operator: string, value: string) => {
            expect(operator).toBe('==');
            queriedValues.push(value);
            const deferred = createDeferred<any>();
            deferreds[value] = deferred;
            return {
              limit: () => ({
                get: () => deferred.promise,
              }),
            };
          },
        };
      },
    };

    const repos = new AiDataRepositories(db);
    const scope = getCallerScope('owner-1', { role: 'funcionario', active: true });

    const pending = repos.getScopedOrderDocument(scope, '2026-0042');

    // Aguarda microtasks para que .doc().get() finalize e as queries paralelas sejam disparadas
    await Promise.resolve();
    await Promise.resolve();

    // Todas as variações ('2026-0042' e '#2026-0042') devem ter sido iniciadas em paralelo
    expect(queriedValues).toEqual(['2026-0042', '#2026-0042']);

    const docSnapshot = {
      id: 'order-doc-42',
      ref: { id: 'order-doc-42' },
      data: () => ({
        orderNumber: '#2026-0042',
        userId: 'owner-1',
        customerName: 'Maria',
      }),
    };
    deferreds['2026-0042'].resolve({ docs: [] });
    deferreds['#2026-0042'].resolve({ docs: [docSnapshot] });

    const result = await pending;
    expect(result).toMatchObject({
      id: 'order-doc-42',
      data: { orderNumber: '#2026-0042', customerName: 'Maria' },
    });
  });

  it('aplica .limit() em getTeamMembers para evitar varredura irrestrita de userProfiles', async () => {
    const limitSpy = vi.fn();
    const db = {
      collection: (name: string) => {
        if (name !== 'userProfiles') throw new Error(`Coleção inesperada: ${name}`);
        return {
          limit: (n: number) => {
            limitSpy(n);
            return {
              get: async () => ({
                docs: [
                  {
                    id: 'u-1',
                    data: () => ({ displayName: 'Ana', email: 'ana@test.local', role: 'admin', active: true }),
                  },
                ],
              }),
            };
          },
        };
      },
    };

    const repos = new AiDataRepositories(db);
    const members = await repos.getTeamMembers();

    expect(limitSpy).toHaveBeenCalledWith(200);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ uid: 'u-1', name: 'Ana' });
  });

  it('pagina todos os perfis em getTeamMembers quando há mais de 200 documentos sem truncamento', async () => {
    const allDocs = Array.from({ length: 250 }, (_, idx) => ({
      id: `u-${idx + 1}`,
      data: () => ({
        displayName: `Colaborador ${idx + 1}`,
        email: `colab${idx + 1}@test.local`,
        role: 'funcionario',
        active: true,
      }),
    }));
    const limitSpy = vi.fn();
    const startAfterSpy = vi.fn();

    const makeQuery = (startIndex = 0, pageLimit = allDocs.length) => ({
      limit: (n: number) => {
        limitSpy(n);
        return makeQuery(startIndex, n);
      },
      startAfter: (cursor: { id: string }) => {
        startAfterSpy(cursor.id);
        const cursorIdx = allDocs.findIndex((d) => d.id === cursor.id);
        return makeQuery(cursorIdx >= 0 ? cursorIdx + 1 : allDocs.length, pageLimit);
      },
      get: async () => ({
        docs: allDocs.slice(startIndex, startIndex + pageLimit),
      }),
    });

    const db = {
      collection: (name: string) => {
        if (name !== 'userProfiles') throw new Error(`Coleção inesperada: ${name}`);
        return makeQuery(0, allDocs.length);
      },
    };

    const repos = new AiDataRepositories(db);
    const members = await repos.getTeamMembers();

    expect(members).toHaveLength(250);
    expect(members[0]).toMatchObject({ uid: 'u-1', name: 'Colaborador 1' });
    expect(members[249]).toMatchObject({ uid: 'u-250', name: 'Colaborador 250' });
    expect(limitSpy).toHaveBeenCalledWith(200);
    expect(startAfterSpy).toHaveBeenCalledWith('u-200');
  });

  it('mantém compatibilidade em getTeamMembers com mocks simples que implementam apenas .get()', async () => {
    const getSpy = vi.fn(async () => ({
      docs: [
        {
          id: 'u-simple-1',
          data: () => ({ displayName: 'Bia', email: 'bia@test.local', role: 'admin', active: true }),
        },
        {
          id: 'u-simple-2',
          data: () => ({ name: 'Carlos', email: 'carlos@test.local', role: 'funcionario', active: false }),
        },
      ],
    }));

    const db = {
      collection: (name: string) => {
        if (name !== 'userProfiles') throw new Error(`Coleção inesperada: ${name}`);
        return { get: getSpy };
      },
    };

    const repos = new AiDataRepositories(db);
    const members = await repos.getTeamMembers();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(members).toEqual([
      { uid: 'u-simple-1', name: 'Bia', email: 'bia@test.local', role: 'admin', active: true },
      { uid: 'u-simple-2', name: 'Carlos', email: 'carlos@test.local', role: 'funcionario', active: false },
    ]);
  });

  it('paraleliza leituras independentes e mantém skipCache: true em executeUserSummary', async () => {
    const teamDef = createDeferred<any[]>();
    const ordersDef = createDeferred<any[]>();
    const customersDef = createDeferred<any>();

    const getTeamMembers = vi.fn(() => teamDef.promise);
    const getScopedOrders = vi.fn(() => ordersDef.promise);
    const getScopedCustomers = vi.fn(() => customersDef.promise);

    const executor = new AiToolsExecutor({
      getTeamMembers,
      getScopedOrders,
      getScopedCustomers,
    });
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const pending = executor.executeUserSummary({ userIdentifier: 'Ana' }, adminScope);

    // Todas as 3 leituras devem ser iniciadas antes que qualquer uma resolva
    expect(getTeamMembers).toHaveBeenCalledTimes(1);
    expect(getScopedOrders).toHaveBeenCalledWith(adminScope, { skipCache: true });
    expect(getScopedCustomers).toHaveBeenCalledWith(adminScope);

    teamDef.resolve([{ uid: 'u-ana', name: 'Ana Clara', email: 'ana@test.local', role: 'user' }]);
    ordersDef.resolve([
      {
        orderId: 'o1',
        orderNumber: '#1',
        customerName: 'Cliente X',
        productName: 'Kit',
        totalPrice: 100,
        paidAmount: 50,
        remainingAmount: 50,
        status: 'pending',
        userId: 'u-ana',
        isDeleted: false,
      },
    ]);
    customersDef.resolve({ customers: [] });

    const res = await pending;
    expect(res.found).toBe(true);
    expect(res.metrics.totalOrders).toBe(1);
    expect(res.metrics.grossIssuedVolume).toBe(100);
  });

  it('paraleliza leituras independentes e mantém skipCache: true em executeQueryCustomers com userIdentifier', async () => {
    const customersDef = createDeferred<any>();
    const teamDef = createDeferred<any[]>();
    const ordersDef = createDeferred<any[]>();

    const getScopedCustomers = vi.fn(() => customersDef.promise);
    const getTeamMembers = vi.fn(() => teamDef.promise);
    const getScopedOrders = vi.fn(() => ordersDef.promise);

    const executor = new AiToolsExecutor({
      getScopedCustomers,
      getTeamMembers,
      getScopedOrders,
    });
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const pending = executor.executeQueryCustomers({ userIdentifier: 'Ana' }, adminScope);

    expect(getScopedCustomers).toHaveBeenCalledTimes(1);
    expect(getTeamMembers).toHaveBeenCalledTimes(1);
    expect(getScopedOrders).toHaveBeenCalledWith(adminScope, { skipCache: true });

    customersDef.resolve({ customers: [], totalScoped: 0, totalFiltered: 0, hasMore: false });
    teamDef.resolve([{ uid: 'u-ana', name: 'Ana Clara', email: 'ana@test.local', role: 'user' }]);
    ordersDef.resolve([
      {
        orderId: 'o1',
        customerName: 'Cliente X',
        customerPhone: '11999998888',
        productName: 'Topo',
        totalPrice: 80,
        userId: 'u-ana',
      },
    ]);

    const res = await pending;
    expect(res.customers).toHaveLength(1);
    expect(res.customers[0].name).toBe('Cliente X');
  });

  it('paraleliza getScopedOrders e getTeamMembers e mantém skipCache: true em executeFinancialSummary', async () => {
    const ordersDef = createDeferred<any[]>();
    const teamDef = createDeferred<any[]>();

    const getScopedOrders = vi.fn(() => ordersDef.promise);
    const getTeamMembers = vi.fn(() => teamDef.promise);

    const executor = new AiToolsExecutor({
      getScopedOrders,
      getTeamMembers,
    });
    const adminScope = getCallerScope('admin-1', { role: 'admin', active: true });

    const pending = executor.executeFinancialSummary({ period: 'all', userIdentifier: 'Ana' }, adminScope);

    expect(getScopedOrders).toHaveBeenCalledWith(adminScope, { skipCache: true });
    expect(getTeamMembers).toHaveBeenCalledTimes(1);

    ordersDef.resolve([
      {
        orderId: 'o1',
        totalPrice: 200,
        paidAmount: 200,
        remainingAmount: 0,
        status: 'completed',
        userId: 'u-ana',
        isDeleted: false,
      },
    ]);
    teamDef.resolve([{ uid: 'u-ana', name: 'Ana Clara', email: 'ana@test.local' }]);

    const res = await pending;
    expect(res.faturamentoRealizado).toBe(200);
    expect(res.totalPedidosValidos).toBe(1);
  });

  it('consulta getScopedCustomers apenas uma vez em executeCreateOrder', async () => {
    const getScopedCustomers = vi.fn(async () => ({
      customers: [{ id: 'cust-1', name: 'Maria Silva', phone: '11988887777' }],
      hasMore: false,
    }));

    const executor = new AiToolsExecutor({ getScopedCustomers });
    const scope = {
      uid: 'owner-1',
      isAdmin: false,
      permissions: { orders: { create: true } },
      mcpScopes: ['orders:create'],
    };

    const preview = await executor.executeCreateOrder({
      customerName: 'Maria Silva',
      productName: 'Kit Festa',
      quantity: 1,
      totalPrice: 120,
      deliveryDate: '2099-12-20',
      confirmed: false,
    }, scope);

    expect(getScopedCustomers).toHaveBeenCalledTimes(1);
    expect(preview).toMatchObject({
      status: 'preview',
      preview: {
        customerName: 'Maria Silva',
        customerPhone: '5511988887777',
      },
    });
  });
});
