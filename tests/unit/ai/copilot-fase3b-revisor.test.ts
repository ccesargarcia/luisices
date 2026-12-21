import { describe, expect, it, vi } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — FASE 3B (equipe e ajuda)
 * (branch feat/copiloto-planner-equipe-ajuda).
 *
 * Arquivo nascido como os ataques do revisor independente sobre a
 * fase 3B (dynamicTeamQueries.js e teamHelp.js): células da matriz
 * adversarial fora da suíte do implementador — permissão em follow-up
 * (seed e reconstrução), FAQ em formas naturais e mistas, paginação
 * além do fim, truncamento no teto de 5000, formas extras de
 * escala/folga e contexto de outra rota no meio da conversa. Cada
 * bloco declara a célula e o comportamento esperado. NÃO apagar nem
 * enfraquecer testes: eles travam os achados abaixo.
 *
 * A rodada confirmou 4 achados, corrigidos pelo implementador num
 * pacote só:
 * - P2: a FAQ de equipe capturava intenção mista e descartava metade
 *   do pedido — o vocabulário de exclusão da FAQ era mais fraco que o
 *   do planner (sem "pedidos" genérico e sem formas de salário além
 *   de "quanto ganha"); alinhado, as frases mistas retornam null.
 * - P3: paginação além do fim declarava intervalo invertido
 *   ("Mostrando 21–20 de 14"); formatTeamList ganhou a guarda da 3A
 *   ("você já viu todos...").
 * - P3: a reconstrução sem seed ignorava contexto mais recente de
 *   outra rota e paginava a equipe antiga; parseTeamFollowUp passou
 *   a acompanhar o contexto mais recente da conversa.
 * - P3: a FAQ rejeitava formas naturais na 3ª pessoa ("como convida
 *   um membro...?") porque a EXCLUDED por forma verbal capturava a
 *   pergunta junto com os comandos; a distinção passou a ser o
 *   enquadramento informacional, e asksDeactivate conheceu
 *   "tiro o acesso".
 * Nomes/e-mails 100% FICTÍCIOS.
 */

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  parseTeamQuery,
  parseTeamFollowUp,
} = require('../../../functions/ai/dynamicTeamQueries');
const { matchTeamHelp } = require('../../../functions/ai/teamHelp');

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

const funcionarioRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'func-1' },
  authProfile: { role: 'funcionario', active: true, permissions: { aiCopilot: true, users: { view: true } } },
  data: { message, ...extra },
});

describe('REVISOR 3B: escala/folga — formas além da suíte do implementador', () => {
  it('todas retornam null (nunca lista de ativos disfarçada de escala)', () => {
    expect(parseTeamQuery('quem trabalha aos sábados?')).toBeNull();
    expect(parseTeamQuery('quem trabalha de segunda a sexta?')).toBeNull();
    expect(parseTeamQuery('quem está trabalhando hoje?')).toBeNull();
    expect(parseTeamQuery('quem não trabalha hoje?')).toBeNull();
    expect(parseTeamQuery('a equipe trabalha sábado?')).toBeNull();
    expect(parseTeamQuery('quem são os colaboradores de férias?')).toBeNull();
    expect(parseTeamQuery('qual a escala de sábado?')).toBeNull();
    expect(parseTeamQuery('quem fica de plantão no fim de semana?')).toBeNull();
    expect(parseTeamQuery('folgas da equipe no mês')).toBeNull();
    expect(parseTeamQuery('quem trabalha sexta-feira?')).toBeNull();
    expect(parseTeamQuery('quem está folgando amanhã?')).toBeNull();
    expect(parseTeamQuery('qual o turno da equipe?')).toBeNull();
  });

  it('follow-up de escala sobre seed de equipe também é null', () => {
    const seed = { kind: 'team_list', filter: 'all', role: null, limit: 10, offset: 0, labels: ['equipe'] };
    expect(parseTeamFollowUp('e os que estão de folga?', [], seed)).toBeNull();
    expect(parseTeamFollowUp('e os de férias?', [], seed)).toBeNull();
  });
});

