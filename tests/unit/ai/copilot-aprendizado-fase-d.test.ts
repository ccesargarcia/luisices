import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Fase D do aprendizado — GOLDEN SUITE OFFLINE de casos reais anonimizados.
 *
 * Cada caso é uma pergunta no formato em que ela chega de verdade
 * (payload de chip com emoji, frase completa com contexto, follow-up com
 * histórico) e o esperado é a ROTA + propriedades da resposta, nunca o
 * texto exato quando ele depende de dado.
 *
 * ANONIMIZAÇÃO (revisada na entrega desta suíte): todos os nomes,
 * telefones, valores, datas e pedidos abaixo são 100% FICTÍCIOS, criados
 * para esta suíte (Helena Prado, Helena Paiva, Rita Câmara e os pedidos
 * #2099-* não existem em nenhum ambiente). Nenhum dado real de cliente
 * ou pedido do dev ou de produção foi copiado para cá. Os casos nascem
 * dos FORMATOS de pergunta observados na telemetria/feedback (Fases
 * A–C), não do conteúdo das conversas.
 *
 * A suíte roda 100% offline: handler com dependências mockadas, sem
 * chamada real ao Gemini nem ao Firestore. Caso que representa bug já
 * corrigido traz o PR da correção no nome (regressão nomeada).
 */

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { matchDeterministicRoute } = require('../../../functions/ai/deterministicRoutes');
const { resetModelFailures } = require('../../../functions/ai/geminiClient');
import { COPILOT_SUGGESTIONS } from '../../../src/app/utils/copilotSuggestions';

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

// ---------- Fixtures fictícias ----------
const helenaPrado = { id: 'cliente-ficticio-helena-prado', name: 'Helena Prado', phone: '11977776666', city: 'São Paulo' };
const helenaPaiva = { id: 'cliente-ficticio-helena-paiva', name: 'Helena Paiva', phone: '11977775555', city: 'Santos' };
const ritaCamara = { id: 'cliente-ficticio-rita-camara', name: 'Rita Câmara', phone: '11977774444', city: 'Campinas' };
const allCustomers = [helenaPrado, helenaPaiva, ritaCamara];

const order = (overrides: any = {}) => ({
  orderId: 'ord-fict-1',
  orderNumber: '#2099-0001',
  customerId: helenaPrado.id,
  customerName: 'Helena Prado',
  productName: 'Kit festa fictício',
  deliveryDate: '2027-01-20',
  status: 'in-progress',
  totalPrice: 420,
  paidAmount: 170,
  remainingAmount: 250,
  assignedToName: 'Colaboradora Fictícia',
  ...overrides,
});

function financialSummary(period: string, overrides: any = {}) {
  return {
    period,
    periodLabel: `Período fictício ${period}`,
    faturamentoRealizado: 0,
    volumeTotalEmitido: 0,
    totalRecebido: 0,
    totalPendenteReceber: 0,
    ticketMedio: 0,
    pedidosConcluidos: 0,
    pedidosCancelados: 0,
    totalPedidosValidos: 0,
    maiorPedidoValido: 0,
    concentracaoMaiorPedidoPercent: 0,
    volumeCancelado: 0,
    ...overrides,
  };
}

function makeDeps(overrides: any = {}) {
  const generateContent = vi.fn(async () => ({
    modelUsed: 'gemini-3.8-flash',
    attempts: [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 12 }],
    tokens: { totalTokens: 10, cachedContentTokens: 0 },
    data: { candidates: [{ content: { parts: [{ text: 'resposta do modelo (mock)' }] } }] },
  }));
  const budgetManager = {
    reserveBudget: vi.fn(async () => ({ reservedTokens: 2000 })),
    releaseBudget: vi.fn(async () => {}),
    reconcileBudget: vi.fn(async () => {}),
  };
  const repositories = { getCatalogKnowledge: vi.fn(async () => 'catálogo fictício') };
  const toolsExecutor = {
    executeDailyBriefing: vi.fn(async () => ({
      todayDate: '2027-01-15', delayedCount: 1, todayDeliveriesCount: 2,
      inProgressCount: 3, pendingPaymentTotal: 730,
    })),
    executeFinancialSummary: vi.fn(async (args: any) => {
      if (args?.period === 'month') {
        return financialSummary('month', { volumeTotalEmitido: 500, totalPedidosValidos: 2, totalRecebido: 200, totalPendenteReceber: 300 });
      }
      if (args?.period === 'last_month_same_period') {
        return financialSummary('last_month_same_period', { volumeTotalEmitido: 752, totalPedidosValidos: 2, totalRecebido: 325, totalPendenteReceber: 427, ticketMedio: 376 });
      }
      return financialSummary(args?.period || 'month');
    }),
    executeQueryOrdersView: vi.fn(async () => ({
      orders: [order()], totalFound: 1, hasMore: false, isPartial: false,
    })),
    executeQueryDeliverySchedule: vi.fn(async () => ({
      orders: [order()], totalFound: 1, hasMore: false, isPartial: false,
    })),
    executeQueryCustomers: vi.fn(async (args: any) => {
      const term = String(args?.searchTerm || '').toLowerCase();
      const customers = allCustomers.filter((c) => c.name.toLowerCase().includes(term));
      return { customers, totalScoped: allCustomers.length, totalFiltered: customers.length, hasMore: false };
    }),
    executeGetCustomerHistory: vi.fn(async (args: any) => {
      const customer = allCustomers.find((c) => c.id === args.customerId) || helenaPrado;
      const orders = customer.id === helenaPrado.id ? [order()] : [];
      return {
        customer: { id: customer.id, name: customer.name, phone: customer.phone, city: customer.city },
        orders, totalFound: orders.length, hasMore: false,
      };
    }),
    ...overrides,
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
    toolsExecutor,
  };
}

