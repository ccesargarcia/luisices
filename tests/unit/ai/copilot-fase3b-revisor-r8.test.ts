import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r8 da guarda
 * TEAM_DATA_ACCESS e do tópico invite substantivo (suíte permanente;
 * NÃO apagar nem enfraquecer testes — novas regressões entram como
 * casos novos).
 *
 * Origem: 8ª reprovação do revisor independente na fase 3B (2 P3),
 * com os 5 itens da 7ª correção TODOS sustentados ponta a ponta e os
 * controles das 7 rodadas íntegros. Os achados:
 *  (a) CAPTURA (P3): a forma 4 (locução de localização) só conhecia
 *      o PRESENTE de ficar/estar (fica|ficam|esta|estao) e nenhum
 *      tempo de ser/ir — os pretéritos dos MESMOS verbos centrais
 *      escapavam nas duas ordens e a FAQ respondia a metade de
 *      manual, descartando a pergunta de localização de dados:
 *      "onde ficou o relatório?", "onde estava o relatório?",
 *      "onde era o relatório?", "onde foram os pedidos?", "o
 *      relatório ficou onde?". A assimetria era interna: o próprio
 *      padrão tratava encontr\w* como radical (encontrei,
 *      encontrava) mas grafava ficar/estar como formas exatas do
 *      presente. Correção: LOCATION_VERB_PATTERN cobre os tempos
 *      correntes de ficar/estar/ser/ir — ficar com desinências
 *      enumeradas (ficou, ficaram, ficava...), estar como esta\w*
 *      (presente e imperfeito/futuro saem do radical) + esteve/
 *      estiveram enumerados — radical est\w* solto casaria
 *      "estoque" — e ser/ir com era/foi/foram/será. "Convite foi
 *      aceito" segue null pelo EXCLUDED (status), que é testado
 *      ANTES da sonda de acesso em isTeamInformationalQuestion:
 *      a forma 4 exige substantivo de domínio + onde, e status de
 *      convite não tem nenhum dos dois.
 *  (b) BLOQUEIO (P3, direção segura): a família de verbos de envio
 *      do matcher substantivo (asksInviteNoun, lista local em
 *      teamHelp) ficou atrás do vocabulário compartilhado:
 *      encaminh\w* já era verbo de envio/acesso em
 *      teamVocabulary e dispar\w* não existia em lista nenhuma do
 *      tópico — "como encaminho um convite pelo whatsapp?" e
 *      "como disparo um convite para um membro?" caíam no Gemini.
 *      A depuração desta rodada refinou o mecanismo do primeiro
 *      caso: ele morria na GUARDA, não só no matcher —
 *      encaminh\w* é verbo de acesso e "whatsapp" é substantivo
 *      de domínio, e a retirada do meio (INVITE_SEND_MEDIUM) não
 *      conhecia encaminh. Correção principiável: a família de
 *      envio do convite virou fonte ÚNICA no vocabulário
 *      compartilhado (INVITE_SEND_VERB_PATTERN: mand/envi/
 *      encaminh/dispar/repass), consumida pelo matcher E pela
 *      retirada de meio; dispar\w* entrou também na família de
 *      acesso a dados, como os demais verbos de envio já estavam
 *      (mand/envi/encaminh/repass) — é a estrutura verbo+objeto
 *      com a retirada cirúrgica do meio que separa "disparo um
 *      convite pelo whatsapp" (manual) de "disparo os relatórios"
 *      (dados), sem afrouxar a guarda: mistos com dados seguem
 *      null, como os controles abaixo provam.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');

