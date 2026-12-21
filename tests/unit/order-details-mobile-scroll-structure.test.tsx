// @vitest-environment jsdom
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
} from '../../src/app/components/ui/responsive-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../src/app/components/ui/tabs';
import { DialogBody } from '../../src/app/components/ui/dialog';
import {
  ORDER_DETAILS_TABS,
  DEFAULT_ORDER_DETAILS_TAB,
  isOrderDetailsTabPersistent,
  type OrderDetailsTabValue,
} from '../../src/app/utils/orderDetailsTabs';

/**
 * Regressão do relato do Caio (2026-12-21, vídeo no dev, celular):
 * ao rolar o modal do pedido (formulário de edição e conteúdo das abas),
 * regiões inteiras ficavam pretas e elementos apareciam deslocados até a
 * rolagem parar — "quando abro o modal os dados ficam desaparecidos".
 *
 * Investigação: o DOM sempre esteve correto (a composição antiga, com
 * `scrollable={false}`, monta o painel ativo visível e o corpo de edição
 * completo — provado por renderização jsdom da estrutura real). A falha é
 * de pintura/composição do Chrome Android: a composição antiga colocava
 * um rolador `overflow-y-auto` aninhado por área (DialogBody na edição,
 * cada TabsContent na visualização) dentro da gaveta do vaul, que carrega
 * `will-change: transform` e transição permanente de transform. Durante a
 * rolagem, os blocos (tiles) desses roladores aninhados não eram
 * repintados; ao parar, tudo reaparecia sem nenhuma mudança de estado.
 *
 * Correção: no mobile o modal volta a rolar num ÚNICO contêiner (fluxo
 * padrão do ResponsiveDialog, sem `scrollable={false}`), com cabeçalho e
 * rodapé `sticky` para continuarem visíveis. No desktop nada muda.
 * Estes testes travam a estrutura: fonte (o diálogo não usa a composição
 * aninhada e usa os sticky) e renderização (um só contêiner rolável
 * envolvendo cabeçalho, abas e rodapé; painel ativo montado e visível).
 *
 * Superfície (2026-12-21, print do Caio): no mobile o diálogo é TELA
 * CHEIA (`fullScreenOnMobile`, opt-in do ResponsiveDialog que só este
 * diálogo usa) — 100% da viewport, sem recorte arredondado no topo, sem
 * painel atrás e sem a alça da folha parcial. As travas daqui são de
 * fonte/estrutura (prop presente, classes de altura cheia, alça ausente
 * no DOM); a geometria em si (altura == viewport) é provada com
 * renderização real via Playwright.
 *
 * Áreas seguras (2026-12-21, review do Codex no PR #398 + pedido do
 * Caio de compatibilidade com qualquer aparelho moderno): a variante de
 * tela cheia recua a superfície nos quatro lados com
 * `env(safe-area-inset-*)` no padding dela — topo (notch/barra de
 * status), baixo (indicador de início), laterais (recorte em paisagem).
 * Sem o recuo do topo, o cabeçalho sticky ficava sob o notch no PWA
 * instalado. As travas: as quatro classes presentes no DOM da variante
 * e na fonte dentro do bloco condicional dela; ausentes da superfície
 * fora da variante. A geometria com insets simulados (cabeçalho abaixo
 * do inset, rodapé acima, sem corte lateral) é provada com renderização
 * real via Playwright (Chromium e WebKit).
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const dialogSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/OrderDetailsDialog.tsx'),
  'utf8',
);

const responsiveDialogSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/ui/responsive-dialog.tsx'),
  'utf8',
);

const SAFE_AREA_SURFACE_CLASSES = [
  'pt-[env(safe-area-inset-top)]',
  'pr-[env(safe-area-inset-right)]',
  'pb-[env(safe-area-inset-bottom)]',
  'pl-[env(safe-area-inset-left)]',
];

beforeAll(() => {
  // jsdom não implementa matchMedia: força o ramo mobile (< 768px).
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('fonte do OrderDetailsDialog — arquitetura de rolagem mobile', () => {
  it('não usa a composição de roladores aninhados (scrollable={false})', () => {
    const contentLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<ResponsiveDialogContent'));
    expect(contentLine).toBeDefined();
    expect(contentLine).not.toContain('scrollable={false}');
  });

  it('usa a variante de tela cheia no mobile (fullScreenOnMobile)', () => {
    const contentLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<ResponsiveDialogContent'));
    expect(contentLine).toBeDefined();
    expect(contentLine).toContain('fullScreenOnMobile');
  });

  it('áreas seguras dos quatro lados vivem só no bloco da variante de tela cheia', () => {
    // O bloco condicional da variante (de `fullScreenOnMobile &&` até o
    // fim da string de classes dele) carrega os quatro recuos da
    // superfície — nunca na folha parcial nem no ramo desktop.
    const blockStart = responsiveDialogSource.indexOf('fullScreenOnMobile &&');
    expect(blockStart).toBeGreaterThan(-1);
    const blockEnd = responsiveDialogSource.indexOf('",', blockStart);
    const variantBlock = responsiveDialogSource.slice(blockStart, blockEnd);
    for (const cls of SAFE_AREA_SURFACE_CLASSES) {
      expect(variantBlock).toContain(cls);
    }
    // Topo e laterais só existem na variante: uma ocorrência de cada no
    // arquivo inteiro.
    for (const cls of SAFE_AREA_SURFACE_CLASSES.filter((c) => !c.startsWith('pb-'))) {
      expect(responsiveDialogSource.split(cls).length - 1).toBe(1);
    }
    // O recuo de baixo tem duas ocorrências prévias legítimas fora da
    // variante: os contêineres roláveis internos já fechavam o fim da
    // rolagem com `pb-[env(safe-area-inset-bottom)]` no ramo `noPadding`.
    // Fora isso, só a variante o usa (3 no total) — a superfície parcial
    // não ganha recuo nenhum.
    expect(responsiveDialogSource.split('pb-[env(safe-area-inset-bottom)]').length - 1).toBe(3);
    expect(
      responsiveDialogSource.split('"p-0 pb-[env(safe-area-inset-bottom)]"').length - 1,
    ).toBe(2);
  });

  it('cabeçalho e rodapé ficam visíveis por sticky no fluxo único', () => {
    const headerLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<ResponsiveDialogHeader'));
    expect(headerLine).toContain('sticky top-0');
    expect(headerLine).toContain('bg-background');

    const footerLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<ResponsiveDialogFooter'));
    expect(footerLine).toContain('sticky bottom-0');
    expect(footerLine).toContain('bg-background');
  });
});

const PANEL_CLASS =
  'mt-0 min-h-0 space-y-6 overflow-y-auto p-4 sm:p-6 lg:p-7 order-details-scrollbar data-[state=inactive]:hidden';

function ViewHarness() {
  const [activeTab, setActiveTab] = useState<OrderDetailsTabValue>(DEFAULT_ORDER_DETAILS_TAB);
  return (
    <ResponsiveDialog open onOpenChange={() => {}}>
      <ResponsiveDialogContent size="2xl" noPadding fullScreenOnMobile className="flex flex-col overflow-hidden">
        <ResponsiveDialogHeader className="sticky top-0 z-20 bg-background p-4 pb-3 sm:p-6 sm:pb-3 lg:p-7 lg:pb-3 border-b border-border">
          <ResponsiveDialogTitle>Detalhes do Pedido #2026-0097</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">
            Informações detalhadas do pedido
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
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
                  className="min-h-11 min-w-0 flex-1 px-1 text-[10px] tracking-tight whitespace-nowrap text-center lg:px-3 lg:text-sm lg:tracking-normal"
                >
                  <span className="lg:hidden">{tab.shortLabel}</span>
                  <span className="hidden lg:inline">{tab.label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value="resumo" forceMount={isOrderDetailsTabPersistent('resumo') ? true : undefined} className={PANEL_CLASS}>
            <p>dados-resumo-cliente</p>
          </TabsContent>
          <TabsContent value="producao-entrega" forceMount={isOrderDetailsTabPersistent('producao-entrega') ? true : undefined} className={PANEL_CLASS}>
            <p>dados-producao</p>
          </TabsContent>
          <TabsContent value="pagamentos" forceMount={isOrderDetailsTabPersistent('pagamentos') ? true : undefined} className={PANEL_CLASS}>
            <p>dados-pagamentos</p>
          </TabsContent>
          <TabsContent value="comunicacao-arquivos" forceMount={isOrderDetailsTabPersistent('comunicacao-arquivos') ? true : undefined} className={PANEL_CLASS}>
            <p>dados-comunicacao</p>
          </TabsContent>
        </Tabs>
        <ResponsiveDialogFooter className="sticky bottom-0 z-20 bg-background border-t border-border p-4 sm:p-6 lg:p-7 flex flex-row items-center justify-between gap-2">
          <button type="button">Mais ações</button>
          <button type="button">Fechar</button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function PartialSheetHarness() {
  return (
    <ResponsiveDialog open onOpenChange={() => {}}>
      <ResponsiveDialogContent size="2xl" noPadding className="flex flex-col overflow-hidden">
        <ResponsiveDialogHeader className="sticky top-0 z-20 bg-background p-4 pb-3 border-b border-border">
          <ResponsiveDialogTitle>Diálogo comum</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">Folha parcial</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <p>conteudo-folha-parcial</p>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function EditHarness() {
  return (
    <ResponsiveDialog open onOpenChange={() => {}}>
      <ResponsiveDialogContent size="2xl" noPadding fullScreenOnMobile className="flex flex-col overflow-hidden">
        <ResponsiveDialogHeader className="sticky top-0 z-20 bg-background p-4 pb-3 border-b border-border">
          <ResponsiveDialogTitle>Editar Pedido</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">Formulário de edição</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <DialogBody className="p-4 sm:p-6" scrollbarClassName="order-details-scrollbar">
          {Array.from({ length: 30 }, (_, i) => (
            <div key={i}>linha-formulario-{i}</div>
          ))}
        </DialogBody>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function mount(node: React.ReactNode) {
  document.body.innerHTML = '<div id="test-root"></div>';
  root = createRoot(document.getElementById('test-root')!);
  act(() => root!.render(node));
}

/** O contêiner rolável único: filho direto do conteúdo da gaveta. */
function singleScroller() {
  const drawerContent = document.querySelector('[data-slot="drawer-content"]');
  expect(drawerContent).not.toBeNull();
  const scroller = Array.from(drawerContent!.children).find(
    (el) => el.className.includes('overflow-y-auto'),
  );
  expect(scroller).toBeDefined();
  return scroller!;
}

