import { Customer, Order, WhatsAppConversation } from '../types';
import { asDisplayText, normalizePhoneForWhatsApp } from './whatsapp';
import {
  isWhatsAppConversationReadOnlyForViewer,
  matchesWhatsAppOwnerFilter,
  WhatsAppOwnerFilter,
} from './whatsappConversationAccess';

/**
 * Prefixo de namespace exclusivo para linhas sintetizadas a partir do
 * cadastro de cliente (antes de existir documento em `whatsapp_chats`).
 * Usa `:` — caractere ausente tanto em telefones normalizados quanto em
 * UIDs do Firebase — garantindo que uma chave sintética NUNCA colida com
 * um ID real de documento (`<phone>` ou `<phone>__<uid>`).
 */
export const SYNTHETIC_CONVERSATION_ID_PREFIX = 'synth:';

export function isSyntheticWhatsAppConversationId(
  chatId: string | null | undefined
): boolean {
  return typeof chatId === 'string' && chatId.startsWith(SYNTHETIC_CONVERSATION_ID_PREFIX);
}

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
  /** Documentos resolvidos pela fonte dedicada — ver BuildWhatsAppConversationListParams. */
  resolvedChatDocs?: ReadonlyMap<string, WhatsAppConversation | null>;
}

/** Parâmetros da etapa de CONSTRUÇÃO (sem nenhum filtro de apresentação). */
export interface BuildWhatsAppConversationListParams {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  orders: Order[];
  isAdmin: boolean;
  currentUserId?: string;
  isFilterActive: boolean;
  /**
   * Documentos de conversa resolvidos pela FONTE DEDICADA
   * (`subscribeConversation`, assinatura do documento
   * `whatsapp_chats/<phone>` por ID — o padrão do #444), chaveados pelo
   * telefone normalizado. Tri-estado por telefone:
   * - objeto: o documento EXISTE (a conversa caiu fora do `limit(100)`
   *   da assinatura da lista, mas está registrada) — a linha nasce do
   *   documento, com o dono gravado nele;
   * - `null`: resolvido, o documento NÃO existe — a linha é
   *   sintetizada do cadastro do cliente, como sempre;
   * - telefone FORA do mapa: NÃO resolvido (assinatura a caminho ou
   *   erro de leitura) — a linha sintetizada NÃO presume dono
   *   (fail-safe, ver a síntese no loop de clientes).
   * Sem este parâmetro (chamador que não resolve documentos), vale o
   * comportamento legado: toda ausência na lista sintetiza do cliente.
   */
  resolvedChatDocs?: ReadonlyMap<string, WhatsAppConversation | null>;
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
  resolvedChatDocs,
}: BuildWhatsAppConversationListParams): WhatsAppConversation[] {
  const viewer = { uid: currentUserId, isAdmin };
  const map = new Map<string, WhatsAppConversation>();
  const phonesWithDoc = new Set<string>();
  const entriesByPhone = new Map<string, WhatsAppConversation[]>();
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

  const resolvedExistingPhones = new Set<string>();

  // Consideração de UM documento de conversa (da lista ou da fonte
  // dedicada): mesmas regras de telefone e de escopo para as duas
  // origens — documento resolvido não é atalho em volta do recorte de
  // tenant/parceiro.
  const considerChat = (chat: WhatsAppConversation) => {
    // Contrato da tela: conversa e seleção são identificadas pelo telefone.
    // Sem telefone normalizável (campo ausente/não-string no documento, ou
    // texto sem dígitos), a conversa NÃO entra no merge — antes ela virava
    // `map.set(undefined, ...)`, colapsando todas as sem telefone numa única
    // entrada morta e inacessível.
    const chatPhone = normalizePhoneForWhatsApp(chat.phone);
    if (!chatPhone) {
      return;
    }
    // Isolamento por parceiro (aceite de produção 2026-12-28):
    // para não-admin, documento registrado com dono válido DIFERENTE
    // do uid dele (ou sem uid confirmado) é EXCLUÍDO na construção —
    // não entra na lista nem pode ser ressuscitado por busca,
    // filterMode ou ownerFilter. Também registra o telefone em
    // `resolvedExistingPhones` para impedir síntese fantasma a partir
    // do cadastro de cliente do parceiro A.
    if (!isAdmin) {
      const docOwner =
        typeof chat.userId === 'string' && chat.userId ? chat.userId : null;
      if (docOwner && (!currentUserId || docOwner !== currentUserId)) {
        resolvedExistingPhones.add(chatPhone);
        return;
      }
    }
    if (isFilterActive) {
      const isBelongingCustomer =
        (chat.customerId && allowedCustomerIds.has(chat.customerId)) ||
        allowedPhones.has(chatPhone);
      if (!isBelongingCustomer) {
        return;
      }
    } else if (!isAdmin) {
      const isBelongingCustomer =
        (chat.customerId && allowedCustomerIds.has(chat.customerId)) ||
        allowedPhones.has(chatPhone);
      const isSelfChat =
        (chat as any).userId === currentUserId || (chat as any).sentByUid === currentUserId;
      if (!isBelongingCustomer && !isSelfChat) {
        return;
      }
    }
    const mapKey =
      typeof chat.id === 'string' && chat.id.includes('__')
        ? chat.id
        : chat.phone;
    const entry: WhatsAppConversation = { ...chat };
    phonesWithDoc.add(chatPhone);
    map.set(mapKey, entry);
    const prevEntries = entriesByPhone.get(chatPhone);
    if (prevEntries) {
      const idx = prevEntries.findIndex((e) => (e.id || e.phone) === mapKey);
      if (idx >= 0) prevEntries[idx] = entry;
      else prevEntries.push(entry);
    } else {
      entriesByPhone.set(chatPhone, [entry]);
    }
  };

  for (const chat of conversations) {
    considerChat(chat);
  }

  // Documentos resolvidos pela fonte dedicada: EXISTIR fora da lista
  // NÃO é ausência — é a conversa registrada que o `limit(100)` deixou
  // de fora (achado P2 do Codex no PR de release #447). O documento
  // entra pelo mesmo caminho das conversas da lista (a lista, quando
  // também o traz, já o colocou no mapa e o resolvido não sobrescreve)
  // e o dono/selo/filtro passam a sair do dono GRAVADO nele — nunca do
  // dono do cliente casado pelo telefone, que pode ser de outro
  // parceiro. Telefones com documento existente ficam marcados: mesmo
  // quando o escopo exclui o documento, o loop de clientes NÃO
  // sintetiza linha-fantasma para ele.
  if (resolvedChatDocs) {
    for (const [key, doc] of resolvedChatDocs) {
      if (!doc) continue;
      const docPhone = normalizePhoneForWhatsApp(doc.phone);
      if (!key.includes('__')) {
        resolvedExistingPhones.add(key);
      }
      if (docPhone) {
        resolvedExistingPhones.add(docPhone);
      }
      const docKey =
        typeof doc.id === 'string' && doc.id.includes('__')
          ? doc.id
          : docPhone || key;
      if (!map.has(docKey)) {
        considerChat(doc);
      }
    }
  }

  const customerCountByPhone = new Map<string, number>();
  for (const cust of customers) {
    const cleanPhone = normalizePhoneForWhatsApp(cust.phone);
    if (!cleanPhone) continue;
    customerCountByPhone.set(cleanPhone, (customerCountByPhone.get(cleanPhone) || 0) + 1);
  }

  for (const cust of customers) {
    const cleanPhone = normalizePhoneForWhatsApp(cust.phone);
    if (!cleanPhone) continue;

    const custOrders = orders.filter((o) => {
      const oPhone = normalizePhoneForWhatsApp(o.customerPhone);
      return oPhone === cleanPhone || (cust.id && o.customerId === cust.id);
    });

    const hasRealDocForPhone = phonesWithDoc.has(cleanPhone);
    const existingEntries = hasRealDocForPhone ? entriesByPhone.get(cleanPhone) : undefined;
    if (existingEntries && existingEntries.length > 0) {
      // Enriquece cada fio registrado para o telefone sem cruzar entre donos:
      // - Fio com `customerId` gravado só recebe pedidos daquele vínculo
      //   (ou, quando não há colisão de fios no mesmo telefone, do telefone).
      // - Fio sem `customerId` gravado nunca recebe identidade/pedidos de
      //   cliente cujo dono conhecido difere do dono do fio (independente de
      //   quantos fios vieram na janela carregada).
      const hasMultipleEntries = existingEntries.length > 1;
      for (const existing of existingEntries) {
        const matchesOrderForThread = (
          o: Order,
          threadCustomerId: string | null | undefined,
          requireOwnerConsistency = false
        ): boolean => {
          const orderCustomerId =
            typeof o.customerId === 'string' && o.customerId ? o.customerId : null;
          const ownersConflict = Boolean(
            o.userId && existing.userId && o.userId !== existing.userId
          );
          if (threadCustomerId && orderCustomerId === threadCustomerId) {
            if (requireOwnerConsistency && ownersConflict) {
              return false;
            }
            return true;
          }
          const oPhone = normalizePhoneForWhatsApp(o.customerPhone);
          if (oPhone !== cleanPhone) {
            return false;
          }
          // Dono conhecido e diferente nunca casa por telefone,
          // independentemente de quantos fios vieram na janela carregada.
          if (ownersConflict) {
            return false;
          }
          // Vínculo explícito com OUTRO cliente vence o telefone (mesmo com dono casado).
          if (orderCustomerId && threadCustomerId && orderCustomerId !== threadCustomerId) {
            return false;
          }
          if (!hasMultipleEntries) {
            return true;
          }
          if (orderCustomerId) {
            return false;
          }
          // Em colisão, match só-por-telefone exige dono provado igual nos dois lados.
          return Boolean(o.userId && existing.userId && o.userId === existing.userId);
        };
        const recordedId =
          typeof existing.customerId === 'string' && existing.customerId
            ? existing.customerId
            : null;
        if (recordedId) {
          if (hasMultipleEntries && recordedId !== cust.id && existing.userId !== cust.userId) {
            continue;
          }
          const linkedOrders = orders.filter((o) => matchesOrderForThread(o, recordedId));
          existing.orderCount = linkedOrders.length;
          if (linkedOrders.length > 0) {
            existing.lastOrderSummary = `${linkedOrders[0].productName} (${linkedOrders[0].quantity} un)`;
          } else {
            existing.lastOrderSummary = undefined;
          }
        } else {
          // Dono conhecido e diferente nunca atribui identidade nem pedidos,
          // independentemente de quantos fios vieram na janela carregada.
          if (existing.userId && cust.userId && existing.userId !== cust.userId) {
            continue;
          }
          // Em colisão carregada, exige dono provado igual (fail-closed quando
          // um dos lados não tem userId).
          if (hasMultipleEntries && !(existing.userId && cust.userId)) {
            continue;
          }
          const scopedOrders = orders.filter((o) => matchesOrderForThread(o, cust.id, true));
          existing.customerName = cust.name || existing.customerName;
          existing.customerId = cust.id;
          existing.orderCount = scopedOrders.length;
          if (scopedOrders.length > 0) {
            existing.lastOrderSummary = `${scopedOrders[0].productName} (${scopedOrders[0].quantity} un)`;
          } else {
            existing.lastOrderSummary = undefined;
          }
        }
      }
    } else if (phonesWithDoc.has(cleanPhone) || resolvedExistingPhones.has(cleanPhone)) {
      // O documento da conversa EXISTE (resolvido pela fonte dedicada)
      // mas ficou fora do escopo desta lista: nenhuma linha nasce —
      // sintetizar aqui criaria uma linha-fantasma rotulada pelo dono
      // do cliente para uma conversa que é de outro recorte.
      continue;
    } else {
      // Síntese a partir do cadastro do cliente. O DONO da linha
      // depende da resolução do documento (tri-estado):
      // - fonte dedicada resolveu e o documento NÃO existe
      //   (`resolvedChatDocs` tem o telefone com `null`): conversa
      //   realmente nova — o dono é o dono do cadastro do cliente,
      //   como sempre;
      // - chamador sem fonte dedicada (`resolvedChatDocs` ausente):
      //   comportamento legado, idêntico;
      // - telefone NÃO resolvido (fora do mapa: assinatura a caminho
      //   ou erro de leitura): o documento PODE existir fora do
      //   `limit(100)` com dono diferente do cliente — presumir o dono
      //   do cadastro era exatamente o defeito do #447.
      //   - PARCEIRO (não-admin): com `resolvedChatDocs` presente,
      //     a linha sintetizada fica SEGURADA (`continue`) até a
      //     posse resolver — evita a piscada ("Todos (1)" → "Todos (0)")
      //     e mantém fail-closed em erro de resolução. `absent`
      //     (`null`) e documentos reais do próprio viewer continuam
      //     renderizando normalmente.
      //   - ADMIN: inalterado — a linha nasce SEM dono (`userId`
      //     ausente), com selo ligado e fora de "Minhas".
      const isUnresolved =
        resolvedChatDocs !== undefined && resolvedChatDocs.get(cleanPhone) === undefined;
      if (!isAdmin && isUnresolved) {
        continue;
      }
      const docResolvedAbsent =
        resolvedChatDocs === undefined || resolvedChatDocs.get(cleanPhone) === null;
      const hasMultipleCustomers = (customerCountByPhone.get(cleanPhone) || 0) > 1;
      const preferredSuffix = cust.id || cust.userId || 'row';
      let synthKey = `${SYNTHETIC_CONVERSATION_ID_PREFIX}${cleanPhone}:${preferredSuffix}`;
      if (map.has(synthKey) && cust.userId) {
        synthKey = `${SYNTHETIC_CONVERSATION_ID_PREFIX}${cleanPhone}:${preferredSuffix}:${cust.userId}`;
      }
      let dedupe = 2;
      while (map.has(synthKey)) {
        synthKey = `${SYNTHETIC_CONVERSATION_ID_PREFIX}${cleanPhone}:${preferredSuffix}:${dedupe}`;
        dedupe += 1;
      }
      const synthOwner = docResolvedAbsent ? cust.userId : undefined;
      const synthOrders = hasMultipleCustomers
        ? orders.filter((o) => {
            const orderCustomerId =
              typeof o.customerId === 'string' && o.customerId ? o.customerId : null;
            if (cust.id && orderCustomerId === cust.id) {
              return !(o.userId && synthOwner && o.userId !== synthOwner);
            }
            const oPhone = normalizePhoneForWhatsApp(o.customerPhone);
            if (oPhone !== cleanPhone || orderCustomerId) {
              return false;
            }
            return Boolean(o.userId && synthOwner && o.userId === synthOwner);
          })
        : custOrders;
      const synthEntry: WhatsAppConversation = {
        id: synthKey,
        phone: cleanPhone,
        customerName: cust.name,
        customerId: cust.id,
        userId: synthOwner,
        lastMessageText: '',
        lastMessageTimestamp: cust.createdAt || '',
        lastMessageSender: 'customer',
        unreadCount: 0,
        orderCount: synthOrders.length,
        lastOrderSummary: synthOrders[0]
          ? `${synthOrders[0].productName} (${synthOrders[0].quantity} un)`
          : undefined,
      };
      map.set(synthKey, synthEntry);
      const prevEntries = entriesByPhone.get(cleanPhone);
      if (prevEntries) {
        prevEntries.push(synthEntry);
      } else {
        entriesByPhone.set(cleanPhone, [synthEntry]);
      }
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
  resolvedChatDocs,
}: MergeWhatsAppConversationsParams): WhatsAppConversation[] {
  const complete = buildWhatsAppConversationList({
    conversations,
    customers,
    orders,
    isAdmin,
    currentUserId,
    isFilterActive,
    resolvedChatDocs,
  });
  return filterWhatsAppConversationsForDisplay(complete, {
    filterMode,
    searchQuery,
    ownerFilter,
    viewer: { uid: currentUserId, isAdmin },
  });
}
