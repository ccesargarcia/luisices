/**
 * Fase 2 da tela /whatsapp — selo de somente-leitura do ADMIN em conversa
 * de outro parceiro. Fonte única da decisão: lista, cabeçalho, composer e
 * filtro de dono consomem estas funções, sem condicionais duplicados.
 *
 * Regra (decisão de produto fechada): uma conversa é "de outro parceiro"
 * para o espectador quando o dono registrado da conversa
 * (`whatsapp_chats/<phone>.userId`, como ele chega ao cliente) é diferente
 * do uid do usuário logado. O selo só se aplica ao espectador ADMIN —
 * parceiro comum nem recebe conversa alheia na lista (a assinatura e o
 * merge já escopam), então para ele a decisão é sempre "sem selo" (no-op).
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

function recordedOwnerId(chat: WhatsAppConversationOwnership | null | undefined): string | null {
  const owner = chat?.userId;
  return typeof owner === 'string' && owner ? owner : null;
}

export function isWhatsAppConversationReadOnlyForViewer(
  viewer: WhatsAppConversationViewer,
  chat: WhatsAppConversationOwnership | null | undefined
): boolean {
  if (!viewer?.isAdmin) return false;
  const owner = recordedOwnerId(chat);
  if (!owner) return true; // sem dono válido no registro: fail closed
  if (!viewer.uid) return true; // admin sem uid confirmado: fail closed
  return owner !== viewer.uid;
}

export interface WhatsAppConversationLookupEntry extends WhatsAppConversationOwnership {
  phone?: unknown;
}

/**
 * Decisão do selo para a conversa ABERTA na página — MESMA fonte da
 * lista, para as duas nunca divergirem (correção do P2-1 da re-review):
 * a entrada da lista mesclada COMPLETA (sem filtros de apresentação)
 * é a fonte primária, porque é ela que conhece as entradas sintetizadas de
 * cliente (ainda sem documento em `whatsapp_chats`) e carrega o dono
 * delas (o dono do cadastro do cliente). Buscar o telefone só no array
 * cru de documentos não encontrava a sintetizada e o helper
 * fail-clausurava: o admin abria o PRÓPRIO cliente sem conversa
 * registrada e via o selo com o texto "conversa de outro parceiro",
 * com o envio da primeira mensagem morto — sendo que a lista mostrava
 * a mesma entrada sem selo, em "Minhas".
 *
 * Ordem das fontes:
 * 1. lista mesclada COMPLETA (docs reais + sintetizadas, com a anotação
 *    de dono) — NUNCA a lista filtrada pela apresentação: busca,
 *    filterMode e ownerFilter são estado de exibição e não podem mudar
 *    permissão (achado do Codex no PR #440: a sintetizada do próprio
 *    admin excluída por um filtro sumia desta fonte e a conversa aberta
 *    selava até o filtro ser limpo);
 * 2. array cru de documentos (fallback: documento real fora da lista
 *    mesclada ou snapshot ainda a caminho do merge; o selo transitório
 *    se resolve quando o documento chega);
 * 3. nenhuma fonte conhece a conversa → a decisão atômica sobre
 *    `undefined`: fail closed só para o admin.
 */
export function resolveWhatsAppSelectedConversationReadOnly(
  viewer: WhatsAppConversationViewer,
  selectedPhone: string | null | undefined,
  sources: {
    merged?: readonly WhatsAppConversationLookupEntry[] | null;
    raw?: readonly WhatsAppConversationLookupEntry[] | null;
  }
): boolean {
  if (!selectedPhone) return false;
  const fromMerged = sources?.merged?.find((c) => c?.phone === selectedPhone);
  if (fromMerged) return isWhatsAppConversationReadOnlyForViewer(viewer, fromMerged);
  const fromRaw = sources?.raw?.find((c) => c?.phone === selectedPhone);
  if (fromRaw) return isWhatsAppConversationReadOnlyForViewer(viewer, fromRaw);
  return isWhatsAppConversationReadOnlyForViewer(viewer, undefined);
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
