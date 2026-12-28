import { describe, expect, it } from 'vitest';
import { mergeWhatsAppConversations } from '../../src/app/utils/whatsappConversationMerge';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';

/**
 * Fase 2 — filtro de dono (Todas / Minhas / De parceiros) no merge da
 * lista de conversas, compondo com os filtros existentes, e a anotação
 * `readOnly` que alimenta a label "Somente leitura" da lista.
 */

function chat(phone: string, userId?: string, customerId?: string): WhatsAppConversation {
  return {
    id: phone,
    phone,
    customerName: `Cliente ${phone}`,
    customerId,
    userId,
    lastMessageText: 'Oi',
    lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
    lastMessageSender: 'customer',
    unreadCount: 0,
  } as WhatsAppConversation;
}

const base = {
  customers: [] as Customer[],
  orders: [] as Order[],
  filterMode: 'all' as const,
  searchQuery: '',
  isFilterActive: false,
};

const adminView = { isAdmin: true, currentUserId: 'admin-1' };

describe('mergeWhatsAppConversations — filtro de dono e selo (admin)', () => {
  const conversations = [
    chat('5511111111111', 'admin-1'),
    chat('5522222222222', 'partner-a'),
    chat('5533333333333', undefined),
  ];

  it("ownerFilter 'all' (e omitido) mantém todas e anota readOnly", () => {
    const all = mergeWhatsAppConversations({ ...base, ...adminView, conversations, ownerFilter: 'all' });
    expect(all.map((c) => c.phone).sort()).toEqual(['5511111111111', '5522222222222', '5533333333333']);
    const byPhone = new Map(all.map((c) => [c.phone, c.readOnly]));
    expect(byPhone.get('5511111111111')).toBe(false);
    expect(byPhone.get('5522222222222')).toBe(true);
    expect(byPhone.get('5533333333333')).toBe(true); // sem dono → selada (fail closed)

    const omitted = mergeWhatsAppConversations({ ...base, ...adminView, conversations });
    expect(omitted).toHaveLength(3);
  });

  it("ownerFilter 'mine' mantém só as do admin", () => {
    const mine = mergeWhatsAppConversations({ ...base, ...adminView, conversations, ownerFilter: 'mine' });
    expect(mine.map((c) => c.phone)).toEqual(['5511111111111']);
  });

  it("ownerFilter 'partners' mantém as de parceiros e as sem dono", () => {
    const partners = mergeWhatsAppConversations({ ...base, ...adminView, conversations, ownerFilter: 'partners' });
    expect(partners.map((c) => c.phone).sort()).toEqual(['5522222222222', '5533333333333']);
  });

  it('compõe com filterMode e busca existentes (partners + unread)', () => {
    const unreadForeign = { ...chat('5522222222222', 'partner-a'), unreadCount: 3 };
    const readForeign = chat('5544444444444', 'partner-b');
    const list = mergeWhatsAppConversations({
      ...base,
      ...adminView,
      conversations: [unreadForeign, readForeign],
      ownerFilter: 'partners',
      filterMode: 'unread',
    });
    expect(list.map((c) => c.phone)).toEqual(['5522222222222']);
  });

  it('entrada sintetizada de cliente carrega o userId do cliente como dono', () => {
    const customer = {
      id: 'cust-9',
      name: 'Cliente Parceiro',
      phone: '(11) 98888-7777',
      createdAt: '2026-12-01T12:00:00.000Z',
      userId: 'partner-a',
    } as unknown as Customer;
    const partners = mergeWhatsAppConversations({
      ...base,
      ...adminView,
      conversations: [],
      customers: [customer],
      ownerFilter: 'partners',
    });
    expect(partners).toHaveLength(1);
    expect(partners[0].userId).toBe('partner-a');
    expect(partners[0].readOnly).toBe(true);

    const mine = mergeWhatsAppConversations({
      ...base,
      ...adminView,
      conversations: [],
      customers: [customer],
      ownerFilter: 'mine',
    });
    expect(mine).toHaveLength(0);
  });

  it('parceiro comum: readOnly sempre false e filtro partners não mostra nada', () => {
    const own = chat('5511111111111', 'partner-a', 'cust-1');
    const customer = {
      id: 'cust-1',
      name: 'Cliente',
      phone: '5511111111111',
      createdAt: '2026-12-01T12:00:00.000Z',
      userId: 'partner-a',
    } as unknown as Customer;
    const view = { isAdmin: false, currentUserId: 'partner-a' };
    const mine = mergeWhatsAppConversations({ ...base, ...view, conversations: [own], customers: [customer], ownerFilter: 'mine' });
    expect(mine).toHaveLength(1);
    expect(mine[0].readOnly).toBe(false);
    const partners = mergeWhatsAppConversations({ ...base, ...view, conversations: [own], customers: [customer], ownerFilter: 'partners' });
    expect(partners).toHaveLength(0);
  });
});
