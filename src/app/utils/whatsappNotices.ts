import { Order } from '../types';
import { asDisplayText, formatOrderProductsForWhatsApp, normalizePhoneForWhatsApp } from './whatsapp';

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

/** Imagem personalizada enviada pela operadora (upload com hash no bucket). */
export interface OrderNoticeUploadedImage {
  /** URL pronta para exibição e pré-carga da arte. */
  url: string;
  /** SHA-256 dos bytes otimizados — nome do objeto no bucket. */
  hash: string;
}

/**
 * Arte EFETIVA de um aviso, na forma que a seção consome (caminho/URL,
 * nome de arquivo para o compartilhamento e rótulo). É a FONTE ÚNICA da
 * arte do Personalizado: com uma imagem personalizada enviada, ela é a
 * arte — substituindo a arte oficial do seletor; sem imagem enviada,
 * vale `resolveOrderNoticeImage`. Nos avisos fixos, a imagem enviada é
 * ignorada (ela pertence ao Personalizado).
 */
export interface EffectiveOrderNoticeImage {
  imagePath: string;
  imageFilename: string;
  label: string;
}

export function resolveEffectiveOrderNoticeImage(
  selection: OrderNoticeSelection,
  customImageChoice: OrderNoticeImageChoice,
  uploadedImage?: OrderNoticeUploadedImage | null,
): EffectiveOrderNoticeImage | null {
  if (selection === 'custom' && uploadedImage?.url) {
    return {
      imagePath: uploadedImage.url,
      imageFilename: `aviso-personalizado-${uploadedImage.hash.slice(0, 12)}.webp`,
      label: 'Personalizado',
    };
  }
  const official = resolveOrderNoticeImage(selection, customImageChoice);
  if (!official) return null;
  return {
    imagePath: official.imagePath,
    imageFilename: official.imageFilename,
    label: official.label,
  };
}

/**
 * Imagem de um modelo salvo: a CÓPIA PRÓPRIA da tentativa que criou
 * aquele modelo no bucket, em
 * `users/{userId}/whatsapp-notices/templates/{templateId}-{sufixo}.webp`
 * (sufixo único por tentativa de criação).
 * `url` é a URL pronta para exibição/envio; `path` é o caminho exato do
 * objeto, guardado para a exclusão do modelo apagar precisamente ele —
 * e nenhum outro (desenho simplificado aprovado pelo Caio em
 * 2026-12-21: nada de objeto compartilhado por hash entre modelos).
 */
export interface SavedOrderNoticeTemplateImage {
  url: string;
  path: string;
}

/**
 * Modelo de aviso personalizado SALVO pelo dono do tenant (pedido do
 * Caio, 2026-12-21: "o personalizado precisa ficar salvo e eu poder
 * escolher o nome na seleção, para épocas sazonais"). Persistido na
 * subcoleção `users/{userId}/whatsappNoticeTemplates` pelo
 * `firebaseNoticeTemplateService`, com nome, texto (com as mesmas
 * variáveis dos avisos fixos) e imagem OPCIONAL — quando há imagem, ela
 * é a cópia própria do modelo, enviada no ato do salvamento a partir do
 * arquivo que a operadora escolheu no editor (WebP otimizado); a arte
 * oficial do menu NÃO entra no modelo.
 */
export interface SavedOrderNoticeTemplate {
  id: string;
  name: string;
  text: string;
  image: SavedOrderNoticeTemplateImage | null;
  /** ISO da criação (null quando o carimbo do servidor ainda não resolveu). */
  createdAt: string | null;
}

/** Tetos do modelo salvo — espelhados na validação das regras do Firestore. */
export const SAVED_ORDER_NOTICE_NAME_MAX_LENGTH = 60;
export const SAVED_ORDER_NOTICE_TEXT_MAX_LENGTH = 4000;

/**
 * Valor de seleção de um modelo salvo no menu "Tipo de aviso":
 * `saved:<id do documento>`. Os valores dos avisos fixos e do editor
 * ('custom') não têm prefixo — o parse é a fonte única do reconhecimento.
 */
export const SAVED_ORDER_NOTICE_SELECTION_PREFIX = 'saved:';

export function savedOrderNoticeSelectionValue(templateId: string): string {
  return `${SAVED_ORDER_NOTICE_SELECTION_PREFIX}${templateId}`;
}

