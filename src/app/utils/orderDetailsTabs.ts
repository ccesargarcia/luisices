import type { OrderStatus } from '../types';

/**
 * Recomposição do modal de detalhes do pedido em abas (Direção A).
 *
 * Este módulo concentra o mapeamento seção → aba e as regras puras do
 * cabeçalho/rodapé para que possam ser testadas sem renderizar o modal:
 *
 * - Resumo: OrderInfoView (cliente, telefone, produtos, valor total, data de
 *   entrega, criado em/por, permuta/parceria, observações, tags, aviso Alexa).
 * - Produção e Entrega: responsável pela execução, Artes do Cliente e a seção
 *   SuperFrete (que vive dentro do OrderInfoView, fatiada pela prop `part`).
 * - Pagamentos: informações de pagamento + Custo Real de Produção/margem
 *   (também fatiados do OrderInfoView pela prop `part`).
 * - Comunicação e Arquivos: Avisos de WhatsApp (quando o gate de origem
 *   permite) no topo + Anexos do pedido.
 */

export type OrderDetailsTabValue =
  | 'resumo'
  | 'producao-entrega'
  | 'pagamentos'
  | 'comunicacao-arquivos';

export interface OrderDetailsTab {
  value: OrderDetailsTabValue;
  label: string;
}

export const ORDER_DETAILS_TABS: readonly OrderDetailsTab[] = [
  { value: 'resumo', label: 'Resumo' },
  { value: 'producao-entrega', label: 'Produção e Entrega' },
  { value: 'pagamentos', label: 'Pagamentos' },
  { value: 'comunicacao-arquivos', label: 'Comunicação e Arquivos' },
] as const;

export const DEFAULT_ORDER_DETAILS_TAB: OrderDetailsTabValue = 'resumo';

/** Fatias do OrderInfoView exibidas em cada aba. */
export type OrderInfoViewPart = 'summary' | 'payments' | 'shipping';

/**
 * Fatia do OrderInfoView consumida por cada aba do modal (o componente usa
 * este mapa nas props `part`, então mudar o mapa muda a tela). A aba
 * Comunicação e Arquivos não usa o OrderInfoView (Avisos + Anexos).
 */
export const ORDER_INFO_PART_BY_TAB: {
  readonly resumo: 'summary';
  readonly 'producao-entrega': 'shipping';
  readonly pagamentos: 'payments';
  readonly 'comunicacao-arquivos': null;
} = {
  resumo: 'summary',
  'producao-entrega': 'shipping',
  pagamentos: 'payments',
  'comunicacao-arquivos': null,
};

/**
 * Abas cujo conteúdo permanece montado mesmo quando inativas (`forceMount`
 * do Radix Tabs + ocultação por `data-[state=inactive]:hidden`, o mesmo
 * padrão da tela de ApiDocs). O componente passa o retorno de
 * `isOrderDetailsTabPersistent` ao `forceMount` de cada `TabsContent`,
 * então mudar esta lista muda a tela.
 *
 * Só a Comunicação e Arquivos: a seção de Avisos de WhatsApp guarda
 * rascunho editado, seleção do aviso e imagem personalizada em estado
 * local, e antes da recomposição em abas ela ficava montada o tempo todo.
 * Sem a montagem persistente, trocar de aba e voltar descartava a
 * mensagem digitada sem nenhum aviso. As demais abas são visões derivadas
 * das props do pedido e remontam sem perda.
 */
export const ORDER_DETAILS_PERSISTENT_TABS: readonly OrderDetailsTabValue[] = [
  'comunicacao-arquivos',
] as const;

/** `true` quando o conteúdo da aba deve permanecer montado mesmo inativo. */
export function isOrderDetailsTabPersistent(value: OrderDetailsTabValue): boolean {
  return ORDER_DETAILS_PERSISTENT_TABS.includes(value);
}

/** Estados do seletor de status do cabeçalho (mesmos 4 estados de sempre). */
export const ORDER_STATUS_OPTIONS: readonly { value: OrderStatus; label: string }[] = [
  { value: 'pending', label: 'Pendente' },
  { value: 'in-progress', label: 'Em Produção' },
  { value: 'completed', label: 'Concluído' },
  { value: 'cancelled', label: 'Cancelado' },
] as const;

