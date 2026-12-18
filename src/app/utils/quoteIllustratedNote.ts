import { Order, PaymentStatus, Quote, QuoteItem } from '../types';
import { formatCurrency } from './currency';
import { calculatePaymentBalance } from './financialMath';
import {
  calculateQuoteTotals,
  formatDate,
  lineSubtotal,
} from '../components/quotes/quoteHelpers';

export const NOTE_LOGICAL_WIDTH = 768;
export const NOTE_RENDER_SCALE = 2;

const HEADER_HEIGHT = 427;
const FOOTER_HEIGHT = 216;

const TABLE_X = 28;
const TABLE_W = 711; // 28..739
const COL_WIDTHS = [269, 128, 160, 154] as const; // sum = 711
const ITEM_TEXT_MAX_W = COL_WIDTHS[0] - 66;
const ITEM_LINE_HEIGHT = 23;
const MIN_ROW_HEIGHT = 68;
const MIN_VISIBLE_ROWS = 5;
const TABLE_HEADER_H = 44;

const DISPLAY_FONT = '"Patrick Hand", "Manrope", system-ui, sans-serif';
const BODY_FONT = '"Patrick Hand", "Manrope", system-ui, sans-serif';

const ITEM_FONT = `400 21px ${BODY_FONT}`;
const META_FONT = `600 12.5px ${BODY_FONT}`;

const COLORS = {
  paper: '#FFFFFF',
  borderPink: '#DF88C4',
  headerBg: '#FFE3F2',
  coralRed: '#E91E3A',
  badgePink: '#FFB8DF',
  qtyCloud: '#FFDDF0',
  inkDark: '#1F1F1F',
  mutedPurple: '#7E22CE',
  heartStroke: '#B832F5',
  // Fundo das faixas de resumo (desconto/pagamento) da arte imprimível,
  // alinhado à paleta aprovada da nota — sem hex solto no renderizador.
  summaryBandBg: '#FFF2F8',
} as const;

export interface IllustratedNoteRowLayout {
  index: number;
  item: QuoteItem;
  lines: string[];
  rowHeight: number;
  quantityLabel: string;
  unitLabel: string;
  unitPriceFormatted: string;
  lineTotalFormatted: string;
}

/**
 * Resumo de pagamento usado apenas em memória para renderizar/enviar a nota
 * de um pedido. Não faz parte do documento persistido de `Quote` no Firestore.
 */
export interface IllustratedNotePaymentSummary {
  status: PaymentStatus;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
}

export type IllustratedNoteQuote = Quote & {
  paymentSummary?: IllustratedNotePaymentSummary;
};

/**
 * Normaliza o resumo de pagamento contra o total autoritativo da nota.
 * Status/valor legados inconsistentes são resolvidos pela matemática comum:
 * `paid` quita o total, pago acima do total é limitado e o saldo nunca é
 * negativo. O status efetivo deriva dos valores normalizados.
 */
export function resolveIllustratedNotePaymentSummary(
  quote: Pick<IllustratedNoteQuote, 'totalPrice' | 'paymentSummary'>
): IllustratedNotePaymentSummary | null {
  const summary = quote.paymentSummary;
  if (!summary) return null;

  const totalAmount = Number.isFinite(quote.totalPrice)
    ? Math.max(0, quote.totalPrice)
    : Math.max(0, Number(summary.totalAmount) || 0);
  const { paidAmount, remainingAmount } = calculatePaymentBalance(
    totalAmount,
    summary.paidAmount,
    summary.status
  );
  const status: PaymentStatus = remainingAmount <= 0 && totalAmount > 0
    ? 'paid'
    : paidAmount > 0
      ? 'partial'
      : 'pending';

  return { status, totalAmount, paidAmount, remainingAmount };
}

export interface IllustratedNoteLayout {
  width: number;
  height: number;
  businessName: string;
  customerName: string;
  quoteNumber: string;
  rows: IllustratedNoteRowLayout[];
  tableX: number;
  tableY: number;
  tableW: number;
  tableH: number;
  subtotal: number;
  discountAmount: number;
  hasDiscount: boolean;
  totalPrice: number;
  totalFormatted: string;
  /** Valor em destaque no rodapé: saldo em aberto quando há resumo de pagamento. */
  amountDue: number;
  amountDueFormatted: string;
  paymentSummary: IllustratedNotePaymentSummary | null;
  paymentSummaryLine: string | null;
  paymentSummaryY: number | null;
  discountSummaryY: number | null;
  extraMetaLines: string[];
  extraMetaY: number | null;
  extraMetaH: number;
  footerY: number;
}

