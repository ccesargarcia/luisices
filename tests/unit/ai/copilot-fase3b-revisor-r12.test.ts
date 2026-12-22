import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, conferência r12 da guarda
 * TEAM_DATA_ACCESS (suíte permanente; NÃO apagar nem enfraquecer
 * testes — novas regressões entram como casos novos).
 *
 * Origem: 12ª reprovação do revisor independente na fase 3B (3 P3,
 * todos de CAPTURA), com a correção da r11 ÍNTEGRA e os controles
 * das 11 rodadas íntegros. Caio decidiu que o ciclo continua até o
 * revisor liberar. Os achados — os campos de ESCRITA sobre dados
 * existentes, o CRUD que faltava (a r10 tinha coberto o CREATE):
 *  (a) EXCLUSÃO (P3): apag/exclu/remov/delet/cancel com objeto de
 *      domínio capturavam — a FAQ respondia a metade de manual
 *      ("como convido um membro...") e descartava o pedido de
 *      exclusão ("...e apago os pedidos dele?"), que nunca chegava
 *      ao Gemini. Inclui a ordem topicalizada ("os pedidos dele eu
 *      apago"), coberta pela forma 2 da estrutura (substantivo
 *      antes do verbo).
 *      INTERAÇÃO CRÍTICA: apag\w* NÃO podia entrar puro — a
 *      ressalva "sem apagar os pedidos dele" é controle estrutural
 *      antigo (suítes estrutura/sondagem-final/vocabulário) e a
 *      própria resposta de desativar a cobre ("pedidos continuam
 *      no sistema"). Quem separa é a ESTRUTURA (afirmação ×
 *      ressalva negada), não só o objeto: a ressalva negada
 *      ("sem <verbo de exclusão> <objeto de domínio>") sai da
 *      sonda de acesso em teamHelp (NEGATED_EXCLUSION_CAVEAT), no
 *      mesmo desenho das retiradas existentes (PERMISSION_OF_
 *      MODULE, STEP_BY_STEP) — e vale para as ressalvas negadas
 *      naturais dos demais verbos do campo ("sem excluir/sem
 *      cancelar/sem remover os pedidos"). A cirurgia se prova no
 *      controle misto: ressalva negada + acesso afirmativo na
 *      mesma frase ("...sem apagar os pedidos dele e vejo os
 *      relatórios dele?") segue null — só a ressalva sai da sonda.
 *  (b) ATUALIZAÇÃO (P3): alter/edit/atualiz/modific/corrig/ajust
 *      com objeto de domínio capturavam ("e altero os pedidos
 *      dele?", "e ajusto os preços dele?"). "Corrigir" entra com
 *      os DOIS radicais da conjugação (corrig/corrij — "corrijo"
 *      troca o g por j e não sai de corrig, precedente inser/
 *      insir; a primeira corrida desta suíte pegou o caso).
 *      Controles no sentido
 *      inverso: o objeto decide — "como altero/edito/atualizo as
 *      permissões de um colaborador?" segue permissions, porque
 *      "permissão" não é substantivo de domínio (e o módulo de
 *      "permissão de <módulo>" já sai da sonda).
 *  (c) ANEL DE ESCRITA (P3): arquiv/duplic/copi/transfer/import
 *      e a evidência secundária confirmada por depuração do
 *      revisor (bloque/salv/grav/mov) com objeto de domínio
 *      capturavam. Delimitação anti-colisão no padrão das rodadas
 *      anteriores: "transferir" entra com os DOIS radicais da
 *      conjugação (transfir e transfer — "transfiro" não sai do
 *      radical transfer, precedente inser/insir e confer/confir);
 *      nos demais, quem decide é o OBJETO — "arquivo" também é
 *      substantivo (o arquivo), "salvo" também é preposição/
 *      saudação, "copia" (cópia) é substantivo, "importante" e
 *      "movimento" casam o radical — nenhum deles bloqueia sem
 *      substantivo de domínio como objeto, e "bloqueio um
 *      colaborador"/"removo o acesso" (os verbos do próprio
 *      tópico de desativar) seguem manual pelo mesmo princípio.
 *  Nota de integração: TEAM_DATA_ACCESS segue consumido só pela
 *  FAQ (teamHelp); o remainder-check do planner de lista é por
 *  presença de TEAM_DOMAIN_NOUNS/TEAM_ANALYTICAL, intocados — o
 *  controle do planner abaixo prova a rota de lista intacta.
 *  Observação registrada na depuração desta rodada (NÃO corrigida
 *  aqui, fora do escopo da guarda): "como removo o acesso de um
 *  colaborador?" abre na guarda mas não casa tópico —
 *  asksDeactivate exige "remov\w* acesso" sem o artigo e a frase
 *  natural tem "removo O acesso". Gap de cobertura de tópico
 *  pré-existente, direção segura (cai no Gemini com a frase
 *  inteira), mesma classe do gap "como mando um convite?" já
 *  registrado nas rodadas anteriores; o controle abaixo trava o
 *  que é desta rodada (a guarda abre) e o estado atual do tópico.
 */

const { matchTeamHelp, isTeamInformationalQuestion } = require('../../../functions/ai/teamHelp');
const { parseTeamQuery } = require('../../../functions/ai/dynamicTeamQueries');

describe('R12 CAPTURA — campo EXCLUSÃO com objeto de domínio retorna null', () => {
  it('"como convido um membro e apago os pedidos dele?" (apag)', () => {
    expect(matchTeamHelp('como convido um membro e apago os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e excluo os pedidos dele?" (exclu)', () => {
    expect(matchTeamHelp('como convido um membro e excluo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e removo os pedidos dele?" (remov)', () => {
    expect(matchTeamHelp('como convido um membro e removo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e deleto os relatórios dele?" (delet + relatórios)', () => {
    expect(matchTeamHelp('como convido um membro e deleto os relatórios dele?')).toBeNull();
  });
  it('"como convido um membro e cancelo os pedidos dele?" (cancel)', () => {
    expect(matchTeamHelp('como convido um membro e cancelo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e os pedidos dele eu apago?" (apag topicalizado, forma 2)', () => {
    expect(matchTeamHelp('como convido um membro e os pedidos dele eu apago?')).toBeNull();
  });
});

describe('R12 CAPTURA — campo ATUALIZAÇÃO com objeto de domínio retorna null', () => {
  it('"como convido um membro e altero os pedidos dele?" (alter)', () => {
    expect(matchTeamHelp('como convido um membro e altero os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e edito os pedidos dele?" (edit)', () => {
    expect(matchTeamHelp('como convido um membro e edito os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e atualizo os clientes dele?" (atualiz + clientes)', () => {
    expect(matchTeamHelp('como convido um membro e atualizo os clientes dele?')).toBeNull();
  });
  it('"como convido um membro e modifico os relatórios dele?" (modific + relatórios)', () => {
    expect(matchTeamHelp('como convido um membro e modifico os relatórios dele?')).toBeNull();
  });
  it('"como convido um membro e corrijo os pedidos dele?" (corrig)', () => {
    expect(matchTeamHelp('como convido um membro e corrijo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e ajusto os preços dele?" (ajust + preços)', () => {
    expect(matchTeamHelp('como convido um membro e ajusto os preços dele?')).toBeNull();
  });
});

describe('R12 CAPTURA — ANEL DE ESCRITA com objeto de domínio retorna null', () => {
  it('"como convido um membro e arquivo os pedidos dele?" (arquiv)', () => {
    expect(matchTeamHelp('como convido um membro e arquivo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e duplico os pedidos dele?" (duplic)', () => {
    expect(matchTeamHelp('como convido um membro e duplico os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e copio os pedidos dele?" (copi)', () => {
    expect(matchTeamHelp('como convido um membro e copio os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e transfiro as entregas dele?" (transfir — radical da 1ª pessoa, não sai de transfer)', () => {
    expect(matchTeamHelp('como convido um membro e transfiro as entregas dele?')).toBeNull();
  });
  it('"como convido um membro e importo os pedidos dele?" (import)', () => {
    expect(matchTeamHelp('como convido um membro e importo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e bloqueio os pedidos dele?" (bloque, evidência secundária)', () => {
    expect(matchTeamHelp('como convido um membro e bloqueio os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e salvo os relatórios dele?" (salv, evidência secundária)', () => {
    expect(matchTeamHelp('como convido um membro e salvo os relatórios dele?')).toBeNull();
  });
  it('"como convido um membro e gravo os pedidos dele?" (grav, evidência secundária)', () => {
    expect(matchTeamHelp('como convido um membro e gravo os pedidos dele?')).toBeNull();
  });
  it('"como convido um membro e movo os pedidos dele?" (mov, evidência secundária)', () => {
    expect(matchTeamHelp('como convido um membro e movo os pedidos dele?')).toBeNull();
  });
});

describe('R12 INTERAÇÃO CRÍTICA — a ressalva negada de exclusão é estrutura, não acesso (segue FAQ)', () => {
  it('"como desativo um colaborador sem apagar os pedidos dele?" segue deactivate_member (controle estrutural antigo: a resposta de desativar cobre a ressalva)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador sem apagar os pedidos dele?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador sem apagar os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('"como desativo um colaborador sem excluir os pedidos dele?" segue deactivate_member (mesmo mecanismo, exclu)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador sem excluir os pedidos dele?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador sem excluir os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('"como desativo um colaborador sem cancelar os pedidos dele?" segue deactivate_member (mesmo mecanismo, cancel)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador sem cancelar os pedidos dele?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador sem cancelar os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('"como desativo um colaborador sem remover os pedidos dele?" segue deactivate_member (mesmo mecanismo, remov)', () => {
    expect(isTeamInformationalQuestion('como desativo um colaborador sem remover os pedidos dele?')).toBe(true);
    expect(matchTeamHelp('como desativo um colaborador sem remover os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('"como desativo um colaborador sem apagar os pedidos dele e vejo os relatórios dele?" segue null (a retirada é cirúrgica: só a ressalva sai da sonda; o acesso afirmativo segue bloqueando)', () => {
    expect(matchTeamHelp('como desativo um colaborador sem apagar os pedidos dele e vejo os relatórios dele?')).toBeNull();
  });
});

describe('R12 CONTROLES — quem separa manual de dados é o objeto, também nos campos novos', () => {
  it('"como altero as permissões de um colaborador?" segue permissions (permissão não é domínio)', () => {
    expect(isTeamInformationalQuestion('como altero as permissões de um colaborador?')).toBe(true);
    expect(matchTeamHelp('como altero as permissões de um colaborador?')?.topic).toBe('permissions');
  });
  it('"como edito as permissões de um colaborador?" segue permissions (edit sem objeto de domínio)', () => {
    expect(isTeamInformationalQuestion('como edito as permissões de um colaborador?')).toBe(true);
    expect(matchTeamHelp('como edito as permissões de um colaborador?')?.topic).toBe('permissions');
  });
  it('"como atualizo as permissões de um colaborador?" segue permissions (atualiz sem objeto de domínio)', () => {
    expect(isTeamInformationalQuestion('como atualizo as permissões de um colaborador?')).toBe(true);
    expect(matchTeamHelp('como atualizo as permissões de um colaborador?')?.topic).toBe('permissions');
  });
  it('"como bloqueio um colaborador?" segue deactivate_member (bloque é o verbo do próprio tópico; sem substantivo de domínio)', () => {
    expect(isTeamInformationalQuestion('como bloqueio um colaborador?')).toBe(true);
    expect(matchTeamHelp('como bloqueio um colaborador?')?.topic).toBe('deactivate_member');
  });
  it('"como removo o acesso de um colaborador?" — a GUARDA abre (remov + acesso, não domínio: a cidadania dupla não bloqueia o caminho de manual)', () => {
    expect(isTeamInformationalQuestion('como removo o acesso de um colaborador?')).toBe(true);
    // O TÓPICO segue null por gap PRÉ-EXISTENTE de asksDeactivate
    // (o matcher exige "remov\w* acesso" sem o artigo, e a frase
    // natural é "removo O acesso") — mesma classe do gap já
    // registrado "como mando um convite?", fora do escopo desta
    // rodada (que é a guarda); registrado no cabeçalho.
    expect(matchTeamHelp('como removo o acesso de um colaborador?')).toBeNull();
  });
  it('planner de lista intacto: "quem são os colaboradores?" segue team_list (remainder-check não consome TEAM_DATA_ACCESS)', () => {
    expect(parseTeamQuery('quem são os colaboradores?')).toMatchObject({ kind: 'team_list', filter: 'all' });
  });
});
