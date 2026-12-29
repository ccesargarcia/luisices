import { describe, it, expect } from 'vitest';
import {
  isSyntheticWhatsAppConversationId,
  mergeWhatsAppConversations,
  SYNTHETIC_CONVERSATION_ID_PREFIX,
} from '../../src/app/utils/whatsappConversationMerge';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';

/**
 * Regressão do bloqueio 1: conversa sem telefone NÃO pode entrar no merge.
 * Antes da correção, `normalizePhoneForWhatsApp(chat.phone) || chat.phone`
 * devolvia undefined e o `map.set(undefined, ...)` colapsava todas as
 * conversas sem telefone numa única entrada morta (seleção é por telefone).
 * O contrato da tela identifica conversa e seleção pelo telefone: sem
 * telefone normalizável, a conversa fica fora da lista mesclada.
 */

const customer = {
  id: 'cust-1',
  name: 'Mariana Silva',
  phone: '(11) 99999-8888',
  createdAt: '2026-12-01T12:00:00.000Z',
} as unknown as Customer;

const validChat = {
  id: '5511999998888',
  phone: '5511999998888',
  customerName: 'Mariana Silva',
  customerId: 'cust-1',
  lastMessageText: 'Oi, tudo bem?',
  lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
  lastMessageSender: 'customer',
  unreadCount: 1,
} as unknown as WhatsAppConversation;

// Conversas vinculadas ao cliente (passam nos filtros de pertencimento de
// todas as células), mas SEM o campo de telefone no documento.
const phonelessChatA = {
  id: 'chat-sem-fone-a',
  phone: undefined,
  customerName: 'Mariana Silva',
  customerId: 'cust-1',
  lastMessageText: 'Mensagem A',
  lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
  lastMessageSender: 'customer',
  unreadCount: 2,
} as unknown as WhatsAppConversation;

const phonelessChatB = {
  id: 'chat-sem-fone-b',
  phone: null,
  customerName: 'Mariana Silva',
  customerId: 'cust-1',
  lastMessageText: 'Mensagem B',
  lastMessageTimestamp: '2026-12-12T10:00:00.000Z',
  lastMessageSender: 'customer',
  unreadCount: 3,
} as unknown as WhatsAppConversation;

const phonelessChats = [phonelessChatA, phonelessChatB];

function runMerge(
  phonelessCount: number,
  isAdmin: boolean,
  isFilterActive: boolean,
  extraChats: WhatsAppConversation[] = [],
) {
  return mergeWhatsAppConversations({
    conversations: [validChat, ...phonelessChats.slice(0, phonelessCount), ...extraChats],
    customers: [customer],
    orders: [] as Order[],
    filterMode: 'all',
    searchQuery: '',
    isAdmin,
    currentUserId: 'user-1',
    isFilterActive,
  });
}

