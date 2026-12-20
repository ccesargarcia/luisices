import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, sondagem final da guarda
 * TEAM_DATA_ACCESS nos dois sentidos (suíte permanente; NÃO apagar
 * nem enfraquecer testes — novas regressões entram como casos
 * novos).
 *
 * Origem: 5ª reprovação do revisor independente na fase 3B
 * (1 P2 + 4 P3). A estrutura em três formas e todos os controles
 * anteriores foram sustentados; os ataques foram nos DOIS sentidos:
 *  (a) CAPTURA: famílias de verbos dos sinônimos centrais ainda
 *      incompletas — reviso, procuro, pesquiso, filtro, leio,
 *      envio (sinônimo direto de mando, que já estava), encaminho
 *      e examino escapavam em qualquer posição, inclusive com o
 *      pedido de dados ANTES da pergunta de manual (P2); desejo
 *      fora da enumeração de desinências — o imperfeito
 *      "precisava" e a forma educada "gostaria de" (P3); e a
 *      topicalização com locução de localização ("e o resumo do
 *      dia, onde fica?"), sem verbo de acesso (P3).
 *  (b) BLOQUEIO: o radical de envio colidia com o MEIO do próprio
 *      convite — "mando o convite por e-mail/pelo WhatsApp" é o
 *      meio que a resposta do tópico invite_member cita (P3,
 *      regressão do alargamento); e a locução "passo a passo" era
 *      lida como o verbo pass\w* sobre "pedidos" (P3).
 *
 * Correção: teamVocabulary ganhou os radicais novos, o desejo
 * completo (precis* integral com lookahead que exclui só
 * "precisao", mais "gostaria") e a 4ª forma da estrutura
 * (substantivo topicalizado + "onde fica/está"); teamHelp tira da
 * sonda de acesso, de forma cirúrgica, o meio de envio do convite
 * (verbo colado em "convite" + meio logo depois — "mando os
 * pedidos por e-mail" segue bloqueado) e a locução "passo a
 * passo". Os dois casos marcados "observação" registram gaps de
 * COBERTURA DE TÓPICO, não da guarda, e ficam como estão:
 * reativação por "trazer de volta" não tem radical de tópico e
 * asksInvite não conhece "mando"/"convite" — não confundir com
 * bloqueio de radical.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');

describe('REVISOR 3B sondagem final: CAPTURA — verbos de leitura fora das famílias (esperado null)', () => {
  it('reviso os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e reviso os pedidos dele?')).toBeNull();
  });
  it('procuro os pedidos', () => {
    expect(matchTeamHelp('como desativo um usuário e procuro os pedidos dele?')).toBeNull();
  });
  it('pesquiso os clientes', () => {
    expect(matchTeamHelp('como convido um membro e pesquiso os clientes dele?')).toBeNull();
  });
  it('filtro os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e filtro os pedidos dele?')).toBeNull();
  });
  it('leio os e-mails', () => {
    expect(matchTeamHelp('como desativo um usuário e leio os e-mails dele?')).toBeNull();
  });
  it('examino os pedidos', () => {
    expect(matchTeamHelp('como desativo um usuário e examino os pedidos dele?')).toBeNull();
  });
});

describe('REVISOR 3B sondagem final: CAPTURA — transferência (envio/encaminho/envia) (esperado null)', () => {
  it('envio os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e envio os pedidos dele?')).toBeNull();
  });
  it('encaminho os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e encaminho os pedidos dele?')).toBeNull();
  });
  it('imperativo envia sem "como" na 1ª metade', () => {
    expect(matchTeamHelp('envia os pedidos dele e me explica como convido um membro?')).toBeNull();
  });
});

