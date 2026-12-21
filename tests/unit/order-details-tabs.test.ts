import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER_DETAILS_TAB,
  ORDER_DETAILS_TABS,
  ORDER_DETAILS_PERSISTENT_TABS,
  ORDER_INFO_PART_BY_TAB,
  ORDER_MORE_ACTIONS,
  ORDER_STATUS_OPTIONS,
  getOrderHeaderDeliveryText,
  getOrderStatusSelectState,
  isOrderDetailsTabPersistent,
} from '@/app/utils/orderDetailsTabs';

describe('modal de detalhes do pedido — recomposição em abas (Direção A)', () => {
  it('expõe exatamente as 4 abas aprovadas, na ordem, com Resumo como padrão', () => {
    expect(ORDER_DETAILS_TABS.map((tab) => tab.value)).toEqual([
      'resumo',
      'producao-entrega',
      'pagamentos',
      'comunicacao-arquivos',
    ]);
    expect(ORDER_DETAILS_TABS.map((tab) => tab.label)).toEqual([
      'Resumo',
      'Produção e Entrega',
      'Pagamentos',
      'Comunicação e Arquivos',
    ]);
    expect(DEFAULT_ORDER_DETAILS_TAB).toBe('resumo');
  });

  it('cada aba tem um rótulo compacto para a faixa estreita (abaixo de lg)', () => {
    // A faixa é sempre visível e nunca rola: abaixo de `lg` cada aba tem
    // só ¼ da largura da tela, então os nomes longos usam a forma curta.
    expect(ORDER_DETAILS_TABS.map((tab) => tab.shortLabel)).toEqual([
      'Resumo',
      'Produção',
      'Pagamentos',
      'Comunicação',
    ]);
    for (const tab of ORDER_DETAILS_TABS) {
      expect(tab.shortLabel.length).toBeLessThanOrEqual(tab.label.length);
    }
  });

  it('mapeia cada aba para a fatia certa do OrderInfoView', () => {
    // Resumo = informações gerais; Produção e Entrega = SuperFrete;
    // Pagamentos = pagamento + custo real; Comunicação não usa o OrderInfoView
    // (Avisos de WhatsApp no topo + Anexos).
    expect(ORDER_INFO_PART_BY_TAB.resumo).toBe('summary');
    expect(ORDER_INFO_PART_BY_TAB['producao-entrega']).toBe('shipping');
    expect(ORDER_INFO_PART_BY_TAB.pagamentos).toBe('payments');
    expect(ORDER_INFO_PART_BY_TAB['comunicacao-arquivos']).toBeNull();
  });

  it('seletor de status do cabeçalho mantém os 4 estados atuais', () => {
    expect(ORDER_STATUS_OPTIONS.map((option) => option.value)).toEqual([
      'pending',
      'in-progress',
      'completed',
      'cancelled',
    ]);
    expect(ORDER_STATUS_OPTIONS.map((option) => option.label)).toEqual([
      'Pendente',
      'Em Produção',
      'Concluído',
      'Cancelado',
    ]);
  });

  it('status: com permissão e pedido não arquivado, o cabeçalho renderiza o seletor', () => {
    expect(getOrderStatusSelectState(true, false)).toEqual({ editable: true, hint: null });
    expect(getOrderStatusSelectState(true)).toEqual({ editable: true, hint: null });
  });

  it('status: sem permissão de edição, o cabeçalho renderiza o selo somente-leitura', () => {
    const denied = getOrderStatusSelectState(false, false);
    expect(denied.editable).toBe(false);
    expect(denied.hint).toContain('não tem permissão de edição');
  });

  it('status: pedido arquivado é somente-leitura mesmo com permissão de edição', () => {
    const archived = getOrderStatusSelectState(true, true);
    expect(archived.editable).toBe(false);
    expect(archived.hint).toContain('arquivado');
    // Arquivado tem precedência sobre a falta de permissão (motivo exibido é o do arquivamento).
    expect(getOrderStatusSelectState(false, true).hint).toContain('arquivado');
  });

  it('linha-resumo: sem data de entrega, exibe "A combinar" em vez de vazio', () => {
    const format = (value: string) => `fmt:${value}`;
    expect(getOrderHeaderDeliveryText('2026-01-10', format)).toBe('fmt:2026-01-10');
    expect(getOrderHeaderDeliveryText('', format)).toBe('A combinar');
    expect(getOrderHeaderDeliveryText(undefined, format)).toBe('A combinar');
    expect(getOrderHeaderDeliveryText(null, format)).toBe('A combinar');
  });

  it('montagem persistente: só a aba Comunicação e Arquivos permanece montada', () => {
    // A seção de Avisos de WhatsApp guarda rascunho/seleção/imagem em estado
    // local; sem forceMount, trocar de aba e voltar descartava a mensagem.
    expect(ORDER_DETAILS_PERSISTENT_TABS).toEqual(['comunicacao-arquivos']);
    expect(isOrderDetailsTabPersistent('comunicacao-arquivos')).toBe(true);
    expect(isOrderDetailsTabPersistent('resumo')).toBe(false);
    expect(isOrderDetailsTabPersistent('producao-entrega')).toBe(false);
    expect(isOrderDetailsTabPersistent('pagamentos')).toBe(false);
  });

  it('montagem persistente: toda aba persistente é uma aba válida do modal', () => {
    const values = ORDER_DETAILS_TABS.map((tab) => tab.value);
    for (const value of ORDER_DETAILS_PERSISTENT_TABS) {
      expect(values).toContain(value);
    }
  });

  it('menu "Mais ações" reúne todas as ações que existiam no cabeçalho/rodapé', () => {
    expect(ORDER_MORE_ACTIONS.map((action) => action.id)).toEqual([
      'pdf',
      'illustrated-note',
      'email',
      'tracking-link',
      'duplicate',
      'archive',
      'delete',
    ]);
  });
});

