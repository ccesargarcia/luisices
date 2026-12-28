import { describe, expect, it } from 'vitest';
import {
  getWhatsAppMissingDocResolutionViewerKey,
  isWhatsAppConversationReadOnlyForViewer,
  matchesWhatsAppOwnerFilter,
  resolveWhatsAppBulkDeleteConfirmAction,
  resolveWhatsAppChatDocStateOnSubscriptionError,
  resolveWhatsAppSealFlipCleanup,
  resolveWhatsAppSelectedConversationReadOnly,
  shouldInvalidateWhatsAppMissingDocResolutions,
} from '../../src/app/utils/whatsappConversationAccess';
import {
  buildWhatsAppConversationList,
  filterWhatsAppConversationsForDisplay,
  mergeWhatsAppConversations,
} from '../../src/app/utils/whatsappConversationMerge';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';
import { normalizePhoneForWhatsApp } from '../../src/app/utils/whatsapp';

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

  it('parceiro comum: bloqueia quando dono válido é de outro parceiro; sem dono/ausente segue sem selo', () => {
    expect(isWhatsAppConversationReadOnlyForViewer(partner, { userId: 'partner-b' })).toBe(true);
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
 * Correção de raiz — 3º achado do Codex no PR #440 ("Resolve selected
 * ownership outside the capped conversation query"): TODA fonte em
 * formato de LISTA tem um jeito de perder o item aberto. A 1ª correção
 * lia a lista mesclada (a sintetizada sumia dela sem documento); a 2ª
 * passou a ler a lista COMPLETA (a sintetizada sumia com filtro de
 * apresentação); agora o `limit(100)` da assinatura: a conversa antiga
 * do próprio admin, sem cliente correspondente, é empurrada para fora
 * dos 100 chats mais recentes e some das duas listas — que, no fundo,
 * eram a MESMA assinatura com dois recortes. A decisão do selo da
 * conversa ABERTA não lê coleção nenhuma: lê o PRÓPRIO item.
 *
 * Fontes do resolver, em ordem:
 * 1. `chatDoc` — o documento `whatsapp_chats/<phone>` obtido pela fonte
 *    dedicada (assinatura de documento único da página). É a verdade
 *    de base: o mesmo `userId` que anota a lista e que o backend
 *    confere. `undefined` = a fonte ainda não resolveu (assinatura a
 *    caminho) → fail closed transitório para o admin; o cliente NÃO
 *    destrava antes do documento, porque o documento pode ser de outro
 *    parceiro com o telefone casado a um cliente do admin.
 * 2. `customer` — resolvido o documento como AUSENTE (`chatDoc: null`,
 *    conversa sintetizada), o dono é o dono do cadastro do cliente
 *    casado pelo telefone — o mesmo dono que a lista sintetiza.
 * 3. Sem documento e sem cliente → fail closed (número desconhecido).
 * Parceiro comum: no-op em todas as fontes (ele nem vê conversa alheia).
 */
describe('resolveWhatsAppSelectedConversationReadOnly — fonte dedicada do documento', () => {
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

  it('admin × conversa PRÓPRIA fora do top-100, sem cliente correspondente: o documento dedicado decide — sem selo', () => {
    // Célula do Codex: nenhuma fonte de lista conhece o telefone (a
    // conversa saiu dos 100 mais recentes e não há cliente para
    // sintetizar); o documento existe e é do próprio admin.
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
      chatDoc: chatDoc('5511988887777', 'admin-1'),
      customer: null,
    });
    expect(decision).toBe(false);
  });

  it('espelho: documento de PARCEIRO fora das listas → selado', () => {
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
      chatDoc: chatDoc('5511988887777', 'partner-a'),
      customer: null,
    });
    expect(decision).toBe(true);
  });

  it('documento presente manda sobre o cliente casado por telefone (a verdade de base é o documento)', () => {
    // Telefone é cliente do admin, mas a conversa registrada é do parceiro: selada.
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
        chatDoc: chatDoc('5511988887777', 'partner-a'),
        customer: { userId: 'admin-1' },
      })
    ).toBe(true);
    // Telefone é cliente do parceiro, mas a conversa registrada é do admin: livre.
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
        chatDoc: chatDoc('5511988887777', 'admin-1'),
        customer: { userId: 'partner-a' },
      })
    ).toBe(false);
  });

  it('documento sem dono válido: fail closed (a mesma decisão da anotação da lista)', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
        chatDoc: chatDoc('5511988887777', undefined),
        customer: { userId: 'admin-1' },
      })
    ).toBe(true);
  });

  it('documento ainda não resolvido: fail closed transitório para o admin — o cliente NÃO destrava antes do documento', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
        chatDoc: undefined,
        customer: { userId: 'admin-1' },
      })
    ).toBe(true);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(partner, '5511988887777', {
        chatDoc: undefined,
        customer: { userId: 'partner-a' },
      })
    ).toBe(false);
  });

  it('transição: documento que surge depois da abertura destrava o selo do dono (e mantém o de parceiro)', () => {
    const phone = '5511988887777';
    // Abertura: a assinatura do documento ainda não resolveu.
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, phone, { chatDoc: undefined, customer: null })
    ).toBe(true);
    // O documento do próprio admin chega (ensure da 1ª mensagem, snapshot): destrava sem reload.
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, phone, {
        chatDoc: chatDoc(phone, 'admin-1'),
        customer: null,
      })
    ).toBe(false);
    // Se o documento que chega é de parceiro, a conversa permanece selada.
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, phone, {
        chatDoc: chatDoc(phone, 'partner-a'),
        customer: null,
      })
    ).toBe(true);
  });

  it('sem documento (sintetizada): o dono é o dono do cadastro do cliente casado', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511977771111', {
        chatDoc: null,
        customer: customer('cust-admin', '(11) 97777-1111', 'admin-1'),
      })
    ).toBe(false);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5511977772222', {
        chatDoc: null,
        customer: customer('cust-parceiro', '(11) 97777-2222', 'partner-a'),
      })
    ).toBe(true);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(partner, '5511977773333', {
        chatDoc: null,
        customer: customer('cust-parceiro', '(11) 97777-3333', 'partner-a'),
      })
    ).toBe(false);
  });

  it('sem documento e sem cliente: fail closed para o admin; parceiro sem selo', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, '5599999999999', {
        chatDoc: null,
        customer: null,
      })
    ).toBe(true);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(partner, '5599999999999', {
        chatDoc: null,
        customer: null,
      })
    ).toBe(false);
  });

  it('sem telefone selecionado: sem selo', () => {
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, null, { chatDoc: undefined, customer: null })
    ).toBe(false);
    expect(
      resolveWhatsAppSelectedConversationReadOnly(admin, undefined, { chatDoc: undefined, customer: null })
    ).toBe(false);
  });

  it('consistência lista × conversa aberta em lista mista (docs reais + sintetizadas)', () => {
    const conversations = [chatDoc('5511111111111', 'admin-1'), chatDoc('5522222222222', 'partner-a')];
    const customers = [
      customer('cust-admin', '(11) 97777-1111', 'admin-1'),
      customer('cust-parceiro', '(11) 97777-2222', 'partner-a'),
    ];
    const complete = buildWhatsAppConversationList({
      conversations,
      customers,
      orders: [] as Order[],
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    expect(complete.length).toBeGreaterThanOrEqual(4);
    for (const entry of complete) {
      // Fontes dedicadas da conversa aberta, como a página as obtém:
      // o documento pelo ID (ou null, se não existe) e o cliente casado
      // pelo telefone (o primeiro da base, como o merge sintetiza).
      const doc = conversations.find((c) => c.phone === entry.phone) ?? null;
      const cust =
        customers.find((c) => normalizePhoneForWhatsApp(c.phone) === entry.phone) ?? null;
      const decision = resolveWhatsAppSelectedConversationReadOnly(admin, entry.phone, {
        chatDoc: doc,
        customer: cust,
      });
      expect(decision).toBe(entry.readOnly);
    }
  });
});

