import { describe, expect, it } from 'vitest';
import {
  isWhatsAppConversationReadOnlyForViewer,
  matchesWhatsAppOwnerFilter,
  resolveWhatsAppSelectedConversationReadOnly,
} from '../../src/app/utils/whatsappConversationAccess';
import {
  buildWhatsAppConversationList,
  filterWhatsAppConversationsForDisplay,
  mergeWhatsAppConversations,
} from '../../src/app/utils/whatsappConversationMerge';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';

/**
 * Fase 2 — selo de somente-leitura do admin em conversa de outro parceiro.
 * Regra: conversa é "de outro parceiro" para o espectador quando o dono
 * registrado da conversa (userId) !== uid do logado. O selo só se aplica
 * ao ADMIN (parceiro comum nem vê conversa alheia → no-op). Dono
 * ausente/inválido no dado persistido → selo LIGADO (fail closed).
 */

const admin = { uid: 'admin-1', isAdmin: true };
const partner = { uid: 'partner-a', isAdmin: false };

describe('isWhatsAppConversationReadOnlyForViewer', () => {
  it('admin na própria conversa: sem selo', () => {
    expect(isWhatsAppConversationReadOnlyForViewer(admin, { userId: 'admin-1' })).toBe(false);
  });

  it('admin em conversa de outro parceiro: selo ligado', () => {
    expect(isWhatsAppConversationReadOnlyForViewer(admin, { userId: 'partner-a' })).toBe(true);
  });

  it.each([undefined, null, '', 123, true, {}, []])(
    'admin com dono ausente/inválido (%s): selo ligado (fail closed)',
    (userId) => {
      expect(isWhatsAppConversationReadOnlyForViewer(admin, { userId })).toBe(true);
    }
  );

  it('admin sem conversa (null/undefined): selo ligado (fail closed)', () => {
    expect(isWhatsAppConversationReadOnlyForViewer(admin, null)).toBe(true);
    expect(isWhatsAppConversationReadOnlyForViewer(admin, undefined)).toBe(true);
  });

  it('admin sem uid: selo ligado (fail closed)', () => {
    expect(isWhatsAppConversationReadOnlyForViewer({ uid: undefined, isAdmin: true }, { userId: 'admin-1' })).toBe(true);
    expect(isWhatsAppConversationReadOnlyForViewer({ uid: null, isAdmin: true }, { userId: 'partner-a' })).toBe(true);
    expect(isWhatsAppConversationReadOnlyForViewer({ uid: '', isAdmin: true }, { userId: 'partner-a' })).toBe(true);
  });

  it('parceiro comum na própria conversa: sem selo', () => {
    expect(isWhatsAppConversationReadOnlyForViewer(partner, { userId: 'partner-a' })).toBe(false);
  });

  it('parceiro comum: no-op mesmo com dono diferente ou ausente (ele nem vê a conversa)', () => {
    expect(isWhatsAppConversationReadOnlyForViewer(partner, { userId: 'partner-b' })).toBe(false);
    expect(isWhatsAppConversationReadOnlyForViewer(partner, { userId: undefined })).toBe(false);
    expect(isWhatsAppConversationReadOnlyForViewer(partner, null)).toBe(false);
  });
});

describe('matchesWhatsAppOwnerFilter', () => {
  const own = { userId: 'admin-1' };
  const foreign = { userId: 'partner-a' };
  const legacy = { userId: undefined };

  it("filtro 'all' aceita todas para o admin", () => {
    expect(matchesWhatsAppOwnerFilter(admin, own, 'all')).toBe(true);
    expect(matchesWhatsAppOwnerFilter(admin, foreign, 'all')).toBe(true);
    expect(matchesWhatsAppOwnerFilter(admin, legacy, 'all')).toBe(true);
  });

  it("filtro 'mine' aceita só as próprias do admin (legado sem dono fica de fora)", () => {
    expect(matchesWhatsAppOwnerFilter(admin, own, 'mine')).toBe(true);
    expect(matchesWhatsAppOwnerFilter(admin, foreign, 'mine')).toBe(false);
    expect(matchesWhatsAppOwnerFilter(admin, legacy, 'mine')).toBe(false);
  });

  it("filtro 'partners' aceita as de parceiros e as sem dono (seladas)", () => {
    expect(matchesWhatsAppOwnerFilter(admin, own, 'partners')).toBe(false);
    expect(matchesWhatsAppOwnerFilter(admin, foreign, 'partners')).toBe(true);
    expect(matchesWhatsAppOwnerFilter(admin, legacy, 'partners')).toBe(true);
  });

  it('parceiro comum: tudo que ele vê é "mine", nada é "partners"', () => {
    expect(matchesWhatsAppOwnerFilter(partner, { userId: 'partner-a' }, 'mine')).toBe(true);
    expect(matchesWhatsAppOwnerFilter(partner, { userId: 'partner-a' }, 'partners')).toBe(false);
    expect(matchesWhatsAppOwnerFilter(partner, { userId: 'partner-a' }, 'all')).toBe(true);
  });
});