// Navegação das seções (forma final, decisão do Caio de 2026-12-21): UMA
// faixa de abas, sempre visível, sem rolagem em nenhum tamanho. A faixa
// rolável na horizontal foi aposentada — no celular era preciso varrer a
// faixa de lado para alcançar as seções, contra a responsividade do modal
// (relato em vídeo dele) — e o menu suspenso que a substituiu por um dia
// também saiu: ele preferiu o menu sempre à vista. A conta que centralizava
// a aba ativa na faixa (`getOrderDetailsTabScrollLeft`) morreu junto: sem
// rolagem lateral, não há aba fora da vista para centralizar.
describe('modal de detalhes do pedido — navegação das seções (faixa visível, sem rolagem)', () => {
  const dialogSource = readFileSync(
    new URL('../../src/app/components/OrderDetailsDialog.tsx', import.meta.url),
    'utf8',
  );
  const tabsUtilSource = readFileSync(
    new URL('../../src/app/utils/orderDetailsTabs.ts', import.meta.url),
    'utf8',
  );
  const cssSource = readFileSync(new URL('../../src/styles/index.css', import.meta.url), 'utf8');

  it('código morto da faixa rolável foi removido do util e do componente', () => {
    expect(tabsUtilSource).not.toContain('getOrderDetailsTabScrollLeft');
    expect(tabsUtilSource).not.toContain('OrderDetailsTabScrollMetrics');
    expect(dialogSource).not.toContain('getOrderDetailsTabScrollLeft');
    expect(dialogSource).not.toContain('tabsScrollRef');
  });

  it('a navegação não rola de lado: sem contêiner com overflow-x-auto, sem scrollbar-none e sem o fade da borda', () => {
    expect(dialogSource).not.toContain('overflow-x-auto');
    expect(dialogSource).not.toContain('scrollbar-none');
    expect(dialogSource).not.toContain('bg-gradient-to-l');
  });

  it('não há menu suspenso de seções: a faixa é o único controle de navegação', () => {
    // O Select de seções do desenho anterior saiu por decisão do Caio
    // (menu sempre visível); os Selects que restam no diálogo são os de
    // status, responsável e validade do link — nenhum mira nas seções.
    expect(dialogSource).not.toContain('Seção do pedido');
    const maps = dialogSource.match(/ORDER_DETAILS_TABS\.map/g) ?? [];
    expect(maps).toHaveLength(1);
  });

  it('a faixa é sempre visível e ocupa a largura total (sem w-max/min-w-full), com cada aba em ¼ dela', () => {
    const listLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<TabsList'));
    expect(listLine).toBeDefined();
    expect(listLine).toContain('h-11');
    expect(listLine).toContain('w-full');
    expect(listLine).not.toContain('hidden');
    expect(listLine).not.toContain('w-max');
    expect(listLine).not.toContain('min-w-full');
    const triggerLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<TabsTrigger'));
    expect(triggerLine).toBeDefined();
    expect(triggerLine).toContain('min-h-11');
    expect(triggerLine).toContain('flex-1');
    // `min-w-0` é o que faz o flex-1 valer o ¼ exato: sem ele, a largura
    // mínima intrínseca (palavra + padding) manda e a faixa transborda
    // em ~360px (P2 do Codex no PR #396).
    expect(triggerLine).toContain('min-w-0');
  });

  it('abaixo de lg o rótulo é o compacto, inteiro e numa linha só; em lg+ é o completo', () => {
    const triggerBlock = dialogSource.slice(dialogSource.indexOf('<TabsTrigger'));
    // Rótulo compacto só abaixo de lg; completo só a partir de lg (troca por CSS).
    expect(triggerBlock).toContain('<span className="lg:hidden">{tab.shortLabel}</span>');
    expect(triggerBlock).toContain('<span className="hidden lg:inline">{tab.label}</span>');
    // Nada de quebra dentro da palavra: o Caio rejeitou o rótulo em
    // 2 linhas (`[overflow-wrap:anywhere]` + `whitespace-normal`, do
    // P2 do #396). A palavra vai inteira, numa linha só, em todo tamanho.
    // (A checagem é no bloco da faixa: o termo ainda aparece no
    // comentário que registra a decisão, fora do JSX.)
    const stripBlock = dialogSource.slice(
      dialogSource.indexOf('<TabsList'),
      dialogSource.indexOf('</TabsList>'),
    );
    expect(stripBlock).not.toContain('[overflow-wrap:anywhere]');
    expect(stripBlock).not.toContain('whitespace-normal');
    const triggerLine = dialogSource
      .split('\n')
      .find((line) => line.includes('<TabsTrigger'));
    expect(triggerLine).toBeDefined();
    expect(triggerLine).toContain('whitespace-nowrap');
    expect(triggerLine).not.toContain('whitespace-normal');
    expect(triggerLine).not.toContain('leading-tight');
    expect(triggerLine).toContain('text-center');
    // Quem faz a palavra única ("Comunicação") caber na célula de ¼ no
    // estreito é a tipografia reduzida: 10px, tracking apertado e
    // padding mínimo abaixo de lg. (Provado com renderização real via
    // Playwright: a 11px o rótulo passava 4px da célula em 360px; a
    // 10px cabe com folga.)
    expect(triggerLine).toContain('text-[10px]');
    expect(triggerLine).toContain('tracking-tight');
    expect(triggerLine).toContain('px-1');
    // No DESKTOP o rótulo completo também precisa caber na célula: o
    // diálogo é limitado a max-w-2xl (672px) em qualquer viewport, a
    // célula mede ~151px e "Comunicação e Arquivos" a 14px media
    // 164px — vazava dos dois lados da pílula (fotos do Caio no dev,
    // 2026-12-21). Em lg a faixa usa 12px com tracking apertado: o
    // rótulo cai para ~139px e cabe inteiro, com ~12px de folga
    // (13px foi medido e ainda vazava: 152,9px > 151px). O padding
    // de lg (px-3) fica. Provado com renderização real (1440×900 e
    // 1920×1080, com e sem a variante beta).
    expect(triggerLine).toContain('lg:text-xs');
    expect(triggerLine).toContain('lg:tracking-tight');
    expect(triggerLine).not.toContain('lg:text-sm');
    expect(triggerLine).not.toContain('lg:tracking-normal');
    expect(triggerLine).toContain('lg:px-3');
  });

  it('as 4 áreas de conteúdo das abas usam a barra fina do modal (order-details-scrollbar), nunca a custom-scrollbar', () => {
    const contentLines = dialogSource
      .split('\n')
      .filter((line) => line.includes('<TabsContent'));
    expect(contentLines).toHaveLength(4);
    for (const line of contentLines) {
      expect(line).toContain('order-details-scrollbar');
      expect(line).not.toContain('custom-scrollbar');
    }
    expect(dialogSource).not.toContain('custom-scrollbar');
  });

  it('CSS: .order-details-scrollbar é fina, com thumb em token do tema e trilho transparente', () => {
    expect(cssSource).toContain('.order-details-scrollbar::-webkit-scrollbar');
    expect(cssSource).toMatch(/\.order-details-scrollbar\s*\{[^}]*scrollbar-width:\s*thin/);
    expect(cssSource).toMatch(/\.order-details-scrollbar\s*\{[^}]*scrollbar-color:[^;}]*var\(--muted-foreground\)[^;}]*transparent/);
    expect(cssSource).toMatch(/\.order-details-scrollbar::-webkit-scrollbar-thumb\s*\{[^}]*var\(--muted-foreground\)/);
    expect(cssSource).toMatch(/\.order-details-scrollbar::-webkit-scrollbar-track\s*\{\s*background:\s*transparent/);
  });

  it('CSS: .scrollbar-none segue existindo para as OUTRAS superfícies que escondem a barra (não é mais usada neste modal)', () => {
    expect(cssSource).toContain('.scrollbar-none::-webkit-scrollbar');
    expect(cssSource).toMatch(/\.scrollbar-none\s*\{[^}]*scrollbar-width:\s*none/);
  });
});
