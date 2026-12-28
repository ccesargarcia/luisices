import { describe, expect, it } from 'vitest';
import {
  buildWhatsAppConversationList,
  filterWhatsAppConversationsForDisplay,
  mergeWhatsAppConversations,
} from '../../src/app/utils/whatsappConversationMerge';
import {
  isWhatsAppConversationReadOnlyForViewer,
  resolveWhatsAppSelectedConversationReadOnly,
} from '../../src/app/utils/whatsappConversationAccess';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';

/**
 * Isolamento total das conversas do WhatsApp por parceiro (aceite de
 * produção 2026-12-28).
 *
 * Defeito provado em produção: um telefone que é cliente de DOIS
 * parceiros aparecia na lista do parceiro A (não-admin), abria e
 * deixava compor — e o envio morria no fim com 403 "Conversa fora do
 * parceiro ou sem vínculo confirmado.".
 *
 * Causa em duas camadas no front:
 * 1. `buildWhatsAppConversationList` não excluía, para não-admin, o
 *    documento registrado cujo `userId` pertence a outro parceiro
 *    (quando o telefone casava com um cliente do escopo do parceiro A).
 * 2. `isWhatsAppConversationReadOnlyForViewer` era no-op para não-admin
 *    mesmo quando o documento resolvido pertencia a outro parceiro.
 *
 * Estes testes cobrem a matriz obrigatória dono do documento × espectador
 * sobre construção (lista não-filtrada), apresentação (busca/filterMode/
 * ownerFilter) e decisão da conversa aberta.
 */

const PHONE = '5511975526876';
const noOrders = [] as Order[];

const partnerA = { uid: 'partner-a', isAdmin: false };
const admin = { uid: 'admin-1', isAdmin: true };

function customerOf(owner: string, id = 'cust-a', name = 'Cliente Compartilhado'): Customer {
  return {
    id,
    name,
    phone: '(11) 97552-6876',
    createdAt: '2026-12-01T12:00:00.000Z',
    userId: owner,
  } as unknown as Customer;
}

function chatDocOf(owner: string, extra: Partial<WhatsAppConversation> = {}): WhatsAppConversation {
  return {
    id: PHONE,
    phone: PHONE,
    customerName: 'Cliente Compartilhado',
    customerId: 'cust-b',
    userId: owner,
    lastMessageText: 'Mensagem do parceiro B',
    lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
    lastMessageSender: 'customer',
    unreadCount: 2,
    ...extra,
  } as WhatsAppConversation;
}

