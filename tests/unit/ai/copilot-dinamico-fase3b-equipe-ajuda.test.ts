import { describe, expect, it, vi } from 'vitest';

/**
 * Fase 3B dinâmica — equipe e ajuda.
 *
 * Equipe: planner determinístico de lista de colaboradores sobre o
 * executor existente get_user_summary (admin-only), porque é o ÚNICO
 * dado de equipe do sistema (userProfiles: nome, papel, ativo).
 * Escala/folga NÃO têm dado — o parser retorna null e a pergunta segue
 * no Gemini (nunca responde com o cadastro como se fosse escala).
 *
 * Ajuda: FAQ de equipe/usuários/permissões (teamHelp) no padrão das
 * FAQs da Alexa e da lojinha, com passos validados na página Usuários
 * e na Central de Ajuda. A fila da Fase C não promoveu tema novo de
 * ajuda (o gap de Alexa foi descartado); os tópicos vêm do manual.
 *
 * Todos os nomes/e-mails abaixo são 100% FICTÍCIOS.
 */

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseTeamQuery,
  parseTeamFollowUp,
  formatTeamList,
  serializeTeamPlan,
  teamPlanFromSerialized,
} = require('../../../functions/ai/dynamicTeamQueries');
const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');
const { sanitizeClientContext } = require('../../../functions/ai/conversationContext');
const { classifyIntent } = require('../../../functions/ai/telemetryIntent');
const { getCallerScope } = require('../../../functions/ai/authorization');

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

const member = (overrides: any = {}) => ({
  uid: 'u-fict-1',
  name: 'Helena Prado',
  email: 'helena@ficticio.local',
  role: 'admin',
  active: true,
  ...overrides,
});

const teamFixture = [
  member({ uid: 'u-1', name: 'Helena Prado', role: 'admin', active: true }),
  member({ uid: 'u-2', name: 'Rita Câmara', email: 'rita@ficticio.local', role: 'funcionario', active: true }),
  member({ uid: 'u-3', name: 'Paulo Serra', email: 'paulo@ficticio.local', role: 'user', active: true }),
  member({ uid: 'u-4', name: 'Marcos Vale', email: 'marcos@ficticio.local', role: 'funcionario', active: false }),
];

const bigTeamFixture = Array.from({ length: 14 }, (_, i) => member({
  uid: `u-big-${i + 1}`,
  name: `Colaborador ${String(i + 1).padStart(2, '0')}`,
  email: `colab${i + 1}@ficticio.local`,
  role: i === 0 ? 'admin' : 'funcionario',
  active: true,
}));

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
    executeGetCustomerHistory: vi.fn(async () => ({ customer: {}, orders: [], totalFound: 0, hasMore: false })),
    executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: teamFixture })),
    ...overrides,
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
    toolsExecutor,
  };
}

