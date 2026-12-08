import { describe, expect, it } from 'vitest';

const { formatToolResultText } = require('../../functions/mcp/presentation');

describe('MCP response presentation', () => {
  it('shows a compact confirmation preview with the essential order details', () => {
    const text = formatToolResultText('create_order', {
      success: true,
      status: 'preview',
      requiresConfirmation: true,
      preview: {
        customerName: 'Ana',
        productName: 'Caixa milk',
        quantity: 30,
        deliveryDate: '2026-11-12',
        totalPrice: 240,
        customerId: 'internal-id',
        token: 'private-token',
      },
    });

    expect(text).toContain('Prévia pronta para revisar');
    expect(text).toContain('Cliente: Ana');
    expect(text).toContain('Produto: Caixa milk');
    expect(text).toContain('R$');
    expect(text).toContain('Aguardando sua confirmação');
    expect(text).not.toContain('internal-id');
    expect(text).not.toContain('private-token');
  });

  it('summarizes a non-widget result list with at most three readable examples and avoids duplicating query_orders_view', () => {
    const customersText = formatToolResultText('query_customers', {
      totalFound: 5,
      customers: Array.from({ length: 5 }, (_, index) => ({
        name: `Cliente ${index + 1}`,
        phone: `1199999000${index}`,
      })),
      nextPageToken: 'private-page-token',
    });

    expect(customersText).toContain('5 clientes encontrados');
    expect(customersText).toContain('Cliente 1');
    expect(customersText).toContain('Cliente 3');
    expect(customersText).not.toContain('Cliente 4');
    expect(customersText).not.toContain('private-page-token');

    const ordersPayload = {
      totalFound: 5,
      orders: Array.from({ length: 5 }, (_, index) => ({
        orderNumber: `#2030-000${index + 1}`,
        customerName: `Cliente ${index + 1}`,
        productName: 'Topo de bolo',
        status: 'pending',
      })),
    };
    const ordersNonWidgetText = formatToolResultText('query_orders_view', ordersPayload);
    expect(ordersNonWidgetText).toContain('5 pedidos encontrados');
    expect(ordersNonWidgetText).toContain('Cliente 1');
    expect(ordersNonWidgetText).not.toContain('Cliente 4');

    const ordersWidgetText = formatToolResultText('query_orders_view', ordersPayload, { hasUiWidget: true });
    expect(ordersWidgetText).toBe('🔎 5 pedido(s) exibido(s) no cartão acima.');
    expect(ordersWidgetText).not.toContain('Cliente 1');
  });

  it('confirms successful mutations briefly and never prints technical fields', () => {
    const text = formatToolResultText('create_customer', {
      success: true,
      customerId: 'internal-id',
      name: 'Beatriz',
      token: 'private-token',
    });

    expect(text).toContain('Cliente cadastrado');
    expect(text).not.toContain('internal-id');
    expect(text).not.toContain('private-token');
  });

  it('presents daily and financial summaries as a few decision-ready lines', () => {
    const daily = formatToolResultText('daily_briefing', {
      todayDate: '2026-10-17',
      delayedCount: 2,
      todayDeliveriesCount: 3,
      inProgressCount: 4,
      completedCount: 5,
      pendingPaymentTotal: 125,
      delayedOrders: Array.from({ length: 20 }, () => ({ orderNumber: '#internal' })),
    });
    const financial = formatToolResultText('get_financial_summary', {
      periodLabel: 'Este mês',
      faturamentoRealizado: 1800,
      totalPendenteReceber: 320,
      ticketMedio: 90,
      pedidosCriadosNoPeriodo: 20,
      pedidosConcluidos: 14,
    });

    expect(daily).toContain('Entregas hoje: 3');
    expect(daily).not.toContain('#internal');
    expect(daily.split('\n')).toHaveLength(5);
    expect(financial).toContain('Faturamento:');
    expect(financial).toContain('A receber:');
    expect(financial.split('\n')).toHaveLength(5);
  });

  it('formats pricing estimate and supplies list in human-friendly terms', () => {
    const pricing = formatToolResultText('calculate_pricing_estimate', {
      suggestedUnitPrice: 18.5,
      suggestedTotalPrice: 185,
      unitCost: 6.2,
      profitMarginPercent: 40,
    });

    expect(pricing).toContain('Sugestão de Precificação');
    expect(pricing).toContain('Preço unitário:');
    expect(pricing).toContain('18,50');
    expect(pricing).toContain('Margem de lucro: 40%');

    const supplies = formatToolResultText('list_supplies', {
      totalFound: 4,
      supplies: [
        { name: 'Papel Offset 180g', unit: 'fls', unitCost: 0.45, stockQuantity: 500 },
        { name: 'Fita de Cetim Rosa', unit: 'm', unitCost: 1.2, stockQuantity: 30 },
      ],
    });

    expect(supplies).toContain('4 insumos encontrados');
    expect(supplies).toContain('Papel Offset 180g');
    expect(supplies).toContain('Custo:');
    expect(supplies).toContain('0,45');
  });
});
