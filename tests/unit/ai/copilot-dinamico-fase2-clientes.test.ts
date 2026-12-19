import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseCustomerQuery,
  parseCustomerFollowUp,
  resolveCustomerByName,
  aggregateDebtors,
  formatDebtorsList,
  serializeCustomerPlan,
  customerPlanFromSerialized,
} = require('../../../functions/ai/dynamicCustomerQueries');
const { classifyIntent } = require('../../../functions/ai/telemetryIntent');
const { formatCustomerDetail } = require('../../../functions/ai/dynamicCustomerQueries');
const { AiToolsExecutor } = require('../../../functions/ai/tools');
const { AiDataRepositories, sanitizeOrderForAi } = require('../../../functions/ai/repositories');
const { getCallerScope } = require('../../../functions/ai/authorization');

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

const mariaSilva = { id: 'mariaSilva01', name: 'Maria Silva', phone: '11999990001', city: 'São Paulo' };
const mariaSouza = { id: 'mariaSouza02', name: 'Maria Souza', phone: '11999990002', city: 'Campinas' };
const anaTeste = { id: 'anaTeste03', name: 'Ana Teste', phone: '11988887777', city: 'São Paulo' };

const historyFor = (customer: any, orders: any[]) => ({
  customer: { id: customer.id, name: customer.name, phone: customer.phone, city: customer.city },
  orders,
  totalFound: orders.length,
  hasMore: false,
});

function makeDeps(overrides: any = {}) {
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
    executeDailyBriefing: vi.fn(async () => ({})),
    executeFinancialSummary: vi.fn(async () => ({})),
    executeQueryOrdersView: vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false })),
    executeQueryDeliverySchedule: vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false })),
    executeQueryCustomers: vi.fn(async () => ({ customers: [], totalScoped: 0, totalFiltered: 0, hasMore: false })),
    executeGetCustomerHistory: vi.fn(async () => historyFor(anaTeste, [])),
    ...overrides,
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
    toolsExecutor,
  };
}

describe('Copiloto dinâmico fase 2: parser de clientes', () => {
  it('casa variações de cliente nomeada e devedores', () => {
    expect(parseCustomerQuery('O que falta para concluir o pedido da cliente Ana Teste?')).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'ana teste', intent: 'detail',
    });
    expect(parseCustomerQuery('qual o saldo da Maria Silva?')).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'maria silva',
    });
    expect(parseCustomerQuery('histórico da cliente Maria Silva')).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'maria silva',
    });
    expect(parseCustomerQuery('últimos pedidos da Maria Silva')).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'maria silva',
    });
    expect(parseCustomerQuery('qual o telefone da cliente Ana Teste?')).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'ana teste', intent: 'contact',
    });
    expect(parseCustomerQuery('quanto a Maria Silva já pagou?')).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'maria silva', intent: 'paid',
    });
    expect(parseCustomerQuery('quem está devendo?')).toMatchObject({ kind: 'debtors' });
    expect(parseCustomerQuery('quais clientes têm saldo em aberto?')).toMatchObject({ kind: 'debtors' });
    expect(parseCustomerQuery('clientes com pagamento pendente')).toMatchObject({ kind: 'debtors' });
    expect(parseCustomerQuery('top 5 clientes devedores')).toMatchObject({ kind: 'debtors', limit: 5 });
  });

  it('não casa manual, escrita, análise nem intenção mista', () => {
    expect(parseCustomerQuery('Como criar pedidos e vincular minha voz pela Alexa?')).toBeNull();
    expect(parseCustomerQuery('Como publicar produtos em lote por fotos na lojinha?')).toBeNull();
    expect(parseCustomerQuery('crie uma mensagem de cobrança para a Maria Silva')).toBeNull();
    expect(parseCustomerQuery('cancele o pedido da Maria Silva')).toBeNull();
    expect(parseCustomerQuery('quem é a cliente mais importante?')).toBeNull();
    expect(parseCustomerQuery('qual o saldo da Maria Silva e o resumo do financeiro?')).toBeNull();
    expect(parseCustomerQuery('pedidos atrasados')).toBeNull();
    expect(parseCustomerQuery('resumo do dia')).toBeNull();
  });
});

