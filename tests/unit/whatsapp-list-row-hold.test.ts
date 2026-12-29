import { describe, expect, it } from 'vitest';
import {
  buildWhatsAppConversationList,
  filterWhatsAppConversationsForDisplay,
  mergeWhatsAppConversations,
} from '../../src/app/utils/whatsappConversationMerge';
import { createForeignChatOwnershipMarker } from '../../src/app/utils/whatsappConversationAccess';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';

/**
 * Regressão da piscada da lista de conversas do WhatsApp (2026-12-28):
 * para não-admin, uma linha SINTETIZADA (cliente do próprio escopo sem
 * documento de conversa do próprio viewer) cuja posse ainda não resolveu
 * aparecia por ~1s ("Todos (1)") e depois sumia ("Todos (0)") quando
 * `checkChatOwnership` concluía `other`.
 *
 * Invariante:
 * - Não-admin + `resolvedChatDocs` presente + telefone não resolvido
 *   (`undefined`: assinatura/callable pendente ou erro) → SEGURADO
 *   (ausente da lista completa, dos filtros e dos contadores).
 * - `own` (documento real do próprio viewer) ou `absent` (`null`) →
 *   renderiza normalmente.
 * - `other` (doc real ou marcador sentinela) → ausente em TODOS os estados.
 * - Admin → inalterado.
 */

const PHONE_OTHER = '5511975526876';
const PHONE_ABSENT = '5511988881111';
const PHONE_OWN = '5511999992222';
const noOrders = [] as Order[];

const partnerA = { uid: 'partner-a', isAdmin: false };
const admin = { uid: 'admin-1', isAdmin: true };

function customerOf(phone: string, owner = 'partner-a', id = `cust-${phone}`, name = 'Cliente Teste'): Customer {
  return {
    id,
    name,
    phone,
    createdAt: '2026-12-01T12:00:00.000Z',
    userId: owner,
  } as unknown as Customer;
}

function chatDocOf(phone: string, owner: string, extra: Partial<WhatsAppConversation> = {}): WhatsAppConversation {
  return {
    id: phone,
    phone,
    customerName: `Chat ${phone}`,
    customerId: `cust-${phone}`,
    userId: owner,
    lastMessageText: 'Mensagem real',
    lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
    lastMessageSender: 'customer',
    unreadCount: 1,
    ...extra,
  } as WhatsAppConversation;
}