describe('isolamento total WhatsApp — matriz dono do documento × espectador (aceite 2026-12-28)', () => {
  it('doc de outro parceiro × parceiro comum → linha AUSENTE da lista construída (mesmo com cliente do parceiro A)', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-b')]]),
    });

    expect(list.find((c) => c.phone === PHONE)).toBeUndefined();
    expect(list).toHaveLength(0);
  });

  it('doc de outro parceiro na lista crua (conversations) × parceiro comum → linha AUSENTE e sem fantasma sintetizado', () => {
    const list = buildWhatsAppConversationList({
      conversations: [chatDocOf('partner-b')],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
    });

    expect(list.find((c) => c.phone === PHONE)).toBeUndefined();
    expect(list).toHaveLength(0);
  });

  it('doc de outro parceiro × admin → linha presente COM selo readOnly', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-b')]]),
    });

    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('partner-b');
    expect(item!.readOnly).toBe(true);
  });

  it('doc inexistente × dono do cliente → linha sintetizada presente, sem selo', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE, null]]),
    });

    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('partner-a');
    expect(item!.readOnly).toBe(false);

    const openReadOnly = resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
      chatDoc: null,
      customer: customerOf('partner-a'),
    });
    expect(openReadOnly).toBe(false);
  });

  it('doc do próprio × parceiro comum → presente, normal (sem selo)', () => {
    const ownDoc = chatDocOf('partner-a', { customerId: 'cust-a', lastMessageText: 'Minha conversa' });
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
      resolvedChatDocs: new Map([[PHONE, ownDoc]]),
    });

    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('partner-a');
    expect(item!.readOnly).toBe(false);

    const openReadOnly = resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
      chatDoc: ownDoc,
      customer: customerOf('partner-a'),
    });
    expect(openReadOnly).toBe(false);
  });

  it.each([
    { nome: 'busca por nome', filterMode: 'all' as const, searchQuery: 'Cliente', ownerFilter: 'all' as const },
    { nome: 'busca por telefone', filterMode: 'all' as const, searchQuery: '97552', ownerFilter: 'all' as const },
    { nome: 'ownerFilter=mine', filterMode: 'all' as const, searchQuery: '', ownerFilter: 'mine' as const },
    { nome: 'ownerFilter=partners', filterMode: 'all' as const, searchQuery: '', ownerFilter: 'partners' as const },
    { nome: 'filterMode=unread + busca', filterMode: 'unread' as const, searchQuery: 'Cliente', ownerFilter: 'all' as const },
  ])(
    'doc de outro × parceiro comum com filtro casando ($nome) → continua ausente (exclusão na construção)',
    ({ filterMode, searchQuery, ownerFilter }) => {
      const complete = buildWhatsAppConversationList({
        conversations: [],
        customers: [customerOf('partner-a')],
        orders: noOrders,
        isAdmin: false,
        currentUserId: 'partner-a',
        isFilterActive: false,
        resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-b')]]),
      });
      expect(complete).toHaveLength(0);

      const viaStage = filterWhatsAppConversationsForDisplay(complete, {
        filterMode,
        searchQuery,
        ownerFilter,
        viewer: partnerA,
      });
      expect(viaStage).toHaveLength(0);

      const viaMerge = mergeWhatsAppConversations({
        conversations: [],
        customers: [customerOf('partner-a')],
        orders: noOrders,
        filterMode,
        searchQuery,
        ownerFilter,
        isAdmin: false,
        currentUserId: 'partner-a',
        isFilterActive: false,
        resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-b')]]),
      });
      expect(viaMerge).toHaveLength(0);
    }
  );

  it('conversa aberta de outro × parceiro comum → bloqueada/readOnly (sem composer), mesmo com cliente do parceiro A', () => {
    const foreignDoc = chatDocOf('partner-b');

    expect(isWhatsAppConversationReadOnlyForViewer(partnerA, foreignDoc)).toBe(true);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
        chatDoc: foreignDoc,
        customer: customerOf('partner-a'),
      })
    ).toBe(true);
  });

  it('parceiro comum sem uid × doc com dono válido → bloqueada (fail closed)', () => {
    expect(isWhatsAppConversationReadOnlyForViewer({ uid: undefined, isAdmin: false }, chatDocOf('partner-b'))).toBe(true);
    expect(isWhatsAppConversationReadOnlyForViewer({ uid: null, isAdmin: false }, chatDocOf('partner-a'))).toBe(true);
  });

  it('tri-estado: telefone NÃO resolvido (fora do mapa) não exclui por palpite e mantém comportamento sem selo para parceiro', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      isAdmin: false,
      currentUserId: 'partner-a',
      isFilterActive: false,
      resolvedChatDocs: new Map<string, WhatsAppConversation | null>(),
    });

    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBeUndefined();
    expect(item!.readOnly).toBe(false);

    expect(
      resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
        chatDoc: undefined,
        customer: customerOf('partner-a'),
      })
    ).toBe(false);
  });

  it('regressão admin preservada: doc próprio livre, doc alheio selado', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, PHONE, {
        chatDoc: chatDocOf('admin-1'),
        customer: customerOf('partner-a'),
      })
    ).toBe(false);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, PHONE, {
        chatDoc: chatDocOf('partner-b'),
        customer: customerOf('admin-1'),
      })
    ).toBe(true);
  });

  describe('P2B Codex — conversa aberta com posse NÃO resolvida após erro de assinatura', () => {
    it('erro + callable rejeita/pendente → selo ativo (composer bloqueado) para o parceiro', () => {
      expect(
        resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
          chatDoc: undefined,
          customer: customerOf('partner-a'),
          ownershipUnresolvedAfterError: true,
        })
      ).toBe(true);
    });

    it('erro + callable "absent" → resolvido-ausente, sem selo (composer livre)', () => {
      expect(
        resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
          chatDoc: null,
          customer: customerOf('partner-a'),
          ownershipUnresolvedAfterError: false,
        })
      ).toBe(false);
    });

    it('erro + callable "own" (aguardando snapshot) → bloqueado; depois snapshot próprio entrega → selo cai', () => {
      // Enquanto o documento próprio não chega pela assinatura: bloqueado.
      expect(
        resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
          chatDoc: undefined,
          customer: customerOf('partner-a'),
          ownershipUnresolvedAfterError: true,
        })
      ).toBe(true);

      // Snapshot de sucesso entrega o documento próprio: bloqueio cai.
      expect(
        resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
          chatDoc: chatDocOf('partner-a', { customerId: 'cust-a' }),
          customer: customerOf('partner-a'),
          ownershipUnresolvedAfterError: false,
        })
      ).toBe(false);
    });

    it('admin nos mesmos caminhos: inalterado (indefinido já bloqueia, absent próprio livre, doc próprio livre)', () => {
      expect(
        resolveWhatsAppSelectedConversationReadOnly(admin, PHONE, {
          chatDoc: undefined,
          customer: customerOf('admin-1'),
          ownershipUnresolvedAfterError: true,
        })
      ).toBe(true);
      expect(
        resolveWhatsAppSelectedConversationReadOnly(admin, PHONE, {
          chatDoc: null,
          customer: customerOf('admin-1'),
          ownershipUnresolvedAfterError: false,
        })
      ).toBe(false);
      expect(
        resolveWhatsAppSelectedConversationReadOnly(admin, PHONE, {
          chatDoc: chatDocOf('admin-1', { customerId: 'cust-admin' }),
          customer: customerOf('admin-1'),
          ownershipUnresolvedAfterError: false,
        })
      ).toBe(false);
    });
  });
});