describe('Copiloto dinâmico fase 2: resolução de nome em camadas', () => {
  const customers = [mariaSilva, mariaSouza, anaTeste];

  it('exata vence; prefixo único resolve; substring é último recurso', () => {
    expect(resolveCustomerByName('maria silva', customers)).toMatchObject({ status: 'found', customer: { id: 'mariaSilva01' } });
    expect(resolveCustomerByName('ana', customers)).toMatchObject({ status: 'found', customer: { id: 'anaTeste03' } });
    expect(resolveCustomerByName('silva', customers)).toMatchObject({ status: 'found', customer: { id: 'mariaSilva01' } });
    expect(resolveCustomerByName('souza', customers)).toMatchObject({ status: 'found', customer: { id: 'mariaSouza02' } });
  });

  it('2+ candidatas plausíveis viram ambiguidade, nunca escolha silenciosa', () => {
    const result = resolveCustomerByName('maria', customers);
    expect(result.status).toBe('ambiguous');
    expect(result.candidates.map((c: any) => c.id)).toEqual(['mariaSilva01', 'mariaSouza02']);
  });

  it('inexistente declara não encontrada; match só por cidade não resolve', () => {
    expect(resolveCustomerByName('joana', customers).status).toBe('not_found');
    const byCity = [{ id: 'cust-x', name: 'Beatriz Lima', phone: '', city: 'Maria' }];
    expect(resolveCustomerByName('maria', byCity).status).toBe('not_found');
  });
});

describe('Copiloto dinâmico fase 2: devedores', () => {
  const orders = [
    { customerId: 'c1', customerName: 'Maria Silva', status: 'in-progress', remainingAmount: 40, deliveryDate: '2026-12-20' },
    { customerId: 'c1', customerName: 'Maria Silva', status: 'pending', remainingAmount: 60, deliveryDate: '2026-12-18' },
    { customerId: 'c2', customerName: 'Ana Teste', status: 'pending', remainingAmount: 150, deliveryDate: '2026-12-22' },
    { customerId: 'c3', customerName: 'Sem Saldo', status: 'pending', remainingAmount: 0, deliveryDate: '2026-12-22' },
    { customerId: 'c4', customerName: 'Cancelada', status: 'cancelled', remainingAmount: 999, deliveryDate: '2026-12-22' },
    { customerId: 'c5', customerName: 'Concluída Devendo', status: 'completed', remainingAmount: 30, deliveryDate: '2026-12-10' },
  ];

  it('agrega por cliente, soma, ordena por saldo e ignora cancelado/zerado', () => {
    const debtors = aggregateDebtors(orders);
    expect(debtors.map((d: any) => d.name)).toEqual(['Ana Teste', 'Maria Silva', 'Concluída Devendo']);
    expect(debtors[1]).toMatchObject({ totalRemaining: 100, ordersCount: 2, nextDeliveryDate: '2026-12-18' });
  });

  it('formatação declara total e parcialidade', () => {
    const debtors = aggregateDebtors(orders);
    const text = formatDebtorsList(debtors.slice(0, 2), { kind: 'debtors', limit: 2, offset: 0 }, {
      totalDebtors: 3, totalRemaining: 280, isPartial: true, hasMore: true,
    });
    expect(text).toContain('Encontrei 3 cliente(s)');
    expect(text).toContain('280,00');
    expect(text).toContain('pode haver mais saldo');
    expect(text).toContain('mostra mais');
  });
});