describe('R8 CAPTURA — locução de localização nos pretéritos de ficar/estar/ser/ir (esperado null)', () => {
  it('"onde ficou o relatório?" (ficar, pretérito perfeito)', () => {
    expect(matchTeamHelp('como convido um membro e onde ficou o relatório dele?')).toBeNull();
  });
  it('"onde ficaram os relatórios?" (ficar, plural)', () => {
    expect(matchTeamHelp('como convido um membro e onde ficaram os relatórios?')).toBeNull();
  });
  it('"onde ficava o relatório?" (ficar, imperfeito)', () => {
    expect(matchTeamHelp('como desativo um usuário e onde ficava o relatório?')).toBeNull();
  });
  it('"onde estava o relatório?" (estar, imperfeito)', () => {
    expect(matchTeamHelp('como desativo um usuário e onde estava o relatório?')).toBeNull();
  });
  it('"onde estavam os relatórios?" (estar, imperfeito plural)', () => {
    expect(matchTeamHelp('como convido um membro e onde estavam os relatórios dele?')).toBeNull();
  });
  it('"onde esteve o relatório?" (estar, pretérito perfeito)', () => {
    expect(matchTeamHelp('como convido um membro e onde esteve o relatório?')).toBeNull();
  });
  it('"onde era o relatório?" (ser, imperfeito)', () => {
    expect(matchTeamHelp('como convido um membro e onde era o relatório?')).toBeNull();
  });
  it('"onde foram os pedidos?" (ser/ir, pretérito perfeito)', () => {
    expect(matchTeamHelp('como convido um membro e onde foram os pedidos dele?')).toBeNull();
  });
  it('"onde foi o relatório?" (ser/ir, singular)', () => {
    expect(matchTeamHelp('como convido um membro e onde foi o relatório?')).toBeNull();
  });
  it('invertida no pretérito: "o relatório ficou onde?"', () => {
    expect(matchTeamHelp('como convido um membro e o relatório ficou onde?')).toBeNull();
  });
  it('controle: "onde está o estoque?" segue null (presente já coberto; "estoque" é substantivo, não verbo)', () => {
    expect(matchTeamHelp('como convido um membro e onde está o estoque?')).toBeNull();
  });
});

describe('R8 BLOQUEIO — família de envio do convite alinhada ao vocabulário (esperado invite_member)', () => {
  it('"como encaminho um convite pelo whatsapp?" (morre na GUARDA e no matcher)', () => {
    expect(isTeamInformationalQuestion('como encaminho um convite pelo whatsapp?')).toBe(true);
    expect(matchTeamHelp('como encaminho um convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('"como encaminho um convite para um membro?" (só o matcher barrava)', () => {
    expect(matchTeamHelp('como encaminho um convite para um membro?')?.topic).toBe('invite_member');
  });
  it('"como disparo um convite para um membro?" (dispar fora de todas as listas do tópico)', () => {
    expect(matchTeamHelp('como disparo um convite para um membro?')?.topic).toBe('invite_member');
  });
  it('"como disparo um convite pelo whatsapp?" (dispar + meio)', () => {
    expect(matchTeamHelp('como disparo um convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('"como repasso um convite por e-mail?" (repass: retirada de meio + matcher)', () => {
    expect(matchTeamHelp('como repasso um convite por e-mail?')?.topic).toBe('invite_member');
  });
});

describe('R8 CONTROLES — a correção não afrouxa a guarda nem cria bloqueio novo', () => {
  it('"como encaminho os pedidos dele por e-mail?" segue null (objeto é dado, não convite)', () => {
    expect(matchTeamHelp('como encaminho os pedidos dele por e-mail?')).toBeNull();
  });
  it('"como disparo os relatórios dele?" segue null (dispar como verbo de acesso a dados)', () => {
    expect(matchTeamHelp('como convido um membro e disparo os relatórios dele?')).toBeNull();
  });
  it('"como disparo um convite e os relatórios por e-mail?" segue null (misto: o meio não esconde o segundo objeto)', () => {
    expect(matchTeamHelp('como disparo um convite e os relatórios por e-mail?')).toBeNull();
  });
  it('"como mando o convite e os pedidos por e-mail?" segue null (controle r6/r7)', () => {
    expect(matchTeamHelp('como mando o convite e os pedidos por e-mail?')).toBeNull();
  });
  it('"como encaminho um convite e vejo os pedidos dele?" segue null (misto com segundo verbo de acesso)', () => {
    expect(matchTeamHelp('como encaminho um convite e vejo os pedidos dele?')).toBeNull();
  });
  it('"qual o status do convite, ele foi aceito?" segue null pelo EXCLUDED (status), não pela forma 4', () => {
    expect(isTeamInformationalQuestion('qual o status do convite, ele foi aceito?')).toBe(false);
    expect(matchTeamHelp('qual o status do convite, ele foi aceito?')).toBeNull();
  });
  it('"como convido um membro que foi indicado pela equipe?" segue invite ("foi" sem onde/domínio não bloqueia)', () => {
    expect(matchTeamHelp('como convido um membro que foi indicado pela equipe?')?.topic).toBe('invite_member');
  });
  it('"como vejo a permissão de estoque da equipe?" segue permissions (esta\\w* não come "estoque")', () => {
    expect(matchTeamHelp('como vejo a permissão de estoque da equipe?')?.topic).toBe('permissions');
  });
});
