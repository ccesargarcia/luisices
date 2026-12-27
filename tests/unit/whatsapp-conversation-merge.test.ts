import { describe, it, expect } from 'vitest';
import { mergeWhatsAppConversations } from '../../src/app/utils/whatsappConversationMerge';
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

  it('comportamento preservado: conversa válida de número cru diferente do cliente casa pelo normalizado', () => {
    // chat.phone cru '5511999998888' x cliente '(11) 99999-8888': o merge
    // enriquece a conversa existente em vez de criar entrada sintética.
    const list = runMerge(0, true, false);
    expect(list).toHaveLength(1);
    expect(list[0].phone).toBe('5511999998888');
    expect(list[0].orderCount).toBe(0);
  });
});
