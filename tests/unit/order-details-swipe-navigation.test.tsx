// @vitest-environment jsdom
/**
 * Navegação por deslize horizontal (swipe) entre as seções do modal de
 * detalhes do pedido — pedido do Caio (2026-12-21): "Os botões de
 * resumo, pagamento, etc. poderia ter o efeito de arrastar? Ao invés de
 * clicar nele".
 *
 * Camadas provadas aqui:
 * 1) Matemática pura (`orderDetailsSwipe`): trava de direção (a rolagem
 *    vence empates e maiorias verticais), limiar de troca, resistência
 *    nas pontas e índice de destino.
 * 2) Alvos bloqueados (`isSwipeBlockedTarget`): campos de formulário,
 *    gatilho de Select, slider, `data-swipe-ignore` e rolador
 *    horizontal interno nunca iniciam o gesto; botão e conteúdo comum
 *    podem iniciar.
 * 3) O hook renderizado (`useTabSwipeNavigation`) com painéis que
 *    imitam o contrato do Radix (`data-slot="tabs-content"` +
 *    `data-state`): arraste longo troca, curto volta, vertical não
 *    engata, ponta resiste e não troca, arraste a partir de botão troca
 *    SEM disparar o clique dele, toque simples no botão dispara, mouse
 *    é ignorado.
 * 4) Travas de fonte: a região do gesto no diálogo envolve só os
 *    painéis, com `touch-pan-y` na região e nos 4 painéis.
 * 5) Corrida do encaixe: com a navegação do deslize pendente (janela
 *    da animação de saída), uma seleção por fora — toque na faixa,
 *    que vive fora da região e chama o mesmo estado — cancela a troca
 *    pendente e vence; sem interferência, o deslize pousa na vizinha.
 *
 * A geometria real (painel acompanhando o dedo com eventos de toque
 * de verdade, nos dois tamanhos de tela) é provada com Playwright à
 * parte; aqui o jsdom não tem layout (`clientWidth` é simulado).
 */
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SWIPE_DIRECTION_LOCK_PX,
  SWIPE_EDGE_RESISTANCE,
  getSwipeDirection,
  getSwipeEffectiveDx,
  getSwipeSwitchThreshold,
  resolveSwipeTargetIndex,
} from '../../src/app/utils/orderDetailsSwipe';
import {
  isSwipeBlockedTarget,
  useTabSwipeNavigation,
} from '../../src/hooks/useTabSwipeNavigation';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

class TestPointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  constructor(type: string, init: ConstructorParameters<typeof MouseEvent>[1] & { pointerId?: number; pointerType?: string } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'touch';
  }
}
(globalThis as any).PointerEvent = TestPointerEvent;
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

describe('matemática do deslize — trava de direção', () => {
  it('abaixo da trava, nenhuma direção é declarada', () => {
    expect(getSwipeDirection(0, 0)).toBeNull();
    expect(getSwipeDirection(SWIPE_DIRECTION_LOCK_PX - 1, 0)).toBeNull();
    expect(getSwipeDirection(0, -(SWIPE_DIRECTION_LOCK_PX - 1))).toBeNull();
  });

  it('horizontal exige |dx| estritamente maior que |dy|', () => {
    expect(getSwipeDirection(-40, 10)).toBe('horizontal');
    expect(getSwipeDirection(40, -39)).toBe('horizontal');
    expect(getSwipeDirection(10, -40)).toBe('vertical');
    // Empate é da rolagem: começar a rolar na diagonal não troca de seção.
    expect(getSwipeDirection(30, 30)).toBe('vertical');
    expect(getSwipeDirection(-30, -30)).toBe('vertical');
  });
});

describe('matemática do deslize — limiar, resistência e destino', () => {
  it('o limiar é ~22% da largura do painel, com piso de 48 e teto de 96', () => {
    expect(getSwipeSwitchThreshold(100)).toBe(48);
    expect(getSwipeSwitchThreshold(360)).toBe(79);
    expect(getSwipeSwitchThreshold(1000)).toBe(96);
  });

  it('resistência só ao arrastar para fora nas pontas', () => {
    expect(getSwipeEffectiveDx(100, 0, 4)).toBe(100 * SWIPE_EDGE_RESISTANCE);
    expect(getSwipeEffectiveDx(-100, 3, 4)).toBe(-100 * SWIPE_EDGE_RESISTANCE);
    // Em direção à vizinha, mesmo nas pontas, o dedo é integral.
    expect(getSwipeEffectiveDx(-100, 0, 4)).toBe(-100);
    expect(getSwipeEffectiveDx(100, 3, 4)).toBe(100);
    expect(getSwipeEffectiveDx(100, 1, 4)).toBe(100);
    expect(getSwipeEffectiveDx(-100, 1, 4)).toBe(-100);
  });

  it('destino: abaixo do limiar volta; além, vai à vizinha; nas pontas, nunca sai', () => {
    expect(resolveSwipeTargetIndex(-30, 360, 0, 4)).toBeNull();
    expect(resolveSwipeTargetIndex(-120, 360, 0, 4)).toBe(1);
    expect(resolveSwipeTargetIndex(120, 360, 1, 4)).toBe(0);
    expect(resolveSwipeTargetIndex(120, 360, 0, 4)).toBeNull();
    expect(resolveSwipeTargetIndex(-120, 360, 3, 4)).toBeNull();
    expect(resolveSwipeTargetIndex(-120, 360, 0, 1)).toBeNull();
  });
});

