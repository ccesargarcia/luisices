import { Order } from '../types';
import { formatOrderProductsForWhatsApp, normalizePhoneForWhatsApp } from './whatsapp';

/**
 * Marcador estruturado gravado no INÍCIO das observações (`notes`) de todo
 * pedido de produção criado a partir da lojinha, pelos dois escritores:
 * - `src/services/firebaseCatalogOrderService.ts` (conversão no painel):
 *   `[Origem: Lojinha Online • Código ${orderCode}]`;
 * - `functions/ai/catalogTools.js` (conversão via MCP/AI): idem, como
 *   primeiro item do array de notas.
 * O reconhecimento é deste prefixo estruturado — a palavra "lojinha"
 * solta nas observações NÃO é sinal de origem.
 */
export const STORE_ORDER_NOTES_MARKER = '[Origem: Lojinha Online';

/**
 * Marcador equivalente em `payment.notes`, gravado apenas pelo escritor
 * do painel (`firebaseCatalogOrderService.ts`):
 * `Pedido criado a partir da Lojinha (${orderCode})`.
 * O escritor MCP/AI grava `payment.notes: null` — sem marcador.
 */
export const STORE_ORDER_PAYMENT_NOTES_MARKER = 'Pedido criado a partir da Lojinha (';

function hasStoreMarker(value: unknown): boolean {
  return typeof value === 'string'
    && (value.includes(STORE_ORDER_NOTES_MARKER) || value.includes(STORE_ORDER_PAYMENT_NOTES_MARKER));
}

/** Forma estrutural mínima do pedido para o gate (tolerante a tipos inesperados). */
export interface OrderWhatsAppNoticesGateOrder {
  id?: unknown;
  source?: unknown;
  catalogOrderId?: unknown;
  notes?: unknown;
  payment?: { notes?: unknown } | null;
}

/**
 * Avisos de WhatsApp exibidos dentro do modal de detalhes do pedido.
 *
 * Gate de origem (SOMENTE LEITURA): a seção só some para pedidos da
 * LOJINHA (catálogo público) quando QUALQUER sinal confiável de lojinha
 * está presente:
 * 1. `Order.source` normalizado (trim + lowercase) igual a `'store'`;
 * 2. presença de `Order.catalogOrderId` (vínculo com o pedido da lojinha);
 * 3. marcador estruturado de lojinha em `Order.notes`
 *    (`STORE_ORDER_NOTES_MARKER`) ou em `Order.payment.notes`
 *    (`STORE_ORDER_PAYMENT_NOTES_MARKER`);
 * 4. vínculo reverso: o id do pedido consta em
 *    `catalogOrders.convertedOrderId` (conjunto carregado uma única vez
 *    e cacheado pelo OrdersContext e passado como segundo argumento).
 *
 * Correção de afirmação anterior: `catalogOrderId` NÃO cobre o legado —
 * pedidos da lojinha convertidos antigamente não têm NEM `source` NEM
 * `catalogOrderId` gravados. Quem cobre esse legado são os sinais 3 e 4.
 * Pedidos manuais e demais origens da equipe (web, MCP, Alexa etc.) não
 * têm nenhum desses sinais; mencionar "lojinha" casualmente nas
 * observações, sem o marcador estruturado, não é sinal de lojinha.
 *
 * ATENÇÃO — esta função, sozinha, NÃO é a regra de exibição final: ela
 * avalia apenas os sinais do pedido (e o conjunto, quando fornecido).
 * A regra final é FAIL-CLOSED e vive em
 * `shouldShowOrderWhatsAppNoticesFailClosed`: a seção só aparece quando
 * o estado da carga do vínculo reverso é `ready` (conjunto completo,
 * paginado até esgotar) E esta função retorna `true`. Carregando
 * (`loading`), sem permissão (`denied`) ou com falha (`error`), a seção
 * fica OCULTA — inclusive em pedidos manuais de quem não tem permissão
 * de leitura da lojinha (trade-off aceito pelo dono do produto em
 * 2026-12-21). Consequência conhecida do desenho: um pedido da lojinha
 * cujo marcador foi apagado das observações e cujo id NÃO consta no
 * conjunto completo é indistinguível de um pedido manual e mostra a
 * seção; sem o conjunto completo, porém, nada é exibido.
 */
