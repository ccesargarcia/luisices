import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { TOOLS_METADATA } = require('../../functions/mcp/openapi.js');
const { AiToolsExecutor } = require('../../functions/ai/tools');
const { executeScopedToolByName } = require('../../functions/mcp/endpoint');
const { AiDataRepositories } = require('../../functions/ai/repositories');

const RECEIVED_AT = '2026-12-01T14:30:00.000Z';

function createExecutor(order: Record<string, unknown>) {
  const records = new Map<string, Record<string, unknown>>([['orders/order-doc-id', order]]);
  const snapshot = (id: string, coll = 'orders') => ({
    id,
    path: `${coll}/${id}`,
    exists: records.has(`${coll}/${id}`),
    data: () => records.get(`${coll}/${id}`),
  });
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        id,
        path: `${name}/${id}`,
        get: async () => snapshot(id, name),
      }),
      where: (_field: string, _operator: string, value: string) => ({
        limit: (_count: number) => ({
          get: async () => ({
            docs: [...records.entries()]
              .filter(([path, data]) => path.startsWith(`${name}/`) && data.orderNumber === value)
              .map(([path]) => snapshot(path.split('/').at(-1)!, name)),
          }),
        }),
      }),
    }),
    runTransaction: async (fn: any) => {
      const tx = {
        get: async (ref: any) => {
          const key = ref.path || (ref.id ? `orders/${ref.id}` : '');
          return {
            id: ref.id,
            path: key,
            exists: records.has(key),
            data: () => records.get(key),
          };
        },
        set: (ref: any, data: any) => {
          const key = ref.path || (ref.id ? `orders/${ref.id}` : '');
          records.set(key, data);
        },
        update: (ref: any, data: any) => {
          const key = ref.path || (ref.id ? `orders/${ref.id}` : '');
          const existing = records.get(key) || {};
          records.set(key, { ...existing, ...data });
        },
      };
      return fn(tx);
    },
  };
  const executor = new AiToolsExecutor(new AiDataRepositories(db));
  return Object.assign(executor, { _records: records });
}

const baseScope = {
  uid: 'owner',
  isAdmin: false,
  permissions: { orders: { create: true, edit: true } },
  mcpScopes: ['orders:create', 'orders:update'],
};

const baseOrder = {
  orderNumber: '#2026-0099',
  userId: 'owner',
  customerName: 'Cliente Permuta',
  productName: 'Topo de Bolo',
  quantity: 1,
  price: 0,
  totalPrice: 0,
  status: 'pending',
  version: 2,
  deliveryDate: '2099-10-18',
  isExchange: true,
  exchangeItems: [
    { name: 'Item Prometido', quantity: 1, value: 150, status: 'promised' },
    { name: 'Item Recebido', quantity: 1, value: 80, status: 'received', receivedAt: RECEIVED_AT },
    { name: 'Item Legado', quantity: 1, value: 50 },
    { name: 'Item Null', quantity: 1, value: 40, status: null },
    { name: 'Item Invalido', quantity: 1, value: 30, status: 'recieved' },
  ],
};

