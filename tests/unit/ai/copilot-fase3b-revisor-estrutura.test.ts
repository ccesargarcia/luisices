import { describe, expect, it } from 'vitest';

/**
 * REGRESSÕES DA REVISÃO INTERNA — fase 3B, guarda da FAQ por
 * ESTRUTURA DE INTENÇÃO: famílias de verbos, desejo e ordem do
 * objeto (suíte permanente; NÃO apagar nem enfraquecer testes —
 * novas regressões entram como casos novos).
 *
 * Origem: 4ª reprovação do revisor independente na fase 3B (P2). A
 * direção de BLOQUEIO da correção estrutural anterior foi sustentada
 * integralmente (exceções de manual nos dois sentidos; analítica
 * íntegra — controles no fim desta suíte), mas a direção de CAPTURA
 * tinha trocado a dependência de completude da lista de
 * SUBSTANTIVOS para a lista de VERBOS e para a janela de distância
 * de 5 palavras: verbos correntes de acesso fora da lista
 * (verifico, visualizo — o próprio verbo da matriz de permissões da
 * UI —, olho, confiro, checo, acompanho, apresenta, e as formas
 * puxo, trago/traz, baixo, exporto, imprimo, mando, passo, entro,
 * pego) escapavam, e a FAQ respondia só a metade de manual,
 * descartando o pedido de dados. Mesma classe do P2 original da 3B.
 * Escapavam também o composto de desejo sem verbo de acesso
 * ("quero/preciso os pedidos dele"), o objeto a mais de 5 palavras
 * do verbo, o objeto topicalizado antes do verbo — e "painel", nome
 * exibido do módulo Início, faltava na matriz de substantivos.
 *
 * Correção (teamVocabulary, TEAM_DATA_ACCESS): três formas sobre a
 * frase normalizada inteira — (1) verbo de acesso em FAMÍLIA DE
 * RADICAIS antes do substantivo de domínio, SEM janela de distância
 * (sem janela é seguro porque o objeto do próprio tópico da FAQ é
 * substantivo de equipe/permissão, nunca de domínio); (2)
 * substantivo topicalizado antes do verbo; (3) verbo de
 * desejo/necessidade (quero/preciso) com o substantivo como objeto.
 * Radicais com colisão de adjetivo/preposição têm as desinências
 * verbais enumeradas (abr* sem "aberto", pass* sem "passado", entr*
 * sem "entre"/"entrada", precis* sem "precisão") e conferir entra
 * nos dois radicais (confer e confir — "confiro" tem troca de
 * vogal). "painel" entrou na matriz de substantivos de domínio.
 */

const { matchTeamHelp } = require('../../../functions/ai/teamHelp');

describe('REVISOR 3B estrutura: CAPTURA — verbo de acesso fora da lista (esperado null)', () => {
  it('verifico os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e verifico os pedidos dele?')).toBeNull();
  });
  it('visualizo os pedidos (verbo da própria UI de permissões)', () => {
    expect(matchTeamHelp('como convido um membro e visualizo os pedidos dele?')).toBeNull();
  });
  it('olho / confiro / checo / acompanho / apresenta os pedidos', () => {
    expect(matchTeamHelp('como convido um membro e olho os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e confiro os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e checo os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e acompanho os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e apresenta os pedidos dele?')).toBeNull();
  });
  it('verifico o estoque (o furo é do verbo, não do substantivo)', () => {
    expect(matchTeamHelp('como convido um membro e verifico o estoque da loja?')).toBeNull();
  });
});

describe('REVISOR 3B estrutura: CAPTURA — pedido de dados sem verbo de acesso (esperado null)', () => {
  it('quero / preciso dos pedidos', () => {
    expect(matchTeamHelp('como convido um membro e quero os pedidos dele?')).toBeNull();
    expect(matchTeamHelp('como convido um membro e preciso dos pedidos dele?')).toBeNull();
  });
});

describe('REVISOR 3B estrutura: CAPTURA — janela de distância e ordem (esperado null)', () => {
  it('verbo listado com objeto a mais de 5 palavras', () => {
    expect(matchTeamHelp('como convido um membro e vejo depois que ele entrar todos os pedidos dele?')).toBeNull();
  });
  it('objeto topicalizado antes do verbo', () => {
    expect(matchTeamHelp('como convido um membro e os pedidos dele, onde vejo?')).toBeNull();
  });
});

describe('REVISOR 3B estrutura: CAPTURA — substantivo da matriz fora da lista (esperado null)', () => {
  it('"painel" é o nome exibido do módulo Início na matriz de permissões', () => {
    expect(matchTeamHelp('como convido um membro e vejo o painel?')).toBeNull();
  });
});

describe('REVISOR 3B estrutura: CONTROLES — bloqueio limpo e guardas íntegras', () => {
  it('manual legítimo com verbo de acesso inocente responde', () => {
    expect(matchTeamHelp('como faço para ver as permissões da equipe?')?.topic).toBe('permissions');
    expect(matchTeamHelp('como faço para visualizar as permissões da equipe?')?.topic).toBe('permissions');
    expect(matchTeamHelp('como desativo um colaborador sem apagar os pedidos dele?')?.topic).toBe('deactivate_member');
  });
  it('exceção "permissão de <módulo>" NÃO cega a guarda para composto real', () => {
    expect(matchTeamHelp('como altero a permissão de pedidos e vejo os clientes?')).toBeNull();
  });
  it('molde "melhor forma de" NÃO esconde analítico real', () => {
    expect(matchTeamHelp('qual a melhor forma de ver quanto ele ganha?')).toBeNull();
    expect(matchTeamHelp('qual a melhor forma de saber quanto custa um funcionário?')).toBeNull();
  });
});