export type TextWidthMeasurer = (text: string, font: string) => number;

export function wrapTextLines(
  text: string,
  maxWidth: number,
  measureText: TextWidthMeasurer,
  font: string
): string[] {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return ['Item sem descrição'];

  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureText(candidate, font) <= maxWidth) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
      current = '';
    }

    if (measureText(word, font) > maxWidth) {
      let chunk = '';
      for (const ch of word) {
        const nextChunk = chunk + ch;
        if (measureText(nextChunk, font) <= maxWidth) {
          chunk = nextChunk;
        } else {
          if (chunk) lines.push(chunk);
          chunk = ch;
        }
      }
      current = chunk;
    } else {
      current = word;
    }
  }

  if (current) lines.push(current);
  return lines.length > 0 ? lines : ['Item sem descrição'];
}

export function sanitizeNoteFilenamePart(value: string, fallback: string): string {
  const normalized = (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return normalized || fallback;
}

export function buildIllustratedNoteFilenameBase(quote: Pick<Quote, 'quoteNumber' | 'customerName'>): string {
  const numPart = sanitizeNoteFilenamePart(quote.quoteNumber, 'ORC');
  const clientPart = sanitizeNoteFilenamePart(quote.customerName, 'Cliente');
  return `Nota_Orcamento_${numPart}_${clientPart}`;
}

export function buildIllustratedNoteWhatsAppMessage(
  quote: Pick<IllustratedNoteQuote, 'customerName' | 'quoteNumber' | 'totalPrice' | 'paymentSummary' | 'paymentCondition'>,
  options?: { pixKey?: string; businessName?: string }
): string {
  const firstName = (quote.customerName || 'Cliente').trim().split(/\s+/)[0] || 'Cliente';
  const ref = (quote.quoteNumber || '').trim();
  const isGenericOrderRef = !ref || ref === 'NOVO PEDIDO' || ref === 'PEDIDO';
  const isQuoteRef = ref.toUpperCase().startsWith('ORC');
  const label = isGenericOrderRef
    ? 'do seu pedido'
    : isQuoteRef
    ? `do orçamento *${ref}*`
    : `*${ref}*`;
  const totalFormatted = formatCurrency(Number.isFinite(quote.totalPrice) ? quote.totalPrice : 0);
  const payment = resolveIllustratedNotePaymentSummary(quote);
  const isExchange = !payment && /permuta/i.test(quote.paymentCondition || '');

  let opening: string;
  if (isExchange) {
    opening = `Olá, ${firstName}! Segue a notinha ${label} (permuta, sem cobrança).`;
  } else if (payment?.status === 'paid') {
    opening = `Olá, ${firstName}! Segue a notinha ${label} no valor total de *${formatCurrency(payment.totalAmount)}* — pagamento quitado. ✅`;
  } else if (payment?.status === 'partial') {
    opening = `Olá, ${firstName}! Segue a notinha para pagamento ${label}: total de *${formatCurrency(payment.totalAmount)}*, já pago *${formatCurrency(payment.paidAmount)}* e em aberto *${formatCurrency(payment.remainingAmount)}*.`;
  } else {
    opening = `Olá, ${firstName}! Segue a notinha para pagamento ${label} no valor total de *${totalFormatted}*.`;
  }

  const lines: string[] = [opening];

  const cleanPixKey = options?.pixKey?.trim();
  if (cleanPixKey && !isExchange && payment?.status !== 'paid') {
    lines.push(
      '',
      `💳 *Nossa Chave Pix é:* ${cleanPixKey}`,
      'Caso precise de outra forma de pagamento, nos avise por aqui.'
    );
  }

  const cleanBusiness = options?.businessName?.trim();
  if (cleanBusiness) {
    lines.push('', `Atenciosamente,\n${cleanBusiness}`);
  }

  return lines.join('\n');
}

export function orderToIllustratedNoteQuote(order: Partial<Order>): IllustratedNoteQuote {
  const isExchange = Boolean(order.isExchange);
  const safePrice = isExchange ? 0 : (Number.isFinite(order.price) ? Number(order.price) : 0);
  const legacyQty = Number.isFinite(order.quantity) && (order.quantity ?? 0) > 0 ? Math.round(Number(order.quantity)) : 1;
  const legacyBaseName = order.productName?.trim() || 'Itens do pedido';
  const safePriceCents = Math.round(safePrice * 100);
  const hasExactLegacyUnit = legacyQty === 1 || safePriceCents % legacyQty === 0;

  const rawItems = Array.isArray(order.items) && order.items.length > 0
    ? order.items
    : [
        hasExactLegacyUnit
          ? {
              name: legacyBaseName,
              quantity: legacyQty,
              unitPrice: isExchange ? 0 : (legacyQty === 1 ? safePrice : (safePriceCents / legacyQty) / 100),
              isGift: false,
            }
          : {
              name: `${legacyBaseName} (${legacyQty} un.)`,
              quantity: 1,
              unitPrice: safePrice,
              isGift: false,
            },
      ];

  const mappedItems: QuoteItem[] = rawItems.map((item) => {
    const qty = Number.isFinite(item.quantity) && item.quantity > 0 ? Math.round(item.quantity) : 1;
    const isGift = Boolean(item.isGift);
    const unit = isGift || isExchange ? 0 : (Number.isFinite(item.unitPrice) ? Number(item.unitPrice) : 0);
    return {
      name: isGift ? `${item.name} (Brinde)` : item.name,
      quantity: qty,
      unitPrice: unit,
    };
  });

  return {
    id: order.id || 'order-note',
    quoteNumber: order.orderNumber?.trim() || 'PEDIDO',
    userId: order.userId || '',
    customerName: order.customerName?.trim() || 'Cliente',
    customerPhone: order.customerPhone?.trim() || '',
    customerId: order.customerId,
    items: mappedItems,
    totalPrice: safePrice,
    status: 'approved',
    deliveryDate: order.deliveryDate || '',
    paymentCondition: isExchange ? 'Permuta (sem cobrança)' : undefined,
    paymentSummary: !isExchange && order.payment
      ? {
          status: order.payment.status,
          totalAmount: safePrice,
          paidAmount: order.payment.paidAmount,
          remainingAmount: order.payment.remainingAmount,
        }
      : undefined,
    notes: order.notes || undefined,
    createdAt: order.createdAt || new Date().toISOString(),
  };
}

export function computeIllustratedNoteLayout(
  quote: IllustratedNoteQuote,
  measureText: TextWidthMeasurer,
  businessName?: string
): IllustratedNoteLayout {
  const safeItems = Array.isArray(quote.items) && quote.items.length > 0
    ? quote.items
    : [{ name: 'Itens do orçamento', quantity: 1, unitPrice: quote.totalPrice || 0 }];

  const rows: IllustratedNoteRowLayout[] = safeItems.map((item, idx) => {
    const lines = wrapTextLines(item.name, ITEM_TEXT_MAX_W, measureText, ITEM_FONT);
    const contentH = lines.length * ITEM_LINE_HEIGHT + 24;
    const rowHeight = Math.max(MIN_ROW_HEIGHT, contentH);
    const qty = Number.isFinite(item.quantity) ? item.quantity : 1;
    const unitPrice = Number.isFinite(item.unitPrice) ? item.unitPrice : 0;
    const lineTotal = lineSubtotal({ quantity: qty, unitPrice });

    return {
      index: idx + 1,
      item,
      lines,
      rowHeight,
      quantityLabel: String(qty),
      unitLabel: qty === 1 ? 'unidade' : 'unidades',
      unitPriceFormatted: formatCurrency(unitPrice),
      lineTotalFormatted: formatCurrency(lineTotal),
    };
  });

  const totals = calculateQuoteTotals(
    safeItems,
    quote.discount ?? 0,
    quote.discountType || 'percent'
  );
  const hasDiscount = totals.discountAmount > 0;
  const finalTotal = Number.isFinite(quote.totalPrice) ? quote.totalPrice : totals.total;

  const tableY = HEADER_HEIGHT + 6;
  const rowsTotalH = rows.reduce((sum, r) => sum + r.rowHeight, 0);
  const tableH = TABLE_HEADER_H + rowsTotalH + Math.max(0, MIN_VISIBLE_ROWS - rows.length) * MIN_ROW_HEIGHT;

  let cursorY = tableY + tableH + 10;

  let discountSummaryY: number | null = null;
  if (hasDiscount) {
    discountSummaryY = cursorY;
    cursorY += 32;
  }

  const paymentSummary = resolveIllustratedNotePaymentSummary({
    totalPrice: finalTotal,
    paymentSummary: quote.paymentSummary,
  });
  const amountDue = paymentSummary ? paymentSummary.remainingAmount : finalTotal;
  let paymentSummaryLine: string | null = null;
  let paymentSummaryY: number | null = null;
  if (paymentSummary && paymentSummary.status !== 'pending') {
    paymentSummaryLine = paymentSummary.status === 'paid'
      ? `Pagamento quitado  •  Total: ${formatCurrency(paymentSummary.totalAmount)}  •  Já pago: ${formatCurrency(paymentSummary.paidAmount)}`
      : `Total: ${formatCurrency(paymentSummary.totalAmount)}  •  Já pago: ${formatCurrency(paymentSummary.paidAmount)}  •  Em aberto: ${formatCurrency(paymentSummary.remainingAmount)}`;
    paymentSummaryY = cursorY;
    cursorY += 40;
  }

  const metaParts: string[] = [];
  if (quote.validUntil) metaParts.push(`Válido até ${formatDate(quote.validUntil)}`);
  if (quote.deliveryDate) metaParts.push(`Previsão: ${formatDate(quote.deliveryDate)}`);
  if (quote.paymentCondition?.trim()) metaParts.push(`Pagamento: ${quote.paymentCondition.trim()}`);

  const extraMetaLines: string[] = [];
  if (metaParts.length > 0) {
    extraMetaLines.push(...wrapTextLines(metaParts.join('  •  '), TABLE_W - 36, measureText, META_FONT));
  }
  if (quote.notes?.trim()) {
    extraMetaLines.push(...wrapTextLines(`Obs.: ${quote.notes.trim()}`, TABLE_W - 36, measureText, META_FONT));
  }

  let extraMetaY: number | null = null;
  let extraMetaH = 0;
  if (extraMetaLines.length > 0) {
    extraMetaY = cursorY;
    extraMetaH = extraMetaLines.length * 18 + 14;
    cursorY += extraMetaH + 10;
  }

  const footerY = cursorY;
  const height = footerY + FOOTER_HEIGHT;

  return {
    width: NOTE_LOGICAL_WIDTH,
    height,
    businessName: (businessName || 'Luisices').trim() || 'Luisices',
    customerName: (quote.customerName || 'Cliente').trim() || 'Cliente',
    quoteNumber: (quote.quoteNumber || '').trim(),
    rows,
    tableX: TABLE_X,
    tableY,
    tableW: TABLE_W,
    tableH,
    subtotal: totals.subtotal,
    discountAmount: totals.discountAmount,
    hasDiscount,
    totalPrice: finalTotal,
    totalFormatted: formatCurrency(finalTotal),
    amountDue,
    amountDueFormatted: formatCurrency(amountDue),
    paymentSummary,
    paymentSummaryLine,
    paymentSummaryY,
    discountSummaryY,
    extraMetaLines,
    extraMetaY,
    extraMetaH,
    footerY,
  };
}

// ─── Canvas 2D Helpers ────────────────────────────────────────────────────────

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawOutlineHeart(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, stroke: string) {
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 24, size / 24);
  const p = new Path2D(
    'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'
  );
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.stroke(p);
  ctx.restore();
}

