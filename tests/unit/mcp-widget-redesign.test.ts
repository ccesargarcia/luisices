import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { AiToolsExecutor } = require('../../functions/ai/tools.js');
const { TOOLS_METADATA } = require('../../functions/mcp/openapi.js');
const { TOOL_SCOPE_MAP } = require('../../functions/mcp/constants.js');
const { ORDER_CREATE_WIDGET_HTML, ORDER_CREATE_WIDGET_URI } = require('../../functions/mcp/orderCreateWidget.js');
const { ORDER_EDIT_WIDGET_HTML } = require('../../functions/mcp/orderEditWidget.js');
const { QUOTE_WIDGET_HTML, QUOTE_WIDGET_URI } = require('../../functions/mcp/quoteWidget.js');
const { PAYMENT_WIDGET_HTML, PAYMENT_WIDGET_URI } = require('../../functions/mcp/paymentWidget.js');
const { ORDER_LIST_WIDGET_HTML, ORDER_LIST_WIDGET_URI } = require('../../functions/mcp/orderListWidget.js');
const { formatToolResultText } = require('../../functions/mcp/presentation.js');

const formScope = {
  uid: 'owner-1',
  isAdmin: false,
  permissions: { orders: { edit: true }, quotes: { create: true, edit: true } },
  mcpScopes: ['orders:update', 'quotes:write', 'payments:write'],
};

describe('widgets MCP Luisices mobile', () => {
  it('associa os formulários de orçamento e pagamento aos escopos de escrita já existentes', () => {
    expect(TOOLS_METADATA.find((tool: any) => tool.name === 'get_quote_form')).toMatchObject({ scope: 'quotes:write' });
    expect(TOOLS_METADATA.find((tool: any) => tool.name === 'get_order_payment_form')).toMatchObject({ scope: 'payments:write' });
    expect(TOOL_SCOPE_MAP.get_quote_form).toBe('quotes:write');
    expect(TOOL_SCOPE_MAP.get_order_payment_form).toBe('payments:write');
    expect(ORDER_CREATE_WIDGET_URI).toBe('ui://luisices/order-create/v4.html');
    expect(QUOTE_WIDGET_URI).toBe('ui://luisices/quote-form/v3.html');
    expect(PAYMENT_WIDGET_URI).toBe('ui://luisices/payment-register/v3.html');
    expect(ORDER_LIST_WIDGET_URI).toBe('ui://luisices/order-list/v2.html');
  });

  it('abre criação de orçamento sem ler nem gravar dados', async () => {
    const executor = new AiToolsExecutor({});
    await expect(executor.executeGetQuoteForm({}, formScope)).resolves.toMatchObject({
      mode: 'create',
      quote: { items: [{ name: '', quantity: 1, unitPrice: 0 }], status: 'draft' },
    });
  });

  it('retorna prefill estruturado em executeGetOrderForm sem formulário legado 1..11 e sem duplicar texto', async () => {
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
    expect(result.formMarkdown).toBeUndefined();
    expect(result.instructions).toContain('widget interativo');
    expect(formatToolResultText('get_order_form', result)).toBe('Formulário interativo de novo pedido exibido no cartão acima.');
    expect(ORDER_CREATE_WIDGET_HTML).toContain('data.prefill || data.draft || data.order || data');
    expect(ORDER_CREATE_WIDGET_HTML).toContain('src.productCategory');
  });

  it('não duplica linhas detalhadas em query_orders_view quando há pedidos no widget', () => {
    const withOrders = formatToolResultText('query_orders_view', {
      totalFound: 3,
      orders: [
        { orderNumber: '#2026-0001', customerName: 'Ana', productName: 'Topo de Bolo', totalPrice: 80, status: 'pending' },
        { orderNumber: '#2026-0002', customerName: 'Bia', productName: 'Caixas Milk', totalPrice: 120, status: 'in-progress' },
        { orderNumber: '#2026-0003', customerName: 'Cris', productName: 'Convites', totalPrice: 95, status: 'completed' },
      ],
    });
    expect(withOrders).toBe('🔎 3 pedido(s) exibido(s) no cartão acima.');
    expect(withOrders).not.toContain('Ana');
    expect(withOrders).not.toContain('Topo de Bolo');
    expect(withOrders).not.toContain('•');

    const emptyOrders = formatToolResultText('query_orders_view', {
      totalFound: 0,
      orders: [],
    });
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
      state: 'registering-payment', order: { orderNumber: order.orderNumber, totalAmount: 100, paidAmount: 35, remainingAmount: 65 },
    });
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
    const script = ORDER_LIST_WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    expect(() => new vm.Script(script!)).not.toThrow();
  });

  it('usa tokens do host, declara os modos suportados e mantém scripts válidos nos cinco widgets', () => {
    const widgets = [ORDER_CREATE_WIDGET_HTML, ORDER_EDIT_WIDGET_HTML, QUOTE_WIDGET_HTML, PAYMENT_WIDGET_HTML, ORDER_LIST_WIDGET_HTML];
    for (const html of widgets) {
      expect(html).toContain('var(--color-background-primary, Canvas)');
      expect(html).toContain('ui/initialize');
      expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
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
});
