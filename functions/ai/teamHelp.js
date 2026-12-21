/**
 * FAQ determinística de equipe, usuários e permissões para o Copiloto
 * (fase 3B dinâmica).
 *
 * Fluxo validado no código da UI (develop): a página **Usuários** tem a
 * lista de colaboradores (com alternância ativo/inativo e edição de
 * perfil/permissões) e a aba **Enviar Convite** ("Convidar Novo Membro
 * para a Equipe", convite por e-mail ou WhatsApp, convidado define a
 * própria senha). As permissões são por módulo (Visualizar, Criar,
 * Editar, Excluir) e mudanças valem na hora. Os mesmos passos estão na
 * Central de Ajuda (seção "Equipe, Usuários & Permissões").
 *
 * Só pergunta informativa inequívoca de manual responde aqui. Dado de
 * pessoa concreta (quem é, e-mail de alguém, status de um convite),
 * ação (convide/desative alguém) e intenção mista retornam null.
 *
 * Origem: a fila de revisão da Fase C NÃO promoveu tema novo de ajuda
 * (o único gap de ajuda, Alexa, foi descartado na triagem de
 * 2026-12-19); estes tópicos vêm da Central de Ajuda e da UI real, no
 * mesmo padrão das FAQs da Alexa e da lojinha.
 */

const { normalizeMessage } = require('./deterministicRoutes');
// Vocabulário de domínio compartilhado com o planner de equipe
// (dynamicTeamQueries): as guardas das duas rotas leem as MESMAS
// listas (teamVocabulary) — termo novo entra uma vez só, lá.
const { TEAM_ANALYTICAL, TEAM_DATA_ACCESS, DOMAIN_NOUN_PATTERN, DATA_EXCLUSION_VERB_PATTERN, INVITE_NOUN_VERB_PATTERN, INVITE_VERBAL_VERB_PATTERN, INVITE_ALL_VERB_PATTERN } = require('./teamVocabulary');

const TEAM_HELP_VERSION = 'v1';

