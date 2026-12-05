import { beforeEach, describe, expect, it, vi } from 'vitest';

const { doc, autoTable, MockJsPDF } = vi.hoisted(() => {
  const doc: Record<string, any> = {
    internal: { pageSize: { getWidth: () => 210, getHeight: () => 297 } },
    setFillColor: vi.fn(),
    setDrawColor: vi.fn(),
    setFont: vi.fn(),
    setFontSize: vi.fn(),
    setTextColor: vi.fn(),
    text: vi.fn(),
    rect: vi.fn(),
    roundedRect: vi.fn(),
    line: vi.fn(),
    splitTextToSize: vi.fn((value: string) => [value]),
    save: vi.fn(),
    lastAutoTable: { finalY: 60 },
  };
  const autoTable = vi.fn((target: any, options: any) => {
    target.lastAutoTable = { finalY: options.startY + 20 };
  });
  class MockJsPDF {
    constructor() {
      return doc;
    }
  }

  return { doc, autoTable, MockJsPDF };
});

vi.mock('jspdf', () => ({ jsPDF: MockJsPDF }));
vi.mock('jspdf-autotable', () => ({ default: autoTable }));

import {
  assertComplexOrderItems,
  validateComplexOrderUpdate,
} from '../../functions/orders/index.js';
import { normalizeOrderItems } from '../../src/app/utils/normalizeOrderItems';
import { reconstructOrderProducts } from '../../src/app/utils/reconstructOrderProducts';
import { exportOrderPDF } from '../../src/app/utils/exportPdf';
import {
  formatOrderProductsForWhatsApp,
  generateOrderMessage,
} from '../../src/app/utils/whatsapp';
import { ORDER_EDIT_WIDGET_HTML } from '../../functions/mcp/orderEditWidget.js';

const ownerProfile = {
  role: 'user',
  active: true,
  permissions: { orders: { edit: true } },
};

const formatBrl = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);

