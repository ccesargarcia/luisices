/**
 * Fase 2 da tela /whatsapp — selo de somente-leitura do ADMIN em conversa
 * de outro parceiro. Fonte única da decisão: lista, cabeçalho, composer e
 * filtro de dono consomem estas funções, sem condicionais duplicados.
 *
 * Regra (decisão de produto fechada + correção de isolamento 2026-12-28):
 * uma conversa é "de outro parceiro" para o espectador quando o dono
 * registrado da conversa (`whatsapp_chats/<phone>.userId`, como ele chega
 * ao cliente) é diferente do uid do usuário logado.
 * - ADMIN: visualiza todas; dono diferente ou ausente/inválido → selo
 *   LIGADO (fail closed), consistente com o authorizeChat.
 * - PARCEIRO comum (não-admin): quando existe documento/registro com dono
 *   válido DIFERENTE do uid dele (ou sem uid confirmado), também bloqueia
 *   (fail closed — nunca mais oferece composer/envio em conversa de outro
 *   parceiro que morreria no 403). Sem dono válido ou documento ausente
 *   (conversa nova/sintetizada ou não resolvida), permanece sem selo.
 *
 * Dono ausente ou inválido no dado persistido (campo legado pode vir
 * ausente, vazio ou não-string) → selo LIGADO para o admin (fail closed),
 * consistente com o authorizeChat, que rejeita envio sem dono
 * correspondente ao cliente vinculado.
 */

export interface WhatsAppConversationViewer {
  uid?: string | null;
  isAdmin: boolean;
}

export interface WhatsAppConversationOwnership {
  userId?: unknown;
}

export type WhatsAppOwnerFilter = 'all' | 'mine' | 'partners';

export type WhatsAppChatOwnershipStatus = 'absent' | 'own' | 'other';

/**
 * Sentinela para representar posse confirmada de OUTRO parceiro vinda do
 * callable `checkWhatsAppChatOwnership` sem expor `userId`, nome ou
 * qualquer dado do documento alheio. Contém prefixo/caractere que não
 * ocorre em UIDs do Firebase Auth.
 */
export const FOREIGN_CHAT_OWNER_SENTINEL = '__scope:other_partner__';

export function createForeignChatOwnershipMarker(phone: string) {
  return {
    id: phone,
    phone,
    customerName: '',
    userId: FOREIGN_CHAT_OWNER_SENTINEL,
    lastMessageText: '',
    lastMessageTimestamp: '',
    lastMessageSender: 'customer' as const,
    unreadCount: 0,
  };
}

function recordedOwnerId(chat: WhatsAppConversationOwnership | null | undefined): string | null {
  const owner = chat?.userId;
  return typeof owner === 'string' && owner ? owner : null;
}

export function isWhatsAppConversationReadOnlyForViewer(
  viewer: WhatsAppConversationViewer,
  chat: WhatsAppConversationOwnership | null | undefined
): boolean {
  const owner = recordedOwnerId(chat);
  if (!viewer?.isAdmin) {
    if (!owner) return false;
    if (!viewer?.uid) return true;
    return owner !== viewer.uid;
  }
  if (!owner) return true; // sem dono válido no registro: fail closed
  if (!viewer.uid) return true; // admin sem uid confirmado: fail closed
  return owner !== viewer.uid;
}

