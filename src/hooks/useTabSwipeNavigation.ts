import { useEffect, useRef } from 'react';
import {
  SWIPE_ENTRY_OFFSET_PX,
  getSwipeDirection,
  getSwipeEffectiveDx,
  resolveSwipeTargetIndex,
} from '../app/utils/orderDetailsSwipe';

/**
 * Navegação por deslize horizontal (swipe) entre as abas de um `Tabs`
 * do Radix — efeito pager, como nos apps nativos: o painel ativo
 * acompanha o dedo e, ao soltar além do limiar, a seção vizinha entra;
 * abaixo do limiar, o painel volta (snap back). Nasce para o modal de
 * detalhes do pedido (pedido do Caio, 2026-12-21: trocar de seção
 * arrastando o conteúdo, sem depender só do clique nas abas — o clique
 * continua funcionando exatamente como antes, e a faixa reflete a
 * troca porque o gesto passa pelo MESMO estado das abas).
 *
 * Decisões de desenho:
 *
 * - **Só toque (e caneta).** Eventos de mouse são ignorados na largada:
 *   no desktop, arrastar com o mouse é seleção de texto e gesto de
 *   outras superfícies (e o trackpad nem gera eventos de ponteiro de
 *   arraste) — forçar o pager ali ficaria estranho. Quem usa toque,
 *   em qualquer tela, ganha o gesto; o desktop segue com clique e
 *   teclado, intocados.
 * - **Um painel por vez, como o Radix já monta.** Renderizar o vizinho
 *   lado a lado durante o arraste exigiria abandonar a montagem de um
 *   painel do Radix (só a aba persistente fica montada) e criar uma
 *   segunda área rolável horizontal — justamente a composição de
 *   roladores aninhados que já falhou de pintura nesta gaveta. Então o
 *   painel ATUAL acompanha o dedo (translateX); no encaixe ele sai e o
 *   vizinho assenta a partir de um deslocamento curto no sentido do
 *   gesto. A troca em si é o `onValueChange` de sempre.
 * - **A rolagem vertical manda.** Os painéis e a região declaram
 *   `touch-action: pan-y` (classe `touch-pan-y`): a rolagem vertical
 *   continua nativa do navegador e só o movimento horizontal chega ao
 *   script como eventos de ponteiro. Por cima disso, a trava de
 *   direção de `orderDetailsSwipe` só engata o deslize quando a
 *   intenção horizontal é inequívoca (|dx| > |dy| após 10px); qualquer
 *   outra coisa é rolagem e o hook se retira sem tocar em nada.
 * - **Controles não são sequestrados.** O gesto nunca engata quando o
 *   toque nasce em campo de formulário (input, textarea, select
 *   nativo), área editável, controle deslizante, gatilho de Select do
 *   Radix (que abre no toque), elemento marcado com
 *   `data-swipe-ignore` ou dentro de um rolador horizontal interno
 *   (que é dono do gesto horizontal dele) — selecionar texto na caixa
 *   de mensagem dos avisos, por exemplo, nunca vira troca de seção.
 *   Botões e links PODEM iniciar o deslize (é o conteúdo da aba), mas,
 *   se o gesto engata, o clique que o navegador dispararia ao soltar é
 *   suprimido (captura, uma única vez): arrastar a partir de um botão
 *   troca de seção sem acioná-lo, e tocar sem arrastar aciona o botão
 *   normalmente, porque sem engate não há supressão.
 * - **Pontas com resistência e snap:** nas extremidades o painel
 *   acompanha com resistência e sempre volta; nunca há tela vazia.
 * - **A intenção mais recente vence:** entre a soltura do deslize e o
 *   fim da animação de saída, a troca está apenas PENDENTE. Se nesse
 *   intervalo a aba mudar por outro caminho — toque na faixa (que
 *   fica fora da região do gesto e chama o mesmo estado sem passar
 *   por este hook) ou troca programática — a navegação pendente é
 *   cancelada e vale a seleção nova; sem isso, a conclusão do deslize
 *   pousaria por cima do toque do usuário. Para distinguir "a aba
 *   mudou porque o deslize pousou" de "mudou por outro caminho", o
 *   hook marca SINCRONAMENTE a troca que ele mesmo dispara (antes de
 *   chamar o `onValueChange`): efeitos passivos do React podem rodar
 *   depois de um gesto seguinte já ter armado outra navegação, então
 *   a decisão de cancelar não pode depender da ordem em que os
 *   efeitos de cada troca executam — só da marca, gravada no ato.
 *
 * O estado do gesto vive em refs (nenhum re-render durante o arraste)
 * e o transform é escrito direto no elemento do painel ativo —
 * localizado por `[data-slot="tabs-content"][data-state="active"]`
 * dentro da região —, fora do caminho de renderização do React.
 */

