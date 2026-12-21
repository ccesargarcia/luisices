import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, guarda da FAQ por
 * ESTRUTURA DE INTENÇÃO (suíte permanente; NÃO apagar nem enfraquecer
 * testes — novas regressões entram como casos novos).
 *
 * Origem: 3ª reprovação do revisor independente na fase 3B. A
 * arquitetura de fonte única (teamVocabulary compartilhado) foi
 * aprovada, mas a guarda da FAQ por "substantivo solto da lista" era
 * a estrutura errada: os achados puxavam para lados opostos (alargar
 * a lista fechava captura e piorava bloqueio). A correção é a
 * estrutura de intenção especificada pelo revisor:
 *  (a) captura: substantivo de domínio (listado ou da matriz real de
 *      módulos de Users.tsx) só bloqueia a FAQ acompanhado de
 *      intenção de ACESSO A DADOS (verbo tipo vejo/mostra/lista/
 *      gera/consulta + o substantivo como objeto) — TEAM_DATA_ACCESS;
 *      e cust\w* (custo de pessoal) entrou na camada analítica;
 *  (b) bloqueio excessivo, sem reabrir captura: "permissão de
 *      <módulo qualquer>" é intenção única de manual; "sem apagar os
 *      pedidos dele" é a ressalva que a resposta de desativar cobre;
 *      "melhor forma/jeito de" é idiomático de manual, não analítico.
 * Sondagem adversarial nos DOIS sentidos sobre o vocabulário
 * compartilhado: (a) captura residual — pedido composto cuja 2ª
 * metade é de outro domínio/analítica e a FAQ responderia só a metade
 * de manual; (b) bloqueio excessivo — pergunta legítima de manual/
 * equipe barrada por substantivo de domínio em contexto inocente.
 */

const { matchTeamHelp } = require('../../../functions/ai/teamHelp');
const { parseTeamQuery } = require('../../../functions/ai/dynamicTeamQueries');

describe('REVISOR 3B vocab: (a) captura residual na FAQ — módulos reais fora da lista', () => {
  // Matriz de permissões real (src/app/pages/Users.tsx): Frete &
  // Etiquetas (SuperFrete), Central de E-mails, Atendimento
  // (WhatsApp) são módulos — e NÃO estão em TEAM_DOMAIN_NOUNS, embora
  // o cabeçalho de teamVocabulary afirme que a lista espelha os
  // módulos da Central de Ajuda e da matriz de permissões.
  it('composto com frete não vira FAQ parcial', () => {
    expect(matchTeamHelp('como convido um membro e vejo os fretes?')).toBeNull();
    expect(matchTeamHelp('como desativo um usuário e vejo as etiquetas?')).toBeNull();
  });

  it('composto com e-mails (módulo) não vira FAQ parcial', () => {
    expect(matchTeamHelp('como convido um membro e vejo os e-mails?')).toBeNull();
  });

  it('composto com whatsapp/atendimento (módulo) não vira FAQ parcial', () => {
    expect(matchTeamHelp('como desativo um usuário e vejo o whatsapp da loja?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e vejo o atendimento?')).toBeNull();
  });

  it('composto com produção não vira FAQ parcial', () => {
    expect(matchTeamHelp('como convido um membro e vejo a produção dele?')).toBeNull();
    expect(matchTeamHelp('como desativo um usuário e vejo a produção da semana?')).toBeNull();
  });

  it('composto com compras não vira FAQ parcial', () => {
    expect(matchTeamHelp('como convido um membro e vejo as compras do mês?')).toBeNull();
  });
});

describe('REVISOR 3B vocab: (a) captura residual na FAQ — forma de remuneração "quanto custa"', () => {
  // teamVocabulary promete remuneração "em qualquer forma" na camada
  // analítica (salário, ganha, recebe, paga, remuneração). "Quanto
  // custa um funcionário?" é a forma natural de perguntar custo de
  // pessoal — e não está em nenhuma das duas listas.
  it('"quanto ele custa" não vira FAQ parcial', () => {
    expect(matchTeamHelp('como convido um membro e quanto ele custa?')).toBeNull();
    expect(matchTeamHelp('como desativo um usuário e quanto ele custa por mês?')).toBeNull();
  });
});

