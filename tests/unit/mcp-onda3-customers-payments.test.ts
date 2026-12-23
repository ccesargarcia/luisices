import { describe, expect, it, vi } from 'vitest';

const { AiToolsExecutor } = require('../../functions/ai/tools');
const { validateToolArguments } = require('../../functions/mcp/validation');
const { sanitizeCustomerForAi } = require('../../functions/ai/repositories');

const scope = { uid: 'u1', isAdmin: false, permissions: { customers: { create: true, edit: true }, orders: { edit: true } }, mcpScopes: ['customers:create', 'customers:update', 'payments:write'] };

describe('Onda 3: clientes e pagamentos', () => {
  it('expõe os campos de cadastro country, birthday e status no sanitizador', () => {
    expect(sanitizeCustomerForAi('c1', { country: 'Brasil', birthday: '2000-02-29', status: 'vip' })).toMatchObject({ id: 'c1', country: 'Brasil', birthday: '2000-02-29', status: 'vip' });
  });

  it('aceita país, aniversário e categorias reais do cadastro na prévia', async () => {
    const args = { name: 'Cliente', country: 'Brasil', birthday: '2000-02-29', status: 'recurring', idempotencyKey: 'customer-test-1' };
    expect(validateToolArguments('create_customer', { ...args })).toMatchObject(args);
    const result = await new AiToolsExecutor({}).executeCreateCustomer(args, scope);
    expect(result.preview).toMatchObject({ country: 'Brasil', birthday: '2000-02-29', status: 'recurring' });
  });

  it('rejeita datas inválidas e categorias inexistentes', async () => {
    const executor = new AiToolsExecutor({});
    await expect(executor.executeCreateCustomer({ name: 'Cliente', birthday: '2025-02-29' }, scope)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(executor.executeCreateCustomer({ name: 'Cliente', status: 'regular' }, scope)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it.each(['dinheiro', 'cartao', 'cartao_credito', 'cartao_debito', 'transferencia', 'boleto', 'outro'])('aceita alias de pagamento %s', (method) => {
    expect(validateToolArguments('register_order_payment', { orderNumber: '1', amount: 1, method, idempotencyKey: 'payment-key-1' }).method).toBe(method);
  });

  it.each([{ isExchange: true, status: 'pending' }, { isExchange: false, status: 'cancelled' }])('recusa pagamento de pedido não faturável', async (order) => {
    const data = { ...order, price: 100, userId: 'u1' };
    const db: any = { collection: (name: string) => ({ doc: (id: string) => ({ name, id }) }) };
    db.runTransaction = vi.fn(async (fn: any) => fn({ get: async (ref: any) => ref.name === 'orders' ? { exists: true, data: () => data } : { exists: false } }));
    const executor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'o1', data }), db });
    for (const confirmed of [false, true]) {
      await expect(executor.executeRegisterOrderPayment({ orderNumber: 'o1', amount: 1, method: 'pix', idempotencyKey: 'payment-key-1', confirmed }, scope)).rejects.toMatchObject({ code: 'failed-precondition' });
    }
  });

  it('permite replay idempotente após cancelamento', async () => {
    const crypto = require('node:crypto');
    const args = { orderNumber: 'o1', amount: 1, method: 'pix', idempotencyKey: 'payment-key-1', confirmed: true };
    const payload = { amount: 1, confirmed: true, method: 'pix', orderNumber: 'o1' };
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const data = { status: 'cancelled', price: 100, userId: 'u1' };
    const result = { success: true, orderNumber: 'o1' };
    const db: any = { collection: (name: string) => ({ doc: (id: string) => ({ name, id }) }) };
    db.runTransaction = async (fn: any) => fn({ get: async (ref: any) => ref.name === 'mcpIdempotency' ? { exists: true, data: () => ({ payloadHash, completed: true, result }) } : { exists: ref.name === 'orders', data: () => data } });
    const executor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'o1', data }), db });
    await expect(executor.executeRegisterOrderPayment(args, scope)).resolves.toEqual(result);
  });
  it('registra centavos exatamente e atualiza pedido, evento e ledger na mesma transação', async () => {
    const data = { status: 'pending', price: 0.3, userId: 'u1', payment: { totalAmount: 0.3, paidAmount: 0.1 } };
    const writes: Array<{kind: string; name: string; data: any}> = [];
    const makeRef = (name: string, id: string): any => ({ name, id, collection: (child: string) => ({ doc: (childId: string) => makeRef(`${name}/${id}/${child}`, childId) }) });
    const db: any = { collection: (name: string) => ({ doc: (id: string) => makeRef(name, id) }) };
    db.runTransaction = async (fn: any) => fn({
      get: async (ref: any) => ref.name === 'orders' ? { exists: true, data: () => data } : { exists: false },
      set: (ref: any, value: any) => writes.push({ kind: 'set', name: ref.name, data: value }),
      update: (ref: any, value: any) => writes.push({ kind: 'update', name: ref.name, data: value }),
      create: (ref: any, value: any) => writes.push({ kind: 'create', name: ref.name, data: value }),
    });
    const executor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'o1', data }), db });
    const result = await executor.executeRegisterOrderPayment({ orderNumber: 'o1', amount: 0.2, method: 'dinheiro', idempotencyKey: 'payment-key-2', confirmed: true }, scope);
    expect(result).toMatchObject({ paidAmount: 0.3, remainingAmount: 0, status: 'paid' });
    expect(writes.find((w) => w.name === 'orders')?.data.payment).toMatchObject({ paidAmount: 0.3, remainingAmount: 0, method: 'cash' });
    expect(writes.some((w) => w.name === 'orders/o1/paymentEvents')).toBe(true);
    expect(writes.find((w) => w.name === 'salesLedger')?.data).toMatchObject({ paidAmount: 0.3 });
  });

  it('salva cliente com telefone normalizado e impede duplicata acessível', async () => {
    const writes: any[] = [];
    let duplicate = false;
    const db: any = { collection: (name: string) => ({
      doc: (id = 'novo') => ({ name, id }),
      where: (_field: string, _op: string, value: string) => ({ name, queryValue: value }),
    }) };
    db.runTransaction = async (fn: any) => fn({
      get: async (ref: any) => ref.queryValue ? { docs: duplicate ? [{ id: 'existente', data: () => ({ userId: 'u1', phoneDigits: ref.queryValue }) }] : [] } : { exists: false },
      set: (ref: any, value: any) => writes.push({ ref, value }),
    });
    const executor = new AiToolsExecutor({ db });
    const args = { name: 'Cliente', phone: '(11) 98765-4321', birthday: '2000-02-29', country: 'Brasil', status: 'vip', idempotencyKey: 'customer-key-1', confirmed: true };
    await executor.executeCreateCustomer(args, scope);
    expect(writes.find((w) => w.ref.name === 'customers')?.value).toMatchObject({ phoneDigits: '11987654321', birthday: '2000-02-29', country: 'Brasil', status: 'vip' });
    duplicate = true;
    writes.length = 0;
    await expect(executor.executeCreateCustomer({ ...args, idempotencyKey: 'customer-key-2' }, scope)).rejects.toThrow(/cliente acessível com este telefone/i);
    expect(writes).toHaveLength(0);
  });

  it('bloqueia a alteração para telefone já usado por outro cliente acessível', async () => {
    const writes: any[] = [];
    const current = { userId: 'u1', name: 'Cliente', phone: '11911111111' };
    const db: any = { collection: (name: string) => ({
      doc: (id: string) => ({ name, id }),
      where: (_field: string, _op: string, value: string) => ({ name, queryValue: value }),
    }) };
    db.runTransaction = async (fn: any) => fn({
      get: async (ref: any) => ref.queryValue ? { docs: [{ id: 'outro', data: () => ({ userId: 'u1', phoneDigits: ref.queryValue }) }] } : ref.name === 'customers' ? { exists: true, data: () => current } : { exists: false },
      set: (ref: any, value: any) => writes.push({ ref, value }),
      update: (ref: any, value: any) => writes.push({ ref, value }),
    });
    const executor = new AiToolsExecutor({ db, getScopedCustomerDocument: async () => ({ id: 'cliente', data: current }) });
    await expect(executor.executeUpdateCustomer({ customerId: 'cliente', phone: '(11) 98765-4321', idempotencyKey: 'customer-update-1', confirmed: true }, scope)).rejects.toThrow(/outro cliente acessível com este telefone/i);
    expect(writes).toHaveLength(0);
  });

  it('reconhece replay legado pelo histórico após cancelamento sem registrar pagamento de novo', async () => {
    const payment = { amount: 1, method: 'pix', idempotencyKey: 'payment-legacy-1', notes: null };
    const data = { status: 'cancelled', userId: 'u1', price: 10, payment: { totalAmount: 10, paidAmount: 1, history: [payment] } };
    const writes: any[] = [];
    const db: any = { collection: (name: string) => ({ doc: (id: string) => ({ name, id }) }) };
    db.runTransaction = async (fn: any) => fn({
      get: async (ref: any) => ref.name === 'orders' ? { exists: true, data: () => data } : { exists: false },
      set: (ref: any, value: any) => writes.push({ ref, value }),
    });
    const executor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'o1', data }), db });
    const args = { orderNumber: 'o1', amount: 1, method: 'pix', idempotencyKey: 'payment-legacy-1', confirmed: true };
    await expect(executor.executeRegisterOrderPayment(args, scope)).resolves.toMatchObject({ success: true, duplicate: true, payment });
    expect(writes.map((w) => w.ref.name)).toEqual(['mcpIdempotency']);
    await expect(executor.executeRegisterOrderPayment({ ...args, amount: 2 }, scope)).rejects.toMatchObject({ code: 'already-exists' });
  });

  it.each([
    {
      name: 'origem MCP externa, mantém Aguardando Sinal e aprovação abaixo de 30%',
      orderSource: 'mcp-external',
      totalAmount: 2000,
      paidAmount: 0,
      amount: 100,
      expectedSource: 'mcp-external',
      expectedApproval: true,
      expectedTagsRemoved: false,
    },
    {
      name: 'origem ChatGPT, remove Aguardando Sinal e limpa aprovação ao atingir 30% acumulado',
      orderSource: 'chatgpt-mcp',
      totalAmount: 2000,
      paidAmount: 500,
      amount: 100,
      expectedSource: 'chatgpt-mcp',
      expectedApproval: false,
      expectedTagsRemoved: true,
    },
    {
      name: 'remove Aguardando Sinal e limpa aprovação ao quitar o pedido',
      orderSource: 'mcp-api-key',
      totalAmount: 100,
      paidAmount: 0,
      amount: 100,
      expectedSource: 'mcp-api-key',
      expectedApproval: false,
      expectedTagsRemoved: true,
    },
  ])('$name', async ({ orderSource, totalAmount, paidAmount, amount, expectedSource, expectedApproval, expectedTagsRemoved }) => {
    const data = {
      status: 'pending',
      price: totalAmount,
      userId: 'u1',
      requiresFinancialApproval: true,
      tags: [
        { name: 'MCP externo', color: '#10a37f' },
        { name: 'Aguardando Sinal', color: '#f59e0b' },
        { name: 'teste', color: '#6366f1' },
      ],
      payment: { totalAmount, paidAmount, history: paidAmount > 0 ? [{ amount: paidAmount, method: 'pix' }] : [] },
    };
    const writes: Array<{ kind: string; name: string; data: any }> = [];
    const makeRef = (name: string, id: string): any => ({ name, id, collection: (child: string) => ({ doc: (childId: string) => makeRef(`${name}/${id}/${child}`, childId) }) });
    const db: any = { collection: (name: string) => ({ doc: (id: string) => makeRef(name, id) }) };
    db.runTransaction = async (fn: any) => fn({
      get: async (ref: any) => ref.name === 'orders' ? { exists: true, data: () => data } : { exists: false },
      set: (ref: any, value: any) => writes.push({ kind: 'set', name: ref.name, data: value }),
      update: (ref: any, value: any) => writes.push({ kind: 'update', name: ref.name, data: value }),
      create: (ref: any, value: any) => writes.push({ kind: 'create', name: ref.name, data: value }),
    });
    const executor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'o1', data }), db });

    await executor.executeRegisterOrderPayment(
      { orderNumber: 'o1', amount, method: 'pix', idempotencyKey: `payment-source-${orderSource}`, confirmed: true },
      { ...scope, orderSource },
    );

    const orderWrite = writes.find((w) => w.name === 'orders')?.data;
    expect(orderWrite.payment.history.at(-1)).toMatchObject({ source: expectedSource });
    expect(writes.find((w) => w.name === 'orders/o1/paymentEvents')?.data).toMatchObject({ source: expectedSource });
    if (expectedTagsRemoved) {
      expect(orderWrite.tags.map((tag: any) => tag.name)).toEqual(['MCP externo', 'teste']);
    } else {
      expect(orderWrite.tags).toBeUndefined();
    }
    expect(orderWrite.requiresFinancialApproval).toBe(expectedApproval);
  });

});