function drawScallopedCircle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, fill: string) {
  ctx.save();
  ctx.fillStyle = fill;
  const petals = 12;
  ctx.beginPath();
  for (let i = 0; i < petals; i++) {
    const a = (i * Math.PI * 2) / petals;
    const px = cx + Math.cos(a) * (r * 0.72);
    const py = cy + Math.sin(a) * (r * 0.72);
    ctx.moveTo(px + r * 0.35, py);
    ctx.arc(px, py, r * 0.35, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.82, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSoftCloud(ctx: CanvasRenderingContext2D, cx: number, cy: number, fill: string) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(cx, cy - 3, 15, 0, Math.PI * 2);
  ctx.arc(cx - 12, cy + 2, 11, 0, Math.PI * 2);
  ctx.arc(cx + 12, cy + 2, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível carregar a arte da nota. Tente novamente.'));
    img.src = src;
  });
}

export async function renderIllustratedNoteToCanvas(
  quote: IllustratedNoteQuote,
  businessName?: string
): Promise<{ canvas: HTMLCanvasElement; layout: IllustratedNoteLayout }> {
  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('Contexto Canvas 2D indisponível neste navegador.');
  }

  const measureText: TextWidthMeasurer = (text, font) => {
    measureCtx.font = font;
    return measureCtx.measureText(text).width;
  };

  const layout = computeIllustratedNoteLayout(quote, measureText, businessName);

  const [headerImg, artwork] = await Promise.all([
    loadImage('/images/nota-orcamento-header.png'),
    loadImage('/images/nota-orcamento-modelo.png'),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = layout.width * NOTE_RENDER_SCALE;
  canvas.height = layout.height * NOTE_RENDER_SCALE;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Contexto Canvas 2D indisponível neste navegador.');
  }

  ctx.scale(NOTE_RENDER_SCALE, NOTE_RENDER_SCALE);
  ctx.textBaseline = 'middle';

  // 1. Fundo branco puro alinhado ao template original
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, layout.width, layout.height);

  // 2. Cabeçalho fiel da arte original (0..427)
  ctx.drawImage(headerImg, 0, 0, layout.width, HEADER_HEIGHT);

  // Nome do cliente dentro da pílula "Cliente:" (tag acaba em x=188, coração em x=671)
  ctx.fillStyle = COLORS.coralRed;
  ctx.font = `400 45px ${DISPLAY_FONT}`;
  ctx.textAlign = 'left';
  // Mantém o nome completo dentro do campo, inclusive em nomes extensos.
  ctx.fillText(layout.customerName, 210, 391, layout.quoteNumber ? 360 : 448);

  if (layout.quoteNumber) {
    ctx.fillStyle = '#9D6B8B';
    ctx.font = `600 12px ${BODY_FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(layout.quoteNumber, 625, 392, 55);
  }

  // 3. Tabela elástica fiel ao modelo preenchido
  ctx.save();
  roundRectPath(ctx, layout.tableX, layout.tableY, layout.tableW, layout.tableH, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.clip();

  // Cabeçalho rosa pastel
  ctx.fillStyle = COLORS.headerBg;
  ctx.fillRect(layout.tableX, layout.tableY, layout.tableW, TABLE_HEADER_H);

  const colStarts = [
    layout.tableX,
    layout.tableX + COL_WIDTHS[0],
    layout.tableX + COL_WIDTHS[0] + COL_WIDTHS[1],
    layout.tableX + COL_WIDTHS[0] + COL_WIDTHS[1] + COL_WIDTHS[2],
  ];
  const headers = ['ITEM', 'QUANTIDADE', 'VALOR UNITÁRIO', 'VALOR TOTAL'];
  ctx.fillStyle = COLORS.coralRed;
  ctx.font = `400 20px ${DISPLAY_FONT}`;
  ctx.textAlign = 'center';
  headers.forEach((label, idx) => {
    const centerX = colStarts[idx] + COL_WIDTHS[idx] / 2;
    ctx.fillText(label, centerX, layout.tableY + TABLE_HEADER_H / 2 + 1);
  });

  // Linha abaixo do cabeçalho
  ctx.strokeStyle = COLORS.borderPink;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(layout.tableX, layout.tableY + TABLE_HEADER_H);
  ctx.lineTo(layout.tableX + layout.tableW, layout.tableY + TABLE_HEADER_H);
  ctx.stroke();

  // Linhas de itens
  let rowY = layout.tableY + TABLE_HEADER_H;
  layout.rows.forEach((row, rowIdx) => {
    if (rowIdx > 0) {
      ctx.strokeStyle = COLORS.borderPink;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(layout.tableX, rowY);
      ctx.lineTo(layout.tableX + layout.tableW, rowY);
      ctx.stroke();
    }

    const rowMidY = rowY + row.rowHeight / 2;

    // Coluna 1: Flor/círculo rosa escalopado + número vermelho coral + descrição
    const badgeCx = colStarts[0] + 29;
    drawScallopedCircle(ctx, badgeCx, rowMidY, 17, COLORS.badgePink);
    ctx.fillStyle = COLORS.coralRed;
    ctx.font = `400 29px ${DISPLAY_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(String(row.index), badgeCx, rowMidY + 1);

    ctx.fillStyle = COLORS.inkDark;
    ctx.font = ITEM_FONT;
    ctx.textAlign = 'center';
    const textBlockH = row.lines.length * ITEM_LINE_HEIGHT;
    const firstLineY = rowMidY - textBlockH / 2 + ITEM_LINE_HEIGHT / 2;
    row.lines.forEach((line, lineIdx) => {
      ctx.fillText(line, colStarts[0] + 56 + ITEM_TEXT_MAX_W / 2, firstLineY + lineIdx * ITEM_LINE_HEIGHT);
    });

    // Coluna 2: Nuvem rosa pastel + número em destaque + "unidade(s)"
    const qtyCx = colStarts[1] + COL_WIDTHS[1] / 2;
    drawSoftCloud(ctx, qtyCx, rowMidY - 5, COLORS.qtyCloud);
    ctx.fillStyle = COLORS.coralRed;
    ctx.font = `400 32px ${DISPLAY_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(row.quantityLabel, qtyCx, rowMidY - 8, COL_WIDTHS[1] - 16);
    ctx.font = `400 18px ${BODY_FONT}`;
    ctx.fillText(row.unitLabel, qtyCx, rowMidY + 15);

    // Coluna 3: Preço unitário + "cada"
    const unitCx = colStarts[2] + COL_WIDTHS[2] / 2;
    ctx.fillStyle = COLORS.inkDark;
    ctx.font = `400 25px ${BODY_FONT}`;
    ctx.fillText(row.unitPriceFormatted, unitCx, rowMidY - 8, COL_WIDTHS[2] - 16);
    ctx.fillStyle = COLORS.coralRed;
    ctx.font = `400 18px ${BODY_FONT}`;
    ctx.fillText('cada', unitCx, rowMidY + 15);

    // Coluna 4: Subtotal vermelho coral + coração roxo vazado
    const totalCx = colStarts[3] + COL_WIDTHS[3] / 2 - 8;
    ctx.fillStyle = COLORS.coralRed;
    ctx.font = `400 25px ${DISPLAY_FONT}`;
    ctx.fillText(row.lineTotalFormatted, totalCx, rowMidY + 1, COL_WIDTHS[3] - 35);
    drawOutlineHeart(ctx, colStarts[3] + COL_WIDTHS[3] - 16, rowMidY, 13, COLORS.heartStroke);

    rowY += row.rowHeight;
  });

  // Mantém a proporção da nota com poucos itens e permite crescimento para descrições longas.
  for (let i = layout.rows.length; i < MIN_VISIBLE_ROWS; i++) {
    ctx.strokeStyle = COLORS.borderPink;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(layout.tableX, rowY);
    ctx.lineTo(layout.tableX + layout.tableW, rowY);
    ctx.stroke();
    rowY += MIN_ROW_HEIGHT;
  }

  // Divisores verticais
  ctx.strokeStyle = COLORS.borderPink;
  ctx.lineWidth = 1.4;
  for (let i = 1; i < colStarts.length; i++) {
    ctx.beginPath();
    ctx.moveTo(colStarts[i], layout.tableY);
    ctx.lineTo(colStarts[i], layout.tableY + layout.tableH);
    ctx.stroke();
  }
  ctx.restore();

  // Borda externa da tabela
  roundRectPath(ctx, layout.tableX, layout.tableY, layout.tableW, layout.tableH, 20);
  ctx.strokeStyle = COLORS.borderPink;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 4. Resumo de desconto opcional
  if (layout.hasDiscount && layout.discountSummaryY !== null) {
    roundRectPath(ctx, layout.tableX, layout.discountSummaryY, layout.tableW, 26, 12);
    ctx.fillStyle = COLORS.summaryBandBg;
    ctx.fill();
    ctx.strokeStyle = COLORS.borderPink;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.fillStyle = COLORS.mutedPurple;
    ctx.font = `700 12.5px ${BODY_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      `Subtotal: ${formatCurrency(layout.subtotal)}   •   Desconto aplicado: -${formatCurrency(layout.discountAmount)}`,
      layout.width / 2,
      layout.discountSummaryY + 13
    );
  }

  // 4b. Resumo de pagamento do pedido (parcial/quitado) acima do rodapé.
  // O PDF usa a mesma arte, então PNG e PDF mostram os mesmos valores.
  if (layout.paymentSummaryLine && layout.paymentSummaryY !== null) {
    roundRectPath(ctx, layout.tableX, layout.paymentSummaryY, layout.tableW, 30, 12);
    ctx.fillStyle = COLORS.summaryBandBg;
    ctx.fill();
    ctx.strokeStyle = COLORS.borderPink;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.fillStyle = COLORS.coralRed;
    ctx.font = `400 19px ${DISPLAY_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(layout.paymentSummaryLine, layout.width / 2, layout.paymentSummaryY + 16, layout.tableW - 28);
  }

  // 5. Metadados opcionais (validade / previsão / pagamento / obs) antes do rodapé
  if (layout.extraMetaY !== null && layout.extraMetaLines.length > 0) {
    roundRectPath(ctx, layout.tableX, layout.extraMetaY, layout.tableW, layout.extraMetaH, 12);
    ctx.fillStyle = '#FFF8FB';
    ctx.fill();
    ctx.strokeStyle = COLORS.borderPink;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#4A4453';
    ctx.font = META_FONT;
    ctx.textAlign = 'center';
    layout.extraMetaLines.forEach((line, i) => {
      ctx.fillText(line, layout.width / 2, layout.extraMetaY! + 15 + i * 18);
    });
  }

  // 6. Rodapé fiel da arte original (TOTAL A PAGAR + Obrigada pela confiança + laço + onda rosa)
  ctx.drawImage(artwork, 0, artwork.height * (1143 / 1448), artwork.width, artwork.height * (305 / 1448), 0, layout.footerY, layout.width, FOOTER_HEIGHT);

  // Valor em aberto (ou total, sem resumo de pagamento) posicionado exatamente acima da linha ondulada vermelha (x=398..649, y=+68)
  ctx.fillStyle = COLORS.coralRed;
  ctx.font = `400 54px ${DISPLAY_FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText(layout.amountDueFormatted, 523, layout.footerY + 41, 245);

  return { canvas, layout };
}

export interface GeneratedIllustratedNote {
  dataUrl: string;
  pngBlob: Blob;
  width: number;
  height: number;
  filenameBase: string;
}

export async function generateIllustratedQuoteNote(
  quote: IllustratedNoteQuote,
  businessName?: string
): Promise<GeneratedIllustratedNote> {
  if (typeof FontFace !== 'undefined' && typeof document !== 'undefined' && document.fonts) {
    try {
      const font = new FontFace('Patrick Hand', 'url(/images/nota-orcamento-patrick-hand.ttf)');
      document.fonts.add(await font.load());
    } catch {
      // Segue com fallback de fonte caso FontFace falhe ao carregar
    }
  }
  if (typeof document !== 'undefined' && document.fonts) {
    try {
      await document.fonts.ready;
    } catch {
      // Segue com fallback de fonte caso document.fonts falhe
    }
  }

  const { canvas, layout } = await renderIllustratedNoteToCanvas(quote, businessName);
  const dataUrl = canvas.toDataURL('image/png');

  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Falha ao gerar imagem PNG da nota.'));
    }, 'image/png');
  });

  return {
    dataUrl,
    pngBlob,
    width: layout.width,
    height: layout.height,
    filenameBase: buildIllustratedNoteFilenameBase(quote),
  };
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadIllustratedQuotePNG(note: GeneratedIllustratedNote) {
  triggerBlobDownload(note.pngBlob, `${note.filenameBase}.png`);
}

export async function downloadIllustratedQuotePDF(note: GeneratedIllustratedNote) {
  const { jsPDF } = await import('jspdf');
  const pdfWidthMm = 210;
  const pdfHeightMm = Math.max(200, Math.round((note.height / note.width) * pdfWidthMm * 10) / 10);

  const doc = new jsPDF({
    orientation: pdfHeightMm >= pdfWidthMm ? 'portrait' : 'landscape',
    unit: 'mm',
    format: [pdfWidthMm, pdfHeightMm],
  });

  doc.addImage(note.dataUrl, 'PNG', 0, 0, pdfWidthMm, pdfHeightMm, undefined, 'FAST');
  doc.save(`${note.filenameBase}.pdf`);
}