describe('Fase 3B: parser de equipe — consultas diretas', () => {
  it('casa lista da equipe, papéis, status e contagem', () => {
    expect(parseTeamQuery('Quem é a equipe?')).toMatchObject({ kind: 'team_list', filter: 'all', role: null });
    expect(parseTeamQuery('quem são os colaboradores?')).toMatchObject({ kind: 'team_list', filter: 'all' });
    expect(parseTeamQuery('Quem são os administradores?')).toMatchObject({ kind: 'team_list', role: 'admin' });
    expect(parseTeamQuery('quem são os funcionários?')).toMatchObject({ kind: 'team_list', role: 'funcionario' });
    expect(parseTeamQuery('Lista a equipe, por favor')).toMatchObject({ kind: 'team_list' });
    expect(parseTeamQuery('me mostra a equipe completa')).toMatchObject({ kind: 'team_list' });
    expect(parseTeamQuery('Quantas pessoas trabalham no ateliê?')).toMatchObject({ kind: 'team_list' });
    expect(parseTeamQuery('quantos colaboradores temos?')).toMatchObject({ kind: 'team_list' });
    expect(parseTeamQuery('quem trabalha aqui?')).toMatchObject({ kind: 'team_list' });
    expect(parseTeamQuery('Quem são os membros da equipe inativos?')).toMatchObject({ kind: 'team_list', filter: 'inactive' });
    expect(parseTeamQuery('quem está inativo na equipe?')).toMatchObject({ kind: 'team_list', filter: 'inactive' });
    expect(parseTeamQuery('quem está ativo na equipe?')).toMatchObject({ kind: 'team_list', filter: 'active' });
    expect(parseTeamQuery('lista os administradores ativos')).toMatchObject({ kind: 'team_list', filter: 'active', role: 'admin' });
    expect(parseTeamQuery('quem são os funcionários inativos?')).toMatchObject({ kind: 'team_list', filter: 'inactive', role: 'funcionario' });
    expect(parseTeamQuery('mostra os 5 primeiros colaboradores')).toMatchObject({ kind: 'team_list', limit: 5 });
  });

  it('NÃO casa folga/escala/jornada: sem dado no sistema, segue no Gemini', () => {
    expect(parseTeamQuery('Quem está de folga hoje?')).toBeNull();
    expect(parseTeamQuery('quem está de folga amanhã?')).toBeNull();
    expect(parseTeamQuery('Qual a escala da semana?')).toBeNull();
    expect(parseTeamQuery('qual é a escala da equipe?')).toBeNull();
    expect(parseTeamQuery('Quem trabalha sábado?')).toBeNull();
    expect(parseTeamQuery('quem trabalha no domingo?')).toBeNull();
    expect(parseTeamQuery('quem está de férias?')).toBeNull();
    expect(parseTeamQuery('quem fica de plantão amanhã?')).toBeNull();
    expect(parseTeamQuery('qual o horário de trabalho da equipe?')).toBeNull();
  });

  it('NÃO casa pessoa nomeada, dado pessoal, desempenho, escrita nem misto', () => {
    expect(parseTeamQuery('Quem é a Helena Prado?')).toBeNull();
    expect(parseTeamQuery('qual o e-mail da Helena?')).toBeNull();
    expect(parseTeamQuery('qual o telefone da Rita?')).toBeNull();
    expect(parseTeamQuery('Quem vendeu mais esse mês?')).toBeNull();
    expect(parseTeamQuery('qual o desempenho da equipe?')).toBeNull();
    expect(parseTeamQuery('quanto ganha um funcionário?')).toBeNull();
    expect(parseTeamQuery('desativa o usuário Marcos')).toBeNull();
    expect(parseTeamQuery('inativa esse colaborador')).toBeNull();
    expect(parseTeamQuery('convide a Maria para a equipe')).toBeNull();
    expect(parseTeamQuery('quais os pedidos da equipe?')).toBeNull();
    expect(parseTeamQuery('quem é a equipe e quanto faturamos?')).toBeNull();
    expect(parseTeamQuery('como convido um membro pra equipe?')).toBeNull();
    expect(parseTeamQuery('Como publicar produtos em lote por fotos na lojinha?')).toBeNull();
    expect(parseTeamQuery('quem está devendo?')).toBeNull();
  });

  it('payload real de chip e emoji não desviam a rota', () => {
    // Chip existente 'pedidos_equipe' é route 'free' (Gemini) por
    // desenho: o planner de equipe NÃO pode capturar o prompt dele.
    expect(parseTeamQuery('Quais pedidos estão atribuídos à minha equipe?')).toBeNull();
    // Emoji no início (payload de clique) é removido na normalização.
    expect(parseTeamQuery('👥 Quem é a equipe?')).toMatchObject({ kind: 'team_list', filter: 'all' });
  });
});