describe('Correção 6 — exchangeItems no schema openapi, get_order_edit_form e update_order/create_order diretos', () => {
  it('schema openapi expõe status e receivedAt em create_order e update_order, e existingIndex em update_order', () => {
    const createTool = TOOLS_METADATA.find((t: { name: string }) => t.name === 'create_order');
    const updateTool = TOOLS_METADATA.find((t: { name: string }) => t.name === 'update_order');

    const createExProps = createTool?.requestBody?.properties?.exchangeItems?.items?.properties;
    expect(createExProps?.status).toMatchObject({ type: 'string', enum: ['promised', 'received'] });
    expect(createExProps?.receivedAt).toMatchObject({ type: 'string' });
    expect(createExProps?.existingIndex).toBeUndefined();

    const updateExProps = updateTool?.requestBody?.properties?.exchangeItems?.items?.properties;
    expect(updateExProps?.status).toMatchObject({ type: 'string', enum: ['promised', 'received'] });
    expect(updateExProps?.receivedAt).toMatchObject({ type: 'string' });
    expect(updateExProps?.existingIndex).toMatchObject({ type: 'integer', minimum: 0, maximum: 19 });
  });

  it('get_order_edit_form devolve existingIndex, status normalizado e receivedAt', async () => {
    const executor = createExecutor(baseOrder);
    const form = await executeScopedToolByName(
      executor,
      'get_order_edit_form',
      { orderNumber: '#2026-0099' },
      baseScope,
      baseScope.mcpScopes,
    );

    const items = form.order.exchangeItems;
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ existingIndex: 0, name: 'Item Prometido', status: 'promised' });
    expect(items[1]).toMatchObject({
      existingIndex: 1,
      name: 'Item Recebido',
      status: 'received',
      receivedAt: RECEIVED_AT,
    });
    expect(items[2]).toMatchObject({ existingIndex: 2, name: 'Item Legado' });
    expect('status' in items[2]).toBe(false);
    expect(items[3]).toMatchObject({ existingIndex: 3, name: 'Item Null', status: 'promised' });
    expect(items[4]).toMatchObject({ existingIndex: 4, name: 'Item Invalido', status: 'promised' });
  });

  it('update_order direto preserva status/receivedAt/legado via existingIndex, normaliza null/inválido e cria novo como promised', async () => {
    const executor = createExecutor(baseOrder);
    const args = {
      orderNumber: '#2026-0099',
      expectedVersion: 2,
      idempotencyKey: 'corr6-direct-update-key',
      exchangeItems: [
        { existingIndex: 0, name: 'Item Prometido', quantity: 2, value: 150 },
        { existingIndex: 1, name: 'Item Recebido', quantity: 1, value: 80 },
        { existingIndex: 2, name: 'Item Legado', quantity: 2, value: 50 },
        { existingIndex: 3, name: 'Item Null', quantity: 2, value: 40 },
        { existingIndex: 4, name: 'Item Invalido', quantity: 2, value: 30 },
        { name: 'Item Novo Sem Indice', quantity: 1, value: 60 },
      ],
    };

    const preview = await executeScopedToolByName(
      executor,
      'update_order',
      { ...args, confirmed: false },
      baseScope,
      baseScope.mcpScopes,
    );
    expect(preview.status).toBe('preview');
    expect(preview.requiresConfirmation).toBe(true);

    const previewItems = preview.preview.changes.exchangeItems;
    expect(previewItems[0]).toEqual({ name: 'Item Prometido', quantity: 2, value: 150, status: 'promised' });
    expect(previewItems[1]).toEqual({
      name: 'Item Recebido',
      quantity: 1,
      value: 80,
      status: 'received',
      receivedAt: RECEIVED_AT,
    });
    expect(previewItems[2]).toEqual({ name: 'Item Legado', quantity: 2, value: 50 });
    expect('status' in previewItems[2]).toBe(false);
    expect(previewItems[3]).toEqual({ name: 'Item Null', quantity: 2, value: 40, status: 'promised' });
    expect(previewItems[4]).toEqual({ name: 'Item Invalido', quantity: 2, value: 30, status: 'promised' });
    expect(previewItems[5]).toEqual({ name: 'Item Novo Sem Indice', quantity: 1, value: 60, status: 'promised' });

    const saved = await executeScopedToolByName(
      executor,
      'update_order',
      { ...args, confirmed: true },
      baseScope,
      baseScope.mcpScopes,
    );
    expect(saved.success).toBe(true);
    expect(saved.version).toBe(3);
    const stored = executor._records.get('orders/order-doc-id')?.exchangeItems as Array<Record<string, unknown>>;
    expect(stored).toEqual(previewItems);
  });

  it('update_order direto respeita status explícito no argumento e limpa receivedAt ao reverter para promised', async () => {
    const executor = createExecutor(baseOrder);
    const preview = await executeScopedToolByName(
      executor,
      'update_order',
      {
        orderNumber: '#2026-0099',
        expectedVersion: 2,
        idempotencyKey: 'corr6-explicit-status-key',
        confirmed: false,
        exchangeItems: [
          { existingIndex: 0, name: 'Item Prometido', quantity: 1, value: 150, status: 'received', receivedAt: RECEIVED_AT },
          { existingIndex: 1, name: 'Item Recebido', quantity: 1, value: 80, status: 'promised' },
        ],
      },
      baseScope,
      baseScope.mcpScopes,
    );

    expect(preview.preview.changes.exchangeItems[0]).toEqual({
      name: 'Item Prometido',
      quantity: 1,
      value: 150,
      status: 'received',
      receivedAt: RECEIVED_AT,
    });
    expect(preview.preview.changes.exchangeItems[1]).toEqual({
      name: 'Item Recebido',
      quantity: 1,
      value: 80,
      status: 'promised',
    });
  });

  it('update_order direto rejeita existingIndex duplicado em exchangeItems (com ou sem status explícito)', async () => {
    const executor = createExecutor(baseOrder);
    await expect(
      executeScopedToolByName(
        executor,
        'update_order',
        {
          orderNumber: '#2026-0099',
          expectedVersion: 2,
          idempotencyKey: 'corr7-dup-exchange-index-inherited',
          confirmed: false,
          exchangeItems: [
            { existingIndex: 1, name: 'Item Recebido A', quantity: 1, value: 80 },
            { existingIndex: 1, name: 'Item Recebido B', quantity: 1, value: 80 },
          ],
        },
        baseScope,
        baseScope.mcpScopes,
      ),
    ).rejects.toMatchObject({
      code: 'invalid-argument',
      message: expect.stringMatching(/duplicado/i),
    });

    await expect(
      executeScopedToolByName(
        executor,
        'update_order',
        {
          orderNumber: '#2026-0099',
          expectedVersion: 2,
          idempotencyKey: 'corr7-dup-exchange-index-explicit',
          confirmed: false,
          exchangeItems: [
            { existingIndex: 0, name: 'Item A', quantity: 1, value: 150, status: 'promised' },
            { existingIndex: 0, name: 'Item B', quantity: 1, value: 150, status: 'received' },
          ],
        },
        baseScope,
        baseScope.mcpScopes,
      ),
    ).rejects.toMatchObject({
      code: 'invalid-argument',
      message: expect.stringMatching(/duplicado/i),
    });
  });

  it('create_order direto respeita status explícito received e mantém promised quando omitido', async () => {
    const executor = createExecutor(baseOrder);
    const preview = await executeScopedToolByName(
      executor,
      'create_order',
      {
        customerName: 'Cliente Novo',
        productName: 'Kit Festa',
        quantity: 1,
        totalPrice: 0,
        deliveryDate: '2099-11-20',
        isExchange: true,
        exchangeItems: [
          { name: 'Promessa Padrao', quantity: 1, value: 100 },
          { name: 'Ja Recebido', quantity: 1, value: 75, status: 'received', receivedAt: RECEIVED_AT },
        ],
        idempotencyKey: 'corr6-create-order-status',
        confirmed: false,
      },
      baseScope,
      baseScope.mcpScopes,
    );

    expect(preview.status).toBe('preview');
    expect(preview.preview?.exchangeItems).toEqual([
      { name: 'Promessa Padrao', quantity: 1, value: 100, status: 'promised' },
      { name: 'Ja Recebido', quantity: 1, value: 75, status: 'received', receivedAt: RECEIVED_AT },
    ]);
  });

  it('create_order direto rejeita status inválido em exchangeItems (schema e executor)', async () => {
    const executor = createExecutor(baseOrder);
    await expect(
      executeScopedToolByName(
        executor,
        'create_order',
        {
          customerName: 'Cliente Novo',
          productName: 'Kit Festa',
          quantity: 1,
          totalPrice: 0,
          deliveryDate: '2099-11-20',
          isExchange: true,
          exchangeItems: [{ name: 'Invalido', quantity: 1, value: 10, status: 'pending' }],
          idempotencyKey: 'corr6-create-invalid-status',
          confirmed: false,
        },
        baseScope,
        baseScope.mcpScopes,
      ),
    ).rejects.toThrow(/não permitido/i);

    await expect(
      executor.executeCreateOrder(
        {
          customerName: 'Cliente Novo',
          productName: 'Kit Festa',
          quantity: 1,
          totalPrice: 0,
          deliveryDate: '2099-11-20',
          isExchange: true,
          exchangeItems: [{ name: 'Invalido', quantity: 1, value: 10, status: 'pending' }],
          confirmed: false,
        },
        baseScope,
      ),
    ).rejects.toThrow(/permuta/i);
  });
});
