import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r10 da guarda
 * TEAM_DATA_ACCESS e do meio do convite (suíte permanente; NÃO apagar
 * nem enfraquecer testes — novas regressões entram como casos novos).
 *
 * Origem: 10ª reprovação do revisor independente na fase 3B (2 P3),
 * com a correção da r9 ÍNTEGRA (união envio+criação consistente nos
 * dois consumidores de teamHelp, 191/920/933 reconciliados ao teste)
 * e os controles das 9 rodadas íntegros. Os achados:
 *  (a) CAPTURA (P3): o campo de CRIAÇÃO/REGISTRO de dados ficou fora
 *      de DATA_ACCESS_VERB_PATTERN — a guarda modelava acesso como
 *      leitura/extração/envio, e a FAQ respondia a metade de manual
 *      descartando o pedido de criação, que nunca chegava ao Gemini.
 *      Núcleo principiável (assimetria interna objetiva, mesma forma
 *      do achado da r9): dos 6 verbos da família de criação que a r9
 *      unificou, 4 (fac/ger/emit/solicit) já eram cidadãos duplos —
 *      estavam também na família de acesso, e quem separa manual de
 *      dados é o OBJETO (controles verdes: "e gero/faço os pedidos
 *      dele?" → null). Só cri\w* e prepar\w* ficaram sem a segunda
 *      cidadania — e eram exatamente os que capturavam. A sondagem
 *      achou o mesmo buraco no campo vizinho: lanç\w*, registr\w*,
 *      cadastr\w* e mont\w* — colocações correntes de criação de
 *      dados neste domínio ("lançar/cadastrar/registrar pedido").
 *      Correção: os seis viram cidadãos duplos da guarda; quem
 *      separa manual de dados segue sendo o objeto, como tir\w* já
 *      fazia ("tiro o acesso" é manual porque "acesso" não é
 *      substantivo de domínio; "cadastro os pedidos" bloqueia
 *      porque "pedidos" é). Interação registrada e provada abaixo:
 *      cadastr\w* também é verbo do caminho verbal de invite
 *      ("como cadastro um membro?") — sem substantivo de domínio na
 *      frase, a guarda não dispara e o tópico responde. E a
 *      cidadania dupla de cri/prepar NÃO quebra o convite com meio
 *      ("como crio um convite por e-mail?"): a retirada
 *      INVITE_SEND_MEDIUM, que já lia a união com cri/prepar desde
 *      a r9, tira a construção da sonda antes do teste de acesso.
 *      Nota de integração: TEAM_DATA_ACCESS é consumido SÓ pela FAQ
 *      (teamHelp); o remainder-check do planner de lista
 *      (dynamicTeamQueries) é por PRESENÇA de TEAM_DOMAIN_NOUNS e
 *      TEAM_ANALYTICAL, que esta correção não toca — o controle do
 *      planner abaixo prova a rota de lista intacta, e a família
 *      3B completa roda junto.
 *  (b) BLOQUEIO (P3, direção segura, item menor): a preposição de
 *      meio "no" (em+o) ficou fora das DUAS listas do meio —
 *      INVITE_SEND_MEDIUM (retirada da sonda) e a âncora de meio de
 *      asksInviteNoun — que enumeram por|pelo|pela|via|através.
 *      "Mandar NO WhatsApp" é a preposição de meio dominante no
 *      registro coloquial de chat (o canal deste Copiloto) — mesma
 *      classe do "através do" da r6, que foi achado; excluí-la
 *      seria inconsistente. A guarda lia mand\w* + whatsapp
 *      (substantivo de domínio) e fechava, embora o matcher casasse
 *      pela âncora "membro" se a guarda abrisse. Correção de uma
 *      palavra nas duas listas, mantidos os controles de meio com
 *      dados (o meio só sai da sonda colado no convite: "mando os
 *      pedidos no whatsapp" segue null).
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');
const { parseTeamQuery } = require('../../../functions/ai/dynamicTeamQueries');

describe('R10 CAPTURA — criação/registro de dados composto retorna null', () => {
  it('"como convido um membro e crio os pedidos dele?" (cri, núcleo da família r9)', () => {
    expect(matchTeamHelp('como convido um membro e crio os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e preparo os relatórios dele?" (prepar, núcleo da família r9)', () => {
    expect(matchTeamHelp('como convido um membro e preparo os relatórios dele?')).toBeNull();
  });
  it('"como desativo um colaborador e crio os pedidos dele?" (cri após desativar)', () => {
    expect(matchTeamHelp('como desativo um colaborador e crio os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e lanço os pedidos dele?" (lanc, campo vizinho)', () => {
    expect(matchTeamHelp('como convido um membro e lanço os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e registro os pedidos dele?" (registr, campo vizinho)', () => {
    expect(matchTeamHelp('como convido um membro e registro os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e cadastro os pedidos dele?" (cadastr com objeto de domínio)', () => {
    expect(matchTeamHelp('como convido um membro e cadastro os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e monto os relatórios dele?" (mont, campo vizinho)', () => {
    expect(matchTeamHelp('como convido um membro e monto os relatórios dele?')).toBeNull();
  });
});

describe('R10 BLOQUEIO — "no" é preposição de meio do convite nas duas listas', () => {
  it('"como mando um convite no whatsapp para um membro?" casa invite_member ponta a ponta', () => {
    expect(isTeamInformationalQuestion('como mando um convite no whatsapp para um membro?')).toBe(true);
    expect(matchTeamHelp('como mando um convite no whatsapp para um membro?')?.topic).toBe('invite_member');
  });
  it('"como mando um convite no whatsapp?" (âncora de meio sozinha, sem âncora de equipe)', () => {
    expect(isTeamInformationalQuestion('como mando um convite no whatsapp?')).toBe(true);
    expect(matchTeamHelp('como mando um convite no whatsapp?')?.topic).toBe('invite_member');
  });
});

describe('R10 CONTROLES — quem separa manual de dados é o objeto', () => {
  it('"como cadastro um membro?" segue invite_member (cadastr sem substantivo de domínio)', () => {
    expect(isTeamInformationalQuestion('como cadastro um membro?')).toBe(true);
    expect(matchTeamHelp('como cadastro um membro?')?.topic).toBe('invite_member');
  });
  it('"como crio um convite por e-mail para um membro?" segue invite_member (a retirada protege cri, agora cidadão duplo)', () => {
    expect(isTeamInformationalQuestion('como crio um convite por e-mail para um membro?')).toBe(true);
    expect(matchTeamHelp('como crio um convite por e-mail para um membro?')?.topic).toBe('invite_member');
  });
  it('"como preparo um convite pelo whatsapp?" segue invite_member (a retirada protege prepar, agora cidadão duplo)', () => {
    expect(isTeamInformationalQuestion('como preparo um convite pelo whatsapp?')).toBe(true);
    expect(matchTeamHelp('como preparo um convite pelo whatsapp?')?.topic).toBe('invite_member');
  });
  it('"como convido um membro e mando os pedidos no whatsapp?" segue null (meio com objeto de dados não entra na retirada)', () => {
    expect(matchTeamHelp('como convido um membro e mando os pedidos no whatsapp?')).toBeNull();
  });
  it('"como mando um convite no whatsapp e vejo os pedidos dele?" segue null (segundo acesso fora da retirada)', () => {
    expect(matchTeamHelp('como mando um convite no whatsapp e vejo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e gero os relatórios dele?" segue null (cidadão duplo antigo, sem objeto convite)', () => {
    expect(matchTeamHelp('como convido um membro e gero os relatórios dele?')).toBeNull();
  });
  it('"como tiro o acesso de um colaborador?" segue deactivate_member (precedente do objeto, tir)', () => {
    expect(matchTeamHelp('como tiro o acesso de um colaborador?')?.topic).toBe('deactivate_member');
  });
  it('planner de lista intacto: "quem são os colaboradores?" segue team_list (remainder-check não consome TEAM_DATA_ACCESS)', () => {
    expect(parseTeamQuery('quem são os colaboradores?')).toMatchObject({ kind: 'team_list', filter: 'all' });
  });
});