// ATENÇÃO ao radical de permissão: a mensagem chega normalizada SEM
// acentos, então "permissão"/"permissões" viram "permissao"/
// "permissoes" e o radical correto é permiss\w* — permisso\w* NÃO
// casa "permissao" (foi o achado P3 do revisor interno, fase 3B: o
// tópico permissions nunca casava no singular). Pelo mesmo motivo o
// contexto de convite tem os DOIS radicais, convit\w* e convid\w*:
// a grafia exata "convite" não casava o plural "convites" e a
// pergunta legítima "como envio os convites por e-mail?" morria no
// contexto, antes de qualquer guarda (conferência r6 do revisor
// interno, fase 3B) — e convit\w* sozinho perderia "convidar",
// que era o único contexto de "como faço para convidar alguém?".
const TEAM_CONTEXT = /\b(equipe|colaborador\w*|funcionari\w*|usuario\w*|membro\w*|permiss\w*|convit\w*|convid\w*|acesso)\b/;
const INFORMATIONAL = /^(como|onde|qual|quais|o que|me explica|explica|explique)\b|\b(como faco|como funciona|onde (?:eu )?(?:altero|mudo|configuro|convido|desativo|vejo)|como (?:convido|adiciono|coloco|cadastro|crio|altero|mudo|desativo|reativo|vejo|funciona))\b/;
// Intenção mista com outro domínio não é FAQ de equipe. A guarda é
// por ESTRUTURA DE INTENÇÃO, não por presença de substantivo:
//  - a camada analítica/remuneração/custo vem do vocabulário
//    COMPARTILHADO com o planner (TEAM_ANALYTICAL, teamVocabulary) —
//    com UMA exceção idiomática abaixo;
//  - substantivo de domínio (TEAM_DOMAIN_NOUNS, a matriz real de
//    módulos) só bloqueia quando é OBJETO DE ACESSO A DADOS — verbo
//    de leitura/exibição em família de radicais (vejo, verifico,
//    visualizo, olho, confiro, puxo, trago, baixo, reviso, procuro,
//    pesquiso, filtro, leio, envio, encaminho, examino...) antes do
//    substantivo, sem janela de distância, OU o substantivo
//    topicalizado antes do verbo, OU desejo/necessidade (quero/
//    preciso em qualquer tempo, e "gostaria de") com o substantivo
//    como objeto, OU o substantivo topicalizado com locução de
//    localização ("onde fica/está") (TEAM_DATA_ACCESS,
//    teamVocabulary).
//    Presença sozinha NÃO bloqueia: "permissão de pedidos" é o objeto
//    do tópico permissions e "sem apagar os pedidos dele" é a
//    ressalva que a própria resposta de desativar cobre — bloquear
//    por presença era bloqueio excessivo, e alargar a lista para
//    fechar a captura piorava o bloqueio (achados do revisor interno,
//    fase 3B, em série: a lista sozinha puxava para lados opostos; a
//    correção é a estrutura verbo+objeto, com a lista completa como
//    apoio, não como fundamento).
//  - esta lista local guarda só o que é próprio da FAQ: verbos de
//    listagem/quantificação soltos, que indicam pedido de dados, não
//    pergunta de manual.
const MIXED_OPERATIONAL = /\b(mostre|mostra|liste|lista|listar|quanto falta|quem (?:e|sao|esta|trabalha))\b/;
// Exceção idiomática da camada analítica: "qual a melhor forma/jeito
// de...?" é a forma natural de pedir o passo a passo de manual —
// melhor|pior SÓ é analítico fora desse molde ("quem é o melhor?"
// segue no Gemini, via TEAM_ANALYTICAL no planner e aqui). A sonda
// analítica apaga o molde antes de testar a lista compartilhada.
const MANUAL_IDIOM = /\b(?:melhor|pior)\s+(?:forma|jeito|maneira)\s+de\b/g;
// "Permissão de <módulo>" é intenção ÚNICA de manual (é o objeto do
// tópico permissions, listado ou não na matriz): antes da sonda de
// acesso a dados, o módulo nomeado como objeto de "permissão de/da/
// do" sai da frase — sem isso, "como vejo a permissão de pedidos?"
// pareceria acesso a dados de pedidos.
const PERMISSION_OF_MODULE = /\bpermiss\w*\s+(?:de|da|do|das|dos)\s+\S+/g;
// O MEIO de envio do próprio convite NÃO é acesso à Central de
// E-mails nem ao Atendimento: "mando o convite por e-mail" e "mando
// o convite pelo WhatsApp" citam o meio que a própria resposta do
// tópico invite_member anuncia (convite por e-mail ou WhatsApp).
// Sem tirar essa construção da sonda, o radical de envio (mand\w*,
// envi\w*) colide com o substantivo de domínio do MEIO e a pergunta
// de manual morre na guarda (regressão achada pelo revisor interno
// na sondagem final da fase 3B). A retirada é cirúrgica — verbo de
// envio colado em "convite" e o meio logo depois: "mando os pedidos
// por e-mail" NÃO casa (o objeto é "pedidos", não "convite") e
// segue bloqueado como acesso a dados. A conferência r6 do revisor
// interno alargou a retirada em dois pontos que matavam manual
// legítimo na guarda (direção segura — caíam no Gemini): o meio por
// "através do/de" e o PLURAL "os convites". O alargamento NÃO
// esconde acesso real: "mando o convite E OS PEDIDOS por e-mail"
// continua fora da retirada (depois de "convite" vem "e", não o
// meio) e "envio o convite COM os relatórios" também ("com" não é
// preposição de meio da retirada) — os dois seguem null pelo verbo
// de acesso sobre o substantivo de domínio. A conferência r7 do
// revisor interno estendeu a imunidade ao verbo fac\w*: "como faço
// um convite por e-mail?" morria na guarda porque fac\w* é verbo
// de acesso e "e-mail" é substantivo de domínio — a retirada segue
// cirúrgica (verbo colado em "convite" + meio logo depois), então
// "faço um levantamento dos pedidos" e "faço os pedidos por
// e-mail" NÃO casam (o objeto não é "convite") e seguem bloqueados.
// A conferência r8 do revisor interno alinhou a família de verbos
// desta retirada à fonte única do vocabulário compartilhado
// (INVITE_SEND_VERB_PATTERN): a lista local (mand/envi/fac) não
// conhecia encaminh — e "como encaminho um convite pelo
// whatsapp?" morria NA GUARDA, porque encaminh\w* é verbo de
// acesso e o meio é substantivo de domínio. A retirada passou a
// ser família compartilhada de envio + fac\w* (criação, que também
// cola no convite com meio), mantida a cirurgia: "encaminho os
// pedidos por e-mail" e "disparo um convite e os relatórios por
// e-mail" NÃO casam (o objeto colado no verbo não é só o convite)
// e seguem bloqueados como acesso a dados. A conferência r9 do
// revisor interno achou a metade que continuou local: a família
// de CRIAÇÃO inteira vivia só no matcher (INVITE_NOUN_VERB), e
// ger\w*/emit\w*/solicit\w* — verbos de criação E de acesso —
// com o meio matavam a pergunta na guarda ("como gero um
// convite por e-mail para um membro?", "como emito um convite
// por e-mail?", "como solicito um convite pelo whatsapp para a
// equipe?"), embora sem o meio o matcher respondesse. A retirada
// agora lê a UNIÃO compartilhada envio + criação
// (INVITE_NOUN_VERB_PATTERN, teamVocabulary) — a MESMA lista do
// matcher substantivo abaixo —, então a imunidade do meio vale
// para todo verbo que o matcher aceita, e as duas famílias são
// fonte única para os dois consumidores. A conferência r10 do
// revisor interno somou a preposição de meio "no" (em+o) a esta
// retirada E à âncora de meio do matcher abaixo: "mandar NO
// WhatsApp" é a preposição de meio dominante no registro
// coloquial de chat e tinha ficado fora das duas listas —
// "como mando um convite no whatsapp?" morria na guarda
// (mand\w* + whatsapp, substantivo de domínio), embora o
// matcher casasse pela âncora de equipe se a guarda abrisse.
// A cirurgia segue a mesma: "mando os pedidos no whatsapp"
// NÃO casa (o objeto não é "convite") e segue bloqueado.
// A conferência r11 estendeu a imunidade ao terceiro matcher:
// o caminho VERBAL do invite (asksInvite) tem a própria
// família (convid/adicion/coloc/cham), e adicion\w*/coloc\w*
// viraram cidadãos duplos da guarda nesta rodada — sem a
// contrapartida, "como adiciono/coloco um convite por e-mail
// para um membro?", que responde invite_member pelo caminho
// verbal, REGREDIRIA para null (verbo de acesso novo + meio,
// substantivo de domínio). A retirada agora lê a UNIÃO GERAL
// compartilhada (INVITE_ALL_VERB_PATTERN = envio + criação +
// verbal, teamVocabulary): a imunidade do meio vale para TODO
// verbo que qualquer matcher do invite aceita. A cirurgia
// segue a mesma: "adiciono o convite E OS PEDIDOS por
// e-mail" NÃO casa (depois de "convite" vem "e", não o meio)
// e segue bloqueado pelo verbo novo sobre o substantivo de
// domínio. A conferência r14 do revisor interno estendeu a
// imunidade à forma com o prefixo re- dos verbos de envio: a
// classe morfológica re- entrou na guarda (teamVocabulary) e,
// sem a contrapartida aqui, "como reenvio um convite por
// e-mail para um membro da equipe?" passaria a morrer na
// guarda (re+envi + o substantivo de domínio do meio) — a
// retirada aceita o mesmo prefixo opcional à frente da união.
const INVITE_SEND_MEDIUM = new RegExp(`\\b(?:re)?(?:${INVITE_ALL_VERB_PATTERN})\\s+(?:os\\s+|o\\s+|um\\s+|uns\\s+)?convites?\\s+(?:por|pelo|pela|no|via|atraves(?:\\s+(?:do|da|de|dos|das))?)\\s+(?:e ?mails?|whatsapp)\\b`, 'g');
// A locução "passo a passo" NÃO é o verbo pass\w*: em "como
// desativo um colaborador passo a passo e o que acontece com os
// pedidos dele?", o pedido é o passo a passo de manual — e a
// ressalva sobre os pedidos é a que a própria resposta de desativar
// cobre, mesma classe de "sem apagar os pedidos dele". O radical
// pass* casava a primeira palavra da locução como verbo de acesso
// sobre "pedidos" e a pergunta morria na guarda (achado do revisor
// interno, sondagem final da fase 3B). A locução sai da sonda de
// acesso, como o molde de "permissão de <módulo>" acima.
const STEP_BY_STEP = /\bpasso a passo\b/g;
// A construção NOMINAL "processo de <domínio>" NÃO é o verbo
// process\w*: em "como desativo um colaborador do processo de
// produção?" e "...que trabalha no processo de produção?",
// "processo" é SUBSTANTIVO (o fluxo/etapa de trabalho da área)
// e a pergunta é intenção única de manual — mas process\w*
// entrou na guarda como verbo de transição de status na
// conferência r13 e casava o substantivo, com "produção"
// (substantivo de domínio) logo depois como falso objeto: a
// pergunta morria na guarda (regressão da r13 achada pela
// conferência r14 do revisor interno, direção segura — caía no
// Gemini). A construção nominal sai da sonda de acesso, no
// mesmo desenho das retiradas acima. A cirurgia se mantém nos
// dois sentidos: o VERBO com objeto direto não tem "de" e não
// dispara a retirada ("como convido um membro e processo os
// pedidos dele?" segue bloqueado, controle da r13); "processo
// de cadastro" nem entra aqui ("cadastro" não é substantivo de
// domínio — "como é o processo de cadastro de um membro?" abre
// na guarda como sempre abriu, controle da r13); e acesso
// afirmativo na mesma frase segue na sonda ("...do processo
// de produção e vejo os pedidos dele?" — só a construção
// nominal sai; "vejo os pedidos" continua bloqueando). A
// substituição é pelo substantivo neutro "fluxo" (fora de
// todas as listas), não por "processo": manter o substantivo
// deixaria o radical casando com um segundo domínio encadeado
// ("processo de produção dos pedidos" viraria falso verbo +
// objeto).
const PROCESS_OF_DOMAIN = new RegExp(`\\bprocessos?\\s+(?:de|da|do|das|dos)\\s+(?:${DOMAIN_NOUN_PATTERN})\\b`, 'g');
// A RESSALVA NEGADA de exclusão NÃO é acesso a dados: "como
// desativo um colaborador sem apagar os pedidos dele?" é
// intenção única de manual — a ressalva é exatamente o que a
// própria resposta de desativar cobre ("Desativar não apaga o
// histórico: pedidos e registros continuam no sistema"). A
// conferência r12 do revisor interno trouxe o campo de
// EXCLUSÃO (apag/exclu/remov/delet/cancel) para a guarda
// (DATA_EXCLUSION_VERB_PATTERN, teamVocabulary) — sem esta
// retirada, o controle estrutural antigo da ressalva
// REGREDIRIA: apag\w* + "pedidos" leria acesso onde há
// ressalva. Quem separa é a ESTRUTURA (afirmação × ressalva
// negada), não só o objeto: a construção "sem <verbo de
// exclusão> <objeto de domínio>" sai da sonda antes do teste,
// no mesmo desenho das retiradas acima — e vale para as
// ressalvas negadas naturais dos demais verbos do campo
// ("sem excluir/sem cancelar/sem remover os pedidos"). A
// cirurgia se mantém: a retirada cobre só a construção
// negada colada (sem + verbo + objeto), então a exclusão
// AFIRMATIVA segue bloqueando ("e apago os pedidos dele?",
// "os pedidos dele eu apago") e ressalva + acesso afirmativo
// na mesma frase também ("sem apagar os pedidos dele e vejo
// os relatórios dele" — só a ressalva sai; "vejo os
// relatórios" continua na sonda e bloqueia). A família de
// verbos e a matriz de substantivos são as COMPARTILHADAS do
// vocabulário — lista local aqui divergiria da guarda, que é
// o mecanismo dos achados das conferências r8/r9/r11. A
// conferência r14 do revisor interno somou o prefixo re- à
// construção: a classe morfológica re- entrou na guarda e,
// sem a contrapartida, a ressalva com re- ("sem reapagar os
// pedidos dele") passaria a ler acesso onde há ressalva —
// regressão do controle estrutural desta retirada pela
// correção vizinha; o prefixo opcional à frente da família
// compartilhada mantém afirmação × ressalva como o critério.
const NEGATED_EXCLUSION_CAVEAT = new RegExp(`\\bsem\\s+(?:re)?(?:${DATA_EXCLUSION_VERB_PATTERN})\\s+(?:todos\\s+|todas\\s+)?(?:os\\s+|as\\s+|o\\s+|a\\s+|um\\s+|uma\\s+)?(?:${DOMAIN_NOUN_PATTERN})\\b(?:\\s+(?:dele|dela|deles|delas))?`, 'g');
// Verbo de envio/criação + substantivo do convite, para o matcher
// substantivo de matchTeamHelp (asksInviteNoun): a UNIÃO das duas
// famílias COMPARTILHADAS do vocabulário (INVITE_NOUN_VERB_
// PATTERN = envio + criação, teamVocabulary) — a mesma lista da
// retirada de meio acima. Vive em nível de módulo porque é
// montado por interpolação da família compartilhada — lista
// local nova aqui foi o mecanismo dos achados das conferências
// r8 (matcher atrás do vocabulário no envio) e r9 (criação local
// divergindo da retirada de meio).
const INVITE_NOUN_VERB = new RegExp(`\\b(?:${INVITE_NOUN_VERB_PATTERN})\\b[^.]*\\bconvit\\w*\\b`);
// Caminho VERBAL do tópico invite (asksInvite em matchTeamHelp):
// verbo de convidar/adicionar/colocar/chamar + âncora de equipe,
// nas duas ordens, mais o atalho "como cadastro/crio <conta de
// equipe>". A família de verbos é a COMPARTILHADA
// (INVITE_VERBAL_VERB_PATTERN, teamVocabulary) — a conferência
// r11 do revisor interno achou esta lista local atrás do
// vocabulário de novo: adicion\w*/coloc\w* viraram cidadãos
// duplos da guarda sem que a retirada de meio os conhecesse.
// Vive em nível de módulo, montado por interpolação da família
// compartilhada, como INVITE_NOUN_VERB acima.
const INVITE_VERBAL = new RegExp(
  `\\b(?:${INVITE_VERBAL_VERB_PATTERN})\\b[^.]*\\b(equipe|colaborador\\w*|membro\\w*|usuario\\w*|funcionari\\w*|pessoa|alguem)\\b`
  + `|\\b(equipe|colaborador\\w*|membro\\w*|usuario\\w*|funcionari\\w*|pessoa)\\b[^.]*\\b(?:${INVITE_VERBAL_VERB_PATTERN})\\b`
  + `|\\bcomo (cadastr\\w*|cri\\w*)\\b[^.]*\\b(usuario\\w*|colaborador\\w*|membro\\w*|conta)\\b`,
);
// Exclusões PRÓPRIAS da FAQ (não são vocabulário de domínio): status
// de convite concreto, contato de pessoa nomeada e sintoma de erro —
// nada disso é pergunta de manual, mesmo com enquadramento
// informacional. A exclusão de convite mira o CONCRETO: status
// ("status do convite", "convite foi aceito") e pessoa nomeada na
// contração ("convite da Maria", "convite do João"). O genérico
// "convite para um (novo) membro" NÃO é exclusão — é o objeto do
// próprio tópico invite_member; a forma com "para" saiu da lista
// na conferência r7 do revisor interno porque matava a pergunta de
// manual ("como solicito/emito/faço um convite para um membro?")
// na guarda. O caso nomeado com "para" ("convite para a Maria")
// segue fora da FAQ pelo TÓPICO, não pela guarda: sem âncora de
// equipe nem meio, o substantivo não casa invite_member, e com
// status volta a cair em "status do convite"/"aceitou" aqui. Salário/remuneração em qualquer forma (ganha,
// recebe, pagam, salário...), desempenho e faturamento NÃO ficam
// mais aqui: são a camada analítica compartilhada (TEAM_ANALYTICAL).
// A distinção entre COMANDO e PERGUNTA de manual é o enquadramento
// informacional (INFORMATIONAL, exigido acima), NÃO a forma verbal:
// excluir por "convida /desativa /remove " com espaço capturava junto
// a pergunta natural na 3ª pessoa ("como convida um membro para a
// equipe?", "como desativa um colaborador?"), enquanto o comando
// direto ("desativa o Marcos pra mim") já retorna null por não ter
// enquadramento informacional (achado P3 do revisor interno, fase 3B).
const EXCLUDED = /\b(status do convite|convite (?:foi|da|do)|aceitou|expirou|erro|falha|falhou|nao funciona|nao funcionou|nao consigo|problema|e-?mail d[oa]|telefone d[oa])\b/;

