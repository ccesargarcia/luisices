import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { matchDeterministicRoute } = require('../../../functions/ai/deterministicRoutes');
const { planFinancialAnalysis } = require('../../../functions/ai/financialAnalysis');
const { getPeriodInterval } = require('../../../functions/ai/tools');

const request = (message: string, extra: any = {}, profile: any = { role: 'admin', active: true }) => ({
  auth: { uid: 'admin-1' },
  authProfile: profile,
  data: { message, ...extra },
});

function summary(period: string, overrides: any = {}) {
  const labels: Record<string, string> = {
    month: 'Mês Atual (01/12/2026 a 15/12/2026)',
    last_month_same_period: 'Mês Anterior, mesmo período (01/11/2026 a 15/11/2026)',
    last_month: 'Mês Anterior (01/11/2026 a 30/11/2026)',
    '2026-09': 'Setembro de 2026 (01/09/2026 a 30/09/2026)',
    '2026-08': 'Agosto de 2026 (01/08/2026 a 31/08/2026)',
  };
  return {
    period,
    periodLabel: labels[period] || period,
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

function makeDeps(byPeriod: Record<string, any>) {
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
    executeFinancialSummary: vi.fn(async (args: any) => summary(args.period, byPeriod[args.period] || {})),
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

describe('Copiloto: análise financeira comparável', () => {
  it('frase exata de Caio não é atalho simples e planeja MTD vs mesmo período', () => {
    const message = 'analisa por que o financeiro caiu';
    expect(matchDeterministicRoute(message)).toBeNull();
    const plan = planFinancialAnalysis(message, [], new Date('2026-12-15T15:00:00-03:00'));
    expect(plan.currentArgs).toEqual({ period: 'month' });
    expect(plan.previousArgs).toEqual({ period: 'last_month_same_period' });
    expect(plan.contextArgs).toEqual({ period: 'last_month' });
  });

  it('responde com comparação e interpretação, não só o mês anterior', async () => {
    const { deps, generateContent, budgetManager, toolsExecutor } = makeDeps({
      month: {
        volumeTotalEmitido: 500, totalPedidosValidos: 2, totalRecebido: 200,
        totalPendenteReceber: 300, maiorPedidoValido: 300, concentracaoMaiorPedidoPercent: 60,
      },
      last_month_same_period: {
        volumeTotalEmitido: 752, totalPedidosValidos: 2, totalRecebido: 325,
        totalPendenteReceber: 427, ticketMedio: 376, maiorPedidoValido: 452,
        concentracaoMaiorPedidoPercent: 60.1,
      },
      last_month: {
        volumeTotalEmitido: 752, totalPedidosValidos: 2, totalRecebido: 325,
        totalPendenteReceber: 427, ticketMedio: 376,
      },
    });
    const handler = createAiAgentChatHandler(deps);
    const result = await handler(request('analisa por que o financeiro caiu'));

    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'financial_analysis' });
    expect(result.reply).toContain('Caiu nessa base comparável');
    expect(result.reply.replace(/\u00a0/g, ' ')).toContain('R$ 500,00 vs. R$ 752,00');
    expect(result.reply).toContain('Ticket médio por pedido válido');
    expect(result.reply).toContain('Leitura dos números');
    expect(result.reply).toContain('não provam uma causa externa');
    expect(result.reply).toContain('não entradas de caixa');
    expect(result.reply).not.toMatch(/^Resumo financeiro — Mês Anterior/);
    expect(toolsExecutor.executeFinancialSummary.mock.calls.map((call: any[]) => call[0].period))
      .toEqual(['month', 'last_month_same_period', 'last_month']);
    expect(toolsExecutor.executeFinancialSummary).toHaveBeenCalledWith(
      { period: 'month' },
      expect.objectContaining({ uid: 'admin-1', isAdmin: true }),
    );
    expect(generateContent).not.toHaveBeenCalled();
    expect(budgetManager.reserveBudget).not.toHaveBeenCalled();
  });

  it('corrige a premissa quando não caiu e trata base zero sem percentual inventado', async () => {
    const noFall = makeDeps({
      month: { volumeTotalEmitido: 900, totalPedidosValidos: 3 },
      last_month_same_period: { volumeTotalEmitido: 600, totalPedidosValidos: 2 },
      last_month: { volumeTotalEmitido: 1000, totalPedidosValidos: 4 },
    });
    const noFallResult = await createAiAgentChatHandler(noFall.deps)(
      request('por que o faturamento caiu?'),
    );
    expect(noFallResult.reply).toContain('Não caiu nessa base comparável');
    expect(noFallResult.reply).toContain('+50,0%');

    const zeroBase = makeDeps({
      month: { volumeTotalEmitido: 300, totalPedidosValidos: 1 },
      last_month_same_period: { volumeTotalEmitido: 0, totalPedidosValidos: 0 },
      last_month: { volumeTotalEmitido: 0, totalPedidosValidos: 0 },
    });
    const zeroResult = await createAiAgentChatHandler(zeroBase.deps)(
      request('compara o financeiro com o mês anterior'),
    );
    expect(zeroResult.reply).toContain('percentual indisponível com base zero');
    expect(zeroResult.reply).not.toContain('Infinity');
    expect(zeroResult.reply).not.toContain('NaN');
  });

  it('usa mês explícito do histórico do usuário e ignora rótulo da resposta anterior', () => {
    const explicit = planFinancialAnalysis('e por que caiu?', [
      { role: 'user', text: 'resumo financeiro de setembro de 2026' },
      { role: 'model', text: 'Resumo financeiro — Setembro de 2026' },
    ], new Date('2026-12-15T15:00:00-03:00'));
    expect(explicit.currentArgs).toEqual({ period: '2026-09' });
    expect(explicit.previousArgs).toEqual({ period: '2026-08' });

    const afterSummary = planFinancialAnalysis('analisa por que o financeiro caiu', [
      { role: 'model', text: 'Resumo financeiro — Mês Anterior (01/11/2026 a 30/11/2026)' },
    ], new Date('2026-12-15T15:00:00-03:00'));
    expect(afterSummary.currentArgs).toEqual({ period: 'month' });
    expect(afterSummary.previousArgs).toEqual({ period: 'last_month_same_period' });
  });

  it('regressão: turno não financeiro no histórico não vaza período (validação 2026-12-20)', () => {
    const now = new Date('2026-12-20T10:00:00-03:00');
    // Sequência real da validação: "Entregas da semana" → "Analisa por que o
    // financeiro caiu" caía em week × previous_7_days em vez do MTD do #354.
    const leaked = planFinancialAnalysis('Analisa por que o financeiro caiu', [
      { role: 'user', text: 'Entregas da semana' },
      { role: 'model', text: 'Encontrei 3 pedido(s) com entrega nesta semana.' },
    ], now);
    expect(leaked.currentArgs).toEqual({ period: 'month' });
    expect(leaked.previousArgs).toEqual({ period: 'last_month_same_period' });
    expect(leaked.contextArgs).toEqual({ period: 'last_month' });

    // Turno financeiro com período continua sendo herdado por pergunta nova.
    const financialWeek = planFinancialAnalysis('analisa por que o financeiro caiu', [
      { role: 'user', text: 'resumo financeiro da semana passada' },
    ], now);
    expect(financialWeek.currentArgs).toEqual({ period: 'previous_7_days' });
    expect(financialWeek.previousArgs).toEqual({ period: 'seven_days_before_previous' });

    // Follow-up só de período dentro da conversa financeira muda o período:
    // setembro → "e em outubro de 2026?" → análise compara outubro × setembro.
    const periodFollowUp = planFinancialAnalysis('por que o faturamento caiu?', [
      { role: 'user', text: 'resumo financeiro de setembro de 2026' },
      { role: 'user', text: 'e em outubro de 2026?' },
    ], now);
    expect(periodFollowUp.currentArgs).toEqual({ period: '2026-10' });
    expect(periodFollowUp.previousArgs).toEqual({ period: '2026-09' });

    // Mas turno de outro assunto depois do financeiro não vira "follow-up
    // de período": a análise segue no padrão MTD.
    const subjectChange = planFinancialAnalysis('analisa por que o financeiro caiu', [
      { role: 'user', text: 'resumo financeiro' },
      { role: 'user', text: 'Entregas da semana' },
    ], now);
    expect(subjectChange.currentArgs).toEqual({ period: 'month' });
    expect(subjectChange.previousArgs).toEqual({ period: 'last_month_same_period' });
  });

  it('não-admin não analisa outro colaborador; admin passa o identificador com escopo', async () => {
    const deniedDeps = makeDeps({});
    const deniedHandler = createAiAgentChatHandler(deniedDeps.deps);
    await expect(deniedHandler(request(
      'analisa por que o financeiro da Maria caiu',
      {},
      { role: 'user', active: true, displayName: 'Caio' },
    ))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(deniedDeps.toolsExecutor.executeFinancialSummary).not.toHaveBeenCalled();

    const adminDeps = makeDeps({
      month: { volumeTotalEmitido: 100, totalPedidosValidos: 1 },
      last_month_same_period: { volumeTotalEmitido: 200, totalPedidosValidos: 1 },
      last_month: { volumeTotalEmitido: 200, totalPedidosValidos: 1 },
    });
    await createAiAgentChatHandler(adminDeps.deps)(
      request('analisa por que o financeiro da Maria caiu'),
    );
    expect(adminDeps.toolsExecutor.executeFinancialSummary).toHaveBeenCalledWith(
      { period: 'month', userIdentifier: 'Maria' },
      expect.objectContaining({ uid: 'admin-1', isAdmin: true }),
    );
  });

  it('distingue base de comparação, mês nomeado e filtros não suportados', () => {
    const now = new Date('2026-12-15T15:00:00-03:00');
    const comparison = planFinancialAnalysis(
      'compara o financeiro deste mês com o mês anterior', [], now,
    );
    expect(comparison.currentArgs).toEqual({ period: 'month' });
    expect(comparison.previousArgs).toEqual({ period: 'last_month_same_period' });

    const namedMonth = planFinancialAnalysis(
      'analisa o financeiro de Setembro de 2026', [], now,
    );
    expect(namedMonth.currentArgs).toEqual({ period: '2026-09' });
    expect(namedMonth.userIdentifier).toBeNull();

    const lowercaseCollaborator = planFinancialAnalysis(
      'analisa por que o financeiro da maria caiu', [], now,
    );
    expect(lowercaseCollaborator.userIdentifier).toBe('maria');

    expect(planFinancialAnalysis(
      'compare as vendas do cliente João em setembro e outubro', [], now,
    )).toBeNull();
    expect(planFinancialAnalysis(
      'analisa por que as vendas de caixas caíram', [], now,
    )).toBeNull();

    expect(planFinancialAnalysis('analisa o financeiro de ontem', [], now).currentArgs)
      .toEqual({ period: 'yesterday' });
    expect(planFinancialAnalysis('analisa o financeiro de ontem', [], now).previousArgs)
      .toEqual({ period: 'two_days_ago' });
    const annual = planFinancialAnalysis('compara o financeiro de 2026 com 2025', [], now);
    expect(annual.currentArgs).toEqual({ period: 'year' });
    expect(annual.previousArgs).toEqual({ period: 'previous_year_same_period' });

    const relativeAndNamed = planFinancialAnalysis(
      'compara o financeiro deste mês com setembro', [], now,
    );
    expect(relativeAndNamed.currentArgs).toEqual({ period: 'month' });
    expect(relativeAndNamed.previousArgs).toEqual({ period: '2026-09' });

    const selfScope = planFinancialAnalysis('compara o meu financeiro este mês', [
      { role: 'user', text: 'analisa o financeiro da Maria' },
    ], now);
    expect(selfScope.userIdentifier).toBeNull();
    expect(selfScope.selfScope).toBe(true);

    const yesterdayFollowUp = planFinancialAnalysis('analisa por que caiu', [
      { role: 'user', text: 'resumo financeiro de setembro' },
      { role: 'user', text: 'resumo financeiro de ontem' },
    ], now);
    expect(yesterdayFollowUp.currentArgs).toEqual({ period: 'yesterday' });
    expect(yesterdayFollowUp.previousArgs).toEqual({ period: 'two_days_ago' });

    expect(planFinancialAnalysis(
      'compara o financeiro e lista as entregas de hoje', [], now,
    )).toBeNull();

    const globalScope = planFinancialAnalysis('compara o financeiro geral este mês', [
      { role: 'user', text: 'analisa o financeiro da Maria' },
    ], now);
    expect(globalScope.userIdentifier).toBeNull();
    expect(globalScope.selfScope).toBe(false);

    const previousWeek = planFinancialAnalysis('compara o financeiro da semana passada', [], now);
    expect(previousWeek.currentArgs).toEqual({ period: 'previous_7_days' });
    expect(previousWeek.previousArgs).toEqual({ period: 'seven_days_before_previous' });

    const sharedYear = planFinancialAnalysis(
      'compara o financeiro de setembro e outubro de 2025', [], now,
    );
    expect(sharedYear.currentArgs).toEqual({ period: '2025-10' });
    expect(sharedYear.previousArgs).toEqual({ period: '2025-09' });

    const currentMonthOverride = planFinancialAnalysis('compara o financeiro deste mês', [
      { role: 'user', text: 'resumo financeiro de setembro' },
    ], now);
    expect(currentMonthOverride.currentArgs).toEqual({ period: 'month' });
    expect(currentMonthOverride.previousArgs).toEqual({ period: 'last_month_same_period' });

    const metricFollowUp = planFinancialAnalysis('e por que caiu?', [
      { role: 'user', text: 'analisa por que o faturamento caiu em setembro' },
    ], now);
    expect(metricFollowUp.metric.field).toBe('faturamentoRealizado');
    expect(metricFollowUp.currentArgs).toEqual({ period: '2026-09' });

    const currentMonthFollowUp = planFinancialAnalysis('analisa por que caiu', [
      { role: 'user', text: 'resumo financeiro de setembro' },
      { role: 'user', text: 'compara o financeiro deste mês' },
    ], now);
    expect(currentMonthFollowUp.currentArgs).toEqual({ period: 'month' });
    expect(currentMonthFollowUp.previousArgs).toEqual({ period: 'last_month_same_period' });

    const currentYear = planFinancialAnalysis('compara o financeiro deste ano', [], now);
    expect(currentYear.currentArgs).toEqual({ period: 'year' });
    expect(currentYear.previousArgs).toEqual({ period: 'previous_year_same_period' });

    const volumeOverride = planFinancialAnalysis('compara o volume total emitido este mês', [
      { role: 'user', text: 'analisa por que o faturamento caiu em setembro' },
    ], now);
    expect(volumeOverride.metric.field).toBe('volumeTotalEmitido');

    const personalFollowUp = planFinancialAnalysis('analisa por que caiu', [
      { role: 'user', text: 'analisa o financeiro da Maria em setembro' },
      { role: 'user', text: 'compara o meu financeiro este mês' },
    ], now);
    expect(personalFollowUp.userIdentifier).toBeNull();
    expect(personalFollowUp.selfScope).toBe(true);
  });

  it('faturamento usa pedidos concluídos como métrica principal', async () => {
    const { deps } = makeDeps({
      month: { volumeTotalEmitido: 1000, totalPedidosValidos: 4, faturamentoRealizado: 100, pedidosConcluidos: 1 },
      last_month_same_period: { volumeTotalEmitido: 800, totalPedidosValidos: 4, faturamentoRealizado: 700, pedidosConcluidos: 3 },
      last_month: { volumeTotalEmitido: 900, totalPedidosValidos: 4, faturamentoRealizado: 750, pedidosConcluidos: 3 },
    });
    const result = await createAiAgentChatHandler(deps)(
      request('analisa por que o faturamento caiu'),
    );
    expect(result.reply).toContain('Caiu nessa base comparável: o valor de pedidos concluídos');
    expect(result.reply).toContain('volume de pedidos não cancelados variou +R$');
  });

  it('escopo próprio de admin filtra pelo UID do chamador', async () => {
    const { deps, toolsExecutor } = makeDeps({
      month: { volumeTotalEmitido: 100, totalPedidosValidos: 1 },
      last_month_same_period: { volumeTotalEmitido: 200, totalPedidosValidos: 1 },
      last_month: { volumeTotalEmitido: 200, totalPedidosValidos: 1 },
    });
    await createAiAgentChatHandler(deps)(request('compara o meu financeiro este mês'));
    expect(toolsExecutor.executeFinancialSummary).toHaveBeenCalledWith(
      { period: 'month', userIdentifier: 'admin-1' },
      expect.objectContaining({ uid: 'admin-1', isAdmin: true }),
    );
  });

  it('período mesmo intervalo termina no mesmo dia/hora do mês anterior', () => {
    const interval = getPeriodInterval(
      'last_month_same_period',
      new Date('2026-12-15T15:04:05-03:00'),
    );
    expect(interval.periodLabel).toContain('01/11/2026 a 15/11/2026');
    expect(interval.startDate.toISOString()).toBe('2026-11-01T03:00:00.000Z');
    expect(interval.endDate.toISOString()).toBe('2026-11-15T18:04:05.999Z');
  });
});
