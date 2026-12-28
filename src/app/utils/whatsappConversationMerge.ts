import { Customer, Order, WhatsAppConversation } from '../types';
import { asDisplayText, normalizePhoneForWhatsApp } from './whatsapp';
import {
  isWhatsAppConversationReadOnlyForViewer,
  matchesWhatsAppOwnerFilter,
  WhatsAppOwnerFilter,
} from './whatsappConversationAccess';

export interface MergeWhatsAppConversationsParams {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  orders: Order[];
  filterMode: 'all' | 'unread' | 'with_orders';
  searchQuery: string;
  isAdmin: boolean;
  currentUserId?: string;
  isFilterActive: boolean;
  /** Filtro de dono da fase 2 (Todas / Minhas / De parceiros). Compõe com filterMode e busca. */
  ownerFilter?: WhatsAppOwnerFilter;
}

/** Parâmetros da etapa de CONSTRUÇÃO (sem nenhum filtro de apresentação). */
export interface BuildWhatsAppConversationListParams {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  orders: Order[];
  isAdmin: boolean;
  currentUserId?: string;
  isFilterActive: boolean;
}

/** Filtros de APRESENTAÇÃO da sidebar (busca, modo e dono). */
export interface WhatsAppConversationPresentationFilters {
  filterMode: 'all' | 'unread' | 'with_orders';
  searchQuery: string;
  /** Filtro de dono da fase 2 (Todas / Minhas / De parceiros). Compõe com filterMode e busca. */
  ownerFilter?: WhatsAppOwnerFilter;
  viewer: { uid?: string | null; isAdmin: boolean };
}

/**
 * Etapa 1 — CONSTRUÇÃO da lista mesclada COMPLETA, sem filtro de
 * apresentação (busca/filterMode/ownerFilter NÃO entram aqui):
 * mescla documentos de conversa com clientes e pedidos, ordena e anota
 * o selo `readOnly` de cada entrada. É a fonte que alimenta decisões de
 * permissão (o selo da conversa aberta): decisão NUNCA lê a lista
 * filtrada pela apresentação, porque o item aberto pode estar fora do
 * recorte exibido e a permissão dele não muda com o filtro (achado do
 * Codex no PR #440 — a sintetizada do próprio admin sumia da lista
 * filtrada e a conversa aberta selava até limpar o filtro).
 * O escopo de dados (`isFilterActive`/pertencimento) NÃO é filtro de
 * apresentação: é o recorte de tenant/parceiro da própria assinatura e
 * vale igual para a lista exibida e para a decisão.
 */
