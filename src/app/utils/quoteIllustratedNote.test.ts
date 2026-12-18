import { describe, expect, it } from 'vitest';
import { Quote } from '../types';
import {
  buildIllustratedNoteFilenameBase,
  buildIllustratedNoteWhatsAppMessage,
  computeIllustratedNoteLayout,
  NOTE_LOGICAL_WIDTH,
  orderToIllustratedNoteQuote,
  resolveIllustratedNotePaymentSummary,
  wrapTextLines,
} from './quoteIllustratedNote';

const fixedWidthMeasure = (text: string) => text.length * 9;

function makeQuote(overrides: Partial<Quote> = {}): Quote {
  return {
    id: 'q-1',
    quoteNumber: 'ORC-2026-001',
    userId: 'u-1',
    customerName: 'Veronica',
    customerPhone: '11999999999',
    items: [
      { name: 'Lembrancinhas (personalizadas)', quantity: 50, unitPrice: 3.5 },
      { name: 'Plaquinha de mesa com Cristo — "Bem vindos a bordo" (impressão A4)', quantity: 1, unitPrice: 5.0 },
    ],
    totalPrice: 180,
    status: 'sent',
    deliveryDate: '2026-12-20',
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

describe('quoteIllustratedNote', () => {
  it('preserva espaço para cinco linhas quando há poucos itens', () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ name: `Item ${i}`, quantity: 1, unitPrice: 1 }));
    const three = computeIllustratedNoteLayout(makeQuote({ items: items.slice(0, 3), deliveryDate: undefined }), fixedWidthMeasure);
    const five = computeIllustratedNoteLayout(makeQuote({ items, deliveryDate: undefined }), fixedWidthMeasure);
    const six = computeIllustratedNoteLayout(makeQuote({ items: [...items, items[0]], deliveryDate: undefined }), fixedWidthMeasure);
    expect(three.rows).toHaveLength(3);
    expect(three.tableH).toBe(five.tableH);
    expect(three.height).toBeGreaterThanOrEqual(NOTE_LOGICAL_WIDTH * 4 / 3);
    expect(six.height).toBeGreaterThan(five.height);
  });
  it('quebra textos longos em múltiplas linhas sem perder palavras', () => {
    const lines = wrapTextLines(
      'Plaquinha de mesa personalizada com acabamento em papel fotográfico brilhante 240g',
      220,
      fixedWidthMeasure,
      '600 17px Manrope'
    );

    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe(
      'Plaquinha de mesa personalizada com acabamento em papel fotográfico brilhante 240g'
    );
  });

  it('calcula altura elástica conforme a quantidade de itens', () => {
    const small = computeIllustratedNoteLayout(
      makeQuote({ items: [{ name: 'Topo de bolo', quantity: 1, unitPrice: 25 }], totalPrice: 25 }),
      fixedWidthMeasure,
      'Luisices'
    );

    const manyItems = Array.from({ length: 10 }, (_, idx) => ({
      name: `Item personalizado número ${idx + 1} com descrição estendida para testar altura`,
      quantity: idx + 1,
      unitPrice: 12.5,
    }));
    const large = computeIllustratedNoteLayout(
      makeQuote({ items: manyItems, totalPrice: 687.5 }),
      fixedWidthMeasure,
      'Luisices'
    );

    expect(small.width).toBe(NOTE_LOGICAL_WIDTH);
    expect(large.height).toBeGreaterThan(small.height + 500);
    expect(large.footerY).toBeGreaterThan(large.tableY + large.tableH);
  });

  it('formata singular/plural de quantidade e exibe resumo de desconto quando aplicável', () => {
    const layout = computeIllustratedNoteLayout(
      makeQuote({
        items: [
          { name: 'Caixa milk', quantity: 1, unitPrice: 10 },
          { name: 'Forminha brigadeiro', quantity: 52, unitPrice: 0.7 },
        ],
        discount: 6.4,
        discountType: 'fixed',
        totalPrice: 40,
      }),
      fixedWidthMeasure
    );

    expect(layout.rows[0].unitLabel).toBe('unidade');
    expect(layout.rows[1].unitLabel).toBe('unidades');
    expect(layout.hasDiscount).toBe(true);
    expect(layout.discountAmount).toBe(6.4);
    expect(layout.discountSummaryY).not.toBeNull();
    expect(layout.footerY).toBeGreaterThan(layout.discountSummaryY!);
  });

  it('assume percent como padrão quando discountType não é informado', () => {
    const layout = computeIllustratedNoteLayout(
      makeQuote({
        items: [{ name: 'Kit festa', quantity: 1, unitPrice: 200 }],
        discount: 10,
        discountType: undefined,
        totalPrice: 180,
      }),
      fixedWidthMeasure
    );

    expect(layout.hasDiscount).toBe(true);
    expect(layout.discountAmount).toBe(20);
  });

  it('sanitiza o nome do arquivo exportado removendo acentos e caracteres inválidos', () => {
    const filename = buildIllustratedNoteFilenameBase({
      quoteNumber: 'ORC #2026/01',
      customerName: 'Verônica Araújo / Festa',
    });

    expect(filename).toBe('Nota_Orcamento_ORC_2026_01_Veronica_Araujo_Festa');
  });

  it('converte pedido estruturado (incluindo brinde) e legado para Nota Ilustrada', () => {
    const structured = orderToIllustratedNoteQuote({
      id: 'ord-1',
      orderNumber: '#2026-0099',
      customerName: 'Maria',
      customerPhone: '11999998888',
      price: 50,
      items: [
        { name: 'Topo de bolo', quantity: 1, unitPrice: 50, isGift: false },
        { name: 'Tag mimo', quantity: 2, unitPrice: 0, isGift: true },
      ],
    });
    expect(structured.quoteNumber).toBe('#2026-0099');
    expect(structured.items).toEqual([
      { name: 'Topo de bolo', quantity: 1, unitPrice: 50 },
      { name: 'Tag mimo (Brinde)', quantity: 2, unitPrice: 0 },
    ]);

    const legacy = orderToIllustratedNoteQuote({
      customerName: 'João',
      productName: 'Kit festa',
      quantity: 2,
      price: 90,
    });
    expect(legacy.items).toEqual([{ name: 'Kit festa', quantity: 2, unitPrice: 45 }]);

    const indivisibleLegacy = orderToIllustratedNoteQuote({
      customerName: 'Ana',
      productName: 'Caneca',
      quantity: 3,
      price: 100,
    });
    expect(indivisibleLegacy.items).toEqual([{ name: 'Caneca (3 un.)', quantity: 1, unitPrice: 100 }]);
    expect(indivisibleLegacy.totalPrice).toBe(100);

    const barter = orderToIllustratedNoteQuote({
      customerName: 'Parceiro',
      productName: 'Caderno',
      quantity: 2,
      price: 150,
      isExchange: true,
    });
    expect(barter.totalPrice).toBe(0);
    expect(barter.items).toEqual([{ name: 'Caderno', quantity: 2, unitPrice: 0 }]);
    expect(barter.paymentCondition).toBe('Permuta (sem cobrança)');
  });

  it('gera mensagem breve com chave Pix para compartilhamento da Nota Ilustrada', () => {
    const withPix = buildIllustratedNoteWhatsAppMessage(
      { customerName: 'Mariana Silva', quoteNumber: '#2026-0099', totalPrice: 135 },
      { pixKey: 'pix@luisices.com.br', businessName: 'Luisices Ateliê' }
    );
    expect(withPix).toContain('Olá, Mariana! Segue a notinha para pagamento *#2026-0099* no valor total de');
    expect(withPix).toContain('135,00');
    expect(withPix).toContain('💳 *Nossa Chave Pix é:* pix@luisices.com.br');
    expect(withPix).toContain('Caso precise de outra forma de pagamento, nos avise por aqui.');
    expect(withPix).toContain('\n\nAtenciosamente,\nLuisices Ateliê');

    const withoutPix = buildIllustratedNoteWhatsAppMessage(
      { customerName: 'Carlos', quoteNumber: 'NOVO PEDIDO', totalPrice: 50 },
      {}
    );
    expect(withoutPix).toContain('Olá, Carlos! Segue a notinha para pagamento do seu pedido no valor total de');
    expect(withoutPix).not.toContain('Chave Pix');
  });

  it('pedido parcial: nota destaca o em aberto e mensagem cobra o restante', () => {
    const note = orderToIllustratedNoteQuote({
      orderNumber: '#2026-0100',
      customerName: 'Mariana Silva',
      price: 180,
      items: [{ name: 'Kit festa', quantity: 1, unitPrice: 180, isGift: false }],
      payment: {
        status: 'partial',
        method: 'pix',
        totalAmount: 180,
        paidAmount: 80,
        remainingAmount: 100,
        paymentDate: null,
        notes: null,
        history: null,
      },
    });

    const layout = computeIllustratedNoteLayout(note, fixedWidthMeasure);
    expect(layout.paymentSummary).toEqual({
      status: 'partial',
      totalAmount: 180,
      paidAmount: 80,
      remainingAmount: 100,
    });
    expect(layout.amountDue).toBe(100);
    expect(layout.paymentSummaryLine).toContain('Total:');
    expect(layout.paymentSummaryLine).toContain('180,00');
    expect(layout.paymentSummaryLine).toContain('Já pago:');
    expect(layout.paymentSummaryLine).toContain('80,00');
    expect(layout.paymentSummaryLine).toContain('Em aberto:');
    expect(layout.paymentSummaryLine).toContain('100,00');
    expect(layout.paymentSummaryY).not.toBeNull();
    expect(layout.footerY).toBeGreaterThan(layout.paymentSummaryY!);

    const message = buildIllustratedNoteWhatsAppMessage(note, { pixKey: 'pix@luisices.com.br' });
    expect(message).toContain('total de');
    expect(message).toContain('180,00');
    expect(message).toContain('já pago');
    expect(message).toContain('80,00');
    expect(message).toContain('em aberto');
    expect(message).toContain('100,00');
    expect(message).toContain('Chave Pix');
  });

  it('pedido pago: nota indica quitado, rodapé zerado e mensagem sem cobrança Pix', () => {
    const note = orderToIllustratedNoteQuote({
      orderNumber: '#2026-0101',
      customerName: 'Carlos',
      price: 50,
      items: [{ name: 'Topo de bolo', quantity: 1, unitPrice: 50, isGift: false }],
      payment: {
        status: 'paid',
        method: 'pix',
        totalAmount: 50,
        paidAmount: 50,
        remainingAmount: 0,
        paymentDate: null,
        notes: null,
        history: null,
      },
    });

    const layout = computeIllustratedNoteLayout(note, fixedWidthMeasure);
    expect(layout.paymentSummary?.status).toBe('paid');
    expect(layout.amountDue).toBe(0);
    expect(layout.paymentSummaryLine).toContain('Pagamento quitado');

    const message = buildIllustratedNoteWhatsAppMessage(note, { pixKey: 'pix@luisices.com.br' });
    expect(message).toContain('pagamento quitado');
    expect(message).not.toContain('Chave Pix');
  });

  it('pedido pendente e orçamento sem resumo seguem cobrando o integral', () => {
    const pending = orderToIllustratedNoteQuote({
      customerName: 'Ana',
      price: 90,
      items: [{ name: 'Caneca', quantity: 1, unitPrice: 90, isGift: false }],
      payment: {
        status: 'pending',
        method: null,
        totalAmount: 90,
        paidAmount: 0,
        remainingAmount: 90,
        paymentDate: null,
        notes: null,
        history: null,
      },
    });
    const pendingLayout = computeIllustratedNoteLayout(pending, fixedWidthMeasure);
    expect(pendingLayout.amountDue).toBe(90);
    expect(pendingLayout.paymentSummaryLine).toBeNull();
    expect(buildIllustratedNoteWhatsAppMessage(pending, { pixKey: 'pix@x' })).toContain('90,00');

    const quoteLayout = computeIllustratedNoteLayout(makeQuote(), fixedWidthMeasure);
    expect(quoteLayout.paymentSummary).toBeNull();
    expect(quoteLayout.amountDue).toBe(180);
  });

  it('normaliza pagamento legado inconsistente sem saldo negativo', () => {
    expect(resolveIllustratedNotePaymentSummary({
      totalPrice: 100,
      paymentSummary: { status: 'partial', totalAmount: 100, paidAmount: 150, remainingAmount: -50 },
    })).toEqual({ status: 'paid', totalAmount: 100, paidAmount: 100, remainingAmount: 0 });

    expect(resolveIllustratedNotePaymentSummary({
      totalPrice: 100,
      paymentSummary: { status: 'paid', totalAmount: 100, paidAmount: 30, remainingAmount: 70 },
    })).toEqual({ status: 'paid', totalAmount: 100, paidAmount: 100, remainingAmount: 0 });

    expect(resolveIllustratedNotePaymentSummary({
      totalPrice: 100,
      paymentSummary: { status: 'pending', totalAmount: 100, paidAmount: 33.333, remainingAmount: 0 },
    })).toEqual({ status: 'partial', totalAmount: 100, paidAmount: 33.33, remainingAmount: 66.67 });

    expect(resolveIllustratedNotePaymentSummary({ totalPrice: 100 })).toBeNull();
  });

  it('permuta não gera resumo de pagamento nem cobrança na mensagem', () => {
    const barter = orderToIllustratedNoteQuote({
      customerName: 'Parceiro',
      productName: 'Caderno',
      quantity: 1,
      price: 150,
      isExchange: true,
      payment: {
        status: 'pending',
        method: null,
        totalAmount: 150,
        paidAmount: 0,
        remainingAmount: 150,
        paymentDate: null,
        notes: null,
        history: null,
      },
    });
    expect(barter.paymentSummary).toBeUndefined();
    const message = buildIllustratedNoteWhatsAppMessage(barter, { pixKey: 'pix@x' });
    expect(message).toContain('sem cobrança');
    expect(message).not.toContain('Chave Pix');
  });
});
