/**
 * Vocabulário de domínio COMPARTILHADO das rotas de equipe do Copiloto
 * (fase 3B): o planner de lista (`dynamicTeamQueries`) e a FAQ de
 * manual (`teamHelp`) importam DAQUI as camadas de guarda contra
 * intenção mista/analítica. Termo novo de domínio entra UMA vez, neste
 * arquivo, e passa a valer para as duas rotas — lista duplicada em
 * cada módulo dessincroniza: a FAQ nasceu com vocabulário parcial e
 * capturava metade de pedidos compostos ("como convido um membro e
 * vejo os pedidos dele?") que o planner já recusava (achados P2 do
 * revisor interno, fase 3B, em série — a correção estrutural é esta).
 *
 * As frases chegam normalizadas (`normalizeMessage`: minúsculas e SEM
 * acentos), então todos os radicais abaixo são grafados sem acento.
 */

// Camada analítica/pessoal — é o GEMINI_ONLY do planner de equipe:
// análise, comparação, desempenho individual e REMUNERAÇÃO/CUSTO em
// qualquer forma (salário, ganha/ganham/ganhar, recebe/recebem,
// paga/pagam/pagamento, remuneração e o CUSTO da pessoa: "quanto ele
// custa?", "quanto custa um funcionário?" — cust\w* entrou pelo
// achado P3 do revisor interno, fase 3B: era a forma natural de
// perguntar custo de pessoal e não estava em nenhuma lista). Nada
// disso é lista de cadastro nem pergunta de manual: segue no Gemini
// com a frase inteira.
const TEAM_ANALYTICAL = /\b(risco|prioriz\w*|recomend\w*|analis\w*|compar\w*|por ?que|tendencia|diagnostico|desempenho|performance|faturamento|vendeu|vendas|produziu|ranking|melhor|pior|mais produtiv\w*|quem mais|quem menos|salario|ganh\w*|receb\w*|paga\w*|remuner\w*|cust\w*)\b/;

// Camada de domínio — substantivos dos OUTROS domínios do sistema,
// espelhando a matriz real de módulos da página de Usuários
// (PERMISSION_CATEGORIES em src/app/pages/Users.tsx) e as áreas
// operacionais citadas nas perguntas:
//   Pedidos · Pedidos Arquivados · Precificação/modelos & insumos ·
//   Produtos Internos (catálogo) · Galeria de Artes & Fotos ·
//   Clientes · Orçamentos · Atendimento (WhatsApp) · Frete &
//   Etiquetas (SuperFrete) · Permutas & Parcerias · Produtos da
//   Vitrine · Central de E-mails · Relatórios · Configurações ·
//   Início — mais as áreas operacionais sem módulo próprio na matriz
//   (produção, compras, entregas, estoque, agenda, fornecedores...).
// No planner, esta camada é a forma enumerável do remainder-check
// (sobra não representável na frase = consulta nova, não lista da
// equipe). Na FAQ, ela NÃO bloqueia por mera presença: substantivo de
// domínio só barra a FAQ quando é OBJETO DE ACESSO A DADOS
// (TEAM_DATA_ACCESS abaixo) — "permissão de pedidos" e "sem apagar os
// pedidos dele" são intenção única de manual, não segundo pedido
// (estrutura de intenção do revisor interno, fase 3B: alargar a lista
// sem a estrutura fechava captura à custa de bloqueio excessivo, e os
// dois erros puxavam para lados opostos).
const DOMAIN_NOUN_PATTERN = [
  'pedid\\w*', // Pedidos (+ Pedidos & Configuração da Loja)
  'arquivad\\w*', // Pedidos Arquivados
  'precific\\w*', // Precificação, Custos & Insumos
  'model\\w*', // modelos (ações de Precificação: "Insumos & Modelos")
  'insum\\w*', // insumos
  'produt\\w*', // Produtos Internos / Produtos da Vitrine
  'produc\\w*', // produção (área operacional)
  'compr\\w*', // compras (área operacional)
  'catalog\\w*', // catálogo (Produtos Internos)
  'galeria', // Galeria de Artes & Fotos
  'fot\\w*', // fotos (Galeria)
  'client\\w*', // Clientes
  'orcament\\w*', // Orçamentos
  'atendiment\\w*', // Atendimento (WhatsApp)
  'whatsapp', // Atendimento (WhatsApp)
  'fret\\w*', // Frete & Etiquetas (SuperFrete)
  'superfrete', // Frete & Etiquetas (SuperFrete)
  'etiquet\\w*', // etiquetas (SuperFrete)
  'permut\\w*', // Permutas & Parcerias
  'parceri\\w*', // Permutas & Parcerias
  'vitrine', // Produtos da Vitrine
  'lojinha', // lojinha (vitrine da loja)
  'e ?mails?', // Central de E-mails (normalizeMessage troca o hífen por espaço: "e mails")
  'relatori\\w*', // Relatórios Gerenciais
  'extrat\\w*', // extratos (Relatórios/financeiro — objeto da colocação de extração "tiro um extrato", como relatório)
  'levantament\\w*', // levantamentos (objeto da colocação "faço um levantamento dos pedidos", conferência r6 do revisor interno)
  'configurac\\w*', // Configurações Gerais
  'inicio', // Início (Painel Principal)
  'painel', // Painel — nome EXIBIDO do módulo Início na matriz de permissões (entrou pelo achado do revisor interno, fase 3B: "vejo o painel" escapava por o substantivo não estar na matriz)
  'entreg\\w*', // entregas (operação de Pedidos)
  'financeir\\w*', // financeiro
  'vendas?', // vendas
  'estoque', // estoque
  'precos?', // preços
  'agenda', // agenda
  'resumo', // resumo
  'fornecedor\\w*', // fornecedores
  'materiais', // materiais
  'encomend\\w*', // encomendas
  'atrasad\\w*', // atrasados
].join('|');
const TEAM_DOMAIN_NOUNS = new RegExp(`\\b(?:${DOMAIN_NOUN_PATTERN})\\b`);