/**
 * Correção do P2-1 da re-review: a decisão do selo da conversa ABERTA
 * tem de usar a MESMA fonte da lista (o merge), que conhece as entradas
 * sintetizadas de cliente (sem documento em whatsapp_chats) e anota o
 * dono delas como o dono do cadastro do cliente. Antes, a página buscava
 * o telefone só no array cru de documentos; a sintetizada não era
 * encontrada e o helper fail-clausurava — o admin abria o PRÓPRIO cliente
 * sem conversa registrada e via "Somente leitura — conversa de outro
 * parceiro", com o envio da primeira mensagem morto.
 */
describe('resolveWhatsAppSelectedConversationReadOnly', () => {
  const mergeBase = {
    orders: [] as Order[],
    filterMode: 'all' as const,
    searchQuery: '',
    isFilterActive: false,
  };

  function customer(id: string, phone: string, userId: string): Customer {
    return {
      id,
      name: `Cliente ${id}`,
      phone,
      createdAt: '2026-12-01T12:00:00.000Z',
      userId,
    } as unknown as Customer;
  }

  function chatDoc(phone: string, userId?: string): WhatsAppConversation {
    return {
      id: phone,
      phone,
      customerName: `Cliente ${phone}`,
      userId,
      lastMessageText: 'Oi',
      lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
      lastMessageSender: 'customer',
      unreadCount: 0,
    } as WhatsAppConversation;
  }

  it('admin × cliente PRÓPRIO sem documento (sintetizada): conversa aberta SEM selo, igual à lista', () => {
    const merged = mergeWhatsAppConversations({
      ...mergeBase,
      conversations: [],
      customers: [customer('cust-admin', '(11) 97777-1111', 'admin-1')],
      isAdmin: true,
      currentUserId: 'admin-1',
    });
    expect(merged).toHaveLength(1);
    expect(merged[0].readOnly).toBe(false); // a lista diz "não selada"
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, merged[0].phone, {
      merged,
      raw: [],
    });
    expect(decision).toBe(false); // a conversa aberta tem de concordar
  });

  it('admin × cliente de PARCEIRO sem documento (sintetizada): conversa aberta selada, igual à lista', () => {
    const merged = mergeWhatsAppConversations({
      ...mergeBase,
      conversations: [],
      customers: [customer('cust-parceiro', '(11) 97777-2222', 'partner-a')],
      isAdmin: true,
      currentUserId: 'admin-1',
    });
    expect(merged).toHaveLength(1);
    expect(merged[0].readOnly).toBe(true);
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, merged[0].phone, {
      merged,
      raw: [],
    });
    expect(decision).toBe(true);
  });

  it('parceiro comum × sintetizada própria: sem selo (no-op)', () => {
    const merged = mergeWhatsAppConversations({
      ...mergeBase,
      conversations: [],
      customers: [customer('cust-parceiro', '(11) 97777-3333', 'partner-a')],
      isAdmin: false,
      currentUserId: 'partner-a',
    });
    expect(merged).toHaveLength(1);
    const decision = resolveWhatsAppSelectedConversationReadOnly(partner, merged[0].phone, {
      merged,
      raw: [],
    });
    expect(decision).toBe(false);
  });

  it('consistência lista × conversa aberta em lista mista (docs reais + sintetizadas)', () => {
    const conversations = [chatDoc('5511111111111', 'admin-1'), chatDoc('5522222222222', 'partner-a')];
    const customers = [
      customer('cust-admin', '(11) 97777-1111', 'admin-1'),
      customer('cust-parceiro', '(11) 97777-2222', 'partner-a'),
    ];
    const merged = mergeWhatsAppConversations({
      ...mergeBase,
      conversations,
      customers,
      isAdmin: true,
      currentUserId: 'admin-1',
    });
    expect(merged.length).toBeGreaterThanOrEqual(4);
    for (const entry of merged) {
      const decision = resolveWhatsAppSelectedConversationReadOnly(admin, entry.phone, {
        merged,
        raw: conversations,
      });
      expect(decision).toBe(entry.readOnly);
    }
  });

  it('documento real fora da lista (fallback cru): decisão vem do documento', () => {
    const raw = [chatDoc('5511111111111', 'admin-1'), chatDoc('5522222222222', 'partner-a')];
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511111111111', { merged: [], raw })
    ).toBe(false);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5522222222222', { merged: [], raw })
    ).toBe(true);
  });

  it('nenhuma fonte conhece a conversa: fail closed só para o admin', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5599999999999', { merged: [], raw: [] })
    ).toBe(true);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(partner, '5599999999999', { merged: [], raw: [] })
    ).toBe(false);
  });

  it('sem telefone selecionado: sem selo', () => {
    expect(resolveWhatsAppSelectedConversationReadOnly(admin, null, { merged: [], raw: [] })).toBe(false);
    expect(resolveWhatsAppSelectedConversationReadOnly(admin, undefined, { merged: [], raw: [] })).toBe(false);
  });
});

