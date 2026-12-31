import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const backendRequire = createRequire(new URL('../../functions/package.json', import.meta.url));
const firebaseApp = backendRequire('firebase-admin/app');
if (firebaseApp.getApps().length === 0) {
  firebaseApp.initializeApp({ projectId: 'demo-luisices-unit' });
}

const { AiToolsExecutor } = require('../../functions/ai/tools.js');
const { TOOLS_METADATA } = require('../../functions/mcp/openapi.js');
const { TOOL_SCOPE_MAP } = require('../../functions/mcp/constants.js');
const { ORDER_CREATE_WIDGET_HTML, ORDER_CREATE_WIDGET_URI } = require('../../functions/mcp/orderCreateWidget.js');
const { ORDER_EDIT_WIDGET_HTML, ORDER_EDIT_WIDGET_URI, mapInitialExchangeItems } = require('../../functions/mcp/orderEditWidget.js');
const { QUOTE_WIDGET_HTML, QUOTE_WIDGET_URI, buildQuoteDraftModel, buildQuoteTagsFromInput, buildDeliveryDateUpdate } = require('../../functions/mcp/quoteWidget.js');
const { PAYMENT_WIDGET_HTML, PAYMENT_WIDGET_URI } = require('../../functions/mcp/paymentWidget.js');
const { ORDER_LIST_WIDGET_HTML, ORDER_LIST_WIDGET_URI } = require('../../functions/mcp/orderListWidget.js');
const { formatToolResultText } = require('../../functions/mcp/presentation.js');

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

const formScope = {
  uid: 'owner-1',
  isAdmin: false,
  permissions: { orders: { edit: true }, quotes: { create: true, edit: true } },
  mcpScopes: ['orders:update', 'quotes:write', 'payments:write'],
};

