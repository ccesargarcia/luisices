import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r9 da guarda
 * TEAM_DATA_ACCESS e do tópico invite substantivo (suíte permanente;
 * NÃO apagar nem enfraquecer testes — novas regressões entram como
 * casos novos).
 *
 * Origem: 9ª reprovação do revisor independente na fase 3B (1 P3,
 * direção segura — bloqueio), com as correções da r8 TODAS de pé,
 * contagens reconciliadas (904/917 na suíte de IA, 175/175 nas
 * suítes da 3B) e os controles das 8 rodadas íntegros. O achado:
 *  (a) BLOQUEIO (P3): a unificação matcher×retirada da r8 cobriu só
 *      a família de ENVIO do convite. A família local de CRIAÇÃO do
 *      matcher substantivo (fac|cri|ger|emit|solicit|prepar, em
 *      INVITE_NOUN_VERB, teamHelp) divergia da retirada do meio
 *      (INVITE_SEND_MEDIUM), que só conhecia envio + fac: ger\w*,
 *      emit\w* e solicit\w* são TAMBÉM verbos de acesso a dados
 *      (DATA_ACCESS_VERB_PATTERN) e, citados COM o meio do próprio
 *      convite, a guarda lia verbo de acesso + substantivo de
 *      domínio do meio (e-mail/WhatsApp) e matava a pergunta de
 *      manual NA GUARDA, antes do tópico — "como gero um convite
 *      por e-mail para um membro?", "como emito um convite por
 *      e-mail?", "como solicito um convite pelo whatsapp para a
 *      equipe?" caíam no Gemini, embora o matcher aceitasse os
 *      mesmos verbos sem o meio ("como gero um convite para um
 *      membro?" já respondia invite_member). "Gerar um convite
 *      por e-mail" é a colocação mais padrão de sistema para o
 *      tópico nº 1 da FAQ — a própria resposta anuncia que o
 *      convite chega por e-mail ou WhatsApp.
 *      Correção principiável: a imunidade do meio vale para TODO
 *      verbo que o matcher aceita como verbo do convite
 *      substantivo (envio + criação), e as duas famílias são fonte
 *      ÚNICA no vocabulário compartilhado (INVITE_SEND_VERB_PATTERN
 *      + INVITE_CREATE_VERB_PATTERN, unidas em
 *      INVITE_NOUN_VERB_PATTERN), consumidas pelos DOIS lugares de
 *      teamHelp — matcher e retirada — para nenhuma das famílias
 *      divergir de novo. Mantida a cirurgia: a retirada exige
 *      verbo colado em "convite" + meio logo depois, então o meio
 *      NÃO esconde segundo objeto ("gero o convite E OS RELATÓRIOS
 *      por e-mail" segue null) nem vira passe para acesso com os
 *      mesmos verbos sem o objeto convite ("gero/emito/solicito
 *      os relatórios dele" seguem null) — controles abaixo.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');

describe('R9 BLOQUEIO — criação do convite COM o meio casa invite_member ponta a ponta', () => {
  it('"como gero um convite por e-mail para um membro?" (ger + meio + âncora)', () => {
    expect(isTeamInformationalQuestion('como gero um convite por e-mail para um membro?')).toBe(true);
    expect(matchTeamHelp('como gero um convite por e-mail para um membro?')?.topic).toBe('invite_member');
  });
  it('"como gero um convite pelo whatsapp?" (ger + meio, sem âncora)', () => {
    expect(isTeamInformationalQuestion('como gero um convite pelo whatsapp?')).toBe(true);
    expect(matchTeamHelp('como gero um convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('"como gero os convites por e-mail?" (ger + plural + meio)', () => {
    expect(matchTeamHelp('como gero os convites por e-mail?')?.topic).toBe('invite_member');
  });
  it('"como emito um convite por e-mail?" (emit + meio)', () => {
    expect(isTeamInformationalQuestion('como emito um convite por e-mail?')).toBe(true);
    expect(matchTeamHelp('como emito um convite por e-mail?')?.topic).toBe('invite_member');
  });
  it('"como solicito um convite pelo whatsapp para a equipe?" (solicit + meio + âncora)', () => {
    expect(isTeamInformationalQuestion('como solicito um convite pelo whatsapp para a equipe?')).toBe(true);
    expect(matchTeamHelp('como solicito um convite pelo whatsapp para a equipe?')?.topic).toBe('invite_member');
  });
});

describe('R9 CONTROLES — a imunidade do meio não afrouxa a guarda', () => {
  it('"como gero o convite e os relatórios por e-mail?" segue null (o meio não esconde o segundo objeto)', () => {
    expect(matchTeamHelp('como gero o convite e os relatórios por e-mail?')).toBeNull();
  });
  it('"como mando o convite e os relatórios por e-mail?" segue null (controle da tarefa)', () => {
    expect(matchTeamHelp('como mando o convite e os relatórios por e-mail?')).toBeNull();
  });
  it('"como envio o convite com os relatórios?" segue null ("com" não é preposição de meio)', () => {
    expect(matchTeamHelp('como envio o convite com os relatórios?')).toBeNull();
  });
  it('"como gero um convite por e-mail e vejo os pedidos dele?" segue null (segundo acesso fora da retirada)', () => {
    expect(matchTeamHelp('como gero um convite por e-mail e vejo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e gero os relatórios dele?" segue null (ger como acesso, sem objeto convite)', () => {
    expect(matchTeamHelp('como convido um membro e gero os relatórios dele?')).toBeNull();
  });
  it('"como convido um membro e emito os relatórios dele?" segue null (emit como acesso, sem objeto convite)', () => {
    expect(matchTeamHelp('como convido um membro e emito os relatórios dele?')).toBeNull();
  });
  it('"como convido um membro e solicito os relatórios dele?" segue null (solicit como acesso, sem objeto convite)', () => {
    expect(matchTeamHelp('como convido um membro e solicito os relatórios dele?')).toBeNull();
  });
});

describe('R9 CONTROLES — formas que já funcionavam seguem invite_member', () => {
  it('"como gero um convite para um membro?" (criação sem meio — já respondia)', () => {
    expect(matchTeamHelp('como gero um convite para um membro?')?.topic).toBe('invite_member');
  });
  it('"como crio um convite por e-mail para um membro?" (cri não é verbo de acesso — já respondia)', () => {
    expect(matchTeamHelp('como crio um convite por e-mail para um membro?')?.topic).toBe('invite_member');
  });
  it('"como preparo um convite pelo whatsapp?" (prepar + meio — já respondia)', () => {
    expect(matchTeamHelp('como preparo um convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('"como faço um convite por e-mail?" (fac + meio — imunidade desde a r7)', () => {
    expect(matchTeamHelp('como faço um convite por e-mail?')?.topic).toBe('invite_member');
  });
});
