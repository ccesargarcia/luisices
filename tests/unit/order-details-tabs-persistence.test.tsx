// @vitest-environment jsdom
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/app/components/ui/tabs';
import {
  isOrderDetailsTabPersistent,
  type OrderDetailsTabValue,
} from '../../src/app/utils/orderDetailsTabs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

/**
 * Reproduz a fiação do OrderDetailsDialog: cada TabsContent recebe o
 * `forceMount` derivado de `isOrderDetailsTabPersistent(valor)` + a classe
 * de ocultação do painel inativo. A caixa de rascunho é um input não controlado — o texto
 * vive no nó do DOM, então ele só sobrevive à troca de aba se o painel
 * permanecer montado (o mesmo estado local que a seção de Avisos de
 * WhatsApp usa para rascunho, seleção e imagem personalizada).
 */
function Harness() {
  const [tab, setTab] = useState<OrderDetailsTabValue>('comunicacao-arquivos');
  return (
    <>
      <button data-testid="goto-resumo" onClick={() => setTab('resumo')}>
        Ir para Resumo
      </button>
      <button data-testid="goto-comunicacao" onClick={() => setTab('comunicacao-arquivos')}>
        Ir para Comunicação
      </button>
      <Tabs value={tab} onValueChange={(value) => setTab(value as OrderDetailsTabValue)}>
        <TabsList aria-label="Seções dos detalhes do pedido">
          <TabsTrigger value="resumo">Resumo</TabsTrigger>
          <TabsTrigger value="comunicacao-arquivos">Comunicação e Arquivos</TabsTrigger>
        </TabsList>
        <TabsContent
          value="resumo"
          forceMount={isOrderDetailsTabPersistent('resumo') ? true : undefined}
          className="data-[state=inactive]:hidden"
        >
          <p>painel-resumo</p>
        </TabsContent>
        <TabsContent
          value="comunicacao-arquivos"
          forceMount={isOrderDetailsTabPersistent('comunicacao-arquivos') ? true : undefined}
          className="data-[state=inactive]:hidden"
        >
          <input data-testid="draft" aria-label="Rascunho do aviso" />
        </TabsContent>
      </Tabs>
    </>
  );
}

function mount() {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(<Harness />));
}

const click = (testId: string) =>
  act(() => {
    document
      .querySelector(`[data-testid="${testId}"]`)!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

const draftInput = () =>
  document.querySelector<HTMLInputElement>('[data-testid="draft"]');

const draftPanel = () => draftInput()?.closest('[role="tabpanel"]');

describe('modal de detalhes — persistência do rascunho dos avisos entre abas', () => {
  it('rascunho digitado sobrevive a ir para outra aba e voltar', () => {
    mount();
    const input = draftInput();
    expect(input).not.toBeNull();
    act(() => {
      input!.value = 'Sua encomenda ficou pronta!';
    });

    click('goto-resumo');
    // Painel da Comunicação continua montado, apenas inativo/oculto.
    expect(draftInput()).not.toBeNull();
    expect(draftPanel()?.getAttribute('data-state')).toBe('inactive');
    expect(draftInput()!.value).toBe('Sua encomenda ficou pronta!');

    click('goto-comunicacao');
    expect(draftPanel()?.getAttribute('data-state')).toBe('active');
    expect(draftInput()!.value).toBe('Sua encomenda ficou pronta!');
  });

  it('aba sem montagem persistente desmonta o conteúdo ao ficar inativa', () => {
    mount();
    expect(document.body.textContent).not.toContain('painel-resumo');

    click('goto-resumo');
    expect(document.body.textContent).toContain('painel-resumo');

    click('goto-comunicacao');
    expect(document.body.textContent).not.toContain('painel-resumo');
  });
});