describe('alvos onde o gesto nunca engata', () => {
  function regionWith(inner: string) {
    document.body.innerHTML = `<div id="region">${inner}</div>`;
    return document.getElementById('region')!;
  }

  it('campos de formulário, select, slider e marcados são bloqueados', () => {
    const region = regionWith(`
      <textarea id="ta"></textarea>
      <input id="in" type="text" />
      <button id="sel" data-slot="select-trigger">Tipo de aviso</button>
      <div id="sld" role="slider"></div>
      <div data-swipe-ignore><span id="ign"></span></div>
      <button id="btn">Registrar pagamento</button>
      <p id="txt">conteúdo comum</p>
    `);
    const byId = (id: string) => document.getElementById(id)!;
    expect(isSwipeBlockedTarget(byId('ta'), region)).toBe(true);
    expect(isSwipeBlockedTarget(byId('in'), region)).toBe(true);
    expect(isSwipeBlockedTarget(byId('sel'), region)).toBe(true);
    expect(isSwipeBlockedTarget(byId('sld'), region)).toBe(true);
    expect(isSwipeBlockedTarget(byId('ign'), region)).toBe(true);
    expect(isSwipeBlockedTarget(byId('btn'), region)).toBe(false);
    expect(isSwipeBlockedTarget(byId('txt'), region)).toBe(false);
  });

  it('rolador horizontal interno é dono do gesto dele', () => {
    const region = regionWith('<div id="hscroll"><span id="item">foto</span></div>');
    const scroller = document.getElementById('hscroll')!;
    Object.defineProperty(scroller, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(scroller, 'clientWidth', { value: 300, configurable: true });
    scroller.style.overflowX = 'auto';
    expect(isSwipeBlockedTarget(document.getElementById('item')!, region)).toBe(true);
    // Sem excesso horizontal, o mesmo contêiner não bloqueia.
    Object.defineProperty(scroller, 'scrollWidth', { value: 300, configurable: true });
    expect(isSwipeBlockedTarget(document.getElementById('item')!, region)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Hook renderizado com painéis no contrato do Radix                   */
/* ------------------------------------------------------------------ */

const TAB_VALUES = ['resumo', 'producao', 'pagamentos', 'comunicacao'] as const;

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function SwipeHarness({ onButtonClick }: { onButtonClick: () => void }) {
  const [value, setValue] = useState<(typeof TAB_VALUES)[number]>('resumo');
  const swipe = useTabSwipeNavigation({
    values: TAB_VALUES,
    value,
    onValueChange: (next) => setValue(next),
  });
  return (
    <div ref={swipe.regionRef} {...swipe.handlers} data-testid="region">
      {TAB_VALUES.map((tab) => (
        <div
          key={tab}
          data-slot="tabs-content"
          data-state={tab === value ? 'active' : 'inactive'}
          data-testid={`panel-${tab}`}
        >
          <p>conteúdo de {tab}</p>
          <button type="button" data-testid={`btn-${tab}`} onClick={onButtonClick}>
            ação de {tab}
          </button>
          <textarea data-testid={`ta-${tab}`} defaultValue="rascunho" />
        </div>
      ))}
    </div>
  );
}

function mountHarness(onButtonClick = vi.fn()) {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(<SwipeHarness onButtonClick={onButtonClick} />));
  // jsdom não tem layout: a largura do painel é a da tela de referência.
  document.querySelectorAll('[data-slot="tabs-content"]').forEach((panel) => {
    Object.defineProperty(panel, 'clientWidth', { value: 360, configurable: true });
  });
  return onButtonClick;
}

const region = () => document.querySelector('[data-testid="region"]')!;
const activePanel = () =>
  document.querySelector<HTMLElement>('[data-slot="tabs-content"][data-state="active"]')!;

function pointer(
  target: Element,
  type: string,
  x: number,
  y: number,
  pointerType = 'touch',
) {
  act(() => {
    target.dispatchEvent(
      new TestPointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        pointerId: 7,
        pointerType,
      }),
    );
  });
}

function dragOn(target: Element, fromX: number, toX: number, y = 400, pointerType = 'touch') {
  pointer(target, 'pointerdown', fromX, y, pointerType);
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    pointer(target, 'pointermove', fromX + ((toX - fromX) * i) / steps, y, pointerType);
  }
  pointer(target, 'pointerup', toX, y, pointerType);
}

async function waitForTab(testid: string) {
  await vi.waitFor(
    () => {
      expect(document.querySelector(`[data-testid="${testid}"]`)?.getAttribute('data-state')).toBe(
        'active',
      );
    },
    { timeout: 3000, interval: 40 },
  );
}

describe('hook — comportamento do gesto', () => {
  it('arraste horizontal longo troca para a seção vizinha e o painel acompanha o dedo', async () => {
    mountHarness();
    const panel = activePanel();
    const text = panel.querySelector('p')!;
    pointer(text, 'pointerdown', 300, 400);
    pointer(text, 'pointermove', 240, 402);
    pointer(text, 'pointermove', 180, 401);
    // Durante o arraste, o painel está deslocado com o dedo (dx = -120).
    expect(panel.style.transform).toBe('translate3d(-120px, 0, 0)');
    pointer(text, 'pointerup', 180, 401);
    await waitForTab('panel-producao');
    // Depois do encaixe, nenhum estilo inline sobra no painel novo.
    await vi.waitFor(
      () => {
        expect(activePanel().style.transform).toBe('');
      },
      { timeout: 3000, interval: 40 },
    );
  });

  it('arraste curto volta (snap back) e permanece na seção', async () => {
    mountHarness();
    const panel = activePanel();
    dragOn(panel.querySelector('p')!, 300, 268);
    await new Promise((r) => setTimeout(r, 500));
    expect(activePanel().dataset.testid).toBe('panel-resumo');
    expect(panel.style.transform).toBe('');
  });

  it('arraste vertical não engata: sem transform e sem troca', async () => {
    mountHarness();
    const panel = activePanel();
    const text = panel.querySelector('p')!;
    pointer(text, 'pointerdown', 200, 500);
    pointer(text, 'pointermove', 204, 420);
    pointer(text, 'pointermove', 206, 320);
    expect(panel.style.transform).toBe('');
    pointer(text, 'pointerup', 206, 320);
    await new Promise((r) => setTimeout(r, 300));
    expect(activePanel().dataset.testid).toBe('panel-resumo');
  });

  it('na primeira seção, arrastar para a direita resiste e não troca', async () => {
    mountHarness();
    const panel = activePanel();
    const text = panel.querySelector('p')!;
    pointer(text, 'pointerdown', 100, 400);
    pointer(text, 'pointermove', 280, 400);
    // Resistência de ponta: 180px de dedo viram 63px de painel.
    expect(panel.style.transform).toBe('translate3d(63px, 0, 0)');
    pointer(text, 'pointerup', 280, 400);
    await new Promise((r) => setTimeout(r, 500));
    expect(activePanel().dataset.testid).toBe('panel-resumo');
    expect(panel.style.transform).toBe('');
  });

  it('arraste a partir da caixa de texto nunca engata', async () => {
    mountHarness();
    const panel = activePanel();
    dragOn(panel.querySelector('textarea')!, 300, 120);
    await new Promise((r) => setTimeout(r, 300));
    expect(activePanel().dataset.testid).toBe('panel-resumo');
    expect(panel.style.transform).toBe('');
  });

  it('arraste a partir de um botão troca de seção SEM disparar o clique dele', async () => {
    const onButtonClick = mountHarness();
    const button = activePanel().querySelector('button')!;
    dragOn(button, 300, 150);
    await waitForTab('panel-producao');
    // O navegador dispara o clique na soltura de um arraste: ele é
    // suprimido uma única vez pelo gesto que engatou.
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onButtonClick).not.toHaveBeenCalled();
  });

  it('toque simples no botão (sem arraste) dispara o clique normalmente', () => {
    const onButtonClick = mountHarness();
    const button = activePanel().querySelector('button')!;
    pointer(button, 'pointerdown', 200, 400);
    pointer(button, 'pointerup', 201, 401);
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onButtonClick).toHaveBeenCalledTimes(1);
    expect(activePanel().dataset.testid).toBe('panel-resumo');
  });

  it('mouse é ignorado: arrastar com o mouse não move o painel nem troca', async () => {
    mountHarness();
    const panel = activePanel();
    dragOn(panel.querySelector('p')!, 300, 120, 400, 'mouse');
    await new Promise((r) => setTimeout(r, 300));
    expect(panel.style.transform).toBe('');
    expect(activePanel().dataset.testid).toBe('panel-resumo');
  });

  it('ida e volta: da segunda seção, arrastar para a direita retorna à primeira', async () => {
    mountHarness();
    dragOn(activePanel().querySelector('p')!, 300, 150);
    await waitForTab('panel-producao');
    dragOn(activePanel().querySelector('p')!, 80, 260);
    await waitForTab('panel-resumo');
  });
});

