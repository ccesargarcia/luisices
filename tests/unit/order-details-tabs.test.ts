import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER_DETAILS_TAB,
  ORDER_DETAILS_TABS,
  ORDER_DETAILS_PERSISTENT_TABS,
  ORDER_INFO_PART_BY_TAB,
  ORDER_MORE_ACTIONS,
  ORDER_STATUS_OPTIONS,
  getOrderDetailsTabScrollLeft,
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

// Polimento das barras de rolagem do modal (pedido do Caio em 2026-12-21:
// a barra nativa da faixa de abas no mobile "ficou horrível").
describe('modal de detalhes do pedido — polimento das barras de rolagem', () => {
  describe('getOrderDetailsTabScrollLeft (aba ativa centralizada na faixa)', () => {
    it('faixa que NÃO transborda → null (nada a rolar)', () => {
      expect(getOrderDetailsTabScrollLeft({
        scrollLeft: 0, clientWidth: 360, scrollWidth: 360, triggerOffsetLeft: 200, triggerWidth: 120,
      })).toBeNull();
      expect(getOrderDetailsTabScrollLeft({
        scrollLeft: 0, clientWidth: 800, scrollWidth: 500, triggerOffsetLeft: 10, triggerWidth: 100,
      })).toBeNull();
    });

    it('aba ativa no meio da faixa → centraliza (scrollLeft + deslocamento − metade do espaço livre)', () => {
      // alvo = 100 + 300 − (360 − 120) / 2 = 280
      expect(getOrderDetailsTabScrollLeft({
        scrollLeft: 100, clientWidth: 360, scrollWidth: 900, triggerOffsetLeft: 300, triggerWidth: 120,
      })).toBe(280);
    });

    it('aba ativa no início → limita em 0 (não rola para posição negativa)', () => {
      expect(getOrderDetailsTabScrollLeft({
        scrollLeft: 40, clientWidth: 360, scrollWidth: 900, triggerOffsetLeft: 0, triggerWidth: 120,
      })).toBe(0);
    });

    it('aba ativa no fim → limita em scrollWidth − clientWidth (não passa do fim)', () => {
      // alvo bruto = 400 + 300 − 120 = 580; máximo rolável = 900 − 360 = 540
      expect(getOrderDetailsTabScrollLeft({
        scrollLeft: 400, clientWidth: 360, scrollWidth: 900, triggerOffsetLeft: 300, triggerWidth: 120,
      })).toBe(540);
    });
  });

  describe('fiação das classes no componente e no CSS (fonte)', () => {
    const dialogSource = readFileSync(
      new URL('../../src/app/components/OrderDetailsDialog.tsx', import.meta.url),
      'utf8',
    );
    const cssSource = readFileSync(new URL('../../src/styles/index.css', import.meta.url), 'utf8');

    it('faixa de abas usa a utility que ESCONDE a barra nativa (scrollbar-none), mantendo overflow-x-auto', () => {
      const stripLine = dialogSource
        .split('\n')
        .find((line) => line.includes('TabsList') === false && line.includes('overflow-x-auto') && line.includes('pt-3'));
      expect(stripLine).toBeDefined();
      expect(stripLine).toContain('scrollbar-none');
      expect(stripLine).toContain('overflow-x-auto');
      expect(stripLine).toContain('tabsScrollRef');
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

    it('o fade da borda direita da faixa usa token do tema (from-background), sem hex solto', () => {
      const fadeLine = dialogSource
        .split('\n')
        .find((line) => line.includes('bg-gradient-to-l'));
      expect(fadeLine).toBeDefined();
      expect(fadeLine).toContain('from-background');
      expect(fadeLine).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    });

    it('CSS: .scrollbar-none esconde a barra (webkit + scrollbar-width) sem matar a rolagem', () => {
      expect(cssSource).toContain('.scrollbar-none::-webkit-scrollbar');
      expect(cssSource).toMatch(/\.scrollbar-none\s*\{[^}]*scrollbar-width:\s*none/);
    });

    it('CSS: .order-details-scrollbar é fina, com thumb em token do tema e trilho transparente', () => {
      expect(cssSource).toContain('.order-details-scrollbar::-webkit-scrollbar');
      expect(cssSource).toMatch(/\.order-details-scrollbar\s*\{[^}]*scrollbar-width:\s*thin/);
      expect(cssSource).toMatch(/\.order-details-scrollbar\s*\{[^}]*scrollbar-color:[^;}]*var\(--muted-foreground\)[^;}]*transparent/);
      expect(cssSource).toMatch(/\.order-details-scrollbar::-webkit-scrollbar-thumb\s*\{[^}]*var\(--muted-foreground\)/);
      expect(cssSource).toMatch(/\.order-details-scrollbar::-webkit-scrollbar-track\s*\{\s*background:\s*transparent/);
    });
  });
});