describe('Itens de brinde em pedidos (order-gift-items)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    doc.lastAutoTable = { finalY: 60 };
  });

  describe('validação no servidor (assertComplexOrderItems e validateComplexOrderUpdate)', () => {
    it('aceita pedido com item cobrado + brinde, preservando isGift e somando apenas itens cobrados', () => {
      const result = assertComplexOrderItems(
        [
          { name: 'Caderno A5', quantity: 2, unitPrice: 25, price: 50 },
          { name: 'Adesivo', quantity: 3, unitPrice: 0, price: 0, isGift: true },
        ],
        5,
        50,
      );

      expect(result).toEqual([
        { name: 'Caderno A5', quantity: 2, unitPrice: 25, price: 50 },
        { name: 'Adesivo', quantity: 3, unitPrice: 0, price: 0, isGift: true },
      ]);
    });

    it('omite isGift quando false para manter compatibilidade com pedidos sem brinde', () => {
      const result = assertComplexOrderItems(
        [{ name: 'Caderno A5', quantity: 1, unitPrice: 30, price: 30, isGift: false }],
        1,
        30,
      );

      expect(result).toEqual([
        { name: 'Caderno A5', quantity: 1, unitPrice: 30, price: 30 },
      ]);
      expect('isGift' in result[0]).toBe(false);
    });

    it('rejeita brinde com unitPrice > 0 ou price > 0', () => {
      expect(() =>
        assertComplexOrderItems(
          [
            { name: 'Caderno A5', quantity: 1, unitPrice: 30, price: 30 },
            { name: 'Adesivo', quantity: 1, unitPrice: 5, price: 5, isGift: true },
          ],
          2,
          35,
        ),
      ).toThrow();

      expect(() =>
        assertComplexOrderItems(
          [
            { name: 'Caderno A5', quantity: 1, unitPrice: 30, price: 30 },
            { name: 'Adesivo', quantity: 1, unitPrice: 0, price: 5, isGift: true },
          ],
          2,
          35,
        ),
      ).toThrow();
    });

    it('rejeita isGift com tipo não booleano', () => {
      expect(() =>
        assertComplexOrderItems(
          [
            { name: 'Caderno A5', quantity: 1, unitPrice: 30, price: 30 },
            { name: 'Adesivo', quantity: 1, unitPrice: 0, price: 0, isGift: 'true' },
          ],
          2,
          30,
        ),
      ).toThrow();
    });

    it('exige pelo menos um item cobrado em pedidos normais (não permite pedido 100% brinde)', () => {
      expect(() =>
        assertComplexOrderItems(
          [{ name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true }],
          2,
          0,
        ),
      ).toThrow(/pelo menos um item cobrado/i);
    });

    it('permite pedido somente com brindes quando allowAllGifts=true (permuta)', () => {
      const result = assertComplexOrderItems(
        [{ name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true }],
        2,
        0,
        { allowAllGifts: true },
      );

      expect(result).toEqual([
        { name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true },
      ]);
    });

    it('validateComplexOrderUpdate bloqueia atualização para 100% brinde em pedido normal e permite com item cobrado', () => {
      const existingOrder = {
        userId: 'owner',
        orderNumber: '#2026-1000',
        customerName: 'Cliente',
        productName: 'Caderno A5',
        quantity: 1,
        price: 40,
        status: 'in-progress',
        isExchange: false,
        items: [{ name: 'Caderno A5', quantity: 1, unitPrice: 40, price: 40 }],
        payment: {
          status: 'pending',
          method: 'pix',
          totalAmount: 40,
          paidAmount: 0,
          remainingAmount: 40,
        },
        version: 1,
      };

      expect(() =>
        validateComplexOrderUpdate(
          {
            items: [{ name: 'Adesivo', quantity: 1, unitPrice: 0, price: 0, isGift: true }],
            quantity: 1,
            price: 0,
            payment: {
              status: 'pending',
              method: 'pix',
              totalAmount: 0,
              paidAmount: 0,
              remainingAmount: 0,
            },
          },
          existingOrder,
          'owner',
          ownerProfile,
        ),
      ).toThrow(/pelo menos um item cobrado/i);

      const updated = validateComplexOrderUpdate(
        {
          items: [
            { name: 'Caderno A5', quantity: 1, unitPrice: 40, price: 40 },
            { name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true },
          ],
          quantity: 3,
          price: 40,
          payment: existingOrder.payment,
        },
        existingOrder,
        'owner',
        ownerProfile,
      );

      expect(updated.price).toBe(40);
      expect(updated.quantity).toBe(3);
      expect(updated.items).toEqual([
        { name: 'Caderno A5', quantity: 1, unitPrice: 40, price: 40 },
        { name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true },
      ]);
    });
  });

  describe('normalizeOrderItems e reconstructOrderProducts', () => {
    it('não sobrescreve unitPrice=0 de item marcado como brinde e ainda recupera legado não-brinde', () => {
      const normalized = normalizeOrderItems([
        { name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true },
        { name: 'Planner', quantity: 2, unitPrice: 0, price: 80 },
      ]);

      expect(normalized[0]).toEqual({
        name: 'Adesivo',
        quantity: 2,
        unitPrice: 0,
        price: 0,
        isGift: true,
      });
      expect(normalized[1]).toEqual({
        name: 'Planner',
        quantity: 2,
        unitPrice: 40,
        price: 80,
      });
    });

    it('reconstructOrderProducts preserva isGift=true com unitPrice 0,00', () => {
      const reconstructed = reconstructOrderProducts(
        'Planner, Adesivo (Brinde) (2x)',
        3,
        45,
        null,
        [
          { name: 'Planner', quantity: 1, unitPrice: 45, price: 45 },
          { name: 'Adesivo', quantity: 2, unitPrice: 0, price: 0, isGift: true },
        ],
      );

      expect(reconstructed).toEqual([
        { name: 'Planner', quantity: '1', unitPrice: '45,00' },
        { name: 'Adesivo', quantity: '2', unitPrice: '0,00', isGift: true },
      ]);
    });
  });

  describe('nota em PDF (exportOrderPDF) e WhatsApp', () => {
    it('exibe Brinde na coluna de valor da nota em PDF sem somar valor monetário', async () => {
      await exportOrderPDF({
        id: 'order-1',
        orderNumber: '#2026-2001',
        customerName: 'Maria Silva',
        customerPhone: '11999999999',
        productName: 'Caderno A5 (2x), Adesivo (Brinde)',
        quantity: 3,
        price: 50,
        items: [
          { name: 'Caderno A5', quantity: 2, unitPrice: 25, price: 50 },
          { name: 'Adesivo', quantity: 1, unitPrice: 0, price: 0, isGift: true },
        ],
        status: 'pending',
        deliveryDate: '2026-12-20',
        createdAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
      });

      expect(autoTable).toHaveBeenCalledTimes(1);
      const tableOptions = autoTable.mock.calls[0][1];
      expect(tableOptions.head).toEqual([['Produto / Serviço', 'Qtd', 'Valor']]);
      expect(tableOptions.body).toEqual([
        ['Caderno A5', '2', formatBrl(50)],
        ['Adesivo (Brinde)', '1', 'Brinde'],
      ]);
      expect(doc.text).toHaveBeenCalledWith(
        `Total: ${formatBrl(50)}`,
        expect.any(Number),
        expect.any(Number),
        { align: 'right' },
      );
      expect(doc.save).toHaveBeenCalledTimes(1);
    });

    it('mantém fallback legado no PDF quando order.items não existe', async () => {
      await exportOrderPDF({
        id: 'order-legacy',
        orderNumber: '#2026-1001',
        customerName: 'João',
        customerPhone: '11988888888',
        productName: 'Agenda (2x)',
        quantity: 2,
        price: 90,
        status: 'pending',
        deliveryDate: '2026-12-20',
        createdAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
      });

      const tableOptions = autoTable.mock.calls[0][1];
      expect(tableOptions.head).toEqual([['Produto / Serviço', 'Qtd']]);
      expect(tableOptions.body).toEqual([['Agenda', '2']]);
    });

    it('formata mensagem do WhatsApp destacando (Brinde) sem valor monetário extra', () => {
      const order = {
        id: 'order-2',
        orderNumber: '#2026-2002',
        customerName: 'Ana',
        customerPhone: '11977777777',
        productName: 'Caderno A5',
        quantity: 3,
        price: 50,
        items: [
          { name: 'Caderno A5', quantity: 2, unitPrice: 25, price: 50 },
          { name: 'Marca-página', quantity: 1, unitPrice: 0, price: 0, isGift: true },
        ],
        status: 'pending' as const,
        deliveryDate: '2026-12-20',
        createdAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
      };

      expect(formatOrderProductsForWhatsApp(order)).toBe('Caderno A5 (2x), Marca-página (Brinde)');
      const msg = generateOrderMessage(order);
      expect(msg).toContain('Caderno A5 (2x), Marca-página (Brinde)');
      expect(msg).toContain(formatBrl(50));
    });

    it('widget MCP de edição lê data-is-gift a partir de row sem ReferenceError', () => {
      expect(ORDER_EDIT_WIDGET_HTML).toContain("row.getAttribute('data-is-gift') === 'true'");
      expect(ORDER_EDIT_WIDGET_HTML).not.toContain('el.getAttribute');
    });
  });
});
