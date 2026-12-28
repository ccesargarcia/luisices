import { describe, expect, it } from 'vitest';
import {
  buildWhatsAppConversationList,
  mergeWhatsAppConversations,
} from '../../src/app/utils/whatsappConversationMerge';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';

/**
 * Achado P2 do Codex no PR de release #447 (sobre o código do #440):
 * "Resolve chat ownership before labeling synthesized rows".
 *
 * A assinatura da lista (`subscribeConversations`) tem `limit(100)`:
 * uma conversa EXISTENTE fora dos 100 mais recentes não chega em
 * `conversations`. No loop de clientes, o merge não achava o telefone
 * no mapa e SINTETIZAVA a linha com o dono do CADASTRO DO CLIENTE
 * (`userId: cust.userId`) — tratando ausência na consulta com teto
 * como ausência do documento. Com o telefone compartilhado (cliente
 * do admin × conversa de parceiro, ou o inverso), a sidebar rotulava
 * a conversa pelo dono errado: parceiro aparecia em "Minhas" sem o
 * selo (enquanto abrir a conversa selava certo, pela fonte dedicada),
 * e conversa do admin sumia em "De parceiros".
 *
 * Correção: a página resolve os documentos faltantes pela fonte
 * dedicada (`subscribeConversation`, o padrão do #444) e injeta o
 * resultado tri-estado no merge via `resolvedChatDocs` (telefone
 * normalizado → documento | null resolvido-ausente; telefone fora do
 * mapa = NÃO resolvido):
 * - documento existe → a linha nasce do DOCUMENTO (dono gravado nela);
 * - documento resolvido como inexistente → sintetizada do cliente,
 *   como sempre (conversa realmente nova);
 * - não resolvido → fail-safe: a linha NÃO presume dono (nunca
 *   "Minhas" do espectador; para o admin, selo ligado), espelhando o
 *   fail closed do selo.
 * Sem `resolvedChatDocs` (chamador que não resolve), o comportamento
 * legado fica intacto.
 */

const PHONE = '5511975526876';

function customerOf(owner: string, id = 'cust-1'): Customer {
  return {
    id,
    name: 'Cliente Compartilhado',
    phone: '(11) 97552-6876',
    createdAt: '2026-12-01T12:00:00.000Z',
    userId: owner,
  } as unknown as Customer;
}

function chatDocOf(owner: string, customerId?: string): WhatsAppConversation {
  return {
    id: PHONE,
    phone: PHONE,
    customerName: 'Nome Gravado Na Conversa',
    customerId,
    userId: owner,
    lastMessageText: 'Oi',
    lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
    lastMessageSender: 'customer',
    unreadCount: 1,
  } as WhatsAppConversation;
}

const adminView = { isAdmin: true, currentUserId: 'admin-1', isFilterActive: false };
const noOrders = [] as Order[];

