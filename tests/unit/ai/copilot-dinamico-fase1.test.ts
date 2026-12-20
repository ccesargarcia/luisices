import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { parseOrderQuery, parseOrderFollowUp, formatOrderList, serializeOrderPlan, planFromSerialized } = require('../../../functions/ai/dynamicOrderQueries');
const { matchStoreHelp } = require('../../../functions/ai/storeHelp');
import { COPILOT_SUGGESTIONS } from '../../../src/app/utils/copilotSuggestions';

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

const order = (overrides: any = {}) => ({
  orderId: 'ord-1',
  orderNumber: '#2026-0001',
  customerName: 'Maria',
  productName: 'Caixinha',
  deliveryDate: '2026-12-20',
  status: 'in-progress',
  totalPrice: 100,
  remainingAmount: 40,
  assignedToName: 'Ana',
  ...overrides,
});

function makeDeps() {
  const generateContent = vi.fn(async () => ({
    modelUsed: 'gemini-3.8-flash',
    attempts: [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 12 }],
    tokens: { totalTokens: 10, cachedContentTokens: 0 },
    data: { candidates: [{ content: { parts: [{ text: 'resposta do modelo' }] } }] },
  }));
  const budgetManager = {
    reserveBudget: vi.fn(async () => ({ reservedTokens: 2000 })),
    releaseBudget: vi.fn(async () => {}),
    reconcileBudget: vi.fn(async () => {}),
  };
  const repositories = { getCatalogKnowledge: vi.fn(async () => 'catálogo') };
  const toolsExecutor = {
    executeDailyBriefing: vi.fn(async () => ({
      todayDate: '2026-12-19', delayedCount: 0, todayDeliveriesCount: 0,
      inProgressCount: 0, pendingPaymentTotal: 0,
    })),
    executeFinancialSummary: vi.fn(async () => ({})),
    executeQueryOrdersView: vi.fn(async () => ({
      orders: [order()], totalFound: 1, hasMore: false, isPartial: false,
    })),
    executeQueryDeliverySchedule: vi.fn(async () => ({
      orders: [order()], totalFound: 1, hasMore: false, isPartial: false,
    })),
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
    toolsExecutor,
    repositories,
  };
}

