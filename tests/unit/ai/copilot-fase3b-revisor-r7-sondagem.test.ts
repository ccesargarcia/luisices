import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r7 da guarda
 * TEAM_DATA_ACCESS, das exclusões de teamHelp e do tópico invite
 * (suíte permanente; NÃO apagar nem enfraquecer testes — novas
 * regressões entram como casos novos).
 *
 * Origem: 7ª reprovação do revisor independente na fase 3B (3 P3),
 * com os mecanismos isolados por depuração. Todas as correções das
 * 6 rodadas anteriores foram sustentadas; os achados:
 *  (a) CAPTURA (P3): a locução de localização (forma 4) só existia
 *      nas ordens topicalizadas — a ORDEM DIRETA escapava inteira:
 *      "e onde fica o resumo do dia?", "e onde ficam os pedidos
 *      dele?", "aonde fica a agenda?", "e onde encontro os
 *      pedidos?" respondiam a metade de manual. E os coloquiais
 *      centrais da locução não existiam: "cadê os pedidos dele?"
 *      (cade, sem acento) e "onde tá" (ta, sem acento — nas duas
 *      ordens: "onde tá o resumo?", "o resumo, onde tá?").
 *      Correção: forma 4 ganhou a ordem direta (locução → verbo →
 *      substantivo), "ta" entrou no rol de verbos de localização
 *      e "cade" virou marcador de localização nas duas ordens.
 *  (b) CAPTURA menor (P3): a família de extração/transferência
 *      não tinha anex\w* ("anexo os pedidos no e-mail") nem
 *      repass\w* ("repassa os pedidos pra mim") e o desejo formal
 *      desej\w* ("desejo os relatórios") estava fora da família
 *      de desejo. Os três entraram em teamVocabulary.
 *  (c) BLOQUEIO (P3): o tópico invite_member era inalcançável na
 *      forma SUBSTANTIVA — asksInvite só conhecia o verbo
 *      convid\w*, e "convite/convites" (convit\w*) como objeto de
 *      verbo de envio/criação não casava tópico nenhum, mesmo com
 *      a guarda aberta. Correção: caminho substantivo exige verbo
 *      de envio/criação (mand/envi/fac/cri/ger/emit/solicit/
 *      prepar) + convit\w* + (âncora de equipe OU meio do próprio
 *      convite). O substantivo sozinho segue sem tópico: "como
 *      mando um convite?" continua null (gap registrado na
 *      sondagem final, preservado nesta suíte pelos casos com
 *      âncora/meio em contraste).
 *  (d) BLOQUEIO (P3): o EXCLUDED de convite mirava o genérico —
 *      "convite para" na lista matava "convite para um (novo)
 *      membro", que é o objeto do próprio tópico. A exclusão
 *      ficou restrita ao concreto/status e ao nomeado na
 *      contração ("convite da Maria", "convite foi aceito",
 *      "status do convite"); o nomeado com "para" ("convite para
 *      a Maria") segue fora pelo tópico (sem âncora nem meio).
 *  (e) BLOQUEIO latente (P3): a imunidade do meio do convite
 *      (INVITE_SEND_MEDIUM) não valia com fac\w* — "como faço um
 *      convite por e-mail/pelo whatsapp (para um membro)?" morria
 *      em fac\w* + substantivo do meio, como tir\w* decidia pelo
 *      objeto. A retirada ganhou fac\w* mantendo a cirurgia
 *      (verbo colado em "convite" + meio logo depois): os
 *      controles de meio com dados ("faço um levantamento dos
 *      pedidos", "mando o convite e os pedidos por e-mail")
 *      seguem null nas suítes permanentes.
 */

const { matchTeamHelp } = require('../../../functions/ai/teamHelp');

describe('R7 CAPTURA — localização em ordens/variantes ainda não enumeradas (esperado null)', () => {
  it('ordem direta: "onde fica o resumo?"', () => {
    expect(matchTeamHelp('como convido um membro e onde fica o resumo do dia?')).toBeNull();
  });
  it('ordem direta: "onde ficam os pedidos?"', () => {
    expect(matchTeamHelp('como convido um membro e onde ficam os pedidos dele?')).toBeNull();
  });
  it('"cadê os pedidos?"', () => {
    expect(matchTeamHelp('como convido um membro e cadê os pedidos dele?')).toBeNull();
  });
  it('"onde tá o resumo?"', () => {
    expect(matchTeamHelp('como desativo um colaborador e onde tá o resumo do dia?')).toBeNull();
  });
  it('invertida com "tá": "o resumo, onde tá?"', () => {
    expect(matchTeamHelp('como desativo um colaborador e o resumo do dia, onde tá?')).toBeNull();
  });
  it('"onde encontro os pedidos?" (onde + verbo + substantivo)', () => {
    expect(matchTeamHelp('como convido um membro e onde encontro os pedidos dele?')).toBeNull();
  });
  it('"aonde fica a agenda?" (ordem direta com aonde)', () => {
    expect(matchTeamHelp('como convido um membro e aonde fica a agenda da semana?')).toBeNull();
  });
});

describe('R7 CAPTURA — extração/pedido restantes (esperado null)', () => {
  it('controle coberto: "baixo um relatório"', () => {
    expect(matchTeamHelp('como convido um membro e baixo um relatório dos pedidos?')).toBeNull();
  });
  it('controle coberto: "exporto os pedidos"', () => {
    expect(matchTeamHelp('como desativo um colaborador e exporto os pedidos?')).toBeNull();
  });
  it('"anexo os pedidos"', () => {
    expect(matchTeamHelp('como convido um membro e anexo os pedidos no e-mail?')).toBeNull();
  });
  it('"compartilho os relatórios"', () => {
    expect(matchTeamHelp('como desativo um colaborador e compartilho os relatórios?')).toBeNull();
  });
  it('"repassa os pedidos"', () => {
    expect(matchTeamHelp('como convido um membro e repassa os pedidos pra mim?')).toBeNull();
  });
  it('"desejo os relatórios" (desejo formal fora da família)', () => {
    expect(matchTeamHelp('como convido um membro e desejo os relatórios do mês?')).toBeNull();
  });
});

describe('R7 BLOQUEIO — colisões das famílias novas em manual legítimo (esperado FAQ)', () => {
  it('controle: "como tiro o acesso" segue deactivate', () => {
    expect(matchTeamHelp('como tiro o acesso de um colaborador?')?.topic).toBe('deactivate_member');
  });
  it('"como faço um convite para um novo membro?" (fac sem substantivo de domínio)', () => {
    expect(matchTeamHelp('como faço um convite para um novo membro da equipe?')?.topic).toBe('invite_member');
  });
  it('"como faço um convite por e-mail?" (fac + meio)', () => {
    expect(matchTeamHelp('como faço um convite por e-mail?')?.topic).toBe('invite_member');
  });
  it('"como faço um convite pelo whatsapp?" (fac + meio)', () => {
    expect(matchTeamHelp('como faço um convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('"como levanto os requisitos para convidar um membro?" (levant sem objeto de domínio)', () => {
    expect(matchTeamHelp('como levanto os requisitos para convidar um membro?')?.topic).toBe('invite_member');
  });
  it('"como solicito um convite para um membro?" (solicit + convite)', () => {
    expect(matchTeamHelp('como solicito um convite para um membro da equipe?')?.topic).toBe('invite_member');
  });
  it('"como emito um convite para um novo membro?" (emit + convite)', () => {
    expect(matchTeamHelp('como emito um convite para um novo membro?')?.topic).toBe('invite_member');
  });
  it('controle: "como mando o convite por e-mail?" segue invite', () => {
    expect(matchTeamHelp('como mando o convite por e-mail?')?.topic).toBe('invite_member');
  });
  it('controle: "como faço para convidar um membro?" segue invite', () => {
    expect(matchTeamHelp('como faço para convidar um membro para a equipe?')?.topic).toBe('invite_member');
  });
});

describe('R7 BLOQUEIO — refinamento: meio + âncora de equipe (esperado FAQ)', () => {
  it('"como faço um convite por e-mail para um membro da equipe?" (fac + meio, matcher casaria)', () => {
    expect(matchTeamHelp('como faço um convite por e-mail para um membro da equipe?')?.topic).toBe('invite_member');
  });
  it('"como faço um convite pelo whatsapp para um membro?" (fac + meio)', () => {
    expect(matchTeamHelp('como faço um convite pelo whatsapp para um membro?')?.topic).toBe('invite_member');
  });
  it('"como envio um convite por e-mail para um membro da equipe?" (envi: guarda abre, tópico?)', () => {
    expect(matchTeamHelp('como envio um convite por e-mail para um membro da equipe?')?.topic).toBe('invite_member');
  });
  it('"como mando os convites através do whatsapp para a equipe?" (mando: guarda abre, tópico?)', () => {
    expect(matchTeamHelp('como mando os convites através do whatsapp para a equipe?')?.topic).toBe('invite_member');
  });
  it('"como faço para mandar um convite a um membro?" (substantivo convite como âncora)', () => {
    expect(matchTeamHelp('como faço para mandar um convite a um membro?')?.topic).toBe('invite_member');
  });
});