export function shouldShowOrderWhatsAppNotices(
  order: OrderWhatsAppNoticesGateOrder,
  convertedCatalogOrderIds?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  if (!order || typeof order !== 'object') return true;
  const normalizedSource = typeof order.source === 'string' ? order.source.trim().toLowerCase() : '';
  if (normalizedSource === 'store') return false;
  if (typeof order.catalogOrderId === 'string' && order.catalogOrderId.trim()) return false;
  if (hasStoreMarker(order.notes)) return false;
  if (order.payment && typeof order.payment === 'object' && hasStoreMarker(order.payment.notes)) return false;
  if (typeof order.id === 'string' && order.id && convertedCatalogOrderIds) {
    const isConverted = typeof (convertedCatalogOrderIds as ReadonlySet<string>).has === 'function'
      ? (convertedCatalogOrderIds as ReadonlySet<string>).has(order.id)
      : Array.isArray(convertedCatalogOrderIds) && convertedCatalogOrderIds.includes(order.id);
    if (isConverted) return false;
  }
  return true;
}

/** Estado da carga do vínculo reverso da lojinha no OrdersContext. */
export type StoreReverseLinkLoadState = 'loading' | 'denied' | 'ready' | 'error';

/**
 * Regra FINAL de exibição da seção de avisos (fail-closed): a seção só
 * aparece quando AMBAS as condições valem:
 * 1. o estado da carga do vínculo reverso é `ready` — ou seja, o
 *    conjunto de `catalogOrders.convertedOrderId` foi carregado por
 *    completo (paginação esgotada, ver `convertedCatalogOrderIds.ts`);
 * 2. o gate de sinais (`shouldShowOrderWhatsAppNotices`) não detectou
 *    nenhum sinal de lojinha no pedido.
 *
 * Em `loading`, `denied` ou `error`, retorna `false` para QUALQUER
 * pedido, inclusive manuais: quem não tem permissão de leitura da
 * lojinha não vê a seção nem em pedidos manuais (trade-off aceito pelo
 * dono do produto em 2026-12-21), e nenhuma falha de carga pode fazer a
 * seção aparecer para um pedido da lojinha por engano.
 */
export function shouldShowOrderWhatsAppNoticesFailClosed(
  order: OrderWhatsAppNoticesGateOrder,
  reverseLinkState: StoreReverseLinkLoadState,
  convertedCatalogOrderIds?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  if (reverseLinkState !== 'ready') return false;
  return shouldShowOrderWhatsAppNotices(order, convertedCatalogOrderIds);
}

/**
 * Resolve o modelo de texto de um aviso fixo a partir do template salvo
 * nas configurações.
 *
 * Comportamento intencional para template vazio: um template salvo
 * ausente, vazio ou só com espaços significa "usar o texto padrão" —
 * nunca um aviso em branco. Isso é deliberado (e não um `||` implícito):
 * apagar o texto nas configurações restaura o padrão, em vez de quebrar
 * o envio com uma mensagem vazia.
 */
export function resolveOrderNoticeTemplate(
  savedTemplate: string | null | undefined,
  defaultTemplate: string,
): string {
  if (typeof savedTemplate !== 'string' || !savedTemplate.trim()) return defaultTemplate;
  return savedTemplate;
}

export type OrderNoticeKind = 'order-ready' | 'pickup-reminder' | 'payment-received';
export type OrderNoticeSelection = OrderNoticeKind | 'custom';
export type OrderNoticeImageChoice = OrderNoticeKind | 'none';

export interface OrderNoticeDefinition {
  kind: OrderNoticeKind;
  label: string;
  imagePath: string;
  imageFilename: string;
  defaultTemplate: string;
}

export const ORDER_NOTICE_DEFINITIONS: Record<OrderNoticeKind, OrderNoticeDefinition> = {
  'order-ready': {
    kind: 'order-ready',
    label: 'Pedido pronto',
    imagePath: '/images/whatsapp-avisos/pedido-pronto.jpg',
    imageFilename: 'pedido-pronto.jpg',
    defaultTemplate:
      'Olá, {nome}! 🎉\n\nSeu pedido de *{produto}* está pronto! ✨\n💰 Valor: {valor}\n📅 Entrega prevista: {data de entrega}\n\nPode retirar quando quiser. Qualquer dúvida, é só chamar! 💛',
  },
  'pickup-reminder': {
    kind: 'pickup-reminder',
    label: 'Lembrete de retirada',
    imagePath: '/images/whatsapp-avisos/lembrete-retirada.jpg',
    imageFilename: 'lembrete-retirada.jpg',
    defaultTemplate:
      'Olá, {nome}! 👋\n\nPassando para lembrar que seu pedido de *{produto}* está aguardando retirada. ✨\n📅 Entrega prevista: {data de entrega}\n\nTe esperamos! 💛',
  },
  'payment-received': {
    kind: 'payment-received',
    label: 'Pagamento recebido',
    imagePath: '/images/whatsapp-avisos/pagamento-recebido.jpg',
    imageFilename: 'pagamento-recebido.jpg',
    defaultTemplate:
      'Olá, {nome}! 💛\n\nRecebemos o pagamento do seu pedido de *{produto}* no valor de {valor}. ✨\n\nMuito obrigada pela preferência! 🙏',
  },
};