describe('renderização mobile — fluxo único de rolagem do modal', () => {
  it('gaveta em tela cheia: classes de altura cheia e nenhuma alça de folha', () => {
    mount(<ViewHarness />);
    const drawerContent = document.querySelector('[data-slot="drawer-content"]');
    expect(drawerContent).not.toBeNull();
    // Altura cheia vencendo também as variantes de direção do vaul
    // (max-h de 80vh, margem do topo e raio), que têm especificidade
    // maior que as classes planas.
    expect(drawerContent!.className).toContain('h-dvh');
    expect(drawerContent!.className).toContain('max-h-dvh');
    expect(drawerContent!.className).toContain('data-[vaul-drawer-direction=bottom]:max-h-dvh');
    expect(drawerContent!.className).toContain('data-[vaul-drawer-direction=bottom]:mt-0');
    expect(drawerContent!.className).toContain('data-[vaul-drawer-direction=bottom]:rounded-t-none');
    // Sem a alça (pill) da folha parcial: em tela cheia ela não existe.
    expect(drawerContent!.querySelector('div[class*="w-[100px]"]')).toBeNull();
    // Áreas seguras: a superfície cheia recua nos quatro lados com
    // env(safe-area-inset-*) no próprio padding — cabeçalho abaixo do
    // notch, rodapé acima do indicador de início, sem corte lateral.
    for (const cls of SAFE_AREA_SURFACE_CLASSES) {
      expect(drawerContent!.className).toContain(cls);
    }
  });

  it('folha parcial (sem a variante) não carrega nenhum recuo de área segura na superfície', () => {
    mount(<PartialSheetHarness />);
    const drawerContent = document.querySelector('[data-slot="drawer-content"]');
    expect(drawerContent).not.toBeNull();
    expect(drawerContent!.className).not.toContain('env(safe-area');
    expect(drawerContent!.className).not.toContain('h-dvh');
    // E segue folha parcial: alça presente.
    expect(drawerContent!.querySelector('div[class*="w-[100px]"]')).not.toBeNull();
  });

  it('cabeçalho, abas, painel ativo e rodapé vivem no mesmo contêiner rolável', () => {
    mount(<ViewHarness />);
    expect(document.querySelector('[data-vaul-drawer]')).not.toBeNull();
    const scroller = singleScroller();

    const header = document.querySelector('[data-slot="drawer-header"]');
    expect(header).not.toBeNull();
    expect(scroller.contains(header)).toBe(true);
    expect(header!.className).toContain('sticky');

    const panels = Array.from(document.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
    const resumo = panels.find((p) => p.textContent?.includes('dados-resumo-cliente'));
    expect(resumo).toBeDefined();
    expect(resumo!.getAttribute('data-state')).toBe('active');
    expect(resumo!.hasAttribute('hidden')).toBe(false);
    expect(scroller.contains(resumo!)).toBe(true);

    // Painel persistente segue montado (rascunho dos avisos), inativo e
    // oculto pela classe — dentro do mesmo fluxo.
    const comunicacao = panels.find((p) => p.textContent?.includes('dados-comunicacao'));
    expect(comunicacao).toBeDefined();
    expect(comunicacao!.getAttribute('data-state')).toBe('inactive');
    expect(comunicacao!.className).toContain('data-[state=inactive]:hidden');
    expect(scroller.contains(comunicacao!)).toBe(true);

    const footer = Array.from(document.querySelectorAll('div')).find(
      (d) => d.textContent === 'Mais açõesFechar' || d.querySelector('button')?.textContent === 'Mais ações',
    );
    expect(footer).toBeDefined();
    expect(scroller.contains(footer!)).toBe(true);
  });

  it('corpo de edição inteiro vive no mesmo contêiner rolável único', () => {
    mount(<EditHarness />);
    const scroller = singleScroller();
    const body = document.querySelector('[data-slot="dialog-body"]');
    expect(body).not.toBeNull();
    expect(scroller.contains(body)).toBe(true);
    expect(body!.textContent).toContain('linha-formulario-0');
    expect(body!.textContent).toContain('linha-formulario-29');
  });
});
