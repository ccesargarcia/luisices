import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r14 da guarda
 * TEAM_DATA_ACCESS (suíte permanente; NÃO apagar nem enfraquecer
 * testes — novas regressões entram como casos novos).
 *
 * Origem: 14ª reprovação do revisor independente na fase 3B (2 P3),
 * com a correção da r13 ÍNTEGRA nos seus termos (contagens
 * reconciliadas 277/1006/1019, controles das 13 rodadas íntegros) e
 * Caio mantendo o ciclo até o revisor liberar:
 *  (a) CAPTURA — CLASSE MORFOLÓGICA DO PREFIXO re- (P3): a âncora
 *      \b da estrutura fazia as formas com re- escaparem dos verbos
 *      JÁ cobertos ("reenvio/reimprimo/reemito/refaço/reabro/
 *      reprocesso os pedidos/e-mails/etiquetas/relatórios dele") —
 *      o precedente pontual era repass\w* (r7), radical próprio
 *      porque o \b de pass não casa dentro de "repassa"; a classe
 *      inteira seguia aberta. A correção trata a CLASSE de forma
 *      principiável: prefixo re- opcional sobre as famílias de
 *      acesso (DATA_ACCESS_VERB_PATTERN_RE, teamVocabulary), com
 *      lookahead que exclui "relevante" — re+levant casaria o
 *      ADJETIVO ("colaborador relevante"), que não é o verbo
 *      re-levantar; e "re" solto não é verbo (o prefixo é opcional
 *      e exige um radical verbal depois dele). No mesmo pacote, os
 *      verbos centrais que faltavam: liber\w* ("libero os pedidos
 *      dele" — transição canônica de ciclo de vida) e rastre\w*
 *      ("rastreio os pedidos dele" — leitura/acompanhamento
 *      canônico de Frete & Etiquetas); e a evidência secundária
 *      com o critério de objeto: localiz\w*, encontr\w* como
 *      transitivo FORA da locução ("encontro os pedidos" — na
 *      forma 4 ele só existia como verbo de localização),
 *      agend\w*, valid\w*, monitor\w* e ach\w* ("acho os
 *      pedidos") — todos com objeto de domínio bloqueiam; sem
 *      objeto de domínio, a direção segura se preserva (controle
 *      de "libero o acesso" abaixo). valid entra com as
 *      DESINÊNCIAS VERBAIS ENUMERADAS (precedente separ/abr/
 *      pass): "válido(s)" é também ADJETIVO e o plural
 *      "válidos" — concordância adjetiva corrente em ressalva
 *      ("os pedidos dele estão válidos") — não pode virar acesso;
 *      as desinências enumeradas excluem justamente os finais
 *      adjetivais os/as. Interações da classe re- tratadas na
 *      mesma rodada, no desenho das retiradas: a ressalva negada
 *      de exclusão aceita o prefixo ("sem reapagar os pedidos
 *      dele" segue ressalva, não acesso — sem a contrapartida, a
 *      classe re- REGREDIRIA o controle estrutural da r12) e o
 *      meio do próprio convite idem ("reenvio um convite por
 *      e-mail" segue construção de manual na sonda — a imunidade
 *      do meio vale para a forma com re- do verbo de envio).
 *  (b) BLOQUEIO — REGRESSÃO DA r13 (P3, direção segura):
 *      process\w* (verbo de transição) casa o SUBSTANTIVO em
 *      "processo de produção" e a pergunta de manual morria na
 *      guarda ("como desativo um colaborador do processo de
 *      produção?", "...que trabalha no processo de produção?").
 *      A correção trata a construção NOMINAL "processo de
 *      <domínio>" fora da sonda de acesso (PROCESS_OF_DOMAIN,
 *      teamHelp), no desenho das retiradas existentes —
 *      MANTIDOS o bloqueio do verbo com objeto direto ("processo
 *      os pedidos dele", controle da r13) e a abertura de "o
 *      processo de cadastro de um membro" (controle da r13:
 *      "cadastro" não é substantivo de domínio, a retirada nem
 *      dispara). A cirurgia se mantém: a retirada cobre só a
 *      construção nominal; acesso afirmativo na mesma frase
 *      ("...do processo de produção e vejo os pedidos dele")
 *      segue bloqueado pelo verbo de acesso restante.
 *  Nota de integração: TEAM_DATA_ACCESS segue consumido só pela
 *  FAQ (teamHelp); o remainder-check do planner de lista é por
 *  presença de TEAM_DOMAIN_NOUNS/TEAM_ANALYTICAL, intocados — o
 *  controle do planner abaixo prova a rota de lista intacta.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');
const { parseTeamQuery } = require('../../../functions/ai/dynamicTeamQueries');

describe('R14 CAPTURA — classe morfológica do prefixo re- sobre os verbos de acesso retorna null', () => {
  it('"como convido um membro e reenvio os e-mails dele?" (re+envi)', () => {
    expect(matchTeamHelp('como convido um membro e reenvio os e-mails dele?')).toBeNull();
  });
  it('"como convido um membro e reimprimo as etiquetas dele?" (re+imprim)', () => {
    expect(matchTeamHelp('como convido um membro e reimprimo as etiquetas dele?')).toBeNull();
  });
  it('"como desativo um colaborador e reemito o relatório dele?" (re+emit)', () => {
    expect(matchTeamHelp('como desativo um colaborador e reemito o relatório dele?')).toBeNull();
  });
  it('"como convido um membro e refaço os pedidos dele?" (re+fac)', () => {
    expect(matchTeamHelp('como convido um membro e refaço os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e reabro os pedidos dele?" (re+abr, desinência enumerada)', () => {
    expect(matchTeamHelp('como convido um membro e reabro os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e reprocesso os pedidos dele?" (re+process)', () => {
    expect(matchTeamHelp('como convido um membro e reprocesso os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e os pedidos dele eu reenvio?" (re+ topicalizado, forma 2)', () => {
    expect(matchTeamHelp('como convido um membro e os pedidos dele eu reenvio?')).toBeNull();
  });
});

describe('R14 CAPTURA — verbos centrais liber/rastre com objeto de domínio retornam null', () => {
  it('"como convido um membro e libero os pedidos dele?" (liber — transição de ciclo de vida)', () => {
    expect(matchTeamHelp('como convido um membro e libero os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e rastreio os pedidos dele?" (rastre — acompanhamento de Frete & Etiquetas)', () => {
    expect(matchTeamHelp('como convido um membro e rastreio os pedidos dele?')).toBeNull();
  });
});

describe('R14 CAPTURA — evidência secundária (localiz/encontr/agend/valid/monitor/ach) com objeto de domínio retorna null', () => {
  it('"como convido um membro e localizo os pedidos dele?" (localiz)', () => {
    expect(matchTeamHelp('como convido um membro e localizo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e encontro os pedidos dele?" (encontr transitivo, fora da locução)', () => {
    expect(matchTeamHelp('como convido um membro e encontro os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e agendo as entregas dele?" (agend)', () => {
    expect(matchTeamHelp('como convido um membro e agendo as entregas dele?')).toBeNull();
  });
  it('"como convido um membro e valido os pedidos dele?" (valid, desinência verbal enumerada)', () => {
    expect(matchTeamHelp('como convido um membro e valido os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e monitoro os pedidos dele?" (monitor)', () => {
    expect(matchTeamHelp('como convido um membro e monitoro os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e acho os pedidos dele?" (ach)', () => {
    expect(matchTeamHelp('como convido um membro e acho os pedidos dele?')).toBeNull();
  });
});

describe('R14 BLOQUEIO (regressão da r13) — "processo de produção" é construção nominal e segue deactivate_member', () => {
  it('"como desativo um colaborador do processo de produção?" segue deactivate_member', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador do processo de produção?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador do processo de produção?')?.topic).toBe('deactivate_member');
  });
  it('"como desativo um colaborador que trabalha no processo de produção?" segue deactivate_member', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador que trabalha no processo de produção?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador que trabalha no processo de produção?')?.topic).toBe('deactivate_member');
  });
});

describe('R14 CONTROLES — cirurgia preservada nos dois sentidos', () => {
  it('"como convido um membro e processo os pedidos dele?" segue null (controle r13: verbo com objeto direto, sem "de" — a retirada nominal não dispara)', () => {
    expect(matchTeamHelp('como convido um membro e processo os pedidos dele?')).toBeNull();
  });
  it('"como é o processo de cadastro de um membro da equipe?" — a GUARDA abre (controle r13: "cadastro" não é substantivo de domínio)', () => {
    expect(isTeamInformationalQuestion('como é o processo de cadastro de um membro da equipe?')).toBe(true);
  });
  it('"como desativo um colaborador do processo de produção e vejo os pedidos dele?" segue null (a retirada nominal não esconde acesso afirmativo na mesma frase)', () => {
    expect(matchTeamHelp('como desativo um colaborador do processo de produção e vejo os pedidos dele?')).toBeNull();
  });
  it('"como desativo um colaborador relevante e o que acontece com os pedidos dele?" segue deactivate_member ("relevante" é adjetivo — re+levant NÃO casa: lookahead da classe re-)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador relevante e o que acontece com os pedidos dele?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador relevante e o que acontece com os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('"como desativo um colaborador sem reapagar os pedidos dele?" segue deactivate_member (ressalva negada com re- segue ressalva — contrapartida da classe re- na retirada da r12)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador sem reapagar os pedidos dele?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador sem reapagar os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('"como reenvio um convite por e-mail para um membro da equipe?" — a GUARDA abre (meio do próprio convite com re-: a imunidade do meio vale para a forma com prefixo)', () => {
    expect(isTeamInformationalQuestion('como reenvio um convite por e-mail para um membro da equipe?')).toBe(true);
  });
  it('"como libero o acesso de um colaborador?" — a GUARDA abre (liber sem objeto de domínio: quem separa é o objeto)', () => {
    expect(isTeamInformationalQuestion('como libero o acesso de um colaborador?')).toBe(true);
  });
  it('"como desativo um colaborador e os pedidos dele estão válidos?" segue deactivate_member ("válidos" é adjetivo — as desinências verbais enumeradas de valid não casam os/as)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador e os pedidos dele estão válidos?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador e os pedidos dele estão válidos?')?.topic).toBe('deactivate_member');
  });
  it('planner de lista intacto: "quem são os colaboradores?" segue team_list (remainder-check não consome TEAM_DATA_ACCESS)', () => {
    expect(parseTeamQuery('quem são os colaboradores?')).toMatchObject({ kind: 'team_list', filter: 'all' });
  });
});
