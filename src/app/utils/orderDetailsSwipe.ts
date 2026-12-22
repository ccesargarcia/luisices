/**
 * Matemática pura da navegação por deslize horizontal (swipe) entre as
 * seções do modal de detalhes do pedido — pedido do Caio (2026-12-21):
 * "Os botões de resumo, pagamento, etc. poderia ter o efeito de
 * arrastar? Ao invés de clicar nele".
 *
 * O gesto vive no hook `useTabSwipeNavigation` (eventos de ponteiro,
 * transform do painel, supressão do clique); aqui ficam só as decisões
 * numéricas, testáveis sem DOM:
 *
 * - **Trava de direção (direction lock):** o gesto só se declara
 *   horizontal depois de `SWIPE_DIRECTION_LOCK_PX` de movimento E com
 *   |dx| estritamente maior que |dy|. Empate ou maioria vertical =
 *   rolagem — a rolagem vertical da aba nunca é sequestrada, nem
 *   começando no meio da tela.
 * - **Limiar de troca:** soltar além de ~22% da largura do painel
 *   (com piso e teto em px) troca para a seção vizinha; abaixo disso o
 *   painel volta (snap back).
 * - **Pontas com resistência:** na primeira seção, arrastar para a
 *   direita (e na última, para a esquerda) não troca nada — o painel
 *   acompanha o dedo com resistência (`SWIPE_EDGE_RESISTANCE`) e volta
 *   ao soltar. Sem tela vazia, sem seção fantasma.
 */

/** Distância (px) até a trava de direção se declarar. */
export const SWIPE_DIRECTION_LOCK_PX = 10;

/** Fração do deslocamento aplicada ao arrastar "para fora" nas pontas. */
export const SWIPE_EDGE_RESISTANCE = 0.35;

/** Deslocamento inicial (px) do painel novo ao assentar após a troca. */
export const SWIPE_ENTRY_OFFSET_PX = 28;

export type SwipeDirection = 'horizontal' | 'vertical';

/**
 * Decide a direção do gesto a partir do deslocamento acumulado.
 * Retorna `null` enquanto o dedo não andou o bastante para declarar
 * direção nenhuma. A rolagem vence empates: horizontal exige |dx| > |dy|.
 */
export function getSwipeDirection(dx: number, dy: number): SwipeDirection | null {
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  if (Math.max(absDx, absDy) < SWIPE_DIRECTION_LOCK_PX) return null;
  return absDx > absDy ? 'horizontal' : 'vertical';
}

/** Limiar (px) de deslocamento para a soltura trocar de seção. */
export function getSwipeSwitchThreshold(panelWidth: number): number {
  return Math.round(Math.min(96, Math.max(48, panelWidth * 0.22)));
}

/**
 * Deslocamento efetivo aplicado ao painel durante o arraste: integral
 * no miolo e em direção à seção vizinha; com resistência ao arrastar
 * para fora nas pontas (primeira seção → direita; última → esquerda).
 */
export function getSwipeEffectiveDx(dx: number, index: number, count: number): number {
  const outwardAtStart = index <= 0 && dx > 0;
  const outwardAtEnd = index >= count - 1 && dx < 0;
  return outwardAtStart || outwardAtEnd ? dx * SWIPE_EDGE_RESISTANCE : dx;
}

/**
 * Índice da seção de destino ao soltar, ou `null` para voltar (snap
 * back): deslocamento abaixo do limiar, gesto para fora nas pontas ou
 * aba única nunca trocam.
 */
export function resolveSwipeTargetIndex(
  dx: number,
  panelWidth: number,
  index: number,
  count: number,
): number | null {
  if (count <= 1 || index < 0) return null;
  if (Math.abs(dx) < getSwipeSwitchThreshold(panelWidth)) return null;
  const target = dx < 0 ? index + 1 : index - 1;
  return target >= 0 && target < count ? target : null;
}