const SWIPE_BLOCKED_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[role="slider"]',
  '[data-slot="select-trigger"]',
  '[data-swipe-ignore]',
].join(',');

/**
 * O toque nasceu num elemento que é dono do próprio gesto horizontal
 * (ou de manipulação de texto/seleção)? Nesse caso o deslize de seção
 * não pode engatar. Exportado para teste.
 */
export function isSwipeBlockedTarget(target: EventTarget | null, region: HTMLElement): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest(SWIPE_BLOCKED_SELECTOR)) return true;
  // Rolador horizontal interno (carrossel, faixa rolável): se ele pode
  // rolar de lado, o gesto horizontal é dele, não da navegação.
  let el: Element | null = target;
  while (el && el !== region) {
    const style = window.getComputedStyle(el);
    if (
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      el.scrollWidth > el.clientWidth
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

type GestureState =
  | { phase: 'idle' }
  | { phase: 'candidate'; pointerId: number; startX: number; startY: number }
  | { phase: 'ignored'; pointerId: number }
  | {
      phase: 'engaged';
      pointerId: number;
      startX: number;
      panel: HTMLElement;
      width: number;
    }
  | { phase: 'settling' };

const EXIT_DURATION_MS = 200;
const SNAP_DURATION_MS = 240;
const ENTRY_DURATION_MS = 220;
const SETTLE_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';

export interface TabSwipeNavigation {
  // Tipagem compatível com @types/react 18 (produção): lá, RefObject<T> já
  // tem `current: T | null`; a forma `RefObject<T | null>` dos types do
  // React 19 não é atribuível ao `ref` de um elemento. Runtime idêntico.
  regionRef: React.RefObject<HTMLDivElement>;
  handlers: {
    onPointerDown: React.PointerEventHandler<HTMLDivElement>;
    onPointerMove: React.PointerEventHandler<HTMLDivElement>;
    onPointerUp: React.PointerEventHandler<HTMLDivElement>;
    onPointerCancel: React.PointerEventHandler<HTMLDivElement>;
    onClickCapture: React.MouseEventHandler<HTMLDivElement>;
  };
}

export function useTabSwipeNavigation<T extends string>(options: {
  values: readonly T[];
  value: T;
  onValueChange: (value: T) => void;
}): TabSwipeNavigation {
  const { values, value, onValueChange } = options;
  const regionRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<GestureState>({ phase: 'idle' });
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const generationRef = useRef(0);
  // Destino da troca que o deslize já decidiu mas ainda não pousou
  // (janela da animação de saída). Enquanto ele está de pé, uma troca
  // de aba por outro caminho cancela a navegação pendente.
  const pendingTargetRef = useRef<T | null>(null);
  // Marca da última troca disparada pelo próprio hook, gravada de
  // forma síncrona no ato do disparo (antes do `onValueChange`): é
  // ela que o efeito de observação reconhece como "pouso do deslize",
  // mesmo se o efeito só rodar depois de gestos seguintes.
  const ownNavigationRef = useRef<T | null>(null);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      if (suppressTimerRef.current) window.clearTimeout(suppressTimerRef.current);
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    };
  }, []);

  const findActivePanel = (): HTMLElement | null =>
    regionRef.current?.querySelector<HTMLElement>(
      '[data-slot="tabs-content"][data-state="active"]',
    ) ?? null;

  const clearPanelInlineStyles = (panel: HTMLElement) => {
    panel.style.transform = '';
    panel.style.transition = '';
    panel.style.willChange = '';
  };

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /**
   * Anima o painel até `x` e chama `done` uma única vez — pelo
   * `transitionend` do transform ou pela rede de segurança do timer
   * (jsdom e alguns navegadores não disparam transitionend de forma
   * confiável). `generation` invalida conclusões de gestos superados.
   */
  const animatePanelTo = (
    panel: HTMLElement,
    x: number,
    durationMs: number,
    generation: number,
    done: () => void,
  ) => {
    if (durationMs <= 0) {
      panel.style.transition = 'none';
      panel.style.transform = `translate3d(${x}px, 0, 0)`;
      done();
      return;
    }
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      panel.removeEventListener('transitionend', onTransitionEnd);
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      if (generationRef.current === generation) done();
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.propertyName === 'transform') finish();
    };
    panel.addEventListener('transitionend', onTransitionEnd);
    settleTimerRef.current = window.setTimeout(finish, durationMs + 80);
    panel.style.transition = `transform ${durationMs}ms ${SETTLE_EASING}`;
    panel.style.transform = `translate3d(${x}px, 0, 0)`;
  };

  const armClickSuppression = () => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current) window.clearTimeout(suppressTimerRef.current);
    // Se nenhum clique vier (soltura fora de qualquer controle), a
    // trava expira sozinha para nunca engolir um toque posterior.
    suppressTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 500);
  };

  const applyDrag = (panel: HTMLElement, startX: number, clientX: number) => {
    const index = values.indexOf(value);
    const effectiveDx = getSwipeEffectiveDx(clientX - startX, index, values.length);
    // Arredonda a casa de centésimos: a resistência gera dízimas
    // (180 × 0.35 = 62.999…) que não podem vazar para o estilo.
    const rounded = Math.round(effectiveDx * 100) / 100;
    panel.style.transform = `translate3d(${rounded}px, 0, 0)`;
  };

  /**
   * Um toque novo durante o encaixe (saída/entrada de painel) interrompe
   * a animação em vez de ser ignorado: quem desliza de volta rápido não
   * pode encontrar a navegação "surda". A geração invalida as conclusões
   * pendentes, os estilos inline são limpos e o gesto novo começa do
   * estado em que a troca já tiver sido aplicada (ou não).
   */
  const interruptSettle = () => {
    generationRef.current += 1;
    pendingTargetRef.current = null;
    if (settleTimerRef.current) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    regionRef.current
      ?.querySelectorAll<HTMLElement>('[data-slot="tabs-content"]')
      .forEach(clearPanelInlineStyles);
    stateRef.current = { phase: 'idle' };
  };

  /**
   * Seleção por outro caminho durante a saída cancela a navegação
   * pendente do deslize. A faixa de abas fica FORA da região do gesto
   * e chama o mesmo estado sem passar por este hook, então o
   * cancelamento enxerga o toque (ou a troca programática) observando
   * a mudança de `value` — com dois cuidados de ordem:
   *
   * - Se a troca é a marca do próprio hook (`ownNavigationRef`), foi
   *   o deslize que pousou: consome a marca e não cancela nada. A
   *   marca é gravada sincronamente no disparo, então este
   *   reconhecimento vale mesmo quando o efeito roda tarde, depois de
   *   um gesto seguinte já ter armado outra navegação pendente —
   *   depender de "qual troca o efeito viu antes" cancelaria o gesto
   *   novo por engano (regressão provada em teste sob carga).
   * - Se a troca difere do destino pendente e não é a marca, quem
   *   chegou por último é a intenção válida: o encaixe morre aqui (a
   *   geração invalida a conclusão agendada). Troca para o próprio
   *   destino pendente (toque na aba de destino) não cancela: o
   *   deslize pousa nela de qualquer forma.
   */
  useEffect(() => {
    if (ownNavigationRef.current === value) {
      ownNavigationRef.current = null;
      return;
    }
    const pendingTarget = pendingTargetRef.current;
    if (pendingTarget === null || pendingTarget === value) return;
    interruptSettle();
  }, [value]);

  const finishGesture = (pointerId: number, clientX: number, cancelled: boolean) => {
    const state = stateRef.current;
    if (state.phase === 'candidate' || state.phase === 'ignored') {
      if (state.pointerId === pointerId) stateRef.current = { phase: 'idle' };
      return;
    }
    if (state.phase !== 'engaged' || state.pointerId !== pointerId) return;

    const { panel, width, startX } = state;
    const index = values.indexOf(value);
    const generation = ++generationRef.current;
    stateRef.current = { phase: 'settling' };

    // Gesto que engatou = arraste deliberado: o clique da soltura não
    // pode acionar o controle onde o dedo pousou. No cancelamento do
    // navegador (pointercancel) nenhum clique é disparado.
    if (!cancelled) armClickSuppression();

    const target = cancelled
      ? null
      : resolveSwipeTargetIndex(clientX - startX, width, index, values.length);
    const reduced = prefersReducedMotion();

    if (target === null) {
      animatePanelTo(panel, 0, reduced ? 0 : SNAP_DURATION_MS, generation, () => {
        clearPanelInlineStyles(panel);
        stateRef.current = { phase: 'idle' };
      });
      return;
    }

    const direction = target > index ? 1 : -1;
    const exitX = direction === 1 ? -width : width;
    // A troca está decidida, mas só pousa no fim da saída: até lá ela
    // é pendente e uma seleção por outro caminho pode cancelá-la
    // (ver o efeito que observa `value`).
    pendingTargetRef.current = values[target];
    animatePanelTo(panel, exitX, reduced ? 0 : EXIT_DURATION_MS, generation, () => {
      // A troca acontece com o painel antigo ainda fora da tela: ele é
      // ocultado/desmontado já transformado, então nenhum quadro o
      // mostra de volta ao lugar antes da limpeza do estilo. A marca
      // do próprio hook é gravada ANTES de disparar a troca e o
      // destino deixa de ser pendente no mesmo ato: daqui em diante a
      // navegação já pousou (a animação de entrada é só assentamento)
      // e nenhuma seleção por outro caminho deve ser cancelada por
      // causa dela — nem o efeito desta troca pode confundir o pouso
      // com uma seleção externa, por mais tarde que ele rode.
      ownNavigationRef.current = values[target];
      onValueChange(values[target]);
      pendingTargetRef.current = null;
      clearPanelInlineStyles(panel);
      requestAnimationFrame(() => {
        if (generationRef.current !== generation) return;
        const nextPanel = findActivePanel();
        if (!nextPanel || nextPanel === panel) {
          stateRef.current = { phase: 'idle' };
          return;
        }
        const fromX = direction === 1 ? SWIPE_ENTRY_OFFSET_PX : -SWIPE_ENTRY_OFFSET_PX;
        nextPanel.style.willChange = 'transform';
        nextPanel.style.transition = 'none';
        nextPanel.style.transform = `translate3d(${fromX}px, 0, 0)`;
        // Registra o ponto de partida antes de animar a entrada.
        void nextPanel.getBoundingClientRect();
        animatePanelTo(nextPanel, 0, reduced ? 0 : ENTRY_DURATION_MS, generation, () => {
          clearPanelInlineStyles(nextPanel);
          stateRef.current = { phase: 'idle' };
        });
      });
    });
  };

  const handlers: TabSwipeNavigation['handlers'] = {
    onPointerDown: (event) => {
      // Só toque e caneta: mouse fica fora (ver decisões no cabeçalho).
      if (event.pointerType === 'mouse' || event.button > 0) return;
      if (stateRef.current.phase === 'engaged') return;
      if (stateRef.current.phase === 'settling') interruptSettle();
      const region = regionRef.current;
      if (!region) return;
      if (isSwipeBlockedTarget(event.target, region)) {
        stateRef.current = { phase: 'ignored', pointerId: event.pointerId };
        return;
      }
      stateRef.current = {
        phase: 'candidate',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      };
    },
    onPointerMove: (event) => {
      const state = stateRef.current;
      if (state.phase === 'candidate') {
        if (event.pointerId !== state.pointerId) return;
        const direction = getSwipeDirection(
          event.clientX - state.startX,
          event.clientY - state.startY,
        );
        if (direction === null) return;
        if (direction === 'vertical') {
          // A rolagem venceu: o hook se retira até o fim deste toque.
          stateRef.current = { phase: 'ignored', pointerId: state.pointerId };
          return;
        }
        const panel = findActivePanel();
        if (!panel) {
          stateRef.current = { phase: 'ignored', pointerId: state.pointerId };
          return;
        }
        stateRef.current = {
          phase: 'engaged',
          pointerId: state.pointerId,
          startX: state.startX,
          panel,
          width: panel.clientWidth,
        };
        panel.style.willChange = 'transform';
        applyDrag(panel, state.startX, event.clientX);
        return;
      }
      if (state.phase === 'engaged' && event.pointerId === state.pointerId) {
        applyDrag(state.panel, state.startX, event.clientX);
      }
    },
    onPointerUp: (event) => finishGesture(event.pointerId, event.clientX, false),
    onPointerCancel: (event) => finishGesture(event.pointerId, event.clientX, true),
    onClickCapture: (event) => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      if (suppressTimerRef.current) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      event.preventDefault();
      event.stopPropagation();
    },
  };

  return { regionRef, handlers };
}