describe('REVISOR 3B: captura indevida — vocabulário de equipe em consulta nova', () => {
  it('folha de pagamento, demissão e análise NÃO viram team_list', () => {
    expect(parseTeamQuery('quantos funcionários devo pagar esse mês?')).toBeNull();
    expect(parseTeamQuery('quem são os funcionários que devo demitir?')).toBeNull();
    expect(parseTeamQuery('mostra a folha de pagamento da equipe')).toBeNull();
    expect(parseTeamQuery('lista de pagamento dos funcionários')).toBeNull();
    expect(parseTeamQuery('quem é a equipe mais produtiva?')).toBeNull();
    expect(parseTeamQuery('qual o salário dos funcionários?')).toBeNull();
    expect(parseTeamQuery('quem são os usuários do sistema?')).toBeNull();
    expect(parseTeamQuery('desativa os inativos da equipe')).toBeNull();
    expect(parseTeamQuery('quem é a equipe que cuida dos pedidos?')).toBeNull();
    expect(parseTeamQuery('quem está devendo na equipe?')).toBeNull();
  });

  it('consulta curta de status segue legítima', () => {
    expect(parseTeamQuery('quem está ativo?')).toMatchObject({ kind: 'team_list', filter: 'active' });
    expect(parseTeamQuery('quem está inativo?')).toMatchObject({ kind: 'team_list', filter: 'inactive' });
  });
});

describe('REVISOR 3B: permissão — follow-up NÃO vaza lista para não-admin', () => {
  it('funcionario com seed team_query + "mostra mais": permission-denied, executor jamais chamado', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quem é a equipe?'));
    await expect(handler(funcionarioRequest('mostra mais', {
      history: [{ role: 'user', text: 'Quem é a equipe?' }],
      context: { screen: 'users', references: first.references },
    }))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeUserSummary).toHaveBeenCalledTimes(1); // só a chamada do admin
  });

  it('funcionario sem seed (reconstrução) + "e os inativos?": permission-denied, executor jamais chamado', async () => {
    const { deps, toolsExecutor } = makeDeps();
    await expect(createAiAgentChatHandler(deps)(funcionarioRequest('e os inativos?', {
      history: [
        { role: 'user', text: 'Quem é a equipe?' },
        { role: 'assistant', text: '👥 **Equipe do ateliê** ...' },
      ],
    }))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
  });

  it('usuário comum com users.view + troca de papel por follow-up: permission-denied', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const req = {
      auth: { uid: 'user-9' },
      authProfile: { role: 'user', active: true, permissions: { aiCopilot: true, users: { view: true, edit: true } } },
      data: {
        message: 'e os administradores?',
        history: [{ role: 'user', text: 'Quem é a equipe?' }],
      },
    };
    await expect(createAiAgentChatHandler(deps)(req)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
  });

  it('FAQ para funcionario responde manual SEM nenhum dado de membro', async () => {
    const { deps, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(funcionarioRequest('como convido um novo membro para a equipe?'));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'team_help' });
    expect(result.reply).not.toContain('Helena Prado');
    expect(result.reply).not.toContain('Rita Câmara');
    expect(toolsExecutor.executeUserSummary).not.toHaveBeenCalled();
  });
});

describe('REVISOR 3B: contexto de outra rota no meio (sem seed)', () => {
  it('lista de catálogo MAIS RECENTE que a consulta de equipe: "mostra mais" NÃO é da equipe', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'Quem é a equipe?' },
        { role: 'assistant', text: '👥 **Equipe do ateliê** ...' },
        { role: 'user', text: 'quais os preços dos insumos?' },
        { role: 'assistant', text: 'lista de insumos ...' },
      ],
    }));
    expect(result.deterministicRoute).not.toBe('team_query');
  });

  it('consulta de equipe MAIS RECENTE (item de catálogo antes): "mostra mais" pagina a equipe', async () => {
    const { deps } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: bigTeamFixture })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('mostra mais', {
      history: [
        { role: 'user', text: 'quanto custa papel kraft?' },
        { role: 'assistant', text: 'Papel Kraft ...' },
        { role: 'user', text: 'Quem é a equipe?' },
        { role: 'assistant', text: '👥 **Equipe do ateliê** ...' },
      ],
    }));
    expect(result).toMatchObject({ success: true, deterministicRoute: 'team_query' });
    expect(result.reply).toContain('Mostrando 11–14 de 14');
  });
});

