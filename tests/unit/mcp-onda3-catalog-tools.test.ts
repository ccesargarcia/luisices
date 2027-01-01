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
    expect(writes.find((entry) => entry.ref.name === 'storeProducts')?.data).toMatchObject({
      status: 'hidden', active: false, userId: 'u',
    });
    expect(writes.find((entry) => entry.ref.name === 'storeProducts')?.data).not.toHaveProperty('images');
    expect(writes.find((entry) => entry.ref.name === 'storeProducts')?.data).not.toHaveProperty('galleryRevision');
    expect(writes.find((entry) => entry.ref.name === 'storeProducts')?.data).not.toHaveProperty('imageUrl');
    expect(writes.some((entry) => entry.ref.name === 'mcpIdempotency')).toBe(true);
    expect(writes.find((entry) => entry.ref.name === 'storeSettings')?.data.catalogVersion).toEqual(expect.any(Number));
  });

  it('MCP troca a capa preservando fotos secundárias e recusa HTTP sem alterar o produto', async () => {
    const records = new Map([
      ['userProfiles/u', { role: 'user', active: true, permissions: { storeProducts: { edit: true } } }],
      ['storeProducts/s1', {
        name: 'Produto', galleryRevision: 3, imageUrl: 'https://cdn.luisices.com.br/first.webp',
        images: [
          { id: 'first', url: 'https://cdn.luisices.com.br/first.webp', storagePath: null },
          { id: 'second', url: 'https://cdn.luisices.com.br/second.webp', storagePath: null },
        ],
      }],
      ['storeSettings/public', { catalogVersion: 5 }],
    ]);
    const ref = (path) => ({ path, get: async () => ({ exists: records.has(path), data: () => records.get(path) }) });
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
      runTransaction: async (fn) => fn({
        get: async (documentRef) => ({ exists: records.has(documentRef.path), data: () => records.get(documentRef.path) }),
        update: (documentRef, data) => records.set(documentRef.path, { ...records.get(documentRef.path), ...data }),
        set: (documentRef, data) => records.set(documentRef.path, { ...records.get(documentRef.path), ...data }),
        create: (documentRef, data) => {
          if (records.has(documentRef.path)) throw Object.assign(new Error('exists'), { code: 'already-exists' });
          records.set(documentRef.path, data);
        },
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u', active: true, permissions: { storeProducts: { edit: true } } };
    const updateArgs = {
      productId: 's1', imageUrl: 'https://images.example/new.webp', description: 'Atualizada',
      idempotencyKey: 'mcp-gallery-update-01', confirmed: true,
    };
    await executor.executeUpdateStoreProduct(updateArgs, scope);
    await executor.executeUpdateStoreProduct(updateArgs, scope);
    const product = records.get('storeProducts/s1');
    expect(product.imageUrl).toBe('https://images.example/new.webp');
    expect(product.images.map((image) => image.url)).toEqual([
      'https://images.example/new.webp', 'https://cdn.luisices.com.br/first.webp', 'https://cdn.luisices.com.br/second.webp',
    ]);
    expect(product.galleryRevision).toBe(4);
    expect(product.description).toBe('Atualizada');
    const beforeHttp = structuredClone(product);
    await expect(executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'http://cdn.luisices.com.br/insecure.webp', confirmed: true,
    }, scope)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(records.get('storeProducts/s1')).toEqual(beforeHttp);
    await expect(executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://cdn.luisices.com.br/other.webp', confirmed: true,
    }, scope)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(records.get('storeProducts/s1').galleryRevision).toBe(4);
  });

  it('MCP normaliza e preserva images legado em string[] ao trocar/remover a capa', async () => {
    const legacyImages = ['https://cdn.luisices.com.br/first.webp', 'https://cdn.luisices.com.br/second.webp'];
    const records = new Map([
      ['userProfiles/u', { role: 'user', active: true, permissions: { storeProducts: { edit: true } } }],
      ['storeProducts/s1', { name: 'Produto', imageUrl: legacyImages[0], images: legacyImages, galleryRevision: 1 }],
      ['storeSettings/public', { catalogVersion: 5 }],
    ]);
    const ref = (path) => ({ path, get: async () => ({ exists: records.has(path), data: () => records.get(path) }) });
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
      runTransaction: async (fn) => fn({
        get: async (documentRef) => ({ exists: records.has(documentRef.path), data: () => records.get(documentRef.path) }),
        update: (documentRef, data) => records.set(documentRef.path, { ...records.get(documentRef.path), ...data }),
        set: (documentRef, data) => records.set(documentRef.path, { ...records.get(documentRef.path), ...data }),
        create: (documentRef, data) => records.set(documentRef.path, data),
      }),
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u', active: true, permissions: { storeProducts: { edit: true } } };

    await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: 'https://images.example/new.webp', idempotencyKey: 'legacy-cover-new-1', confirmed: true,
    }, scope);
    const replaced = records.get('storeProducts/s1');
    expect(replaced.images.map((image) => image.url)).toEqual([
      'https://images.example/new.webp', ...legacyImages,
    ]);
    expect(replaced.images[1].id).toMatch(/^legacy-/);

    await executor.executeUpdateStoreProduct({
      productId: 's1', imageUrl: null, idempotencyKey: 'legacy-cover-remove-1', confirmed: true,
    }, scope);
    expect(records.get('storeProducts/s1').images.map((image) => image.url)).toEqual([legacyImages[0], legacyImages[1]]);
  });

  it('MCP replaya a mesma chave após o commit da galeria e falha ao gravar o recibo MCP', async () => {
    const records = new Map([
      ['userProfiles/u', { role: 'user', active: true, permissions: { storeProducts: { edit: true } } }],
      ['storeProducts/s1', { name: 'Produto', galleryRevision: 0, imageUrl: 'https://cdn.luisices.com.br/old.webp' }],
      ['storeSettings/public', { catalogVersion: 1 }],
    ]);
    const ref = (path) => ({ path, get: async () => ({ exists: records.has(path), data: () => records.get(path) }) });
    let transactionCalls = 0;
    const db = {
      doc: ref,
      collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
      runTransaction: async (fn) => {
        transactionCalls += 1;
        if (transactionCalls === 2) throw new Error('simulated lost idempotency receipt write');
        return fn({
          get: async (documentRef) => ({ exists: records.has(documentRef.path), data: () => records.get(documentRef.path) }),
          update: (documentRef, data) => records.set(documentRef.path, { ...records.get(documentRef.path), ...data }),
          set: (documentRef, data) => records.set(documentRef.path, { ...records.get(documentRef.path), ...data }),
          create: (documentRef, data) => {
            if (records.has(documentRef.path)) throw Object.assign(new Error('exists'), { code: 'already-exists' });
            records.set(documentRef.path, data);
          },
        });
      },
    };
    const executor = new AiToolsExecutor({ db });
    const scope = { uid: 'u', active: true, permissions: { storeProducts: { edit: true } } };
    const args = { productId: 's1', imageUrl: 'https://images.example/new.webp', idempotencyKey: 'mcp-gallery-retry-01', confirmed: true };
    await expect(executor.executeUpdateStoreProduct(args, scope)).rejects.toThrow('simulated lost idempotency receipt write');
    const result = await executor.executeUpdateStoreProduct(args, scope);
    expect(result).toMatchObject({ success: true, productId: 's1' });
    expect(records.get('storeProducts/s1').galleryRevision).toBe(1);
    expect(records.get('storeProducts/s1').imageUrl).toBe(args.imageUrl);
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

  describe('create_store_product — guarda contra URL gerenciada como externa (P2 PR #480)', () => {
    const assetId = '0123456789abcdef0123456789abcdef';
    const otherProductPath = `store/products/store_product_other-prod_asset-${assetId}.webp`;
    const newProductPath = `store/products/store_product_new-prod-1_asset-${assetId}.webp`;
    const scope = { uid: 'u', active: true, permissions: { store: true } };

    function makeSpyDb({ docId = 'new-prod-1', initialRecords = new Map() } = {}) {
      const writes = [];
      let transactionCalls = 0;
      const makeRef = (path, id) => ({ path, id: id ?? path.split('/').pop() });
      const db = {
        doc: (path) => makeRef(path),
        collection: (name) => ({
          doc: (id) => makeRef(`${name}/${id || docId}`, id || docId),
        }),
        runTransaction: async (fn) => {
          transactionCalls += 1;
          return fn({
            get: async (r) => ({ exists: initialRecords.has(r.path), data: () => initialRecords.get(r.path) }),
            set: (r, data) => writes.push({ type: 'set', path: r.path, data }),
            update: (r, data) => writes.push({ type: 'update', path: r.path, data }),
            create: (r, data) => writes.push({ type: 'create', path: r.path, data }),
          });
        },
      };
      return { db, writes, getTransactionCalls: () => transactionCalls };
    }

    it('aceita URL externa HTTPS válida como galeria singleton', async () => {
      const { db, writes } = makeSpyDb();
      const executor = new AiToolsExecutor({ db });
      const url = 'https://images.example.com/produtos/caixa.webp';
      const result = await executor.executeCreateStoreProduct({
        name: 'Caixa Externa', price: 25, imageUrl: url, idempotencyKey: 'create-ext-001', confirmed: true,
      }, scope);
      expect(result).toMatchObject({ success: true, productId: 'new-prod-1' });
      const created = writes.find((entry) => entry.path === 'storeProducts/new-prod-1')?.data;
      expect(created.imageUrl).toBe(url);
      expect(created).not.toHaveProperty('images');
      expect(created).not.toHaveProperty('galleryRevision');
    });

    it.each([
      ['CDN prod de outro produto', `https://cdn.luisices.com.br/${otherProductPath}`],
      ['CDN dev de outro produto', `https://cdn-dev.luisices.com.br/${otherProductPath}`],
      ['CDN prod com ponto final', `https://cdn.luisices.com.br./${otherProductPath}`],
      ['CDN dev com ponto final', `https://cdn-dev.luisices.com.br./${otherProductPath}`],
      ['CDN prod não canônica', 'https://cdn.luisices.com.br/legacy/foto.webp'],
      ['CDN prod com percent-encoding malformado', 'https://cdn.luisices.com.br/%E0%A4%A.webp'],
      [
        'Firebase Storage codificado de outro produto',
        `https://firebasestorage.googleapis.com/v0/b/luisices-dev.appspot.com/o/${encodeURIComponent(otherProductPath)}?alt=media`,
      ],
      [
        'Firebase Storage com ponto final e path codificado',
        `https://firebasestorage.googleapis.com./v0/b/luisices-dev.appspot.com/o/${encodeURIComponent(otherProductPath)}?alt=media`,
      ],
      [
        'Firebase Storage sem /o/ válido',
        'https://firebasestorage.googleapis.com/v0/b/luisices-dev.appspot.com/o',
      ],
    ])('rejeita %s sem gravar nada no Firestore', async (_label, url) => {
      const { db, writes, getTransactionCalls } = makeSpyDb();
      const executor = new AiToolsExecutor({ db });
      await expect(executor.executeCreateStoreProduct({
        name: 'Produto Inválido', price: 15, imageUrl: url, idempotencyKey: 'create-bad-001', confirmed: true,
      }, scope)).rejects.toMatchObject({ code: 'invalid-argument' });
      expect(getTransactionCalls()).toBe(0);
      expect(writes).toHaveLength(0);
    });

    it('rejeita path canônico tombstonado sem criar documento, recibo nem alterar catalogVersion', async () => {
      const { tombstoneId } = require('../../functions/orders/storeProductGalleryCore.js');
      const tombPath = `storeProductGalleryTombstones/${tombstoneId(newProductPath)}`;
      const { db, writes } = makeSpyDb({
        docId: 'new-prod-1',
        initialRecords: new Map([[tombPath, { storagePath: newProductPath, status: 'pending' }]]),
      });
      const executor = new AiToolsExecutor({ db });
      const url = `https://cdn.luisices.com.br/${newProductPath}`;
      await expect(executor.executeCreateStoreProduct({
        name: 'Produto Tombstone', price: 15, imageUrl: url, idempotencyKey: 'create-tomb-001', confirmed: true,
      }, scope)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(writes).toHaveLength(0);
    });

    it('rejeita URL Firebase Storage de bucket divergente sem gravar nada', async () => {
      const { db, writes, getTransactionCalls } = makeSpyDb({ docId: 'new-prod-1' });
      const executor = new AiToolsExecutor({ db, storageBucketName: 'luisices-prod.appspot.com' });
      const url = `https://firebasestorage.googleapis.com/v0/b/other-bucket.appspot.com/o/${encodeURIComponent(newProductPath)}?alt=media`;
      await expect(executor.executeCreateStoreProduct({
        name: 'Produto Bucket Errado', price: 15, imageUrl: url, idempotencyKey: 'create-bkt-001', confirmed: true,
      }, scope)).rejects.toMatchObject({ code: 'invalid-argument' });
      expect(getTransactionCalls()).toBe(0);
      expect(writes).toHaveLength(0);
    });
  });

});