export function buildWhatsAppConversationList({
  conversations,
  customers,
  orders,
  isAdmin,
  currentUserId,
  isFilterActive,
}: BuildWhatsAppConversationListParams): WhatsAppConversation[] {
  const viewer = { uid: currentUserId, isAdmin };
  const map = new Map<string, WhatsAppConversation>();
  const allowedPhones = new Set<string>();
  const allowedCustomerIds = new Set<string>();

  for (const cust of customers) {
    const cleanPhone = normalizePhoneForWhatsApp(cust.phone);
    if (cleanPhone) allowedPhones.add(cleanPhone);
    if (cust.id) allowedCustomerIds.add(cust.id);
  }

  for (const ord of orders) {
    const cleanPhone = normalizePhoneForWhatsApp(ord.customerPhone);
    if (cleanPhone) allowedPhones.add(cleanPhone);
    if (ord.customerId) allowedCustomerIds.add(ord.customerId);
  }

  for (const chat of conversations) {
    // Contrato da tela: conversa e seleção são identificadas pelo telefone.
    // Sem telefone normalizável (campo ausente/não-string no documento, ou
    // texto sem dígitos), a conversa NÃO entra no merge — antes ela virava
    // `map.set(undefined, ...)`, colapsando todas as sem telefone numa única
    // entrada morta e inacessível.
    const chatPhone = normalizePhoneForWhatsApp(chat.phone);
    if (!chatPhone) {
      continue;
    }
    if (isFilterActive) {
      const isBelongingCustomer =
        (chat.customerId && allowedCustomerIds.has(chat.customerId)) ||
        allowedPhones.has(chatPhone);
      if (!isBelongingCustomer) {
        continue;
      }
    } else if (!isAdmin) {
      const isBelongingCustomer =
        (chat.customerId && allowedCustomerIds.has(chat.customerId)) ||
        allowedPhones.has(chatPhone);
      const isSelfChat =
        (chat as any).userId === currentUserId || (chat as any).sentByUid === currentUserId;
      if (!isBelongingCustomer && !isSelfChat) {
        continue;
      }
    }
    map.set(chat.phone, { ...chat });
  }

  for (const cust of customers) {
    const cleanPhone = normalizePhoneForWhatsApp(cust.phone);
    if (!cleanPhone) continue;

    const custOrders = orders.filter((o) => {
      const oPhone = normalizePhoneForWhatsApp(o.customerPhone);
      return oPhone === cleanPhone || (cust.id && o.customerId === cust.id);
    });

    if (map.has(cleanPhone)) {
      const existing = map.get(cleanPhone)!;
      // O vínculo gravado na conversa manda: com customerId gravado, a
      // identidade (nome/id) e os pedidos exibidos são os do cliente
      // vinculado — nunca os do cliente casado por telefone, que pode ser
      // de outro parceiro (o envio confere o vínculo no servidor).
      const recordedId =
        typeof existing.customerId === 'string' && existing.customerId
          ? existing.customerId
          : null;
      if (recordedId) {
        const linkedOrders = orders.filter((o) => {
          const oPhone = normalizePhoneForWhatsApp(o.customerPhone);
          return o.customerId === recordedId || oPhone === cleanPhone;
        });
        existing.orderCount = linkedOrders.length;
        if (linkedOrders.length > 0) {
          existing.lastOrderSummary = `${linkedOrders[0].productName} (${linkedOrders[0].quantity} un)`;
        }
      } else {
        existing.customerName = cust.name || existing.customerName;
        existing.customerId = cust.id;
        existing.orderCount = custOrders.length;
        if (custOrders.length > 0) {
          existing.lastOrderSummary = `${custOrders[0].productName} (${custOrders[0].quantity} un)`;
        }
      }
    } else {
      map.set(cleanPhone, {
        id: cleanPhone,
        phone: cleanPhone,
        customerName: cust.name,
        customerId: cust.id,
        // Entrada sintetizada de cliente (ainda sem conversa registrada):
        // o dono, para selo e filtro, é o dono do cadastro do cliente.
        userId: cust.userId,
        lastMessageText: '',
        lastMessageTimestamp: cust.createdAt || '',
        lastMessageSender: 'customer',
        unreadCount: 0,
        orderCount: custOrders.length,
        lastOrderSummary: custOrders[0]
          ? `${custOrders[0].productName} (${custOrders[0].quantity} un)`
          : undefined,
      });
    }
  }

  const list = Array.from(map.values());

  list.sort((a, b) => {
    const timeA = a.lastMessageTimestamp ? new Date(a.lastMessageTimestamp).getTime() : 0;
    const timeB = b.lastMessageTimestamp ? new Date(b.lastMessageTimestamp).getTime() : 0;
    if (timeA !== timeB) return timeB - timeA;
    return asDisplayText(a.customerName).localeCompare(asDisplayText(b.customerName));
  });

  // Fase 2: anota o selo de somente-leitura (label da lista) na lista
  // COMPLETA — mesma decisão do helper, sem condicional duplicada.
  return list.map((c) => ({
    ...c,
    readOnly: isWhatsAppConversationReadOnlyForViewer(viewer, c),
  }));
}

/**
 * Etapa 2 — APRESENTAÇÃO: aplica os filtros da sidebar (filterMode,
 * busca e filtro de dono, nesta ordem) sobre a lista completa. Só a
 * EXIBIÇÃO consome esta etapa; nenhuma decisão de permissão lê o
 * resultado dela.
 */
export function filterWhatsAppConversationsForDisplay(
  list: readonly WhatsAppConversation[],
  { filterMode, searchQuery, ownerFilter = 'all', viewer }: WhatsAppConversationPresentationFilters
): WhatsAppConversation[] {
  let displayed = [...list];

  if (filterMode === 'unread') {
    displayed = displayed.filter((c) => c.unreadCount > 0);
  } else if (filterMode === 'with_orders') {
    displayed = displayed.filter((c) => (c.orderCount || 0) > 0);
  }

  if (searchQuery.trim()) {
    const q = searchQuery.toLowerCase().trim();
    displayed = displayed.filter(
      (c) =>
        asDisplayText(c.customerName).toLowerCase().includes(q) ||
        asDisplayText(c.phone).includes(q) ||
        asDisplayText(c.lastMessageText).toLowerCase().includes(q)
    );
  }

  if (ownerFilter !== 'all') {
    displayed = displayed.filter((c) => matchesWhatsAppOwnerFilter(viewer, c, ownerFilter));
  }

  return displayed;
}

/**
 * Mescla conversas do WhatsApp com clientes e pedidos da tela /whatsapp:
 * a identidade de cada conversa é o telefone (chave do mapa = telefone cru
 * da conversa; clientes entram pela chave do telefone normalizado).
 * Função pura extraída da página para ser testável isoladamente.
 * Composição das duas etapas: construção completa + filtros de
 * apresentação — o resultado é a lista EXIBIDA.
 */
export function mergeWhatsAppConversations({
  conversations,
  customers,
  orders,
  filterMode,
  searchQuery,
  isAdmin,
  currentUserId,
  isFilterActive,
  ownerFilter = 'all',
}: MergeWhatsAppConversationsParams): WhatsAppConversation[] {
  const complete = buildWhatsAppConversationList({
    conversations,
    customers,
    orders,
    isAdmin,
    currentUserId,
    isFilterActive,
  });
  return filterWhatsAppConversationsForDisplay(complete, {
    filterMode,
    searchQuery,
    ownerFilter,
    viewer: { uid: currentUserId, isAdmin },
  });
}
