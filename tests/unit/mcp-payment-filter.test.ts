import { describe, expect, it, vi } from 'vitest';

const { AiToolsExecutor } = require('../../functions/ai/tools');
const { TOOLS_DECLARATIONS } = require('../../functions/ai/schemas');
const { executeScopedToolByName } = require('../../functions/mcp/endpoint');
const { buildOpenApiSchema } = require('../../functions/mcp/openapi');
const { validateToolArguments } = require('../../functions/mcp/validation');

const SAMPLE_ORDERS = [
  {
    orderId: 'o-1',
    orderNumber: '#2026-0001',
    customerName: 'Ana Clara',
    productName: 'Topo de Bolo',
    productSummary: 'Topo de Bolo',
    status: 'completed',
    paymentStatus: 'pending',
    totalPrice: 120,
    paidAmount: 0,
    remainingAmount: 120,
    deliveryDate: '2026-11-10',
  },
  {
    orderId: 'o-2',
    orderNumber: '#2026-0002',
    customerName: 'Bruno Silva',
    productName: 'Kit Festa',
    productSummary: 'Kit Festa',
    status: 'completed',
    paymentStatus: 'paid',
    totalPrice: 300,
    paidAmount: 300,
    remainingAmount: 0,
    deliveryDate: '2026-11-12',
  },
  {
    orderId: 'o-3',
    orderNumber: '#2026-0003',
    customerName: 'Carla Dias',
    productName: 'Caixinhas Milk',
    productSummary: 'Caixinhas Milk',
    status: 'in-progress',
    paymentStatus: 'partial',
    totalPrice: 200,
    paidAmount: 100,
    remainingAmount: 100,
    deliveryDate: '2026-11-15',
  },
  {
    orderId: 'o-4',
    orderNumber: '#2026-0004',
    customerName: 'Daniela Rocha',
    productName: 'Convite Luxo',
    productSummary: 'Convite Luxo',
    status: 'pending',
    paymentStatus: 'pending',
    totalPrice: 150,
    paidAmount: 0,
    remainingAmount: 150,
    deliveryDate: '2026-11-20',
  },
  {
    orderId: 'o-5',
    orderNumber: '#2026-0005',
    customerName: 'Eduardo Lima',
    productName: 'Agenda Personalizada',
    productSummary: 'Agenda Personalizada',
    status: 'completed',
    paymentStatus: 'paid',
    totalPrice: 180,
    paidAmount: 100,
    remainingAmount: 80,
    deliveryDate: '2026-11-22',
  },
];

function createExecutor(orders = SAMPLE_ORDERS) {
  const getScopedOrders = vi.fn().mockResolvedValue(orders);
  const repos = { getScopedOrders };
  return { executor: new AiToolsExecutor(repos), getScopedOrders };
}