export function parseSavedOrderNoticeSelection(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.startsWith(SAVED_ORDER_NOTICE_SELECTION_PREFIX)) return null;
  const id = value.slice(SAVED_ORDER_NOTICE_SELECTION_PREFIX.length);
  return id ? id : null;
}

/**
 * Arte EFETIVA de um modelo salvo: a imagem enviada guardada nele, com o
 * nome do modelo como rótulo (prévia, lightbox e nome do arquivo no
 * envio). Modelo sem imagem → null (o aviso sai só com o texto, com a
 * mesma trava de modo do Personalizado sem imagem).
 */
export function resolveSavedOrderNoticeImage(
  template: SavedOrderNoticeTemplate,
): EffectiveOrderNoticeImage | null {
  if (!template.image?.url) return null;
  // O caminho guardado é dado persistido: com tipo errado (número/objeto),
  // o nome do arquivo cai no padrão em vez de lançar em `.split`.
  const storedPath = template.image.path;
  const storedFilename = typeof storedPath === 'string' ? storedPath.split('/').pop() : undefined;
  return {
    imagePath: template.image.url,
    // O nome do arquivo no envio é o do próprio objeto do modelo
    // (`{templateId}.webp`, o último segmento do caminho guardado).
    imageFilename: storedFilename || 'aviso-personalizado.webp',
    label: template.name,
  };
}

/**
 * Nome do modelo normalizado: sem espaços das pontas, sem espaços
 * duplicados e em **NFC** (forma canônica composta). A normalização
 * Unicode é parte da identidade do nome (achado do revisor interno no
 * PR #402): "Páscoa" digitado no Windows/Android chega em NFC (o "á" é
 * um code point só, U+00E1), mas o mesmo nome vindo do macOS/iOS — ou
 * colado de outra fonte — pode chegar em NFD ("a" + acento combinante,
 * U+0301): visualmente idênticos, bytes diferentes. Sem o NFC, a chave
 * sem caixa e o ID determinístico derivados abaixo tratariam os dois
 * como nomes DIFERENTES e a unicidade falharia justamente no caso que
 * ela existe para impedir. Como a chave, a busca de duplicado e o ID
 * passam todos por esta função (e o serviço a aplica de novo ao nome
 * recebido), normalizar aqui cobre componente, serviço, chave e ID de
 * uma vez.
 */
export function normalizeSavedOrderNoticeName(name: string): string {
  return typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').normalize('NFC') : '';
}

function savedNoticeNameKey(name: string): string {
  return normalizeSavedOrderNoticeName(name).toLowerCase();
}

/**
 * ID DETERMINÍSTICO do documento de um modelo salvo, derivado da chave
 * do nome (normalizado, sem caixa). É a base da unicidade ATÔMICA do
 * nome (correção do Codex no PR #402): como o ID é função do nome, duas
 * criações do mesmo nome — em abas ou aparelhos diferentes, ao mesmo
 * tempo — miram o MESMO documento, e a criação protegida por transação
 * no serviço faz a segunda falhar em vez de gravar um duplicado
 * indistinguível na seleção.
 *
 * Codificação: os bytes UTF-8 da chave em que letras/dígitos ASCII
 * passam direto e qualquer outro byte vira `_` + o byte em hex
 * minúsculo (`_20` para o espaço, `_c3_a3` para o "ã"). O resultado é
 * injetivo (dá para decodificar sem ambiguidade: o próprio `_` vira
 * `_5f`), usa só `[a-z0-9_]` — o alfabeto que as regras do Firestore
 * exigem no ID ao criar — e nunca contém `/` nem é `.`/`..`.
 */
export function savedOrderNoticeTemplateIdForName(name: string): string {
  const key = savedNoticeNameKey(name);
  const bytes = new TextEncoder().encode(key);
  let id = '';
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    id += byte < 0x80 && /[a-z0-9]/.test(char)
      ? char
      : `_${byte.toString(16).padStart(2, '0')}`;
  }
  return id;
}

/**
 * Procura um modelo com o MESMO nome (comparação sem caixa e sem espaços
 * sobrando): o nome é a identidade do modelo na seleção, então dois
 * modelos com o mesmo nome confundiriam a operadora — duplicado é
 * bloqueado na criação, no componente e de novo no serviço.
 */