function isTeamInformationalQuestion(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 160) return false;
  if (!TEAM_CONTEXT.test(normalized) || !INFORMATIONAL.test(normalized)) return false;
  if (EXCLUDED.test(normalized) || MIXED_OPERATIONAL.test(normalized)) return false;
  // Camada analítica compartilhada, com o molde idiomático de manual
  // apagado da sonda ("melhor forma de" não é comparação).
  const analyticalProbe = normalized.replace(MANUAL_IDIOM, 'forma de');
  if (TEAM_ANALYTICAL.test(analyticalProbe)) return false;
  // Domínio: só bloqueia como objeto de acesso a dados, com o módulo
  // de "permissão de <módulo>", o meio de envio do próprio convite,
  // a locução "passo a passo", a construção nominal "processo de
  // <domínio>" e a ressalva negada de exclusão fora da sonda
  // (intenções de manual).
  const accessProbe = normalized
    .replace(PERMISSION_OF_MODULE, 'permissao')
    .replace(INVITE_SEND_MEDIUM, 'convite')
    .replace(STEP_BY_STEP, 'detalhadamente')
    .replace(PROCESS_OF_DOMAIN, 'fluxo')
    .replace(NEGATED_EXCLUSION_CAVEAT, 'ressalva');
  if (TEAM_DATA_ACCESS.test(accessProbe)) return false;
  return true;
}

