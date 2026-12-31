import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const backendRequire = createRequire(new URL('../../functions/package.json', import.meta.url));

const firebaseApp = backendRequire('firebase-admin/app');
if (firebaseApp.getApps().length === 0) {
  firebaseApp.initializeApp({ projectId: 'demo-luisices-unit' });
}

const { AiToolsExecutor } = require('../../functions/ai/tools.js');
const { AiDataRepositories } = require('../../functions/ai/repositories.js');
const { executeScopedToolByName } = require('../../functions/mcp/endpoint.js');

function createInMemoryDb(initialRecords: Array<[string, any]> = []) {
  const records = new Map<string, any>(initialRecords);
  let nextId = 0;

  const makeSnapshot = (path: string) => ({
    id: path.split('/').at(-1)!,
    path,
    ref: makeDocRef(path),
    exists: records.has(path),
    data: () => records.get(path),
  });

  const makeDocRef = (path: string): any => ({
    id: path.split('/').at(-1)!,
    path,
    get: async () => makeSnapshot(path),
    collection: (subName: string) => makeCollection(`${path}/${subName}`),
  });

  const makeCollection = (collPath: string): any => ({
    doc: (id?: string) => makeDocRef(`${collPath}/${id || `generated-${++nextId}`}`),
    where: (field: string, _op: string, value: any) => ({
      limit: (_count: number) => ({
        get: async () => {
          const docs = [...records.entries()]
            .filter(([path, data]) => {
              if (!path.startsWith(`${collPath}/`)) return false;
              const rest = path.slice(collPath.length + 1);
              return !rest.includes('/') && data?.[field] === value;
            })
            .map(([path]) => makeSnapshot(path));
          return {
            empty: docs.length === 0,
            docs,
          };
        },
      }),
    }),
  });

  const db: any = {
    collection: (name: string) => makeCollection(name),
    doc: (path: string) => makeDocRef(path),
    runTransaction: vi.fn(async (callback: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => makeSnapshot(ref.path),
        set: (ref: any, data: any, options?: { merge?: boolean }) => {
          if (options?.merge && records.has(ref.path)) {
            records.set(ref.path, { ...records.get(ref.path), ...data });
          } else {
            records.set(ref.path, data);
          }
        },
        create: (ref: any, data: any) => {
          records.set(ref.path, data);
        },
        update: (ref: any, data: any) => {
          const existing = records.get(ref.path) || {};
          records.set(ref.path, { ...existing, ...data });
        },
      };
      return callback(tx);
    }),
  };

  return { db, records };
}

function createMockRes() {
  const res: any = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.setHeader = (key: string, value: string) => { res.headers[key.toLowerCase()] = value; return res; };
  res.getHeader = (key: string) => res.headers[key.toLowerCase()];
  res.removeHeader = (key: string) => { delete res.headers[key.toLowerCase()]; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; res.emit('finish'); return res; };
  res.send = (body: unknown) => { res.body = body; res.emit('finish'); return res; };
  res.end = (body?: unknown) => { if (body !== undefined) res.body = body; res.emit('finish'); return res; };
  return res;
}