const chipById = (id: string) => {
  const chip = COPILOT_SUGGESTIONS.find((s) => s.id === id);
  if (!chip) throw new Error(`chip ${id} não existe mais em COPILOT_SUGGESTIONS`);
  return chip;
};

describe('Fase D — golden suite: chips com payload real (emoji no clique)', () => {
  beforeEach(() => resetModelFailures());

  it('chip Resumo do Dia com label cru (emoji) cai em daily_briefing — regressão do PR #365', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest(chipById('resumo_dia').label));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'daily_briefing' });
    expect(toolsExecutor.executeDailyBriefing).toHaveBeenCalledTimes(1);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('chip Alexa com label cru (emoji) cai na FAQ — regressão do PR #365', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest(chipById('alexa_criar_pedidos').label, {
      history: [{ role: 'assistant', text: 'erro anterior' }],
      context: { screen: 'whatsapp', references: [] },
    }));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'alexa_help' });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('chip Lojinha com label cru (emoji) cai na FAQ da lojinha — regressão do PR #366', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest(chipById('lojinha_fotos_lote').label));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'store_help' });
    expect(result.reply).toContain('Fotos em Lote');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('chip livre de risco de atraso (free) NÃO vira rota determinística — segue no Gemini por desenho', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest(chipById('pedidos_risco_atraso').label));
    expect(result.deterministicRoute).toBeNull();
    expect(result.modelUsed).toBe('gemini-3.8-flash');
    expect(generateContent).toHaveBeenCalled();
  });

  it('contrato chip↔matcher: chip determinístico casa pelo prompt e pelo label; free não casa', () => {
    for (const chip of COPILOT_SUGGESTIONS) {
      if (chip.route === 'daily_briefing') {
        expect(matchDeterministicRoute(chip.prompt)?.name, chip.id).toBe('daily_briefing');
        expect(matchDeterministicRoute(chip.label)?.name, chip.id).toBe('daily_briefing');
      } else if (chip.route === 'free') {
        expect(matchDeterministicRoute(chip.prompt), chip.id).toBeNull();
      }
    }
  });
});

