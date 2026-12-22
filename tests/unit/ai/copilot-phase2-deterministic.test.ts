import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { matchDeterministicRoute } = require('../../../functions/ai/deterministicRoutes');

const request = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

function makeDeps(overrides: any = {}) {
  const generateContent = vi.fn(async () => ({
    modelUsed: 'gemini-3.8-flash',
    attempts: [],
    tokens: { totalTokens: 10, cachedContentTokens: 0 },
    data: { candidates: [{ content: { parts: [{ text: 'resposta do modelo' }] } }] },
  }));
  const budgetManager = {
    reserveBudget: vi.fn(async () => ({ reservedTokens: 2000 })),
    releaseBudget: vi.fn(async () => {}),
    reconcileBudget: vi.fn(async () => {}),
  };
  const toolsExecutor = {
    executeDailyBriefing: vi.fn(async () => ({
      todayDate: '2026-12-15', delayedCount: 0, todayDeliveriesCount: 2,
      inProgressCount: 3, pendingPaymentTotal: 150.5,
    })),
    executeFinancialSummary: vi.fn(async (args: any) => ({
      period: args.period, periodLabel: args.period === 'today' ? 'Hoje' : 'Dezembro/2026',
      faturamentoRealizado: 1000, volumeTotalEmitido: 1200, totalRecebido: 800,
      totalPendenteReceber: 400, ticketMedio: 250,
    })),
    executeQueryOrdersView: vi.fn(async () => ({
      orders: [{ orderNumber: '#1', customerName: 'Maria', productName: 'Caixa', totalPrice: 90, status: 'in-progress' }],
      totalFound: 1, hasMore: false,
    })),
    ...overrides.toolsExecutor,
  };
  return {
    deps: {
      repositories: { getCatalogKnowledge: vi.fn(async () => 'catálogo') },
      geminiClient: { generateContent },
      budgetManager,
      toolsExecutor,
    },
    generateContent,
    budgetManager,
    toolsExecutor,
  };
}

describe('Copiloto fase 2: roteador determinístico', () => {
  it('casa consultas inequívocas com acentos e variações', () => {
    expect(matchDeterministicRoute('Resumo do dia')).toEqual({ name: 'daily_briefing', args: {} });
    expect(matchDeterministicRoute('agenda de hoje?')).toEqual({ name: 'daily_briefing', args: {} });
    expect(matchDeterministicRoute('Como está meu dia?')).toEqual({ name: 'daily_briefing', args: {} });
    expect(matchDeterministicRoute('resumo financeiro')).toEqual({ name: 'get_financial_summary', args: { period: 'month' } });
    expect(matchDeterministicRoute('Como está meu financeiro hoje?')).toEqual({ name: 'get_financial_summary', args: { period: 'today' } });
    expect(matchDeterministicRoute('entregas de hoje')).toEqual({ name: 'query_orders_view', args: { deliveryDayOffset: 0 } });
    expect(matchDeterministicRoute('Quais pedidos tenho para entregar amanhã?')).toEqual({ name: 'query_orders_view', args: { deliveryDayOffset: 1 } });
  });

  it('não atalha análise, escrita, cliente específico nem múltiplas intenções', () => {
    for (const message of [
      'analisa por que o financeiro caiu',
      'muda o pedido de hoje',
      'e amanhã?',
      'resumo financeiro da Maria',
      'resumo do dia e financeiro do mês',
      'entregas de hoje da Maria',
      'por que tenho pedidos atrasados?',
      'cria um pedido para entregar hoje',
      'resumo financeiro de setembro',
      'pedidos em produção',
    ]) {
      expect(matchDeterministicRoute(message), message).toBeNull();
    }
  });
});

describe('Copiloto fase 2: execução sem Gemini nem orçamento', () => {
  it('resumo do dia responde direto com telemetria determinística', async () => {
    const { deps, generateContent, budgetManager, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(request('resumo do dia'));
    expect(result).toMatchObject({
      success: true, modelUsed: null, cachedContentTokens: 0,
      catalogLoaded: false, deterministicRoute: 'daily_briefing',
    });
    expect(result.reply).toContain('Entregas Hoje:** 2');
    expect(toolsExecutor.executeDailyBriefing).toHaveBeenCalledWith({}, expect.objectContaining({ uid: 'admin-1' }));
    expect(generateContent).not.toHaveBeenCalled();
    expect(budgetManager.reserveBudget).not.toHaveBeenCalled();
  });

  it('financeiro do mês e de hoje usam períodos exatos', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const month = await handler(request('resumo financeiro'));
    expect(month.deterministicRoute).toBe('get_financial_summary');
    expect(month.reply).toContain('Dezembro/2026');
    const today = await handler(request('como está meu financeiro hoje?'));
    expect(today.reply).toContain('Hoje');
    expect(toolsExecutor.executeFinancialSummary).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
    expect(toolsExecutor.executeFinancialSummary).toHaveBeenCalledWith({ period: 'today' }, expect.anything());
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('entregas de amanhã filtram pela data de entrega exata', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(request('entregas de amanhã'));
    expect(result.deterministicRoute).toBe('query_orders_view');
    expect(result.reply).toContain('#1');
    const args = toolsExecutor.executeQueryOrdersView.mock.calls[0][0];
    expect(args.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(args.endDate).toBe(args.startDate);
  });

  it('briefing sobrevive a histórico; imagem ou ambiguidade caem no Gemini', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    // Fase 1 (2026-12-19): frase inteira ancorada não depende do histórico;
    // um erro anterior na conversa não desliga o atalho.
    const withHistory = await handler(request('resumo do dia', { history: [{ role: 'user', text: 'oi' }] }));
    expect(withHistory.deterministicRoute).toBe('daily_briefing');
    await handler(request('resumo do dia', { image: { base64: 'abc', mimeType: 'image/jpeg' } }));
    const ambiguous = await handler(request('me ajuda a pensar no ateliê'));
    expect(ambiguous.deterministicRoute).toBeNull();
    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(toolsExecutor.executeDailyBriefing).toHaveBeenCalledTimes(1);
  });

  it('erro de permissão da ferramenta propaga sem chamar Gemini', async () => {
    const denied = new Error('Permissão insuficiente.');
    (denied as any).code = 'permission-denied';
    const { deps, generateContent } = makeDeps({
      toolsExecutor: { executeFinancialSummary: vi.fn(async () => { throw denied; }) },
    });
    const handler = createAiAgentChatHandler(deps);
    await expect(handler(request('resumo financeiro'))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(generateContent).not.toHaveBeenCalled();
  });
});