export function findSavedOrderNoticeTemplateByName(
  templates: readonly SavedOrderNoticeTemplate[],
  name: string,
): SavedOrderNoticeTemplate | null {
  const key = savedNoticeNameKey(name);
  if (!key) return null;
  return templates.find((template) => savedNoticeNameKey(template.name) === key) ?? null;
}

/** Mensagem de nome duplicado, ou null quando o nome está livre. */
export function getSavedOrderNoticeDuplicateNameError(
  templates: readonly SavedOrderNoticeTemplate[],
  name: string,
): string | null {
  const duplicate = findSavedOrderNoticeTemplateByName(templates, name);
  if (!duplicate) return null;
  return `Já existe um modelo chamado "${duplicate.name}". Escolha outro nome.`;
}

/**
 * Validação do modelo a salvar. Retorna a mensagem de erro a exibir ou
 * null quando pode salvar. O texto só é obrigatório SEM imagem — a mesma
 * regra do envio (com arte, o aviso pode ir só com a imagem).
 */
export function validateSavedOrderNoticeTemplateInput(input: {
  name: string;
  text: string;
  hasImage: boolean;
}): string | null {
  const name = normalizeSavedOrderNoticeName(input.name);
  if (!name) return 'Dê um nome ao modelo para salvá-lo.';
  if (name.length > SAVED_ORDER_NOTICE_NAME_MAX_LENGTH) {
    return `O nome do modelo pode ter no máximo ${SAVED_ORDER_NOTICE_NAME_MAX_LENGTH} caracteres.`;
  }
  const text = typeof input.text === 'string' ? input.text : '';
  if (text.length > SAVED_ORDER_NOTICE_TEXT_MAX_LENGTH) {
    return `O texto do modelo pode ter no máximo ${SAVED_ORDER_NOTICE_TEXT_MAX_LENGTH} caracteres.`;
  }
  if (!input.hasImage && !text.trim()) {
    return 'Escreva o texto do aviso ou envie uma imagem para salvar o modelo.';
  }
  return null;
}

/**
 * Ordem ESTÁVEL da lista de modelos na seleção: ordem de criação (a
 * lista sazonal cresce ao longo do ano: Natal entra depois de Dia das
 * Mães porque foi criado depois), com o nome como desempate. Modelos sem
 * carimbo resolvido (recém-criados) vão para o fim, por nome.
 */
export function sortSavedOrderNoticeTemplates(
  templates: readonly SavedOrderNoticeTemplate[],
): SavedOrderNoticeTemplate[] {
  return [...templates].sort((a, b) => {
    if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? -1 : 1;
    }
    if (a.createdAt && !b.createdAt) return -1;
    if (!a.createdAt && b.createdAt) return 1;
    // Nome persistido com tipo errado ordena como texto vazio, sem lançar.
    return asDisplayText(a.name).localeCompare(asDisplayText(b.name), 'pt-BR');
  });
}

/**
 * Interpola as variáveis dos modelos de aviso com os dados do pedido.
 * Variáveis suportadas: {nome}, {produto}, {valor}, {data de entrega}
 * (alias {entrega}) e {empresa}. Valores ausentes viram texto vazio e
 * variáveis desconhecidas são preservadas, como no restante do sistema
 * de templates de WhatsApp.
 */
