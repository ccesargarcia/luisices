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