export interface OrderStatusSelectState {
  /**
   * Única fonte da decisão do cabeçalho: `true` renderiza o seletor de
   * status (sempre habilitado); `false` renderiza o selo somente-leitura.
   */
  editable: boolean;
  /** Motivo exibido quando o status é somente-leitura. */
  hint: string | null;
}

/**
 * Regra completa do seletor de status do cabeçalho: ele usa exatamente a
 * mesma permissão (`canEditOrder`) e o mesmo handler (`onUpdateStatus`) da
 * antiga seção "Atualizar Status", e pedido arquivado é sempre
 * somente-leitura (mesma diretiva de estados da faixa de arquivado).
 */
export function getOrderStatusSelectState(
  canEditOrder: boolean,
  isArchived?: boolean | null,
): OrderStatusSelectState {
  if (isArchived) {
    return {
      editable: false,
      hint: 'Pedido arquivado: o status é somente leitura. Desarquive pelo menu Mais ações para alterar.',
    };
  }
  if (!canEditOrder) {
    return {
      editable: false,
      hint: 'Você não tem permissão de edição para alterar o status deste pedido.',
    };
  }
  return { editable: true, hint: null };
}

/**
 * Texto da data na linha-resumo do cabeçalho: pedido legado sem data de
 * entrega exibe "A combinar" em vez de "Entrega: " vazio.
 */
export function getOrderHeaderDeliveryText(
  deliveryDate: string | null | undefined,
  formatDate: (value: string) => string,
): string {
  return deliveryDate ? formatDate(deliveryDate) : 'A combinar';
}

export type OrderMoreActionId =
  | 'pdf'
  | 'illustrated-note'
  | 'email'
  | 'tracking-link'
  | 'duplicate'
  | 'archive'
  | 'delete';

export interface OrderMoreAction {
  id: OrderMoreActionId;
  label: string;
}

/** Ações reunidas no menu "Mais ações" do rodapé (nenhuma ação se perde). */
export const ORDER_MORE_ACTIONS: readonly OrderMoreAction[] = [
  { id: 'pdf', label: 'Exportar PDF' },
  { id: 'illustrated-note', label: 'Nota Ilustrada' },
  { id: 'email', label: 'Enviar por e-mail' },
  { id: 'tracking-link', label: 'Link do cliente' },
  { id: 'duplicate', label: 'Duplicar pedido' },
  { id: 'archive', label: 'Arquivar pedido' },
  { id: 'delete', label: 'Excluir Pedido' },
] as const;

export interface OrderDetailsTabScrollMetrics {
  /** Posição atual de rolagem horizontal do contêiner da faixa de abas. */
  scrollLeft: number;
  /** Largura visível do contêiner. */
  clientWidth: number;
  /** Largura total do conteúdo rolável do contêiner. */
  scrollWidth: number;
  /**
   * Distância da borda esquerda do gatilho ativo até a borda esquerda da
   * área visível do contêiner (retângulos de `getBoundingClientRect`).
   */
  triggerOffsetLeft: number;
  /** Largura do gatilho ativo. */
  triggerWidth: number;
}

/**
 * Posição de rolagem que CENTRALIZA a aba ativa na faixa de abas.
 *
 * A faixa esconde a barra de rolagem nativa (utility `scrollbar-none`) e
 * rola por toque/arrastar; sem a barra, é esta conta que garante que a aba
 * selecionada nunca fique cortada fora da vista no mobile. Retorna `null`
 * quando a faixa não transborda (nada a rolar); o resultado é limitado ao
 * intervalo rolável `[0, scrollWidth - clientWidth]`.
 */
export function getOrderDetailsTabScrollLeft(metrics: OrderDetailsTabScrollMetrics): number | null {
  if (metrics.scrollWidth <= metrics.clientWidth) return null;
  const maxScrollLeft = metrics.scrollWidth - metrics.clientWidth;
  const centered =
    metrics.scrollLeft + metrics.triggerOffsetLeft - (metrics.clientWidth - metrics.triggerWidth) / 2;
  return Math.min(Math.max(centered, 0), maxScrollLeft);
}
