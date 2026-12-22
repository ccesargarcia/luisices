import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r11 da guarda
 * TEAM_DATA_ACCESS e da imunidade do meio do convite (suíte
 * permanente; NÃO apagar nem enfraquecer testes — novas regressões
 * entram como casos novos).
 *
 * Origem: 11ª reprovação do revisor independente na fase 3B (1 único
 * P3), com a correção da r10 ÍNTEGRA (208/937/950 reconciliados ao
 * teste) e os controles das 10 rodadas íntegros. Caio decidiu que o
 * ciclo continua até o revisor liberar. O achado:
 *  (a) CAPTURA (P3): os verbos VERBAIS do invite — os que o matcher
 *      asksInvite aceita (convid|adicion|coloc|cham) — não eram
 *      cidadãos duplos da guarda. adicion\w* e coloc\w* com objeto
 *      de domínio capturavam: a FAQ respondia a metade de manual
 *      ("como convido um membro...") e descartava o pedido de
 *      dados ("...e adiciono/coloco os pedidos dele?"), que nunca
 *      chegava ao Gemini. Evidência secundária do mesmo campo:
 *      inclu\w* e inser\w* também capturavam ("incluo/insiro os
 *      pedidos dele"). Correção: os QUATRO (adicion/coloc/inclu/
 *      inser) entram em DATA_ACCESS_VERB_PATTERN, em teamVocabulary
 *      — quem separa manual de dados segue sendo o OBJETO, como em
 *      tir\w* e no campo de criação da r10 ("adiciono um membro"
 *      não tem substantivo de domínio e segue manual; "adiciono os
 *      pedidos" tem e bloqueia). cham\w* NÃO entra — decisão
 *      registrada do revisor: "chamar os clientes" é ação de
 *      CONTATO, fora do modelo de acesso a dados desta guarda; o
 *      controle abaixo trava a decisão nos dois sentidos (cham não
 *      bloqueia nem com objeto de domínio).
 *  (b) INTERAÇÃO OBRIGATÓRIA (regressão que a metade (a) criaria
 *      sozinha): "como adiciono um convite por e-mail para um
 *      membro?" e "como coloco um convite por e-mail para um
 *      membro?" respondem invite_member pelo caminho VERBAL
 *      (asksInvite). Se adicion/coloc virassem cidadãos duplos sem
 *      estender a imunidade, o meio (e-mail, substantivo de
 *      domínio) mataria as duas na guarda — a mesma classe das
 *      conferências r7/r8/r9, agora na família verbal. Correção
 *      principiável, no mesmo desenho das r8/r9: a família verbal
 *      do invite virou fonte única em teamVocabulary
 *      (INVITE_VERBAL_VERB_PATTERN) e a retirada INVITE_SEND_MEDIUM
 *      lê a UNIÃO de TODOS os verbos que qualquer matcher do
 *      invite aceita (INVITE_ALL_VERB_PATTERN = envio + criação +
 *      verbal) — imunidade do meio = todo verbo do convite, em
 *      qualquer dos matchers. A cirurgia segue a mesma: a retirada
 *      exige verbo colado em "convite" + meio logo depois, então
 *      meio COM dados segue null ("adiciono o convite E OS PEDIDOS
 *      por e-mail" não casa a retirada — depois de "convite" vem
 *      "e", não o meio — e bloqueia pelo verbo novo sobre o
 *      substantivo de domínio).
 *  Nota de integração: TEAM_DATA_ACCESS segue consumido só pela
 *  FAQ (teamHelp); o remainder-check do planner de lista é por
 *  presença de TEAM_DOMAIN_NOUNS/TEAM_ANALYTICAL, intocados — o
 *  controle do planner abaixo prova a rota de lista intacta.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');
const { parseTeamQuery } = require('../../../functions/ai/dynamicTeamQueries');

describe('R11 CAPTURA — verbos verbais do invite e campo inclu/inser com objeto de domínio retornam null', () => {
  it('"como convido um membro e adiciono os pedidos dele?" (adicion, núcleo verbal)', () => {
    expect(matchTeamHelp('como convido um membro e adiciono os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e adiciono um relatório dele?" (adicion + relatório)', () => {
    expect(matchTeamHelp('como convido um membro e adiciono um relatório dele?')).toBeNull();
  });
  it('"como desativo um colaborador e adiciono os pedidos dele?" (adicion após desativar)', () => {
    expect(matchTeamHelp('como desativo um colaborador e adiciono os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e coloco os pedidos dele?" (coloc, núcleo verbal)', () => {
    expect(matchTeamHelp('como convido um membro e coloco os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e coloco as encomendas dele?" (coloc + encomendas)', () => {
    expect(matchTeamHelp('como convido um membro e coloco as encomendas dele?')).toBeNull();
  });
  it('"como convido um membro e incluo os pedidos dele?" (inclu, evidência secundária do mesmo campo)', () => {
    expect(matchTeamHelp('como convido um membro e incluo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e insiro os pedidos dele?" (inser, evidência secundária do mesmo campo)', () => {
    expect(matchTeamHelp('como convido um membro e insiro os pedidos dele?')).toBeNull();
  });
});

describe('R11 IMUNIDADE — o meio do convite vale também para os verbos verbais do invite', () => {
  it('"como adiciono um convite por e-mail para um membro?" segue invite_member ponta a ponta (adicion + meio não regride)', () => {
    expect(isTeamInformationalQuestion('como adiciono um convite por e-mail para um membro?')).toBe(true);
    expect(matchTeamHelp('como adiciono um convite por e-mail para um membro?')?.topic).toBe('invite_member');
  });
  it('"como coloco um convite por e-mail para um membro?" segue invite_member ponta a ponta (coloc + meio não regride)', () => {
    expect(isTeamInformationalQuestion('como coloco um convite por e-mail para um membro?')).toBe(true);
    expect(matchTeamHelp('como coloco um convite por e-mail para um membro?')?.topic).toBe('invite_member');
  });
  it('"como adiciono um convite no whatsapp para um membro?" segue invite_member (verbal + preposição "no" da r10)', () => {
    expect(isTeamInformationalQuestion('como adiciono um convite no whatsapp para um membro?')).toBe(true);
    expect(matchTeamHelp('como adiciono um convite no whatsapp para um membro?')?.topic).toBe('invite_member');
  });
});

describe('R11 CONTROLES — quem separa manual de dados é o objeto; cham fora do modelo por decisão registrada', () => {
  it('"como adiciono um membro?" segue invite_member (adicion sem substantivo de domínio)', () => {
    expect(isTeamInformationalQuestion('como adiciono um membro?')).toBe(true);
    expect(matchTeamHelp('como adiciono um membro?')?.topic).toBe('invite_member');
  });
  it('"como coloco um membro na equipe?" segue invite_member (coloc sem substantivo de domínio)', () => {
    expect(isTeamInformationalQuestion('como coloco um membro na equipe?')).toBe(true);
    expect(matchTeamHelp('como coloco um membro na equipe?')?.topic).toBe('invite_member');
  });
  it('"como adiciono o convite e os pedidos por e-mail?" segue null (meio com dados não entra na retirada)', () => {
    expect(matchTeamHelp('como adiciono o convite e os pedidos por e-mail?')).toBeNull();
  });
  it('"como coloco o convite e os relatórios por e-mail?" segue null (meio com dados, coloc)', () => {
    expect(matchTeamHelp('como coloco o convite e os relatórios por e-mail?')).toBeNull();
  });
  it('"como convido um membro e chamo os clientes dele?" segue invite_member (cham NÃO é cidadão duplo: "chamar" é ação de contato, fora do modelo de acesso a dados — decisão registrada do revisor)', () => {
    expect(matchTeamHelp('como convido um membro e chamo os clientes dele?')?.topic).toBe('invite_member');
  });
  it('planner de lista intacto: "quem são os colaboradores?" segue team_list (remainder-check não consome TEAM_DATA_ACCESS)', () => {
    expect(parseTeamQuery('quem são os colaboradores?')).toMatchObject({ kind: 'team_list', filter: 'all' });
  });
});
