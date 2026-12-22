// @vitest-environment jsdom
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/app/components/ui/tabs';
import {
  ORDER_DETAILS_TABS,
  DEFAULT_ORDER_DETAILS_TAB,
  isOrderDetailsTabPersistent,
  type OrderDetailsTabValue,
} from '../../src/app/utils/orderDetailsTabs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver =
  (globalThis as any).ResizeObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
for (const name of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'] as const) {
  if (!(Element.prototype as any)[name]) (Element.prototype as any)[name] = () => {};
}

/**
 * Regressão da navegação das seções do modal de detalhes (forma final,
 * decisão do Caio de 2026-12-21): UMA faixa de abas, sempre visível, sem
 * rolagem em nenhum tamanho. A faixa rolável na horizontal foi aposentada
 * (no celular era preciso varrê-la de lado para alcançar as seções —
 * relato em vídeo dele) e o menu suspenso que a substituiu por um dia
 * também saiu: ele preferiu o menu sempre à vista.
 *
 * Este harness reproduz a fiação EXATA do OrderDetailsDialog: um único
 * `activeTab` controlado dirigido só pela faixa (Radix Tabs), cada aba
 * com ¼ da largura, rótulo compacto abaixo de `lg` e completo em `lg`+
 * (os dois renderizados, troca só por CSS — o jsdom não resolve media
 * query, então os dois spans coexistem no DOM e as classes ficam travadas
 * nos testes de fonte de `order-details-tabs.test.ts`), e cada
 * `TabsContent` com o `forceMount` de `isOrderDetailsTabPersistent` + a
 * classe de ocultação do painel inativo — a mesma que preserva o
 * rascunho dos Avisos de WhatsApp na aba Comunicação e Arquivos.
 *
 * O rótulo compacto aparece sempre INTEIRO, numa linha só
 * (`whitespace-nowrap` em todo tamanho): o Caio rejeitou a quebra da
 * palavra em 2 linhas. Quem faz a palavra caber na célula de ¼ no
 * estreito é a tipografia reduzida da faixa (10px, tracking apertado,
 * padding mínimo abaixo de `lg`) — provado com renderização real via
 * Playwright em 360px/390px; aqui ficam travadas as classes.
 */

const PANEL_CLASS =
  'mt-0 min-h-0 space-y-6 overflow-y-auto p-4 sm:p-6 lg:p-7 order-details-scrollbar data-[state=inactive]:hidden';

function Harness() {
  const [activeTab, setActiveTab] = useState<OrderDetailsTabValue>(DEFAULT_ORDER_DETAILS_TAB);
  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => setActiveTab(value as OrderDetailsTabValue)}
      className="flex min-h-0 flex-1 flex-col gap-0"
    >
      <div className="shrink-0 px-4 pt-3 sm:px-6 lg:px-7">
        <TabsList className="h-11 w-full" aria-label="Seções dos detalhes do pedido">
          {ORDER_DETAILS_TABS.map((tab) => (
            <TabsTrigger
              key={tab.value}
              value={tab.value}
              className="min-h-11 min-w-0 flex-1 px-1 text-[10px] tracking-tight whitespace-nowrap text-center lg:px-3 lg:text-xs lg:tracking-tight"
            >
              <span className="lg:hidden">{tab.shortLabel}</span>
              <span className="hidden lg:inline">{tab.label}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>

      <TabsContent value="resumo" forceMount={isOrderDetailsTabPersistent('resumo') ? true : undefined} className={PANEL_CLASS}>
        <p>dados-resumo</p>
      </TabsContent>
      <TabsContent value="producao-entrega" forceMount={isOrderDetailsTabPersistent('producao-entrega') ? true : undefined} className={PANEL_CLASS}>
        <p>dados-producao-entrega</p>
      </TabsContent>
      <TabsContent value="pagamentos" forceMount={isOrderDetailsTabPersistent('pagamentos') ? true : undefined} className={PANEL_CLASS}>
        <p>dados-pagamentos</p>
      </TabsContent>
      <TabsContent value="comunicacao-arquivos" forceMount={isOrderDetailsTabPersistent('comunicacao-arquivos') ? true : undefined} className={PANEL_CLASS}>
        <input data-testid="draft" aria-label="Rascunho do aviso" />
      </TabsContent>
    </Tabs>
  );
}

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

function mount() {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(<Harness />));
}

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const tabs = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'));

/** Aba pelo rótulo completo (o span `hidden lg:inline` de cada gatilho). */
const tabByLabel = (label: string) =>
  tabs().find((el) => Array.from(el.querySelectorAll('span')).some((s) => s.textContent === label));

const panels = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tabpanel"]'));

const panelWithText = (text: string) => panels().find((p) => p.textContent?.includes(text));

const draftInput = () => document.querySelector<HTMLInputElement>('[data-testid="draft"]');

const draftPanel = () => draftInput()?.closest('[role="tabpanel"]');