describe('fim da piscada — linhas sintetizadas seguradas até resolução de posse', () => {
  it('não resolvido (não-admin) → linha AUSENTE da lista completa, dos filtros e do contador', () => {
    const customers = [customerOf(PHONE_OTHER, 'partner-a', 'cust-1', 'Cliente Compartilhado')];
    const unresolved = new Map<string, WhatsAppConversation | null>();

    const complete = buildWhatsAppConversationList({
      conversations: [],
      customers,
      orders: noOrders,
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: unresolved,
    });
    expect(complete).toHaveLength(0);
    expect(complete.find((c) => c.phone === PHONE_OTHER)).toBeUndefined();

    const displayedAll = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      ownerFilter: 'all',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: unresolved,
    });
    expect(displayedAll).toHaveLength(0);

    const displayedSearch = filterWhatsAppConversationsForDisplay(complete, {
      filterMode: 'all',
      searchQuery: 'Cliente',
      ownerFilter: 'all',
      viewer: partnerA,
    });
    expect(displayedSearch).toHaveLength(0);
  });

  it('regressão da piscada (other): ausente ANTES da resolução e ausente DEPOIS (doc real ou marcador sentinela)', () => {
    const customers = [customerOf(PHONE_OTHER, 'partner-a', 'cust-1', 'Cliente Compartilhado')];

    // Estado 1: antes de resolver (pendente)
    const before = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map(),
    });
    expect(before).toHaveLength(0);

    // Estado 2a: após resolver `other` via marcador sentinela do callable
    const afterMarker = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE_OTHER, createForeignChatOwnershipMarker(PHONE_OTHER)]]),
    });
    expect(afterMarker).toHaveLength(0);

    // Estado 2b: após resolver `other` via doc real de outro parceiro
    const afterDoc = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE_OTHER, chatDocOf(PHONE_OTHER, 'partner-b')]]),
    });
    expect(afterDoc).toHaveLength(0);
  });

  it('absent (null) → linha sintetizada aparece normalmente e contador = 1', () => {
    const customers = [customerOf(PHONE_ABSENT, 'partner-a', 'cust-absent', 'Cliente Novo')];
    const resolved = new Map<string, WhatsAppConversation | null>([[PHONE_ABSENT, null]]);

    const list = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: resolved,
    });
    expect(list).toHaveLength(1);
    expect(list[0].phone).toBe(PHONE_ABSENT);
    expect(list[0].userId).toBe('partner-a');
    expect(list[0].readOnly).toBe(false);
  });

  it('own (doc real em resolvedChatDocs ou conversations) → linha aparece normalmente e não é segurada', () => {
    const customers = [customerOf(PHONE_OWN, 'partner-a', 'cust-own', 'Cliente Próprio')];
    const ownDoc = chatDocOf(PHONE_OWN, 'partner-a');

    // Via resolvedChatDocs (fora do limit(100))
    const fromResolved = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE_OWN, ownDoc]]),
    });
    expect(fromResolved).toHaveLength(1);
    expect(fromResolved[0].phone).toBe(PHONE_OWN);
    expect(fromResolved[0].userId).toBe('partner-a');
    expect(fromResolved[0].readOnly).toBe(false);

    // Via conversations (assinatura da própria lista, mesmo com resolvedChatDocs vazio)
    const fromConversations = mergeWhatsAppConversations({
      conversations: [ownDoc],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map(),
    });
    expect(fromConversations).toHaveLength(1);
    expect(fromConversations[0].phone).toBe(PHONE_OWN);
    expect(fromConversations[0].readOnly).toBe(false);
  });

  it('erro de resolução (telefone removido/ausente do mapa) → continua segurada (fail-closed)', () => {
    const customers = [customerOf(PHONE_OTHER, 'partner-a', 'cust-1', 'Cliente Erro')];
    const listAfterError = mergeWhatsAppConversations({
      conversations: [],
      customers,
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map(),
    });
    expect(listAfterError).toHaveLength(0);
  });

  it('lista mista: contador acompanha exatamente as linhas renderizadas em cada estágio', () => {
    const customers = [
      customerOf(PHONE_OWN, 'partner-a', 'cust-own', 'Próprio'),
      customerOf(PHONE_ABSENT, 'partner-a', 'cust-absent', 'Novo'),
      customerOf(PHONE_OTHER, 'partner-a', 'cust-other', 'Alheio'),
    ];
    const ownDoc = chatDocOf(PHONE_OWN, 'partner-a');
    const orders: Order[] = [
      {
        id: 'ord-1',
        customerId: 'cust-absent',
        customerPhone: PHONE_ABSENT,
        productName: 'Produto',
        quantity: 2,
      } as Order,
    ];

    // Estágio 1: só ownDoc está em conversations; absent e other não resolveram ainda → 1
    const stage1 = buildWhatsAppConversationList({
      conversations: [ownDoc],
      customers,
      orders,
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map(),
    });
    expect(stage1.map((c) => c.phone)).toEqual([PHONE_OWN]);
    expect(stage1).toHaveLength(1);

    // Estágio 2: absent resolve null; other segue pendente → 2 (nunca inclui other)
    const stage2 = buildWhatsAppConversationList({
      conversations: [ownDoc],
      customers,
      orders,
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE_ABSENT, null]]),
    });
    expect(stage2.map((c) => c.phone)).toEqual([PHONE_OWN, PHONE_ABSENT]);
    expect(stage2).toHaveLength(2);
    expect(
      filterWhatsAppConversationsForDisplay(stage2, {
        filterMode: 'with_orders',
        searchQuery: '',
        viewer: partnerA,
      })
    ).toHaveLength(1);

    // Estágio 3: other resolve marcador → continua 2 (sem piscada nem queda de contador)
    const stage3 = buildWhatsAppConversationList({
      conversations: [ownDoc],
      customers,
      orders,
      isAdmin: false,
      currentUserId: partnerA.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map<string, WhatsAppConversation | null>([
        [PHONE_ABSENT, null],
        [PHONE_OTHER, createForeignChatOwnershipMarker(PHONE_OTHER)],
      ]),
    });
    expect(stage3.map((c) => c.phone)).toEqual([PHONE_OWN, PHONE_ABSENT]);
    expect(stage3).toHaveLength(2);
  });

  it('admin inalterado: vê linha sintetizada não resolvida com userId indefinido e readOnly=true', () => {
    const customers = [customerOf(PHONE_OTHER, 'admin-1', 'cust-admin', 'Cliente Admin')];
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers,
      orders: noOrders,
      isAdmin: true,
      currentUserId: admin.uid,
      isFilterActive: false,
      resolvedChatDocs: new Map(),
    });
    expect(list).toHaveLength(1);
    expect(list[0].userId).toBeUndefined();
    expect(list[0].readOnly).toBe(true);
  });
});