export const ORDER_NOTICE_KINDS: OrderNoticeKind[] = ['order-ready', 'pickup-reminder', 'payment-received'];

/** Imagem oficial que acompanha o aviso selecionado (null = enviar só texto). */
export function resolveOrderNoticeImage(
  selection: OrderNoticeSelection,
  customImageChoice: OrderNoticeImageChoice,
): OrderNoticeDefinition | null {
  if (selection === 'custom') {
    return customImageChoice === 'none' ? null : ORDER_NOTICE_DEFINITIONS[customImageChoice];
  }
  return ORDER_NOTICE_DEFINITIONS[selection];
}

/**
 * Interpola as variáveis dos modelos de aviso com os dados do pedido.
 * Variáveis suportadas: {nome}, {produto}, {valor}, {data de entrega}
 * (alias {entrega}) e {empresa}. Valores ausentes viram texto vazio e
 * variáveis desconhecidas são preservadas, como no restante do sistema
 * de templates de WhatsApp.
 */
export function interpolateOrderNoticeTemplate(
  template: string,
  order: Pick<Order, 'customerName' | 'productName' | 'items' | 'price' | 'deliveryDate'>,
  businessName?: string,
): string {
  const formatCurrency = (value: number) =>
    new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);

  const formatDate = (dateStr?: string | null) => {
    if (!dateStr) return '';
    const parsed = new Date(`${dateStr}T12:00:00`);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
  };

  const values: Record<string, string> = {
    nome: order.customerName || '',
    produto: formatOrderProductsForWhatsApp(order),
    valor: typeof order.price === 'number' ? formatCurrency(order.price) : '',
    'data de entrega': formatDate(order.deliveryDate),
    entrega: formatDate(order.deliveryDate),
    empresa: businessName || '',
  };

  return template
    .replace(/\{([^{}]+)\}/g, (placeholder, rawKey: string) => {
      const key = rawKey.trim().toLowerCase();
      return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : placeholder;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Telefone válido para WhatsApp: DDI 55 + DDD + 8/9 dígitos após normalização. */
export function isValidWhatsAppPhone(phone?: string | null): boolean {
  if (!phone) return false;
  const normalized = normalizePhoneForWhatsApp(phone);
  return normalized.startsWith('55') && (normalized.length === 12 || normalized.length === 13);
}

/**
 * Aviso inline de telefone para a seção de avisos:
 * - telefone ausente/vazio → aviso de "sem telefone cadastrado";
 * - telefone PRESENTE mas inválido → aviso de "telefone inválido"
 *   (o envio continua bloqueado no clique por getOrderNoticeSendError);
 * - telefone válido → null (nenhum aviso).
 */
export function getOrderNoticePhoneWarning(phone?: string | null): string | null {
  if (!phone?.trim()) {
    return 'Este pedido não tem telefone do cliente cadastrado; o envio pelo WhatsApp ficará bloqueado.';
  }
  if (!isValidWhatsAppPhone(phone)) {
    return 'O telefone cadastrado para o cliente parece inválido; o envio pelo WhatsApp ficará bloqueado até corrigir o cadastro.';
  }
  return null;
}

export interface OrderNoticeSendInput {
  phone?: string | null;
  message: string;
}

/**
 * Validação prévia do envio de um aviso. Retorna a mensagem de erro a exibir
 * (toast) ou null quando o envio pode prosseguir.
 */
export function getOrderNoticeSendError(input: OrderNoticeSendInput): string | null {
  if (!isValidWhatsAppPhone(input.phone)) {
    return 'Cadastre um telefone válido para o cliente enviar pelo WhatsApp.';
  }
  if (!input.message.trim()) {
    return 'Escreva a mensagem do aviso antes de enviar.';
  }
  return null;
}
