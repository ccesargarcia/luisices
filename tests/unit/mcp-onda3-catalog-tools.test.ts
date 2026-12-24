import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AiToolsExecutor } = require('../../functions/ai/tools.js');

describe('MCP Onda 3: catálogo e pedidos da lojinha', () => {
  it('bloqueia lista de produtos sem permissão de leitura', async () => {
    const executor = new AiToolsExecutor({ db: { collection: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }) } });
    await expect(executor.executeListProducts({}, { uid: 'u', active: true, permissions: {} })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('não amplia a permissão de produtos da vitrine para ler ou alterar pedidos recebidos', async () => {
    const executor = new AiToolsExecutor({ db: { collection: () => { throw new Error('acesso ao banco não deve ocorrer'); } } });
    const scope = { uid: 'funcionario', active: true, permissions: { storeProducts: { view: true, edit: true } } };
    await expect(executor.executeListCatalogOrders({}, scope)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(executor.executeUpdateCatalogOrderStatus({ catalogOrderId: 'c1', status: 'in_contact', idempotencyKey: 'catalog-status-2', confirmed: true }, scope)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(executor.executeConvertCatalogOrderToOrder({ catalogOrderId: 'c1', customerName: 'Cliente', deliveryDate: '2099-01-01', idempotencyKey: 'catalog-convert-2', confirmed: true }, { ...scope, mcpScopes: ['store:write', 'orders:create'], permissions: { ...scope.permissions, orders: { create: true } } })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('cria produto de vitrine com active e status coerentes e idempotência', async () => {
    const writes = [];
    const db = {
      collection: (name) => ({ doc: (id) => ({ name, id }) }),
      runTransaction: async (fn) => fn({
        get: async () => ({ exists: false }),
        set: (ref, data) => writes.push({ ref, data }),
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeCreateStoreProduct({
      name: 'Cartão', price: 3.5, status: 'hidden', idempotencyKey: 'store-create-01', confirmed: true,
    }, { uid: 'u', active: true, permissions: { store: true } });
    expect(result).toMatchObject({ success: true, status: 'hidden', active: false });
    expect(writes.find((entry) => entry.ref.name === 'storeProducts')?.data).toMatchObject({ status: 'hidden', active: false, userId: 'u' });
    expect(writes.some((entry) => entry.ref.name === 'mcpIdempotency')).toBe(true);
    expect(writes.find((entry) => entry.ref.name === 'storeSettings')?.data.catalogVersion).toEqual(expect.any(Number));
  });

  it('converte preço legado dentro da transação e marca o pedido como convertido uma única vez', async () => {
    const records = new Map([
      ['catalogOrders/c1', { status: 'received', verifiedByServer: false, subtotal: 1, items: [{ productId: 'p1', productName: 'Caixa', quantity: 2, price: 0.5, customName: 'Ana' }] }],
      ['storeProducts/p1', { name: 'Caixa', price: 12.5 }],
      ['users/u1/metadata/counters', { orderCounter: 4 }],
    ]);
    const writes = [];
    const ref = (path) => ({ path, id: path.split('/').pop() });
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(name + '/' + (id || 'order1')) }),
      runTransaction: async (fn) => fn({
        get: async (r) => ({ exists: records.has(r.path), data: () => records.get(r.path) }),
        set: (r, data) => { writes.push({ type: 'set', ref: r, data }); records.set(r.path, data); },
        update: (r, data) => { writes.push({ type: 'update', ref: r, data }); records.set(r.path, { ...records.get(r.path), ...data }); },
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u1', active: true, mcpScopes: ['store:write', 'orders:create'], permissions: { store: true, orders: { create: true } } };
    const args = { catalogOrderId: 'c1', customerName: 'Cliente', customerPhone: '', deliveryDate: '2099-01-01', idempotencyKey: 'catalog-convert-1', confirmed: true };
    const result = await executor.executeConvertCatalogOrderToOrder(args, scope);
    expect(result).toMatchObject({ success: true, totalPrice: 25 });
    expect(records.get('orders/order1')).toMatchObject({ price: 25, items: [{ unitPrice: 12.5, price: 25 }] });
    // Origem lojinha persistida de ponta a ponta na conversão (gate dos avisos de WhatsApp).
    expect(records.get('orders/order1')).toMatchObject({ source: 'store', catalogOrderId: 'c1' });
    expect(records.get('salesLedger/order1')).toMatchObject({ amount: 25 });
    expect(records.get('orders/order1').createdAt).toBeInstanceOf(Date);
    expect(records.get('orders/order1').updatedAt).toBeInstanceOf(Date);
    expect(records.get('salesLedger/order1').createdAt).toBeInstanceOf(Date);
    expect(records.get('salesLedger/order1').updatedAt).toBeInstanceOf(Date);
    expect(records.get('catalogOrders/c1')).toMatchObject({ status: 'converted', convertedOrderId: 'order1' });
    expect(records.get('orders/order1').notes).toContain('Personalização: Ana');
    expect(writes.filter((entry) => entry.ref.path === 'orders/order1')).toHaveLength(1);
  });

  it('aplica o filtro de status antes do limite para incluir pedidos correspondentes mais antigos', async () => {
    const events = [];
    const docs = [
      { id: 'new-converted', data: () => ({ status: 'converted', createdAt: new Date('2026-12-02') }) },
      { id: 'old-received', data: () => ({ status: 'received', createdAt: new Date('2026-12-01') }) },
    ];
    const db = {
      collection: () => ({
        where(field, operator, value) {
          events.push(['where', field, operator, value]);
          return this;
        },
        orderBy(field, direction) {
          events.push(['orderBy', field, direction]);
          return this;
        },
        limit(value) {
          events.push(['limit', value]);
          return this;
        },
        async get() {
          const statusEvent = events.find(([kind]) => kind === 'where');
          const limitEvent = events.find(([kind]) => kind === 'limit');
          const matchingDocs = statusEvent ? docs.filter((doc) => doc.data()[statusEvent[1]] === statusEvent[3]) : docs;
          return { docs: matchingDocs.slice(0, limitEvent[1]) };
        },
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeListCatalogOrders({ status: 'received', limit: 1 }, { uid: 'u', active: true, permissions: { store: true } });

    expect(result.orders.map((order) => order.id)).toEqual(['old-received']);
    expect(events.map(([kind]) => kind)).toEqual(['where', 'orderBy', 'limit']);
  });

  it('limita as observações do pedido convertido ao contrato de 1.000 caracteres', async () => {
    const records = new Map([['catalogOrders/c1', {
      status: 'received', verifiedByServer: true, subtotal: 1, orderCode: 'LJ-001',
      customerNotes: 'A'.repeat(1000),
      items: [{ productId: 'p1', productName: 'Caixa', quantity: 1, price: 1, customName: 'Ana' }],
    }], ['users/u1/metadata/counters', { orderCounter: 0 }]]);
    const ref = (path) => ({ path, id: path.split('/').pop() });
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(`${name}/${id || 'order1'}`) }),
      runTransaction: async (fn) => fn({
        get: async (r) => ({ exists: records.has(r.path), data: () => records.get(r.path) }),
        set: (r, data) => records.set(r.path, data),
        update: (r, data) => records.set(r.path, { ...records.get(r.path), ...data }),
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u1', active: true, mcpScopes: ['store:write', 'orders:create'], permissions: { store: true, orders: { create: true } } };
    await executor.executeConvertCatalogOrderToOrder({
      catalogOrderId: 'c1', customerName: 'Cliente', deliveryDate: '2099-01-01', idempotencyKey: 'catalog-convert-long-notes', confirmed: true,
    }, scope);

    const orderNotes = records.get('orders/order1').notes;
    expect(orderNotes.length).toBeLessThanOrEqual(1000);
    expect(orderNotes).toContain('[Origem: Lojinha Online • Código LJ-001]');
    expect(orderNotes).toContain('Observações do cliente:');
    expect(records.get('catalogOrders/c1').customerNotes).toHaveLength(1000);
  });

  it('converte pedido da lojinha com 20 itens (novo teto de conversão)', async () => {
    const records = new Map([
      ['catalogOrders/c1', {
        status: 'received', verifiedByServer: true, subtotal: 20,
        items: Array.from({ length: 20 }, (_, index) => ({ productId: `p${index}`, productName: `Item ${index}`, quantity: 1, price: 1 })),
      }],
      ['users/u1/metadata/counters', { orderCounter: 0 }],
    ]);
    const ref = (path) => ({ path, id: path.split('/').pop() });
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(`${name}/${id || 'order1'}`) }),
      runTransaction: async (fn) => fn({
        get: async (r) => ({ exists: records.has(r.path), data: () => records.get(r.path) }),
        set: (r, data) => records.set(r.path, data),
        update: (r, data) => records.set(r.path, { ...records.get(r.path), ...data }),
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u1', active: true, mcpScopes: ['store:write', 'orders:create'], permissions: { store: true, orders: { create: true } } };
    const result = await executor.executeConvertCatalogOrderToOrder({
      catalogOrderId: 'c1', customerName: 'Cliente', deliveryDate: '2099-01-01', idempotencyKey: 'catalog-convert-20', confirmed: true,
    }, scope);
    expect(result).toMatchObject({ success: true });
    expect(records.get('orders/order1').items).toHaveLength(20);
    expect(records.get('catalogOrders/c1')).toMatchObject({ status: 'converted', convertedOrderId: 'order1' });
  });

  it('recusa converter mais de 20 itens antes de gravar ou vincular o pedido', async () => {
    const records = new Map([['catalogOrders/c1', {
      status: 'received', verifiedByServer: true, subtotal: 21,
      items: Array.from({ length: 21 }, (_, index) => ({ productId: `p${index}`, productName: `Item ${index}`, quantity: 1, price: 1 })),
    }]]);
    const writes = [];
    const ref = (path) => ({ path, id: path.split('/').pop() });
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
      runTransaction: async (fn) => fn({
        get: async (r) => ({ exists: records.has(r.path), data: () => records.get(r.path) }),
        set: (...args) => writes.push(args),
        update: (...args) => writes.push(args),
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u1', active: true, mcpScopes: ['store:write', 'orders:create'], permissions: { store: true, orders: { create: true } } };
    await expect(executor.executeConvertCatalogOrderToOrder({
      catalogOrderId: 'c1', customerName: 'Cliente', deliveryDate: '2099-01-01', idempotencyKey: 'catalog-convert-many', confirmed: true,
    }, scope)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(writes).toHaveLength(0);
  });

  it('cria produto interno com proprietário e recibo idempotente', async () => {
    const writes = [];
    const db = { collection: (name) => ({ doc: (id) => ({ name, id: id || 'p1' }) }), runTransaction: async (fn) => fn({ get: async () => ({ exists: false }), set: (ref, data) => writes.push({ ref, data }) }) };
    const executor = new AiToolsExecutor({ db });
    const result = await executor.executeCreateProduct({ name: 'Planner', unitPrice: 10, idempotencyKey: 'product-create-1', confirmed: true }, { uid: 'u', active: true, permissions: { products: { create: true } } });
    expect(result.product).toMatchObject({ name: 'Planner', unitPrice: 10 });
    expect(writes.find((entry) => entry.ref.name === 'products').data.userId).toBe('u');
    expect(writes.filter((entry) => entry.ref.name === 'mcpIdempotency')).toHaveLength(1);
  });

  it('edita produto interno no tenant e rejeita preço com fração de centavo', async () => {
    let saved;
    const ref = { get: async () => ({ exists: true, data: () => ({ userId: 'u', name: 'Planner' }) }), update: async (data) => { saved = data; } };
    const executor = new AiToolsExecutor({ db: { collection: () => ({ doc: () => ref }) } });
    await executor.executeUpdateProduct({ productId: 'p1', unitPrice: 12.5, confirmed: true }, { uid: 'u', active: true, permissions: { products: { edit: true } } });
    expect(saved.unitPrice).toBe(12.5);
    await expect(executor.executeUpdateProduct({ productId: 'p1', unitPrice: 2.555, confirmed: true }, { uid: 'u', active: true, permissions: { products: { edit: true } } })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('permite edição delegada e sincroniza status/cache em atualização e alternância da vitrine', async () => {
    const writes = [];
    const product = { userId: 'outro-usuario', status: 'active', active: true };
    const db = {
      collection: (name) => ({ doc: (id) => ({ name, id }) }),
      runTransaction: async (fn) => fn({
        get: async () => ({ exists: true, data: () => product }),
        update: (_ref, data) => { writes.push({ name: 'storeProducts', data }); Object.assign(product, data); },
        set: (ref, data) => writes.push({ name: ref.name, data }),
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u', active: true, permissions: { storeProducts: { edit: true } } };
    await executor.executeUpdateStoreProduct({ productId: 's1', status: 'paused', confirmed: true }, scope);
    expect(writes.find((entry) => entry.name === 'storeProducts')?.data).toMatchObject({ status: 'paused', active: true });
    await executor.executeToggleStoreProductStatus({ productId: 's1', status: 'hidden', confirmed: true }, scope);
    expect(writes.filter((entry) => entry.name === 'storeProducts').at(-1)?.data).toMatchObject({ status: 'hidden', active: false });
    expect(writes.filter((entry) => entry.name === 'storeSettings')).toHaveLength(2);
  });

  it('bloqueia alteração do status de pedido já convertido', async () => {
    const records = new Map([['catalogOrders/c1', { status: 'converted', convertedOrderId: 'o1' }]]);
    const ref = (path) => ({ path, id: path.split('/').pop() });
    const db = { collection: (name) => ({ doc: (id) => ref(name + '/' + id) }), runTransaction: async (fn) => fn({ get: async (r) => ({ exists: records.has(r.path), data: () => records.get(r.path) }), set: () => {}, update: () => { throw new Error('não deveria atualizar'); } }) };
    const executor = new AiToolsExecutor({ db });
    await expect(executor.executeUpdateCatalogOrderStatus({ catalogOrderId: 'c1', status: 'cancelled', idempotencyKey: 'catalog-status-1', confirmed: true }, { uid: 'u', active: true, permissions: { store: true } })).rejects.toMatchObject({ code: 'failed-precondition' });
  });

});