/**
 * 1º achado do Codex no PR #440 ("Resolve selected ownership
 * independently of sidebar filters"), sob o modelo de fontes atual:
 * como a decisão da conversa aberta NÃO recebe lista nenhuma (nem a
 * exibida, nem a completa), filtro de apresentação não tem como
 * alterá-la. Os testes abaixo mantêm o cenário original — a entrada
 * fora da lista EXIBIDA — e afirmam a decisão pelas fontes dedicadas
 * (documento/cliente), idêntica à anotação da lista completa.
 */
describe('selo da conversa aberta × filtros de apresentação (Codex PR #440, 1º achado)', () => {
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
    'sintetizada PRÓPRIA do admin fora da exibição ($nome): decisão pela fonte dedicada é sem selo',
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
        chatDoc: null,
        customer: customers[0],
      });
      expect(decision).toBe(false);
    }
  );

  it.each(excludingFilters)(
    'sintetizada de PARCEIRO fora da exibição ($nome): decisão pela fonte dedicada é selada',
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
        chatDoc: null,
        customer: customers[0],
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
 * custom-number chats"): o documento criado pelo ensure passou a nascer
 * completo (backend grava o `lastMessageTimestamp` da criação —
 * tests/unit/whatsapp-conversation-core.test.ts cobre a emissão). Sob o
 * modelo de fontes atual, quem destrava o composer do criador é a fonte
 * dedicada: o documento chega pela assinatura de documento único com o
 * dono = quem criou (Número Avulso não tem cliente, então
 * customerOwner || uid = uid do criador), sem depender de a conversa
 * aparecer em lista alguma.
 */
describe('conversa criada por Número Avulso (Codex PR #440, 2º achado)', () => {
  function ensuredDoc(phone: string, userId: string): WhatsAppConversation {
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

  it('admin cria por Número Avulso: o documento entra na lista completa sem selo e a fonte dedicada destrava a conversa aberta', () => {
    const doc = ensuredDoc('5511988887777', 'admin-1');
    const complete = buildWhatsAppConversationList({
      conversations: [doc],
      customers: [] as Customer[],
      orders: [] as Order[],
      isAdmin: true,
      currentUserId: 'admin-1',
      isFilterActive: false,
    });
    expect(complete.find((c) => c.phone === '5511988887777')).toBeDefined();
    expect(complete[0].readOnly).toBe(false);
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
      chatDoc: doc,
      customer: null,
    });
    expect(decision).toBe(false); // o criador envia a primeira mensagem
  });

  it('espelho: documento de parceiro aberto pelo admin continua selado', () => {
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511988887777', {
      chatDoc: ensuredDoc('5511988887777', 'partner-a'),
      customer: null,
    });
    expect(decision).toBe(true);
  });

  it('parceiro abre a própria conversa de Número Avulso: sem selo (no-op)', () => {
    const decision = resolveWhatsAppSelectedConversationReadOnly(partner, '5511988887777', {
      chatDoc: ensuredDoc('5511988887777', 'partner-a'),
      customer: null,
    });
    expect(decision).toBe(false);
  });

  it('fail closed permanece: número que fonte nenhuma conhece (sem documento, sem cliente) segue selado para o admin', () => {
    const decision = resolveWhatsAppSelectedConversationReadOnly(admin, '5511000000000', {
      chatDoc: null,
      customer: null,
    });
    expect(decision).toBe(true);
  });
});