/**
 * Fontes da decisão do selo da conversa ABERTA — o PRÓPRIO item, nunca
 * uma coleção (correção de raiz do 3º achado do Codex no PR #440,
 * "Resolve selected ownership outside the capped conversation query").
 *
 * Histórico da classe: toda fonte em formato de LISTA tem um jeito de
 * perder o item aberto. A decisão já leu (1) a lista mesclada exibida
 * — a sintetizada sem documento não era encontrada e o admin via o
 * selo no próprio cliente (P2-1 da re-review); (2) a lista mesclada
 * COMPLETA — a sintetizada excluída por um filtro de apresentação
 * sumia da fonte e a conversa aberta selava até limpar o filtro
 * (1º achado do Codex); e as duas listas, no fundo, eram a MESMA
 * assinatura com `limit(100)`: a conversa antiga do próprio admin, sem
 * cliente correspondente, é empurrada para fora dos 100 chats mais
 * recentes por qualquer outra conversa que receba mensagem — some das
 * duas fontes com a conversa ABERTA, e o ensure do Número Avulso
 * preserva o timestamp existente, então reabrir não a traz de volta.
 *
 * Fontes atuais, em ordem:
 * 1. `chatDoc` — o documento `whatsapp_chats/<phone>` obtido pela fonte
 *    dedicada da página (assinatura de documento único,
 *    `subscribeConversation`): é a verdade de base, o mesmo `userId`
 *    que anota a lista e que o backend confere no `authorizeChat`, e
 *    reage ao snapshot mais recente (documento que nasce pelo ensure ou
 *    pela 1ª mensagem destrava o selo sem reload). Tri-estado:
 *    objeto = o documento; `null` = resolvido, o documento NÃO existe;
 *    `undefined` = a fonte ainda não resolveu (assinatura a caminho ou
 *    erro terminal) → fail closed transitório para o admin, e o cliente
 *    NÃO destrava nesse estado: o documento pode ser de outro parceiro
 *    com o telefone casado a um cliente do admin.
 * 2. `customer` — só com o documento resolvido como ausente (conversa
 *    sintetizada): o dono é o dono do cadastro do cliente casado pelo
 *    telefone, o mesmo dono que a lista sintetiza.
 * 3. Sem documento e sem cliente → a decisão atômica sobre `undefined`:
 *    fail closed só para o admin.
 *
 * A lista (label, filtro de dono, contagens) segue com a decisão
 * atômica sobre cada entrada dela — apresentação; quem decide a
 * conversa aberta é o item.
 */
export interface WhatsAppSelectedConversationSources {
  chatDoc?: WhatsAppConversationOwnership | null;
  customer?: WhatsAppConversationOwnership | null;
  /**
   * Verdadeiro quando a assinatura dedicada da conversa selecionada
   * terminou em ERRO e a posse ainda NÃO foi resolvida (callable de posse
   * pendente, rejeitado ou respondeu `own` aguardando snapshot). Nesse
   * estado explícito, a escrita bloqueia (fail-closed) inclusive para o
   * parceiro comum — diferente de `chatDoc: null` (resolvido-ausente,
   * conversa nova) e do carregamento inicial sem erro.
   */
  ownershipUnresolvedAfterError?: boolean;
}

/**
 * Estado que a página grava quando a assinatura dedicada do documento
 * termina em ERRO (achado P2-1 da re-review do PR #440). Erro NÃO é
 * documento ausente — e a diferença é o espectador:
 *
 * - ADMIN: as regras permitem ao admin ler qualquer documento da
 *   coleção; documento inexistente chega como snapshot `exists=false`,
 *   SEM erro. Um erro terminal para o admin (revogação de acesso, erro
 *   interno do cliente) NÃO prova ausência: a fonte fica NÃO resolvida
 *   (retorna `null`, a página limpa o estado) e o fail closed do
 *   resolver governa — o cliente casado NÃO destrava, porque o
 *   documento pode ser de outro parceiro com o telefone casado a um
 *   cliente do admin. Converter o erro em "ausente" abria o selo pelo
 *   resto da seleção (o listener morre no erro e nada corrige o
 *   estado), prometendo um envio que o `authorizeChat` nega.
 * - PARCEIRO comum: é para ele que o erro existe como caminho normal —
 *   as regras negam a leitura de documento inexistente ou alheio
 *   (`permission-denied`). Para ele, erro equivale a ausente e a
 *   decisão cai para o cliente casado; como o selo é no-op para
 *   parceiro, a conversão não muda decisão nenhuma.
 */
export function resolveWhatsAppChatDocStateOnSubscriptionError(
  viewer: WhatsAppConversationViewer,
  phone: string
): { phone: string; chat: null } | null {
  if (viewer?.isAdmin) return null;
  return { phone, chat: null };
}