/**
 * Achado do Codex no PR #440 ("Resolve selected ownership independently
 * of sidebar filters"): a página alimentava o resolver com a lista
 * mesclada JÁ FILTRADA pela apresentação. Mexer na busca ou escolher
 * "Não Lidos"/"De parceiros" removia a sintetizada do próprio admin da
 * fonte, o fallback cru não a encontrava (não há documento) e a
 * conversa aberta virava somente-leitura, sem composer, até limpar o
 * filtro. Correção: a página constrói a lista COMPLETA uma vez
 * (buildWhatsAppConversationList), deriva a exibida por filtros
 * (filterWhatsAppConversationsForDisplay) e o resolver lê SEMPRE a
 * completa — permissão não muda com filtro de apresentação.
 * (Fail-first provado por sonda no HEAD 3ec55946: decisão com a fonte
 * filtrada retornava `true` para a sintetizada própria; esperado false.)
 */
describe('selo da conversa aberta × filtros de apresentação (Codex PR #440)', () => {
  const buildBase = {
    conversations: [] as WhatsAppConversation[],
    orders: [] as Order[],
    isFilterActive: false,
    isAdmin: true,
    currentUserId: 'admin-1',
  };

  function customer(id: string, phone: string, userId: string): Customer {
    return {
      id,
      name: `Cliente ${id}`,
      phone,
      createdAt: '2026-12-01T12:00:00.000Z',
      userId,
    } as unknown as Customer;
  }

  const excludingFilters: Array<{
    nome: string;
    filters: { filterMode: 'all' | 'unread' | 'with_orders'; searchQuery: string; ownerFilter: 'all' | 'mine' | 'partners' };
  }> = [
    { nome: 'busca que não casa', filters: { filterMode: 'all', searchQuery: 'texto-que-nao-casa', ownerFilter: 'all' } },
    { nome: "filterMode 'unread' (sintetizada tem unreadCount 0)", filters: { filterMode: 'unread', searchQuery: '', ownerFilter: 'all' } },
    { nome: "ownerFilter 'partners' para a própria", filters: { filterMode: 'all', searchQuery: '', ownerFilter: 'partners' } },
    { nome: "ownerFilter 'mine' para a de parceiro", filters: { filterMode: 'all', searchQuery: '', ownerFilter: 'mine' } },
  ];

  it.each(excludingFilters)(
    'sintetizada PRÓPRIA do admin fora da exibição ($nome): decisão pela lista COMPLETA é sem selo',
    ({ filters }) => {
      const customers = [customer('cust-admin', '(11) 97777-1111', 'admin-1')];
      const complete = buildWhatsAppConversationList({ ...buildBase, customers });
      expect(complete).toHaveLength(1);
      expect(complete[0].readOnly).toBe(false);

      const displayed = filterWhatsAppConversationsForDisplay(complete, { ...filters, viewer: admin });
      if (filters.ownerFilter !== 'mine') {
        expect(displayed.find((c) => c.phone === complete[0].phone)).toBeUndefined();
      }

      const decision = resolveWhatsAppSelectedConversationReadOnly(admin, complete[0].phone, {
        merged: complete,
        raw: [],
      });
      expect(decision).toBe(false);
    }
  );

  it.each(excludingFilters)(
    'sintetizada de PARCEIRO fora da exibição ($nome): decisão pela lista COMPLETA é selada',
    ({ filters }) => {
      const customers = [customer('cust-parceiro', '(11) 97777-2222', 'partner-a')];
      const complete = buildWhatsAppConversationList({ ...buildBase, customers });
      expect(complete).toHaveLength(1);
      expect(complete[0].readOnly).toBe(true);

      const displayed = filterWhatsAppConversationsForDisplay(complete, { ...filters, viewer: admin });
      if (filters.ownerFilter !== 'partners') {
        expect(displayed.find((c) => c.phone === complete[0].phone)).toBeUndefined();
      }

      const decision = resolveWhatsAppSelectedConversationReadOnly(admin, complete[0].phone, {
        merged: complete,
        raw: [],
      });
      expect(decision).toBe(true);
    }
  );

  it('equivalência: construir + filtrar produz a mesma lista exibida do merge composto', () => {
    const conversations = [
      {
        id: '5511111111111',
        phone: '5511111111111',
        customerName: 'Cliente Doc',
        userId: 'partner-a',
        lastMessageText: 'Oi',
        lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
        lastMessageSender: 'customer',
        unreadCount: 2,
      } as WhatsAppConversation,
    ];
    const customers = [customer('cust-admin', '(11) 97777-1111', 'admin-1')];
    const filters = { filterMode: 'unread' as const, searchQuery: '', ownerFilter: 'partners' as const };

    const viaStages = filterWhatsAppConversationsForDisplay(
      buildWhatsAppConversationList({ ...buildBase, conversations, customers }),
      { ...filters, viewer: admin }
    );
    const viaMerge = mergeWhatsAppConversations({
      conversations,
      customers,
      orders: [],
      isFilterActive: false,
      isAdmin: true,
      currentUserId: 'admin-1',
      ...filters,
    });
    expect(viaStages).toEqual(viaMerge);
  });
});