describe('Fase D — golden suite: FAQs digitadas e atalhos determinísticos', () => {
  beforeEach(() => resetModelFailures());

  it('FAQ Alexa digitada limpa responde sem Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('Como criar pedidos e vincular minha voz pela Alexa?'),
    );
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'alexa_help' });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('FAQ lojinha digitada responde sem Gemini e cita o fluxo real', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('Como publicar produtos em lote por fotos na lojinha?'),
    );
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'store_help' });
    expect(result.reply).toContain('Fotos em Lote');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('atalho de entregas de hoje usa a visão de pedidos do dia, sem Gemini', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('entregas de hoje'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'query_orders_view' });
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('atalho financeiro simples sem histórico usa get_financial_summary', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('resumo financeiro'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'get_financial_summary' });
    expect(toolsExecutor.executeFinancialSummary).toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('briefing com histórico NÃO cai da rota (follow-up de resumo) — regressão do PR #365', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Meu resumo', {
      history: [
        { role: 'user', text: '🎙️ Como criar pedidos e vincular minha voz pela Alexa?' },
        { role: 'assistant', text: 'resposta anterior qualquer' },
        { role: 'user', text: 'e as entregas?' },
      ],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'daily_briefing' });
    expect(toolsExecutor.executeDailyBriefing).toHaveBeenCalledTimes(1);
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Fase D — golden suite: planner de pedidos (PR #366)', () => {
  beforeEach(() => resetModelFailures());

  it('status: "pedidos atrasados" com emoji no payload lista do executor com filtros visíveis — PR #366', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('⚠️ Quais pedidos estão atrasados?'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query' });
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'atrasado' }), expect.anything(),
    );
    expect(result.reply).toContain('status: atrasados');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('produção: "pedidos em produção" lista por status in-progress — PR #366', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('pedidos em produção'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query' });
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'in-progress' }), expect.anything(),
    );
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('saldo: "pedidos com maior saldo" ordena por remainingAmount desc — PR #366', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('pedidos com maior saldo'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query' });
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledWith(
      expect.objectContaining({ sortBy: 'remainingAmount', sortDirection: 'desc' }), expect.anything(),
    );
  });

  it('entregas da semana usam a agenda com janela de 7 dias — PR #366', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('entregas da semana'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query' });
    const args = toolsExecutor.executeQueryDeliverySchedule.mock.calls[0][0];
    const span = (Date.parse(args.endDate) - Date.parse(args.startDate)) / 86400000;
    expect(span).toBe(6);
    expect(result.reply).toContain('próximos 7 dias');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('entregas da semana pedem exclusão de cancelados ao executor — ressalva da validação logada de 2026-12-20', async () => {
    // A rota schedule não passava status e o executor usava 'all':
    // pedido cancelado com entrega na janela apareceria como entrega,
    // divergindo do daily_briefing. O planner agora pede a exclusão
    // (opt-in); concluídos continuam visíveis com status.
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('entregas da semana'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query' });
    const args = toolsExecutor.executeQueryDeliverySchedule.mock.calls[0][0];
    expect(args.excludeStatuses).toEqual(['cancelled']);
    expect(result.reply).toContain('sem cancelados');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('ambiguidade de status vira esclarecimento e NÃO executa consulta — PR #366', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('pedidos atrasados e concluídos'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query_clarification' });
    expect(toolsExecutor.executeQueryOrdersView).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Fase D — golden suite: planner de clientes (PR #371)', () => {
  beforeEach(() => resetModelFailures());

  it('cliente nomeada na frase completa da triagem (com telefone e valor fictícios) — PR #371', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest(
      'A cliente Helena Prado, do telefone 11977776666, pediu um orçamento de R$ 420. O que falta para concluir o pedido dela?',
    ));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Helena Prado');
    expect(result.reply).toContain('Saldo a receber');
    expect(result.reply).toContain('250,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('devedores: "quem está devendo?" agrega por cliente, maior saldo primeiro — PR #371', async () => {
    const debtorOrders = [
      order({ orderId: 'ord-fict-2', orderNumber: '#2099-0002', customerId: ritaCamara.id, customerName: 'Rita Câmara', remainingAmount: 480, paidAmount: 0, totalPrice: 480 }),
      order(),
    ];
    const { deps, generateContent } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({
        orders: debtorOrders, totalFound: 2, hasMore: false, isPartial: false,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quem está devendo?'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Clientes com saldo em aberto');
    expect(result.reply.indexOf('Rita Câmara')).toBeLessThan(result.reply.indexOf('Helena Prado'));
    expect(result.reply).toContain('480,00');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('ambiguidade de nome vira esclarecimento com as candidatas, sem executar histórico — PR #371', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('qual o saldo da Helena?'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'customer_query_clarification' });
    expect(result.reply).toContain('Helena Prado');
    expect(result.reply).toContain('Helena Paiva');
    expect(toolsExecutor.executeGetCustomerHistory).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up "e quanto ela já pagou?" reconstrói a cliente do histórico — PR #371', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('e quanto ela já pagou?', {
      history: [{ role: 'user', text: 'qual o saldo da Helena Prado?' }],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Helena Prado');
    expect(result.reply).toContain('170,00');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Fase D — golden suite: planner de equipe e FAQ de ajuda (fase 3B)', () => {
  beforeEach(() => resetModelFailures());

  const teamMembers = [
    { uid: 'u-fict-1', name: 'Helena Prado', email: 'helena@ficticio.local', role: 'admin', active: true },
    { uid: 'u-fict-2', name: 'Rita Câmara', email: 'rita@ficticio.local', role: 'funcionario', active: true },
    { uid: 'u-fict-3', name: 'Marcos Vale', email: 'marcos@ficticio.local', role: 'funcionario', active: false },
  ];
  const teamDeps = () => makeDeps({
    executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: teamMembers })),
  });

  it('"quem é a equipe?" lista o cadastro real sem Gemini e sem e-mail — fase 3B', async () => {
    const { deps, generateContent } = teamDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'team_query' });
    expect(result.reply).toContain('Helena Prado');
    expect(result.reply).toContain('Marcos Vale');
    expect(result.reply).not.toContain('@ficticio.local');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('"quem está de folga hoje?" NÃO vira lista do cadastro: sem dado de escala, segue no modelo — fase 3B', async () => {
    const { deps, generateContent, toolsExecutor } = teamDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem está de folga hoje?'));
    expect(result.deterministicRoute).not.toBe('team_query');
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
    expect(generateContent).toHaveBeenCalled();
  });

  it('"como convido um novo membro para a equipe?" responde a FAQ de ajuda sem Gemini — fase 3B', async () => {
    const { deps, generateContent } = teamDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Como convido um novo membro para a equipe?'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'team_help' });
    expect(result.reply).toContain('Enviar Convite');
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Fase D — golden suite: financeiro comparativo (PR #354)', () => {
  beforeEach(() => resetModelFailures());

  it('"analisa por que o financeiro caiu" compara MTD com mesmo período e conclui a queda — PR #354', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('analisa por que o financeiro caiu'));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(result.reply).toContain('Caiu nessa base comparável');
    expect(result.reply.replace(/ /g, ' ')).toContain('R$ 500,00 vs. R$ 752,00');
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['month', 'last_month_same_period', 'last_month']);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('regressão: "Entregas da semana" no histórico NÃO vaza período para a análise — segue MTD (validação 2026-12-20)', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Analisa por que o financeiro caiu', {
      history: [
        { role: 'user', text: 'Entregas da semana' },
        { role: 'model', text: 'Encontrei 3 pedido(s) com entrega nesta semana.' },
      ],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(result.reply).toContain('mês atual até hoje contra o mesmo intervalo de dias do mês anterior');
    expect(result.reply).not.toContain('últimos 7 dias contra os 7 dias anteriores');
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['month', 'last_month_same_period', 'last_month']);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up financeiro legítimo continua herdando o contexto — "resumo financeiro do mês" → "e por que caiu?" (MTD)', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('e por que caiu?', {
      history: [{ role: 'user', text: 'resumo financeiro do mês' }],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['month', 'last_month_same_period', 'last_month']);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up anafórico herda período de turno financeiro — "resumo financeiro de setembro de 2026" → "e por que caiu?"', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('e por que caiu?', {
      history: [{ role: 'user', text: 'resumo financeiro de setembro de 2026' }],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['2026-09', '2026-08']);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up só de período muda o período da conversa financeira — setembro → "e em outubro de 2026?" → análise de outubro', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('por que o faturamento caiu?', {
      history: [
        { role: 'user', text: 'resumo financeiro de setembro de 2026' },
        { role: 'user', text: 'e em outubro de 2026?' },
      ],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['2026-10', '2026-09']);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('período explícito na mensagem atual vence o histórico — "deste mês" ignora setembro do histórico', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('compara o financeiro deste mês', {
      history: [{ role: 'user', text: 'resumo financeiro de setembro' }],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['month', 'last_month_same_period', 'last_month']);
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('Fase D — golden suite: casos negativos (nunca viram rota determinística)', () => {
  beforeEach(() => resetModelFailures());

  it('escrita pedida ("cancele o pedido") NÃO vira rota determinística — segue no Gemini', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('cancele o pedido da Helena Prado'));
    expect(result.deterministicRoute).toBeNull();
    expect(generateContent).toHaveBeenCalled();
    expect(toolsExecutor.executeQueryOrdersView).not.toHaveBeenCalled();
    expect(toolsExecutor.executeGetCustomerHistory).not.toHaveBeenCalled();
  });

  it('escrita pedida ("cria um pedido novo") NÃO vira rota determinística', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('cria um pedido novo para a Helena Prado de 30 convites'),
    );
    expect(result.deterministicRoute).toBeNull();
    expect(generateContent).toHaveBeenCalled();
  });

  it('pergunta criativa/livre ("escreva um poema") segue no Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('escreva um poema curto sobre papelaria personalizada'),
    );
    expect(result.deterministicRoute).toBeNull();
    expect(result.modelUsed).toBe('gemini-3.8-flash');
    expect(generateContent).toHaveBeenCalled();
  });

  it('pergunta de manual sem FAQ versionada segue no Gemini (não inventa FAQ)', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('como configuro a impressora térmica da loja?'),
    );
    expect(result.deterministicRoute).toBeNull();
    expect(generateContent).toHaveBeenCalled();
  });

  it('análise livre de risco ("quais pedidos correm risco de atraso?") segue no Gemini', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      adminRequest('Quais pedidos correm risco de atraso?'),
    );
    expect(result.deterministicRoute).toBeNull();
    expect(generateContent).toHaveBeenCalled();
  });
});