describe('MCP Onda 1: Paridade de Pedidos, Brindes, Permuta, Ciclo de Vida e Widgets', () => {
  const fullScope = {
    uid: 'owner',
    isAdmin: false,
    permissions: { orders: { view: true, create: true, edit: true } },
    mcpScopes: ['orders:read', 'orders:draft', 'orders:create', 'orders:update', 'payments:write'],
  };

  describe('1. create_order com múltiplos items[], isGift, isExchange e paymentEvents', () => {
    let db: any;
    let records: Map<string, any>;
    let executor: any;

    beforeEach(() => {
      ({ db, records } = createInMemoryDb());
      const repos = new AiDataRepositories(db);
      repos.getScopedCustomers = vi.fn(async () => ({ customers: [] })) as any;
      executor = new AiToolsExecutor(repos);
    });

    it('cria pedido com múltiplos items[] incluindo brinde (isGift) com unitPrice === 0', async () => {
      const result = await executeScopedToolByName(executor, 'create_order', {
        customerName: 'Maria Clara',
        deliveryDate: '2099-12-20',
        items: [
          { name: 'Caixa Milk Luxo', quantity: 10, unitPrice: 12.5 },
          { name: 'Tag Agradecimento', quantity: 10, unitPrice: 0, isGift: true },
        ],
        idempotencyKey: 'onda1-create-multi-gift-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(result).toMatchObject({
        success: true,
        orderId: 'generated-1',
        totalPrice: 125,
        remainingAmount: 125,
      });

      const created = records.get('orders/generated-1');
      expect(created).toMatchObject({
        quantity: 20,
        totalPrice: 125,
        pricingMode: 'items',
        isExchange: false,
        items: [
          { name: 'Caixa Milk Luxo', quantity: 10, unitPrice: 12.5, price: 125 },
          { name: 'Tag Agradecimento', quantity: 10, unitPrice: 0, price: 0, isGift: true },
        ],
      });
    });

    it('bloqueia pedido 100% brinde quando !isExchange e exige unitPrice === 0 para brinde', async () => {
      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Maria Clara',
        deliveryDate: '2099-12-20',
        items: [
          { name: 'Tag Brinde', quantity: 5, unitPrice: 0, isGift: true },
        ],
        idempotencyKey: 'onda1-create-all-gift-blocked',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
        message: expect.stringContaining('pelo menos um item cobrado'),
      });

      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Maria Clara',
        deliveryDate: '2099-12-20',
        items: [
          { name: 'Caixa Milk', quantity: 5, unitPrice: 10 },
          { name: 'Tag Brinde', quantity: 5, unitPrice: 2, isGift: true },
        ],
        idempotencyKey: 'onda1-create-gift-nonzero-blocked',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
        message: expect.stringContaining('brinde não podem ter valor'),
      });
    });

    it('zera payment e salesLedger quando isExchange: true (mesmo com itens 100% brinde ou sinal informado)', async () => {
      const result = await executeScopedToolByName(executor, 'create_order', {
        customerName: 'Parceira Foto',
        deliveryDate: '2099-12-22',
        items: [
          { name: 'Topo de Bolo Parceria', quantity: 1, unitPrice: 0, isGift: true },
        ],
        isExchange: true,
        exchangeItems: [{ name: 'Ensaio Fotográfico', quantity: 1, value: 300 }],
        exchangeNotes: 'Permuta de divulgação',
        paidAmount: 50,
        idempotencyKey: 'onda1-create-exchange-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(result).toMatchObject({
        success: true,
        isExchange: true,
        totalPrice: 0,
        paidAmount: 0,
        remainingAmount: 0,
        paymentStatus: 'paid',
      });

      const orderDoc = records.get('orders/generated-1');
      const saleDoc = records.get('salesLedger/generated-1');
      expect(orderDoc.isExchange).toBe(true);
      expect(orderDoc.exchangeItems).toEqual([
        { name: 'Ensaio Fotográfico', quantity: 1, value: 300, status: 'promised' },
      ]);
      expect(orderDoc.payment).toMatchObject({
        status: 'paid',
        method: null,
        totalAmount: 0,
        paidAmount: 0,
        remainingAmount: 0,
      });
      expect(saleDoc).toMatchObject({
        isExchange: true,
        amount: 0,
        paidAmount: 0,
        paymentStatus: 'paid',
      });
      const paymentEvents = [...records.keys()].filter((p) => p.includes('/paymentEvents/'));
      expect(paymentEvents).toHaveLength(0);
    });

    it('grava subcoleção paymentEvents quando paidAmount > 0 e !isExchange', async () => {
      const result = await executeScopedToolByName(executor, 'create_order', {
        customerName: 'Ana Paula',
        deliveryDate: '2099-12-25',
        items: [{ name: 'Kit Festa', quantity: 1, unitPrice: 200 }],
        paidAmount: 80,
        paymentMethod: 'pix',
        idempotencyKey: 'onda1-create-payment-event-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(result).toMatchObject({
        success: true,
        totalPrice: 200,
        paidAmount: 80,
        remainingAmount: 120,
        paymentStatus: 'partial',
      });

      const eventEntries = [...records.entries()].filter(([path]) => path.startsWith('orders/generated-1/paymentEvents/'));
      expect(eventEntries).toHaveLength(1);
      expect(eventEntries[0][1]).toMatchObject({
        type: 'payment',
        amount: 80,
        method: 'pix',
        actorUid: 'owner',
        source: 'createOrder',
      });
    });
  });

  describe('2. update_order e add_order_item com isGift e isExchange', () => {
    it('update_order atualiza items[] com isGift e converte pedido comum para isExchange: true zerando payment/salesLedger', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-1', {
          orderNumber: '#2026-0100',
          userId: 'owner',
          customerName: 'Cliente Edição',
          productName: 'Caixa Milk',
          quantity: 10,
          price: 100,
          totalPrice: 100,
          items: [{ name: 'Caixa Milk', quantity: 10, unitPrice: 10, price: 100 }],
          isExchange: false,
          status: 'pending',
          version: 1,
          deliveryDate: '2099-11-10',
          payment: { status: 'pending', totalAmount: 100, paidAmount: 0, remainingAmount: 100 },
        }],
        ['salesLedger/ord-1', {
          id: 'ord-1',
          orderId: 'ord-1',
          amount: 100,
          isExchange: false,
          paymentStatus: 'pending',
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      // Bloqueia 100% brinde quando !isExchange
      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0100',
        expectedVersion: 1,
        items: [{ name: 'Brinde Único', quantity: 2, unitPrice: 0, isGift: true }],
        confirmed: true,
        idempotencyKey: 'onda1-update-all-gift-fail',
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({ code: 'invalid-argument' });

      // Atualiza com item cobrado + brinde e ativa permuta (isExchange: true)
      const updated = await executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0100',
        expectedVersion: 1,
        items: [
          { existingIndex: 0, name: 'Caixa Milk', quantity: 10, unitPrice: 10 },
          { name: 'Tag Brinde', quantity: 10, unitPrice: 0, isGift: true },
        ],
        isExchange: true,
        exchangeItems: [{ name: 'Divulgação Reels', quantity: 1 }],
        confirmed: true,
        idempotencyKey: 'onda1-update-gift-exchange-ok',
      }, fullScope, fullScope.mcpScopes);

      expect(updated).toMatchObject({ success: true, version: 2 });
      const storedOrder = records.get('orders/ord-1');
      const storedSale = records.get('salesLedger/ord-1');
      expect(storedOrder.isExchange).toBe(true);
      expect(storedOrder.items).toHaveLength(2);
      expect(storedOrder.items[1]).toMatchObject({ name: 'Tag Brinde', unitPrice: 0, price: 0, isGift: true });
      expect(storedOrder.payment).toMatchObject({ status: 'paid', totalAmount: 0, remainingAmount: 0 });
      expect(storedSale).toMatchObject({ isExchange: true, amount: 0, paymentStatus: 'paid' });
    });

    it('add_order_item adiciona item brinde (isGift: true) preservando itens existentes e validando unitPrice === 0', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-2', {
          orderNumber: '#2026-0101',
          userId: 'owner',
          customerName: 'Cliente Item',
          productName: 'Topo de Bolo',
          quantity: 1,
          price: 60,
          totalPrice: 60,
          items: [{ name: 'Topo de Bolo', quantity: 1, unitPrice: 60, price: 60 }],
          isExchange: false,
          status: 'pending',
          version: 2,
          deliveryDate: '2099-11-15',
          payment: { status: 'pending', totalAmount: 60, paidAmount: 0, remainingAmount: 60 },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await expect(executeScopedToolByName(executor, 'add_order_item', {
        orderNumber: '#2026-0101',
        name: 'Adesivo Brinde',
        quantity: 5,
        unitPrice: 3,
        isGift: true,
        expectedVersion: 2,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({ code: 'invalid-argument' });

      const added = await executeScopedToolByName(executor, 'add_order_item', {
        orderNumber: '#2026-0101',
        name: 'Adesivo Brinde',
        quantity: 5,
        isGift: true,
        expectedVersion: 2,
        confirmed: true,
        idempotencyKey: 'onda1-add-gift-item-ok',
      }, fullScope, fullScope.mcpScopes);

      expect(added).toMatchObject({ success: true, version: 3 });
      const storedOrder = records.get('orders/ord-2');
      expect(storedOrder.items).toEqual([
        { name: 'Topo de Bolo', quantity: 1, unitPrice: 60, price: 60 },
        { name: 'Adesivo Brinde', quantity: 5, unitPrice: 0, price: 0, isGift: true },
      ]);
      expect(storedOrder.totalPrice).toBe(60);
      expect(storedOrder.quantity).toBe(6);
    });
  });

  describe('3. update_order_status com cancelled e reabertura', () => {
    it('cancela pedido com cancelReason e permite reabertura para in-progress limpando cancelReason/cancelledAt', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-3', {
          orderNumber: '#2026-0102',
          userId: 'owner',
          customerName: 'Cliente Cancelamento',
          status: 'in-progress',
          version: 1,
          isArchived: true,
          archivedAt: '2026-10-01T00:00:00.000Z',
          archivedBy: 'owner',
        }],
        ['salesLedger/ord-3', { id: 'ord-3', status: 'in-progress' }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const cancelled = await executeScopedToolByName(executor, 'update_order_status', {
        orderNumber: '#2026-0102',
        status: 'cancelled',
        cancelReason: 'Cliente desistiu do evento',
        expectedVersion: 1,
        idempotencyKey: 'onda1-cancel-order-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(cancelled).toMatchObject({
        success: true,
        status: 'cancelled',
        cancelReason: 'Cliente desistiu do evento',
        version: 2,
      });
      expect(records.get('orders/ord-3')).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Cliente desistiu do evento',
        isArchived: false,
        archivedAt: null,
      });
      expect(records.get('salesLedger/ord-3').status).toBe('cancelled');

      // Reabertura de cancelled -> in-progress
      const reopened = await executeScopedToolByName(executor, 'update_order_status', {
        orderNumber: '#2026-0102',
        status: 'in-progress',
        expectedVersion: 2,
        idempotencyKey: 'onda1-reopen-order-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(reopened).toMatchObject({
        success: true,
        status: 'in-progress',
        version: 3,
      });
      expect(records.get('orders/ord-3')).toMatchObject({
        status: 'in-progress',
        cancelReason: null,
        cancelledAt: null,
      });
    });
  });

  describe('4. archive_order e unarchive_order com gate completed + paid', () => {
    it('bloqueia arquivamento quando não está completed ou quando pagamento não está paid', async () => {
      const { db } = createInMemoryDb([
        ['orders/ord-pending', {
          orderNumber: '#2026-0201', userId: 'owner', status: 'in-progress', version: 1,
          payment: { status: 'paid' },
        }],
        ['orders/ord-unpaid', {
          orderNumber: '#2026-0202', userId: 'owner', status: 'completed', version: 1,
          payment: { status: 'partial' },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await expect(executeScopedToolByName(executor, 'archive_order', {
        orderNumber: '#2026-0201',
        expectedVersion: 1,
        idempotencyKey: 'onda1-archive-not-completed',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: expect.stringContaining('Conclua o pedido antes de arquivar'),
      });

      await expect(executeScopedToolByName(executor, 'archive_order', {
        orderNumber: '#2026-0202',
        expectedVersion: 1,
        idempotencyKey: 'onda1-archive-not-paid',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: expect.stringContaining('pagamento ainda está pendente'),
      });
    });

    it('arquiva pedido completed + paid e permite desarquivar com unarchive_order', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-ok', {
          orderNumber: '#2026-0203', userId: 'owner', customerName: 'Cliente OK',
          status: 'completed', version: 1, isArchived: false,
          payment: { status: 'paid' },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const archived = await executeScopedToolByName(executor, 'archive_order', {
        orderNumber: '#2026-0203',
        expectedVersion: 1,
        idempotencyKey: 'onda1-archive-ok',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(archived).toMatchObject({
        success: true,
        orderNumber: '#2026-0203',
        isArchived: true,
        version: 2,
      });
      expect(records.get('orders/ord-ok')).toMatchObject({
        isArchived: true,
        archivedBy: 'owner',
        version: 2,
      });

      const unarchived = await executeScopedToolByName(executor, 'unarchive_order', {
        orderNumber: '#2026-0203',
        expectedVersion: 2,
        idempotencyKey: 'onda1-unarchive-ok',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(unarchived).toMatchObject({
        success: true,
        orderNumber: '#2026-0203',
        isArchived: false,
        version: 3,
      });
      expect(records.get('orders/ord-ok')).toMatchObject({
        isArchived: false,
        archivedAt: null,
        archivedBy: null,
        version: 3,
      });
    });
  });

  describe('5. MCP Apps Widgets: get_order_form, resources/list e resources/read', () => {
    const endpointPath = require.resolve('../../functions/mcp/endpoint.js');
    const authPath = require.resolve('../../functions/mcp/auth.js');
    let savedEndpointCache: NodeModule | undefined;
    let savedAuthCache: NodeModule | undefined;
    let endpointWithMockAuth: any;
    let activeScopes: string[] = ['orders:draft', 'orders:update'];

    beforeAll(() => {
      savedEndpointCache = require.cache[endpointPath];
      savedAuthCache = require.cache[authPath];

      const authModule = require(authPath);
      vi.spyOn(authModule, 'validateMcpRequest').mockImplementation(async () => ({
        success: true,
        keyData: { userId: 'owner', scopes: activeScopes },
        scope: { uid: 'owner', isAdmin: false, mcpScopes: activeScopes },
        keyHash: createHash('sha256').update('unit-test-token').digest('hex'),
      }));

      delete require.cache[endpointPath];
      endpointWithMockAuth = require(endpointPath);
    });

    afterAll(() => {
      delete require.cache[endpointPath];
      if (savedEndpointCache) require.cache[endpointPath] = savedEndpointCache;
      if (savedAuthCache) require.cache[authPath] = savedAuthCache;
      vi.restoreAllMocks();
    });

    it('tools/list anuncia os URIs versionados dos widgets de criação e edição de pedido', async () => {
      activeScopes = ['orders:draft', 'orders:update'];
      const res = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 10, method: 'tools/list' } },
        res,
      );

      expect(res.statusCode).toBe(200);
      const tools = res.body.result.tools as Array<any>;
      const createFormTool = tools.find((t) => t.name === 'get_order_form');
      const editFormTool = tools.find((t) => t.name === 'get_order_edit_form');
      const listTool = tools.find((t) => t.name === 'query_orders_view');

      expect(createFormTool._meta).toEqual({
        ui: { resourceUri: 'ui://luisices/order-create/v6.html' },
        'openai/outputTemplate': 'ui://luisices/order-create/v6.html',
      });
      expect(editFormTool._meta).toEqual({
        ui: { resourceUri: 'ui://luisices/order-edit/v6.html' },
        'openai/outputTemplate': 'ui://luisices/order-edit/v6.html',
      });
      expect(listTool).toBeUndefined();
    });

    it('associa a consulta de pedidos ao widget de leitura e protege o recurso com orders:read', async () => {
      activeScopes = ['orders:read'];
      const toolsRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 18, method: 'tools/list' } },
        toolsRes,
      );
      const listTool = (toolsRes.body.result.tools as Array<any>).find((tool) => tool.name === 'query_orders_view');
      expect(listTool._meta).toEqual({
        ui: { resourceUri: 'ui://luisices/order-list/v2.html' },
        'openai/outputTemplate': 'ui://luisices/order-list/v2.html',
      });

      const listRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 19, method: 'resources/list' } },
        listRes,
      );
      expect((listRes.body.result.resources as Array<any>).map((resource) => resource.uri)).toContain('ui://luisices/order-list/v2.html');

      const readRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri: 'ui://luisices/order-list/v2.html' } } },
        readRes,
      );
      expect(readRes.body.result.contents[0]).toMatchObject({
        uri: 'ui://luisices/order-list/v2.html',
        mimeType: 'text/html;profile=mcp-app',
        _meta: { 'openai/ui': { availableDisplayModes: ['inline'] } },
      });
      expect(readRes.body.result.contents[0].text).toContain('ui/notifications/tool-result');

      activeScopes = ['orders:update'];
      const deniedRead = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 21, method: 'resources/read', params: { uri: 'ui://luisices/order-list/v2.html' } } },
        deniedRead,
      );
      expect(deniedRead.body.error).toMatchObject({ code: -32003 });
    });

    it('resources/list e resources/read retornam os widgets de pedido conforme os escopos', async () => {
      activeScopes = ['orders:draft', 'orders:update'];
      const listRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 11, method: 'resources/list' } },
        listRes,
      );

      expect(listRes.statusCode).toBe(200);
      const resources = listRes.body.result.resources as Array<any>;
      expect(resources.map((r) => r.uri)).toEqual([
        'ui://luisices/order-edit/v6.html',
        'ui://luisices/order-create/v6.html',
      ]);

      for (const uri of ['ui://luisices/order-create/v6.html', 'ui://luisices/order-edit/v6.html']) {
        const readRes = createMockRes();
        await endpointWithMockAuth.chatGptToolsEndpoint(
          { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 12, method: 'resources/read', params: { uri } } },
          readRes,
        );
        expect(readRes.statusCode).toBe(200);
        expect(readRes.body.result.contents[0]).toMatchObject({
          uri,
          mimeType: 'text/html;profile=mcp-app',
          text: expect.stringContaining('<!doctype html>'),
          _meta: {
            ui: { prefersBorder: true, domain: expect.stringMatching(/^https:\/\//) },
            'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] },
          },
        });
      }

      // Escopo restrito: sem orders:update nega a leitura do widget de edição.
      activeScopes = ['orders:draft'];
      const deniedReadRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        {
          method: 'POST',
          path: '/mcp',
          headers: {},
          body: { jsonrpc: '2.0', id: 13, method: 'resources/read', params: { uri: 'ui://luisices/order-edit/v6.html' } },
        },
        deniedReadRes,
      );
      expect(deniedReadRes.body.error).toMatchObject({ code: -32003 });
    });

    it('publica e protege os widgets de orçamento e pagamento com os escopos de escrita existentes', async () => {
      activeScopes = ['orders:draft', 'orders:update', 'quotes:write', 'payments:write'];
      const toolsRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 14, method: 'tools/list' } },
        toolsRes,
      );
      const tools = toolsRes.body.result.tools as Array<any>;
      expect(tools.find((t) => t.name === 'get_quote_form')._meta['openai/outputTemplate']).toBe('ui://luisices/quote-form/v7.html');
      expect(tools.find((t) => t.name === 'get_order_payment_form')._meta['openai/outputTemplate']).toBe('ui://luisices/payment-register/v5.html');

      const listRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 15, method: 'resources/list' } },
        listRes,
      );
      const resources = listRes.body.result.resources as Array<any>;
      expect(resources.map((resource) => resource.uri)).toContain('ui://luisices/quote-form/v7.html');
      expect(resources.map((resource) => resource.uri)).toContain('ui://luisices/payment-register/v5.html');

      for (const uri of ['ui://luisices/quote-form/v7.html', 'ui://luisices/payment-register/v5.html']) {
        const readRes = createMockRes();
        await endpointWithMockAuth.chatGptToolsEndpoint(
          { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 16, method: 'resources/read', params: { uri } } },
          readRes,
        );
        expect(readRes.body.result.contents[0]).toMatchObject({
          uri,
          mimeType: 'text/html;profile=mcp-app',
          _meta: {
            ui: { prefersBorder: true, domain: expect.stringMatching(/^https:\/\//) },
            'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] },
          },
        });
        expect(readRes.body.result.contents[0].text).toContain('ui/initialize');
      }

      activeScopes = ['quotes:read', 'payments:read'];
      for (const uri of ['ui://luisices/quote-form/v7.html', 'ui://luisices/payment-register/v5.html']) {
        const denied = createMockRes();
        await endpointWithMockAuth.chatGptToolsEndpoint(
          { method: 'POST', path: '/mcp', headers: {}, body: { jsonrpc: '2.0', id: 17, method: 'resources/read', params: { uri } } },
          denied,
        );
        expect(denied.body.error).toMatchObject({ code: -32003 });
      }
    });
  });

  describe('6. Correções PR #301: permuta com pagamento, limite de 20 itens, get_order_edit_form e totalOrders', () => {
    it('rejeita conversão para permuta (isExchange: true) quando o pedido já possui paidAmount > 0', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-paid', {
          orderNumber: '#2026-0301',
          userId: 'owner',
          customerName: 'Cliente Sinal',
          productName: 'Kit Festa',
          quantity: 1,
          price: 200,
          totalPrice: 200,
          isExchange: false,
          status: 'in-progress',
          version: 1,
          payment: { status: 'partial', totalAmount: 200, paidAmount: 50, remainingAmount: 150 },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0301',
        expectedVersion: 1,
        isExchange: true,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: expect.stringContaining('pagamento registrado'),
      });

      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0301',
        expectedVersion: 1,
        isExchange: true,
        confirmed: true,
        idempotencyKey: 'onda1-exchange-paid-blocked',
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
      });

      expect(records.get('orders/ord-paid').isExchange).toBe(false);
      expect(records.get('orders/ord-paid').payment.paidAmount).toBe(50);
    });

    it('impõe limite máximo de 20 itens em create_order, update_order, add_order_item e openapi.js', async () => {
      const makeItems = (count: number) => Array.from({ length: count }, (_, idx) => ({
        name: `Item ${idx + 1}`,
        quantity: 1,
        unitPrice: 10,
      }));
      const tenItems = makeItems(10);
      const twentyItems = makeItems(20);
      const twentyOneItems = makeItems(21);

      const { db } = createInMemoryDb([
        ['orders/ord-ten', {
          orderNumber: '#2026-0302',
          userId: 'owner',
          customerName: 'Cliente 10 Itens',
          productName: 'Combo 10',
          quantity: 10,
          price: 100,
          totalPrice: 100,
          items: tenItems.map((item) => ({ ...item, price: 10 })),
          isExchange: false,
          status: 'pending',
          version: 1,
        }],
        ['orders/ord-nineteen', {
          orderNumber: '#2026-0319',
          userId: 'owner',
          customerName: 'Cliente 19 Itens',
          productName: 'Combo 19',
          quantity: 19,
          price: 190,
          totalPrice: 190,
          items: makeItems(19).map((item) => ({ ...item, price: 10 })),
          isExchange: false,
          status: 'pending',
          version: 1,
        }],
        ['orders/ord-twenty', {
          orderNumber: '#2026-0320',
          userId: 'owner',
          customerName: 'Cliente 20 Itens',
          productName: 'Combo 20',
          quantity: 20,
          price: 200,
          totalPrice: 200,
          items: twentyItems.map((item) => ({ ...item, price: 10 })),
          isExchange: false,
          status: 'pending',
          version: 1,
        }],
      ]);
      const repos = new AiDataRepositories(db);
      repos.getScopedCustomers = vi.fn(async () => ({ customers: [] })) as any;
      const executor = new AiToolsExecutor(repos);

      // Teto antigo (10) e fronteira intermediária (11) agora passam; 20 passa; 21 rejeita.
      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Cliente 11 Itens',
        deliveryDate: '2099-12-20',
        idempotencyKey: 'onda1-limit-11',
        items: makeItems(11),
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).resolves.toBeDefined();

      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Cliente 20 Itens',
        deliveryDate: '2099-12-20',
        idempotencyKey: 'onda1-limit-20',
        items: twentyItems,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).resolves.toBeDefined();

      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Cliente 21 Itens',
        deliveryDate: '2099-12-20',
        idempotencyKey: 'onda1-limit-21',
        items: twentyOneItems,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({ code: 'invalid-argument' });

      // update_order: 20 itens preservando os 10 existentes via existingIndex passa; 21 rejeita.
      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0302',
        expectedVersion: 1,
        items: [
          ...tenItems.map((item, idx) => ({ ...item, existingIndex: idx })),
          ...makeItems(10).map((item, idx) => ({ ...item, name: `Novo ${idx + 1}` })),
        ],
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).resolves.toBeDefined();

      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0302',
        expectedVersion: 1,
        items: twentyOneItems,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({ code: 'invalid-argument' });

      // existingIndex: 10 e 19 válidos num pedido de 20 itens; 20 rejeitado.
      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0320',
        expectedVersion: 1,
        items: twentyItems.map((item, idx) => ({ ...item, existingIndex: idx })),
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).resolves.toBeDefined();

      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0320',
        expectedVersion: 1,
        items: [{ ...twentyItems[0], existingIndex: 20 }],
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({ code: 'invalid-argument' });

      // add_order_item: pedido com 10 ou 19 itens aceita (19 -> 20); com 20 rejeita.
      await expect(executeScopedToolByName(executor, 'add_order_item', {
        orderNumber: '#2026-0302',
        name: 'Item 11',
        quantity: 1,
        unitPrice: 10,
        expectedVersion: 1,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).resolves.toBeDefined();

      await expect(executeScopedToolByName(executor, 'add_order_item', {
        orderNumber: '#2026-0319',
        name: 'Item 20',
        quantity: 1,
        unitPrice: 10,
        expectedVersion: 1,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).resolves.toBeDefined();

      await expect(executeScopedToolByName(executor, 'add_order_item', {
        orderNumber: '#2026-0320',
        name: 'Item 21',
        quantity: 1,
        unitPrice: 10,
        expectedVersion: 1,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: expect.stringContaining('20 itens'),
      });

      const { TOOLS_METADATA } = require('../../functions/mcp/openapi.js');
      const createSchema = TOOLS_METADATA.find((t: any) => t.name === 'create_order').requestBody.properties.items;
      const updateSchema = TOOLS_METADATA.find((t: any) => t.name === 'update_order').requestBody.properties.items;
      const createExchangeSchema = TOOLS_METADATA.find((t: any) => t.name === 'create_order').requestBody.properties.exchangeItems;
      const updateExchangeSchema = TOOLS_METADATA.find((t: any) => t.name === 'update_order').requestBody.properties.exchangeItems;
      const createQuoteSchema = TOOLS_METADATA.find((t: any) => t.name === 'create_quote').requestBody.properties.items;
      const updateQuoteSchema = TOOLS_METADATA.find((t: any) => t.name === 'update_quote').requestBody.properties.items;
      expect(createSchema.maxItems).toBe(20);
      expect(updateSchema.maxItems).toBe(20);
      expect(createExchangeSchema.maxItems).toBe(20);
      expect(updateExchangeSchema.maxItems).toBe(20);
      expect(createQuoteSchema.maxItems).toBe(20);
      expect(updateQuoteSchema.maxItems).toBe(20);
      expect(updateSchema.items.properties.existingIndex.maximum).toBe(19);
    });

    it('get_order_edit_form retorna paymentStatus, canArchive e payment com redação sem escopo financeiro', async () => {
      const { db } = createInMemoryDb([
        ['orders/ord-paid-done', {
          orderNumber: '#2026-0303',
          userId: 'owner',
          customerName: 'Cliente Concluído',
          productName: 'Topo Luxo',
          quantity: 1,
          price: 120,
          totalPrice: 120,
          status: 'completed',
          isExchange: false,
          version: 2,
          payment: { status: 'paid', totalAmount: 120, paidAmount: 120, remainingAmount: 0 },
        }],
        ['orders/ord-unpaid-done', {
          orderNumber: '#2026-0304',
          userId: 'owner',
          customerName: 'Cliente Pendente',
          productName: 'Topo Simples',
          quantity: 1,
          price: 80,
          totalPrice: 80,
          status: 'completed',
          isExchange: false,
          version: 1,
          payment: { status: 'partial', totalAmount: 80, paidAmount: 30, remainingAmount: 50 },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      // Com escopo financeiro: expõe payment completo e canArchive
      const withFinancial = await executeScopedToolByName(
        executor,
        'get_order_edit_form',
        { orderNumber: '#2026-0303' },
        fullScope,
        ['orders:update', 'payments:read'],
      );
      expect(withFinancial.order).toMatchObject({
        paymentStatus: 'paid',
        canArchive: true,
        payment: { status: 'paid', totalAmount: 120, paidAmount: 120, remainingAmount: 0 },
      });

      // Sem escopo financeiro: redige valores monetários de payment, mas preserva status e canArchive
      const withoutFinancial = await executeScopedToolByName(
        executor,
        'get_order_edit_form',
        { orderNumber: '#2026-0304' },
        fullScope,
        ['orders:update'],
      );
      expect(withoutFinancial.order.paymentStatus).toBe('partial');
      expect(withoutFinancial.order.canArchive).toBe(false);
      expect(withoutFinancial.order.payment).toEqual({ status: 'partial' });
    });

    it('atualiza totalOrders e totalSpent do cliente atomicamente ao converter permuta false <-> true', async () => {
      const { db, records } = createInMemoryDb([
        ['customers/cust-1', {
          id: 'cust-1',
          userId: 'owner',
          name: 'Cliente Fidelidade',
          totalOrders: 3,
          totalSpent: 300,
        }],
        ['orders/ord-conv', {
          orderNumber: '#2026-0305',
          userId: 'owner',
          customerId: 'cust-1',
          customerName: 'Cliente Fidelidade',
          productName: 'Kit Festa',
          quantity: 1,
          price: 100,
          totalPrice: 100,
          items: [{ name: 'Kit Festa', quantity: 1, unitPrice: 100, price: 100 }],
          isExchange: false,
          status: 'pending',
          version: 1,
          payment: { status: 'pending', totalAmount: 100, paidAmount: 0, remainingAmount: 100 },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      // false -> true: decrementa totalOrders (3 -> 2) e totalSpent (300 -> 200)
      await executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0305',
        expectedVersion: 1,
        isExchange: true,
        confirmed: true,
        idempotencyKey: 'onda1-conv-to-exchange',
      }, fullScope, fullScope.mcpScopes);

      expect(records.get('customers/cust-1')).toMatchObject({
        totalOrders: 2,
        totalSpent: 200,
      });

      // true -> false: incrementa totalOrders (2 -> 3) e totalSpent (200 -> 300)
      await executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0305',
        expectedVersion: 2,
        isExchange: false,
        confirmed: true,
        idempotencyKey: 'onda1-conv-from-exchange',
      }, fullScope, fullScope.mcpScopes);

      expect(records.get('customers/cust-1')).toMatchObject({
        totalOrders: 3,
        totalSpent: 300,
      });
    });

    it('rejeita create_order quando a soma de múltiplos items[] excede quantidade ou valor agregado máximo', async () => {
      const { db } = createInMemoryDb();
      const repos = new AiDataRepositories(db);
      repos.getScopedCustomers = vi.fn(async () => ({ customers: [] })) as any;
      const executor = new AiToolsExecutor(repos);

      // Soma de quantidades: 6000 + 4001 = 10001 (> 10000)
      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Cliente Grande Quantidade',
        deliveryDate: '2099-12-20',
        items: [
          { name: 'Item A', quantity: 6000, unitPrice: 1 },
          { name: 'Item B', quantity: 4001, unitPrice: 1 },
        ],
        idempotencyKey: 'onda1-agg-qty-limit-01',
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
        message: expect.stringContaining('limite permitido'),
      });

      // Soma de valores: 600.000 + 500.000 = 1.100.000 (> 1.000.000)
      await expect(executeScopedToolByName(executor, 'create_order', {
        customerName: 'Cliente Alto Valor',
        deliveryDate: '2099-12-20',
        items: [
          { name: 'Item Caro A', quantity: 1, unitPrice: 600000 },
          { name: 'Item Caro B', quantity: 1, unitPrice: 500000 },
        ],
        idempotencyKey: 'onda1-agg-price-limit-01',
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
        message: expect.stringContaining('limite permitido'),
      });
    });

    it('exclui valoração de permuta (isExchange: true, price: 500, payment.status: paid) de executeFinancialSummary, executeDailyBriefing e resolvePaymentAmounts', async () => {
      const { resolvePaymentAmounts } = require('../../functions/ai/financialMath.js');
      const { sanitizeOrderForAi } = require('../../functions/ai/repositories.js');

      expect(resolvePaymentAmounts({ totalPrice: 500, paidAmount: 500, paymentStatus: 'paid', isExchange: true })).toEqual({
        totalCents: 0,
        paidCents: 0,
        remainingCents: 0,
        totalPrice: 0,
        paidAmount: 0,
        remainingAmount: 0,
      });

      const today = new Date().toISOString().slice(0, 10);
      const { db } = createInMemoryDb();
      const repos = new AiDataRepositories(db);
      const exchangeOrder = sanitizeOrderForAi('ord-ex-500', {
        orderNumber: '#2026-0500',
        userId: 'owner',
        customerName: 'Parceira Permuta',
        productName: 'Kit Parceria',
        quantity: 1,
        price: 500,
        totalPrice: 500,
        isExchange: true,
        status: 'completed',
        createdAt: `${today}T10:00:00.000Z`,
        deliveryDate: today,
        payment: { status: 'paid', totalAmount: 0, paidAmount: 0, remainingAmount: 0 },
      });
      const regularOrder = sanitizeOrderForAi('ord-reg-120', {
        orderNumber: '#2026-0501',
        userId: 'owner',
        customerName: 'Cliente Comum',
        productName: 'Kit Festa',
        quantity: 1,
        price: 120,
        totalPrice: 120,
        isExchange: false,
        status: 'completed',
        createdAt: `${today}T11:00:00.000Z`,
        deliveryDate: today,
        payment: { status: 'paid', totalAmount: 120, paidAmount: 120, remainingAmount: 0 },
      });

      repos.getScopedOrders = vi.fn(async () => [exchangeOrder, regularOrder]) as any;
      const executor = new AiToolsExecutor(repos);

      const summary = await executor.executeFinancialSummary({ period: 'all' }, fullScope);
      expect(summary.faturamentoRealizado).toBe(120);
      expect(summary.volumeTotalEmitido).toBe(120);
      expect(summary.totalRecebido).toBe(120);
      expect(summary.totalPendenteReceber).toBe(0);

      const briefing = await executor.executeDailyBriefing({ date: today }, fullScope);
      expect(briefing.realizedRevenue).toBe(120);
      expect(briefing.totalReceived).toBe(120);
      expect(briefing.pendingPaymentTotal).toBe(0);
    });
  });

  describe('7. Correções PR #302: pedido cancelado mantém delta do cliente e conversão de orçamento > 300 chars', () => {
    it('atualiza totalSpent e totalOrders do cliente ao editar preço ou permuta de pedido cancelado', async () => {
      const { db, records } = createInMemoryDb([
        ['customers/cust-canc', {
          id: 'cust-canc',
          userId: 'owner',
          name: 'Cliente Cancelado',
          totalOrders: 2,
          totalSpent: 250,
        }],
        ['orders/ord-canc', {
          orderNumber: '#2026-0600',
          userId: 'owner',
          customerId: 'cust-canc',
          customerName: 'Cliente Cancelado',
          productName: 'Topo',
          quantity: 1,
          price: 100,
          totalPrice: 100,
          items: [{ name: 'Topo', quantity: 1, unitPrice: 100, price: 100 }],
          isExchange: false,
          status: 'cancelled',
          version: 1,
          payment: { status: 'pending', totalAmount: 100, paidAmount: 0, remainingAmount: 100 },
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0600',
        expectedVersion: 1,
        totalPrice: 150,
        confirmed: true,
        idempotencyKey: 'onda1-cancelled-price-delta',
      }, fullScope, fullScope.mcpScopes);

      expect(records.get('customers/cust-canc')).toMatchObject({
        totalOrders: 2,
        totalSpent: 300,
      });

      await executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0600',
        expectedVersion: 2,
        isExchange: true,
        confirmed: true,
        idempotencyKey: 'onda1-cancelled-exchange-delta',
      }, fullScope, fullScope.mcpScopes);

      expect(records.get('customers/cust-canc')).toMatchObject({
        totalOrders: 1,
        totalSpent: 150,
      });
    });

    it('converte orçamento aprovado com soma de nomes de itens > 300 chars sem falhar no limite legado', async () => {
      const longItemA = 'Caixa Luxo Personalizada '.repeat(7).slice(0, 160);
      const longItemB = 'Sacola Kraft Decorada '.repeat(8).slice(0, 160);
      const quoteSeed = {
        id: 'quote-long-1',
        userId: 'owner',
        quoteNumber: 'ORC-2026-0099',
        customerName: 'Cliente Orçamento Longo',
        customerPhone: '11999999999',
        status: 'sent',
        totalPrice: 200,
        items: [
          { name: longItemA, quantity: 2, unitPrice: 50 },
          { name: longItemB, quantity: 2, unitPrice: 50 },
        ],
      };
      const { db, records } = createInMemoryDb([
        ['quotes/quote-long-1', quoteSeed],
      ]);
      const repos = new AiDataRepositories(db);
      repos.getScopedCustomers = vi.fn(async () => ({ customers: [] })) as any;
      repos.updateQuoteStatus = vi.fn(async () => ({
        id: 'quote-long-1',
        quoteNumber: 'ORC-2026-0099',
        quote: quoteSeed,
      })) as any;

      const executor = new AiToolsExecutor(repos);
      const quoteScope = {
        uid: 'owner',
        isAdmin: false,
        permissions: {
          orders: { view: true, create: true, edit: true },
          quotes: { view: true, edit: true },
        },
        mcpScopes: ['orders:create', 'quotes:write'],
      };

      const res = await executor.executeUpdateQuoteStatus({
        quoteNumber: 'ORC-2026-0099',
        status: 'approved',
        convertToOrder: true,
        confirmed: true,
        idempotencyKey: 'onda1-quote-long-summary-01',
      }, quoteScope);

      expect(res.orderCreated).toBe('#2026-0001');
      const createdOrder = records.get('orders/generated-1');
      expect(createdOrder.productName.length).toBeLessThanOrEqual(300);
      expect(createdOrder.items).toHaveLength(2);
      expect(createdOrder.totalPrice).toBe(200);
    });

    it('bloqueia conversão para permuta em pedidos legados com paidAmount ou signalAmount no nível raiz (sem payment aninhado)', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-legacy-paid', {
          orderNumber: '#2026-0701',
          userId: 'owner',
          customerName: 'Cliente Legado Paid',
          productName: 'Kit Legado',
          quantity: 1,
          price: 150,
          paidAmount: 60,
          isExchange: false,
          status: 'in-progress',
          version: 1,
        }],
        ['orders/ord-legacy-signal', {
          orderNumber: '#2026-0702',
          userId: 'owner',
          customerName: 'Cliente Legado Signal',
          productName: 'Kit Sinal',
          quantity: 1,
          price: 150,
          signalAmount: 45,
          isExchange: false,
          status: 'pending',
          version: 1,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0701',
        expectedVersion: 1,
        isExchange: true,
        confirmed: false,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: expect.stringContaining('pagamento registrado'),
      });

      await expect(executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0702',
        expectedVersion: 1,
        isExchange: true,
        confirmed: true,
        idempotencyKey: 'onda1-legacy-signal-blocked',
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: expect.stringContaining('pagamento registrado'),
      });

      expect(records.get('orders/ord-legacy-paid').isExchange).toBe(false);
      expect(records.get('orders/ord-legacy-signal').isExchange).toBe(false);
    });

    it('preserva paidAmount legado no pedido e no salesLedger quando isExchange: false é enviado sem mudança de modo', async () => {
      const { db, records } = createInMemoryDb([
        ['orders/ord-legacy-keep', {
          orderNumber: '#2026-0703',
          userId: 'owner',
          customerName: 'Cliente Legado Preservado',
          productName: 'Kit Legado',
          quantity: 1,
          price: 150,
          totalPrice: 150,
          paidAmount: 50,
          isExchange: false,
          status: 'in-progress',
          version: 1,
        }],
        ['salesLedger/ord-legacy-keep', {
          id: 'ord-legacy-keep',
          orderId: 'ord-legacy-keep',
          amount: 150,
          paidAmount: 50,
          isExchange: false,
          paymentStatus: 'partial',
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const res = await executeScopedToolByName(executor, 'update_order', {
        orderNumber: '#2026-0703',
        expectedVersion: 1,
        isExchange: false,
        notes: 'Observação atualizada sem mexer em pagamento',
        confirmed: true,
        idempotencyKey: 'onda1-preserve-legacy-receipts-01',
      }, fullScope, fullScope.mcpScopes);

      expect(res).toMatchObject({ success: true, version: 2 });
      expect(records.get('orders/ord-legacy-keep')).toMatchObject({
        paidAmount: 50,
        notes: 'Observação atualizada sem mexer em pagamento',
      });
      expect(records.get('orders/ord-legacy-keep').payment).toBeUndefined();
      expect(records.get('salesLedger/ord-legacy-keep')).toMatchObject({
        paidAmount: 50,
        paymentStatus: 'partial',
        amount: 150,
      });
    });
  });
});