// Intenção de ACESSO A DADOS sobre outro domínio. É ESTA estrutura —
// e não a mera presença do substantivo — que marca a segunda metade
// de um pedido composto na FAQ: "como convido um membro E VEJO OS
// PEDIDOS dele?" tem acesso+dado; "como desativo um colaborador sem
// apagar os pedidos dele?" não tem verbo de acesso sobre "pedidos" e
// é intenção única de manual.
//
// A estrutura tem QUATRO formas, todas sobre a frase normalizada
// inteira (normalizeMessage remove a pontuação, então "mesma
// oração" = mesma mensagem — não há fronteira de oração para
// ancorar):
//  1. verbo de acesso ANTES do substantivo, SEM janela de distância:
//     "vejo depois que ele entrar todos os pedidos dele" é o mesmo
//     acesso com o objeto longe — a janela curta de palavras era um
//     segundo ponto de completude (achado do revisor interno, fase
//     3B). Sem janela é seguro porque o OBJETO é substantivo de
//     domínio: o objeto do próprio tópico da FAQ é substantivo de
//     equipe/permissão ("visualizar as permissões da equipe" segue
//     manual), nunca de domínio;
//  2. substantivo TOPICALIZADO antes do verbo: "e os pedidos dele,
//     onde vejo?" — a ordem invertida é a mesma intenção;
//  3. verbo de DESEJO/NECESSIDADE (quero/preciso) com substantivo de
//     domínio como objeto: "e quero os pedidos dele?" pede os dados
//     sem verbo de acesso.
//  4. substantivo TOPICALIZADO + locução de LOCALIZAÇÃO ("onde
//     fica/está"): "e o resumo do dia, onde fica?", "e as entregas
//     dele, onde estão?" — pergunta de tela/dado sobre o módulo,
//     não de manual, mesmo sem verbo de acesso nem de desejo
//     (achado do revisor interno, fase 3B, sondagem final). A
//     locução NÃO é a grafia exata: a conferência r6 achou as
//     variantes faladas "onde é que ficam?", "aonde ficam?" (aonde
//     contém onde, mas \bonde não casa dentro da palavra), "onde
//     que ficam?", "onde se encontram?" (verbo encontr\w* e
//     partículas e/que/se entre onde e o verbo) e a ORDEM INVERTIDA
//     "os pedidos dele ficam onde?" — a forma 4 tem as duas ordens,
//     com as partículas enumeradas. A conferência r7 completou a
//     forma com a ORDEM DIRETA (locução ANTES do substantivo: "e
//     onde fica o resumo do dia?", "aonde fica a agenda?"), que as
//     duas ordens topicalizadas não cobriam, com os coloquiais
//     centrais da locução: "tá" (grafado "ta" sem acento — "onde
//     tá o resumo?", "o resumo, onde tá?") no rol de verbos de
//     localização e "cadê" ("cade" sem acento) como marcador de
//     localização por si só, nas duas ordens ("cadê os pedidos
//     dele?", "os pedidos dele, cadê?") — "cade" com fronteira de
//     palavra não colide com "cadeira" nem com outro vocábulo da
//     superfície. A conferência r8 completou os TEMPOS da
//     locução: o rol só tinha o presente de ficar/estar
//     (fica|ficam|esta|estao) e nenhum tempo de ser/ir, e os
//     pretéritos dos mesmos verbos centrais escapavam nas duas
//     ordens ("onde ficou/estava/era o relatório?", "onde foram
//     os pedidos?", "o relatório ficou onde?") — assimetria
//     interna objetiva, porque encontr\w* já era radical (cobre
//     encontrei/encontrava). O rol agora cobre os tempos
//     correntes de ficar/estar/ser/ir: ficar com desinências
//     enumeradas, estar como esta\w* (presente, imperfeito e
//     futuro saem do radical) + esteve/estiveram enumerados —
//     radical est\w* solto casaria "estoque", substantivo da
//     matriz — e ser/ir com era/foi/foram/sera. "Convite foi
//     aceito" NÃO vira localização por causa do "foi": a forma 4
//     exige substantivo de domínio + onde, e o status de convite
//     segue null pelo EXCLUDED de teamHelp, testado ANTES da
//     sonda de acesso.
//
// Os verbos são FAMÍLIAS DE RADICAIS, não palavras soltas: a lista
// curta original (vejo/mostra/lista/gera/consulta...) deixava de fora
// verbos correntes de leitura — verifico, visualizo (o próprio verbo
// da matriz de permissões da UI), olho, confiro (conferir tem dois
// radicais: confer*/confir*), checo, acompanho, apresenta — e formas
// usuais de pedir dados (puxo, trago/traz, baixo, exporto, imprimo,
// mando, passo, entro, pego): a dependência
// de completude tinha só trocado de lista, de substantivos para
// verbos (achado P2 do revisor interno, fase 3B). A sondagem final
// do revisor achou a segunda leva de sinônimos centrais fora das
// famílias — reviso, procuro, pesquiso, filtro, leio, envio
// (sinônimo direto de mando, que já estava), encaminho, examino —
// e eles entraram pelo mesmo motivo: família incompleta é a mesma
// dependência de completude disfarçada. Radicais com
// colisão de adjetivo/preposição têm as desinências verbais
// enumeradas: abr* sem "aberto" (estado), pass* sem "passado"
// (tempo), entr* sem "entre" (preposição) nem "entrada" (substantivo)
// e precis* é o radical COMPLETO do desejo (inclusive o imperfeito
// "precisava", que a enumeração de desinências deixava de fora),
// com lookahead que exclui só "precisao" (precisão, substantivo);
// a forma educada de desejo "gostaria de" também é desejo (forma 3).
// A conferência r6 do revisor interno achou a terceira leva: as
// COLOCAÇÕES DE EXTRAÇÃO/EMISSÃO "tiro um relatório/extrato"
// (tir\w*) e "emito os relatórios" (emit\w*) — o radical tir\w*
// colide com a colocação de manual "tiro o acesso" da FAQ de
// desativar, e quem decide é o OBJETO: "acesso" não é substantivo
// de domínio, então a estrutura verbo+objeto não dispara para o
// manual e dispara para relatório/extrato/pedidos — e a segunda
// leva de PEDIDO/DESEJO: levant\w* ("levanto os pedidos", e
// "levantamento" entrou na matriz de substantivos para a colocação
// com fac\w*, "faço um levantamento"), solicit\w*, o desejo
// necessit\w* (a família de desejo era o objeto da correção e
// "necessito" tinha ficado de fora) e "peço" — este com as
// desinências ENUMERADAS pec(?:o|am), porque pec\w* colide com o
// substantivo "peça(s)" da papelaria, que não é verbo de desejo.
// A conferência r7 achou a quarta leva, menor: a família de
// extração/transferência ganhou anex\w* ("anexo os pedidos no
// e-mail") e repass\w* ("repassa os pedidos pra mim" — repass\w*
// é radical próprio: o \b de pass(?:...) não casa dentro de
// "repassa") e a família de desejo ganhou desej\w*, a forma
// formal ("desejo os relatórios") que tinha ficado fora.
// A conferência r8 achou dispar\w* fora de TODAS as famílias:
// "disparo os relatórios" não era acesso a dados e "disparo um
// convite" não era envio de convite, embora disparar seja o verbo
// corrente de envio em massa dos dois objetos. Ele entrou na
// família de acesso abaixo e na família de ENVIO DO CONVITE
// (INVITE_SEND_VERB_PATTERN, fonte única consumida por teamHelp)
// — como mand/envi/encaminh/repass, que já viviam nos dois lados
// e quem separa manual de dados é o objeto + a retirada do meio.
// A conferência r10 achou o campo de CRIAÇÃO/REGISTRO de dados
// fora da guarda: a família modelava acesso como leitura/
// extração/envio, e compostos com verbo de criação sobre objeto
// de domínio capturavam ("e crio os pedidos dele?", "e preparo
// os relatórios dele?", "e lanço/registro/cadastro/monto os
// pedidos/relatórios dele?"). Núcleo principiável: dos 6 verbos
// da família de CRIAÇÃO DO CONVITE (INVITE_CREATE_VERB_PATTERN),
// 4 (fac/ger/emit/solicit) já eram cidadãos duplos desta família
// — só cri\w* e prepar\w* não eram, e eram exatamente os que
// capturavam; entraram eles e o campo vizinho corrente de
// criação/registro de dados (lanc\w* — "lanço" normaliza para
// "lanco" —, registr\w*, cadastr\w*, mont\w*). Quem separa
// manual de dados segue sendo o OBJETO, como em tir\w*:
// "cadastro um membro" não tem substantivo de domínio e segue
// manual (é o caminho verbal do tópico invite); "cadastro os
// pedidos" tem e bloqueia. A cidadania dupla de cri/prepar não
// quebra o convite com meio ("como crio um convite por
// e-mail?"): a retirada INVITE_SEND_MEDIUM já lia a união com
// os dois desde a r9 e tira a construção da sonda antes do
// teste. TEAM_DATA_ACCESS é consumido só pela FAQ (teamHelp);
// o remainder-check do planner de lista é por presença de
// TEAM_DOMAIN_NOUNS/TEAM_ANALYTICAL, intocados aqui.
// A conferência r11 achou o campo espelhado no outro matcher
// do invite: os verbos VERBAIS que asksInvite aceita
// (convid/adicion/coloc/cham) também não eram cidadãos duplos
// — adicion\w* e coloc\w* com objeto de domínio capturavam
// ("e adiciono/coloco os pedidos dele?"), e a evidência
// secundária do mesmo campo incluía inclu\w*/inser\w*
// ("incluo/insiro os pedidos dele"). Os quatro entraram
// abaixo — "inserir" com os DOIS radicais da conjugação
// (inser\w*/insir\w*: "insiro" não sai de inser\w*, mesmo
// precedente de confer\w*/confir\w* acima); quem separa
// manual de dados segue sendo o OBJETO
// ("adiciono um membro" não tem substantivo de domínio e segue
// manual; "adiciono os pedidos" tem e bloqueia). cham\w* NÃO
// entrou — decisão registrada do revisor: "chamar os
// clientes" é ação de CONTATO, fora do modelo de acesso a
// dados desta guarda. A cidadania dupla de adicion/coloc
// exigiu a contrapartida na imunidade do meio: sem ela,
// "como adiciono/coloco um convite por e-mail para um
// membro?" REGREDIRIA de invite_member para null — a retirada
// INVITE_SEND_MEDIUM passou a ler a união com a família
// VERBAL também (INVITE_ALL_VERB_PATTERN, abaixo).
// A conferência r12 achou os campos de ESCRITA sobre dados
// existentes — o CRUD que faltava (a r10 cobriu o CREATE):
// EXCLUSÃO (apag/exclu/remov/delet/cancel), ATUALIZAÇÃO
// (alter/edit/atualiz/modific/corrig/ajust — "corrigir" com
// os dois radicais da conjugação, corrig/corrij: "corrijo"
// troca o g por j, precedente inser/insir) e o ANEL DE
// ESCRITA (arquiv/duplic/copi/transfer/import e a evidência
// secundária bloque/salv/grav/mov), todos com objeto de
// domínio capturando ("e apago/altero/arquivo os pedidos
// dele?", "e ajusto os preços dele?", "e transfiro as
// entregas dele?") — inclusive a ordem topicalizada da
// exclusão ("os pedidos dele eu apago"), que a forma 2 da
// estrutura cobre com o verbo na família. "Transferir" entra
// com os DOIS radicais da conjugação (transfir/transfer:
// "transfiro" não sai de transfer, precedente inser/insir e
// confer/confir). Nos radicais com colisão nominal, quem
// decide segue sendo o OBJETO: "arquivo" também é
// substantivo, "salvo" também é preposição/saudação, "copia"
// (cópia) é substantivo, "importante"/"movimento" casam o
// radical — nenhum bloqueia sem substantivo de domínio como
// objeto; e bloque/remov são também os verbos do próprio
// tópico de desativar ("bloqueio um colaborador", "removo o
// acesso"), que seguem manual pelo mesmo princípio.
// INTERAÇÃO CRÍTICA da exclusão: apag NÃO entra puro no
// comportamento — a ressalva "sem apagar os pedidos dele" é
// controle estrutural antigo e a própria resposta de
// desativar a cobre ("pedidos continuam no sistema"). Quem
// separa é a ESTRUTURA (afirmação × ressalva negada): a
// ressalva negada com verbo de exclusão sai da sonda em
// teamHelp (NEGATED_EXCLUSION_CAVEAT, montada sobre
// DATA_EXCLUSION_VERB_PATTERN + DOMAIN_NOUN_PATTERN daqui),
// no desenho das retiradas existentes — por isso o campo de
// exclusão é família NOMEADA abaixo, e não radicais soltos
// na lista: a retirada precisa citar exatamente os mesmos
// verbos. A cirurgia se mantém: ressalva negada + acesso
// afirmativo na mesma frase ("sem apagar os pedidos dele e
// vejo os relatórios dele") segue bloqueado pelo acesso.
// A conferência r13 achou dois campos vizinhos da escrita:
// (a) a ATUALIZAÇÃO COLOQUIAL — mud\w*/troc\w* fora do campo
// de atualização da r12 ("e mudo/troco os pedidos dele?",
// "e mudo os preços dele?" capturavam). Assimetria interna
// objetiva: o próprio teamHelp usa "como mudo"/"onde eu
// mudo" como molde de mudança no enquadramento INFORMATIONAL
// — o verbo coloquial de mudança era molde de manual de um
// lado e invisível à guarda do outro. Quem separa segue
// sendo o OBJETO: "como mudo as permissões de um
// colaborador?" segue permissions ("permissões" não é
// substantivo de domínio, e o módulo de "permissão de
// <módulo>" sai da sonda antes do teste). (b) a TRANSIÇÃO
// DE STATUS / CICLO DE VIDA do pedido — núcleo fech/finaliz/
// entreg/aprov/despach e campo de apoio conclu/atribu/
// process/separ com objeto de domínio capturavam ("e
// fecho/finalizo/entrego/aprovo/despacho/concluo/atribuo/
// processo/separo os pedidos/relatórios/orçamentos/
// encomendas dele?"). entreg\w* só existia como
// SUBSTANTIVO de domínio ("entregas") — como VERBO de
// transição ("entrego os pedidos") não era acesso em
// nenhuma forma da estrutura; entra nos dois papéis e quem
// decide segue sendo a posição/objeto na estrutura, como
// nos demais cidadãos duplos. Nas colisões nominais do
// campo, o OBJETO decide: "processo" é também substantivo
// (jurídico/processual — "o processo de cadastro de um
// membro" não tem objeto de domínio e a guarda abre) e
// separ entra com as DESINÊNCIAS VERBAIS ENUMERADAS
// (precedente abr/pass/entr/precis), porque separ\w* solto
// casaria "separador" (substantivo de produto da
// papelaria) e "separados" (adjetivo/estado — "os pedidos
// dele ficam separados" é ressalva de estado na pergunta de
// desativar, não acesso). Sem objeto de domínio, os verbos
// do campo não bloqueiam ("como fecho/finalizo o cadastro
// de um membro da equipe?" abre na guarda e cai no Gemini
// por falta de tópico — direção segura).
// A conferência r14 achou dois pontos: (a) a CLASSE
// MORFOLÓGICA DO PREFIXO re- — a âncora \b fazia as formas com
// re- escaparem dos verbos já cobertos ("e reenvio os e-mails
// dele?", "e reimprimo as etiquetas dele?", "e reemito o
// relatório dele?", "e refaço/reabro/reprocesso os pedidos
// dele?"); o precedente era só pontual (repass\w*, r7). A
// classe virou prefixo opcional sobre a alternância inteira
// (DATA_ACCESS_VERB_PATTERN_RE, abaixo, com o lookahead que
// exclui o adjetivo "relevante" de re+levant). Na mesma
// rodada entraram os verbos centrais liber\w* ("libero os
// pedidos dele" — transição canônica de ciclo de vida, campo
// vizinho ao da r13) e rastre\w* ("rastreio os pedidos dele" —
// leitura/acompanhamento canônico de Frete & Etiquetas) e a
// evidência secundária com o critério de objeto: localiz\w*,
// encontr\w* como TRANSITIVO fora da locução ("encontro os
// pedidos" — na forma 4 ele só era verbo de localização),
// agend\w*, monitor\w*, ach\w* ("acho os pedidos") e valid
// com as DESINÊNCIAS VERBAIS ENUMERADAS (precedente separ/
// abr/pass), porque "válido(s)" é também adjetivo e o plural
// adjetival "válidos" ("os pedidos dele estão válidos",
// ressalva de estado) não pode virar acesso — as desinências
// excluem os finais os/as. Sem objeto de domínio, os verbos
// novos não bloqueiam ("como libero o acesso de um
// colaborador?" abre na guarda: "acesso" não é substantivo de
// domínio). (b) a REGRESSÃO da própria r13 no sentido inverso
// fica registrada aqui porque o mecanismo é este radical:
// process\w* (verbo) casa o SUBSTANTIVO em "processo de
// produção" — a correção é a retirada da construção nominal
// em teamHelp (PROCESS_OF_DOMAIN), mantidos o bloqueio do
// verbo com objeto direto ("processo os pedidos dele") e a
// abertura de "o processo de cadastro de um membro".
const DATA_EXCLUSION_VERB_PATTERN = 'apag\\w*|exclu\\w*|remov\\w*|delet\\w*|cancel\\w*';
const DATA_ACCESS_VERB_PATTERN = [
  'vej\\w*', 'ver', 'mostr\\w*', 'list\\w*', 'ger\\w*', 'consult\\w*',
  'acess\\w*', 'exib\\w*', 'busc\\w*',
  'verific\\w*', 'visualiz\\w*', 'olh\\w*', 'confer\\w*', 'confir\\w*', 'chec\\w*',
  'acompanh\\w*', 'apresent\\w*',
  'pux\\w*', 'trag\\w*', 'traz', 'baix\\w*', 'export\\w*', 'imprim\\w*',
  'mand\\w*', 'peg\\w*',
  'revis\\w*', 'procur\\w*', 'pesquis\\w*', 'filtr\\w*', 'lei\\w*',
  'envi\\w*', 'encaminh\\w*', 'dispar\\w*', 'examin\\w*',
  'anex\\w*', 'repass\\w*',
  'tir\\w*', 'emit\\w*', 'levant\\w*', 'solicit\\w*', 'fac\\w*',
  'cri\\w*', 'prepar\\w*', 'lanc\\w*', 'registr\\w*', 'cadastr\\w*', 'mont\\w*',
  'adicion\\w*', 'coloc\\w*', 'inclu\\w*', 'inser\\w*', 'insir\\w*',
  DATA_EXCLUSION_VERB_PATTERN,
  'alter\\w*', 'edit\\w*', 'atualiz\\w*', 'modific\\w*', 'corrig\\w*', 'corrij\\w*', 'ajust\\w*',
  'mud\\w*', 'troc\\w*',
  'arquiv\\w*', 'duplic\\w*', 'copi\\w*', 'transfer\\w*', 'transfir\\w*', 'import\\w*',
  'bloque\\w*', 'salv\\w*', 'grav\\w*', 'mov\\w*',
  'fech\\w*', 'finaliz\\w*', 'entreg\\w*', 'aprov\\w*', 'despach\\w*',
  'conclu\\w*', 'atribu\\w*', 'process\\w*',
  'liber\\w*', 'rastre\\w*',
  'localiz\\w*', 'encontr\\w*', 'agend\\w*', 'monitor\\w*', 'ach\\w*',
  'valid(?:o|a|e|am|ou|ar|ando|aram|asse|ei|em|es)',
  'separ(?:o|a|e|am|ou|ar|ando|aram|asse|ei|em|es)',
  'abr(?:ir|indo|iu|i|e|es|em|o)',
  'pass(?:o|a|e|am|ou|ar|ando|aram|asse|ei)',
  'entr(?:o|a|am|ou|ar|ando|aram|asse|ei)',
].join('|');
const DATA_DESIRE_VERB_PATTERN = 'quer\\w*|precis(?!ao\\b)\\w*|gostaria|necessit\\w*|desej\\w*|pec(?:o|am)';
// Classe morfológica do PREFIXO re- sobre as famílias de acesso
// (conferência r14 do revisor interno): a âncora \b da estrutura
// fazia TODA forma com re- escapar do verbo já coberto —
// "reenvio/reimprimo/reemito/refaço/reabro/reprocesso os
// pedidos/e-mails/etiquetas/relatórios dele" capturavam, e o
// único precedente era pontual (repass\w* como radical próprio,
// r7). A classe é tratada de forma principiável: prefixo re-
// OPCIONAL à frente da alternância inteira das famílias — "re"
// solto não é verbo (o prefixo exige um radical verbal depois
// dele) e cada forma com re- herda a delimitação do radical
// (desinências enumeradas continuam enumeradas sob o prefixo:
// "reabro" casa, "reabertura" não). Única colisão nominal da
// classe: "relevante" — re+levant\w* casaria o ADJETIVO
// ("colaborador relevante"), que não é o verbo re-levantar; o
// lookahead (?!levante) exclui exatamente essa palavra (e o
// plural "relevantes"), sem tocar as formas verbais
// ("relevanto" não começa com "levante"). As contrapartidas da
// classe nas retiradas de teamHelp (ressalva negada de exclusão
// e meio do próprio convite) aceitam o mesmo prefixo — sem elas,
// a classe REGREDIRIA controles das r10/r12 ("sem reapagar os
// pedidos dele", "reenvio um convite por e-mail").
const DATA_ACCESS_VERB_PATTERN_RE = `(?:re(?!levante))?(?:${DATA_ACCESS_VERB_PATTERN})`;
const LOCATION_VERB_PATTERN = 'fic(?:a|am|ou|aram|ava|avam|ando|ara|arao)|esta\\w*|esteve|estiveram|era|eram|foi|foram|sera|serao|vai|vao|encontr\\w*|ta';
const TEAM_DATA_ACCESS = new RegExp(
  `\\b(?:${DATA_ACCESS_VERB_PATTERN_RE})\\b[\\s\\S]*?\\b(?:${DOMAIN_NOUN_PATTERN})\\b`
  + `|\\b(?:${DOMAIN_NOUN_PATTERN})\\b[\\s\\S]*?\\b(?:${DATA_ACCESS_VERB_PATTERN_RE})\\b`
  + `|\\b(?:${DATA_DESIRE_VERB_PATTERN})\\b[\\s\\S]*?\\b(?:${DOMAIN_NOUN_PATTERN})\\b`
  + `|\\b(?:${DOMAIN_NOUN_PATTERN})\\b[\\s\\S]*?\\b(?:aonde|onde)\\b(?:\\s+(?:e|que|se))*\\s+(?:${LOCATION_VERB_PATTERN})\\b`
  + `|\\b(?:${DOMAIN_NOUN_PATTERN})\\b[\\s\\S]*?\\b(?:${LOCATION_VERB_PATTERN})\\b[\\s\\S]*?\\b(?:aonde|onde)\\b`
  + `|\\b(?:aonde|onde)\\b(?:\\s+(?:e|que|se))*\\s+(?:${LOCATION_VERB_PATTERN})\\b[\\s\\S]*?\\b(?:${DOMAIN_NOUN_PATTERN})\\b`
  + `|\\bcade\\b[\\s\\S]*?\\b(?:${DOMAIN_NOUN_PATTERN})\\b`
  + `|\\b(?:${DOMAIN_NOUN_PATTERN})\\b[\\s\\S]*?\\bcade\\b`,
);