export function interpolateOrderNoticeTemplate(
  template: string | null | undefined,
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

  // Modelo ausente/não-string (ex.: modelo salvo no Firestore sem o campo de
  // texto) interpola como texto vazio — nunca lança.
  const safeTemplate = typeof template === 'string' ? template : '';

  return safeTemplate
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
  // Ausência de verdade (null/undefined/string vazia) → aviso de não
  // cadastrado. Valor PRESENTE com tipo errado (número/objeto persistido)
  // NÃO é ausência: é cadastro inválido e cai no aviso de inválido abaixo —
  // `!phone?.trim()` lançava para número/objeto em vez de avisar.
  if (phone == null || (typeof phone === 'string' && !phone.trim())) {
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
  /**
   * Há uma arte selecionada para acompanhar o aviso? Com arte, o texto é
   * OPCIONAL no envio: a operadora pode apagar tudo e mandar só a imagem.
   * Sem arte, o texto continua obrigatório. (A opcionalidade é só do
   * rascunho no modal; template salvo vazio nas configurações continua
   * significando "usar o texto padrão" — ver `resolveOrderNoticeTemplate`.)
   */
  hasImage?: boolean;
}

/**
 * Validação prévia do envio de um aviso. Retorna a mensagem de erro a exibir
 * (toast) ou null quando o envio pode prosseguir. O envio só é bloqueado
 * por falta de conteúdo quando não há NEM texto NEM imagem.
 */
export function getOrderNoticeSendError(input: OrderNoticeSendInput): string | null {
  if (!isValidWhatsAppPhone(input.phone)) {
    return 'Cadastre um telefone válido para o cliente enviar pelo WhatsApp.';
  }
  if (!input.message.trim() && !input.hasImage) {
    return 'Escreva a mensagem do aviso antes de enviar.';
  }
  return null;
}

/**
 * Trava do modo de envio: quando presente, o envio é obrigatoriamente
 * COM texto e o checkbox "Enviar com o texto" fica marcado e desabilitado.
 * - `no-image`: aviso personalizado sem imagem — sem arte, só resta o texto;
 * - `image-load-failed`: a arte selecionada não carregou na pré-carga —
 *   o envio cai para o fallback só-texto, então o texto é obrigatório.
 */
export type OrderNoticeSendModeLock = 'no-image' | 'image-load-failed';

export interface OrderNoticeSendMode {
  /** Motivo da trava do modo (null = a operadora escolhe livremente). */
  lockReason: OrderNoticeSendModeLock | null;
  /** Modo EFETIVO do envio: travado → sempre true (vai o texto). */
  sendWithText: boolean;
  /** Microcópia exibida sob o checkbox, conforme o estado do modo. */
  hint: string;
  /** Selo de modo exibido ao lado do rótulo "Mensagem do aviso". */
  badgeLabel: 'Só a arte' | 'Arte + texto' | 'Somente texto';
}

/**
 * Resolve o MODO DE ENVIO da seção de avisos a partir da escolha da
 * operadora no checkbox "Enviar com o texto" e das travas do conteúdo.
 *
 * O padrão é SEMPRE só a arte: o checkbox nasce desmarcado (e renasce a
 * cada pedido exibido) — incluir o texto é opt-in explícito, sem apagar
 * nada da caixa. Com uma trava ativa, o modo efetivo é "com texto" e a
 * microcópia explica o porquê. O selo acompanha o que REALMENTE será
 * enviado: sem arte (ou com a arte quebrada) o aviso vai só com o texto,
 * então o selo diz "Somente texto", nunca "Arte + texto".
 */
export function resolveOrderNoticeSendMode(input: {
  hasImage: boolean;
  imageLoadFailed: boolean;
  sendWithTextChoice: boolean;
}): OrderNoticeSendMode {
  const lockReason: OrderNoticeSendModeLock | null = !input.hasImage
    ? 'no-image'
    : input.imageLoadFailed
      ? 'image-load-failed'
      : null;
  const sendWithText = lockReason !== null ? true : input.sendWithTextChoice;
  const badgeLabel: OrderNoticeSendMode['badgeLabel'] =
    !input.hasImage || lockReason === 'image-load-failed'
      ? 'Somente texto'
      : sendWithText
        ? 'Arte + texto'
        : 'Só a arte';
  const hint =
    lockReason === 'no-image'
      ? 'Sem imagem, o aviso vai só com o texto.'
      : lockReason === 'image-load-failed'
        ? 'A arte não carregou, então o aviso vai só com o texto.'
        : sendWithText
          ? 'A arte vai junto com o texto da caixa.'
          : 'Só a arte será enviada. O texto fica guardado na caixa, sem apagar.';
  return { lockReason, sendWithText, hint, badgeLabel };
}

/**
 * Mensagem EFETIVAMENTE enviada conforme o modo: no modo só-arte, a
 * mensagem é vazia (o mecanismo de envio manda só o arquivo e o fallback
 * abre a conversa sem o parâmetro de texto — regra do PR #389); no modo
 * com texto, vai a mensagem já interpolada. O rascunho na caixa nunca é
 * tocado por esta função.
 */
export function getOrderNoticeEffectiveMessage(interpolatedMessage: string, sendWithText: boolean): string {
  return sendWithText ? interpolatedMessage : '';
}

/** Forma estrutural mínima do pedido para a sugestão automática de aviso. */
export interface OrderNoticeSuggestionOrder {
  status?: unknown;
  payment?: { status?: unknown } | null;
  deliveryDate?: unknown;
  updatedAt?: unknown;
  isArchived?: unknown;
  shippingStatus?: unknown;
  productionWorkflow?: {
    steps?: { packaging?: { completedAt?: unknown } | null } | null;
  } | null;
}

/** Tempo parado a partir do qual um pedido pronto vira lembrete de retirada. */
export const PICKUP_REMINDER_WAIT_MS = 2 * 24 * 60 * 60 * 1000;

function parseTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function startOfLocalDayMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Sugestão AUTOMÁTICA de aviso pré-marcado ao abrir a seção, a partir do
 * estado do pedido. Função pura: quem chama calcula UMA vez por pedido
 * exibido (a operadora pode trocar livremente depois; a sugestão não se
 * impõe a cada render). Retorna null quando nenhuma regra se aplica —
 * nesse caso o componente mantém a seleção inicial dele.
 *
 * Regras (prioridade: Lembrete de retirada > Pedido pronto > Pagamento
 * recebido):
 * 1. Pedido PRONTO (`status === 'completed'`) aguardando retirada →
 *    `'order-ready'`;
 * 2. Pedido pronto parado há mais de 2 dias OU com a data de
 *    entrega/retirada já vencida (e ainda não retirado) →
 *    `'pickup-reminder'`;
 * 3. Pagamento QUITADO (`payment.status === 'paid'`, o mesmo critério de
 *    "quitado" do restante do app) e pedido ainda NÃO pronto
 *    (`pending`/`in-progress`) → `'payment-received'`.
 *
 * Pedido já entregue (`shippingStatus === 'delivered'`) ou arquivado e
 * pedido cancelado não recebem sugestão (ciclo encerrado).
 *
 * "Pronto desde quando": não existe um `statusChangedAt` no pedido. O
 * sinal mais confiável é `productionWorkflow.steps.packaging.completedAt`
 * — o backend grava esse carimbo (ISO) ao concluir a última etapa e, no
 * mesmo update, marca o pedido como `completed`. Sem workflow, cai para
 * `updatedAt` (última atualização do pedido).
 */
export function suggestOrderNoticeSelection(
  order: OrderNoticeSuggestionOrder,
  now: Date = new Date(),
): OrderNoticeKind | null {
  if (!order || typeof order !== 'object') return null;

  // Ciclo encerrado: já entregue/retirado (expedição entregue ou pedido
  // arquivado, que no Luisices só acontece com o pedido concluído e pago)
  // ou cancelado — nenhum aviso faz sentido.
  if (order.isArchived === true) return null;
  if (typeof order.shippingStatus === 'string' && order.shippingStatus.trim().toLowerCase() === 'delivered') {
    return null;
  }

  const status = typeof order.status === 'string' ? order.status : '';
  if (status === 'cancelled') return null;

  const isPaid =
    !!order.payment && typeof order.payment === 'object' && order.payment.status === 'paid';

  if (status === 'completed') {
    const readySinceMs =
      parseTimestampMs(order.productionWorkflow?.steps?.packaging?.completedAt) ??
      parseTimestampMs(order.updatedAt);
    const waitingTooLong = readySinceMs !== null && now.getTime() - readySinceMs > PICKUP_REMINDER_WAIT_MS;

    let deliveryOverdue = false;
    if (typeof order.deliveryDate === 'string' && order.deliveryDate.trim()) {
      // Mesmo parse local (meio-dia) usado na interpolação de {data de entrega}.
      const delivery = new Date(`${order.deliveryDate}T12:00:00`);
      if (!Number.isNaN(delivery.getTime())) {
        deliveryOverdue = startOfLocalDayMs(delivery) < startOfLocalDayMs(now);
      }
    }

    if (waitingTooLong || deliveryOverdue) return 'pickup-reminder';
    return 'order-ready';
  }

  if ((status === 'pending' || status === 'in-progress') && isPaid) {
    return 'payment-received';
  }

  return null;
}