describe('Copiloto dinâmico fase 2: referência estruturada e follow-ups', () => {
  it('serializa sem nome/telefone e valida enums/ids', () => {
    const serialized = serializeCustomerPlan({ kind: 'customer', customerId: 'anaTeste03', intent: 'detail' });
    expect(serialized).toEqual({ mode: 'customer', customerId: 'anaTeste03', intent: 'detail' });
    expect(JSON.stringify(serialized)).not.toContain('Ana');
    expect(customerPlanFromSerialized(serialized)).toMatchObject({ kind: 'customer', customerId: 'anaTeste03' });
    expect(customerPlanFromSerialized({ mode: 'customer', customerId: 'id com espaço' })).toBeNull();
    expect(customerPlanFromSerialized({ mode: 'debtors', limit: 999 })).toMatchObject({ kind: 'debtors', limit: 50 });
    expect(customerPlanFromSerialized({ mode: 'outro' })).toBeNull();
  });

  it('follow-up com seed: quanto ela já pagou, pedidos dela, contato dela', () => {
    const seed = customerPlanFromSerialized({ mode: 'customer', customerId: 'anaTeste03', intent: 'detail' });
    expect(parseCustomerFollowUp('e quanto ela já pagou?', [], seed)).toMatchObject({ kind: 'customer', intent: 'paid' });
    expect(parseCustomerFollowUp('mostra os pedidos dela', [], seed)).toMatchObject({ kind: 'customer', intent: 'detail' });
    expect(parseCustomerFollowUp('qual o telefone dela?', [], seed)).toMatchObject({ kind: 'customer', intent: 'contact' });
  });

  it('follow-up com seed: devedores pagina e reordena; ambígua resolve ordinal e "a outra"', () => {
    const debtors = customerPlanFromSerialized({ mode: 'debtors', limit: 10, offset: 0 });
    expect(parseCustomerFollowUp('mostra mais', [], debtors)).toMatchObject({ kind: 'debtors', offset: 10 });
    expect(parseCustomerFollowUp('ordena por nome', [], debtors)).toMatchObject({ kind: 'debtors', sortBy: 'name', offset: 0 });
    const ambiguous = customerPlanFromSerialized({ mode: 'ambiguous', candidateIds: ['mariaSilva01', 'mariaSouza02'] });
    expect(parseCustomerFollowUp('a primeira', [], ambiguous)).toMatchObject({ kind: 'customer', customerId: 'mariaSilva01' });
    expect(parseCustomerFollowUp('a outra', [], ambiguous)).toMatchObject({ kind: 'customer', customerId: 'mariaSouza02' });
  });

  it('follow-up sem seed reconstrói a cliente do histórico do usuário', () => {
    const history = [{ role: 'user', text: 'qual o saldo da Ana Teste?' }];
    expect(parseCustomerFollowUp('quanto ela já pagou?', history, null)).toMatchObject({
      kind: 'customer_lookup', nameQuery: 'ana teste', intent: 'paid',
    });
  });

  it('telemetria classifica a rota nova como clientes/planner', () => {
    expect(classifyIntent('qualquer', { deterministicRoute: 'customer_query' })).toMatchObject({
      intentDomain: 'clientes', routeTaken: 'planner',
    });
    expect(classifyIntent('qualquer', { deterministicRoute: 'customer_query_clarification' })).toMatchObject({
      intentDomain: 'clientes', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo',
    });
  });
});

