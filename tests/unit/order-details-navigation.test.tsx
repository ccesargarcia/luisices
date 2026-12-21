// @vitest-environment jsdom
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/app/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../src/app/components/ui/select';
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
 * Regressão da navegação das seções do modal de detalhes (correção de
 * 2026-12-21): a faixa de abas rolável na horizontal foi aposentada porque,
 * no celular, era preciso varrer a faixa de lado para alcançar as seções —
 * contra a responsividade do modal (relato em vídeo do Caio). Abaixo de
 * `lg`, quem navega é um menu suspenso (Select); em `lg`+, a faixa ocupa a
 * largura total sem contêiner rolável.
 *
 * Este harness reproduz a fiação EXATA do OrderDetailsDialog: um único
 * `activeTab` controlado dirige os dois formatos (o suspenso por
 * `value`/`onValueChange`, a faixa pelo Radix Tabs), e cada `TabsContent`
 * recebe o `forceMount` de `isOrderDetailsTabPersistent` + a classe de
 * ocultação do painel inativo — a mesma que preserva o rascunho dos Avisos
 * de WhatsApp na aba Comunicação e Arquivos. O jsdom não resolve media
 * query, então os dois controles coexistem no DOM: a troca entre eles é
 * só por CSS (`lg:hidden` × `hidden lg:flex`), travada nos testes de fonte
 * de `order-details-tabs.test.ts`.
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
        <div className="lg:hidden">
          <Select
            value={activeTab}
            onValueChange={(value) => setActiveTab(value as OrderDetailsTabValue)}
          >
            <SelectTrigger className="min-h-11 w-full" aria-label="Seção do pedido">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ORDER_DETAILS_TABS.map((tab) => (
                <SelectItem key={tab.value} value={tab.value} className="min-h-11">
                  {tab.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <TabsList className="hidden h-11 w-full lg:flex" aria-label="Seções dos detalhes do pedido">
          {ORDER_DETAILS_TABS.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} className="min-h-11 flex-1 px-3 whitespace-nowrap">
              {tab.label}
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

const pev = (type: string, init: any = {}) =>
  new (globalThis as any).PointerEvent(type, {
    bubbles: true,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    ctrlKey: false,
    ...init,
  });

const selectTrigger = () => document.querySelector('[aria-label="Seção do pedido"]');

const panels = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tabpanel"]'));

const panelWithText = (text: string) => panels().find((p) => p.textContent?.includes(text));

const draftInput = () => document.querySelector<HTMLInputElement>('[data-testid="draft"]');

const draftPanel = () => draftInput()?.closest('[role="tabpanel"]');

/** Abre o menu suspenso e escolhe a seção pelo rótulo (sequência real de ponteiro, como no uso). */
async function chooseSection(label: string) {
  const trigger = selectTrigger();
  expect(trigger, 'gatilho do menu suspenso de seções').toBeTruthy();
  await act(async () => {
    trigger!.dispatchEvent(pev('pointerdown'));
  });
  const item = Array.from(document.querySelectorAll('[data-slot="select-item"]')).find(
    (el) => el.textContent?.trim() === label,
  );
  expect(item, `item "${label}" do menu suspenso`).toBeTruthy();
  await act(async () => {
    item!.dispatchEvent(pev('pointerdown'));
    item!.dispatchEvent(pev('pointerup'));
    item!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

describe('modal de detalhes — navegação das seções (menu suspenso × faixa)', () => {
  it('ao abrir, o conteúdo da aba ativa está montado e visível, e o suspenso mostra a seção atual', () => {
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

    // O valor exibido no menu suspenso é o nome da seção ativa.
    expect(selectTrigger()!.textContent).toContain('Resumo');
  });

  it('trocar a seção pelo menu suspenso muda o painel exibido', async () => {
    mount();

    await chooseSection('Pagamentos');

    const pagamentos = panelWithText('dados-pagamentos');
    expect(pagamentos).toBeDefined();
    expect(pagamentos!.getAttribute('data-state')).toBe('active');
    expect(pagamentos!.hasAttribute('hidden')).toBe(false);
    expect(panelWithText('dados-resumo')).toBeUndefined();
    expect(selectTrigger()!.textContent).toContain('Pagamentos');
  });

  it('rascunho da Comunicação sobrevive a sair e voltar pelo menu suspenso', async () => {
    mount();

    await chooseSection('Comunicação e Arquivos');
    const input = draftInput();
    expect(input).not.toBeNull();
    expect(draftPanel()!.getAttribute('data-state')).toBe('active');
    act(() => {
      input!.value = 'Sua encomenda ficou pronta!';
    });

    await chooseSection('Resumo');
    // Painel da Comunicação continua montado, apenas inativo/oculto.
    expect(draftInput()).not.toBeNull();
    expect(draftPanel()!.getAttribute('data-state')).toBe('inactive');
    expect(draftInput()!.value).toBe('Sua encomenda ficou pronta!');

    await chooseSection('Comunicação e Arquivos');
    expect(draftPanel()!.getAttribute('data-state')).toBe('active');
    expect(draftInput()!.value).toBe('Sua encomenda ficou pronta!');
  });

  it('a faixa (lg+) dirige o MESMO estado: clicar numa aba reflete no menu suspenso', async () => {
    mount();

    const trigger = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (el) => el.textContent?.trim() === 'Produção e Entrega',
    );
    expect(trigger).toBeDefined();
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    const producao = panelWithText('dados-producao-entrega');
    expect(producao).toBeDefined();
    expect(producao!.getAttribute('data-state')).toBe('active');
    expect(selectTrigger()!.textContent).toContain('Produção e Entrega');
  });
});