/**
 * Achado P2-1 da re-review do PR #440: a fiação da página convertia o
 * ERRO terminal da assinatura dedicada em "documento ausente"
 * (`chat: null`) para qualquer espectador — e o resolver, vendo o
 * documento "resolvido como ausente", decidia pelo cliente casado.
 * Célula fatal: admin × documento de PARCEIRO × erro terminal ×
 * primeiro cliente casado = do ADMIN → o selo abria e o composer
 * destravava pelo resto da seleção (o listener morre no erro e nada
 * corrige o estado), prometendo um envio que o authorizeChat nega.
 * O contrato do resolver sempre foi "undefined = assinatura a caminho
 * OU erro terminal → fail closed, e o cliente NÃO destrava nesse
 * estado"; quem violava o contrato era a fiação. Fundamento nas
 * regras: o admin lê qualquer documento (inexistente chega como
 * snapshot `exists=false`, SEM erro) — erro para o admin não prova
 * ausência; o parceiro comum é quem recebe `permission-denied` ao ler
 * documento inexistente ou alheio, e para ele a decisão é no-op.
 *
 * Os testes abaixo compõem helper + derivação chaveada + resolver,
 * espelhando a fiação da página (o estado gravado no onError, a
 * derivação `state.phone === selectedPhone ? state.chat : undefined`
 * e a decisão) — o mesmo nível dos demais testes desta fase, já que
 * montar a página inteira no Vitest é dívida registrada do harness.
 */