function inviteAnswer() {
  return [
    '**Convidar um novo membro para a equipe**',
    '1. Abra a página **Usuários** no menu.',
    '2. Na aba **Enviar Convite**, informe o e-mail do novo membro e envie: o convite chega por **e-mail ou WhatsApp** e a pessoa cadastra a própria senha com segurança.',
    '3. Se preferir cadastro direto, use a aba de usuários (**Convidar / Criar**) para criar o acesso na hora.',
    '4. Depois que a pessoa entrar, ajuste as **permissões** dela na lista de usuários, se precisar.',
  ].join('\n');
}

function permissionsAnswer() {
  return [
    '**Permissões e níveis de acesso**',
    '• **Administrador**: acesso total, incluindo configurações e finanças.',
    '• **Funcionário**: foco no próprio trabalho — enxerga no Início e na Agenda os pedidos atribuídos a ele ou criados por ele.',
    '• **Usuário padrão**: acesso conforme as permissões liberadas.',
    'Para ajustar alguém: abra **Usuários**, edite o perfil do colaborador e defina, **módulo a módulo**, o que ele pode **Visualizar, Criar, Editar ou Excluir** (Pedidos, Clientes, Produtos, Orçamentos, Relatórios, Lojinha e mais).',
    'As mudanças valem **na hora**, sem a pessoa precisar sair e entrar de novo.',
  ].join('\n');
}