describe('Fase 3B: follow-ups de equipe — frase puramente referencial', () => {
  const seed = { kind: 'team_list', filter: 'all', role: null, limit: 10, offset: 0, labels: ['equipe'] };

  it('com seed: mostra mais pagina, com e sem quantidade', () => {
    expect(parseTeamFollowUp('mostra mais', [], seed)).toMatchObject({ kind: 'team_list', offset: 10, limit: 10 });
    expect(parseTeamFollowUp('mostra mais 5', [], seed)).toMatchObject({ kind: 'team_list', offset: 10, limit: 5 });
    expect(parseTeamFollowUp('continuar', [], seed)).toMatchObject({ kind: 'team_list', offset: 10 });
  });

  it('com seed: troca pura de filtro/papel reseta a paginação', () => {
    const paged = { ...seed, offset: 10 };
    expect(parseTeamFollowUp('e os inativos?', [], paged)).toMatchObject({ filter: 'inactive', offset: 0 });
    expect(parseTeamFollowUp('e os ativos?', [], paged)).toMatchObject({ filter: 'active', offset: 0 });
    expect(parseTeamFollowUp('e só os ativos?', [], paged)).toMatchObject({ filter: 'active', offset: 0 });
    expect(parseTeamFollowUp('e só os inativos?', [], paged)).toMatchObject({ filter: 'inactive', offset: 0 });
    expect(parseTeamFollowUp('e os administradores?', [], paged)).toMatchObject({ role: 'admin', offset: 0 });
    expect(parseTeamFollowUp('e os funcionários?', [], paged)).toMatchObject({ role: 'funcionario', offset: 0 });
    expect(parseTeamFollowUp('e todos?', [], { ...paged, filter: 'inactive', role: 'admin' })).toMatchObject({ filter: 'all', role: null, offset: 0 });
  });

  it('com seed: consulta nova NUNCA é capturada pelo follow-up', () => {
    expect(parseTeamFollowUp('e os inativos, quanto cada um faturou?', [], seed)).toBeNull();
    expect(parseTeamFollowUp('e os administradores que estão de folga?', [], seed)).toBeNull();
    expect(parseTeamFollowUp('e no catálogo?', [], seed)).toBeNull();
    expect(parseTeamFollowUp('e na lojinha?', [], seed)).toBeNull();
    expect(parseTeamFollowUp('mostra os pedidos de hoje', [], seed)).toBeNull();
    expect(parseTeamFollowUp('quem está devendo?', [], seed)).toBeNull();
  });

  it('sem seed: reconstrói do histórico do usuário e aplica o modificador', () => {
    const history = [
      { role: 'user', text: 'Quem é a equipe?' },
      { role: 'assistant', text: '👥 **Equipe do ateliê** ...' },
    ];
    expect(parseTeamFollowUp('mostra mais', history, null)).toMatchObject({ kind: 'team_list', offset: 10 });
    expect(parseTeamFollowUp('e os ativos?', history, null)).toMatchObject({ kind: 'team_list', filter: 'active', offset: 0 });
  });

  it('sem seed e sem consulta de equipe no histórico: null', () => {
    const history = [{ role: 'user', text: 'quem está devendo?' }];
    expect(parseTeamFollowUp('mostra mais', history, null)).toBeNull();
    expect(parseTeamFollowUp('e os inativos?', [], null)).toBeNull();
    expect(parseTeamFollowUp('e os inativos?', [{ role: 'assistant', text: 'Quem é a equipe?' }], null)).toBeNull();
  });
});

describe('Fase 3B: referência estruturada de equipe — sem PII', () => {
  it('roundtrip preserva filtro/papel/paginação e nada além disso', () => {
    const plan = { kind: 'team_list', filter: 'inactive', role: 'admin', limit: 5, offset: 10, labels: ['equipe'] };
    const serialized = serializeTeamPlan(plan);
    expect(serialized).toEqual({ mode: 'team_list', filter: 'inactive', role: 'admin', limit: 5, offset: 10 });
    expect(teamPlanFromSerialized(serialized)).toMatchObject({ kind: 'team_list', filter: 'inactive', role: 'admin', limit: 5, offset: 10 });
    // A referência não carrega nome, e-mail nem uid de ninguém.
    expect(JSON.stringify(serialized)).not.toMatch(/helena|rita|@|uid/i);
  });

  it('valores fora do enum/range são saneados ou descartados', () => {
    expect(teamPlanFromSerialized({ mode: 'team_list', filter: 'qualquer', role: 'dono', limit: 999, offset: -3 }))
      .toMatchObject({ filter: 'all', role: null, limit: 50, offset: 0 });
    expect(teamPlanFromSerialized({ mode: 'debtors' })).toBeNull();
    expect(teamPlanFromSerialized(null)).toBeNull();
    expect(teamPlanFromSerialized('team_list')).toBeNull();
    expect(serializeTeamPlan({ kind: 'debtors' })).toBeNull();
    expect(serializeTeamPlan(null)).toBeNull();
  });

  it('sanitizeClientContext aceita team_query válida e descarta a inválida', () => {
    const now = new Date();
    const ok = sanitizeClientContext({
      references: [{
        kind: 'team_query',
        query: { mode: 'team_list', filter: 'active', role: null, limit: 10, offset: 0 },
        capturedAt: now.toISOString(),
      }],
    }, now);
    expect(ok.references).toHaveLength(1);
    expect(ok.references[0]).toMatchObject({ kind: 'team_query', query: { mode: 'team_list', filter: 'active' } });
    const bad = sanitizeClientContext({
      references: [{ kind: 'team_query', query: { mode: 'outro' }, capturedAt: now.toISOString() }],
    }, now);
    expect(bad.references).toHaveLength(0);
  });
});