describe('Filtro paymentStatus em query_orders_view', () => {
  it('filtra pedidos não pagos (unpaid) incluindo pedidos concluídos e com remainingAmount > 0', async () => {
    const { executor, getScopedOrders } = createExecutor();
    const res = await executor.executeQueryOrdersView({ paymentStatus: 'unpaid' }, { uid: 'admin-1', isAdmin: true });

    expect(res.orders.map((o: any) => o.orderNumber)).toEqual([
      '#2026-0001', // completed + pending
      '#2026-0003', // in-progress + partial
      '#2026-0004', // pending + pending
      '#2026-0005', // completed + remainingAmount > 0
    ]);
    expect(res.totalFound).toBe(4);
    expect(getScopedOrders).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ allowPartial: false, maxLimit: 5000 }),
    );
  });

  it('filtra exatamente por paid, pending e partial', async () => {
    const { executor } = createExecutor();

    const paid = await executor.executeQueryOrdersView({ paymentStatus: 'paid' }, { uid: 'admin-1', isAdmin: true });
    expect(paid.orders.map((o: any) => o.orderNumber)).toEqual(['#2026-0002', '#2026-0005']);

    const pending = await executor.executeQueryOrdersView({ paymentStatus: 'pending' }, { uid: 'admin-1', isAdmin: true });
    expect(pending.orders.map((o: any) => o.orderNumber)).toEqual(['#2026-0001', '#2026-0004']);

    const partial = await executor.executeQueryOrdersView({ paymentStatus: 'partial' }, { uid: 'admin-1', isAdmin: true });
    expect(partial.orders.map((o: any) => o.orderNumber)).toEqual(['#2026-0003']);
  });

  it('combina status: concluido com paymentStatus: unpaid e demais filtros', async () => {
    const { executor } = createExecutor();
    const res = await executor.executeQueryOrdersView(
      {
        status: 'concluido',
        paymentStatus: 'unpaid',
        startDate: '2026-11-01',
        endDate: '2026-11-15',
        searchTerm: 'Ana',
        limit: 5,
      },
      { uid: 'admin-1', isAdmin: true },
    );

    expect(res.orders.map((o: any) => o.orderNumber)).toEqual(['#2026-0001']);
    expect(res.totalFound).toBe(1);
    expect(res.hasMore).toBe(false);
  });

  it('mantém 100% de retrocompatibilidade quando paymentStatus é omitido ou igual a all', async () => {
    const { executor } = createExecutor();

    const withoutFilter = await executeScopedToolByName(executor, 'query_orders_view', {}, { uid: 'u-1' }, ['orders:read']);
    expect(withoutFilter.totalFound).toBe(5);
    expect(withoutFilter.orders[0].paymentStatus).toBeUndefined();
    expect(withoutFilter.orders[0].remainingAmount).toBeUndefined();

    const withAll = await executeScopedToolByName(executor, 'query_orders_view', { paymentStatus: 'all' }, { uid: 'u-1' }, ['orders:read']);
    expect(withAll.totalFound).toBe(5);
  });

  it('bloqueia filtro paymentStatus != all sem escopo payments:read ou financial:read', async () => {
    const { executor, getScopedOrders } = createExecutor();

    await expect(
      executeScopedToolByName(executor, 'query_orders_view', { paymentStatus: 'unpaid' }, { uid: 'u-1' }, ['orders:read']),
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      executeScopedToolByName(executor, 'query_orders_view', { paymentStatus: 'paid' }, { uid: 'u-1' }, ['orders:read']),
    ).rejects.toMatchObject({ code: 'permission-denied' });

    expect(getScopedOrders).not.toHaveBeenCalled();

    const withPaymentsRead = await executeScopedToolByName(
      executor,
      'query_orders_view',
      { paymentStatus: 'unpaid' },
      { uid: 'u-1' },
      ['orders:read', 'payments:read'],
    );
    expect(withPaymentsRead.totalFound).toBe(4);
    expect(withPaymentsRead.orders[0].paymentStatus).toBe('pending');

    const withFinancialRead = await executeScopedToolByName(
      executor,
      'query_orders_view',
      { paymentStatus: 'partial' },
      { uid: 'u-1' },
      ['orders:read', 'financial:read'],
    );
    expect(withFinancialRead.totalFound).toBe(1);
  });

  it('expõe e valida paymentStatus nos schemas OpenAPI e Copiloto Gemini', () => {
    expect(() => validateToolArguments('query_orders_view', { paymentStatus: 'unpaid' })).not.toThrow();
    expect(() => validateToolArguments('query_orders_view', { paymentStatus: 'invalido' })).toThrow();

    const openApi = buildOpenApiSchema('https://api.luisices.com.br', ['orders:read']);
    const prop = openApi.paths['/tools/query_orders_view'].post.requestBody.content['application/json'].schema.properties.paymentStatus;
    expect(prop.enum).toEqual(['all', 'paid', 'pending', 'partial', 'unpaid']);

    const copilotDecl = TOOLS_DECLARATIONS.find((t: any) => t.name === 'query_orders_view');
    expect(copilotDecl.parameters.properties.paymentStatus.enum).toEqual(['all', 'paid', 'pending', 'partial', 'unpaid']);
  });
});