/**
 * Proveniência por PAPEL das resoluções da fonte dedicada dos
 * documentos FALTANTES da lista (`useWhatsAppMissingChatDocs`).
 *
 * A semântica de uma resolução depende de QUEM perguntou: o erro
 * terminal da assinatura vira "resolvido-ausente" para o parceiro e
 * fica "não resolvido" para o admin (ver
 * `resolveWhatsAppChatDocStateOnSubscriptionError`). Logo, toda
 * resolução gravada — e a assinatura que a produziu — carrega a
 * proveniência do papel vigente quando nasceu. Troca de papel ou
 * de conta COM A SUPERFÍCIE MONTADA (promoção a admin ao vivo pelo
 * AuthContext, que entrega sem desmontar; ProtectedRoute só
 * desmonta em loading/sem perfil) invalida o conjunto inteiro:
 * teardown de todas as assinaturas e limpeza das resoluções, com
 * reconstrução sob o papel corrente. Sem a invalidação, os `null`
 * de parceiro (resolvido-ausente) e as assinaturas mortas
 * (tombstone do erro) sobrevivem à promoção e o merge sintetiza a
 * linha com o dono do cliente pela sessão inteira — a célula do
 * P2 do #447 renascendo por ciclo de vida. A fonte irmã da
 * conversa aberta trata a mesma transição com teardown +
 * reassina­tura a cada troca de papel; aqui a chave de proveniência
 * é do CONJUNTO (não por assinatura): mudou o papel, cai tudo.
 */
export function getWhatsAppMissingDocResolutionViewerKey(
  viewer: WhatsAppConversationViewer
): string {
  return `${viewer?.isAdmin ? 'admin' : 'partner'}:${viewer?.uid ?? ''}`;
}

export function shouldInvalidateWhatsAppMissingDocResolutions(
  recordedViewerKey: string | null,
  viewer: WhatsAppConversationViewer
): boolean {
  if (recordedViewerKey === null) return false;
  return recordedViewerKey !== getWhatsAppMissingDocResolutionViewerKey(viewer);
}

export function resolveWhatsAppSelectedConversationReadOnly(
  viewer: WhatsAppConversationViewer,
  selectedPhone: string | null | undefined,
  sources: WhatsAppSelectedConversationSources
): boolean {
  if (!selectedPhone) return false;
  if (sources?.chatDoc) {
    return isWhatsAppConversationReadOnlyForViewer(viewer, sources.chatDoc);
  }
  if (sources?.chatDoc === null) {
    return isWhatsAppConversationReadOnlyForViewer(viewer, sources.customer ?? undefined);
  }
  if (sources?.ownershipUnresolvedAfterError) {
    return true;
  }
  return isWhatsAppConversationReadOnlyForViewer(viewer, undefined);
}

/**
 * Assinatura dedicada do documento da conversa aberta com reinício único
 * quando o callable de posse resolve `own` após erro terminal (P2C do
 * Codex no PR #453).
 *
 * Em conversa nova, a seleção pode ocorrer antes de `ensureConversation`
 * criar o documento: nas Rules, doc inexistente gera `permission-denied`
 * (listener terminal). Quando `checkChatOwnership` resolve `own`, o
 * listener morto é substituído UMA única vez por ciclo de seleção para
 * receber o snapshot fresco do documento próprio. Um segundo erro + `own`
 * não reinicia de novo (trava anti-loop) e mantém o estado não resolvido
 * (fail-closed). Troca de seleção/desmontagem invalida respostas em voo.
 */
export interface SelectedWhatsAppChatDocSubscription {
  unsubscribe: () => void;
  retry: () => void;
}

export function subscribeSelectedWhatsAppChatDoc<
  TChat extends WhatsAppConversationOwnership,
