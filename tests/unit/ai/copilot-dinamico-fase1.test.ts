import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { parseOrderQuery, parseOrderFollowUp, formatOrderList, serializeOrderPlan, planFromSerialized, ORDER_QUERY_GRAMMAR } = require('../../../functions/ai/dynamicOrderQueries');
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

describe('Copiloto dinâmico — restrição temporal não representável segue no Gemini (regressão P2 do #406)', () => {
  // Cada expressão temporal explícita que o planejador não representa
  // precisa retornar null (Gemini), nunca um plano sem o filtro de data.
  // Células: expressão × {com status, sem status}.
  const naoRepresentaveis: Array<[string, string]> = [
    // [com status, sem status]
    ['pedidos concluídos este mês', 'pedidos este mês'],
    ['pedidos concluídos neste mês', 'pedidos neste mês'],
    ['pedidos em produção nesse mês', 'pedidos nesse mês'],
    ['pedidos concluídos deste mês', 'pedidos deste mês'],
    ['pedidos concluídos no mês que vem', 'pedidos do mês que vem'],
    ['pedidos concluídos no próximo mês', 'pedidos do próximo mês'],
    ['pedidos concluídos este ano', 'pedidos deste ano'],
    ['pedidos concluídos ano passado', 'pedidos do ano passado'],
    ['pedidos concluídos no ano que vem', 'pedidos do ano que vem'],
    ['pedidos concluídos no próximo ano', 'pedidos do próximo ano'],
    ['pedidos concluídos na semana que vem', 'entregas da semana que vem'],
    ['pedidos concluídos na última semana', 'pedidos da última semana'],
    ['pedidos concluídos no último mês', 'pedidos do último mês'],
    ['pedidos concluídos nos últimos 7 dias', 'quantos atrasados nos últimos 7 dias?'],
    ['pedidos em produção em novembro de 2026', 'pedidos de novembro'],
    ['pedidos concluídos em março', 'pedidos de março'],
    ['pedidos pagos em janeiro', 'pedidos de janeiro'],
    // Já cobertos antes desta correção: confirmação de que continuam null.
    ['pedidos entregues ontem', 'pedidos de ontem'],
    ['pedidos concluídos anteontem', 'pedidos de anteontem'],
    ['pedidos concluídos no mês passado', 'pedidos do mês passado'],
    ['pedidos atrasados da semana passada', 'pedidos da semana passada'],
    ['pedidos entregues na sexta', 'pedidos de segunda'],
  ];

  for (const [comStatus, semStatus] of naoRepresentaveis) {
    it(`retorna null: "${comStatus}"`, () => {
      expect(parseOrderQuery(comStatus)).toBeNull();
    });
    it(`retorna null: "${semStatus}"`, () => {
      expect(parseOrderQuery(semStatus)).toBeNull();
    });
  }

  it('todos os nomes de mês como referência de período retornam null', () => {
    const meses = [
      'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
      'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
    ];
    for (const mes of meses) {
      expect(parseOrderQuery(`pedidos de ${mes}`)).toBeNull();
      expect(parseOrderQuery(`pedidos concluídos em ${mes}`)).toBeNull();
    }
  });

  it('janela de semana sem substantivo de entrega não é descartada em silêncio', () => {
    // Sem entregas/pedidos/encomendas, extractDeliveryWindow não casa e a
    // restrição temporal não pode sumir do plano.
    expect(parseOrderQuery('quantos concluídos esta semana?')).toBeNull();
    expect(parseOrderQuery('quantos atrasados na próxima semana?')).toBeNull();
    expect(parseOrderQuery('quantos atrasados nos próximos 7 dias?')).toBeNull();
    expect(parseOrderQuery('quantos pendentes nessa semana?')).toBeNull();
  });

  it('expressões representáveis não mudam: semana com substantivo de entrega, hoje e amanhã', () => {
    // "esta semana" com pedidos/entregas é a janela rolante de 7 dias de
    // extractDeliveryWindow, rotulada como "próximos 7 dias" na resposta.
    expect(parseOrderQuery('pedidos concluídos esta semana')).toMatchObject({
      kind: 'orders', args: { status: 'completed' }, windowDays: 7,
    });
    expect(parseOrderQuery('pedidos esta semana')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('quantos pedidos esta semana?')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('entregas da próxima semana')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('entregas dos próximos 3 dias')).toMatchObject({ kind: 'schedule', days: 3 });
    expect(parseOrderQuery('pedidos em produção para hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
    expect(parseOrderQuery('pedidos pagos para amanhã')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 1,
    });
    expect(parseOrderQuery('pedidos atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
  });
});

describe('Copiloto dinâmico — classe temporal fechada por consumo fiel (rodada 2 da regressão P2 do #406)', () => {
  // A guarda da rodada 1 enumerava formas de superfície e o revisor
  // provou 22 formulações que escapavam: 3 invertiam o período (semana
  // passada virando os próximos 7 dias) e 19 descartavam a restrição em
  // silêncio (plano só com status, windowDays null). A guarda nova
  // inverte a lógica: consome só o que o plano representa fielmente
  // (hoje/amanhã, janela de entrega casada) e qualquer marcador temporal
  // restante na frase retorna null (Gemini).

  // Classe A do revisor: a janela rolante casava "da semana"/"na semana"
  // dentro de uma referência a outro período e respondia o futuro.
  const invertidos = [
    'pedidos da semana anterior',
    'entregas na semana anterior',
    'pedidos concluídos da semana retrasada',
    'pedidos pendentes da semana anterior',
    // Variações da mesma classe: a janela rolante também não é a semana
    // de calendário (atual) nem a semana seguinte.
    'entregas da semana atual',
    'entregas da semana seguinte',
  ];
  for (const frase of invertidos) {
    it(`não inverte o período: "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toBeNull();
    });
  }

  // Classe B do revisor: restrição explícita descartada em silêncio.
  // Células: expressão × {com status, sem status}.
  const descartados: Array<[string, string]> = [
    ['pedidos concluídos no começo do mês', 'pedidos no começo do mês'],
    ['pedidos concluídos no fim do mês', 'pedidos no fim do mês'],
    ['pedidos concluídos no início do mês', 'pedidos no início do mês'],
    ['pedidos concluídos no mês atual', 'pedidos do mês atual'],
    ['pedidos concluídos do mês', 'pedidos do mês'],
    ['pedidos concluídos no último ano', 'pedidos do último ano'],
    ['pedidos concluídos em 2026', 'pedidos em 2026'],
    ['pedidos concluídos no ano de 2026', 'pedidos do ano de 2026'],
    ['pedidos concluídos nos últimos dias', 'pedidos nos últimos dias'],
    ['pedidos concluídos nos últimos 100 dias', 'pedidos nos últimos 100 dias'],
    ['pedidos concluídos nos últimos meses', 'pedidos nos últimos meses'],
    ['pedidos concluídos nas últimas semanas', 'pedidos nas últimas semanas'],
    ['pedidos concluídos no mês seguinte', 'pedidos do mês seguinte'],
    ['pedidos concluídos no mês retrasado', 'pedidos do mês retrasado'],
    ['pedidos concluídos no ano retrasado', 'pedidos do ano retrasado'],
    ['pedidos concluídos neste semestre', 'pedidos deste semestre'],
    ['pedidos concluídos há 7 dias', 'pedidos há 7 dias'],
    ['pedidos concluídos recentemente', 'pedidos pagos recentemente'],
  ];
  for (const [comStatus, semStatus] of descartados) {
    it(`retorna null: "${comStatus}"`, () => {
      expect(parseOrderQuery(comStatus)).toBeNull();
    });
    it(`retorna null: "${semStatus}"`, () => {
      expect(parseOrderQuery(semStatus)).toBeNull();
    });
  }

  it('retorna null: "quantos concluídos semana atual?" (forma exata do revisor)', () => {
    expect(parseOrderQuery('quantos concluídos semana atual?')).toBeNull();
    expect(parseOrderQuery('pedidos concluídos na semana atual')).toBeNull();
  });

  // Variações da mesma classe levantadas na rodada 2: qualquer menção a
  // unidade de período que o plano não consumiu fielmente é null.
  const variacoes = [
    'quantos concluídos semana retrasada?',
    'pedidos concluídos na semana retrasada',
    'pedidos concluídos no mês anterior',
    'pedidos da quinzena',
    'pedidos concluídos nesta quinzena',
    'pedidos concluídos deste ano',
    'pedidos concluídos do ano',
    'pedidos concluídos na primeira semana do mês',
    'pedidos concluídos na metade do mês',
    'pedidos concluídos na virada do mês',
    // "mês de aniversário" nomeia um mês do calendário (o do
    // aniversário): é referência de período, não tema — o tema puro,
    // sem a unidade de período, está nos controles abaixo.
    'pedidos concluídos no mês de aniversário',
    'pedidos concluídos depois de amanhã',
    'pedidos concluídos de hoje em diante',
    'pedidos concluídos no último trimestre',
    'pedidos concluídos há 2 semanas',
    'pedidos concluídos faz 7 dias',
    'pedidos concluídos em 15/01',
    'pedidos concluídos essa semana',
    'pedidos concluídos naquela semana',
    'pedidos concluídos desta semana',
    'pedidos concluídos no fim de semana',
    // Parte do dia é restrição temporal que a granularidade de dia do
    // plano não representa: nem com o "hoje" consumido ela pode sumir.
    'pedidos concluídos hoje de manhã',
    'pedidos concluídos antigos',
    'pedidos antigos',
  ];
  for (const frase of variacoes) {
    it(`retorna null (variação da classe): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toBeNull();
    });
  }

  it('controles representáveis não mudam', () => {
    expect(parseOrderQuery('pedidos para amanhã')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 1,
    });
    expect(parseOrderQuery('pedidos de hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
    expect(parseOrderQuery('entregas de hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
    expect(parseOrderQuery('entregas da semana')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('pedidos concluídos esta semana')).toMatchObject({
      kind: 'orders', args: { status: 'completed' }, windowDays: 7,
    });
    const nextWeek = parseOrderQuery('entregas da próxima semana');
    expect(nextWeek).toMatchObject({ kind: 'schedule', days: 7 });
    expect(nextWeek?.windowOffsetDays).toBeGreaterThanOrEqual(1);
    expect(parseOrderQuery('entregas dos próximos 3 dias')).toMatchObject({ kind: 'schedule', days: 3 });
    expect(parseOrderQuery('pedidos atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
    // FLIP DECLARADO da gramática fechada (E8): "pedidos de
    // aniversário" era clarify — mas o clarify era incidental ao
    // catch-all do parser antigo, não um filtro projetado. Sob a
    // gramática, "aniversário" é substantivo de conteúdo fora dela e a
    // frase segue no Gemini, como todo tema ("pedidos de casamento"
    // idem). O efeito cruzado na supersessão de contexto da equipe
    // está pinado na suíte fase3b (ressurreição de contexto).
    expect(parseOrderQuery('pedidos de aniversário')).toBeNull();
  });
});

describe('Copiloto dinâmico — sub-mecanismos temporais da rodada 3 (regressão P2 do #406)', () => {
  // A rodada 2 fechou a classe por consumo fiel e o revisor confirmou
  // as 22 formulações do veto original, mas vetou de novo por 3
  // sub-mecanismos da mesma classe, com 13 formulações provadas. Esta
  // rodada fecha os mecanismos, não as frases.

  // F1 — complemento nominal grudado na semana consumida: a janela
  // rolante casa "da semana"/"na semana", mas o complemento nomeia
  // OUTRA semana (a do natal, a santa, a do carnaval) e o plano
  // respondia os próximos 7 dias como se fosse ela.
  const semanaQualificada = [
    // Formulações provadas pelo revisor da rodada 2.
    'entregas da semana santa',
    'pedidos da semana de natal',
    'entregas na semana de natal',
    'entregas da semana do carnaval',
    'entregas da semana de pascoa',
    // Variações do mesmo mecanismo: qualquer semana (rolante ou da
    // próxima segunda) seguida de complemento nominal muda de
    // referente; adjetivo de festa colado ("santa") idem.
    'entregas da próxima semana de natal',
    'entregas na semana santa',
    'pedidos da semana santa',
    'entregas esta semana santa',
    'entregas da semana do aniversário',
    'entregas da semana de feriado',
    'entregas da semana das mães',
    'entregas da semana dos namorados',
    // "Inteira" delimita a semana de calendário, que a janela rolante
    // não é (mesmo julgamento da "semana atual" da rodada 2).
    'entregas da semana inteira',
  ];
  for (const frase of semanaQualificada) {
    it(`retorna null (F1, semana qualificada): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toBeNull();
    });
  }

  it('F1: "entregas da semana de hoje" continua null (hoje não é consumido com janela)', () => {
    expect(parseOrderQuery('entregas da semana de hoje')).toBeNull();
  });

  // F2 — preposição que altera o sentido da palavra-dia: o plano só
  // representa o dia exato (janela de 1 dia). "Depois de hoje",
  // "desde hoje", "antes de amanhã", "até hoje" são intervalos
  // abertos ou deslocados; o plano respondia o dia exato com rótulo
  // confiante ("depois de hoje" virava a janela de hoje).
  const diaComPreposicao = [
    // Formulações provadas pelo revisor da rodada 2.
    'pedidos concluídos depois de hoje',
    'pedidos concluídos desde hoje',
    'pedidos entregues antes de amanhã',
    // Variações do mesmo mecanismo: as demais preposições de
    // intervalo sobre hoje/amanhã, nos dois dias.
    'pedidos desde amanhã',
    'pedidos antes de hoje',
    'pedidos concluídos até hoje',
    'pedidos até amanhã',
    // Já eram null e continuam: confirmação de que a generalização
    // não reabriu o que o pré-cheque antigo cobria.
    'pedidos concluídos depois de amanhã',
    'pedidos a partir de hoje',
    'entregas a partir de amanhã',
  ];
  for (const frase of diaComPreposicao) {
    it(`retorna null (F2, preposição sobre o dia): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toBeNull();
    });
  }

  it('F2: controles do dia exato não mudam', () => {
    expect(parseOrderQuery('pedidos de hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
    expect(parseOrderQuery('pedidos para amanhã')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 1,
    });
    expect(parseOrderQuery('entregas de amanhã')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 1,
    });
    // Consumo parcial continua null: um dos dois dias sobra.
    expect(parseOrderQuery('pedidos de hoje e amanhã')).toBeNull();
    // Julgamento declarado: "por hoje" é "para hoje" — o dia exato,
    // fielmente representado pela janela de 1 dia. Não entra no F2.
    expect(parseOrderQuery('pedidos por hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
  });

  // F3 — abreviações e grafias correntes de celular fora do léxico de
  // detecção: a restrição caía em clarify ou em lista sem filtro.
  // Abreviação não é consumida (nem "hj" vira hoje): o destino é
  // null, e o Gemini entende a forma curta.
  const abreviacoes = [
    // Formulações provadas pelo revisor da rodada 2.
    'pedidos do fds',
    'pedidos concluídos no findi',
    'pedidos concluídos hj',
    'pedidos concluídos trasanteontem',
    // Variações da mesma família.
    'pedidos de hj',
    'pedidos no finde',
    'pedidos concluídos hje',
    'pedidos concluídos amnh',
    // "q vem" não é "que vem": a semana rolante casava e o "q vem"
    // sumia ("pedidos da semana q vem" respondia esta semana).
    'pedidos da semana q vem',
    'pedidos concluídos na semana q vem',
    // Abreviações de dia da semana digitadas no celular.
    'pedidos de seg',
    'pedidos concluídos na sex',
    'pedidos de sab',
    // Aumentativos: a fronteira de palavra impedia o casamento do
    // dia nomeado ("sabadão" não contém "sabado" delimitado).
    'pedidos concluídos no sabadão',
    'pedidos concluídos no domingão',
    // Com pontos, a normalização separa as letras: "f d s".
    'pedidos do f.d.s',
    // Já era null e continua.
    'pedidos do mes q vem',
  ];
  for (const frase of abreviacoes) {
    it(`retorna null (F3, abreviação/grafia): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toBeNull();
    });
  }

  it('F3: controles de grafia não mudam', () => {
    // Sem acento, "amanha" é a própria palavra normalizada: continua
    // consumida fielmente como amanhã.
    expect(parseOrderQuery('pedidos de amanha')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 1,
    });
    // "ter" solto NÃO entra no léxico: é verbo corrente ("quero ter
    // os pedidos de hoje") e a consulta representável não pode quebrar
    // por causa da abreviação de terça.
    expect(parseOrderQuery('quero ter os pedidos de hoje')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
  });

  it('controles representáveis das rodadas 1–2 não mudam', () => {
    expect(parseOrderQuery('entregas da semana')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('pedidos concluídos esta semana')).toMatchObject({
      kind: 'orders', args: { status: 'completed' }, windowDays: 7,
    });
    const nextWeek = parseOrderQuery('entregas da próxima semana');
    expect(nextWeek).toMatchObject({ kind: 'schedule', days: 7 });
    expect(nextWeek?.windowOffsetDays).toBeGreaterThanOrEqual(1);
    expect(parseOrderQuery('entregas dos próximos 3 dias')).toMatchObject({ kind: 'schedule', days: 3 });
    expect(parseOrderQuery('pedidos atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
  });
});

describe('Copiloto dinâmico — gramática fechada da consulta de pedidos (especificação aprovada com emendas E1–E9)', () => {
  // A gramática substitui o léxico temporal das rodadas 1–3: em vez de
  // reconhecer o proibido (aberto), ela apaga os spans representados e
  // só aceita a frase se todo token restante for filler. As regressões
  // das rodadas 1–3 (52 formulações dos vetos r1/r2 + 17 da r3) rodam
  // nos describes acima, já com o FILLER emendado, e continuam verdes.

  it('E1: "que" é filler e o relativo não quebra a consulta', () => {
    expect(parseOrderQuery('me mostra os pedidos que estão atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
    expect(parseOrderQuery('os pedidos que estão em produção')).toMatchObject({
      kind: 'orders', args: { status: 'in-progress' },
    });
  });

  it('E1: auxiliar de passado NÃO é filler — o plano denota o estado atual', () => {
    // Perdas declaradas da E1, pinadas: o passado desloca o conjunto.
    expect(parseOrderQuery('pedidos que foram entregues')).toBeNull();
    expect(parseOrderQuery('pedidos que estavam em produção')).toBeNull();
    expect(parseOrderQuery('pedidos que era para hoje')).toBeNull();
  });

  it('E1: trava — "entregas da semana que vem" continua null mesmo com "que" filler', () => {
    expect(parseOrderQuery('entregas da semana que vem')).toBeNull();
  });

  it('E2: cortesia é filler e os spans "por favor"/"por gentileza" são apagados', () => {
    expect(parseOrderQuery('oi, quantos pedidos atrasados?')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
    expect(parseOrderQuery('ola, pedidos sem sinal')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'pending' },
    });
    expect(parseOrderQuery('pedidos de hoje, obrigado')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
    expect(parseOrderQuery('lista os pedidos em produção por favor')).toMatchObject({
      kind: 'orders', args: { status: 'in-progress' },
    });
    expect(parseOrderQuery('lista os pedidos em produção, por gentileza')).toMatchObject({
      kind: 'orders', args: { status: 'in-progress' },
    });
    expect(parseOrderQuery('pedidos por favor')).toMatchObject({ kind: 'clarify' });
    expect(parseOrderQuery('pedidos atrasados e concluídos por favor')?.kind).toBe('clarify');
    // Saudação multipalavra NÃO entrou: continua null (parte do dia).
    expect(parseOrderQuery('bom dia, pedidos atrasados')).toBeNull();
    expect(parseOrderQuery('boa noite, pedidos atrasados')).toBeNull();
  });

  it('E3: restritivos, "já" e "também" são filler; com marcador temporal, o marcador reprova', () => {
    expect(parseOrderQuery('só os pedidos atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
    expect(parseOrderQuery('somente os pedidos concluídos')).toMatchObject({
      kind: 'orders', args: { status: 'completed' },
    });
    expect(parseOrderQuery('apenas os pedidos pagos')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'paid' },
    });
    expect(parseOrderQuery('pedidos já pagos')).toMatchObject({
      kind: 'orders', args: { paymentStatus: 'paid' },
    });
    expect(parseOrderQuery('pedidos atrasados também')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado' },
    });
    expect(parseOrderQuery('pedidos ja concluidos em novembro')).toBeNull();
  });

  it('E4: "como" é filler', () => {
    expect(parseOrderQuery('tem como ver os pedidos de hoje?')).toMatchObject({
      kind: 'orders', windowDays: 1, windowOffsetDays: 0,
    });
  });

  it('E5: só a palavra-dia do dayOffset extraído apaga; a outra reprova', () => {
    expect(parseOrderQuery('pedidos de hoje e amanhã')).toBeNull();
    expect(parseOrderQuery('pedidos de amanhã e hoje')).toBeNull();
    // Com janela presente, nenhuma palavra-dia apaga.
    expect(parseOrderQuery('entregas da semana de hoje')).toBeNull();
    expect(parseOrderQuery('entregas da semana para amanhã')).toBeNull();
  });

  it('E6: span da janela é o texto literal — zeros à esquerda viram plano (ganho pinado)', () => {
    expect(parseOrderQuery('entregas dos próximos 07 dias')).toMatchObject({ kind: 'schedule', days: 7 });
    expect(parseOrderQuery('entregas dos próximos 03 dias')).toMatchObject({ kind: 'schedule', days: 3 });
  });

  it('E6: pinos de fronteira do clamp da janela — 31 aceita, 32 e 0 reprovam', () => {
    expect(parseOrderQuery('entregas dos próximos 31 dias')).toMatchObject({ kind: 'schedule', days: 31 });
    expect(parseOrderQuery('entregas dos próximos 32 dias')).toBeNull();
    expect(parseOrderQuery('entregas dos próximos 0 dias')).toBeNull();
    // Assimetria aprovada: clamp de LIMITE continua plano (paginação
    // visível); o span do limite apaga pelo match, qualquer que seja
    // o valor extraído.
    expect(parseOrderQuery('top 0 pedidos')).toMatchObject({ kind: 'clarify' });
    expect(parseOrderQuery('top 5 pedidos atrasados')).toMatchObject({
      kind: 'orders', args: { status: 'atrasado', limit: 5 },
    });
  });

  it('E9: span de ordenação estendido — "data de entrega"/"prazo de entrega" preservam o clarify', () => {
    expect(parseOrderQuery('pedidos ordenados por data de entrega')).toMatchObject({ kind: 'clarify' });
    expect(parseOrderQuery('pedidos ordena por prazo de entrega')).toMatchObject({ kind: 'clarify' });
    // E a construção introdutor-chave sem direção (E7) idem.
    expect(parseOrderQuery('pedidos ordenados por valor')).toMatchObject({ kind: 'clarify' });
    expect(parseOrderQuery('pedidos ordena por valor')).toMatchObject({ kind: 'clarify' });
    expect(parseOrderQuery('pedidos classifica por saldo')).toMatchObject({ kind: 'clarify' });
  });

  it('contabilidade expõe o resto: o token fora da gramática é nomeado', () => {
    const { accountRemainder } = ORDER_QUERY_GRAMMAR;
    expect(accountRemainder('pedidos de aniversario', {
      window: null, dayOffset: null, sortMatch: null, limitMatch: null,
    })).toEqual(['aniversario']);
    expect(accountRemainder('pedidos atrasados', {
      window: null, dayOffset: null, sortMatch: null, limitMatch: null,
    })).toEqual([]);
  });
});

describe('Copiloto dinâmico — gramática fechada: trava do corpus em posição de uso (E8)', () => {
  // Corpus extraído mecanicamente (script descartável) de TODAS as
  // suítes que roteiam mensagens em tests/unit/ai: argumentos dos
  // parsers/roteadores + textos de histórico — 319 frases únicas.
  // Destinos sob o parser antigo: 280 null, 26 orders, 7 schedule,
  // 6 clarify. Sob a gramática: os 33 planos têm assinatura IDÊNTICA,
  // 3 clarifies sobrevivem e há exatamente 3 flips, todos clarify→null
  // e todos declarados abaixo. Esta trava pina os 39 destinos não-null.
  const planos: Array<[string, any]> = [
    ['entregas de hoje', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 0 }],
    ['⚠️ Quais pedidos estão atrasados?', { kind: 'orders', args: { limit: 10, status: 'atrasado' } }],
    ['pedidos em produção', { kind: 'orders', args: { limit: 10, status: 'in-progress' } }],
    ['pedidos com maior saldo', { kind: 'orders', args: { limit: 10, paymentStatus: 'unpaid', sortBy: 'remainingAmount', sortDirection: 'desc' } }],
    ['entregas da semana', { kind: 'schedule', days: 7, args: { limit: 10, excludeStatuses: ['cancelled'] } }],
    ['Entregas da semana', { kind: 'schedule', days: 7 }],
    ['Quais pedidos estão atrasados?', { kind: 'orders', args: { limit: 10, status: 'atrasado' } }],
    ['quantos pendentes?', { kind: 'orders', args: { limit: 10, status: 'pending' } }],
    ['pedidos concluídos', { kind: 'orders', args: { limit: 10, status: 'completed' } }],
    ['pedidos cancelados', { kind: 'orders', args: { limit: 10, status: 'cancelled' } }],
    ['pedidos sem sinal', { kind: 'orders', args: { limit: 10, paymentStatus: 'pending' } }],
    ['pedidos não pagos', { kind: 'orders', args: { limit: 10, paymentStatus: 'pending' } }],
    ['pedidos com pagamento parcial', { kind: 'orders', args: { limit: 10, paymentStatus: 'partial' } }],
    ['top 5 pedidos atrasados', { kind: 'orders', args: { limit: 5, status: 'atrasado' } }],
    ['entregas dos próximos 3 dias', { kind: 'schedule', days: 3 }],
    ['pedidos atrasados', { kind: 'orders', args: { limit: 10, status: 'atrasado' } }],
    ['pedidos pagos para amanhã', { kind: 'orders', args: { limit: 10, paymentStatus: 'paid' }, windowDays: 1, windowOffsetDays: 1 }],
    ['pedidos em produção para hoje', { kind: 'orders', args: { limit: 10, status: 'in-progress' }, windowDays: 1, windowOffsetDays: 0 }],
    ['pedidos pendentes de pagamento', { kind: 'orders', args: { limit: 10, paymentStatus: 'pending' } }],
    ['pedidos com pagamento pendente', { kind: 'orders', args: { limit: 10, paymentStatus: 'pending' } }],
    ['entregas da semana ordena por maior valor', { kind: 'schedule', days: 7, args: { limit: 10, sortBy: 'totalPrice', sortDirection: 'desc', excludeStatuses: ['cancelled'] } }],
    ['pedidos concluídos esta semana', { kind: 'orders', args: { limit: 10, status: 'completed' }, windowDays: 7 }],
    ['pedidos esta semana', { kind: 'schedule', days: 7 }],
    ['quantos pedidos esta semana?', { kind: 'schedule', days: 7 }],
    ['pedidos para amanhã', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 1 }],
    ['pedidos de hoje', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 0 }],
    ['entregas de amanhã', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 1 }],
    ['pedidos por hoje', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 0 }],
    ['pedidos de amanha', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 1 }],
    ['quero ter os pedidos de hoje', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 0 }],
    ['quais pedidos estão atrasados?', { kind: 'orders', args: { limit: 10, status: 'atrasado' } }],
    ['mostra os pedidos de hoje', { kind: 'orders', args: { limit: 10 }, windowDays: 1, windowOffsetDays: 0 }],
  ];
  for (const [frase, esperado] of planos) {
    it(`corpus preservado (plano idêntico): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toMatchObject(esperado);
    });
  }

  it('corpus preservado (plano idêntico): "entregas da próxima semana" (offset varia com o dia da semana)', () => {
    const plan = parseOrderQuery('entregas da próxima semana');
    expect(plan).toMatchObject({ kind: 'schedule', days: 7 });
    expect(plan?.windowOffsetDays).toBeGreaterThanOrEqual(1);
    expect(plan?.windowOffsetDays).toBeLessThanOrEqual(7);
  });

  const clarifiesPreservados = [
    'pedidos atrasados e concluídos',
    'e as entregas?',
    'pedidos',
  ];
  for (const frase of clarifiesPreservados) {
    it(`corpus preservado (clarify idêntico): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toMatchObject({ kind: 'clarify' });
    });
  }

  // Os 3 flips do inventário E8 — todos clarify→null, todos perda
  // declarada: substantivo de conteúdo ou qualificador temporal vago
  // que o clarify incidental do parser antigo mascarava.
  const flips: Array<[string, string]> = [
    // Substantivo de conteúdo (tema): o caso concreto da E8.
    ['pedidos de aniversário', 'tema fora da gramática'],
    // Qualificador temporal vago: mesma família de "antigos" e
    // "recentemente" (rodada 2) — recência sem janela definida.
    ['Mostra os pedidos recentes', 'qualificador temporal vago ("recentes")'],
    // Substantivo de conteúdo (canal): o planner de pedidos não
    // representa escopo de lojinha.
    ['quais são os pedidos da lojinha?', 'substantivo de conteúdo ("lojinha")'],
  ];
  for (const [frase, classe] of flips) {
    it(`corpus — flip declarado clarify→null (${classe}): "${frase}"`, () => {
      expect(parseOrderQuery(frase)).toBeNull();
    });
  }
});

describe('Copiloto dinâmico — gramática fechada: bateria de inserção e travas estruturais', () => {
  // Bateria do revisor da especificação: token temporal inserido em
  // qualquer posição de uma frase boa reprova — a gramática decide
  // pelo resto, não pela posição.
  const frasesBoas = [
    'pedidos atrasados',
    'entregas da semana',
    'pedidos pagos para amanhã',
  ];
  const tokensTemporais = [
    'novembro', 'ontem', 'cedo', 'uteis', 'santa', 'depois',
    'recentemente', 'semestre', '2026', 'segunda', 'ultimos',
  ];
  for (const base of frasesBoas) {
    for (const token of tokensTemporais) {
      it(`inserção reprova: "${token}" em "${base}" (início/meio/fim)`, () => {
        const palavras = base.split(' ');
        const meio = Math.min(2, palavras.length - 1);
        const inserida = [...palavras.slice(0, meio), token, ...palavras.slice(meio)].join(' ');
        expect(parseOrderQuery(`${token} ${base}`)).toBeNull();
        expect(parseOrderQuery(inserida)).toBeNull();
        expect(parseOrderQuery(`${base} ${token}`)).toBeNull();
      });
    }
  }

  it('anexo a span consumido reprova; substantivo desconhecido anexado reprova', () => {
    expect(parseOrderQuery('entregas da semana santa')).toBeNull();
    expect(parseOrderQuery('entregas da semana inteira')).toBeNull();
    expect(parseOrderQuery('pedidos de hoje cedo')).toBeNull();
    expect(parseOrderQuery('entregas dos próximos 7 dias úteis')).toBeNull();
    expect(parseOrderQuery('entregas dos próximos 7 dias corridos')).toBeNull();
    expect(parseOrderQuery('entregas da semana cheia')).toBeNull();
    expect(parseOrderQuery('entregas da semana corrida')).toBeNull();
    expect(parseOrderQuery('pedidos para amanhã de tardinha')).toBeNull();
    expect(parseOrderQuery('entregas da próxima semana de natal')).toBeNull();
    expect(parseOrderQuery('pedidos atrasados da maria')).toBeNull();
    expect(parseOrderQuery('pedidos do carlos')).toBeNull();
    expect(parseOrderQuery('entregas da semana da loja')).toBeNull();
  });

  it('trava estrutural: FILLER ∩ léxico temporal congelado = ∅', () => {
    // Fixture congelada do léxico removido (TEMPORAL_MARKERS das
    // rodadas 1–3) + as famílias "nunca filler" da especificação
    // (preposições temporais, "quando", parte do dia ampliada).
    const lexicoTemporal = [
      'semana', 'semanas', 'mes', 'meses', 'ano', 'anos', 'semestre', 'semestres',
      'trimestre', 'trimestres', 'bimestre', 'bimestres', 'quinzena', 'quinzenas',
      'decada', 'decadas', 'dia', 'dias',
      'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho',
      'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
      'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado', 'domingo',
      'sabadao', 'domingao', 'seg', 'qua', 'qui', 'sex', 'sab', 'dom',
      'ontem', 'anteontem', 'trasanteontem', 'hoje', 'amanha',
      'anterior', 'anteriores', 'retrasado', 'retrasada', 'retrasados', 'retrasadas',
      'seguinte', 'seguintes', 'atual', 'atuais',
      'passado', 'passada', 'passados', 'passadas',
      'ultimo', 'ultima', 'ultimos', 'ultimas',
      'recentemente', 'antigamente', 'antigo', 'antiga', 'antigos', 'antigas',
      'manha', 'tarde', 'noite', 'madrugada', 'cedo',
      'fds', 'findi', 'finde', 'find', 'hj', 'hje', 'amnh',
      'vem', 'diante', 'partir', 'depois', 'antes',
      'desde', 'ate', 'entre', 'apos', 'durante', 'quando',
    ];
    const { FILLER_TOKENS } = ORDER_QUERY_GRAMMAR;
    for (const token of lexicoTemporal) {
      expect(FILLER_TOKENS.has(token), `"${token}" não pode ser filler`).toBe(false);
    }
    // E os nunca-filler nomeados na especificação: 3ª pessoa e cortesia
    // multipalavra ficam fora.
    for (const token of ['dele', 'dela', 'deles', 'delas', 'seu', 'sua', 'seus', 'suas', 'ele', 'ela', 'eles', 'elas', 'bom', 'boa']) {
      expect(FILLER_TOKENS.has(token), `"${token}" não pode ser filler`).toBe(false);
    }
  });

  it('trava estrutural (E7): cada token do FILLER tem justificativa nomeada em grupo', () => {
    const { FILLER_GROUPS, FILLER_TOKENS } = ORDER_QUERY_GRAMMAR;
    const grupos = Object.entries(FILLER_GROUPS);
    expect(grupos.length).toBeGreaterThanOrEqual(10);
    const uniao = new Set<string>();
    for (const [nome, tokens] of grupos) {
      expect(tokens.length, `grupo ${nome} não pode ser vazio`).toBeGreaterThan(0);
      for (const token of tokens) {
        expect(uniao.has(token), `"${token}" em dois grupos`).toBe(false);
        uniao.add(token);
      }
    }
    expect(FILLER_TOKENS).toEqual(uniao);
    // "esta" fora (E7) e os auxiliares de passado fora (E1), pinados.
    expect(FILLER_TOKENS.has('esta')).toBe(false);
    for (const passado of ['foi', 'foram', 'era', 'estava', 'estavam']) {
      expect(FILLER_TOKENS.has(passado)).toBe(false);
    }
  });

  it('trava anti-deriva: padrão de extrator aparece UMA vez no arquivo — a definição compartilhada', () => {
    const source = readFileSync(
      new URL('../../../functions/ai/dynamicOrderQueries.js', import.meta.url),
      'utf8',
    );
    const g = ORDER_QUERY_GRAMMAR;
    const patterns = [
      ...g.STATUS_FILTERS.map((f: any) => f.pattern),
      ...g.PAYMENT_FILTERS.map((f: any) => f.pattern),
      ...g.SORT_RULES.map((r: any) => r.pattern),
      ...g.LIMIT_PATTERNS,
      g.WINDOW_INTENT_PATTERN,
      g.WINDOW_NEXT_WEEK_PATTERN,
      g.WINDOW_ROLLING_PATTERN,
      g.WINDOW_NEXT_DAYS_PATTERN,
      g.TODAY_PATTERN,
      g.TOMORROW_PATTERN,
    ];
    for (const pattern of patterns) {
      const occurrences = source.split(pattern.source).length - 1;
      expect(occurrences, `padrão ${pattern.source} deve aparecer 1 vez (definição), apareceu ${occurrences}`).toBe(1);
    }
    // E a contabilidade referencia as constantes compartilhadas em vez
    // de redeclarar padrões.
    const accounting = source.slice(source.indexOf('function accountRemainder'));
    expect(accounting).toContain('PAYMENT_FILTERS');
    expect(accounting).toContain('STATUS_FILTERS');
    expect(accounting).toContain('WINDOW_INTENT_PATTERN');
    expect(accounting).not.toContain('TEMPORAL_MARKERS');
    expect(source).not.toContain('hasUnconsumedTemporalMarker');
  });
});