describe('mergeWhatsAppConversations — conversa sem telefone fora do merge (bloqueio 1)', () => {
  const cells: Array<{ phoneless: number; isAdmin: boolean; isFilterActive: boolean }> = [];
  for (const phoneless of [0, 1, 2]) {
    for (const isAdmin of [true, false]) {
      for (const isFilterActive of [true, false]) {
        cells.push({ phoneless, isAdmin, isFilterActive });
      }
    }
  }

  it.each(cells)(
    'sem telefone=$phoneless admin=$isAdmin filtro=$isFilterActive: nenhuma chave vazia, nenhuma colisão, válida intacta',
    ({ phoneless, isAdmin, isFilterActive }) => {
      const list = runMerge(phoneless, isAdmin, isFilterActive);

      // Nenhuma entrada sem telefone (chave vazia/undefined) na lista.
      expect(list.every((c) => typeof c.phone === 'string' && c.phone !== '')).toBe(true);
      expect(list.some((c) => c.id === 'chat-sem-fone-a' || c.id === 'chat-sem-fone-b')).toBe(false);

      // A conversa com telefone permanece exatamente uma vez, com a chave crua.
      const valid = list.filter((c) => c.phone === '5511999998888');
      expect(valid).toHaveLength(1);
      expect(valid[0].customerName).toBe('Mariana Silva');
      expect(valid[0].customerId).toBe('cust-1');

      // Sem colisão: total = só a válida (o cliente tem conversa, nada sintético novo).
      expect(list).toHaveLength(1);
    },
  );

  it('conversa sem telefone do próprio usuário (self) também fica fora para não-admin', () => {
    const selfPhoneless = {
      ...phonelessChatA,
      customerId: undefined,
      userId: 'user-1',
    } as unknown as WhatsAppConversation;
    const list = runMerge(0, false, false, [selfPhoneless]);
    expect(list.some((c) => c.id === 'chat-sem-fone-a')).toBe(false);
    expect(list).toHaveLength(1);
  });

  it('telefone só com caracteres não numéricos (normalização vazia) também fica fora', () => {
    const digitless = {
      ...phonelessChatA,
      id: 'chat-fone-abc',
      phone: 'abc',
    } as unknown as WhatsAppConversation;
    const list = runMerge(0, true, false, [digitless]);
    expect(list.some((c) => c.id === 'chat-fone-abc')).toBe(false);
    expect(list).toHaveLength(1);
  });

  it('busca não quebra com customerName/lastMessageText não-string persistidos (bloqueio 4)', () => {
    const weirdChat = {
      ...validChat,
      id: '5511966665555',
      phone: '5511966665555',
      customerName: 42,
      lastMessageText: { texto: 'Oi' },
    } as unknown as WhatsAppConversation;
    const base = {
      customers: [customer],
      orders: [] as Order[],
      filterMode: 'all' as const,
      isAdmin: true,
      currentUserId: 'user-1',
      isFilterActive: false,
    };
    // Com busca ativa, o filtro exercita toLowerCase/includes sobre os
    // campos: não pode lançar, e a conversa válida continua achável.
    const byName = mergeWhatsAppConversations({
      ...base,
      conversations: [validChat, weirdChat],
      searchQuery: 'mariana',
    });
    expect(byName.map((c) => c.phone)).toEqual(['5511999998888']);
    const noMatch = mergeWhatsAppConversations({
      ...base,
      conversations: [validChat, weirdChat],
      searchQuery: 'zzz',
    });
    expect(noMatch).toHaveLength(0);
  });

  it('vínculo gravado na conversa MANDA sobre o match por telefone (identidade e pedidos são do cliente vinculado)', () => {
    // Mesmo telefone cadastrado como cliente de dois parceiros: a conversa
    // está vinculada ao cliente A, mas a lista também tem o cliente B com o
    // mesmo telefone (por último — na regra antiga, o último match vencia e
    // a identidade da conversa virava a do parceiro errado).
    const recordedChat = {
      id: '5511975526876',
      phone: '5511975526876',
      customerName: 'Nome Gravado Na Conversa',
      customerId: 'cust-a',
      lastMessageText: 'Oi',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = {
      id: 'cust-a',
      name: 'Cliente Da Amanda',
      phone: '(11) 97552-6876',
      createdAt: '2026-12-01T12:00:00.000Z',
    } as unknown as Customer;
    const custB = {
      id: 'cust-b',
      name: 'Cliente Do Caio',
      phone: '(11) 97552-6876',
      createdAt: '2026-12-01T12:00:00.000Z',
    } as unknown as Customer;
    const orderA = {
      customerId: 'cust-a',
      customerPhone: '5511888887777',
      productName: 'Produto A',
      quantity: 2,
    } as unknown as Order;
    const orderB = {
      customerId: 'cust-b',
      customerPhone: '5511777776666',
      productName: 'Produto B',
      quantity: 1,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [recordedChat],
      customers: [custA, custB],
      orders: [orderA, orderB],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'user-1',
      isFilterActive: false,
    });

    const item = list.find((c) => c.phone === '5511975526876');
    expect(item).toBeDefined();
    expect(item!.customerId).toBe('cust-a');
    expect(item!.customerName).toBe('Nome Gravado Na Conversa');
    // Pedidos contados são os do cliente vinculado (ou do telefone da conversa).
    expect(item!.orderCount).toBe(1);
    expect(item!.lastOrderSummary).toContain('Produto A');
  });

  it('conversa SEM vínculo gravado continua adotando o cliente casado por telefone', () => {
    const unlinkedChat = {
      id: '5511999998888',
      phone: '5511999998888',
      customerName: '5511999998888',
      customerId: undefined,
      lastMessageText: 'Oi',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const list = mergeWhatsAppConversations({
      conversations: [unlinkedChat],
      customers: [customer],
      orders: [] as Order[],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'user-1',
      isFilterActive: false,
    });
    const item = list.find((c) => c.phone === '5511999998888');
    expect(item).toBeDefined();
    expect(item!.customerId).toBe('cust-1');
    expect(item!.customerName).toBe('Mariana Silva');
  });

  it('comportamento preservado: conversa válida de número cru diferente do cliente casa pelo normalizado', () => {
    // chat.phone cru '5511999998888' x cliente '(11) 99999-8888': o merge
    // enriquece a conversa existente em vez de criar entrada sintética.
    const list = runMerge(0, true, false);
    expect(list).toHaveLength(1);
    expect(list[0].phone).toBe('5511999998888');
    expect(list[0].orderCount).toBe(0);
  });

  it('P2 rodada 7: fio composto SEM customerId com colisão não herda pedidos de outro cliente do mesmo telefone (nem sem customerId)', () => {
    const PHONE = '5511975526876';
    const chatA = {
      id: PHONE,
      phone: PHONE,
      userId: 'partner-a',
      customerName: 'Cliente A',
      customerId: 'cust-a',
      lastMessageText: 'Oi A',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const chatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Cliente B',
      customerId: undefined,
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = {
      id: 'cust-a',
      userId: 'partner-a',
      name: 'Cliente A',
      phone: PHONE,
    } as unknown as Customer;
    const custB = {
      id: 'cust-b',
      userId: 'partner-b',
      name: 'Cliente B',
      phone: PHONE,
    } as unknown as Customer;
    const orderA = {
      customerId: 'cust-a',
      customerPhone: PHONE,
      productName: 'Produto Secreto A',
      quantity: 3,
    } as unknown as Order;
    const orderWithoutCustomerId = {
      customerId: undefined,
      customerPhone: PHONE,
      productName: 'Pedido Sem Vínculo',
      quantity: 1,
    } as unknown as Order;

    const all = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [orderA, orderWithoutCustomerId],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    const entryB = all.find((c) => c.id === `${PHONE}__partner-b`);
    expect(entryB).toBeDefined();
    expect(entryB!.orderCount || 0).toBe(0);
    expect(entryB!.lastOrderSummary).toBeUndefined();

    const withOrders = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [orderA, orderWithoutCustomerId],
      filterMode: 'with_orders',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    expect(withOrders.some((c) => c.id === `${PHONE}__partner-b`)).toBe(false);
    expect(withOrders.some((c) => c.id === PHONE)).toBe(true);
  });

  it('P2 rodada 7: fio composto SEM customerId com pedidos de A e B conta só o de B; fio único sem colisão segue casando por telefone', () => {
    const PHONE = '5511975526876';
    const chatA = {
      id: PHONE,
      phone: PHONE,
      userId: 'partner-a',
      customerName: 'Cliente A',
      customerId: 'cust-a',
      lastMessageText: 'Oi A',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const chatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Cliente B',
      customerId: undefined,
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = { id: 'cust-a', userId: 'partner-a', name: 'Cliente A', phone: PHONE } as unknown as Customer;
    const custB = { id: 'cust-b', userId: 'partner-b', name: 'Cliente B', phone: PHONE } as unknown as Customer;
    const orderA = { customerId: 'cust-a', customerPhone: PHONE, productName: 'Produto A', quantity: 2 } as unknown as Order;
    const orderB = { customerId: 'cust-b', customerPhone: PHONE, productName: 'Produto B', quantity: 5 } as unknown as Order;

    const collided = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [orderA, orderB],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    const entryB = collided.find((c) => c.id === `${PHONE}__partner-b`);
    expect(entryB!.orderCount).toBe(1);
    expect(entryB!.lastOrderSummary).toBe('Produto B (5 un)');

    // Fio único sem colisão: pedido casado só por telefone continua entrando.
    const singleChat = {
      id: '5511999998888',
      phone: '5511999998888',
      customerName: '5511999998888',
      customerId: undefined,
      lastMessageText: 'Oi',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const phoneOnlyOrder = {
      customerId: undefined,
      customerPhone: '(11) 99999-8888',
      productName: 'Produto Único',
      quantity: 1,
    } as unknown as Order;
    const single = mergeWhatsAppConversations({
      conversations: [singleChat],
      customers: [customer],
      orders: [phoneOnlyOrder],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    expect(single[0].orderCount).toBe(1);
    expect(single[0].lastOrderSummary).toBe('Produto Único (1 un)');
  });

  it('P2 rodada 8 (micro): colisão sem userId em um dos lados não atribui identidade nem pedidos ao fio de outro parceiro', () => {
    const PHONE = '5511975526876';
    const chatA = {
      id: PHONE,
      phone: PHONE,
      userId: 'partner-a',
      customerName: 'Cliente A',
      customerId: 'cust-a',
      lastMessageText: 'Oi A',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const chatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Nome Original B',
      customerId: undefined,
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    // Cliente A legado sem userId definido, vindo ANTES de B no array.
    const legacyCustA = {
      id: 'cust-a-legacy',
      userId: undefined,
      name: 'Cliente A Legado',
      phone: PHONE,
    } as unknown as Customer;
    const custB = {
      id: 'cust-b',
      userId: 'partner-b',
      name: 'Cliente B Real',
      phone: PHONE,
    } as unknown as Customer;
    const orderA = {
      customerId: 'cust-a-legacy',
      customerPhone: PHONE,
      productName: 'Produto A Legado',
      quantity: 2,
    } as unknown as Order;
    const orderB = {
      customerId: 'cust-b',
      customerPhone: PHONE,
      productName: 'Produto B Real',
      quantity: 4,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [legacyCustA, custB],
      orders: [orderA, orderB],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });

    const entryB = list.find((c) => c.id === `${PHONE}__partner-b`);
    expect(entryB).toBeDefined();
    expect(entryB!.customerId).toBe('cust-b');
    expect(entryB!.customerName).toBe('Cliente B Real');
    expect(entryB!.orderCount).toBe(1);
    expect(entryB!.lastOrderSummary).toBe('Produto B Real (4 un)');
  });

  it('P2 rodada 8 (correção 10): em colisão, pedido só-por-telefone com userId casado conta no fio do dono (ambos ramos)', () => {
    const PHONE = '5511975526876';
    const chatA = {
      id: PHONE,
      phone: PHONE,
      userId: 'partner-a',
      customerName: 'Cliente A',
      customerId: 'cust-a',
      lastMessageText: 'Oi A',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const chatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Cliente B',
      customerId: undefined,
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = { id: 'cust-a', userId: 'partner-a', name: 'Cliente A', phone: PHONE } as unknown as Customer;
    const custB = { id: 'cust-b', userId: 'partner-b', name: 'Cliente B', phone: PHONE } as unknown as Customer;

    const phoneOnlyOrderA = {
      customerId: undefined,
      userId: 'partner-a',
      customerPhone: PHONE,
      productName: 'Pedido Tel A',
      quantity: 2,
    } as unknown as Order;
    const phoneOnlyOrderB = {
      customerId: undefined,
      userId: 'partner-b',
      customerPhone: PHONE,
      productName: 'Pedido Tel B',
      quantity: 3,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [phoneOnlyOrderA, phoneOnlyOrderB],
      filterMode: 'with_orders',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });

    const entryA = list.find((c) => c.id === PHONE);
    const entryB = list.find((c) => c.id === `${PHONE}__partner-b`);
    expect(entryA).toBeDefined();
    expect(entryA!.orderCount).toBe(1);
    expect(entryA!.lastOrderSummary).toBe('Pedido Tel A (2 un)');
    expect(entryB).toBeDefined();
    expect(entryB!.orderCount).toBe(1);
    expect(entryB!.lastOrderSummary).toBe('Pedido Tel B (3 un)');
  });

  it('P2 rodada 8 (correção 10): em colisão, pedido só-por-telefone sem userId não conta em nenhum fio; pedido com customerId de outro cliente não entra mesmo com userId casado', () => {
    const PHONE = '5511975526876';
    const chatA = {
      id: PHONE,
      phone: PHONE,
      userId: 'partner-a',
      customerName: 'Cliente A',
      customerId: 'cust-a',
      lastMessageText: 'Oi A',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const chatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Cliente B',
      customerId: undefined,
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = { id: 'cust-a', userId: 'partner-a', name: 'Cliente A', phone: PHONE } as unknown as Customer;
    const custB = { id: 'cust-b', userId: 'partner-b', name: 'Cliente B', phone: PHONE } as unknown as Customer;

    const ownerlessPhoneOrder = {
      customerId: undefined,
      userId: undefined,
      customerPhone: PHONE,
      productName: 'Sem Dono',
      quantity: 1,
    } as unknown as Order;
    const otherCustomerSameOwnerA = {
      customerId: 'cust-a-other',
      userId: 'partner-a',
      customerPhone: PHONE,
      productName: 'Outro Cliente de A',
      quantity: 4,
    } as unknown as Order;
    const otherCustomerSameOwnerB = {
      customerId: 'cust-b-other',
      userId: 'partner-b',
      customerPhone: PHONE,
      productName: 'Outro Cliente de B',
      quantity: 5,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [ownerlessPhoneOrder, otherCustomerSameOwnerA, otherCustomerSameOwnerB],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });

    const entryA = list.find((c) => c.id === PHONE);
    const entryB = list.find((c) => c.id === `${PHONE}__partner-b`);
    expect(entryA!.orderCount || 0).toBe(0);
    expect(entryA!.lastOrderSummary).toBeUndefined();
    expect(entryB!.orderCount || 0).toBe(0);
    expect(entryB!.lastOrderSummary).toBeUndefined();
  });

  it('P2 rodada 8 (correção 11): em colisão no ramo sem customerId gravado, vínculo explícito não entra se o pedido contradisser o dono do fio', () => {
    const PHONE = '5511975526876';
    const chatA = {
      id: PHONE,
      phone: PHONE,
      userId: 'partner-a',
      customerName: 'Cliente A',
      customerId: undefined,
      lastMessageText: 'Oi A',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const chatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Cliente B',
      customerId: 'cust-b',
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = { id: 'cust-a', userId: 'partner-a', name: 'Cliente A', phone: PHONE } as unknown as Customer;
    const custB = { id: 'cust-b', userId: 'partner-b', name: 'Cliente B', phone: PHONE } as unknown as Customer;

    const conflictingOwnerOrder = {
      customerId: 'cust-a',
      userId: 'partner-b',
      customerPhone: PHONE,
      productName: 'Dono Contraditório',
      quantity: 1,
    } as unknown as Order;
    const ownerlessExplicitOrder = {
      customerId: 'cust-a',
      userId: undefined,
      customerPhone: PHONE,
      productName: 'Vínculo Sem Dono',
      quantity: 2,
    } as unknown as Order;
    const matchingOwnerExplicitOrder = {
      customerId: 'cust-a',
      userId: 'partner-a',
      customerPhone: PHONE,
      productName: 'Vínculo Dono Certo',
      quantity: 3,
    } as unknown as Order;

    const onlyConflict = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [conflictingOwnerOrder],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    const entryConflict = onlyConflict.find((c) => c.id === PHONE);
    expect(entryConflict!.orderCount || 0).toBe(0);
    expect(entryConflict!.lastOrderSummary).toBeUndefined();

    const validTwo = mergeWhatsAppConversations({
      conversations: [chatA, chatB],
      customers: [custA, custB],
      orders: [conflictingOwnerOrder, ownerlessExplicitOrder, matchingOwnerExplicitOrder],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    const entryValid = validTwo.find((c) => c.id === PHONE);
    expect(entryValid!.orderCount).toBe(2);
    expect(entryValid!.lastOrderSummary).toBe('Vínculo Sem Dono (2 un)');
  });

  it('N1 rodada 9: só composto de B carregado (janela limit(100)) + cliente de A com donos conhecidos e diferentes não atribui A ao fio de B', () => {
    const PHONE = '5511975526876';
    const onlyChatB = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerName: 'Conversa B',
      customerId: undefined,
      lastMessageText: 'Oi B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
    const custA = {
      id: 'cust-a',
      userId: 'partner-a',
      name: 'Cliente A',
      phone: PHONE,
    } as unknown as Customer;
    const custB = {
      id: 'cust-b',
      userId: 'partner-b',
      name: 'Cliente B',
      phone: PHONE,
    } as unknown as Customer;
    const orderA = {
      customerId: 'cust-a',
      userId: 'partner-a',
      customerPhone: PHONE,
      productName: 'Produto A',
      quantity: 2,
    } as unknown as Order;
    const orderB = {
      customerId: 'cust-b',
      userId: 'partner-b',
      customerPhone: PHONE,
      productName: 'Produto B',
      quantity: 3,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [onlyChatB],
      customers: [custA, custB],
      orders: [orderA, orderB],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });

    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(`${PHONE}__partner-b`);
    expect(list[0].customerId).toBe('cust-b');
    expect(list[0].customerName).toBe('Cliente B');
    expect(list[0].orderCount).toBe(1);
    expect(list[0].lastOrderSummary).toBe('Produto B (3 un)');

    // Sem custB na lista: o fio de B NÃO recebe identidade nem pedido de A.
    const listOnlyCustA = mergeWhatsAppConversations({
      conversations: [onlyChatB],
      customers: [custA],
      orders: [orderA],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    expect(listOnlyCustA).toHaveLength(1);
    expect(listOnlyCustA[0].customerId).toBeUndefined();
    expect(listOnlyCustA[0].customerName).toBe('Conversa B');
    expect(listOnlyCustA[0].orderCount || 0).toBe(0);
    expect(listOnlyCustA[0].lastOrderSummary).toBeUndefined();
  });

  it('N2 rodada 9: dois clientes no mesmo telefone sem documento no escopo geram duas linhas sintetizadas distintas com donos e selos corretos', () => {
    const PHONE = '5511975526876';
    const custA = {
      id: 'cust-a',
      userId: 'partner-a',
      name: 'Cliente A',
      phone: PHONE,
      createdAt: '2026-12-01T10:00:00.000Z',
    } as unknown as Customer;
    const custB = {
      id: 'cust-b',
      userId: 'partner-b',
      name: 'Cliente B',
      phone: PHONE,
      createdAt: '2026-12-02T10:00:00.000Z',
    } as unknown as Customer;
    const orderA = {
      customerId: 'cust-a',
      userId: 'partner-a',
      customerPhone: PHONE,
      productName: 'Produto A',
      quantity: 2,
    } as unknown as Order;
    const orderB = {
      customerId: 'cust-b',
      userId: 'partner-b',
      customerPhone: PHONE,
      productName: 'Produto B',
      quantity: 5,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [],
      customers: [custA, custB],
      orders: [orderA, orderB],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'partner-a',
      isFilterActive: false,
    });

    expect(list).toHaveLength(2);
    const rowA = list.find((c) => c.customerId === 'cust-a');
    const rowB = list.find((c) => c.customerId === 'cust-b');
    expect(rowA).toBeDefined();
    expect(rowB).toBeDefined();
    expect(rowA!.id).not.toBe(rowB!.id);
    // Correção 13: IDs sintetizados vivem no namespace `synth:`, nunca no formato real <phone> ou <phone>__<uid>.
    expect(rowA!.id.startsWith(SYNTHETIC_CONVERSATION_ID_PREFIX)).toBe(true);
    expect(rowB!.id.startsWith(SYNTHETIC_CONVERSATION_ID_PREFIX)).toBe(true);
    expect(isSyntheticWhatsAppConversationId(rowA!.id)).toBe(true);
    expect(isSyntheticWhatsAppConversationId(rowB!.id)).toBe(true);
    expect(rowA!.id).not.toContain('__');
    expect(rowB!.id).not.toContain('__');
    expect(rowA!.id).not.toBe(PHONE);
    expect(rowB!.id).not.toBe(PHONE);
    expect(rowA!.userId).toBe('partner-a');
    expect(rowB!.userId).toBe('partner-b');
    // viewer = partner-a (admin): linha própria editável, linha de partner-b somente-leitura.
    expect(rowA!.readOnly).toBe(false);
    expect(rowB!.readOnly).toBe(true);
    expect(rowA!.orderCount).toBe(1);
    expect(rowA!.lastOrderSummary).toBe('Produto A (2 un)');
    expect(rowB!.orderCount).toBe(1);
    expect(rowB!.lastOrderSummary).toBe('Produto B (5 un)');
  });

  it('correção 13: cliente único sintetizando usa namespace synth: (fora de <phone> e <phone>__<uid>) mantendo dados visíveis', () => {
    const PHONE = '5511975526876';
    const cust = {
      id: 'cust-only',
      userId: 'partner-a',
      name: 'Cliente Único',
      phone: PHONE,
      createdAt: '2026-12-01T10:00:00.000Z',
    } as unknown as Customer;
    const ord = {
      customerId: 'cust-only',
      userId: 'partner-a',
      customerPhone: PHONE,
      productName: 'Bolo',
      quantity: 1,
    } as unknown as Order;

    const list = mergeWhatsAppConversations({
      conversations: [],
      customers: [cust],
      orders: [ord],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'partner-a',
      isFilterActive: false,
    });

    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(`${SYNTHETIC_CONVERSATION_ID_PREFIX}${PHONE}:cust-only`);
    expect(isSyntheticWhatsAppConversationId(list[0].id)).toBe(true);
    expect(isSyntheticWhatsAppConversationId(PHONE)).toBe(false);
    expect(isSyntheticWhatsAppConversationId(`${PHONE}__partner-a`)).toBe(false);
    expect(list[0].phone).toBe(PHONE);
    expect(list[0].customerId).toBe('cust-only');
    expect(list[0].customerName).toBe('Cliente Único');
    expect(list[0].userId).toBe('partner-a');
    expect(list[0].orderCount).toBe(1);
    expect(list[0].lastOrderSummary).toBe('Bolo (1 un)');
  });

  it('correção 13: documento composto real carregado nunca é sobrescrito por síntese do mesmo telefone/dono', () => {
    const PHONE = '5511975526876';
    const realComposite = {
      id: `${PHONE}__partner-b`,
      phone: PHONE,
      userId: 'partner-b',
      customerId: 'cust-b',
      customerName: 'Real B',
      lastMessageText: 'Mensagem real B',
      lastMessageTimestamp: '2026-12-11T10:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 2,
    } as unknown as WhatsAppConversation;
    const custA = {
      id: 'cust-a',
      userId: 'partner-a',
      name: 'Cliente A',
      phone: PHONE,
      createdAt: '2026-12-01T10:00:00.000Z',
    } as unknown as Customer;
    const custB = {
      id: 'cust-b',
      userId: 'partner-b',
      name: 'Cliente B',
      phone: PHONE,
      createdAt: '2026-12-02T10:00:00.000Z',
    } as unknown as Customer;

    const list = mergeWhatsAppConversations({
      conversations: [realComposite],
      customers: [custA, custB],
      orders: [],
      filterMode: 'all',
      searchQuery: '',
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });

    const realRow = list.find((c) => c.id === `${PHONE}__partner-b`);
    expect(realRow).toBeDefined();
    expect(realRow!.lastMessageText).toBe('Mensagem real B');
    expect(realRow!.unreadCount).toBe(2);
    expect(realRow!.userId).toBe('partner-b');
    expect(realRow!.customerId).toBe('cust-b');
    expect(isSyntheticWhatsAppConversationId(realRow!.id)).toBe(false);
  });
});