>(params: {
  phone: string;
  viewer: WhatsAppConversationViewer;
  subscribeConversation: (
    phone: string,
    onChat: (chat: TChat | null) => void,
    onError: (err: unknown) => void
  ) => () => void;
  checkChatOwnership: (
    phones: string[]
  ) => Promise<Record<string, WhatsAppChatOwnershipStatus>>;
  createForeignMarker: (phone: string) => TChat;
  onStateChange: (
    state: {
      phone: string;
      chat: TChat | null | undefined;
      ownershipUnresolvedAfterError?: boolean;
    } | null
  ) => void;
}): SelectedWhatsAppChatDocSubscription {
  const {
    phone,
    viewer,
    subscribeConversation,
    checkChatOwnership,
    createForeignMarker,
    onStateChange,
  } = params;

  let active = true;
  let hasRestarted = false;
  let currentAttemptId = 0;
  let currentUnsubscribe: (() => void) | null = null;

  const startSubscription = () => {
    if (!active) return;
    currentAttemptId += 1;
    const attemptId = currentAttemptId;
    if (currentUnsubscribe) {
      currentUnsubscribe();
      currentUnsubscribe = null;
    }
    let attemptActive = true;
    const isCurrent = () => active && attemptActive && attemptId === currentAttemptId;
    const rawUnsubscribe = subscribeConversation(
      phone,
      (chat) => {
        if (!isCurrent()) return;
        onStateChange({
          phone,
          chat,
          ownershipUnresolvedAfterError: false,
        });
      },
      () => {
        if (!isCurrent()) return;
        const errorState = resolveWhatsAppChatDocStateOnSubscriptionError(viewer, phone);
        if (!errorState) {
          // Admin: erro terminal permanece não resolvido (fail closed).
          onStateChange(null);
          return;
        }
        const unresolvedState = {
          phone,
          chat: undefined,
          ownershipUnresolvedAfterError: true,
        };
        onStateChange(unresolvedState);
        void Promise.resolve(checkChatOwnership([phone]))
          .then((ownership) => {
            if (!isCurrent()) return;
            const status = ownership?.[phone];
            if (status === 'other') {
              onStateChange({
                phone,
                chat: createForeignMarker(phone),
                ownershipUnresolvedAfterError: false,
              });
            } else if (status === 'absent') {
              onStateChange({
                phone,
                chat: null,
                ownershipUnresolvedAfterError: false,
              });
            } else if (status === 'own' && !hasRestarted) {
              hasRestarted = true;
              attemptActive = false;
              startSubscription();
            } else {
              onStateChange(unresolvedState);
            }
          })
          .catch(() => {
            if (isCurrent()) onStateChange(unresolvedState);
          });
      }
    );
    currentUnsubscribe = () => {
      attemptActive = false;
      rawUnsubscribe();
    };
  };

  startSubscription();

  return {
    unsubscribe: () => {
      active = false;
      if (currentUnsubscribe) {
        currentUnsubscribe();
        currentUnsubscribe = null;
      }
    },
    retry: () => {
      if (!active) return;
      // Retry manual explícito abre um ciclo novo: zera o contador de
      // reinício em `own`, substitui o listener morto e recomeça a
      // verificação sem enfraquecer o fail-closed enquanto não resolve.
      hasRestarted = false;
      startSubscription();
    },
  };
}

/**
 * Estado residual de escrita quando o selo LIGA com a conversa já
 * aberta (flip de permissão no meio da sessão) e a limpeza que a
 * página aplica — decisão do efeito do flip em `WhatsAppChat`.
 *
 * A classe é "estado residual × flip de permissão": a virada do selo
 * acontece sem troca de conversa (erro terminal da fonte dedicada, ou
 * documento de outro dono que nasce no meio da sessão — telefone
 * duplicado entre donos é a realidade viva deste projeto), então tudo
 * o que estava aberto/montado sob a permissão antiga precisa ser
 * desfeito na virada, não só escondido. O modo de seleção foi a
 * primeira célula (P3-1: a barra sumia, mas os checkboxes das bolhas
 * seguiam operáveis); os diálogos de confirmação de exclusão foram a
 * segunda (P3 da verificação final): abertos antes do flip, os dois
 * permaneciam sobre a conversa selada — o de mensagem única com o
 * botão destrutivo habilitado, e o de lote exibindo a contagem zerada
 * pela própria limpeza da seleção.
 *
 * Exceção declarada — exclusão EM VOO na virada: o diálogo da
 * operação em andamento NÃO fecha por baixo dela. Os botões já estão
 * desabilitados nesse estado (a affordance é inerte) e o
 * `onOpenChange` dos dois diálogos já recusa o fechamento pelo
 * usuário durante a exclusão; quem fecha é o handler ao concluir.
 * Para a conclusão que deixa o diálogo aberto (erro na exclusão), a
 * página mantém as flags de voo nas dependências do efeito: quando a
 * flag desliga com o selo ainda ligado, o efeito reexecuta e esta
 * decisão passa a mandar fechar — o invariante "nenhum estado
 * residual de escrita sobrevive ao flip" vale no repouso, sem nunca
 * tornar a exclusão em voo operável nem travada sem saída.
 */