/**
 * 2º achado do Codex no PR #440 ("Resolve ownership for newly created
 * custom-number chats"): admin inicia conversa por Número Avulso com
 * número SEM cliente e SEM conversa existente. O `ensure` criava o
 * documento SEM `lastMessageTimestamp`; a assinatura da lista ordena
 * por esse campo e o Firestore exclui da query documentos sem o campo
 * ordenado — nenhuma fonte do resolver (lista mesclada completa, array
 * cru) recebia a conversa nova, a decisão fail-clausurava e o composer
 * ficava desabilitado para sempre (a primeira mensagem, que gravaria
 * o campo, nunca saía). Correção na RAIZ (backend): o ensure completa
 * o documento com o `lastMessageTimestamp` da criação quando o campo
 * está ausente (tests/unit/whatsapp-conversation-core.test.ts cobre a
 * emissão, com fail-first). Aqui, a cadeia do cliente com o documento
 * EXATAMENTE como a assinatura passa a entregá-lo: ele entra na lista
 * completa e a conversa aberta do criador decide SEM selo.
 */
describe('conversa criada por Número Avulso (Codex PR #440, 2º achado)', () => {
  const buildBase = {
    orders: [] as Order[],
    customers: [] as Customer[],
    isFilterActive: false,
  };

  function ensuredDoc(phone: string, userId: string): WhatsAppConversation {
    // Documento como o ensure o grava após a correção e a assinatura o
    // entrega: dono = quem criou (Número Avulso não tem cliente, então
    // authorizeChat define customerOwner || uid = uid do criador) e
    // lastMessageTimestamp = instante da criação.
    return {
      id: phone,
      phone,
      customerName: phone,
      customerId: null,
      userId,
      lastMessageText: '',
      lastMessageTimestamp: '2026-12-27T23:00:00.000Z',
      lastMessageSender: 'me',
      unreadCount: 0,
    } as unknown as WhatsAppConversation;
  }

  it('admin cria por Número Avulso: o documento entra na lista completa e a conversa aberta NÃO é selada', () => {
    const raw = [ensuredDoc('5511988887777', 'admin-1')];
    const complete = buildWhatsAppConversationList({
      ...buildBase,
      conversations: raw,
      isAdmin: true,
      currentUserId: 'admin-1',
    });
    expect(complete.find((c) => c.phone === '5511988887777')).toBeDefined();
    expect(complete[0].readOnly).toBe(false);
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
      merged: complete,
      raw,
    });
    expect(decision).toBe(false); // o criador envia a primeira mensagem
  });

  it('espelho: documento de parceiro (criado via cliente dele) aberto pelo admin continua selado', () => {
    const raw = [ensuredDoc('5511988887777', 'partner-a')];
    const complete = buildWhatsAppConversationList({
      ...buildBase,
      conversations: raw,
      isAdmin: true,
      currentUserId: 'admin-1',
    });
    expect(complete[0].readOnly).toBe(true);
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
      merged: complete,
      raw,
    });
    expect(decision).toBe(true);
  });

  it('parceiro abre a própria conversa de Número Avulso: sem selo (no-op)', () => {
    const raw = [ensuredDoc('5511988887777', 'partner-a')];
    const complete = buildWhatsAppConversationList({
      ...buildBase,
      conversations: raw,
      isAdmin: false,
      currentUserId: 'partner-a',
    });
    expect(complete.find((c) => c.phone === '5511988887777')).toBeDefined();
    const decision = resolveWhatsAppSelectedConversationReadOnly(partner, '5511988887777', {
      merged: complete,
      raw,
    });
    expect(decision).toBe(false);
  });

  it('fail closed permanece: número que nenhuma fonte conhece segue selado para o admin', () => {
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511000000000', {
      merged: [],
      raw: [],
    });
    expect(decision).toBe(true);
  });
});