// Família de verbos de ENVIO DO CONVITE — fonte ÚNICA, consumida
// por teamHelp em DOIS lugares que precisam concordar sempre: o
// matcher substantivo do tópico invite (asksInviteNoun) e a
// retirada do meio de envio da sonda de acesso (INVITE_SEND_
// MEDIUM). A conferência r8 do revisor interno achou os dois
// atrás, cada um com sua lista local: o matcher não conhecia
// encaminh\w* (que já era verbo de envio/acesso NESTE módulo) nem
// dispar\w*, e a retirada de meio não conhecia encaminh —
// "como encaminho um convite pelo whatsapp?" morria na guarda
// (encaminh + whatsapp, substantivo de domínio) E no tópico.
// Lista nova de envio entra AQUI e passa a valer nos dois
// lugares ao mesmo tempo.
// Os verbos de CRIAÇÃO do convite (faço/crio/gero/emito/
// solicito/preparo) NÃO são envio, mas são a outra metade dos
// verbos que o matcher substantivo aceita — e a conferência r9
// do revisor interno achou a divergência seguinte exatamente
// aí: a família de criação vivia LOCAL no matcher (teamHelp),
// fora da fonte única, e a retirada de meio não a conhecia.
// ger\w*, emit\w* e solicit\w* são também verbos de ACESSO A
// DADOS, então "como gero/emito/solicito um convite por
// e-mail/pelo whatsapp?" morria NA GUARDA (verbo de acesso +
// substantivo de domínio do meio), embora o matcher aceitasse
// os mesmos verbos sem o meio. A imunidade do meio tem que
// valer para TODO verbo do convite substantivo — envio +
// criação —, então a criação virou família compartilhada
// também, e os dois consumidores de teamHelp (matcher e
// retirada) leem a UNIÃO das duas daqui: nenhuma das famílias
// diverge de novo em nenhum dos lugares. Mantida a cirurgia
// da retirada (verbo colado em "convite" + meio logo depois):
// "gero o convite e os relatórios por e-mail" e "gero os
// relatórios" seguem acesso a dados, porque o objeto colado
// no verbo não é só o convite.
// A conferência r11 completou o princípio no terceiro
// matcher: o invite tem também o caminho VERBAL (asksInvite,
// em teamHelp), cuja família (convid/adicion/coloc/cham)
// vivia local naquele matcher — fora da fonte única e fora
// da retirada de meio. adicion\w*/coloc\w* viraram cidadãos
// duplos da guarda nesta rodada (ver DATA_ACCESS_VERB_
// PATTERN), então sem a contrapartida a pergunta verbal com
// meio ("como adiciono/coloco um convite por e-mail para um
// membro?") morreria na guarda — a mesma regressão das
// r7/r8/r9, na família vizinha. A família verbal virou
// compartilhada também, e a retirada de meio lê a UNIÃO
// GERAL (INVITE_ALL_VERB_PATTERN = substantivo + verbal):
// imunidade do meio = TODO verbo que qualquer matcher do
// invite aceita. O matcher substantivo segue lendo só
// INVITE_NOUN_VERB_PATTERN (o substantivo "convite" como
// objeto é dele); o verbal lê INVITE_VERBAL_VERB_PATTERN.
const INVITE_SEND_VERB_PATTERN = 'mand\\w*|envi\\w*|encaminh\\w*|dispar\\w*|repass\\w*';
const INVITE_CREATE_VERB_PATTERN = 'fac\\w*|cri\\w*|ger\\w*|emit\\w*|solicit\\w*|prepar\\w*';
const INVITE_NOUN_VERB_PATTERN = `${INVITE_SEND_VERB_PATTERN}|${INVITE_CREATE_VERB_PATTERN}`;
const INVITE_VERBAL_VERB_PATTERN = 'convid\\w*|adicion\\w*|coloc\\w*|cham\\w*';
const INVITE_ALL_VERB_PATTERN = `${INVITE_NOUN_VERB_PATTERN}|${INVITE_VERBAL_VERB_PATTERN}`;

module.exports = { TEAM_ANALYTICAL, TEAM_DOMAIN_NOUNS, TEAM_DATA_ACCESS, DOMAIN_NOUN_PATTERN, DATA_EXCLUSION_VERB_PATTERN, INVITE_SEND_VERB_PATTERN, INVITE_CREATE_VERB_PATTERN, INVITE_NOUN_VERB_PATTERN, INVITE_VERBAL_VERB_PATTERN, INVITE_ALL_VERB_PATTERN };