describe('erro terminal da assinatura dedicada (P2-1 da re-review do PR #440)', () => {
  const PHONE = '5511988887777';

  function decisionAfterSubscriptionError(
    viewer: { uid: string; isAdmin: boolean },
    phone: string,
    customer: { userId: string } | null
  ) {
    const state = resolveWhatsAppChatDocStateOnSubscriptionError(viewer, phone);
    const chatDoc = state && state.phone === phone ? state.chat : undefined;
    return resolveWhatsAppSelectedConversationReadOnly(viewer, phone, { chatDoc, customer });
  }

  it('helper: admin NÃO converte erro em documento ausente (fonte fica não resolvida)', () => {
    expect(resolveWhatsAppChatDocStateOnSubscriptionError(admin, PHONE)).toBeNull();
  });

  it('helper: parceiro converte erro em documento ausente (a leitura dele é negada pelas regras)', () => {
    expect(resolveWhatsAppChatDocStateOnSubscriptionError(partner, PHONE)).toEqual({
      phone: PHONE,
      chat: null,
    });
  });

  it('admin × erro × cliente PRÓPRIO casado: o selo PERMANECE FECHADO (a célula fatal)', () => {
    // Antes da correção, a fiação gravava chat: null e esta decisão era
    // `false` — o composer do admin destravava numa conversa cujo
    // documento (que o erro escondeu) pode ser de outro parceiro.
    expect(decisionAfterSubscriptionError(admin, PHONE, { userId: 'admin-1' })).toBe(true);
  });

  it('admin × erro × cliente de PARCEIRO casado: selo fechado (direção segura preservada)', () => {
    expect(decisionAfterSubscriptionError(admin, PHONE, { userId: 'partner-a' })).toBe(true);
  });

  it('admin × erro × sem cliente casado: selo fechado', () => {
    expect(decisionAfterSubscriptionError(admin, PHONE, null)).toBe(true);
  });

  it('parceiro × erro: cliente próprio ou ausente segue sem selo; cliente de outro parceiro bloqueia (fail closed)', () => {
    expect(decisionAfterSubscriptionError(partner, PHONE, { userId: 'partner-a' })).toBe(false);
    expect(decisionAfterSubscriptionError(partner, PHONE, { userId: 'partner-b' })).toBe(true);
    expect(decisionAfterSubscriptionError(partner, PHONE, null)).toBe(false);
  });
});

/**
 * Diálogos de exclusão × flip do selo (P3 da verificação final do
 * PR #440) — a mesma classe "estado residual × flip de permissão" da
 * seleção (P3-1): o efeito do flip limpava só o modo de seleção, e os
 * DOIS diálogos de confirmação de exclusão sobreviviam abertos sobre a
 * conversa selada.
 *
 * Os testes compõem os helpers que a página consome — a decisão do
 * efeito do flip (`resolveWhatsAppSealFlipCleanup`) e a ordem das
 * guardas do confirmar em lote (`resolveWhatsAppBulkDeleteConfirmAction`)
 * — espelhando a fiação da página, no mesmo nível dos demais testes
 * desta fase: montar a página `WhatsAppChat` inteira no Vitest é a
 * dívida de harness já registrada, e os diálogos vivem na página.
 * O que este nível prova: dada a virada do selo e o estado residual,
 * a decisão de fechar/limpar é a correta em cada célula — inclusive a
 * exceção declarada da exclusão em voo — e o confirmar em lote nunca
 * fica inerte sem fechar, qualquer que seja o caminho que esvaziou a
 * seleção com o diálogo aberto.
 */