/* ------------------------------------------------------------------ */
/* Corrida: seleção por fora durante o encaixe do deslize              */
/* ------------------------------------------------------------------ */

/**
 * Harness da corrida: a faixa de abas fica FORA da região do gesto e
 * chama o mesmo `setValue` das abas sem passar pelo hook — exatamente
 * como no diálogo real, onde a faixa é o Radix puro e só os painéis
 * são a região do deslize.
 */
function SwipeRaceHarness() {
  const [value, setValue] = useState<(typeof TAB_VALUES)[number]>('resumo');
  const swipe = useTabSwipeNavigation({
    values: TAB_VALUES,
    value,
    onValueChange: (next) => setValue(next),
  });
  return (
    <div>
      <div data-testid="strip">
        {TAB_VALUES.map((tab) => (
          <button
            key={tab}
            type="button"
            data-testid={`strip-${tab}`}
            onClick={() => setValue(tab)}
          >
            {tab}
          </button>
        ))}
      </div>
      <div ref={swipe.regionRef} {...swipe.handlers} data-testid="region">
        {TAB_VALUES.map((tab) => (
          <div
            key={tab}
            data-slot="tabs-content"
            data-state={tab === value ? 'active' : 'inactive'}
            data-testid={`panel-${tab}`}
          >
            <p>conteúdo de {tab}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function mountRaceHarness() {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(<SwipeRaceHarness />));
  document.querySelectorAll('[data-slot="tabs-content"]').forEach((panel) => {
    Object.defineProperty(panel, 'clientWidth', { value: 360, configurable: true });
  });
}

function clickStrip(testid: string) {
  const button = document.querySelector(`[data-testid="${testid}"]`)!;
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('hook — corrida: seleção por fora durante o encaixe do deslize', () => {
  it('toque em outra aba durante a animação de saída cancela a navegação pendente do deslize', async () => {
    mountRaceHarness();
    // Deslize longo de Resumo em direção a Produção; ao soltar, a
    // navegação fica pendente pela janela de encaixe (saída de 200ms).
    dragOn(activePanel().querySelector('p')!, 300, 150);
    // Dentro da janela, o usuário toca em Comunicação na faixa: a
    // intenção mais recente é a dele e tem que vencer.
    clickStrip('strip-comunicacao');
    expect(activePanel().dataset.testid).toBe('panel-comunicacao');
    // Esgotada toda a janela do deslize (saída + entrada), a aba
    // continua a do toque — a navegação pendente NÃO dispara por cima.
    await new Promise((r) => setTimeout(r, 900));
    expect(activePanel().dataset.testid).toBe('panel-comunicacao');
  });

  it('sem interferência, o deslize continua pousando na vizinha', async () => {
    mountRaceHarness();
    dragOn(activePanel().querySelector('p')!, 300, 150);
    await waitForTab('panel-producao');
  });

  it('toque na mesma aba de destino do deslize durante o encaixe mantém o destino', async () => {
    mountRaceHarness();
    dragOn(activePanel().querySelector('p')!, 300, 150);
    clickStrip('strip-producao');
    await new Promise((r) => setTimeout(r, 900));
    expect(activePanel().dataset.testid).toBe('panel-producao');
  });
});

describe('fonte — fiação no diálogo', () => {
  const dialogSource = readFileSync(
    resolve(process.cwd(), 'src/app/components/OrderDetailsDialog.tsx'),
    'utf8',
  );

  it('a região do gesto envolve os painéis e fica dentro do Tabs, fora da faixa', () => {
    const regionIndex = dialogSource.indexOf('data-slot="order-details-swipe-region"');
    expect(regionIndex).toBeGreaterThan(-1);
    expect(regionIndex).toBeGreaterThan(dialogSource.indexOf('</TabsList>'));
    expect(regionIndex).toBeLessThan(dialogSource.indexOf('<TabsContent value="resumo"'));
    expect(dialogSource).toContain('ref={tabSwipe.regionRef}');
    expect(dialogSource).toContain('{...tabSwipe.handlers}');
    expect(dialogSource).toContain('useTabSwipeNavigation');
  });

  it('região e os 4 painéis declaram touch-pan-y (rolagem vertical nativa, horizontal do gesto)', () => {
    const occurrences = dialogSource.match(/touch-pan-y/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(5);
    const contentLines = dialogSource
      .split('\n')
      .filter((line) => line.includes('<TabsContent'));
    expect(contentLines).toHaveLength(4);
    for (const line of contentLines) expect(line).toContain('touch-pan-y');
  });
});