describe('Copiloto dinâmico fase 1: pedidos, agenda e lojinha sem Gemini', () => {
  it('chip da lojinha cai na FAQ determinística, inclusive label com emoji e histórico com erro', async () => {
    const chip = COPILOT_SUGGESTIONS.find((s) => s.route === 'store_help');
    expect(chip).toBeTruthy();
    expect(matchStoreHelp(chip!.prompt)).not.toBeNull();
    expect(matchStoreHelp(chip!.label)).not.toBeNull();

    const { deps, generateContent, repositories } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest(chip!.label, {
      history: [{ role: 'assistant', text: 'erro anterior' }],
      context: { screen: 'whatsapp', references: [] },
    }));
    expect(result).toMatchObject({
      success: true, modelUsed: null, catalogLoaded: false, deterministicRoute: 'store_help',
    });
    expect(result.reply).toContain('Fotos em Lote');
    expect(result.reply).toContain('Publicar (N)');
    expect(generateContent).not.toHaveBeenCalled();
    expect(repositories.getCatalogKnowledge).not.toHaveBeenCalled();
  });

  it('FAQ da lojinha não intercepta erro, ação nem intenção mista', () => {
    expect(matchStoreHelp('Como publicar em lote por fotos na lojinha? Deu erro')).toBeNull();
    expect(matchStoreHelp('Publica esses produtos em lote por fotos na lojinha')).toBeNull();
    expect(matchStoreHelp('Como publicar em lote por fotos na lojinha e quais pedidos estão atrasados?')).toBeNull();
  });

  it('parser dinâmico: status, pagamento, ranking, limite e janela', () => {
    expect(parseOrderQuery('Quais pedidos estão atrasados?')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
    expect(parseOrderQuery('pedidos em produção')).toMatchObject({
      kind: 'orders', args: { status: 'in-progress' },
    });
    expect(parseOrderQuery('quantos pendentes?')).toMatchObject({
      kind: 'orders', args: { status: 'pending' },
    });
    expect(parseOrderQuery('pedidos concluídos')).toMatchObject({
      kind: 'orders', args: { status: 'completed' },
    });
    expect(parseOrderQuery('pedidos cancelados')).toMatchObject({
      kind: 'orders', args: { status: 'cancelled' },
    });
    expect(parseOrderQuery('pedidos sem sinal')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'pending' },
    });
    expect(parseOrderQuery('pedidos não pagos')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'pending' },
    });
    expect(parseOrderQuery('pedidos com pagamento parcial')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'partial' },
    });
    expect(parseOrderQuery('pedidos com maior saldo')).toMatchObject({
      kind: 'orders',
      args: { paymentStatus: 'unpaid', sortBy: 'remainingAmount', sortDirection: 'desc' },
    });
    expect(parseOrderQuery('top 5 pedidos atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado', limit: 5 },
    });
    expect(parseOrderQuery('entregas da semana')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('entregas dos próximos 3 dias')).toMatchObject({ kind: 'schedule', days: 3 });
  });

  it('ambiguidade vira pergunta; risco, equipe e escrita seguem no Gemini', () => {
    expect(parseOrderQuery('pedidos atrasados e concluídos')?.kind).toBe('clarify');
    expect(parseOrderQuery('pedidos')).toMatchObject({ kind: 'clarify' });
    expect(parseOrderQuery('Quais pedidos correm risco de atraso?')).toBeNull();
    expect(parseOrderQuery('Quais pedidos estão atribuídos à minha equipe?')).toBeNull();
    expect(parseOrderQuery('Cria um pedido novo para a Maria')).toBeNull();
    expect(parseOrderQuery('Gerar mensagem de cobrança para cliente')).toBeNull();
    // Mutação nunca vira lista silenciosa.
    expect(parseOrderQuery('Cancele os pedidos em produção')).toBeNull();
    expect(parseOrderQuery('Exclua os pedidos cancelados')).toBeNull();
    expect(parseOrderQuery('pedidos não atrasados')).toBeNull();
    expect(parseOrderQuery('pedidos sem atraso')).toBeNull();
    expect(parseOrderQuery('pedidos em produção e resumo do financeiro')).toBeNull();
  });

  it('lista de pedidos responde do executor sem Gemini, com filtros e saldo visíveis', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('⚠️ Quais pedidos estão atrasados?', {
      history: [{ role: 'assistant', text: 'erro anterior' }],
    }));
    expect(result).toMatchObject({ modelUsed: null, deterministicRoute: 'order_query' });
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'atrasado' }),
      expect.anything(),
    );
    expect(result.reply).toContain('status: atrasados');
    expect(result.reply).toContain('saldo');
    expect(result.reply).toContain('resp. Ana');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('entregas da semana usam a agenda indexada com janela de 7 dias', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('entregas da semana'));
    expect(result.deterministicRoute).toBe('order_query');
    const args = toolsExecutor.executeQueryDeliverySchedule.mock.calls[0][0];
    const span = (Date.parse(args.endDate) - Date.parse(args.startDate)) / 86400000;
    expect(span).toBe(6);
    expect(result.reply).toContain('próximos 7 dias');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('entregas da semana excluem cancelados por padrão e mantêm concluídos com status visível', async () => {
    // Regressão da validação logada de 2026-12-20: a rota schedule não
    // passava status e o executor usava 'all', então pedido cancelado
    // com entrega na janela apareceria como entrega — divergindo do
    // daily_briefing, que exclui cancelados. Concluído continua.
    const fixture = [
      order({ orderNumber: '#2026-0101', status: 'cancelled', deliveryDate: '2026-12-21' }),
      order({ orderNumber: '#2026-0102', status: 'completed', deliveryDate: '2026-12-21' }),
      order({ orderNumber: '#2026-0103', status: 'pending', deliveryDate: '2026-12-22' }),
    ];
    const { deps, generateContent, toolsExecutor } = makeDeps();
    // Mock fiel ao executor real: honra o excludeStatuses opt-in antes
    // de totalizar/cortar, como a implementação em tools.js.
    toolsExecutor.executeQueryDeliverySchedule.mockImplementation(async (args: any) => {
      const excluded = new Set(args.excludeStatuses || []);
      const visible = fixture.filter((o) => !excluded.has(o.status));
      return { orders: visible, totalFound: visible.length, hasMore: false, isPartial: false };
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('entregas da semana'));
    expect(result.deterministicRoute).toBe('order_query');
    const args = toolsExecutor.executeQueryDeliverySchedule.mock.calls[0][0];
    expect(args.excludeStatuses).toEqual(['cancelled']);
    expect(result.reply).not.toContain('#2026-0101');
    expect(result.reply).toContain('#2026-0102');
    expect(result.reply).toContain('concluído');
    expect(result.reply).toContain('#2026-0103');
    expect(result.reply).toContain('pendente');
    expect(result.reply).toContain('sem cancelados');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('exclusão de cancelados da agenda sobrevive à referência estruturada e aos follow-ups', () => {
    expect(parseOrderQuery('entregas da semana')).toMatchObject({
      kind: 'schedule', args: { excludeStatuses: ['cancelled'] },
    });
    const seed = planFromSerialized(serializeOrderPlan(parseOrderQuery('entregas da semana')));
    expect(seed).toMatchObject({ kind: 'schedule', args: { excludeStatuses: ['cancelled'] } });
    // "mostra mais" sobre a agenda mantém a exclusão.
    expect(parseOrderFollowUp('mostra mais', [], seed)).toMatchObject({
      kind: 'schedule', args: { excludeStatuses: ['cancelled'] }, offset: 10,
    });
    // Status explícito no follow-up substitui a exclusão padrão: quem
    // pede "só os cancelados" precisa enxergar os cancelados.
    const onlyCancelled = parseOrderFollowUp('só os cancelados', [
      { role: 'user', text: 'entregas da semana' },
    ]);
    expect(onlyCancelled).toMatchObject({ kind: 'orders', args: { status: 'cancelled' } });
    expect(onlyCancelled?.args?.excludeStatuses).toBeUndefined();
    // Valor fora do enum na referência descarta o plano inteiro.
    expect(planFromSerialized({ kind: 'schedule', days: 7, excludeStatuses: ['hack'] })).toBeNull();
  });

  it('funcionário sem permissão de pedidos recebe negação clara sem vazar dado', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const request = {
      auth: { uid: 'func-1' },
      authProfile: {
        role: 'funcionario',
        active: true,
        permissions: { aiCopilot: true, orders: { view: false } },
      },
      data: { message: 'pedidos atrasados' },
    };
    await expect(createAiAgentChatHandler(deps)(request)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(toolsExecutor.executeQueryOrdersView).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('vazio, truncamento e parcial são declarados na lista', () => {
    const plan = parseOrderQuery('pedidos atrasados');
    expect(formatOrderList({ orders: [], totalFound: 0, hasMore: false }, plan))
      .toContain('Nenhum pedido encontrado');
    const truncated = formatOrderList(
      { orders: [order()], totalFound: 25, hasMore: true, isPartial: true },
      plan,
    );
    expect(truncated).toContain('Encontrei 25 pedido(s); mostrando 1');
    expect(truncated).toContain('limite de leitura');
    expect(truncated).toContain('mostra mais');
  });

  it('follow-ups: mostra mais, ordena por saldo e só os atrasados', async () => {
    const history = [{ role: 'user', text: 'pedidos em produção' }];
    expect(parseOrderFollowUp('mostra mais', history)).toMatchObject({ offset: 10 });
    expect(parseOrderFollowUp('ordena por saldo', history)).toMatchObject({
      args: { sortBy: 'remainingAmount', sortDirection: 'desc' },
    });
    expect(parseOrderFollowUp('só os atrasados', history)).toMatchObject({
      args: { status: 'atrasado' },
    });
    expect(parseOrderFollowUp('mostra mais', [])).toBeNull();
    // Ordenação + status no mesmo follow-up são aplicados juntos;
    // resto não representado não é descartado em silêncio.
    expect(parseOrderFollowUp('ordena por saldo só os atrasados', history)).toMatchObject({
      args: { status: 'atrasado', sortBy: 'remainingAmount', sortDirection: 'desc' },
    });
    expect(parseOrderFollowUp('ordena por saldo e manda para a Maria', history)).toBeNull();
    // Regressões do review: modificadores encadeados são replayados em
    // ordem e paginar de novo avança a página em vez de repetir.
    expect(parseOrderFollowUp('mostra mais', [
      { role: 'user', text: 'pedidos em produção' },
      { role: 'user', text: 'só os atrasados' },
    ])).toMatchObject({ args: { status: 'atrasado', offset: 10 } });
    expect(parseOrderFollowUp('mostra mais', [
      { role: 'user', text: 'pedidos atrasados' },
      { role: 'user', text: 'mostra mais' },
    ])).toMatchObject({ offset: 20 });
    // Data explícita nunca é descartada: hoje/amanhã viram janela de 1 dia
    // e período não representável segue no Gemini.
    expect(parseOrderQuery('pedidos pagos para amanhã')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 1,
    });
    expect(parseOrderQuery('pedidos em produção para hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
    expect(parseOrderQuery('pedidos atrasados da semana passada')).toBeNull();
    // Pendência de pagamento não é status de produção.
    expect(parseOrderQuery('pedidos pendentes de pagamento')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'pending' },
    });
    expect(parseOrderQuery('pedidos pendentes de pagamento')?.args?.status).toBeUndefined();
    expect(parseOrderQuery('pedidos com pagamento pendente')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'pending' },
    });
    // Próxima semana começa na segunda-feira seguinte, não hoje.
    const nextWeek = parseOrderQuery('entregas da próxima semana');
    expect(nextWeek).toMatchObject({ kind: 'schedule', days: 7 });
    expect(nextWeek?.windowOffsetDays).toBeGreaterThanOrEqual(1);
    expect(nextWeek?.windowOffsetDays).toBeLessThanOrEqual(7);
    // Ordenação da agenda vai nos args do executor, não só no rótulo.
    expect(parseOrderQuery('entregas da semana ordena por maior valor')).toMatchObject({
      kind: 'schedule', args: { sortBy: 'totalPrice', sortDirection: 'desc' },
    });

    // Plano efetivo sobrevive além da janela de 6 mensagens da UI via
    // referência estruturada validada, sem dado pessoal.
    const seed = planFromSerialized(serializeOrderPlan({
      ...parseOrderQuery('pedidos atrasados'),
      offset: 30,
    }));
    expect(parseOrderFollowUp('mostra mais', [], seed)).toMatchObject({ offset: 40 });
    expect(planFromSerialized({ kind: 'orders', status: 'hack' })).toBeNull();
    // Seed já inclui os modificadores do histórico: não replayar.
    expect(parseOrderFollowUp('mostra mais', [
      { role: 'user', text: 'pedidos atrasados' },
      { role: 'user', text: 'mostra mais' },
    ], seed)).toMatchObject({ offset: 40 });

    const { deps, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'pedidos atrasados' },
        { role: 'assistant', text: 'lista anterior' },
      ],
    }));
    expect(result.deterministicRoute).toBe('order_query');
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'atrasado', offset: 10 }),
      expect.anything(),
    );
    expect(result.references[0]).toMatchObject({
      kind: 'order_query',
      query: expect.objectContaining({ status: 'atrasado', offset: 10 }),
    });
  });
});