/** Clica numa aba da faixa (sequência real de eventos, como no uso). */
async function clickTab(label: string) {
  const trigger = tabByLabel(label);
  expect(trigger, `aba "${label}" da faixa`).toBeTruthy();
  await act(async () => {
    trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

describe('modal de detalhes — navegação das seções (faixa visível, sem rolagem)', () => {
  it('ao abrir, o conteúdo da aba ativa está montado e visível, e a faixa mostra as 4 abas', () => {
    mount();

    const resumo = panelWithText('dados-resumo');
    expect(resumo).toBeDefined();
    expect(resumo!.getAttribute('data-state')).toBe('active');
    expect(resumo!.hasAttribute('hidden')).toBe(false);

    // Abas comuns inativas nem montam; a persistente monta oculta (rascunho).
    expect(panelWithText('dados-pagamentos')).toBeUndefined();
    const comunicacao = draftPanel();
    expect(comunicacao).toBeDefined();
    expect(comunicacao!.getAttribute('data-state')).toBe('inactive');
    expect(comunicacao!.className).toContain('data-[state=inactive]:hidden');

    // A faixa é o único controle de navegação: 4 gatilhos, nenhum menu suspenso.
    expect(tabs()).toHaveLength(4);
    expect(document.querySelector('[aria-label="Seção do pedido"]')).toBeNull();
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    const list = document.querySelector('[data-slot="tabs-list"]');
    expect(list).not.toBeNull();
    expect(list!.className).not.toContain('overflow-x-auto');
    expect(tabs()[0].getAttribute('data-state')).toBe('active');
  });

  it('cada aba renderiza o rótulo compacto (abaixo de lg) e o completo (lg+) da mesma fonte', () => {
    mount();

    for (const tab of ORDER_DETAILS_TABS) {
      const trigger = tabByLabel(tab.label);
      expect(trigger, `aba "${tab.label}"`).toBeTruthy();
      const spans = Array.from(trigger!.querySelectorAll('span'));
      // Seleção pela classe, não pelo texto: em Resumo/Pagamentos o rótulo
      // compacto e o completo são o mesmo texto.
      const shortSpan = spans.find((s) => s.className.includes('lg:hidden'));
      const fullSpan = spans.find((s) => s.className.includes('lg:inline'));
      expect(shortSpan, `rótulo compacto de ${tab.value}`).toBeTruthy();
      expect(shortSpan!.textContent).toBe(tab.shortLabel);
      expect(fullSpan, `rótulo completo de ${tab.value}`).toBeTruthy();
      expect(fullSpan!.textContent).toBe(tab.label);
      expect(fullSpan!.className).toContain('hidden');
      // Cada aba ocupa ¼ da faixa e o rótulo vai sempre inteiro, numa
      // linha só: nada de quebra de palavra em 2 linhas.
      expect(trigger!.className).toContain('flex-1');
      expect(trigger!.className).toContain('whitespace-nowrap');
      expect(trigger!.className).not.toContain('whitespace-normal');
      expect(trigger!.className).not.toContain('leading-tight');
      expect(shortSpan!.className).not.toContain('[overflow-wrap:anywhere]');
      // Trava do P2 do Codex (#396), que continua valendo: sem `min-w-0`,
      // o flex-1 respeita a largura mínima intrínseca e as abas
      // transbordam em ~360px. A palavra única ("Comunicação") cabe na
      // célula pela tipografia reduzida no estreito (10px, tracking
      // apertado, padding mínimo) — e no desktop o rótulo COMPLETO
      // também: como o diálogo é limitado a 672px, a célula tem ~151px
      // e o rótulo a 14px media 164px (vazava da pílula); em `lg` a
      // faixa usa 12px com tracking apertado (~139px, cabe com folga).
      // (O layout em si é provado com renderização real via Playwright;
      // aqui ficam travadas as classes que o sustentam.)
      expect(trigger!.className).toContain('min-w-0');
      expect(trigger!.className).toContain('text-[10px]');
      expect(trigger!.className).toContain('tracking-tight');
      expect(trigger!.className).toContain('px-1');
      expect(trigger!.className).toContain('lg:text-xs');
      expect(trigger!.className).toContain('lg:tracking-tight');
      expect(trigger!.className).toContain('lg:px-3');
    }
  });

  it('clicar numa aba da faixa muda o painel exibido', async () => {
    mount();

    await clickTab('Pagamentos');

    const pagamentos = panelWithText('dados-pagamentos');
    expect(pagamentos).toBeDefined();
    expect(pagamentos!.getAttribute('data-state')).toBe('active');
    expect(pagamentos!.hasAttribute('hidden')).toBe(false);
    expect(panelWithText('dados-resumo')).toBeUndefined();
    expect(tabByLabel('Pagamentos')!.getAttribute('data-state')).toBe('active');
  });

  it('rascunho da Comunicação sobrevive a sair e voltar pela faixa', async () => {
    mount();

    await clickTab('Comunicação e Arquivos');
    const input = draftInput();
    expect(input).not.toBeNull();
    expect(draftPanel()!.getAttribute('data-state')).toBe('active');
    act(() => {
      input!.value = 'Sua encomenda ficou pronta!';
    });

    await clickTab('Resumo');
    // Painel da Comunicação continua montado, apenas inativo/oculto.
    expect(draftInput()).not.toBeNull();
    expect(draftPanel()!.getAttribute('data-state')).toBe('inactive');
    expect(draftInput()!.value).toBe('Sua encomenda ficou pronta!');

    await clickTab('Comunicação e Arquivos');
    expect(draftPanel()!.getAttribute('data-state')).toBe('active');
    expect(draftInput()!.value).toBe('Sua encomenda ficou pronta!');
  });
});