describe('Fase D — golden suite: planner de catálogo/lojinha (fase 3A)', () => {
  beforeEach(() => resetModelFailures());

  // Fixtures 100% fictícias de catálogo/lojinha (não existem em nenhum
  // ambiente): mesmo item com preço diferente no catálogo e na lojinha.
  const catalogDeps = () => makeDeps({
    executeListProducts: vi.fn(async () => ({
      success: true,
      totalCount: 2,
      products: [
        { id: 'prod-fict-caixa-kraft', name: 'Caixa Kraft 15x15', unitPrice: 12.5, category: 'Embalagens', leadTimeDays: 3 },
        { id: 'prod-fict-caixa-branca', name: 'Caixa Branca 20x20', unitPrice: 18, category: 'Embalagens', leadTimeDays: 5 },
      ],
    })),
    executeListSupplies: vi.fn(async () => ({ success: true, totalCount: 0, supplies: [] })),
    executeListPricingModels: vi.fn(async () => ({ success: true, totalCount: 0, models: [] })),
    executeListStoreProducts: vi.fn(async () => ({
      success: true,
      totalCount: 1,
      products: [
        { id: 'loja-fict-caixa-kraft', name: 'Caixa Kraft 15x15', price: 15.9, category: 'Embalagens', status: 'active', leadTimeDays: 3 },
      ],
    })),
  });

  it('preço de item nomeado cai em catalog_query com o preço do cadastro, sem Gemini', async () => {
    const { deps, generateContent } = catalogDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quanto custa a caixa kraft 15x15?'));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'catalog_query' });
    expect(result.reply).toContain('12,50');
    expect(result.reply).toContain('no catálogo');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('mesmo item na lojinha cai em store_query com o preço da vitrine', async () => {
    const { deps, generateContent } = catalogDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa a caixa kraft 15x15 na lojinha?'));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('15,90');
    expect(result.reply).toContain('na lojinha');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('follow-up “e na lojinha?” troca a fonte mantendo o item', async () => {
    const { deps } = catalogDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quanto custa a caixa kraft 15x15?'));
    const second = await handler(adminRequest('e na lojinha?', {
      history: [
        { role: 'user', text: 'Quanto custa a caixa kraft 15x15?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'products', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(second.reply).toContain('15,90');
  });

  it('ambiguidade de item vira esclarecimento, nunca escolha silenciosa', async () => {
    const { deps, generateContent } = catalogDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa caixa?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'catalog_query_clarification' });
    expect(result.reply).toContain('Caixa Kraft 15x15');
    expect(result.reply).toContain('Caixa Branca 20x20');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('lista da lojinha cai em store_query', async () => {
    const { deps } = catalogDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quais produtos estão na lojinha?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'store_query' });
    expect(result.reply).toContain('Caixa Kraft 15x15');
  });

  it('estimativa com artigo indefinido (“quanto custa um...”) NÃO vira planner — segue no Gemini', async () => {
    const { deps, generateContent } = catalogDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto custa um topo de bolo shaker?'));
    expect(result.deterministicRoute).toBeNull();
    expect(generateContent).toHaveBeenCalled();
  });
});