function deactivateAnswer() {
  return [
    '**Desativar (ou reativar) um colaborador**',
    '1. Abra a página **Usuários**.',
    '2. Na lista, use o controle de status do colaborador para **desativar** — o acesso dele é interrompido na hora.',
    '3. Para devolver o acesso, use o mesmo controle para **reativar**.',
    'Desativar não apaga o histórico: pedidos e registros feitos pela pessoa continuam no sistema.',
  ].join('\n');
}

function matchTeamHelp(message = '') {
  const normalized = normalizeMessage(message);
  if (!isTeamInformationalQuestion(message)) return null;

  const asksInvite = INVITE_VERBAL.test(normalized);
  // Forma SUBSTANTIVA do convite (conferência r7 do revisor
  // interno): asksInvite só conhecia o verbo convid\w*, e o
  // substantivo "convite/convites" (convit\w*) como objeto de
  // verbo de envio/criação não casava tópico nenhum — a pergunta
  // de manual morria com a guarda aberta ("como envio um convite
  // por e-mail para um membro da equipe?", "como mando os
  // convites através do whatsapp para a equipe?", "como faço para
  // mandar um convite a um membro?"). O substantivo sozinho NÃO
  // basta: exige o verbo de envio/criação E (âncora de equipe OU
  // o meio do próprio convite) depois dele. Sem âncora nem meio,
  // "como mando um convite?" segue sem tópico — gap registrado na
  // sondagem final do revisor, não bloqueio de guarda — e o caso
  // nomeado ("convite para a Maria") também não casa: nome de
  // pessoa não é âncora de equipe nem meio. As famílias de
  // ENVIO e de CRIAÇÃO são as compartilhadas (INVITE_SEND_VERB_
  // PATTERN + INVITE_CREATE_VERB_PATTERN = INVITE_NOUN_VERB_
  // PATTERN, teamVocabulary — a mesma união da retirada de
  // meio): a conferência r8 achou a lista local deste matcher
  // atrás do vocabulário no envio (sem encaminh\w*, que lá já
  // era envio, e sem dispar\w*) e a conferência r9 achou a
  // criação (fac\w*, cri\w*, ger\w*, emit\w*, solicit\w*,
  // prepar\w*) ainda local aqui e fora da retirada — ger/emit/
  // solicit com o meio morriam na guarda; desde a r9 as duas
  // famílias são fonte única nos dois consumidores.
  const asksInviteNoun = INVITE_NOUN_VERB.test(normalized)
    && (/\bconvit\w*\b[^.]*\b(equipe|colaborador\w*|membro\w*|usuario\w*|funcionari\w*|pessoa|alguem)\b/.test(normalized)
      || /\bconvit\w*\b[^.]*\b(?:por|pelo|pela|no|via|atraves(?:\s+(?:do|da|de|dos|das))?)\s+(?:e ?mails?|whatsapp)\b/.test(normalized));
  const asksPermissions = /\b(permiss\w*|niveis? de acesso|nivel de acesso)\b|\bquem pode (ver|acessar|mexer)\b|\bo que (?:um |o |a )?(funcionari\w*|colaborador\w*|usuario\w*) pode\b/.test(normalized);
  // "tiro o acesso" (1ª pessoa) é a mesma intenção de "tirar o
  // acesso": o radical tir\w*/retir\w* cobre as duas (achado P3 do
  // revisor interno, fase 3B).
  const asksDeactivate = /\b(desativ\w*|reativ\w*|inativ\w*|bloque\w*|remov\w* acesso|(?:tir|retir)\w* o acesso)\b/.test(normalized);

  if (asksInvite || asksInviteNoun) return { topic: 'invite_member', version: TEAM_HELP_VERSION, reply: inviteAnswer() };
  if (asksPermissions) return { topic: 'permissions', version: TEAM_HELP_VERSION, reply: permissionsAnswer() };
  if (asksDeactivate) return { topic: 'deactivate_member', version: TEAM_HELP_VERSION, reply: deactivateAnswer() };
  return null;
}

module.exports = { matchTeamHelp, isTeamInformationalQuestion, TEAM_HELP_VERSION };