describe('diálogos de exclusão × flip do selo (P3 da verificação final do PR #440)', () => {
  const idle = {
    messageToDeletePending: false,
    bulkDeleteDialogOpen: false,
    deletingMessage: false,
    bulkDeleting: false,
  };

  it('selo desligado: nenhuma limpeza, mesmo com diálogos abertos', () => {
    expect(
      resolveWhatsAppSealFlipCleanup(false, {
        ...idle,
        messageToDeletePending: true,
        bulkDeleteDialogOpen: true,
      })
    ).toEqual({
      clearSelection: false,
      closeMessageDeleteDialog: false,
      closeBulkDeleteDialog: false,
    });
  });

  it('célula A: selo liga com o diálogo de mensagem única aberto e ocioso → fecha o diálogo e limpa a seleção', () => {
    expect(resolveWhatsAppSealFlipCleanup(true, { ...idle, messageToDeletePending: true })).toEqual({
      clearSelection: true,
      closeMessageDeleteDialog: true,
      closeBulkDeleteDialog: false,
    });
  });

  it('célula B: selo liga com o diálogo de lote aberto e ocioso → fecha o diálogo e limpa a seleção', () => {
    expect(resolveWhatsAppSealFlipCleanup(true, { ...idle, bulkDeleteDialogOpen: true })).toEqual({
      clearSelection: true,
      closeMessageDeleteDialog: false,
      closeBulkDeleteDialog: true,
    });
  });

  it('selo liga com os dois diálogos abertos e ociosos → fecha os dois', () => {
    expect(
      resolveWhatsAppSealFlipCleanup(true, {
        ...idle,
        messageToDeletePending: true,
        bulkDeleteDialogOpen: true,
      })
    ).toEqual({
      clearSelection: true,
      closeMessageDeleteDialog: true,
      closeBulkDeleteDialog: true,
    });
  });

  it('exclusão de mensagem EM VOO no flip: o diálogo dela NÃO fecha por baixo da operação; o de lote ocioso fecha', () => {
    expect(
      resolveWhatsAppSealFlipCleanup(true, {
        ...idle,
        messageToDeletePending: true,
        deletingMessage: true,
        bulkDeleteDialogOpen: true,
      })
    ).toEqual({
      clearSelection: true,
      closeMessageDeleteDialog: false,
      closeBulkDeleteDialog: true,
    });
  });

  it('exclusão em lote EM VOO no flip: o diálogo dela NÃO fecha por baixo da operação; o de mensagem ocioso fecha', () => {
    expect(
      resolveWhatsAppSealFlipCleanup(true, {
        ...idle,
        bulkDeleteDialogOpen: true,
        bulkDeleting: true,
        messageToDeletePending: true,
      })
    ).toEqual({
      clearSelection: true,
      closeMessageDeleteDialog: true,
      closeBulkDeleteDialog: false,
    });
  });

  it('selo ligado sem diálogos abertos: só limpa a seleção (nada a fechar)', () => {
    expect(resolveWhatsAppSealFlipCleanup(true, idle)).toEqual({
      clearSelection: true,
      closeMessageDeleteDialog: false,
      closeBulkDeleteDialog: false,
    });
  });
});