describe('Fase 3B: formatação da lista — totais honestos', () => {
  const plan = { kind: 'team_list', filter: 'all', role: null, limit: 10, offset: 0 };

  it('declara total, papéis e inativo; e-mail nunca aparece', () => {
    const reply = formatTeamList(teamFixture, plan, { total: 4, hasMore: false, isPartial: false });
    expect(reply).toContain('Encontrei 4 colaborador(es)');
    expect(reply).toContain('Helena Prado');
    expect(reply).toContain('Administrador');
    expect(reply).toContain('Marcos Vale');
    expect(reply).toContain('inativo');
    expect(reply).not.toContain('@ficticio.local');
    expect(reply).not.toContain('Diga **“mostra mais”**');
  });

  it('filtro vazio declara o filtro; parcialidade é declarada', () => {
    const empty = formatTeamList([], { ...plan, role: 'admin', filter: 'inactive' }, { total: 0, hasMore: false, isPartial: false });
    expect(empty).toContain('Filtro aplicado: papel: Administrador · somente inativos.');
    expect(empty).toContain('Nenhum colaborador encontrado nesse filtro.');
    const partial = formatTeamList([], plan, { total: 0, hasMore: false, isPartial: true });
    expect(partial).toContain('na parte lida');
  });

  it('paginação mostra o intervalo e o convite a continuar', () => {
    const page2 = formatTeamList(bigTeamFixture.slice(10), { ...plan, offset: 10 }, { total: 14, hasMore: false, isPartial: false });
    expect(page2).toContain('Mostrando 11–14 de 14');
    const page1 = formatTeamList(bigTeamFixture.slice(0, 10), plan, { total: 14, hasMore: true, isPartial: false });
    expect(page1).toContain('Diga **“mostra mais”** para continuar.');
  });
});

