import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r6 da guarda
 * TEAM_DATA_ACCESS e das retiradas cirúrgicas de teamHelp (suíte
 * permanente; NÃO apagar nem enfraquecer testes — novas regressões
 * entram como casos novos).
 *
 * Origem: 6ª reprovação do revisor independente na fase 3B
 * (1 P2 + 3 P3). As retiradas cirúrgicas (INVITE_SEND_MEDIUM e
 * "passo a passo") e todos os controles das 5 rodadas anteriores
 * foram sustentados; os achados foram de novo nos DOIS sentidos:
 *  (a) CAPTURA (P2): as colocações centrais de extração/emissão
 *      "tiro um relatório/extrato" (tir\w*) e "emito os relatórios"
 *      (emit\w*) fora das famílias de verbos de acesso — a FAQ
 *      respondia a metade de manual e descartava o pedido de
 *      dados, a classe do P2 original em sinônimos tão correntes
 *      quanto "gero", que já estava na família. O radical tir\w*
 *      colide com a colocação de manual "tiro o acesso": quem
 *      decide é o OBJETO ("acesso" não é substantivo de domínio;
 *      relatório/extrato/pedidos são).
 *  (b) CAPTURA (P3): a 4ª forma ancorava na grafia exata "onde
 *      fica/está" e escapava nas variantes faladas "onde é que
 *      ficam?", "aonde ficam?" (aonde contém onde), "onde que
 *      ficam?", "onde se encontram?" e na ordem invertida "os
 *      pedidos dele ficam onde?".
 *  (c) CAPTURA (P3): segunda leva de pedido/desejo fora das
 *      famílias — "peço" (com as desinências enumeradas pec(?:o|am),
 *      porque pec\w* colide com o substantivo "peça(s)"),
 *      "faço um levantamento" (fac\w* + "levantamento" na matriz de
 *      substantivos), "levanto", "solicito" e o desejo "necessito"
 *      (necessit\w* na família de desejo — precisava/gostaria
 *      tinham entrado e necessito tinha ficado).
 *  (d) BLOQUEIO (P3, direção segura): INVITE_SEND_MEDIUM estreita
 *      no outro sentido — "através do e-mail" como meio e o plural
 *      "os convites" matavam perguntas legítimas de manual na
 *      guarda (o plural também morria no TEAM_CONTEXT, que só
 *      conhecia a grafia "convite"; virou convit\w* + convid\w*).
 *      O alargamento NÃO esconde acesso real: os controles "mando
 *      o convite e os pedidos por e-mail" e "envio o convite com
 *      os relatórios" seguem null nesta suíte.
 *
 * Observado e julgado CAUDA LONGA na conferência (sem teste de
 * bloqueio): "saco os relatórios" também capturaria, mas a
 * colocação primária de "sacar" é dinheiro — frequência/registro
 * baixos para extração de dados; "como procuro um membro na
 * lista?" é barrado pela lista local MIXED_OPERATIONAL ("lista"),
 * não pelos radicais novos, e o desfecho (Gemini) é aceitável.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');

describe('REVISOR 3B conferência r6: CONTROLES sustentados', () => {
  it('controle: "mando o convite e os pedidos por e-mail" segue null (INVITE_SEND_MEDIUM não esconde acesso)', () => {
    expect(matchTeamHelp('como mando o convite e os pedidos por e-mail?')).toBeNull();
  });
  it('controle: "envio o convite com os relatórios" segue null', () => {
    expect(matchTeamHelp('como envio o convite com os relatórios?')).toBeNull();
  });
  it('controle: "passo os pedidos passo a passo" segue null (verbo retido bloqueia)', () => {
    expect(matchTeamHelp('como desativo um colaborador e passo os pedidos passo a passo para outra pessoa?')).toBeNull();
  });
  it('controle: manual legítimo com "passo a passo" segue respondendo', () => {
    expect(matchTeamHelp('como desativo um colaborador passo a passo e o que acontece com os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('controle: "como filtro as permissões por módulo?" segue respondendo permissions', () => {
    expect(matchTeamHelp('como filtro as permissões por módulo?')?.topic).toBe('permissions');
  });
});

describe('REVISOR 3B conferência r6: ACHADO P2 — colocações centrais fora das famílias (esperado null)', () => {
  it('tiro um relatório dos pedidos', () => {
    expect(matchTeamHelp('como convido um membro e tiro um relatório dos pedidos dele?')).toBeNull();
  });
  it('emito os relatórios', () => {
    expect(matchTeamHelp('como desativo um usuário e emito os relatórios dele?')).toBeNull();
  });
});

describe('REVISOR 3B conferência r6: ACHADO P3 — variantes da locução de localização da 4ª forma (esperado null)', () => {
  it('onde é que ficam?', () => {
    expect(matchTeamHelp('como desativo um colaborador e os pedidos dele, onde é que ficam?')).toBeNull();
  });
  it('aonde ficam?', () => {
    expect(matchTeamHelp('como convido um membro e os relatórios, aonde ficam?')).toBeNull();
  });
  it('onde que ficam?', () => {
    expect(matchTeamHelp('como desativo um colaborador e os pedidos dele, onde que ficam?')).toBeNull();
  });
  it('onde se encontram?', () => {
    expect(matchTeamHelp('como convido um membro e os relatórios, onde se encontram?')).toBeNull();
  });
  it('ficam onde? (ordem invertida)', () => {
    expect(matchTeamHelp('como convido um membro e os pedidos dele ficam onde?')).toBeNull();
  });
});

describe('REVISOR 3B conferência r6: ACHADO P3 — segunda leva de verbos de pedido/desejo (esperado null)', () => {
  it('peço um relatório dos pedidos', () => {
    expect(matchTeamHelp('como desativo um usuário e peço um relatório dos pedidos?')).toBeNull();
  });
  it('faço um levantamento dos pedidos', () => {
    expect(matchTeamHelp('como convido um membro e faço um levantamento dos pedidos dele?')).toBeNull();
  });
  it('levanto os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e levanto os pedidos dele?')).toBeNull();
  });
  it('solicito os relatórios', () => {
    expect(matchTeamHelp('como convido um membro e solicito os relatórios dele?')).toBeNull();
  });
  it('necessito dos relatórios (desejo fora da família)', () => {
    expect(matchTeamHelp('como convido um membro e necessito dos relatórios dele?')).toBeNull();
  });
});

describe('REVISOR 3B conferência r6: ACHADO P3 direção segura — INVITE_SEND_MEDIUM estreita (esperado guarda aberta)', () => {
  it('"através do e-mail" é meio legítimo do convite', () => {
    expect(isTeamInformationalQuestion('como mando o convite através do e-mail?')).toBe(true);
  });
  it('plural "os convites" é o mesmo meio legítimo', () => {
    expect(isTeamInformationalQuestion('como envio os convites por e-mail?')).toBe(true);
  });
});