describe('REVISOR 3B vocab: (b) bloqueio excessivo — tópico permissions nomeando o módulo', () => {
  // A PRÓPRIA resposta da FAQ manda ajustar "módulo a módulo" e
  // enumera Pedidos, Clientes, Produtos, Orçamentos, Relatórios e
  // Lojinha. Perguntar pela permissão DE um módulo é a forma natural
  // e específica do tópico — intenção única de manual, sem segundo
  // pedido de dados.
  it('permissão de pedidos/produtos/relatórios/clientes/orçamentos casa permissions', () => {
    expect(matchTeamHelp('como mudo a permissão de pedidos de um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como altero a permissão de produtos de um funcionário?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como mudo a permissão de relatórios de um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como altero a permissão de clientes de um usuário?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como mudo a permissão de orçamentos de um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('me explica como funcionam as permissões de pedidos?')).toMatchObject({ topic: 'permissions' });
  });

  it('permissão da lojinha e da agenda casa permissions', () => {
    expect(matchTeamHelp('como configuro a permissão da lojinha para um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como mudo a permissão da agenda de um funcionário?')).toMatchObject({ topic: 'permissions' });
  });

  it('desativar sem apagar os pedidos dele casa deactivate (a resposta da FAQ cobre exatamente isso)', () => {
    expect(matchTeamHelp('como desativo um colaborador sem apagar os pedidos dele?')).toMatchObject({ topic: 'deactivate_member' });
  });
});

describe('REVISOR 3B vocab: (b) bloqueio excessivo — "melhor forma" é idiomático de manual', () => {
  // TEAM_ANALYTICAL tem melhor|pior (analítico no planner: "quem é o
  // melhor?"). Na FAQ, "qual a melhor forma de...?" é a forma natural
  // de pedir o passo a passo — intenção única de manual.
  it('"qual a melhor forma de convidar/desativar" casa a FAQ', () => {
    expect(matchTeamHelp('qual a melhor forma de convidar um membro para a equipe?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('qual o melhor jeito de desativar um colaborador?')).toMatchObject({ topic: 'deactivate_member' });
  });
});

describe('REVISOR 3B vocab: controles (comportamento atual correto, não pode regredir)', () => {
  it('FAQ: formas genéricas dos 3 tópicos seguem casando', () => {
    expect(matchTeamHelp('como convido um membro para a equipe?')).toMatchObject({ topic: 'invite_member' });
    expect(matchTeamHelp('como vejo a permissão individual de um colaborador?')).toMatchObject({ topic: 'permissions' });
    expect(matchTeamHelp('como desativo um usuário que saiu da equipe?')).toMatchObject({ topic: 'deactivate_member' });
  });

  it('FAQ: permissão de módulo FORA da lista (frete) casa — assimetria é só dos listados', () => {
    expect(matchTeamHelp('como altero a permissão de frete de um colaborador?')).toMatchObject({ topic: 'permissions' });
  });

  it('FAQ: produção como área da pessoa convidada (intenção única) casa invite', () => {
    expect(matchTeamHelp('como convido um membro da produção para a equipe?')).toMatchObject({ topic: 'invite_member' });
  });

  it('FAQ: compostos com domínio listado e remuneração listada seguem null', () => {
    expect(matchTeamHelp('como convido um membro e vejo os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e quanto ele ganha de comissão?')).toBeNull();
    expect(matchTeamHelp('como desativo um usuário e gero o relatório dele?')).toBeNull();
  });

  it('planner: sub-equipe de outro domínio segue null (remainder-check)', () => {
    expect(parseTeamQuery('quem é a equipe de produção?')).toBeNull();
    expect(parseTeamQuery('quem são os funcionários da expedição?')).toBeNull();
    expect(parseTeamQuery('quem são os funcionários do whatsapp?')).toBeNull();
    expect(parseTeamQuery('lista os colaboradores do financeiro')).toBeNull();
  });

  it('planner: consulta legítima de lista segue planejando', () => {
    expect(parseTeamQuery('quem é a equipe?')).toMatchObject({ kind: 'team_list' });
    expect(parseTeamQuery('quem são os colaboradores ativos?')).toMatchObject({ kind: 'team_list', filter: 'active' });
  });
});