describe('REVISOR 3B sondagem final: CAPTURA — desejo em outras formas (esperado null)', () => {
  it('precisava dos pedidos (imperfeito fora da enumeração)', () => {
    expect(matchTeamHelp('como convido um membro e precisava dos pedidos dele?')).toBeNull();
  });
  it('gostaria de saber os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e gostaria de saber os pedidos dele?')).toBeNull();
  });
  it('controle: queria ver os pedidos (coberto)', () => {
    expect(matchTeamHelp('como convido um membro e queria ver os pedidos dele?')).toBeNull();
  });
  it('controle: preciso dos pedidos (coberto)', () => {
    expect(matchTeamHelp('como convido um membro e preciso dos pedidos dele?')).toBeNull();
  });
});

describe('REVISOR 3B sondagem final: CAPTURA — topicalização com locução de localização (esperado null)', () => {
  it('e o resumo do dia, onde fica?', () => {
    expect(matchTeamHelp('como convido um membro? e o resumo do dia, onde fica?')).toBeNull();
  });
  it('e as entregas dele, onde estão?', () => {
    expect(matchTeamHelp('como desativo um usuário? e as entregas dele, onde estão?')).toBeNull();
  });
  it('controle: e os pedidos dele, onde vejo? (coberto)', () => {
    expect(matchTeamHelp('como convido um membro? e os pedidos dele, onde vejo?')).toBeNull();
  });
});

describe('REVISOR 3B sondagem final: BLOQUEIO — colisões dos radicais alargados em manual legítimo (esperado tópico)', () => {
  it('como adiciono um membro e mando o convite por e-mail? (mand + meio do próprio tópico)', () => {
    expect(matchTeamHelp('como adiciono um membro e mando o convite por e-mail?')?.topic).toBe('invite_member');
  });
  it('como convido um membro e mando o convite pelo whatsapp? (mand + meio do próprio tópico)', () => {
    expect(matchTeamHelp('como convido um membro e mando o convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('como desativo um colaborador? me explica passo a passo', () => {
    expect(matchTeamHelp('como desativo um colaborador? me explica passo a passo')?.topic).toBe('deactivate_member');
  });
  it('passo a passo + ressalva de pedidos coberta pela resposta', () => {
    expect(matchTeamHelp('como desativo um colaborador passo a passo e o que acontece com os pedidos dele?')?.topic).toBe('deactivate_member');
  });
});

describe('REVISOR 3B sondagem final: controles das rodadas anteriores seguem verdes', () => {
  it('como vejo a permissão de pedidos?', () => {
    expect(matchTeamHelp('como vejo a permissão de pedidos?')?.topic).toBe('permissions');
  });
  it('como desativo um colaborador sem apagar os pedidos dele?', () => {
    expect(matchTeamHelp('como desativo um colaborador sem apagar os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('qual a melhor forma de convidar um membro?', () => {
    expect(matchTeamHelp('qual a melhor forma de convidar um membro?')?.topic).toBe('invite_member');
  });
  it('como confiro as permissões da equipe?', () => {
    expect(matchTeamHelp('como confiro as permissões da equipe?')?.topic).toBe('permissions');
  });
  it('como convido um membro para a equipe?', () => {
    expect(matchTeamHelp('como convido um membro para a equipe?')?.topic).toBe('invite_member');
  });
  it('como trago um membro de volta? (observação — tópico, não guarda)', () => {
    // Registro: reativação por "trazer de volta" não tem radical de
    // tópico; se voltar null, NÃO é bloqueio da TEAM_DATA_ACCESS.
    const r = matchTeamHelp('como trago um membro de volta para a equipe?');
    expect(r === null || r?.topic === 'deactivate_member').toBe(true);
  });
  it('como mando um convite? (observação — gap de tópico, não guarda)', () => {
    // Diagnóstico por sonda direta: isTeamInformationalQuestion é
    // TRUE (nenhuma guarda barra) e mesmo assim a FAQ não responde —
    // asksInvite não conhece "mando"/"convite" (com T) como convite.
    // É gap de cobertura de tópico, fora do escopo desta guarda;
    // registrado para não ser confundido com bloqueio de radical.
    expect(isTeamInformationalQuestion('como mando um convite?')).toBe(true);
    expect(matchTeamHelp('como mando um convite?')).toBeNull();
  });
});