export interface WhatsAppSealFlipResidualWriteState {
  messageToDeletePending: boolean;
  bulkDeleteDialogOpen: boolean;
  deletingMessage: boolean;
  bulkDeleting: boolean;
}

export interface WhatsAppSealFlipCleanup {
  clearSelection: boolean;
  closeMessageDeleteDialog: boolean;
  closeBulkDeleteDialog: boolean;
}

export function resolveWhatsAppSealFlipCleanup(
  readOnly: boolean,
  residual: WhatsAppSealFlipResidualWriteState
): WhatsAppSealFlipCleanup {
  if (!readOnly) {
    return { clearSelection: false, closeMessageDeleteDialog: false, closeBulkDeleteDialog: false };
  }
  return {
    clearSelection: true,
    closeMessageDeleteDialog: residual.messageToDeletePending && !residual.deletingMessage,
    closeBulkDeleteDialog: residual.bulkDeleteDialogOpen && !residual.bulkDeleting,
  };
}

/**
 * Ação do confirmar do diálogo de exclusão em lote — a ORDEM das
 * guardas é a decisão (célula B do P3 da verificação final do PR
 * #440). Na ordem anterior, o retorno por "seleção vazia" vinha ANTES
 * do ramo do selo: com o diálogo aberto e a seleção esvaziada (pelo
 * flip do selo, que zerava a seleção sem fechar o diálogo), o
 * confirmar retornava cedo sem fechar nem avisar — inerte sobre um
 * diálogo que exibia "Apagar 0 mensagem(ns)".
 *
 * Ordem desta decisão:
 * 1. `ignore` — exclusão em voo: o diálogo resolve pelo próprio
 *    handler; confirmar de novo não faz nada.
 * 2. `blocked-read-only` — selo ligado, com seleção ou sem: avisa e
 *    FECHA o diálogo. O ramo do selo é alcançável em qualquer estado
 *    da seleção.
 * 3. `close-empty` — sem selo, mas seleção vazia ou sem conversa:
 *    confirmar FECHA o diálogo. Vale para QUALQUER caminho que
 *    esvazie a seleção com o diálogo aberto (não só o flip): o
 *    confirmar nunca fica inerte sem fechar.
 * 4. `proceed` — o caminho normal da exclusão em lote.
 */
export type WhatsAppBulkDeleteConfirmAction = 'ignore' | 'blocked-read-only' | 'close-empty' | 'proceed';

export function resolveWhatsAppBulkDeleteConfirmAction(input: {
  readOnly: boolean;
  bulkDeleting: boolean;
  selectedCount: number;
  hasPhone: boolean;
}): WhatsAppBulkDeleteConfirmAction {
  if (input.bulkDeleting) return 'ignore';
  if (input.readOnly) return 'blocked-read-only';
  if (input.selectedCount === 0 || !input.hasPhone) return 'close-empty';
  return 'proceed';
}

export function matchesWhatsAppOwnerFilter(
  viewer: WhatsAppConversationViewer,
  chat: WhatsAppConversationOwnership | null | undefined,
  filter: WhatsAppOwnerFilter
): boolean {
  if (filter === 'all') return true;
  const readOnly = isWhatsAppConversationReadOnlyForViewer(viewer, chat);
  return filter === 'partners' ? readOnly : !readOnly;
}