describe('widgets MCP Luisices mobile', () => {
  it('mantém o ID resolvido do orçamento para mutações e restaura o rascunho ao voltar da prévia', () => {
    const original = {
      mode: 'edit',
      quote: { id: 'quote-document-id', quoteNumber: 'ORC-0001', customerName: 'Nome inicial', items: [] },
    };
    const pendingArgs = {
      quoteNumber: 'quote-document-id',
      customerName: 'Nome revisado',
      items: [{ name: 'Novo item', quantity: 2, unitPrice: 14.5 }],
      deliveryDate: '2026-12-20',
      tags: ['Urgente'],
      idempotencyKey: 'widget-preview-only-key',
    };

    const restored = buildQuoteDraftModel(original, pendingArgs);

    expect(restored.quote).toMatchObject({
      id: 'quote-document-id',
      quoteNumber: 'ORC-0001',
      customerName: 'Nome revisado',
      items: [{ name: 'Novo item', quantity: 2, unitPrice: 14.5 }],
      deliveryDate: '2026-12-20',
      tags: ['Urgente'],
    });
    expect(restored.quote).not.toHaveProperty('idempotencyKey');
    expect(QUOTE_WIDGET_HTML).toContain('a.quoteNumber=model.quote.id||model.quote.quoteNumber');
    expect(QUOTE_WIDGET_HTML).toContain('model=buildQuoteDraftModel(model,{...pendingArgs,deliveryDate:pendingDeliveryDate||null});renderForm(model)');
  });

  it('mostra nomes de tags existentes e preserva seus objetos e cores ao salvar edição', () => {
    const tags = [{ name: 'VIP', color: 'rgb(2 132 199)' }, { name: 'Urgente', color: 'rgb(220 38 38)' }];
    expect(buildQuoteTagsFromInput(tags, 'VIP, Urgente')).toEqual(tags);
    expect(buildQuoteTagsFromInput(tags, 'VIP, Nova')).toEqual([
      tags[0],
      'Nova',
    ]);
    expect(QUOTE_WIDGET_HTML).toContain('tag=>typeof tag===\'string\'?tag:tag?.name||\'\'');
    expect(QUOTE_WIDGET_HTML).toContain('buildQuoteTagsFromInput(model.quote.tags,fd.get(\'tags\'))');
  });

  it('omite data de entrega antiga sem alteração e envia null somente quando ela é apagada', () => {
    const original = { mode: 'edit', quote: { id: 'quote-id', deliveryDate: '2026-11-20' } };
    const changedDraft = buildQuoteDraftModel(original, { deliveryDate: '2026-12-20' });
    const clearedDraft = buildQuoteDraftModel(original, { deliveryDate: null });
    const noDateOriginal = { mode: 'edit', quote: { id: 'quote-without-date', deliveryDate: '' } };
    const afterFirstReturn = buildQuoteDraftModel(noDateOriginal, { deliveryDate: '2026-12-20' });
    const afterSecondReturn = buildQuoteDraftModel(afterFirstReturn, { deliveryDate: null });

    expect(buildDeliveryDateUpdate(original.quote.deliveryDate, original.quote.deliveryDate)).toEqual({ changed: false });
    expect(buildDeliveryDateUpdate(original.quote.deliveryDate, changedDraft.quote.deliveryDate)).toEqual({ changed: true, value: '2026-12-20' });
    expect(buildDeliveryDateUpdate(original.quote.deliveryDate, clearedDraft.quote.deliveryDate)).toEqual({ changed: true, value: null });
    expect(afterSecondReturn.quote.deliveryDate).toBeNull();
    expect(buildDeliveryDateUpdate(noDateOriginal.quote.deliveryDate, afterSecondReturn.quote.deliveryDate)).toEqual({ changed: false });
    expect(QUOTE_WIDGET_HTML).toContain('if(deliveryDateUpdate.changed)a.deliveryDate=deliveryDateUpdate.value');
    expect(QUOTE_WIDGET_HTML).toContain('originalDeliveryDate,fd.get(\'deliveryDate\')');
    expect(QUOTE_WIDGET_HTML).toContain('originalDeliveryDate=model.mode===\'edit\'?String(q.deliveryDate||\'\'):\'\'');
    expect(QUOTE_WIDGET_HTML).toContain('pendingDeliveryDate=String(fd.get(\'deliveryDate\')||\'\')');
    expect(QUOTE_WIDGET_HTML).toContain('deliveryDate:pendingDeliveryDate||null');
  });

  it('associa os formulários de orçamento e pagamento aos escopos de escrita já existentes', () => {
    expect(TOOLS_METADATA.find((tool: any) => tool.name === 'get_quote_form')).toMatchObject({ scope: 'quotes:write' });
    expect(TOOLS_METADATA.find((tool: any) => tool.name === 'get_order_payment_form')).toMatchObject({ scope: 'payments:write' });
    expect(TOOL_SCOPE_MAP.get_quote_form).toBe('quotes:write');
    expect(TOOL_SCOPE_MAP.get_order_payment_form).toBe('payments:write');
    expect(ORDER_CREATE_WIDGET_URI).toBe('ui://luisices/order-create/v6.html');
    expect(QUOTE_WIDGET_URI).toBe('ui://luisices/quote-form/v7.html');
    expect(PAYMENT_WIDGET_URI).toBe('ui://luisices/payment-register/v5.html');
    expect(ORDER_LIST_WIDGET_URI).toBe('ui://luisices/order-list/v2.html');
  });

  it('abre criação de orçamento sem ler nem gravar dados', async () => {
    const executor = new AiToolsExecutor({});
    await expect(executor.executeGetQuoteForm({}, formScope)).resolves.toMatchObject({
      mode: 'create',
      quote: { items: [{ name: '', quantity: 1, unitPrice: 0 }], status: 'draft' },
    });
  });

  it('preserva formMarkdown para clientes não-widget, publica prefill completo no schema e omite formMarkdown no MCP tools/call', async () => {
    const executor = new AiToolsExecutor({});
    const result = await executor.executeGetOrderForm(
      {
        customerName: 'Maria Silva',
        customerPhone: '11999999999',
        productCategory: 'Caixas Milk',
        deliveryDate: '2026-12-20',
        notes: 'Tema Safari',
      },
      formScope,
    );

    expect(result).toMatchObject({
      success: true,
      templateTitle: 'Novo pedido',
      customerName: 'Maria Silva',
      customerPhone: '11999999999',
      productCategory: 'Caixas Milk',
      deliveryDate: '2026-12-20',
      notes: 'Tema Safari',
      prefill: {
        customerName: 'Maria Silva',
        customerPhone: '11999999999',
        productCategory: 'Caixas Milk',
        deliveryDate: '2026-12-20',
        notes: 'Tema Safari',
      },
    });
    expect(result.formMarkdown).toContain('1. **Nome do Cliente:** Maria Silva');
    expect(result.formMarkdown).toContain('2. **Telefone / WhatsApp:** 11999999999');
    expect(result.formMarkdown).toContain('6. **Data de Entrega / Data da Festa:** 2026-12-20');
    expect(result.formMarkdown).toContain('11. **Observações & Acabamentos:** Tema Safari');
    expect(result.instructions).toContain('Markdown');
    expect(formatToolResultText('get_order_form', result)).toBe(result.formMarkdown);
    expect(formatToolResultText('get_order_form', result, { hasUiWidget: true })).toBe('Formulário interativo de novo pedido exibido no cartão acima.');
    expect(ORDER_CREATE_WIDGET_HTML).toContain('data.prefill || data.draft || data.order || data');
    expect(ORDER_CREATE_WIDGET_HTML).toContain('src.productCategory');

    const orderFormMeta = TOOLS_METADATA.find((tool: any) => tool.name === 'get_order_form');
    expect(orderFormMeta?.requestBody?.properties).toMatchObject({
      customerName: { type: 'string' },
      customerPhone: { type: 'string' },
      productCategory: { type: 'string' },
      deliveryDate: { type: 'string' },
      notes: { type: 'string' },
    });

    const endpointPath = require.resolve('../../functions/mcp/endpoint.js');
    const authPath = require.resolve('../../functions/mcp/auth.js');
    const firestoreModule = backendRequire('firebase-admin/firestore');
    const savedEndpointCache = require.cache[endpointPath];
    const savedAuthCache = require.cache[authPath];

    try {
      const mockDb: any = {
        collection: () => ({
          doc: () => ({
            update: async () => ({}),
            set: async () => ({}),
            get: async () => ({ exists: false, data: () => undefined }),
          }),
          add: async () => ({ id: 'audit-1' }),
          where: () => ({
            limit: () => ({
              get: async () => ({ empty: true, docs: [] }),
            }),
          }),
        }),
      };
      vi.spyOn(firestoreModule, 'getFirestore').mockReturnValue(mockDb);

      const authModule = require(authPath);
      vi.spyOn(authModule, 'validateMcpRequest').mockResolvedValue({
        success: true,
        keyData: { keyId: 'key-1', userId: 'owner-1', scopes: ['orders:draft', 'quotes:write'] },
        scope: { uid: 'owner-1', isAdmin: false, permissions: { quotes: { edit: true } }, mcpScopes: ['orders:draft', 'quotes:write'] },
        keyHash: createHash('sha256').update('unit-test-token').digest('hex'),
      });

      delete require.cache[endpointPath];
      const endpointWithMockAuth = require(endpointPath);

      const genericMcpRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        {
          method: 'POST',
          path: '/mcp',
          headers: {},
          body: {
            jsonrpc: '2.0',
            id: 98,
            method: 'tools/call',
            params: {
              name: 'get_order_form',
              arguments: {
                customerName: 'Maria Silva',
                customerPhone: '11999999999',
                productCategory: 'Caixas Milk',
                deliveryDate: '2026-12-20',
                notes: 'Tema Safari',
              },
            },
          },
        },
        genericMcpRes,
      );

      expect(genericMcpRes.statusCode).toBe(200);
      expect(genericMcpRes.body.result.content[0].text).toContain('1. **Nome do Cliente:** Maria Silva');
      expect(genericMcpRes.body.result.structuredContent.formMarkdown).toContain('1. **Nome do Cliente:** Maria Silva');
      expect(genericMcpRes.body.result.structuredContent.instructions).toContain('Markdown');

      const uiMcpRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        {
          method: 'POST',
          path: '/mcp',
          headers: {},
          body: {
            jsonrpc: '2.0',
            id: 99,
            method: 'tools/call',
            params: {
              name: 'get_order_form',
              _meta: {
                'openai/userAgent': 'ChatGPT/1.0',
              },
              arguments: {
                customerName: 'Maria Silva',
                customerPhone: '11999999999',
                productCategory: 'Caixas Milk',
                deliveryDate: '2026-12-20',
                notes: 'Tema Safari',
              },
            },
          },
        },
        uiMcpRes,
      );

      expect(uiMcpRes.statusCode).toBe(200);
      expect(uiMcpRes.body.result.content).toEqual([
        { type: 'text', text: 'Formulário interativo de novo pedido exibido no cartão acima.' },
      ]);
      expect(uiMcpRes.body.result.structuredContent).toMatchObject({
        success: true,
        prefill: {
          customerName: 'Maria Silva',
          customerPhone: '11999999999',
          productCategory: 'Caixas Milk',
          deliveryDate: '2026-12-20',
          notes: 'Tema Safari',
        },
      });
      expect(uiMcpRes.body.result.structuredContent.formMarkdown).toBeUndefined();
      expect(uiMcpRes.body.result.structuredContent.instructions).toContain('widget interativo');

      const restRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        {
          method: 'POST',
          path: '/tools/get_order_form',
          headers: {},
          body: {
            customerName: 'Maria Silva',
            customerPhone: '11999999999',
            productCategory: 'Caixas Milk',
            deliveryDate: '2026-12-20',
            notes: 'Tema Safari',
          },
        },
        restRes,
      );

      expect(restRes.statusCode).toBe(200);
      expect(restRes.body.summary).toContain('1. **Nome do Cliente:** Maria Silva');
      expect(restRes.body.data.formMarkdown).toContain('1. **Nome do Cliente:** Maria Silva');
      expect(restRes.body.data.prefill).toMatchObject({
        customerName: 'Maria Silva',
        customerPhone: '11999999999',
        productCategory: 'Caixas Milk',
        deliveryDate: '2026-12-20',
        notes: 'Tema Safari',
      });

      const quoteEditRes = createMockRes();
      await endpointWithMockAuth.chatGptToolsEndpoint(
        {
          method: 'POST',
          path: '/mcp',
          headers: {},
          body: {
            jsonrpc: '2.0',
            id: 100,
            method: 'tools/call',
            params: {
              name: 'update_quote',
              arguments: {
                quoteNumber: 'quote-doc-id',
                tags: [{ name: 'VIP', color: 'rgb(2 132 199)' }],
                idempotencyKey: 'quote-tag-object-key',
                confirmed: false,
              },
            },
          },
        },
        quoteEditRes,
      );

      expect(quoteEditRes.statusCode).toBe(200);
      expect(quoteEditRes.body.error?.code).not.toBe(-32602);
      expect(quoteEditRes.body.error?.message || '').not.toContain('arguments.tags[0] deve ser texto');
    } finally {
      delete require.cache[endpointPath];
      if (savedEndpointCache) require.cache[endpointPath] = savedEndpointCache;
      if (savedAuthCache) require.cache[authPath] = savedAuthCache;
      vi.restoreAllMocks();
    }
  });

  it('não duplica linhas detalhadas em query_orders_view quando há widget, mas preserva lista para clientes sem widget', () => {
    const payload = {
      totalFound: 3,
      orders: [
        { orderNumber: '#2026-0001', customerName: 'Ana', productName: 'Topo de Bolo', totalPrice: 80, status: 'pending' },
        { orderNumber: '#2026-0002', customerName: 'Bia', productName: 'Caixas Milk', totalPrice: 120, status: 'in-progress' },
        { orderNumber: '#2026-0003', customerName: 'Cris', productName: 'Convites', totalPrice: 95, status: 'completed' },
      ],
    };
    const withOrdersWidget = formatToolResultText('query_orders_view', payload, { hasUiWidget: true });
    expect(withOrdersWidget).toBe('🔎 3 pedido(s) exibido(s) no cartão acima.');
    expect(withOrdersWidget).not.toContain('Ana');
    expect(withOrdersWidget).not.toContain('Topo de Bolo');
    expect(withOrdersWidget).not.toContain('•');

    const withOrdersRest = formatToolResultText('query_orders_view', payload);
    expect(withOrdersRest).toContain('3 pedidos encontrados');
    expect(withOrdersRest).toContain('Ana');
    expect(withOrdersRest).toContain('Topo de Bolo');

    const emptyOrders = formatToolResultText('query_orders_view', {
      totalFound: 0,
      orders: [],
    }, { hasUiWidget: true });
    expect(emptyOrders).toBe('🔎 Nenhum pedido encontrado.');
  });

  it('carrega apenas o orçamento autorizado e bloqueia orçamento aprovado', async () => {
    const data = {
      quoteNumber: 'ORC-0042', userId: 'owner-1', customerName: 'Cliente', totalPrice: 120,
      items: [{ name: 'Caixa', quantity: 2, unitPrice: 60 }], isExchange: true, tags: ['VIP'], status: 'draft',
    };
    const executor = new AiToolsExecutor({ getQuoteDocument: async () => ({ id: 'quote-1', data }) });
    await expect(executor.executeGetQuoteForm({ quoteNumber: '#ORC-0042' }, formScope)).resolves.toMatchObject({
      mode: 'edit', quote: { quoteNumber: 'ORC-0042', totalPrice: 120, isExchange: true, tags: ['VIP'] },
    });
    const lockedExecutor = new AiToolsExecutor({ getQuoteDocument: async () => ({ id: 'quote-1', data: { ...data, status: 'approved' } }) });
    await expect(lockedExecutor.executeGetQuoteForm({ quoteNumber: 'ORC-0042' }, formScope)).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('carrega saldo e bloqueios do pedido antes de abrir pagamento', async () => {
    const order = { orderNumber: '#2026-0042', customerName: 'Cliente', price: 100, paidAmount: 35, status: 'pending', userId: 'owner-1' };
    const executor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'order-1', data: order }) });
    await expect(executor.executeGetOrderPaymentForm({ orderNumber: order.orderNumber }, formScope)).resolves.toMatchObject({
      state: 'registering-payment', order: { id: 'order-1', orderNumber: order.orderNumber, totalAmount: 100, paidAmount: 35, remainingAmount: 65 },
    });
    expect(PAYMENT_WIDGET_HTML).toContain('orderNumber:order.id||order.orderNumber');
    expect(PAYMENT_WIDGET_HTML).toContain('renderForm({order},pendingArgs)');
    expect(PAYMENT_WIDGET_HTML).toContain('values?.notes||\'\'');
    const exchangeExecutor = new AiToolsExecutor({ getScopedOrderDocument: async () => ({ id: 'order-1', data: { ...order, isExchange: true } }) });
    await expect(exchangeExecutor.executeGetOrderPaymentForm({ orderNumber: order.orderNumber }, formScope)).resolves.toMatchObject({ order: { isExchange: true } });
  });

  it('apresenta a consulta de pedidos em cartões sem ações de escrita ou overflow horizontal', () => {
    expect(ORDER_LIST_WIDGET_HTML).toContain('ui/notifications/tool-result');
    expect(ORDER_LIST_WIDGET_HTML).toContain('pedidos encontrados');
    expect(ORDER_LIST_WIDGET_HTML).toContain('totalPrice');
    expect(ORDER_LIST_WIDGET_HTML).toContain('hasMore');
    expect(ORDER_LIST_WIDGET_HTML).not.toContain('tools/call');
    expect(ORDER_LIST_WIDGET_HTML).not.toMatch(/overflow-x|overflow:\s*auto/i);
    expect(ORDER_LIST_WIDGET_HTML).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(ORDER_LIST_WIDGET_HTML).toContain("availableDisplayModes:['inline']");
    const script = ORDER_LIST_WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
    expect(script).toBeTruthy();
    expect(() => new vm.Script(script!)).not.toThrow();
  });

  it('usa tokens do host, declara os modos suportados e mantém scripts válidos nos cinco widgets', () => {
    const widgets = [ORDER_CREATE_WIDGET_HTML, ORDER_EDIT_WIDGET_HTML, QUOTE_WIDGET_HTML, PAYMENT_WIDGET_HTML, ORDER_LIST_WIDGET_HTML];
    for (const html of widgets) {
      expect(html).toContain('var(--color-background-primary, Canvas)');
      expect(html).toContain('ui/initialize');
      expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      const script = html.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
      expect(script).toBeTruthy();
      expect(() => new vm.Script(script!)).not.toThrow();
    }
    for (const html of [ORDER_CREATE_WIDGET_HTML, ORDER_EDIT_WIDGET_HTML, QUOTE_WIDGET_HTML, PAYMENT_WIDGET_HTML]) {
      expect(html).toMatch(/availableDisplayModes:\s*\['inline',\s*'fullscreen'\]/);
      expect(html).toContain('ui/request-display-mode');
    }
    expect(ORDER_LIST_WIDGET_HTML).toContain("availableDisplayModes:['inline']");
    expect(widgets[0]).toContain('min-height: 48px !important');
    expect(widgets[0]).toContain('min-height: 46px !important');
  });

  it('permite listar e executar get_order_form com token apenas orders:create ou apenas orders:draft', async () => {
    const { TOOL_ACCEPTED_SCOPES_MAP, getAcceptedToolScopes } = require('../../functions/mcp/constants.js');
    expect(TOOL_SCOPE_MAP.get_order_form).toBe('orders:draft');
    expect(TOOL_ACCEPTED_SCOPES_MAP.get_order_form).toEqual(['orders:create', 'orders:draft']);
    expect(getAcceptedToolScopes('get_order_form')).toEqual(['orders:create', 'orders:draft']);

    const endpointPath = require.resolve('../../functions/mcp/endpoint.js');
    const authPath = require.resolve('../../functions/mcp/auth.js');
    const firestoreModule = backendRequire('firebase-admin/firestore');
    const savedEndpointCache = require.cache[endpointPath];
    const savedAuthCache = require.cache[authPath];

    try {
      const mockDb: any = {
        collection: () => ({
          doc: () => ({
            update: async () => ({}),
            set: async () => ({}),
            get: async () => ({ exists: false, data: () => undefined }),
          }),
          add: async () => ({ id: 'audit-1' }),
          where: () => ({
            limit: () => ({
              get: async () => ({ empty: true, docs: [] }),
            }),
          }),
        }),
      };
      vi.spyOn(firestoreModule, 'getFirestore').mockReturnValue(mockDb);

      const authModule = require(authPath);
      const validateSpy = vi.spyOn(authModule, 'validateMcpRequest');

      delete require.cache[endpointPath];
      const endpointWithMockAuth = require(endpointPath);

      for (const grantedScope of ['orders:create', 'orders:draft']) {
        validateSpy.mockResolvedValue({
          success: true,
          keyData: { keyId: `key-${grantedScope}`, userId: 'owner-1', scopes: [grantedScope] },
          scope: { uid: 'owner-1', isAdmin: false, mcpScopes: [grantedScope] },
          keyHash: createHash('sha256').update(`token-${grantedScope}`).digest('hex'),
        });

        const listRes = createMockRes();
        await endpointWithMockAuth.chatGptToolsEndpoint(
          {
            method: 'POST',
            path: '/mcp',
            headers: {},
            body: {
              jsonrpc: '2.0',
              id: 101,
              method: 'tools/list',
            },
          },
          listRes,
        );

        expect(listRes.statusCode).toBe(200);
        const listedNames = (listRes.body?.result?.tools || []).map((t: any) => t.name);
        expect(listedNames).toContain('get_order_form');

        const callRes = createMockRes();
        await endpointWithMockAuth.chatGptToolsEndpoint(
          {
            method: 'POST',
            path: '/mcp',
            headers: {},
            body: {
              jsonrpc: '2.0',
              id: 102,
              method: 'tools/call',
              params: {
                name: 'get_order_form',
                _meta: { 'openai/userAgent': 'ChatGPT/1.0' },
                arguments: { customerName: 'Cliente Teste' },
              },
            },
          },
          callRes,
        );

        expect(callRes.statusCode).toBe(200);
        expect(callRes.body?.error).toBeUndefined();
        expect(callRes.body?.result?.structuredContent).toMatchObject({
          success: true,
          prefill: { customerName: 'Cliente Teste' },
        });
      }
    } finally {
      delete require.cache[endpointPath];
      if (savedEndpointCache) require.cache[endpointPath] = savedEndpointCache;
      if (savedAuthCache) require.cache[authPath] = savedAuthCache;
      vi.restoreAllMocks();
    }
  });

  it('inclui /tools/get_order_form no buildOpenApiSchema quando allowedScopes possui apenas orders:create', () => {
    const { buildOpenApiSchema } = require('../../functions/mcp/openapi.js');
    const schema = buildOpenApiSchema('https://api.dev.luisices.com.br', ['orders:create']);
    expect(schema.paths['/tools/get_order_form']).toBeDefined();
    expect(schema.paths['/tools/get_order_form'].post.description).toContain('Escopo necessário: orders:create ou orders:draft');
    expect(schema.paths['/tools/create_order']).toBeDefined();
    expect(schema.paths['/tools/convert_catalog_order_to_order']).toBeUndefined();
  });

  it('correção 2 (P2 Codex): editor MCP preserva status e receivedAt ao inicializar, adicionar linha e reconstruir itens de permuta', () => {
    expect(ORDER_EDIT_WIDGET_URI).toBe('ui://luisices/order-edit/v6.html');
    expect(ORDER_EDIT_WIDGET_HTML).toContain("version: '6.0.0'");

    const mapped = mapInitialExchangeItems([
      { name: 'Reels prometido', quantity: 2, value: 50, status: 'promised' },
      { name: 'Papel recebido', quantity: 1, value: 80, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
      { name: 'dinheiro', quantity: 1, value: 300 },
    ]);
    expect(mapped).toEqual([
      { existingIndex: 0, name: 'Reels prometido', quantity: 2, value: 50, status: 'promised' },
      { existingIndex: 1, name: 'Papel recebido', quantity: 1, value: 80, status: 'received', receivedAt: '2026-12-30T20:57:00.000Z' },
      { existingIndex: 2, name: 'dinheiro', quantity: 1, value: 300 },
    ]);
    // Legado não ganha status nem receivedAt inventados
    expect(mapped[2]).not.toHaveProperty('status');
    expect(mapped[2]).not.toHaveProperty('receivedAt');

    // Inicialização no HTML do widget usa status/receivedAt e existingIndex
    expect(ORDER_EDIT_WIDGET_HTML).toContain('mapInitialExchangeItems(order.exchangeItems)');
    // Botão "+ Adicionar item" preserva existingIndex, status e receivedAt das linhas existentes ao re-renderizar
    expect(ORDER_EDIT_WIDGET_HTML).toContain(
      "renderExchangeItems(rows.map((r) => ({\n          ...(r.existingIndex !== undefined ? { existingIndex: r.existingIndex } : {}),\n          name: r.name, quantity: r.quantity || 1, value: r.rawUnitPrice,\n          ...(r.status ? { status: r.status } : {}),\n          ...(r.receivedAt ? { receivedAt: r.receivedAt } : {}),\n        })));",
    );
  });
});