describe('merge — dono da linha sintetizada resolve pelo DOCUMENTO (P2 do #447)', () => {
  it('direção 1: conversa de PARCEIRO fora do limit(100), cliente do ADMIN → linha do documento, selada, fora de Minhas', () => {
    // A conversa existe (doc de parceiro) mas NÃO está em `conversations`
    // (caiu fora dos 100). O cliente com o mesmo telefone é do admin.
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-a')]]),
    });

    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    // Dono é o gravado no documento da conversa, não o do cadastro.
    expect(item!.userId).toBe('partner-a');
    expect(item!.readOnly).toBe(true);
    // É a conversa real (texto/timestamp do documento), não a sintetizada.
    expect(item!.lastMessageText).toBe('Oi');
    expect(item!.unreadCount).toBe(1);

    const mine = mergeWhatsAppConversations({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      ...adminView,
      ownerFilter: 'mine',
      resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-a')]]),
    });
    expect(mine).toHaveLength(0);

    const partners = mergeWhatsAppConversations({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      ...adminView,
      ownerFilter: 'partners',
      resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-a')]]),
    });
    expect(partners.map((c) => c.phone)).toEqual([PHONE]);
  });

  it('direção 2: conversa do ADMIN fora do limit(100), cliente de PARCEIRO → linha do documento, sem selo, em Minhas', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map([[PHONE, chatDocOf('admin-1')]]),
    });

    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('admin-1');
    expect(item!.readOnly).toBe(false);

    const mine = mergeWhatsAppConversations({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      ...adminView,
      ownerFilter: 'mine',
      resolvedChatDocs: new Map([[PHONE, chatDocOf('admin-1')]]),
    });
    expect(mine.map((c) => c.phone)).toEqual([PHONE]);

    const partners = mergeWhatsAppConversations({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      ...adminView,
      ownerFilter: 'partners',
      resolvedChatDocs: new Map([[PHONE, chatDocOf('admin-1')]]),
    });
    expect(partners).toHaveLength(0);
  });

  it('documento resolvido como INEXISTENTE → sintetizada do cliente, como sempre (conversa realmente nova)', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map([[PHONE, null]]),
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('partner-a');
    expect(item!.readOnly).toBe(true);
    expect(item!.lastMessageText).toBe('');
  });

  it('NÃO resolvido (mapa presente, telefone ausente) → fail-safe: dono não presumido, selada, fora de Minhas — mesmo com cliente do admin', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map<string, WhatsAppConversation | null>(),
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    // Identidade de exibição continua a do cliente; o DONO não é presumido.
    expect(item!.customerId).toBe('cust-1');
    expect(item!.userId ?? null).toBeNull();
    expect(item!.readOnly).toBe(true);

    const mine = mergeWhatsAppConversations({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      filterMode: 'all',
      searchQuery: '',
      ...adminView,
      ownerFilter: 'mine',
      resolvedChatDocs: new Map<string, WhatsAppConversation | null>(),
    });
    expect(mine).toHaveLength(0);
  });

  it('documento resolvido NÃO sobrescreve a conversa presente na lista (caminho normal intacto)', () => {
    const listed = { ...chatDocOf('partner-a'), lastMessageText: 'Da lista', unreadCount: 5 };
    const resolved = { ...chatDocOf('admin-1'), lastMessageText: 'Do documento' };
    const list = buildWhatsAppConversationList({
      conversations: [listed],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map([[PHONE, resolved]]),
    });
    const items = list.filter((c) => c.phone === PHONE);
    expect(items).toHaveLength(1);
    expect(items[0].lastMessageText).toBe('Da lista');
    expect(items[0].userId).toBe('partner-a');
    expect(items[0].readOnly).toBe(true);
  });

  it('documento resolvido respeita o escopo (filtro de tenant ativo): conversa fora do escopo não entra nem vira sintetizada', () => {
    // Filtro de tenant ativo e a conversa resolvida NÃO pertence ao
    // recorte (customerId/telefone fora das coleções permitidas — aqui o
    // cliente casado nem está na base carregada): nenhuma linha nasce.
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [],
      orders: noOrders,
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: true,
      resolvedChatDocs: new Map([[PHONE, chatDocOf('partner-a')]]),
    });
    expect(list.find((c) => c.phone === PHONE)).toBeUndefined();
  });

  it('anti-fantasma com cliente na base: documento resolvido FORA do escopo (filtro de tenant) não nasce nem vira sintetizada', () => {
    // Fortalecimento da célula anti-fantasma (`resolvedExistingPhones`):
    // o teste de escopo acima usa `customers: []` — sem cliente na
    // base, o loop de clientes nunca alcança o ramo que impede a
    // sintetizada. Aqui o cliente ESTÁ na base (o telefone é dele),
    // mas o documento resolvido é de OUTRO recorte: o `customerId`
    // gravado é de um cliente fora do recorte e o telefone gravado
    // no documento não pertence a nenhuma coleção permitida — o
    // `considerChat` exclui o documento. Sem o ramo anti-fantasma, o
    // loop sintetizaria uma linha para o telefone do cliente a
    // partir de uma conversa que existe e é de outro recorte.
    const foreignDoc = { ...chatDocOf('partner-a', 'cust-fora-do-recorte'), phone: '5511900000000' };
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: true,
      resolvedChatDocs: new Map([[PHONE, foreignDoc]]),
    });
    expect(list.find((c) => c.phone === PHONE)).toBeUndefined();
    expect(list.find((c) => c.phone === '5511900000000')).toBeUndefined();
    expect(list).toHaveLength(0);
  });

  it('anti-fantasma com cliente na base: documento resolvido sem telefone normalizável não vira sintetizada', () => {
    // O documento existe (a fonte dedicada o resolveu pelo ID), mas
    // o campo `phone` persistido está vazio — pelo contrato do
    // merge, documento sem telefone normalizável NÃO entra
    // (`considerChat` o exclui na primeira guarda). Com o cliente
    // na base, só o ramo anti-fantasma impede a linha-fantasma
    // sintetizada pelo cadastro para uma conversa que existe.
    const brokenDoc = { ...chatDocOf('partner-a'), phone: '' } as WhatsAppConversation;
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map([[PHONE, brokenDoc]]),
    });
    expect(list.find((c) => c.phone === PHONE)).toBeUndefined();
    expect(list).toHaveLength(0);
  });

  it('sem resolvedChatDocs (chamador que não resolve): comportamento legado da sintetizada preservado', () => {
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('partner-a')],
      orders: noOrders,
      ...adminView,
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId).toBe('partner-a');
    expect(item!.readOnly).toBe(true);
  });

  it('consistência lista × conversa aberta: dono resolvido no merge é o mesmo que a fonte dedicada entrega ao selo', () => {
    // A conversa aberta decide pelo documento (resolveWhatsAppSelected-
    // ConversationReadOnly sobre o chatDoc). A lista, com o documento
    // injetado, precisa anotar a MESMA decisão para o mesmo telefone.
    const doc = chatDocOf('partner-a');
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('admin-1')],
      orders: noOrders,
      ...adminView,
      resolvedChatDocs: new Map([[PHONE, doc]]),
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item!.readOnly).toBe(true);
    expect(item!.userId).toBe(doc.userId);
  });
});