describe('REVISOR 3B: paginação além do fim', () => {
  it('"mostra mais" depois da última página NÃO declara intervalo invertido', async () => {
    const { deps } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: bigTeamFixture })),
    });
    const handler = createAiAgentChatHandler(deps);
    const first = await handler(adminRequest('Quem é a equipe?'));
    const second = await handler(adminRequest('mostra mais', {
      history: [{ role: 'user', text: 'Quem é a equipe?' }],
      context: { screen: 'users', references: first.references },
    }));
    expect(second.reply).toContain('Mostrando 11–14 de 14');
    const third = await handler(adminRequest('mostra mais', {
      history: [{ role: 'user', text: 'Quem é a equipe?' }],
      context: { screen: 'users', references: second.references },
    }));
    // Não pode responder "Mostrando 21–20 de 14" com lista vazia como
    // se fosse uma página normal: ou não é team_query, ou declara que
    // a lista acabou sem intervalo invertido.
    expect(third.reply).not.toMatch(/Mostrando 21–20/);
    expect(third.reply).not.toMatch(/Mostrando 21–/);
  });
});

describe('REVISOR 3B: truncamento no teto de 5000 do repositório', () => {
  it('exatamente 5000 perfis: parcialidade declarada na resposta', async () => {
    const huge = Array.from({ length: 5000 }, (_, i) => member({
      uid: `u-h-${i}`, name: `Pessoa ${String(i).padStart(4, '0')}`, email: `p${i}@ficticio.local`, role: 'user', active: true,
    }));
    const { deps } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: huge })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?'));
    expect(result).toMatchObject({ deterministicRoute: 'team_query' });
    expect(result.reply).toContain('limite interno');
  });

  it('4999 perfis: nenhuma declaração de parcialidade', async () => {
    const huge = Array.from({ length: 4999 }, (_, i) => member({
      uid: `u-h-${i}`, name: `Pessoa ${String(i).padStart(4, '0')}`, email: `p${i}@ficticio.local`, role: 'user', active: true,
    }));
    const { deps } = makeDeps({
      executeUserSummary: vi.fn(async () => ({ authorized: true, isList: true, members: huge })),
    });
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?'));
    expect(result.reply).not.toContain('limite interno');
  });

  it('filtro combinado papel+status sobre a fixture: só quem casa os dois', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('quem são os funcionários inativos?'));
    expect(result.reply).toContain('Marcos Vale');
    expect(result.reply).not.toContain('Rita Câmara');
    expect(result.reply).not.toContain('Helena Prado');
    expect(result.reply).toContain('Encontrei 1 colaborador(es)');
  });
});

describe('REVISOR 3B: FAQ — formas naturais, mistas e limites', () => {
  it('forma "você" dos três tópicos responde a FAQ como a forma "eu"', () => {
    expect(matchTeamHelp('como convida um membro para a equipe?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('como desativa um colaborador?')).toMatchObject({ topic: 'deactivate_member' });
    expect(matchTeamHelp('como adiciona uma pessoa na equipe?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('como eu tiro o acesso de um colaborador?')).toMatchObject({ topic: 'deactivate_member' });
  });

  it('comando direto nunca vira FAQ', () => {
    expect(matchTeamHelp('desativa o Marcos pra mim')).toBeNull();
    expect(matchTeamHelp('convida a Maria pra equipe agora')).toBeNull();
    expect(matchTeamHelp('remove o acesso do Paulo')).toBeNull();
  });

  it('intenção mista operacional e tópico fora dos 3: null', () => {
    expect(matchTeamHelp('como convido um membro e vejo os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e quanto ele vai ganhar?')).toBeNull();
    expect(matchTeamHelp('como desativo um usuário e vejo os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como altero o nome de um colaborador?')).toBeNull();
    expect(matchTeamHelp('como vejo quem são os membros da equipe?')).toBeNull();
  });

  it('pergunta informativa acima de 160 caracteres: null', () => {
    const long = `como convido um novo membro para a equipe da loja que trabalha com papelaria personalizada e festas infantis na cidade vizinha durante a semana toda sem falta nenhuma mesmo?`;
    expect(long.length).toBeGreaterThan(170);
    expect(matchTeamHelp(long)).toBeNull();
  });

  it('atalhos legítimos seguem respondendo', () => {
    expect(matchTeamHelp('onde vejo as permissões dos usuários?')).toMatchObject({ topic: 'permissions' });
  });
});

describe('REVISOR 3B: PII na resposta do handler', () => {
  it('resposta da lista não contém e-mail nem uid de ninguém', async () => {
    const { deps } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(adminRequest('Quem é a equipe?'));
    expect(result.reply).not.toContain('@ficticio.local');
    expect(result.reply).not.toContain('u-fict');
    expect(result.reply).not.toContain('u-1');
    expect(JSON.stringify(result.references)).not.toContain('@');
  });
});
