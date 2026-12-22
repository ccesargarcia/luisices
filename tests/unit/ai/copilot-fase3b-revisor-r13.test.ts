import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r13 da guarda
 * TEAM_DATA_ACCESS (suíte permanente; NÃO apagar nem enfraquecer
 * testes — novas regressões entram como casos novos).
 *
 * Origem: 13ª reprovação do revisor independente na fase 3B (2 P3,
 * todos de CAPTURA), com a correção da r12 ÍNTEGRA (contagens
 * reconciliadas 256/985/998, retirada da ressalva cirúrgica aprovada)
 * e os controles das 12 rodadas íntegros. Caio mantém o ciclo até o
 * revisor liberar. Os achados — dois campos vizinhos de operação
 * sobre dados que a guarda ainda não modelava:
 *  (a) ATUALIZAÇÃO COLOQUIAL (P3): mud\w* e troc\w* fora do campo
 *      de atualização da r12 (alter/edit/atualiz/modific/corrig/
 *      ajust) — compostos capturavam: a FAQ respondia a metade de
 *      manual ("como convido um membro...") e descartava a
 *      atualização ("...e mudo/troco os pedidos dele?"), que nunca
 *      chegava ao Gemini. Assimetria interna objetiva: o próprio
 *      teamHelp usa "como mudo"/"onde eu mudo" como molde de
 *      mudança no enquadramento INFORMATIONAL — o verbo coloquial
 *      de mudança era molde de manual de um lado e invisível à
 *      guarda do outro. Controle obrigatório preservado no sentido
 *      inverso: "como mudo as permissões de um colaborador?" segue
 *      permissions — quem separa é o OBJETO ("permissões" não é
 *      substantivo de domínio, e o módulo de "permissão de
 *      <módulo>" sai da sonda antes do teste).
 *  (b) TRANSIÇÃO DE STATUS / CICLO DE VIDA DO PEDIDO (P3): o
 *      núcleo fech/finaliz/entreg/aprov/despach e o campo de apoio
 *      conclu/atribu/process/separ com objeto de domínio
 *      capturavam ("e fecho/finalizo/entrego/aprovo/despacho/
 *      concluo/atribuo/processo/separo os pedidos/relatórios/
 *      orçamentos/encomendas dele?"). entreg\w* só existia como
 *      SUBSTANTIVO de domínio ("entregas") — como VERBO de
 *      transição ("entrego os pedidos") não era acesso a dados em
 *      nenhuma das formas da estrutura.
 *      Delimitação anti-colisão no padrão das rodadas anteriores:
 *      nos radicais com colisão nominal, quem decide segue sendo
 *      o OBJETO — "processo" é também substantivo (jurídico e
 *      processual: "o processo de cadastro de um membro" não tem
 *      objeto de domínio e a guarda abre) e "separ" entra com as
 *      DESINÊNCIAS VERBAIS ENUMERADAS (precedente abr/pass/entr/
 *      precis), porque separ\w* solto casaria "separador" e
 *      "separados" — substantivo de produto da papelaria e
 *      adjetivo, não o verbo de transição ("os pedidos dele
 *      ficam separados" é ressalva de estado na pergunta de
 *      desativar, não acesso). Controles sem objeto de domínio:
 *      "como fecho/finalizo o cadastro de um membro da equipe?"
 *      abre na guarda (sem substantivo de domínio como objeto) e
 *      cai no Gemini por falta de tópico — direção segura.
 *  Nota de integração: TEAM_DATA_ACCESS segue consumido só pela
 *  FAQ (teamHelp); o remainder-check do planner de lista é por
 *  presença de TEAM_DOMAIN_NOUNS/TEAM_ANALYTICAL, intocados — o
 *  controle do planner abaixo prova a rota de lista intacta.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');
const { parseTeamQuery } = require('../../../functions/ai/dynamicTeamQueries');

describe('R13 CAPTURA — ATUALIZAÇÃO coloquial (mud/troc) com objeto de domínio retorna null', () => {
  it('"como convido um membro e mudo os pedidos dele?" (mud)', () => {
    expect(matchTeamHelp('como convido um membro e mudo os pedidos dele?')).toBeNull();
  });
  it('"como desativo um colaborador e mudo os preços dele?" (mud + preços)', () => {
    expect(matchTeamHelp('como desativo um colaborador e mudo os preços dele?')).toBeNull();
  });
  it('"como convido um membro e troco os pedidos dele?" (troc)', () => {
    expect(matchTeamHelp('como convido um membro e troco os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e os pedidos dele eu troco?" (troc topicalizado, forma 2)', () => {
    expect(matchTeamHelp('como convido um membro e os pedidos dele eu troco?')).toBeNull();
  });
});

describe('R13 CAPTURA — TRANSIÇÃO DE STATUS / ciclo de vida (núcleo) com objeto de domínio retorna null', () => {
  it('"como convido um membro e fecho os pedidos dele?" (fech)', () => {
    expect(matchTeamHelp('como convido um membro e fecho os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e finalizo os pedidos dele?" (finaliz)', () => {
    expect(matchTeamHelp('como convido um membro e finalizo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e entrego os pedidos dele?" (entreg como VERBO — hoje só é substantivo de domínio)', () => {
    expect(matchTeamHelp('como convido um membro e entrego os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e entrego o relatório dele?" (entreg + relatório)', () => {
    expect(matchTeamHelp('como convido um membro e entrego o relatório dele?')).toBeNull();
  });
  it('"como convido um membro e aprovo os orçamentos dele?" (aprov + orçamentos)', () => {
    expect(matchTeamHelp('como convido um membro e aprovo os orçamentos dele?')).toBeNull();
  });
  it('"como convido um membro e despacho as encomendas dele?" (despach + encomendas)', () => {
    expect(matchTeamHelp('como convido um membro e despacho as encomendas dele?')).toBeNull();
  });
  it('"como convido um membro e os pedidos dele eu fecho?" (fech topicalizado, forma 2)', () => {
    expect(matchTeamHelp('como convido um membro e os pedidos dele eu fecho?')).toBeNull();
  });
});

describe('R13 CAPTURA — TRANSIÇÃO DE STATUS (campo de apoio) com objeto de domínio retorna null', () => {
  it('"como convido um membro e concluo os pedidos dele?" (conclu)', () => {
    expect(matchTeamHelp('como convido um membro e concluo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e atribuo os pedidos dele?" (atribu)', () => {
    expect(matchTeamHelp('como convido um membro e atribuo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e processo os pedidos dele?" (process)', () => {
    expect(matchTeamHelp('como convido um membro e processo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e separo os pedidos dele?" (separ, desinência verbal enumerada)', () => {
    expect(matchTeamHelp('como convido um membro e separo os pedidos dele?')).toBeNull();
  });
});

describe('R13 CONTROLES — quem separa manual de dados é o objeto, também nos campos novos', () => {
  it('"como mudo as permissões de um colaborador?" segue permissions (controle obrigatório: mud é o molde de mudança do próprio INFORMATIONAL; permissão não é domínio)', () => {
    expect(isTeamInformationalQuestion('como mudo as permissões de um colaborador?')).toBe(true);
    expect(matchTeamHelp('como mudo as permissões de um colaborador?')?.topic).toBe('permissions');
  });
  it('"como fecho o cadastro de um membro da equipe?" — a GUARDA abre (fech sem objeto de domínio: "cadastro" não é substantivo de domínio)', () => {
    expect(isTeamInformationalQuestion('como fecho o cadastro de um membro da equipe?')).toBe(true);
  });
  it('"como finalizo o cadastro de um membro da equipe?" — a GUARDA abre (finaliz sem objeto de domínio)', () => {
    expect(isTeamInformationalQuestion('como finalizo o cadastro de um membro da equipe?')).toBe(true);
  });
  it('"como desativo um colaborador e os pedidos dele ficam separados?" segue deactivate_member ("separados" é adjetivo/estado, não o verbo — desinências enumeradas não casam o particípio)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador e os pedidos dele ficam separados?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador e os pedidos dele ficam separados?')?.topic).toBe('deactivate_member');
  });
  it('"como é o processo de cadastro de um membro da equipe?" — a GUARDA abre ("processo" substantivo sem objeto de domínio: o objeto decide)', () => {
    expect(isTeamInformationalQuestion('como é o processo de cadastro de um membro da equipe?')).toBe(true);
  });
  it('planner de lista intacto: "quem são os colaboradores?" segue team_list (remainder-check não consome TEAM_DATA_ACCESS)', () => {
    expect(parseTeamQuery('quem são os colaboradores?')).toMatchObject({ kind: 'team_list', filter: 'all' });
  });
});