describe('Fase 3B: FAQ de equipe/usuários/permissões (teamHelp)', () => {
  it('casa os três tópicos de manual com passos da UI real', () => {
    const invite = matchTeamHelp('Como convido um novo membro para a equipe?');
    expect(invite).toMatchObject({ topic: 'invite_member', version: 'v1' });
    expect(invite.reply).toContain('Usuários');
    expect(invite.reply).toContain('Enviar Convite');

    const permissions = matchTeamHelp('como funcionam as permissões dos colaboradores?');
    expect(permissions).toMatchObject({ topic: 'permissions' });
    expect(permissions.reply).toContain('Administrador');
    expect(permissions.reply).toContain('Visualizar, Criar, Editar ou Excluir');

    const deactivate = matchTeamHelp('Como desativo um usuário que saiu da equipe?');
    expect(deactivate).toMatchObject({ topic: 'deactivate_member' });
    expect(deactivate.reply).toContain('não apaga o histórico');

    expect(matchTeamHelp('como altero as permissões de um funcionário?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como adiciono uma pessoa na equipe?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('como faço para convidar alguém?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('como faço para convidar alguém para a equipe?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('como reativo um colaborador?')).toMatchObject({ topic: 'deactivate_member' });
  });

  it('NÃO casa dado concreto, ação, outra FAQ nem a consulta de lista', () => {
    expect(matchTeamHelp('quem é a equipe?')).toBeNull();
    expect(matchTeamHelp('quais são os membros da equipe?')).toBeNull();
    expect(matchTeamHelp('qual o e-mail do colaborador novo?')).toBeNull();
    expect(matchTeamHelp('convide a Maria para a equipe')).toBeNull();
    expect(matchTeamHelp('desative o usuário Marcos')).toBeNull();
    expect(matchTeamHelp('o convite da Maria foi aceito?')).toBeNull();
    expect(matchTeamHelp('Como aprovo um pedido falado na Alexa?')).toBeNull();
    expect(matchTeamHelp('Como publico produtos em lote por fotos na lojinha?')).toBeNull();
    expect(isTeamInformationalQuestion('quem está de folga hoje?')).toBe(false);
  });

  it('intenção mista com substantivo de domínio compartilhado retorna null (regressão revisor 3B)', () => {
    // A guarda da FAQ compõe o vocabulário COMPARTILHADO com o planner
    // (teamVocabulary): substantivo de qualquer outro domínio do
    // sistema na mesma frase = pedido composto, nunca FAQ parcial.
    const domains = [
      'os produtos', 'as vendas', 'os relatórios', 'os pedidos',
      'os clientes', 'as entregas', 'o estoque', 'os preços',
      'a galeria', 'os orçamentos', 'o financeiro', 'a agenda',
      'o resumo', 'o catálogo', 'a lojinha', 'os insumos',
    ];
    for (const domain of domains) {
      expect(matchTeamHelp(`como convido um membro e vejo ${domain}?`)).toBeNull();
      expect(matchTeamHelp(`como desativo um usuário e vejo ${domain}?`)).toBeNull();
    }
  });

  it('intenção mista com remuneração em qualquer forma retorna null (regressão revisor 3B)', () => {
    // Camada analítica compartilhada: faturamento solto e as formas
    // de remuneração além de "ganha" (recebe, pagam, salário) também
    // são pedido composto/analítico, nunca FAQ parcial.
    expect(matchTeamHelp('como desativo um usuário e vejo o faturamento?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e quanto ele recebe?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e quanto pagam pra ele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e quanto ele vai receber?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e qual o salário dele?')).toBeNull();
  });

  it('tópico permissions casa singular e plural, nas formas eu/você (regressão revisor 3B)', () => {
    // normalizeMessage remove acentos: "permissão" vira "permissao" e
    // o radical é permiss\w* (permisso\w* nunca casava o singular).
    expect(matchTeamHelp('como muda a permissão de um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como eu mudo a permissão de um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como eu altero a permissão de um funcionário?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como mudam as permissões dos colaboradores?')).toMatchObject({ topic: 'permissions' });
  });
});

describe('Fase 3B: handler ponta a ponta — equipe', () => {
  it('admin lista a equipe sem Gemini e devolve referência sem PII', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'team_query', modelUsed: null });
    expect(generateContent).not.toHaveBeenCalled();
    expect(toolsExecutor.executeUserSummary).toHaveBeenCalledWith({}, expect.anything());
    expect(result.reply).toContain('Helena Prado');
    expect(result.reply).toContain('Marcos Vale');
    expect(result.reply).not.toContain('@ficticio.local');
    const reference = result.references.find((r: any) => r.kind === 'team_query');
    expect(reference).toBeTruthy();
    expect(JSON.stringify(reference.query)).not.toMatch(/Helena|Rita|@|uid/i);
  });

  it('filtro de inativos e de papel valem na resposta do handler', async () => {
    const { deps } = makeDeps();
    const inativos = await createAiAgentChatHandler(deps)(adminRequest('quem está inativo na equipe?'));
    expect(inativos.reply).toContain('Marcos Vale');
    expect(inativos.reply).not.toContain('Helena Prado');
    const admins = await createAiAgentChatHandler(deps)(adminRequest('Quem são os administradores?'));
    expect(admins.reply).toContain('Helena Prado');
    expect(admins.reply).not.toContain('Rita Câmara');
    expect(admins.reply).toContain('Filtro aplicado: papel: Administrador.');
  });

  it('paginação: mostra mais segue a referência retornada', async () => {
    const { deps } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: bigTeamFixture })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quem é a equipe?'));
    expect(first.reply).toContain('Encontrei 14 colaborador(es); mostrando 10.');
    const second = await handler(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'Quem é a equipe?' },
        { role: 'assistant', text: first.reply },
      ],
      context: { screen: 'users', references: first.references },
    }));
    expect(second).toMatchObject({ success: true, deterministicRoute: 'team_query' });
    expect(second.reply).toContain('Mostrando 11–14 de 14');
  });

  it('follow-up segue a referência MAIS RECENTE: equipe nova vence pedidos antigos (regressão Codex PR #382)', async () => {
    const now = new Date();
    const older = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    const newer = now.toISOString();
    const { deps, toolsExecutor } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: bigTeamFixture })),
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
        { role: 'user', text: 'quais pedidos estão atrasados?' },
        { role: 'user', text: 'Quem é a equipe?' },
      ],
      context: {
        screen: 'users',
        references: [
          { kind: 'order_query', query: { kind: 'orders', status: 'atrasado', limit: 10, offset: 0 }, capturedAt: older },
          { kind: 'team_query', query: { mode: 'team_list', filter: 'all', role: null, limit: 10, offset: 0 }, capturedAt: newer },
        ],
      },
    }));
    // A referência de equipe é a MAIS RECENTE: "mostra mais" pagina a
    // EQUIPE. A allowlist plannerKinds da seleção de planner mais
    // recente omitia team_query — a referência de equipe era ignorada,
    // latestPlannerKind caía no order_query antigo e o bloco de pedidos
    // (que roda primeiro) paginava os pedidos em vez da equipe.
    expect(result).toMatchObject({ success: true, deterministicRoute: 'team_query' });
    expect(result.reply).toContain('Mostrando 11–14 de 14');
    expect(toolsExecutor.executeUserSummary).toHaveBeenCalled();
    expect(toolsExecutor.executeQueryOrdersView).not.toHaveBeenCalled();
  });

  it('follow-up segue a referência MAIS RECENTE: pedidos novos vencem equipe antiga (regressão Codex PR #382)', async () => {
    const now = new Date();
    const older = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    const newer = now.toISOString();
    const { deps, toolsExecutor } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: bigTeamFixture })),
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
        { role: 'user', text: 'Quem é a equipe?' },
        { role: 'user', text: 'quais pedidos estão atrasados?' },
      ],
      context: {
        screen: 'orders',
        references: [
          { kind: 'team_query', query: { mode: 'team_list', filter: 'all', role: null, limit: 10, offset: 0 }, capturedAt: older },
          { kind: 'order_query', query: { kind: 'orders', status: 'atrasado', limit: 10, offset: 0 }, capturedAt: newer },
        ],
      },
    }));
    // Sentido inverso: com pedidos MAIS RECENTES que a equipe, o
    // follow-up é dos pedidos — a precedência é pelo timestamp, nunca
    // uma preferência fixa pela equipe.
    expect(result).toMatchObject({ success: true, deterministicRoute: 'order_query' });
    expect(toolsExecutor.executeQueryOrdersView).toHaveBeenCalled();
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
  });

  it('troca de filtro segue a referência; troca com consulta nova NÃO é capturada', async () => {
    const { deps } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quem é a equipe?'));
    const swapped = await handler(adminRequest('e os inativos?', {
      history: [{ role: 'user', text: 'Quem é a equipe?' }],
      context: { screen: 'users', references: first.references },
    }));
    expect(swapped).toMatchObject({ success: true, deterministicRoute: 'team_query' });
    expect(swapped.reply).toContain('Marcos Vale');
    expect(swapped.reply).not.toContain('Helena Prado');

    const notCaptured = await handler(adminRequest('e os inativos? e quem está devendo?', {
      history: [{ role: 'user', text: 'Quem é a equipe?' }],
      context: { screen: 'users', references: first.references },
    }));
    // A frase NÃO é follow-up de equipe: é consulta nova de outro
    // domínio (devedores) e segue para a rota dela — nunca vira lista
    // de inativos por captura silenciosa.
    expect(notCaptured.deterministicRoute).not.toBe('team_query');
    expect(notCaptured.deterministicRoute).toBe('customer_query');
  });

  it('NÃO-admin: permission-denied ANTES de qualquer leitura da equipe (sem vazamento)', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const funcionarioRequest = {
      auth: { uid: 'func-1' },
      authProfile: { role: 'funcionario', active: true, permissions: { aiCopilot: true, users: { view: true } } },
      data: { message: 'Quem é a equipe?' },
    };
    await expect(createAiAgentChatHandler(deps)(funcionarioRequest)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();

    const userRequest = {
      auth: { uid: 'user-1' },
      authProfile: { role: 'user', active: true, permissions: { aiCopilot: true } },
      data: { message: 'quem são os colaboradores?' },
    };
    await expect(createAiAgentChatHandler(deps)(userRequest)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
  });

  it('executor negando (authorized=false) também vira permission-denied', async () => {
    const { deps } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: false, message: 'Acesso restrito a administradores.' })),
    });
    await expect(createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?')))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('folga segue no Gemini mesmo para admin (sem dado, sem resposta inventada)', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem está de folga hoje?'));
    expect(result.deterministicRoute).not.toBe('team_query');
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
    expect(generateContent).toHaveBeenCalled();
  });

  it('com imagem, o planner de equipe não roda', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?', {
      image: { base64: 'aGVsbG8=', mimeType: 'image/png' },
    }));
    expect(result.deterministicRoute).not.toBe('team_query');
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
  });

  it('escopo do chamador é admin de verdade (getCallerScope)', () => {
    expect(getCallerScope('a1', { role: 'admin', active: true }).isAdmin).toBe(true);
    expect(getCallerScope('f1', { role: 'funcionario', active: true, permissions: { users: { view: true } } }).isAdmin).toBe(false);
  });
});

