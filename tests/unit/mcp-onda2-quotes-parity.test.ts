import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const backendRequire = createRequire(new URL('../../functions/package.json', import.meta.url));

const firebaseApp = backendRequire('firebase-admin/app');
if (firebaseApp.getApps().length === 0) {
  firebaseApp.initializeApp({ projectId: 'demo-luisices-unit' });
}

const { AiToolsExecutor } = require('../../functions/ai/tools.js');
const { AiDataRepositories } = require('../../functions/ai/repositories.js');
const { executeScopedToolByName } = require('../../functions/mcp/endpoint.js');
const { validateToolArguments } = require('../../functions/mcp/validation.js');

function createInMemoryDb(initialRecords: Array<[string, any]> = []) {
  const records = new Map<string, any>(initialRecords);
  let nextId = 0;

  const makeDocRef = (path: string): any => ({
    id: path.split('/').at(-1)!,
    path,
    get: async () => makeSnapshot(path),
    set: async (data: any, options?: { merge?: boolean }) => {
      if (options?.merge && records.has(path)) {
        records.set(path, { ...records.get(path), ...data });
      } else {
        records.set(path, data);
      }
    },
    update: async (data: any) => {
      const existing = records.get(path) || {};
      records.set(path, { ...existing, ...data });
    },
    collection: (subName: string) => makeCollection(`${path}/${subName}`),
  });

  const makeSnapshot = (path: string) => ({
    id: path.split('/').at(-1)!,
    path,
    ref: makeDocRef(path),
    exists: records.has(path),
    data: () => records.get(path),
  });

  const makeCollection = (collPath: string): any => ({
    doc: (id?: string) => makeDocRef(`${collPath}/${id || `generated-${++nextId}`}`),
    where: (field: string, _op: string, value: any) => {
      const makeQuery = (count?: number, cursorId?: string): any => ({
        limit: (nextCount: number) => makeQuery(nextCount, cursorId),
        startAfter: (cursorDoc: any) => makeQuery(count, cursorDoc?.id),
        get: async () => {
          let docs = [...records.entries()]
            .filter(([path, data]) => {
              if (!path.startsWith(`${collPath}/`)) return false;
              const rest = path.slice(collPath.length + 1);
              return !rest.includes('/') && data?.[field] === value;
            })
            .map(([path]) => makeSnapshot(path));
          if (cursorId) {
            const idx = docs.findIndex((d) => d.id === cursorId);
            docs = idx >= 0 ? docs.slice(idx + 1) : [];
          }
          if (typeof count === 'number') {
            docs = docs.slice(0, count);
          }
          return {
            empty: docs.length === 0,
            docs,
          };
        },
      });
      return makeQuery();
    },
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

describe('MCP Onda 2: Paridade de Orçamentos (Quotes) & Idempotência de Modelos', () => {
  const fullScope = {
    uid: 'owner',
    isAdmin: false,
    permissions: {
      quotes: { view: true, create: true, edit: true },
      orders: { view: true, create: true, edit: true },
      pricing: { view: true, create: true, edit: true },
    },
    mcpScopes: ['quotes:read', 'quotes:write', 'orders:create', 'orders:read', 'pricing:models:write'],
  };

  describe('1. create_quote: múltiplos items[], isGift, discount/discountType, isExchange, entrega/tags e idempotência', () => {
    let db: any;
    let records: Map<string, any>;
    let executor: any;

    beforeEach(() => {
      ({ db, records } = createInMemoryDb([
        ['customers/cust-1', { userId: 'owner', name: 'Maria Clara', phone: '11999990000', totalOrders: 2, totalSpent: 150 }],
      ]));
      const repos = new AiDataRepositories(db);
      executor = new AiToolsExecutor(repos);
    });

    it('cria orçamento com múltiplos items[], brinde isGift, desconto percentual, entrega, condição, tags e idempotência', async () => {
      const args = {
        customerName: 'Maria Clara',
        customerPhone: '11999990000',
        customerId: 'cust-1',
        items: [
          { name: 'Caixa Milk Luxo', quantity: 10, unitPrice: 12.5 },
          { name: 'Topper Personalizado', quantity: 5, unitPrice: 10 },
          { name: 'Tag Agradecimento', quantity: 10, unitPrice: 0, isGift: true },
        ],
        discount: 10,
        discountType: 'percent',
        deliveryDate: '2099-12-20',
        deliveryType: 'delivery',
        deliveryAddress: 'Rua das Flores, 123',
        paymentCondition: '50% entrada + 50% na entrega',
        tags: ['Festa Infantil', 'VIP'],
        validUntil: '2099-12-15',
        status: 'sent',
        notes: 'Tema Jardim Encantado',
        idempotencyKey: 'onda2-create-quote-multi-01',
        confirmed: true,
      };

      const result = await executeScopedToolByName(executor, 'create_quote', args, fullScope, fullScope.mcpScopes);

      // Subtotal = 125 + 50 + 0 = 175; 10% desconto = 17.50; Total = 157.50
      expect(result).toMatchObject({
        success: true,
        quoteId: 'generated-1',
        quoteNumber: 'ORC-0001',
        customerName: 'Maria Clara',
        totalPrice: 157.5,
        status: 'sent',
        isExchange: false,
      });

      const saved = records.get('quotes/generated-1');
      expect(saved).toMatchObject({
        quoteNumber: 'ORC-0001',
        customerId: 'cust-1',
        subtotal: 175,
        discount: 10,
        discountType: 'percent',
        discountAmount: 17.5,
        totalPrice: 157.5,
        deliveryDate: '2099-12-20',
        deliveryType: 'delivery',
        deliveryAddress: 'Rua das Flores, 123',
        paymentCondition: '50% entrada + 50% na entrega',
        tags: [
          { name: 'Festa Infantil', color: '#6366f1' },
          { name: 'VIP', color: '#6366f1' },
        ],
        validUntil: '2099-12-15',
        status: 'sent',
        isExchange: false,
      });
      expect(saved.sentAt).toBeInstanceOf(Date);
      expect(saved.items).toEqual([
        { name: 'Caixa Milk Luxo', quantity: 10, unitPrice: 12.5 },
        { name: 'Topper Personalizado', quantity: 5, unitPrice: 10 },
        { name: 'Tag Agradecimento', quantity: 10, unitPrice: 0, isGift: true },
      ]);

      // Replay idempotente
      const replayed = await executeScopedToolByName(executor, 'create_quote', args, fullScope, fullScope.mcpScopes);
      expect(replayed).toMatchObject({
        success: true,
        quoteId: 'generated-1',
        quoteNumber: 'ORC-0001',
        replayed: true,
      });
      expect(records.get('users/owner/metadata/quoteCounters')?.quoteCount).toBe(1);

      // Conflito de idempotência ao reutilizar a chave com payload diferente
      await expect(executeScopedToolByName(executor, 'create_quote', {
        ...args,
        notes: 'Outro tema',
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'already-exists',
      });
    });

    it('aplica desconto fixo (discountType: fixed) e bloqueia orçamento 100% brinde quando !isExchange', async () => {
      await expect(executeScopedToolByName(executor, 'create_quote', {
        customerName: 'Cliente Brinde',
        items: [{ name: 'Tag Brinde', quantity: 10, unitPrice: 0, isGift: true }],
        idempotencyKey: 'onda2-quote-all-gift-blocked',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
        message: expect.stringContaining('pelo menos um item cobrado'),
      });

      await expect(executeScopedToolByName(executor, 'create_quote', {
        customerName: 'Cliente Brinde Pago',
        items: [
          { name: 'Caixa', quantity: 2, unitPrice: 20 },
          { name: 'Tag Brinde', quantity: 2, unitPrice: 5, isGift: true },
        ],
        idempotencyKey: 'onda2-quote-gift-nonzero-blocked',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
        message: expect.stringContaining('brinde não podem ter valor'),
      });

      const fixedRes = await executeScopedToolByName(executor, 'create_quote', {
        customerName: 'Ana Paula',
        items: [{ name: 'Kit Festa', quantity: 2, unitPrice: 60 }],
        discount: 20,
        discountType: 'fixed',
        idempotencyKey: 'onda2-quote-fixed-discount-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(fixedRes.totalPrice).toBe(100);
      expect(records.get('quotes/generated-1')).toMatchObject({
        subtotal: 120,
        discount: 20,
        discountType: 'fixed',
        discountAmount: 20,
        totalPrice: 100,
      });
    });

    it('permite orçamento 100% brinde quando isExchange: true e persiste exchangeNotes', async () => {
      const res = await executeScopedToolByName(executor, 'create_quote', {
        customerName: 'Parceira Foto',
        items: [{ name: 'Topo de Bolo Parceria', quantity: 1, unitPrice: 0, isGift: true }],
        isExchange: true,
        exchangeNotes: 'Permuta ensaio fotográfico',
        deliveryType: 'pickup',
        tags: ['Permuta'],
        idempotencyKey: 'onda2-quote-exchange-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(res).toMatchObject({
        success: true,
        isExchange: true,
        totalPrice: 0,
      });
      expect(records.get('quotes/generated-1')).toMatchObject({
        isExchange: true,
        exchangeNotes: 'Permuta ensaio fotográfico',
        deliveryType: 'pickup',
        tags: [{ name: 'Permuta', color: '#6366f1' }],
        totalPrice: 0,
      });
    });
  });

  describe('2. update_quote: prévia, edição válida, bloqueios e idempotência', () => {
    let db: any;
    let records: Map<string, any>;
    let executor: any;

    beforeEach(() => {
      ({ db, records } = createInMemoryDb([
        ['quotes/q-draft', {
          userId: 'owner',
          quoteNumber: 'ORC-0010',
          customerName: 'Juliana',
          customerPhone: '11988887777',
          items: [{ name: 'Convite', quantity: 10, unitPrice: 5 }],
          subtotal: 50,
          discount: 0,
          discountType: 'percent',
          discountAmount: 0,
          totalPrice: 50,
          status: 'draft',
          isExchange: false,
          validUntil: '2099-12-31',
        }],
        ['quotes/q-approved', {
          userId: 'owner',
          quoteNumber: 'ORC-0011',
          customerName: 'Marcos',
          items: [{ name: 'Agenda', quantity: 1, unitPrice: 80 }],
          totalPrice: 80,
          status: 'approved',
        }],
        ['quotes/q-converted', {
          userId: 'owner',
          quoteNumber: 'ORC-0012',
          customerName: 'Paula',
          items: [{ name: 'Caderno', quantity: 1, unitPrice: 90 }],
          totalPrice: 90,
          status: 'sent',
          convertedOrderId: 'ord-99',
        }],
        ['quotes/q-cancelled', {
          userId: 'owner',
          quoteNumber: 'ORC-0013',
          customerName: 'Lucas',
          items: [{ name: 'Bloco', quantity: 1, unitPrice: 30 }],
          totalPrice: 30,
          status: 'rejected',
        }],
      ]));
      const repos = new AiDataRepositories(db);
      executor = new AiToolsExecutor(repos);
    });

    it('gera prévia com confirmed: false e aplica edição válida com recalculo e idempotência', async () => {
      const preview = await executeScopedToolByName(executor, 'update_quote', {
        quoteNumber: 'ORC-0010',
        items: [
          { name: 'Convite Luxo', quantity: 20, unitPrice: 6 },
          { name: 'Envelope Brinde', quantity: 20, unitPrice: 0, isGift: true },
        ],
        discount: 15,
        discountType: 'fixed',
        deliveryType: 'delivery',
        deliveryAddress: 'Av. Paulista, 1000',
        tags: ['Urgente'],
        idempotencyKey: 'onda2-update-quote-01',
        confirmed: false,
      }, fullScope, fullScope.mcpScopes);

      expect(preview).toMatchObject({
        success: true,
        preview: true,
        requiresConfirmation: true,
        quoteNumber: 'ORC-0010',
      });
      expect(preview.previewData.changes.totalPrice).toBe(105);
      // Não deve persistir ainda
      expect(records.get('quotes/q-draft').totalPrice).toBe(50);

      const updateArgs = {
        quoteNumber: 'ORC-0010',
        items: [
          { name: 'Convite Luxo', quantity: 20, unitPrice: 6 },
          { name: 'Envelope Brinde', quantity: 20, unitPrice: 0, isGift: true },
        ],
        discount: 15,
        discountType: 'fixed',
        deliveryType: 'delivery',
        deliveryAddress: 'Av. Paulista, 1000',
        tags: ['Urgente'],
        idempotencyKey: 'onda2-update-quote-01',
        confirmed: true,
      };

      const updated = await executeScopedToolByName(executor, 'update_quote', updateArgs, fullScope, fullScope.mcpScopes);
      expect(updated).toMatchObject({
        success: true,
        quoteId: 'q-draft',
        quoteNumber: 'ORC-0010',
        totalPrice: 105,
        status: 'draft',
      });
      expect(records.get('quotes/q-draft')).toMatchObject({
        subtotal: 120,
        discount: 15,
        discountType: 'fixed',
        discountAmount: 15,
        totalPrice: 105,
        deliveryType: 'delivery',
        deliveryAddress: 'Av. Paulista, 1000',
        tags: [{ name: 'Urgente', color: '#6366f1' }],
      });

      // Replay idempotente
      const replayed = await executeScopedToolByName(executor, 'update_quote', updateArgs, fullScope, fullScope.mcpScopes);
      expect(replayed).toMatchObject({
        success: true,
        quoteId: 'q-draft',
        replayed: true,
      });

      // Conflito de idempotência
      await expect(executeScopedToolByName(executor, 'update_quote', {
        ...updateArgs,
        notes: 'Alteração diferente na mesma chave',
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'already-exists',
      });
    });

    it('bloqueia edição de orçamento já aprovado, convertido ou cancelado/rejeitado', async () => {
      for (const quoteNumber of ['ORC-0011', 'ORC-0012', 'ORC-0013']) {
        await expect(executeScopedToolByName(executor, 'update_quote', {
          quoteNumber,
          notes: 'Tentativa inválida',
          idempotencyKey: `onda2-update-blocked-${quoteNumber}`,
          confirmed: true,
        }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
          code: 'failed-precondition',
        });
      }
    });
  });

  describe('3. update_quote_status: timestamps, validUntil America/Sao_Paulo e conversão atômica BigInt', () => {
    it('grava timestamps sentAt, approvedAt, rejectedAt e expiredAt corretamente', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-1', { userId: 'owner', quoteNumber: 'ORC-0100', status: 'draft', totalPrice: 100, validUntil: '2099-12-31' }],
        ['quotes/q-2', { userId: 'owner', quoteNumber: 'ORC-0101', status: 'sent', totalPrice: 100, validUntil: '2099-12-31' }],
        ['quotes/q-3', { userId: 'owner', quoteNumber: 'ORC-0102', status: 'sent', totalPrice: 100, validUntil: '2099-12-31' }],
        ['quotes/q-4', { userId: 'owner', quoteNumber: 'ORC-0103', status: 'sent', totalPrice: 100, validUntil: '2099-12-31' }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0100',
        status: 'sent',
        idempotencyKey: 'onda2-status-sent-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(records.get('quotes/q-1').sentAt).toBeInstanceOf(Date);

      await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0101',
        status: 'approved',
        convertToOrder: false,
        idempotencyKey: 'onda2-status-approved-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(records.get('quotes/q-2').approvedAt).toBeInstanceOf(Date);

      await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0102',
        status: 'cancelled',
        idempotencyKey: 'onda2-status-rejected-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(records.get('quotes/q-3')).toMatchObject({ status: 'rejected' });
      expect(records.get('quotes/q-3').rejectedAt).toBeInstanceOf(Date);

      await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0103',
        status: 'expired',
        idempotencyKey: 'onda2-status-expired-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(records.get('quotes/q-4').expiredAt).toBeInstanceOf(Date);
    });

    it('rejeita aprovação quando validUntil já expirou no fuso America/Sao_Paulo', async () => {
      vi.useFakeTimers();
      try {
        // 2026-05-10 01:30 UTC == 2026-05-09 22:30 em America/Sao_Paulo
        vi.setSystemTime(new Date('2026-05-10T01:30:00.000Z'));

        const { db } = createInMemoryDb([
          ['quotes/q-expired-sp', {
            userId: 'owner',
            quoteNumber: 'ORC-0200',
            status: 'sent',
            totalPrice: 100,
            validUntil: '2026-05-08',
          }],
          ['quotes/q-today-sp', {
            userId: 'owner',
            quoteNumber: 'ORC-0201',
            status: 'sent',
            totalPrice: 100,
            validUntil: '2026-05-09',
          }],
        ]);
        const executor = new AiToolsExecutor(new AiDataRepositories(db));

        await expect(executeScopedToolByName(executor, 'update_quote_status', {
          quoteNumber: 'ORC-0200',
          status: 'approved',
          idempotencyKey: 'onda2-expired-sp-01',
          confirmed: true,
        }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
          code: 'failed-precondition',
          message: expect.stringContaining('expirou'),
        });

        // 2026-05-09 ainda é hoje em America/Sao_Paulo (22:30), então deve permitir
        const ok = await executeScopedToolByName(executor, 'update_quote_status', {
          quoteNumber: 'ORC-0201',
          status: 'approved',
          idempotencyKey: 'onda2-today-sp-01',
          confirmed: true,
        }, fullScope, fullScope.mcpScopes);
        expect(ok).toMatchObject({ success: true, status: 'approved' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('converte orçamento atomicamente para pedido com rateio BigInt de desconto, isGift, tags, salesLedger e totalOrders/totalSpent', async () => {
      const { db, records } = createInMemoryDb([
        ['customers/cust-vip', {
          userId: 'owner',
          name: 'Carla Mendes',
          phone: '11977776666',
          totalOrders: 3,
          totalSpent: 200,
        }],
        ['quotes/q-conv', {
          userId: 'owner',
          quoteNumber: 'ORC-0300',
          customerId: 'cust-vip',
          customerName: 'Carla Mendes',
          customerPhone: '11977776666',
          items: [
            { name: 'Caderno A5', quantity: 1, unitPrice: 10 },
            { name: 'Planner', quantity: 1, unitPrice: 10 },
            { name: 'Bloquinho', quantity: 1, unitPrice: 10 },
            { name: 'Adesivo Brinde', quantity: 5, unitPrice: 0, isGift: true },
          ],
          subtotal: 30,
          discount: 2,
          discountType: 'fixed',
          discountAmount: 2,
          totalPrice: 28,
          deliveryDate: '2099-12-25',
          tags: ['VIP', 'Natal'],
          isExchange: false,
          status: 'sent',
          validUntil: '2099-12-20',
          notes: 'Embalar para presente',
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const res = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0300',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-convert-quote-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(res).toMatchObject({
        success: true,
        quoteNumber: 'ORC-0300',
        status: 'approved',
        orderCreated: expect.stringMatching(/^#\d{4}-0001$/),
      });

      const orderDoc = records.get(`orders/${res.orderId}`);
      const saleDoc = records.get(`salesLedger/${res.orderId}`);
      const quoteDoc = records.get('quotes/q-conv');
      const customerDoc = records.get('customers/cust-vip');

      // 2800 centavos divididos igualmente por 3 itens de 1000 => 934, 933, 933 centavos (soma exata = 28.00) + brinde 0
      expect(orderDoc).toMatchObject({
        quoteId: 'q-conv',
        customerId: 'cust-vip',
        totalPrice: 28,
        price: 28,
        isExchange: false,
        tags: [
          { name: 'VIP', color: '#6366f1' },
          { name: 'Natal', color: '#6366f1' },
          { name: 'Aguardando Sinal', color: '#f59e0b' },
        ],
        deliveryDate: '2099-12-25',
      });
      expect(orderDoc.items).toEqual([
        { name: 'Caderno A5', quantity: 1, unitPrice: 9.34, price: 9.34 },
        { name: 'Planner', quantity: 1, unitPrice: 9.33, price: 9.33 },
        { name: 'Bloquinho', quantity: 1, unitPrice: 9.33, price: 9.33 },
        { name: 'Adesivo Brinde', quantity: 5, unitPrice: 0, price: 0, isGift: true },
      ]);
      const itemsSumCents = orderDoc.items.reduce((acc: number, item: any) => acc + Math.round(item.price * 100), 0);
      expect(itemsSumCents).toBe(2800);

      expect(saleDoc).toMatchObject({
        orderId: res.orderId,
        amount: 28,
        isExchange: false,
        tags: [
          { name: 'VIP', color: '#6366f1' },
          { name: 'Natal', color: '#6366f1' },
          { name: 'Aguardando Sinal', color: '#f59e0b' },
        ],
        paymentStatus: 'pending',
      });

      expect(quoteDoc).toMatchObject({
        status: 'approved',
        orderId: res.orderId,
        convertedOrderId: res.orderId,
        convertedCustomerId: 'cust-vip',
      });

      expect(customerDoc).toMatchObject({
        totalOrders: 4,
        totalSpent: 228,
      });

      // Replay idempotente na conversão
      const replayed = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0300',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-convert-quote-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(replayed).toMatchObject({
        success: true,
        orderId: res.orderId,
        replayed: true,
      });
      expect(records.get('customers/cust-vip').totalOrders).toBe(4);
    });

    it('converte orçamento isExchange: true zerando cobrança e salesLedger sem incrementar totalOrders/totalSpent', async () => {
      const { db, records } = createInMemoryDb([
        ['customers/cust-parceiro', {
          userId: 'owner',
          name: 'Parceiro',
          totalOrders: 1,
          totalSpent: 100,
        }],
        ['quotes/q-ex', {
          userId: 'owner',
          quoteNumber: 'ORC-0301',
          customerId: 'cust-parceiro',
          customerName: 'Parceiro',
          items: [{ name: 'Kit Divulgação', quantity: 1, unitPrice: 0, isGift: true }],
          totalPrice: 0,
          isExchange: true,
          tags: ['Parceria'],
          status: 'sent',
          validUntil: '2099-12-20',
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const res = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0301',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-convert-exchange-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      const orderDoc = records.get(`orders/${res.orderId}`);
      const saleDoc = records.get(`salesLedger/${res.orderId}`);
      expect(orderDoc).toMatchObject({
        isExchange: true,
        tags: [{ name: 'Parceria', color: '#6366f1' }],
        payment: { status: 'paid', totalAmount: 0, paidAmount: 0, remainingAmount: 0 },
      });
      expect(saleDoc).toMatchObject({
        isExchange: true,
        amount: 0,
        tags: [{ name: 'Parceria', color: '#6366f1' }],
        paymentStatus: 'paid',
      });
      expect(records.get('customers/cust-parceiro')).toMatchObject({
        totalOrders: 1,
        totalSpent: 100,
      });
    });

    it('permite converter orçamento já aprovado em 2 etapas quando não há pedido vinculado', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-two-step', {
          userId: 'owner',
          quoteNumber: 'ORC-0302',
          customerName: 'Cliente 2 Etapas',
          items: [{ name: 'Kit Festa', quantity: 2, unitPrice: 75 }],
          totalPrice: 150,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      // Etapa 1: aprovar sem converter
      const step1 = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0302',
        status: 'approved',
        convertToOrder: false,
        idempotencyKey: 'onda2-two-step-approve',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(step1).toMatchObject({
        success: true,
        quoteNumber: 'ORC-0302',
        status: 'approved',
      });
      const approvedQuote = records.get('quotes/q-two-step');
      expect(approvedQuote.status).toBe('approved');
      expect(approvedQuote.orderId).toBeUndefined();

      // Etapa 2: converter o orçamento já aprovado
      const step2 = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0302',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-two-step-convert',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(step2).toMatchObject({
        success: true,
        quoteNumber: 'ORC-0302',
        status: 'approved',
        orderCreated: expect.stringMatching(/^#\d{4}-0001$/),
      });
      expect(records.get(`orders/${step2.orderId}`)).toMatchObject({
        quoteId: 'q-two-step',
        totalPrice: 150,
        status: 'pending',
      });
      expect(records.get('quotes/q-two-step')).toMatchObject({
        status: 'approved',
        orderId: step2.orderId,
        convertedOrderId: step2.orderId,
      });
    });

    it('preserva marcadores de risco financeiro na conversão atômica (requiresFinancialApproval >= 1500 para não-admin e financialWarning >= 500)', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-high', {
          userId: 'owner',
          quoteNumber: 'ORC-0400',
          customerName: 'Cliente Alto Valor',
          items: [{ name: 'Kit Corporativo', quantity: 10, unitPrice: 60 }],
          totalPrice: 600,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['quotes/q-super-high', {
          userId: 'owner',
          quoteNumber: 'ORC-0401',
          customerName: 'Cliente Super Alto',
          items: [{ name: 'Evento Completo', quantity: 10, unitPrice: 200 }],
          totalPrice: 2000,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      // >= R$ 500 e < R$ 1.500: aviso financeiro + Aguardando Sinal, sem trava de alçada
      const highRes = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0400',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-risk-500',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(highRes.requiresFinancialApproval).toBe(false);
      expect(highRes.financialWarning).toContain('R$ 600.00');
      expect(records.get(`orders/${highRes.orderId}`)).toMatchObject({
        requiresFinancialApproval: false,
        financialWarning: expect.stringContaining('R$ 600.00'),
        tags: [{ name: 'Aguardando Sinal', color: '#f59e0b' }],
      });

      // >= R$ 1.500 para não-admin: requiresFinancialApproval: true + aviso + Aguardando Sinal
      const superHighRes = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0401',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-risk-1500',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);
      expect(superHighRes.requiresFinancialApproval).toBe(true);
      expect(superHighRes.financialWarning).toContain('aguardará aprovação da administração');
      expect(records.get(`orders/${superHighRes.orderId}`)).toMatchObject({
        requiresFinancialApproval: true,
        financialWarning: expect.stringContaining('aguardará aprovação da administração'),
        tags: [{ name: 'Aguardando Sinal', color: '#f59e0b' }],
      });
    });
  });

  describe('4. save_pricing_model com idempotencyKey ativo', () => {
    it('executa leitura, gravação do modelo e recibo na mesma transação, faz replay e rejeita conflito', async () => {
      const { db, records } = createInMemoryDb();
      const repos = new AiDataRepositories(db);
      const saveSpy = vi.spyOn(repos, 'savePricingRecipe');
      const executor = new AiToolsExecutor(repos);

      const args = {
        productName: 'Caderno Personalizado A5',
        pricingMethod: 'markup_on_cost',
        profitMarginPercent: 100,
        items: [{ supplyName: 'Capa Dura', quantity: 1, unitCost: 12 }],
        idempotencyKey: 'onda2-save-model-01',
        confirmed: true,
      };

      const first = await executeScopedToolByName(executor, 'save_pricing_model', args, fullScope, fullScope.mcpScopes);
      expect(first).toMatchObject({
        success: true,
        modelId: expect.any(String),
        productName: 'Caderno Personalizado A5',
      });
      expect(db.runTransaction).toHaveBeenCalledTimes(1);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][2]).toHaveProperty('transaction');
      expect(records.has(`pricingRecipes/${first.modelId}`)).toBe(true);
      expect([...records.keys()].some((k) => k.startsWith('mcpIdempotency/'))).toBe(true);

      const second = await executeScopedToolByName(executor, 'save_pricing_model', args, fullScope, fullScope.mcpScopes);
      expect(second).toMatchObject({
        success: true,
        modelId: first.modelId,
        replayed: true,
      });
      expect(saveSpy).toHaveBeenCalledTimes(1);

      await expect(executeScopedToolByName(executor, 'save_pricing_model', {
        ...args,
        profitMarginPercent: 150,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'already-exists',
      });
    });
  });

  describe('5. Regressões P2 PR #307: resolução de cliente, recibo antes de validação de data e escopo por quoteNumber', () => {
    it('resolve customerId/telefone e atualiza totalOrders/totalSpent na conversão atômica quando quote.customerId está ausente', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-no-cust', {
          userId: 'owner',
          quoteNumber: 'ORC-0500',
          customerName: 'Marina Silva',
          customerPhone: '',
          customerId: null,
          items: [{ name: 'Topo de Bolo', quantity: 2, unitPrice: 90 }],
          totalPrice: 180,
          deliveryDate: '2099-12-25',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['customers/cust-marina', {
          userId: 'owner',
          name: 'Marina Silva',
          phone: '11988887777',
          totalOrders: 1,
          totalSpent: 100,
        }],
        ['customers/cust-other-marina', {
          userId: 'other-user',
          name: 'Marina Silva',
          phone: '11911112222',
          totalOrders: 5,
          totalSpent: 500,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const res = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0500',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-cust-res-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(res).toMatchObject({
        success: true,
        quoteNumber: 'ORC-0500',
        status: 'approved',
        orderId: expect.any(String),
        orderCreated: expect.stringMatching(/^#\d{4}-0001$/),
      });

      expect(records.get(`orders/${res.orderId}`)).toMatchObject({
        customerId: 'cust-marina',
        customerPhone: '5511988887777',
      });
      expect(records.get(`salesLedger/${res.orderId}`)).toMatchObject({
        customerId: 'cust-marina',
      });
      expect(records.get('quotes/q-no-cust')).toMatchObject({
        convertedCustomerId: 'cust-marina',
      });
      expect(records.get('customers/cust-marina')).toMatchObject({
        totalOrders: 2,
        totalSpent: 280,
        lastOrderDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });
      expect(records.get('customers/cust-marina')?.updatedAt).toBeDefined();
      expect(records.get('customers/cust-other-marina')).toMatchObject({
        totalOrders: 5,
        totalSpent: 500,
      });
    });

    it('retorna recibo idempotente em create_quote e update_quote mesmo após virada do dia (deliveryDate no passado)', async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-06-10T15:00:00.000Z'));
        const { db } = createInMemoryDb([
          ['quotes/q-rollover', {
            userId: 'owner',
            quoteNumber: 'ORC-0510',
            customerName: 'Lucas Andrade',
            items: [{ name: 'Kit Adesivos', quantity: 10, unitPrice: 10 }],
            subtotal: 100,
            discount: 0,
            discountType: null,
            totalPrice: 100,
            deliveryDate: '2026-06-15',
            status: 'draft',
            isExchange: false,
          }],
        ]);
        const executor = new AiToolsExecutor(new AiDataRepositories(db));

        const createArgs = {
          customerName: 'Lucas Andrade',
          items: [{ name: 'Caderno A5', quantity: 2, unitPrice: 50 }],
          deliveryDate: '2026-06-10',
          idempotencyKey: 'onda2-p2-rollover-create',
          confirmed: true,
        };
        const created = await executeScopedToolByName(executor, 'create_quote', createArgs, fullScope, fullScope.mcpScopes);
        expect(created.success).toBe(true);

        const updateArgs = {
          quoteNumber: 'ORC-0510',
          deliveryDate: '2026-06-10',
          idempotencyKey: 'onda2-p2-rollover-update',
          confirmed: true,
        };
        const updated = await executeScopedToolByName(executor, 'update_quote', updateArgs, fullScope, fullScope.mcpScopes);
        expect(updated.success).toBe(true);

        // Virada do dia: 2026-06-10 agora é passado
        vi.setSystemTime(new Date('2026-06-11T15:00:00.000Z'));

        const replayedCreate = await executeScopedToolByName(executor, 'create_quote', createArgs, fullScope, fullScope.mcpScopes);
        expect(replayedCreate).toMatchObject({
          success: true,
          quoteId: created.quoteId,
          quoteNumber: created.quoteNumber,
          replayed: true,
        });

        const replayedUpdate = await executeScopedToolByName(executor, 'update_quote', updateArgs, fullScope, fullScope.mcpScopes);
        expect(replayedUpdate).toMatchObject({
          success: true,
          quoteId: 'q-rollover',
          quoteNumber: 'ORC-0510',
          replayed: true,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('escopa lookup por quoteNumber em getQuoteDocument antes de selecionar o primeiro match e exige desambiguação', async () => {
      const { db } = createInMemoryDb([
        ['quotes/q-other', {
          userId: 'other-user',
          quoteNumber: 'ORC-0600',
          customerName: 'Cliente Outro',
          totalPrice: 100,
          status: 'draft',
        }],
        ['quotes/q-owner', {
          userId: 'owner',
          quoteNumber: 'ORC-0600',
          customerName: 'Cliente Owner',
          totalPrice: 200,
          status: 'draft',
        }],
      ]);
      const repos = new AiDataRepositories(db);

      const resolved = await repos.getQuoteDocument(fullScope, 'ORC-0600', 'edit');
      expect(resolved.id).toBe('q-owner');
      expect(resolved.data.customerName).toBe('Cliente Owner');

      const thirdUserScope = {
        uid: 'third-user',
        isAdmin: false,
        permissions: { quotes: { view: true, edit: true } },
      };
      await expect(repos.getQuoteDocument(thirdUserScope, 'ORC-0600', 'edit')).rejects.toMatchObject({
        code: 'permission-denied',
      });

      const { db: dupDb } = createInMemoryDb([
        ['quotes/q-owner-1', { userId: 'owner', quoteNumber: 'ORC-0600', status: 'draft' }],
        ['quotes/q-owner-2', { userId: 'owner', quoteNumber: 'ORC-0600', status: 'draft' }],
      ]);
      const dupRepos = new AiDataRepositories(dupDb);
      await expect(dupRepos.getQuoteDocument(fullScope, 'ORC-0600', 'edit')).rejects.toMatchObject({
        code: 'failed-precondition',
      });
    });

    it('rejeita conversão atômica com invalid-argument quando totalPrice, quantidade total ou número de itens exceder os limites do pedido', async () => {
      const tooManyItems = Array.from({ length: 21 }, (_, idx) => ({
        name: `Item ${idx + 1}`,
        quantity: 1,
        unitPrice: 10,
      }));
      const { db, records } = createInMemoryDb([
        ['quotes/q-over-total', {
          userId: 'owner',
          quoteNumber: 'ORC-0701',
          customerName: 'Cliente Limite Valor',
          items: [{ name: 'Evento Gigante', quantity: 2, unitPrice: 600000 }],
          totalPrice: 1200000,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['quotes/q-over-qty', {
          userId: 'owner',
          quoteNumber: 'ORC-0702',
          customerName: 'Cliente Limite Qtd',
          items: [{ name: 'Etiqueta', quantity: 10001, unitPrice: 1 }],
          totalPrice: 10001,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['quotes/q-over-items', {
          userId: 'owner',
          quoteNumber: 'ORC-0703',
          customerName: 'Cliente Limite Itens',
          items: tooManyItems,
          totalPrice: 210,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await expect(executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0701',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p1-limit-total',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
      });

      await expect(executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0702',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p1-limit-qty',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
      });

      await expect(executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0703',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p1-limit-items',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
      });

      expect([...records.keys()].some((k) => k.startsWith('orders/'))).toBe(false);
      expect([...records.keys()].some((k) => k.startsWith('salesLedger/'))).toBe(false);
      expect(records.get('quotes/q-over-total')?.status).toBe('sent');
      expect(records.get('quotes/q-over-qty')?.status).toBe('sent');
      expect(records.get('quotes/q-over-items')?.status).toBe('sent');
    });

    it('converte orçamento com 11 e com 20 itens pelo caminho MCP (novo teto de 20)', async () => {
      for (const count of [11, 20]) {
        const { db, records } = createInMemoryDb([
          [`quotes/q-many-items-${count}`, {
            userId: 'owner',
            quoteNumber: `ORC-09${count}`,
            customerName: `Cliente ${count} Itens`,
            items: Array.from({ length: count }, (_, idx) => ({
              name: `Item ${idx + 1}`,
              quantity: 1,
              unitPrice: 10,
            })),
            totalPrice: count * 10,
            deliveryDate: '2099-12-28',
            status: 'sent',
            validUntil: '2099-12-20',
            isExchange: false,
          }],
        ]);
        const executor = new AiToolsExecutor(new AiDataRepositories(db));
        const res = await executeScopedToolByName(executor, 'update_quote_status', {
          quoteNumber: `ORC-09${count}`,
          status: 'approved',
          convertToOrder: true,
          idempotencyKey: `onda2-convert-${count}-items`,
          confirmed: true,
        }, fullScope, fullScope.mcpScopes);
        expect(res.success).toBe(true);
        expect(records.get(`orders/${res.orderId}`)?.items).toHaveLength(count);
        expect(records.get(`quotes/q-many-items-${count}`)?.status).toBe('approved');
      }
    });

    it('mantém o limite máximo de 20 tags ao converter orçamento com 20 tags existentes e adicionar Aguardando Sinal', async () => {
      const twentyTags = Array.from({ length: 20 }, (_, i) => ({
        name: `Tag ${i + 1}`,
        color: '#6366f1',
      }));
      const { db, records } = createInMemoryDb([
        ['quotes/q-20-tags', {
          userId: 'owner',
          quoteNumber: 'ORC-0800',
          customerName: 'Cliente Muitas Tags',
          items: [{ name: 'Kit Completo', quantity: 2, unitPrice: 100 }],
          totalPrice: 200,
          deliveryDate: '2099-12-28',
          tags: twentyTags,
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const res = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0800',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-20-tags-limit',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(res.success).toBe(true);
      const createdOrder = records.get(`orders/${res.orderId}`);
      expect(Array.isArray(createdOrder?.tags)).toBe(true);
      expect(createdOrder.tags).toHaveLength(20);
      expect(createdOrder.tags.some((t: any) => t.name === 'Aguardando Sinal')).toBe(true);
    });

    it('aceita discount: null na validação de argumentos de update_quote sem erro de parseLocalizedMoney', () => {
      const validated = validateToolArguments('update_quote', {
        quoteNumber: 'ORC-0001',
        discount: null,
        discountType: null,
        confirmed: true,
        idempotencyKey: 'onda2-p2-nullable-discount',
      });

      expect(validated).toMatchObject({
        quoteNumber: 'ORC-0001',
        discount: null,
        discountType: null,
        confirmed: true,
      });
    });

    it('trunca notes do pedido convertido para no máximo 1000 caracteres e rejeita pedido não-permuta com brinde zerado por desconto de 100%', async () => {
      const longNotes = 'A'.repeat(1200);
      const { db, records } = createInMemoryDb([
        ['quotes/q-long-notes', {
          userId: 'owner',
          quoteNumber: 'ORC-0901',
          customerName: 'Cliente Notas Longas',
          items: [{ name: 'Kit Festa', quantity: 1, unitPrice: 120 }],
          totalPrice: 120,
          deliveryDate: '2099-12-28',
          notes: longNotes,
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['quotes/q-gift-100-discount', {
          userId: 'owner',
          quoteNumber: 'ORC-0902',
          customerName: 'Cliente Desconto 100%',
          items: [
            { name: 'Caixa Luxo', quantity: 1, unitPrice: 100 },
            { name: 'Tag Brinde', quantity: 2, unitPrice: 0, isGift: true },
          ],
          subtotal: 100,
          discount: 100,
          discountType: 'percent',
          totalPrice: 0,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const okRes = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0901',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-long-notes-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(okRes.success).toBe(true);
      const createdOrder = records.get(`orders/${okRes.orderId}`);
      expect(createdOrder?.notes).toHaveLength(1000);
      expect(createdOrder?.notes.startsWith('Gerado do orçamento ORC-0901\n')).toBe(true);

      await expect(executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0902',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-gift-zero-01',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'invalid-argument',
      });
      expect(records.get('quotes/q-gift-100-discount')?.status).toBe('sent');
    });

    it('aceita conversão com brinde quando subtotal da linha cobrada (price) > 0 mesmo com unitPrice arredondado para 0', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-small-unit', {
          userId: 'owner',
          quoteNumber: 'ORC-0903',
          customerName: 'Cliente Volume Alto',
          items: [
            { name: 'Adesivo Mini', quantity: 100, unitPrice: 1 },
            { name: 'Tag Brinde', quantity: 1, unitPrice: 0, isGift: true },
          ],
          subtotal: 100,
          discount: 99.6,
          discountType: 'fixed',
          totalPrice: 0.4,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      const res = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0903',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-small-unit-price',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(res.success).toBe(true);
      const createdOrder = records.get(`orders/${res.orderId}`);
      expect(createdOrder?.items[0]).toMatchObject({
        name: 'Adesivo Mini',
        quantity: 100,
        unitPrice: 0,
        price: 0.4,
      });
    });

    it('encontra orçamento do tenant via quoteNumber mesmo quando mais de 50 outros tenants possuem o mesmo número', async () => {
      const entries: Array<[string, any]> = [];
      for (let i = 1; i <= 60; i += 1) {
        entries.push([`quotes/q-other-${i}`, {
          userId: `other-tenant-${i}`,
          quoteNumber: 'ORC-0001',
          customerName: `Outro ${i}`,
          status: 'draft',
        }]);
      }
      entries.push(['quotes/q-my-tenant', {
        userId: 'owner',
        quoteNumber: 'ORC-0001',
        customerName: 'Minha Cliente',
        status: 'draft',
      }]);

      const { db } = createInMemoryDb(entries);
      const repos = new AiDataRepositories(db);

      const found = await repos.getQuoteDocument(fullScope, 'ORC-0001', 'edit');
      expect(found.id).toBe('q-my-tenant');
      expect(found.data.customerName).toBe('Minha Cliente');
    });

    it('não vincula cliente por substring ("Ana" -> "Ana Maria"), mas vincula quando há match exato de telefone', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-substr-name', {
          userId: 'owner',
          quoteNumber: 'ORC-0950',
          customerName: 'Ana',
          customerPhone: '',
          customerId: null,
          items: [{ name: 'Topo', quantity: 1, unitPrice: 80 }],
          totalPrice: 80,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['quotes/q-exact-phone', {
          userId: 'owner',
          quoteNumber: 'ORC-0951',
          customerName: 'Ana',
          customerPhone: '11977776666',
          customerId: null,
          items: [{ name: 'Topo', quantity: 1, unitPrice: 90 }],
          totalPrice: 90,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['customers/cust-ana-maria', {
          userId: 'owner',
          name: 'Ana Maria',
          phone: '11977776666',
          totalOrders: 3,
          totalSpent: 300,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      // 1) Apenas "Ana" sem telefone NÃO deve vincular "Ana Maria"
      const noLinkRes = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0950',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-no-substring-link',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(noLinkRes.success).toBe(true);
      expect(records.get(`orders/${noLinkRes.orderId}`)?.customerId).toBeNull();
      expect(records.get('customers/cust-ana-maria')).toMatchObject({
        totalOrders: 3,
        totalSpent: 300,
      });

      // 2) "Ana" com telefone exato de "Ana Maria" DEVE vincular "cust-ana-maria"
      const phoneLinkRes = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0951',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-exact-phone-link',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(phoneLinkRes.success).toBe(true);
      expect(records.get(`orders/${phoneLinkRes.orderId}`)?.customerId).toBe('cust-ana-maria');
      expect(records.get('customers/cust-ana-maria')).toMatchObject({
        totalOrders: 4,
        totalSpent: 390,
      });
    });

    it('rejeita conversão quando customerId vinculado não existe (not-found) ou pertence a outro tenant (permission-denied)', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-missing-cust', {
          userId: 'owner',
          quoteNumber: 'ORC-0960',
          customerName: 'Cliente Apagado',
          customerId: 'cust-deleted',
          items: [{ name: 'Topo', quantity: 1, unitPrice: 100 }],
          totalPrice: 100,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['quotes/q-other-cust', {
          userId: 'owner',
          quoteNumber: 'ORC-0961',
          customerName: 'Cliente Outro Tenant',
          customerId: 'cust-foreign',
          items: [{ name: 'Topo', quantity: 1, unitPrice: 100 }],
          totalPrice: 100,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['customers/cust-foreign', {
          userId: 'other-user',
          name: 'Cliente Outro Tenant',
          phone: '11911112222',
          totalOrders: 2,
          totalSpent: 200,
        }],
      ]);
      const executor = new AiToolsExecutor(new AiDataRepositories(db));

      await expect(executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0960',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-missing-cust',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'not-found',
      });

      await expect(executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0961',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-foreign-cust',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes)).rejects.toMatchObject({
        code: 'permission-denied',
      });

      expect([...records.keys()].some((k) => k.startsWith('orders/'))).toBe(false);
      expect([...records.keys()].some((k) => k.startsWith('salesLedger/'))).toBe(false);
      expect(records.get('quotes/q-missing-cust')?.status).toBe('sent');
      expect(records.get('quotes/q-other-cust')?.status).toBe('sent');
    });

    it('usa customerId e telefone transacionais quando o orçamento é atualizado concorrentemente entre a pré-leitura e a transação', async () => {
      const { db, records } = createInMemoryDb([
        ['quotes/q-concurrent', {
          userId: 'owner',
          quoteNumber: 'ORC-0962',
          customerName: 'Marina Silva',
          customerPhone: '',
          customerId: null,
          items: [{ name: 'Kit Festa', quantity: 1, unitPrice: 150 }],
          totalPrice: 150,
          deliveryDate: '2099-12-28',
          status: 'sent',
          validUntil: '2099-12-20',
          isExchange: false,
        }],
        ['customers/cust-old', {
          userId: 'owner',
          name: 'Marina Silva',
          phone: '11988880000',
          totalOrders: 1,
          totalSpent: 100,
        }],
        ['customers/cust-new', {
          userId: 'owner',
          name: 'Marina Nova',
          phone: '11977779999',
          totalOrders: 2,
          totalSpent: 200,
        }],
      ]);

      const originalRunTx = db.runTransaction;
      db.runTransaction = vi.fn(async (cb: (tx: any) => Promise<any>) => {
        // Simula alteração concorrente no orçamento antes da leitura transacional
        const current = records.get('quotes/q-concurrent');
        records.set('quotes/q-concurrent', {
          ...current,
          customerId: 'cust-new',
          customerName: 'Marina Nova',
        });
        return originalRunTx(cb);
      });

      const executor = new AiToolsExecutor(new AiDataRepositories(db));
      const res = await executeScopedToolByName(executor, 'update_quote_status', {
        quoteNumber: 'ORC-0962',
        status: 'approved',
        convertToOrder: true,
        idempotencyKey: 'onda2-p2-concurrent-cust',
        confirmed: true,
      }, fullScope, fullScope.mcpScopes);

      expect(res.success).toBe(true);
      expect(records.get(`orders/${res.orderId}`)).toMatchObject({
        customerId: 'cust-new',
        customerName: 'Marina Nova',
        customerPhone: '5511977779999',
      });
      expect(records.get('customers/cust-old')).toMatchObject({
        totalOrders: 1,
        totalSpent: 100,
      });
      expect(records.get('customers/cust-new')).toMatchObject({
        totalOrders: 3,
        totalSpent: 350,
      });
    });
  });
});