describe('Copiloto dinâmico fase 2: regressões do review', () => {
  it('saldo a receber inclui pedido concluído não cancelado com saldo positivo', () => {
    const history = historyFor(anaTeste, [
      {
        orderNumber: '#2026-0009', productName: 'Kit festa', quantity: 1,
        deliveryDate: '2026-12-10', status: 'completed', createdAt: '2026-12-01',
        totalPrice: 300, paidAmount: 200, remainingAmount: 100,
      },
    ]);
    const detail = formatCustomerDetail(history, { intent: 'detail' });
    expect(detail).toContain('Saldo a receber');
    expect(detail).toContain('100,00');
    const paid = formatCustomerDetail(history, { intent: 'paid' });
    expect(paid).toContain('Ainda falta receber');
    expect(paid).not.toContain('Nenhum saldo em aberto');
  });

  const historyOrderDoc = {
    id: 'ord-1',
    data: () => ({
      customerId: 'anaTeste03', customerName: 'Ana Teste', customerPhone: '11988887777',
      userId: 'func-1', status: 'pending', productName: 'Kit festa', quantity: 1,
      deliveryDate: '2026-12-22', createdAt: '2026-12-10T00:00:00.000Z',
      price: 350, payment: { paidAmount: 100, remainingAmount: 250 },
    }),
  };
  const makeHistoryExecutor = () => new AiToolsExecutor({
    getScopedCustomerDocument: async () => ({
      id: 'anaTeste03',
      data: { name: 'Ana Teste', phone: '11988887777', city: 'São Paulo' },
    }),
    db: {
      collection: () => ({
        where: () => ({ limit: () => ({ get: async () => ({ docs: [historyOrderDoc] }) }) }),
      }),
    },
  });

  it('executor real: chamador interno (sem mcpScopes) usa permissão de módulo, não escopo OAuth', async () => {
    const executor = makeHistoryExecutor();
    const admin = getCallerScope('admin-1', { role: 'admin', active: true });
    const adminResult = await executor.executeGetCustomerHistory({ customerId: 'anaTeste03' }, admin);
    expect(adminResult.orders).toHaveLength(1);
    expect(adminResult.orders[0]).toMatchObject({ totalPrice: 350, paidAmount: 100, remainingAmount: 250 });

    const employee = getCallerScope('func-1', {
      role: 'funcionario', active: true,
      permissions: { aiCopilot: true, customers: { view: true }, orders: { view: true } },
    });
    const employeeResult = await executor.executeGetCustomerHistory({ customerId: 'anaTeste03' }, employee);
    expect(employeeResult.orders).toHaveLength(1);
    expect(employeeResult.orders[0]).toMatchObject({ remainingAmount: 250 });

    const noOrders = getCallerScope('func-1', {
      role: 'funcionario', active: true,
      permissions: { aiCopilot: true, customers: { view: true }, orders: { view: false } },
    });
    const deniedResult = await executor.executeGetCustomerHistory({ customerId: 'anaTeste03' }, noOrders);
    expect(deniedResult).toMatchObject({ orders: [], ordersPermissionRequired: 'orders:read' });
  });

  it('executor real: chamador MCP continua exigindo escopos orders:read e payments:read', async () => {
    const executor = makeHistoryExecutor();
    const base = getCallerScope('admin-1', { role: 'admin', active: true });
    const ordersOnly = await executor.executeGetCustomerHistory(
      { customerId: 'anaTeste03' },
      { ...base, mcpScopes: ['customers:read', 'orders:read'] },
    );
    expect(ordersOnly.orders).toHaveLength(1);
    expect(ordersOnly.orders[0].remainingAmount).toBeUndefined();
    const withPayments = await executor.executeGetCustomerHistory(
      { customerId: 'anaTeste03' },
      { ...base, mcpScopes: ['customers:read', 'orders:read', 'payments:read'] },
    );
    expect(withPayments.orders[0]).toMatchObject({ remainingAmount: 250 });
    const noOrdersScope = await executor.executeGetCustomerHistory(
      { customerId: 'anaTeste03' },
      { ...base, mcpScopes: ['customers:read'] },
    );
    expect(noOrdersScope).toMatchObject({ orders: [], ordersPermissionRequired: 'orders:read' });
  });

  it('sanitizeOrderForAi preserva customerId e a agregação separa homônimas de cadastros distintos', () => {
    const rawA = sanitizeOrderForAi('ord-a', {
      customerId: 'mariaA', customerName: 'Maria', status: 'pending',
      price: 100, payment: { paidAmount: 0, remainingAmount: 100 }, deliveryDate: '2026-12-20',
    });
    const rawB = sanitizeOrderForAi('ord-b', {
      customerId: 'mariaB', customerName: 'Maria', status: 'pending',
      price: 200, payment: { paidAmount: 0, remainingAmount: 200 }, deliveryDate: '2026-12-21',
    });
    expect(rawA.customerId).toBe('mariaA');
    expect(rawB.customerId).toBe('mariaB');
    const debtors = aggregateDebtors([rawA, rawB]);
    expect(debtors).toHaveLength(2);
    expect(debtors.map((d: any) => d.totalRemaining).sort()).toEqual([100, 200]);
  });

  it('busca truncada (hasMore) pede refinamento em vez de resolver sobre a amostra', async () => {
    const { deps, toolsExecutor } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [anaTeste], totalFiltered: 60, hasMore: true })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('qual o saldo da Ana?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'customer_query_clarification' });
    expect(result.reply).toContain('nome completo');
    expect(toolsExecutor.executeGetCustomerHistory).not.toHaveBeenCalled();
  });

  it('follow-up segue a referência MAIS RECENTE: devedores novos vencem pedidos antigos', async () => {
    const now = new Date();
    const older = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    const newer = now.toISOString();
    const debtorOrders = Array.from({ length: 15 }, (_, i) => ({
      customerId: `c-${i}`, customerName: `Cliente ${i}`, status: 'pending',
      remainingAmount: 10, deliveryDate: '2026-12-20', orderNumber: `#${i}`,
    }));
    const { deps } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({ orders: debtorOrders, totalFound: 15, hasMore: false, isPartial: false })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'quais pedidos estão atrasados?' },
        { role: 'user', text: 'quem está devendo?' },
      ],
      context: {
        screen: 'customers',
        references: [
          { kind: 'order_query', query: { kind: 'orders', status: 'atrasado', limit: 10, offset: 0 }, capturedAt: older },
          { kind: 'customer_query', query: { mode: 'debtors', limit: 10, offset: 0, sortBy: 'remaining' }, capturedAt: newer },
        ],
      },
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Clientes com saldo em aberto');
    expect(result.reply).toContain('Mostrando 11–15 de 15');
  });

  it('proprietário (role user, sem permissions.customers explícito) consulta o próprio histórico no executor real', async () => {
    const executor = makeHistoryExecutor();
    const owner = getCallerScope('func-1', { role: 'user', active: true, permissions: {} });
    const result = await executor.executeGetCustomerHistory({ customerId: 'anaTeste03' }, owner);
    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({ remainingAmount: 250 });

    const deniedEmployee = getCallerScope('func-1', {
      role: 'funcionario', active: true,
      permissions: { aiCopilot: true, customers: { view: false }, orders: { view: true } },
    });
    await expect(executor.executeGetCustomerHistory({ customerId: 'anaTeste03' }, deniedEmployee))
      .rejects.toMatchObject({ code: 'permission-denied' });

    const mcpScope = {
      ...getCallerScope('user-9', { role: 'user', active: true, permissions: {} }),
      mcpScopes: ['orders:read', 'payments:read'],
    };
    await expect(executor.executeGetCustomerHistory({ customerId: 'anaTeste03' }, mcpScope))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('devedores com qualificador de valor: filtro representado e aplicado; qualificador sem representação cai fora', async () => {
    expect(parseCustomerQuery('clientes devedores com saldo acima de 100 reais')).toMatchObject({
      kind: 'debtors', minRemaining: 100, minExclusive: true,
    });
    expect(parseCustomerQuery('clientes devedores pelo menos 200')).toMatchObject({
      kind: 'debtors', minRemaining: 200, minExclusive: false,
    });
    expect(parseCustomerQuery('clientes devedores atrasados')).toBeNull();
    expect(parseCustomerQuery('quem está devendo há mais de 30 dias?')).toBeNull();
    const roundTrip = customerPlanFromSerialized(serializeCustomerPlan(
      parseCustomerQuery('clientes devedores com saldo acima de 100 reais'),
    ));
    expect(roundTrip).toMatchObject({ kind: 'debtors', minRemaining: 100, minExclusive: true });

    const { deps } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({
        orders: [
          { customerId: 'c-50', customerName: 'Deve Pouco', status: 'pending', remainingAmount: 50, deliveryDate: '2026-12-20', orderNumber: '#1' },
          { customerId: 'c-150', customerName: 'Deve Muito', status: 'pending', remainingAmount: 150, deliveryDate: '2026-12-20', orderNumber: '#2' },
        ],
        totalFound: 2, hasMore: false, isPartial: false,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('clientes devedores com saldo acima de 100 reais'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Deve Muito');
    expect(result.reply).not.toContain('Deve Pouco');
    expect(result.reply).toContain('Filtro aplicado: saldo acima de');
    expect(result.reply).toContain('150,00');
  });

  it('status legado (cancelado/concluido) é normalizado antes de somar saldos', () => {
    const cancelledLegacy = historyFor(anaTeste, [
      {
        orderNumber: '#2026-0010', productName: 'Kit festa', quantity: 1,
        deliveryDate: '2026-12-10', status: 'cancelado', createdAt: '2026-12-01',
        totalPrice: 300, paidAmount: 200, remainingAmount: 100,
      },
    ]);
    const detail = formatCustomerDetail(cancelledLegacy, { intent: 'detail' });
    expect(detail).toContain('Pedidos em aberto: **0**');
    expect(detail).not.toContain('falta: receber');
    expect(detail).toContain('pedido cancelado');
    const paid = formatCustomerDetail(cancelledLegacy, { intent: 'paid' });
    expect(paid).toContain('Nenhum saldo em aberto');

    const completedLegacy = historyFor(anaTeste, [
      {
        orderNumber: '#2026-0011', productName: 'Kit festa', quantity: 1,
        deliveryDate: '2026-12-10', status: 'concluido', createdAt: '2026-12-01',
        totalPrice: 300, paidAmount: 200, remainingAmount: 100,
      },
    ]);
    const detailCompleted = formatCustomerDetail(completedLegacy, { intent: 'detail' });
    expect(detailCompleted).toContain('Pedidos em aberto: **0**');
    expect(detailCompleted).toContain('Saldo a receber');
    expect(detailCompleted).toContain('100,00');

    const debtors = aggregateDebtors([
      { customerId: 'c1', customerName: 'Legada', status: 'cancelada', remainingAmount: 999 },
      { customerId: 'c2', customerName: 'Atual', status: 'pending', remainingAmount: 10 },
    ]);
    expect(debtors.map((d: any) => d.name)).toEqual(['Atual']);
  });

  it('resultado vazio com leitura truncada não afirma inexistência de devedores', async () => {
    const { formatDebtorsList: formatList } = require('../../../functions/ai/dynamicCustomerQueries');
    const empty = formatList([], { kind: 'debtors', limit: 10, offset: 0, minRemaining: 500, minExclusive: true }, {
      totalDebtors: 0, totalRemaining: 0, isPartial: true, hasMore: true,
    });
    expect(empty).toContain('truncada');
    expect(empty).not.toContain('Nenhuma cliente com saldo em aberto no seu escopo');

    const { deps } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({
        orders: [{
          customerId: 'c-100', customerName: 'Deve Cem', status: 'pending',
          remainingAmount: 100, deliveryDate: '2026-12-20', orderNumber: '#1',
        }],
        totalFound: 600, hasMore: true, isPartial: false,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('clientes devedores acima de 500 reais'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('truncada');
    expect(result.reply).not.toContain('Deve Cem');
  });

  it('valor monetário com separadores pt-BR é lido da mensagem original (1.000,50 não vira 1)', () => {
    expect(parseCustomerQuery('clientes devedores acima de 1.000,50 reais')).toMatchObject({
      kind: 'debtors', minRemaining: 1000.5,
    });
    expect(parseCustomerQuery('clientes devedores acima de 100,50 reais')).toMatchObject({
      kind: 'debtors', minRemaining: 100.5,
    });
    expect(parseCustomerQuery('clientes devedores com saldo acima de R$ 2.500 reais')).toMatchObject({
      kind: 'debtors', minRemaining: 2500,
    });
  });

  it('"já pagou" com restrição temporal ou de pedido não casa (total seria de outro escopo)', async () => {
    expect(parseCustomerQuery('quanto a Maria Silva já pagou este mês?')).toBeNull();
    expect(parseCustomerQuery('quanto a Maria Silva já pagou do pedido dela?')).toBeNull();
    expect(parseCustomerQuery('quanto a Maria Silva já pagou no total?')).toMatchObject({
      kind: 'customer_lookup', intent: 'paid',
    });
    const { deps, generateContent } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [anaTeste], totalFiltered: 1, hasMore: false })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quanto a Ana Teste já pagou este mês?'));
    expect(result.deterministicRoute).not.toBe('customer_query');
    expect(generateContent).toHaveBeenCalled();
  });

  it('ordinal pós-esclarecimento não desvia consulta nova ("top 2 clientes devedores")', async () => {
    const now = new Date().toISOString();
    const { deps, toolsExecutor } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({
        orders: [{
          customerId: 'mariaSilva01', customerName: 'Maria Silva', status: 'pending',
          remainingAmount: 80, deliveryDate: '2026-12-20', orderNumber: '#9',
        }],
        totalFound: 1, hasMore: false, isPartial: false,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('top 2 clientes devedores', {
      history: [{ role: 'user', text: 'qual o saldo da Maria?' }],
      context: {
        screen: 'customers',
        references: [
          { kind: 'customer_query', query: { mode: 'ambiguous', candidateIds: ['mariaSilva01', 'mariaSouza02'] }, capturedAt: now },
        ],
      },
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Clientes com saldo em aberto');
    expect(toolsExecutor.executeGetCustomerHistory).not.toHaveBeenCalled();
  });

  it('follow-up segue a referência MAIS RECENTE: pedidos novos vencem clientes antigos', async () => {
    const now = new Date();
    const older = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    const newer = now.toISOString();
    const { deps } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({
        orders: [{
          orderNumber: '#1', customerName: 'Cliente 0', productName: 'Kit', status: 'pending',
          deliveryDate: '2026-12-20', totalPrice: 100, paidAmount: 50, remainingAmount: 50,
        }],
        totalFound: 25, hasMore: true, isPartial: false,
      })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'qual o saldo da Ana Teste?' },
        { role: 'user', text: 'quais pedidos estão atrasados?' },
      ],
      context: {
        screen: 'orders',
        references: [
          { kind: 'customer_query', query: { mode: 'customer', customerId: 'anaTeste03', intent: 'detail' }, capturedAt: older },
          { kind: 'order_query', query: { kind: 'orders', status: 'atrasado', limit: 10, offset: 0 }, capturedAt: newer },
        ],
      },
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'order_query' });
  });

  it('busca de clientes normaliza acentos dos dois lados (José/Márcia)', async () => {
    const docs = [
      { id: 'joseSilva01', data: () => ({ name: 'José Silva', phone: '11977776666', city: 'São Paulo', email: 'jose@example.com' }) },
      { id: 'marciaSouza02', data: () => ({ name: 'Márcia Souza', phone: '11977775555', city: 'Campinas', email: '' }) },
    ];
    const fakeDb = {
      collection: () => ({
        limit: () => ({
          get: async () => ({ docs }),
          startAfter: () => ({ get: async () => ({ docs: [] }) }),
        }),
      }),
    };
    const repos = new AiDataRepositories(fakeDb);
    const admin = getCallerScope('admin-1', { role: 'admin', active: true });
    const unaccented = await repos.getScopedCustomers(admin, { searchTerm: 'jose silva', limit: 50 });
    expect(unaccented.customers.map((c: any) => c.id)).toEqual(['joseSilva01']);
    const exactSpelling = await repos.getScopedCustomers(admin, { searchTerm: 'josé silva', limit: 50 });
    expect(exactSpelling.customers.map((c: any) => c.id)).toEqual(['joseSilva01']);
    const marcia = await repos.getScopedCustomers(admin, { searchTerm: 'marcia', limit: 50 });
    expect(marcia.customers.map((c: any) => c.id)).toEqual(['marciaSouza02']);
  });
});

describe('Copiloto dinâmico fase 2: handler', () => {
  it('caso real da triagem: o que falta para concluir o pedido da cliente nomeada', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [anaTeste], totalFiltered: 1, hasMore: false })),
      executeGetCustomerHistory: vi.fn(async () => historyFor(anaTeste, [
        {
          orderNumber: '#2026-0007', productName: 'Kit festa', quantity: 1,
          deliveryDate: '2026-12-22', status: 'in-progress', createdAt: '2026-12-10',
          totalPrice: 350, paidAmount: 100, remainingAmount: 250,
        },
      ])),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest(
      'A cliente Ana Teste, do telefone 11 98888-7777, pediu um orçamento de R$ 350,00. O que falta para concluir o pedido dela?',
    ));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Ana Teste');
    expect(result.reply).toContain('250,00');
    expect(result.reply).toContain('receber R$ 250,00');
    expect(result.references?.[0]).toMatchObject({ kind: 'customer_query' });
    expect(generateContent).not.toHaveBeenCalled();
    expect(toolsExecutor.executeGetCustomerHistory).toHaveBeenCalledWith(
      { customerId: 'anaTeste03', limit: 20 }, expect.anything(),
    );

    const direct = await createAiAgentChatHandler(deps)(adminRequest('O que falta para concluir o pedido da cliente Ana Teste?'));
    expect(direct).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'customer_query' });
    expect(direct.reply).toContain('receber R$ 250,00');
  });

  it('ambiguidade com 2 nomes parecidos vira esclarecimento e o follow-up resolve', async () => {
    const { deps, generateContent } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [mariaSilva, mariaSouza], totalFiltered: 2, hasMore: false })),
      executeGetCustomerHistory: vi.fn(async () => historyFor(mariaSouza, [])),
    });
    const handler = createAiAgentChatHandler(deps);
    const clarify = await handler(adminRequest('qual o saldo da Maria?'));
    expect(clarify).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'customer_query_clarification' });
    expect(clarify.reply).toContain('Maria Silva');
    expect(clarify.reply).toContain('Maria Souza');
    expect(generateContent).not.toHaveBeenCalled();

    const followUp = await handler(adminRequest('a outra', {
      context: { screen: 'customers', references: clarify.references },
    }));
    expect(followUp).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(followUp.reply).toContain('Maria Souza');
  });

  it('cliente inexistente declara que não encontrou, sem cair em outra pessoa', async () => {
    const { deps, generateContent } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [], totalFiltered: 0, hasMore: false })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('qual o saldo da Joana Prado?'));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Não encontrei nenhuma cliente');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('quem está devendo: UMA leitura em lote do executor, agregação antes do corte, sem Gemini', async () => {
    const bulk = Array.from({ length: 51 }, (_, i) => ({
      customerId: `c-${i}`, customerName: `Cliente ${i}`, status: 'pending',
      remainingAmount: 10, deliveryDate: '2026-12-20', orderNumber: `#${i}`,
    }));
    bulk.push({ customerId: 'c-0', customerName: 'Cliente 0', status: 'pending', remainingAmount: 500, deliveryDate: '2026-12-19', orderNumber: '#extra' });
    const { deps, generateContent, toolsExecutor } = makeDeps({
      executeQueryOrdersView: vi.fn(async () => ({ orders: bulk, totalFound: 52, hasMore: false, isPartial: false })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('quem está devendo?'));
    expect(result).toMatchObject({ success: true, modelUsed: null, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('Clientes com saldo em aberto');
    expect(result.reply).toContain('Cliente 0');
    expect(result.reply).toContain('510,00');
    expect(generateContent).not.toHaveBeenCalled();
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledTimes(1);
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalledWith(
      expect.objectContaining({ paymentStatus: 'unpaid', maxResults: 500, offset: 0 }),
      expect.anything(),
    );
  });

  it('executor real: maxResults amplia o corte em uma única leitura, sem mudar o padrão MCP', async () => {
    const manyOrders = Array.from({ length: 120 }, (_, i) => ({
      orderId: `ord-${i}`, orderNumber: `#${i}`, customerId: `c-${i}`, customerName: `Cliente ${i}`,
      productName: 'Kit', quantity: 1, totalPrice: 100, paidAmount: 0, remainingAmount: 100 - (i % 50),
      status: 'pending', paymentStatus: 'pending', deliveryDate: '2026-12-20',
      userId: 'admin-1', isDeleted: false,
    }));
    const bulkExecutor = new AiToolsExecutor({ getScopedOrders: async () => manyOrders });
    const admin = getCallerScope('admin-1', { role: 'admin', active: true });
    const bulk = await bulkExecutor.executeQueryOrdersView(
      { paymentStatus: 'unpaid', sortBy: 'remainingAmount', sortDirection: 'desc', limit: 50, offset: 0, maxResults: 500 },
      admin,
    );
    expect(bulk.orders).toHaveLength(120);
    expect(bulk.totalFound).toBe(120);
    expect(bulk.hasMore).toBe(false);
    const paged = await bulkExecutor.executeQueryOrdersView(
      { paymentStatus: 'unpaid', sortBy: 'remainingAmount', sortDirection: 'desc', limit: 50, offset: 0 },
      admin,
    );
    expect(paged.orders).toHaveLength(50);
    expect(paged.hasMore).toBe(true);
  });

  it('follow-up "quanto ela já pagou" com período não casa nem com seed nem sem seed', () => {
    const seed = customerPlanFromSerialized({ mode: 'customer', customerId: 'anaTeste03', intent: 'detail' });
    expect(parseCustomerFollowUp('quanto ela já pagou este mês?', [], seed)).toBeNull();
    const history = [{ role: 'user', text: 'qual o saldo da Ana Teste?' }];
    expect(parseCustomerFollowUp('quanto ela já pagou este mês?', history, null)).toBeNull();
    expect(parseCustomerFollowUp('e quanto ela já pagou?', [], seed)).toMatchObject({ intent: 'paid' });
  });

  it('contato: telefone vem do cadastro, como a tela de clientes já mostra', async () => {
    const { deps } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [anaTeste], totalFiltered: 1, hasMore: false })),
      executeGetCustomerHistory: vi.fn(async () => historyFor(anaTeste, [])),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('qual o telefone da cliente Ana Teste?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(result.reply).toContain('11988887777');
  });

  it('follow-up imediato com referência: quanto ela já pagou', async () => {
    const { deps } = makeDeps({
      executeQueryCustomers: vi.fn(async () => ({ customers: [anaTeste], totalFiltered: 1, hasMore: false })),
      executeGetCustomerHistory: vi.fn(async () => historyFor(anaTeste, [
        {
          orderNumber: '#2026-0007', productName: 'Kit festa', quantity: 1,
          deliveryDate: '2026-12-22', status: 'completed', createdAt: '2026-12-10',
          totalPrice: 350, paidAmount: 350, remainingAmount: 0,
        },
      ])),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('qual o saldo da Ana Teste?'));
    const followUp = await handler(adminRequest('e quanto ela já pagou?', {
      history: [{ role: 'user', text: 'qual o saldo da Ana Teste?' }],
      context: { screen: 'customers', references: first.references },
    }));
    expect(followUp).toMatchObject({ success: true, deterministicRoute: 'customer_query' });
    expect(followUp.reply).toContain('já pagou');
    expect(followUp.reply).toContain('350,00');
  });

  it('devedores exigem também a permissão de pedidos (customers.view sozinho não expõe saldo)', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    await expect(handler({
      auth: { uid: 'func-2' },
      authProfile: {
        role: 'funcionario',
        active: true,
        permissions: { aiCopilot: true, customers: { view: true }, orders: { view: false } },
      },
      data: { message: 'quem está devendo?' },
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeQueryOrdersView).not.toHaveBeenCalled();
  });

  it('funcionário sem permissão de clientes recebe negação clara sem vazar dado', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    await expect(handler({
      auth: { uid: 'func-1' },
      authProfile: {
        role: 'funcionario',
        active: true,
        permissions: { aiCopilot: true, customers: { view: false } },
      },
      data: { message: 'quem está devendo?' },
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeQueryOrdersView).not.toHaveBeenCalled();
  });
});