describe('Fase 3B: handler ponta a ponta — FAQ de equipe', () => {
  it('pergunta de manual responde team_help sem Gemini e sem executor', async () => {
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Como convido um novo membro para a equipe?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'team_help', modelUsed: null });
    expect(generateContent).not.toHaveBeenCalled();
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
    expect(result.reply).toContain('Enviar Convite');
  });

  it('telemetria classifica team_query e team_help no domínio equipe', () => {
    expect(classifyIntent('qualquer', { deterministicRoute: 'team_query' })).toMatchObject({ intentDomain: 'equipe', intentKind: 'lista', routeTaken: 'planner' });
    expect(classifyIntent('qualquer', { deterministicRoute: 'team_help' })).toMatchObject({ intentDomain: 'equipe', intentKind: 'ajuda', routeTaken: 'faq' });
  });
});

describe('Fase 3B × gramática fechada de pedidos (E8): supersessão de contexto após os flips clarify→null', () => {
  // A gramática fechada do planner de pedidos transformou 3 frases de
  // clarify incidental em null (inventário E8). Como isOtherRouteContext
  // usa parseOrderQuery como reconhecedor, frase que virou null NÃO
  // aposenta mais o contexto da equipe. Posição registrada: ACEITO
  // como comportamento pinado — a supersessão rastreia contextos
  // DETERMINÍSTICOS de outra rota; mensagem que nenhuma rota
  // determinística reivindica (destino Gemini) nunca aposentou
  // contexto, nem antes da gramática ("qual o prazo médio de
  // produção?" entre a consulta de equipe e o "mostra mais" já
  // paginava a equipe). O clarify antigo de "pedidos de aniversário"
  // era incidental ao catch-all do parser, não um marcador de contexto
  // projetado; tratá-lo como aposentadoria criava a assimetria de uma
  // frase sem plano aposentar contexto enquanto perguntas livres não.
  const equipe = { role: 'user', text: 'Quem é a equipe?' };

  it('flip pinado: "pedidos de aniversário" no histórico não aposenta a equipe — "mostra mais" pagina o plano', () => {
    const history = [equipe, { role: 'user', text: 'pedidos de aniversário' }];
    expect(parseTeamFollowUp('mostra mais', history, null)).toMatchObject({
      kind: 'team_list', offset: 10,
    });
  });

  it('flip pinado: "Mostra os pedidos recentes" no histórico não aposenta a equipe', () => {
    const history = [equipe, { role: 'user', text: 'Mostra os pedidos recentes' }];
    expect(parseTeamFollowUp('mostra mais', history, null)).toMatchObject({
      kind: 'team_list', offset: 10,
    });
  });

  it('flip sem efeito cruzado: "quais são os pedidos da lojinha?" continua aposentando — pela rota de CLIENTES', () => {
    // O flip foi só no planner de pedidos (clarify→null). No histórico
    // da equipe o destino NÃO muda: quem aposenta o contexto é o
    // reconhecedor de clientes, que lê a frase como customer_lookup
    // ("lojinha") independentemente do planner de pedidos.
    const history = [equipe, { role: 'user', text: 'quais são os pedidos da lojinha?' }];
    expect(parseTeamFollowUp('mostra mais', history, null)).toBeNull();
  });

  it('controles: plano de pedidos e clarifies SOBREVIVENTES da gramática continuam aposentando a equipe', () => {
    // Plano de verdade da rota de pedidos.
    expect(parseTeamFollowUp('mostra mais', [
      equipe, { role: 'user', text: 'pedidos atrasados' },
    ], null)).toBeNull();
    // Clarify que a gramática preservou (sem filtro).
    expect(parseTeamFollowUp('mostra mais', [
      equipe, { role: 'user', text: 'pedidos' },
    ], null)).toBeNull();
    // Clarify que a gramática preservou (dois status).
    expect(parseTeamFollowUp('mostra mais', [
      equipe, { role: 'user', text: 'pedidos atrasados e concluídos' },
    ], null)).toBeNull();
  });
});