describe('confirmar exclusão em lote — ordem das guardas (célula B, qualquer caminho)', () => {
  const base = { readOnly: false, bulkDeleting: false, selectedCount: 2, hasPhone: true };

  it('selada × seleção esvaziada: o ramo do selo alcança e FECHA o diálogo (antes, o retorno por tamanho vencia e o confirmar ficava inerte)', () => {
    expect(resolveWhatsAppBulkDeleteConfirmAction({ ...base, readOnly: true, selectedCount: 0 })).toBe(
      'blocked-read-only'
    );
  });

  it('selada × seleção presente: bloqueada pelo selo (fecha com o aviso)', () => {
    expect(resolveWhatsAppBulkDeleteConfirmAction({ ...base, readOnly: true })).toBe('blocked-read-only');
  });

  it('sem selo × seleção esvaziada com o diálogo aberto: confirmar fecha o diálogo em vez de ficar inerte', () => {
    expect(resolveWhatsAppBulkDeleteConfirmAction({ ...base, selectedCount: 0 })).toBe('close-empty');
  });

  it('sem selo × sem conversa selecionada: confirmar fecha o diálogo', () => {
    expect(resolveWhatsAppBulkDeleteConfirmAction({ ...base, hasPhone: false })).toBe('close-empty');
  });

  it('exclusão em voo: confirmar é ignorado (o diálogo resolve pelo próprio handler), selada ou não', () => {
    expect(resolveWhatsAppBulkDeleteConfirmAction({ ...base, bulkDeleting: true })).toBe('ignore');
    expect(
      resolveWhatsAppBulkDeleteConfirmAction({ ...base, bulkDeleting: true, readOnly: true, selectedCount: 0 })
    ).toBe('ignore');
  });

  it('caminho normal: sem selo, com seleção e conversa → prossegue', () => {
    expect(resolveWhatsAppBulkDeleteConfirmAction(base)).toBe('proceed');
  });
});

describe('proveniência por papel das resoluções dos documentos faltantes (follow-up do P2 do #447)', () => {
  // A chave de proveniência é papel + uid: é ela que decide se o
  // conjunto de resoluções/assinaturas da fonte dos documentos
  // faltantes nasceu sob o espectador corrente.
  it('chave distingue papel e uid (e espectador sem uid)', () => {
    expect(getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-1', isAdmin: false })).toBe('partner:user-1');
    expect(getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-1', isAdmin: true })).toBe('admin:user-1');
    expect(getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-2', isAdmin: false })).toBe('partner:user-2');
    expect(getWhatsAppMissingDocResolutionViewerKey({ uid: null, isAdmin: false })).toBe('partner:');
    expect(getWhatsAppMissingDocResolutionViewerKey({ isAdmin: true })).toBe('admin:');
  });

  it('sem registro anterior (primeira montagem): nada a invalidar', () => {
    expect(shouldInvalidateWhatsAppMissingDocResolutions(null, { uid: 'user-1', isAdmin: false })).toBe(false);
    expect(shouldInvalidateWhatsAppMissingDocResolutions(null, { uid: 'user-1', isAdmin: true })).toBe(false);
  });

  it('mesmo papel e mesmo uid: o conjunto sobrevive (reconstrução idempotente não derruba nada)', () => {
    const key = getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-1', isAdmin: false });
    expect(shouldInvalidateWhatsAppMissingDocResolutions(key, { uid: 'user-1', isAdmin: false })).toBe(false);
  });

  it('promoção parceiro → admin com o MESMO uid: invalida (a célula do achado)', () => {
    const key = getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-1', isAdmin: false });
    expect(shouldInvalidateWhatsAppMissingDocResolutions(key, { uid: 'user-1', isAdmin: true })).toBe(true);
  });

  it('rebaixamento admin → parceiro e troca de uid: invalida nos dois sentidos', () => {
    const adminKey = getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-1', isAdmin: true });
    expect(shouldInvalidateWhatsAppMissingDocResolutions(adminKey, { uid: 'user-1', isAdmin: false })).toBe(true);
    const partnerKey = getWhatsAppMissingDocResolutionViewerKey({ uid: 'user-1', isAdmin: false });
    expect(shouldInvalidateWhatsAppMissingDocResolutions(partnerKey, { uid: 'user-2', isAdmin: false })).toBe(true);
  });

  it('espectador que chega depois do loading (uid ausente → uid presente): invalida o que nasceu sem identidade', () => {
    const loadingKey = getWhatsAppMissingDocResolutionViewerKey({ uid: undefined, isAdmin: false });
    expect(shouldInvalidateWhatsAppMissingDocResolutions(loadingKey, { uid: 'user-1', isAdmin: false })).toBe(true);
  });
});
