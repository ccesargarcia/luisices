/**
 * Parser/planner dinâmico de consultas de pedidos (fase 1 dinâmica).
 *
 * Não é lista de frases decoradas: extrai intenção e parâmetros (status,
 * pagamento, janela de entrega, ordenação, limite) de variações naturais e
 * monta o plano para os executores existentes. Ambiguidade resolvível vira
 * pergunta de esclarecimento; intenção mista, escrita, análise ou filtro
 * fora do escopo retorna null e segue no fluxo Gemini.
 */

const { normalizeMessage } = require('./deterministicRoutes');

const STATUS_FILTERS = [
  { key: 'overdue', label: 'atrasados', pattern: /\batrasad[oa]s?\b|\bem atraso\b|\bvencid[oa]s?\b/ },
  { key: 'in-progress', label: 'em produção', pattern: /\bem producao\b|\bproduzindo\b|\bem andamento\b/ },
  { key: 'pending', label: 'pendentes', pattern: /\bpendentes?\b|\baguardando producao\b|\bna fila\b/ },
  { key: 'completed', label: 'concluídos', pattern: /\bconcluid[oa]s?\b|\bentregues\b|\bfinalizad[oa]s?\b/ },
  { key: 'cancelled', label: 'cancelados', pattern: /\bcancelad[oa]s?\b/ },
];

const PAYMENT_FILTERS = [
  { key: 'partial', label: 'pagamento parcial', pattern: /\bpagamento parcial\b|\bparcialmente pagos?\b|\bpagos? parcialmente\b|\bparciais\b/ },
  { key: 'pending', label: 'sem sinal/sem pagamento', pattern: /\bsem sinal\b|\bsem pagamento\b|\bnao pagos?\b|\baguardando (?:sinal|pagamento)\b|\bsem entrada\b|\bpendentes? de pagamento\b|\bpagamento pendente\b/ },
  { key: 'paid', label: 'pagos/quitados', pattern: /\bquitad[oa]s?\b|\btotalmente pagos?\b|\bpagos?\b/ },
];

// Palavras-dia do dayOffset, compartilhadas entre a extração (em
// parseOrderQuery) e a contabilidade da gramática (passo 3, E5).
const TODAY_PATTERN = /\bhoje\b/;
const TOMORROW_PATTERN = /\bamanha\b/;

// Análise, criação de texto, escrita e risco/prioridade são do Gemini:
// o banco calcula, mas a interpretação não é uma lista simples.
const GEMINI_ONLY = /\b(risco|prioriz\w*|recomend\w*|analis\w*|compar\w*|por ?que|tendencia|diagnostico|cria|criar|crie|cadastrar|registra|registrar|envia|enviar|manda|mandar|cobranca|cobrar|mensagem|whatsapp|orcamento|preco|quanto cobrar)\b/;
// Verbos de mutação nunca viram lista: "cancele os pedidos em produção"
// precisa da confirmação do fluxo normal, não de uma lista silenciosa.
// Intenção operacional mista não é representável por uma lista só:
// "pedidos em produção e resumo do financeiro" segue no Gemini.
const MIXED_OPERATIONAL = /\b(financeiro|resumo do dia|agenda|clientes|estoque|galeria|whatsapp|e-?mails?|orcamentos?|e tambem|alem disso)\b/;
const MUTATION = /\b(cancele|cancelar|exclua|excluir|apague|apagar|remova|remover|arquive|arquivar|conclua|finalize|marque|mude|mudar|altere|alterar|atualize|atualizar|edite|editar|delete|deletar)\b/;
// Filtros que esta fase não executa: deixar o Gemini tentar com as
// ferramentas dele em vez de fingir uma lista filtrada.
const UNSUPPORTED_FILTER = /\b(equipe|atribuid\w*|responsavel|sem responsavel|tema|cor|cliente|clientes)\b/;

// Padrões de extração compartilhados com a contabilidade da gramática
// (mais abaixo): extração e apagamento de span usam OS MESMOS objetos
// regex, expostos como constantes nomeadas — se um padrão mudar, o
// apagamento muda junto, sem cópia literal para derivar.
const LIMIT_PATTERNS = [
  /\b(?:top|primeir[oa]s?|mostra(?:r)?|lista(?:r)?|limite de|so|apenas)\s+(\d{1,3})\b/,
  /\b(\d{1,3})\s+(?:pedidos|entregas|encomendas)\b/,
];

function matchLimit(normalized) {
  for (const pattern of LIMIT_PATTERNS) {
    const match = normalized.match(pattern);
    if (match) return match;
  }
  return null;
}

function limitFromMatch(match) {
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 1) return null;
  return Math.min(value, 50);
}

function extractLimit(normalized) {
  return limitFromMatch(matchLimit(normalized));
}

// Regras de ordenação, na ordem de precedência da extração. O padrão da
// regra de prazo/data carrega a extensão de span da E9 —
// `data(?: de entrega)?` e `prazo(?: de entrega)?`: a extensão só
// alonga o match[0] (o sufixo é opcional, então o conjunto de frases
// que casa é idêntico) e a semântica da extração fica intocada; quem
// ganha é a contabilidade, que apaga "ordenados por data de entrega"
// inteiro em vez de deixar "de entrega" sobrando.
const SORT_RULES = [
  { pattern: /\bmaior(?:es)? saldo\b|\bmais devem\b|\bdevendo mais\b|\bsaldo (?:maior|decrescente)\b/, sortBy: 'remainingAmount', sortDirection: 'desc', label: 'maior saldo primeiro' },
  { pattern: /\bmenor(?:es)? saldo\b|\bsaldo (?:menor|crescente)\b/, sortBy: 'remainingAmount', sortDirection: 'asc', label: 'menor saldo primeiro' },
  { pattern: /\bmaior(?:es)? valor\b|\bmais caros?\b|\bvalor (?:maior|decrescente)\b/, sortBy: 'totalPrice', sortDirection: 'desc', label: 'maior valor primeiro' },
  { pattern: /\bprazo(?: de entrega)?\b|\bentrega mais (?:perto|proxima)\b|\bmais urgentes?\b|\borden\w* por (?:prazo(?: de entrega)?|entrega|data(?: de entrega)?)\b/, sortBy: 'deliveryDate', sortDirection: 'asc', label: 'prazo de entrega mais próximo primeiro' },
  { pattern: /\borden\w* por saldo\b/, sortBy: 'remainingAmount', sortDirection: 'desc', label: 'maior saldo primeiro' },
];

function matchSort(normalized) {
  for (const rule of SORT_RULES) {
    const match = normalized.match(rule.pattern);
    if (match) return { rule, match };
  }
  return null;
}

function extractSort(normalized) {
  const found = matchSort(normalized);
  if (!found) return null;
  const { sortBy, sortDirection, label } = found.rule;
  return { sortBy, sortDirection, label };
}

function daysUntilNextMonday() {
  // Dia da semana no fuso do negócio, sem depender do relógio do servidor.
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', weekday: 'short',
  }).format(new Date());
  const index = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[weekday] ?? 1;
  const offset = (8 - index) % 7;
  return offset === 0 ? 7 : offset;
}

// Padrões da janela de entrega, compartilhados com a contabilidade. O
// extrator expõe o span do match (texto literal + índice, E6) e se ele
// é fiel: em "proximos N dias", o N efetivo pós-clamp (1..31) precisa
// igualar o N escrito — "próximos 32 dias" extrai a janela de 31, mas
// o span NÃO é apagado na contabilidade e a frase cai no Gemini, porque
// clamp de janela é filtro (o de limite é paginação visível e continua
// plano — assimetria aprovada na E6). Semântica da extração intocada:
// os ramos, a ordem e os valores retornados são os mesmos de antes.
const WINDOW_INTENT_PATTERN = /\b(entregas|pedidos|encomendas)\b/;
const WINDOW_NEXT_WEEK_PATTERN = /\bproxima semana\b/;
const WINDOW_ROLLING_PATTERN = /\b(da semana|esta semana|nessa semana|na semana|proximos 7 dias)\b/;
const WINDOW_NEXT_DAYS_PATTERN = /\bproximos (\d{1,2}) dias\b/;

function extractDeliveryWindow(normalized) {
  if (!WINDOW_INTENT_PATTERN.test(normalized)) return null;
  const nextWeek = normalized.match(WINDOW_NEXT_WEEK_PATTERN);
  if (nextWeek) {
    return {
      days: 7,
      offsetDays: daysUntilNextMonday(),
      label: 'entregas da próxima semana (segunda a domingo)',
      span: nextWeek[0],
      spanIndex: nextWeek.index,
      spanExact: true,
    };
  }
  const rolling = normalized.match(WINDOW_ROLLING_PATTERN);
  if (rolling) {
    return {
      days: 7,
      offsetDays: 0,
      label: 'entregas dos próximos 7 dias',
      span: rolling[0],
      spanIndex: rolling.index,
      spanExact: true,
    };
  }
  const nextDays = normalized.match(WINDOW_NEXT_DAYS_PATTERN);
  if (nextDays) {
    const written = Number(nextDays[1]);
    const days = Math.min(Math.max(written, 1), 31);
    return {
      days,
      offsetDays: 0,
      label: `entregas dos próximos ${days} dias`,
      span: nextDays[0],
      spanIndex: nextDays.index,
      spanExact: days === written,
    };
  }
  return null;
}

// ---------------------------------------------------------------------
// Gramática fechada da consulta de pedidos (substitui o léxico temporal
// das rodadas 1–3 do P2 do #406).
//
// As rodadas anteriores tentavam RECONHECER tudo que o plano não
// representa — léxico aberto de marcadores temporais, consumo fiel,
// qualificadores grudados — e cada veto achava um irmão de léxico
// escapando (22 formulações, depois 13, depois 17). Linguagem natural
// não se fecha enumerando o proibido. A gramática inverte o ônus:
// depois das guardas e da extração (intocadas), uma CONTABILIDADE apaga
// da frase só os spans que o plano representa e o veredito é por resto
// — a frase só vira plano (ou clarify) se TODO token restante for
// filler conhecido. Qualquer palavra fora da gramática — marcador
// temporal de qualquer família, substantivo de conteúdo, preposição
// temporal, número fora de span — reprova e a frase segue no Gemini,
// que é o destino seguro. Os mecanismos F1/F2/F3 e o léxico
// TEMPORAL_MARKERS somem: a gramática os subsome, e as regressões
// deles continuam verdes porque nenhuma das formas deles é filler.
// ---------------------------------------------------------------------

// Spans de cortesia apagados no passo 0 da contabilidade (E2): a
// cortesia não é filtro, e apagar o span inteiro impede que "favor" ou
// "gentileza" sobrem como substantivo de conteúdo.
const COURTESY_SPAN_PATTERNS = [/\bpor favor\b/, /\bpor gentileza\b/];

// Construção introdutor + chave de ordenação sem direção extraível
// ("ordenados por valor", "classifica por saldo"): a extração não
// extrai (falta a direção), mas a frase é vocabulário inequívoco de
// ordenação e o destino dela é o clarify de ordenação de hoje — o span
// existe SÓ para apagamento (precedente da E9), espelhando o
// vocabulário de ordenação dos follow-ups (applyFollowUpModifier).
const SORT_INTRO_SPAN_PATTERN = /\b(?:ordena|ordenar|ordenado|ordenada|ordenados|ordenadas|classifica|classificar)(?:\s+por)?\s+(?:maior saldo|menor saldo|maior valor|saldo|valor|prazo(?:\s+de\s+entrega)?|entrega|data(?:\s+de\s+entrega)?)\b/;

// Tokens filler da gramática, agrupados por classe fechada nomeada —
// cada token tem justificativa: a classe a que pertence (abaixo) ou a
// frase-testemunha nos testes. NUNCA são filler: unidades e nomes
// temporais, qualificadores temporais, parte do dia, preposições
// temporais (desde/ate/entre/apos/durante), "quando", "sem"/"nao" fora
// dos spans de pagamento, 3ª pessoa (dele/dela/seu/ele...) — mudaria o
// dono da lista —, qualquer substantivo de conteúdo e números fora de
// span. A trava estrutural dos testes confere FILLER ∩ léxico temporal
// = ∅ e a justificativa nomeada de cada token.
const FILLER_GROUPS = {
  // Artigos: não carregam filtro nenhum.
  artigos: ['o', 'a', 'os', 'as', 'um', 'uma', 'uns', 'umas'],
  // Contrações e preposições fracas: ligam os spans sem acrescentar
  // restrição ("pedidos DE hoje", "entregas DA semana").
  contracoes: ['de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'nas', 'nos', 'ao', 'aos'],
  preposicoesFracas: ['com', 'para', 'por', 'pra', 'pro'],
  // Conjunções: somam filtros já apagados como span ("atrasados E
  // concluídos" é o clarify de status, não Gemini).
  conjuncoes: ['e', 'ou'],
  // Interrogativos de quantidade: a pergunta é sobre a lista
  // ("quantos pedidos esta semana?" é a agenda).
  interrogativos: ['quais', 'qual', 'quantos', 'quantas'],
  // Pronome relativo (E1): "os pedidos QUE estão atrasados" — o "que"
  // só introduz a oração do filtro já apagado como span.
  relativo: ['que'],
  // Auxiliares de PRESENTE: "que ESTÃO atrasados", "quais SÃO os
  // pedidos". Auxiliares de PASSADO (foi/foram/era/estava/estavam)
  // ficam FORA de propósito (E1): o plano denota o estado atual e o
  // passado deslocaria o conjunto ("pedidos que foram entregues" não
  // é a lista de concluídos de agora) — essas frases seguem no Gemini.
  // "esta" NÃO entra (E7): a única ocorrência legítima dele é dentro
  // do span da janela ("esta semana"); solto, não tem justificativa.
  auxiliaresPresente: ['estao', 'sao'],
  // Verbos de exibição e de querer: pedir a lista não é filtro
  // ("quero ter os pedidos de hoje", "me mostra os pedidos").
  verbosExibicao: ['mostra', 'mostrar', 'lista', 'listar', 'ver', 'quero', 'ter', 'tem'],
  // Introdutores de ordenação: acompanham o span de ordenação ou o
  // clarify dela ("pedidos ordenados por valor", E7).
  introdutoresOrdenacao: ['ordena', 'ordenar', 'ordenado', 'ordenada', 'ordenados', 'ordenadas', 'classifica', 'classificar'],
  // Comparativo: "entrega MAIS próxima" é span de ordenação; solto,
  // não acrescenta restrição.
  comparativo: ['mais'],
  // Quantificadores: "todos os pedidos" é a lista sem filtro — o
  // clarify genérico, como hoje.
  quantificadores: ['todos', 'todas'],
  // Possessivos de 1ª pessoa: o escopo já é o do usuário autenticado,
  // "meus pedidos" = "pedidos", "me mostra" = "mostra".
  possessivosPrimeiraPessoa: ['me', 'meu', 'minha', 'meus', 'minhas'],
  // Cortesia (E2): saudação e agradecimento não são filtro ("oi,
  // quantos pedidos atrasados?", "pedidos de hoje, obrigado").
  // Saudações multipalavra ("bom dia") NÃO entram: já eram null antes
  // da gramática (parte do dia) e continuam null — sobra "bom"/"dia".
  cortesia: ['oi', 'ola', 'obrigado', 'obrigada'],
  // Restritivos e "já" de conclusão presente (E3): "SÓ os atrasados",
  // "pedidos JÁ pagos", "atrasados TAMBÉM". Com marcador temporal
  // junto, o marcador continua reprovando ("já concluídos em
  // novembro" → null, trava da E3).
  restritivos: ['so', 'somente', 'apenas', 'ja', 'tambem'],
  // Modo (E4): "tem COMO ver os pedidos de hoje?" — o "como"
  // introduz o pedido, não compara nada.
  modo: ['como'],
};
const FILLER_TOKENS = new Set(Object.values(FILLER_GROUPS).flat());

/**
 * Contabilidade da gramática: apaga da mensagem normalizada, nesta
 * ordem fixa, os spans que o plano representa — (0) cortesia,
 * (1) pagamento, (2) janela de entrega (só o texto literal do match e
 * só se fiel, E6), (3) a palavra-dia do dayOffset extraído (E5: só
 * ela; com janela presente, nenhuma apaga), (4) status, (5) ordenação
 * (o span do match extraído + a construção introdutor-chave),
 * (6) limite (o span do match que a extração usou) e (7) os
 * substantivos de intenção — e devolve os tokens restantes que NÃO
 * são filler. Lista vazia = frase dentro da gramática.
 *
 * Os apagamentos usam os mesmos objetos regex da extração (constantes
 * compartilhadas acima e as tabelas de filtros): spans de match único
 * saem pelo índice do match da extração; padrões de tabela saem por
 * varredura global derivada do objeto compartilhado. Nenhuma segunda
 * cópia literal de padrão de extrator vive aqui (trava anti-deriva).
 */
function accountRemainder(normalized, extraction) {
  const claimed = [];
  const overlapsClaimed = (start, end) => claimed.some(([s, e]) => start < e && end > s);
  const claimAll = (pattern) => {
    const global = new RegExp(pattern.source, 'g');
    let match;
    while ((match = global.exec(normalized)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (match[0].length && !overlapsClaimed(start, end)) claimed.push([start, end]);
      if (!match[0].length) global.lastIndex += 1;
    }
  };
  const claimSpan = (index, text) => {
    if (index == null || !text) return;
    if (!overlapsClaimed(index, index + text.length)) claimed.push([index, index + text.length]);
  };

  for (const pattern of COURTESY_SPAN_PATTERNS) claimAll(pattern);
  for (const filter of PAYMENT_FILTERS) claimAll(filter.pattern);
  if (extraction.window && extraction.window.spanExact) {
    claimSpan(extraction.window.spanIndex, extraction.window.span);
  }
  if (!extraction.window && extraction.dayOffset !== null) {
    claimAll(extraction.dayOffset === 1 ? TOMORROW_PATTERN : TODAY_PATTERN);
  }
  for (const filter of STATUS_FILTERS) claimAll(filter.pattern);
  if (extraction.sortMatch) claimSpan(extraction.sortMatch.match.index, extraction.sortMatch.match[0]);
  claimAll(SORT_INTRO_SPAN_PATTERN);
  if (extraction.limitMatch) claimSpan(extraction.limitMatch.index, extraction.limitMatch[0]);
  claimAll(WINDOW_INTENT_PATTERN);

  const chars = normalized.split('');
  for (const [start, end] of claimed) {
    for (let i = start; i < end; i += 1) chars[i] = ' ';
  }
  return chars.join('').split(/\s+/).filter(Boolean)
    .filter((token) => !FILLER_TOKENS.has(token));
}

function isOrderListIntent(normalized) {
  if (/\b(pedidos|entregas|encomendas)\b/.test(normalized)) return true;
  // "quantos atrasados?" / "quantos em produção?" sem a palavra pedidos.
  if (/^quant[oa]s\b/.test(normalized)
    && STATUS_FILTERS.some((filter) => filter.pattern.test(normalized))) return true;
  return false;
}

/**
 * Retorna plano { kind:'orders'|'schedule', args, labels, limit, offset }
 * ou { kind:'clarify', reply } ou null (Gemini).
 */
function parseOrderQuery(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 140) return null;
  if (GEMINI_ONLY.test(normalized) || MUTATION.test(normalized) || MIXED_OPERATIONAL.test(normalized)) return null;
  // Filtro negado ("não atrasados", "sem atraso") inverteria o sentido da
  // lista; nesta fase ele segue no Gemini em vez de executar o oposto.
  if (/\b(nao|sem|exceto|menos)\s+(?:os\s+|as\s+)?(atrasad\w*|pendentes?|concluid\w*|cancelad\w*|em producao|atraso)\b/.test(normalized)) {
    return null;
  }
  if (!isOrderListIntent(normalized)) return null;
  if (UNSUPPORTED_FILTER.test(normalized)) return null;

  // "pendentes de pagamento" / "pagamento pendente" não é status
  // operacional: remove a expressão antes de extrair o status.
  const normalizedForStatus = normalized
    .replace(/\bpendentes? de pagamento\b/g, 'pagamento')
    .replace(/\bpagamento pendente\b/g, 'pagamento');
  const statuses = STATUS_FILTERS.filter((filter) => filter.pattern.test(normalizedForStatus));
  // "aguardando pagamento" é filtro de pagamento, não status pendente.
  let payments = PAYMENT_FILTERS.filter((filter) => filter.pattern.test(normalized));
  // "não pagos" contém "pagos": a negação vence, não é ambiguidade.
  if (payments.some((p) => p.key === 'pending')) {
    payments = payments.filter((p) => p.key !== 'paid');
  }
  if (payments.some((p) => p.key === 'partial')) {
    payments = payments.filter((p) => p.key !== 'paid');
  }
  const sortMatch = matchSort(normalized);
  const sort = sortMatch
    ? { sortBy: sortMatch.rule.sortBy, sortDirection: sortMatch.rule.sortDirection, label: sortMatch.rule.label }
    : null;
  const limitMatch = matchLimit(normalized);
  const limit = limitFromMatch(limitMatch) || 10;
  const window = extractDeliveryWindow(normalized);
  const dayOffset = TOMORROW_PATTERN.test(normalized) ? 1 : TODAY_PATTERN.test(normalized) ? 0 : null;
  // Portão da gramática fechada, ANTES de qualquer ramo de plano
  // (inclusive os dois clarify): a frase só é desta rota se a
  // contabilidade der conta dela inteira — todo token fora dos spans
  // representados precisa ser filler conhecido. Sobrou qualquer outra
  // palavra (restrição temporal não representável, substantivo de
  // conteúdo, dono em 3ª pessoa, número fora de span), a consulta não
  // é representável nesta fase e segue no Gemini, em vez de virar uma
  // lista sem o filtro que foi pedido — ou com o período invertido.
  if (accountRemainder(normalized, { window, dayOffset, sortMatch, limitMatch }).length) return null;
  const wantsBalanceRanking = Boolean(sort && sort.sortBy === 'remainingAmount');

  if (statuses.length > 1) {
    return {
      kind: 'clarify',
      reply: [
        'Você pediu mais de um status de uma vez e eu não quero misturar as listas.',
        `Qual você quer ver primeiro: ${statuses.map((s) => `**${s.label}**`).join(' ou ')}?`,
        'Exemplo: “pedidos atrasados” ou “pedidos em produção”.',
      ].join('\n'),
    };
  }
  if (payments.length > 1) {
    return {
      kind: 'clarify',
      reply: [
        'Você pediu mais de uma situação de pagamento de uma vez.',
        `Qual você quer ver primeiro: ${payments.map((p) => `**${p.label}**`).join(' ou ')}?`,
      ].join('\n'),
    };
  }

  const labels = [];
  if (window && !statuses.length && !payments.length && !wantsBalanceRanking) {
    labels.push(window.label);
    // Agenda sem status explícito exclui cancelados por padrão, como o
    // daily_briefing e o dashboard: entrega de pedido cancelado não é
    // entrega. Concluídos continuam visíveis, com o status na lista.
    // A exclusão é opt-in do plano (excludeStatuses); o executor mantém
    // o default 'all' para MCP/Gemini.
    labels.push('sem cancelados');
    if (sort) labels.push(sort.label);
    return {
      kind: 'schedule',
      days: window.days,
      args: sort
        ? { limit, sortBy: sort.sortBy, sortDirection: sort.sortDirection, excludeStatuses: ['cancelled'] }
        : { limit, excludeStatuses: ['cancelled'] },
      labels,
      limit,
      offset: 0,
      sort,
      windowOffsetDays: window.offsetDays || 0,
    };
  }

  if (!statuses.length && !payments.length && !wantsBalanceRanking && !window && dayOffset === null) {
    return {
      kind: 'clarify',
      reply: [
        'Posso listar direto do banco, sem esperar a IA. Qual filtro você quer?',
        '• **pedidos atrasados**',
        '• **pedidos em produção**',
        '• **pedidos sem sinal** ou **com pagamento parcial**',
        '• **entregas da semana**',
        '• **pedidos com maior saldo**',
      ].join('\n'),
    };
  }

  const args = { limit };
  if (statuses.length) {
    args.status = statuses[0].key === 'overdue' ? 'atrasado' : statuses[0].key;
    labels.push(`status: ${statuses[0].label}`);
  }
  if (payments.length) {
    args.paymentStatus = payments[0].key;
    labels.push(`pagamento: ${payments[0].label}`);
  } else if (wantsBalanceRanking && !statuses.length) {
    // Ranking de saldo sem outro filtro: só saldo em aberto. Com status,
    // ordena dentro do status sem esconder quem já pagou.
    args.paymentStatus = 'unpaid';
    labels.push('pagamento: com saldo em aberto');
  }
  if (sort) {
    args.sortBy = sort.sortBy;
    args.sortDirection = sort.sortDirection;
    labels.push(sort.label);
  }
  if (window) labels.push(window.label);
  else if (dayOffset !== null) labels.push(dayOffset === 1 ? 'entrega amanhã' : 'entrega hoje');

  return {
    kind: 'orders',
    args,
    labels,
    limit,
    offset: 0,
    sort,
    windowDays: window ? window.days : (dayOffset !== null ? 1 : null),
    windowOffsetDays: window ? (window.offsetDays || 0) : (dayOffset || 0),
  };
}

/**
 * Follow-ups mínimos sobre a última consulta de pedidos da conversa.
 * O plano anterior é re-derivado das mensagens do usuário no histórico
 * (nunca de texto livre do assistente) e o modificador é aplicado.
 */
function applyFollowUpModifier(plan, normalized) {
  const isMore = /^(mostra|mostrar|ver|lista|listar)? ?(mais|outros|proximos|continuar|continua)( \d{1,3})?$/.test(normalized)
    || /^ver mais$/.test(normalized);
  const sort = extractSort(normalized);
  const statusOnly = STATUS_FILTERS.filter((filter) => filter.pattern.test(normalized));
  const statusPhrase = '(?:so |somente |apenas )?(?:os |as )?(?:atrasad\\w*|em producao|pendentes?|concluid\\w*|cancelad\\w*|em atraso)';
  const sortPhrase = '(?:ordena|ordenar|ordenado|classifica|classificar)(?: por)? (?:saldo|valor|prazo|entrega|data|maior saldo|menor saldo|maior valor)';
  // A frase inteira precisa ser representável: ordenação e status podem
  // vir juntos ("ordena por saldo só os atrasados") e são aplicados
  // juntos; qualquer resto não representado segue no Gemini.
  const isSortOnly = Boolean(sort)
    && new RegExp(`^(?:e )?${sortPhrase}$`).test(normalized);
  const isStatusOnly = statusOnly.length === 1
    && new RegExp(`^(?:e )?(?:filtra |filtrar )?${statusPhrase}$`).test(normalized);
  const isSortAndStatus = Boolean(sort) && statusOnly.length === 1
    && (new RegExp(`^(?:e )?${sortPhrase} ${statusPhrase}$`).test(normalized)
      || new RegExp(`^(?:e )?${statusPhrase} ${sortPhrase}$`).test(normalized));
  if (!isMore && !isSortOnly && !isStatusOnly && !isSortAndStatus) return null;

  const next = {
    ...plan,
    args: { ...plan.args },
    labels: [...plan.labels],
  };
  if (isMore) {
    next.offset = (plan.offset || 0) + plan.limit;
    next.args.offset = next.offset;
    next.labels = next.labels.filter((label) => !label.startsWith('continuando a partir'));
    next.labels.push(`continuando a partir do item ${next.offset + 1}`);
  }
  if (isSortOnly || isSortAndStatus) {
    next.offset = 0;
    next.args.offset = 0;
    next.args.sortBy = sort.sortBy;
    next.args.sortDirection = sort.sortDirection;
    next.sort = sort;
    next.labels = next.labels.filter((label) => !/primeiro$/.test(label));
    next.labels.push(sort.label);
  }
  if (isStatusOnly || isSortAndStatus) {
    next.offset = 0;
    next.args.offset = 0;
    next.kind = 'orders';
    if (plan.kind === 'schedule') next.windowDays = plan.days;
    // Status explícito substitui a exclusão padrão da agenda: quem pede
    // "só os cancelados" depois de "entregas da semana" precisa enxergar
    // os cancelados.
    delete next.args.excludeStatuses;
    next.labels = next.labels.filter((label) => label !== 'sem cancelados');
    next.args.status = statusOnly[0].key === 'overdue' ? 'atrasado' : statusOnly[0].key;
    next.labels = next.labels.filter((label) => !label.startsWith('status:'));
    next.labels.push(`status: ${statusOnly[0].label}`);
  }
  return next;
}

function parseOrderFollowUp(message = '', history = [], seedPlan = null) {
  const normalized = normalizeMessage(message);
  if (!normalized || normalized.length > 60) return null;
  if (!Array.isArray(history)) history = [];

  // Reconstrói o plano efetivo replayando, em ordem, a consulta inicial e
  // cada modificador seguinte do usuário. Sem isso, "só os atrasados" ->
  // "mostra mais" voltava à consulta original e paginar repetia a página.
  // A UI envia só as últimas 6 mensagens: o plano efetivo também viaja
  // como referência estruturada validada (sem dado pessoal), para a
  // paginação sobreviver além da janela de histórico. Com seed, ele já
  // inclui os modificadores do histórico — replayá-los contaria duas
  // vezes, então só o modificador atual é aplicado sobre o seed.
  if (seedPlan && seedPlan.kind !== 'clarify') {
    return applyFollowUpModifier(seedPlan, normalized);
  }
  let plan = null;
  for (const entry of history) {
    if (!entry || entry.role !== 'user' || typeof entry.text !== 'string') continue;
    const entryNormalized = normalizeMessage(entry.text);
    if (plan) {
      const modified = applyFollowUpModifier(plan, entryNormalized);
      if (modified) {
        plan = modified;
        continue;
      }
    }
    const parsed = parseOrderQuery(entry.text);
    if (parsed && parsed.kind !== 'clarify') plan = parsed;
  }
  if (!plan) return null;
  return applyFollowUpModifier(plan, normalized);
}

const PLAN_STATUSES = new Set(['atrasado', 'pending', 'in-progress', 'completed', 'cancelled']);
const PLAN_PAYMENTS = new Set(['pending', 'partial', 'paid', 'unpaid']);
const PLAN_SORTS = new Set(['remainingAmount', 'totalPrice', 'deliveryDate']);

/** Serializa o plano efetivo para referência estruturada (sem PII). */
function serializeOrderPlan(plan) {
  if (!plan || plan.kind === 'clarify') return null;
  return {
    kind: plan.kind,
    status: plan.args?.status || null,
    paymentStatus: plan.args?.paymentStatus || null,
    sortBy: plan.args?.sortBy || null,
    sortDirection: plan.args?.sortDirection || null,
    limit: plan.limit || 10,
    offset: plan.offset || 0,
    days: plan.days || null,
    windowDays: plan.windowDays || null,
    windowOffsetDays: plan.windowOffsetDays || 0,
    excludeStatuses: plan.kind === 'schedule' && Array.isArray(plan.args?.excludeStatuses)
      ? plan.args.excludeStatuses
      : null,
  };
}

/** Valida um plano vindo do cliente; qualquer campo fora do enum descarta. */
function planFromSerialized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = raw.kind === 'schedule' ? 'schedule' : raw.kind === 'orders' ? 'orders' : null;
  if (!kind) return null;
  const status = raw.status == null ? null : String(raw.status);
  const paymentStatus = raw.paymentStatus == null ? null : String(raw.paymentStatus);
  const sortBy = raw.sortBy == null ? null : String(raw.sortBy);
  if (status && !PLAN_STATUSES.has(status)) return null;
  if (paymentStatus && !PLAN_PAYMENTS.has(paymentStatus)) return null;
  if (sortBy && !PLAN_SORTS.has(sortBy)) return null;
  const excludeStatuses = raw.excludeStatuses == null ? null : raw.excludeStatuses;
  if (excludeStatuses != null
    && (!Array.isArray(excludeStatuses)
      || excludeStatuses.some((value) => !PLAN_STATUSES.has(String(value))))) return null;
  const limit = Math.min(Math.max(Number(raw.limit) || 10, 1), 50);
  const offset = Math.min(Math.max(Number(raw.offset) || 0, 0), 5000);
  const days = raw.days == null ? null : Math.min(Math.max(Number(raw.days) || 0, 1), 31);
  const windowDays = raw.windowDays == null ? null : Math.min(Math.max(Number(raw.windowDays) || 0, 1), 31);
  const windowOffsetDays = Math.min(Math.max(Number(raw.windowOffsetDays) || 0, 0), 31);
  if (kind === 'schedule' && !days) return null;
  if (kind === 'orders' && !status && !paymentStatus && !windowDays) return null;

  const args = { limit };
  const labels = [];
  if (status) {
    args.status = status;
    const found = STATUS_FILTERS.find((f) => (f.key === 'overdue' ? 'atrasado' : f.key) === status);
    labels.push(`status: ${found ? found.label : status}`);
  }
  if (paymentStatus) {
    args.paymentStatus = paymentStatus;
    labels.push(`pagamento: ${paymentStatus === 'unpaid' ? 'com saldo em aberto' : paymentStatus}`);
  }
  let sort = null;
  if (sortBy) {
    const sortDirection = raw.sortDirection === 'asc' ? 'asc' : 'desc';
    args.sortBy = sortBy;
    args.sortDirection = sortDirection;
    sort = { sortBy, sortDirection, label: 'ordenação anterior' };
  }
  if (offset) args.offset = offset;
  if (kind === 'schedule' && Array.isArray(excludeStatuses) && excludeStatuses.length) {
    args.excludeStatuses = [...excludeStatuses];
  }
  if (kind === 'schedule') {
    labels.unshift(windowOffsetDays > 0 && days === 7
      ? 'entregas da próxima semana (segunda a domingo)'
      : `entregas dos próximos ${days} dias`);
    if (args.excludeStatuses) labels.push('sem cancelados');
  }
  return {
    kind, args, labels, limit, offset, sort,
    days: days || undefined,
    windowDays,
    windowOffsetDays,
  };
}

const STATUS_LABELS = {
  pending: 'pendente',
  'in-progress': 'em produção',
  completed: 'concluído',
  cancelled: 'cancelado',
  overdue: 'atrasado',
  unknown: 'status desconhecido',
};

function formatBrl(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDateBr(value) {
  const dateOnly = String(value || '').slice(0, 10);
  const match = dateOnly.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : 'sem prazo';
}

/**
 * Lista com filtros, total e parcialidade visíveis. Nunca apresenta
 * amostra truncada como total completo.
 */
function formatOrderList(result, plan) {
  const orders = result.orders || [];
  const totalFound = Number.isFinite(result.totalFound) ? result.totalFound : orders.length;
  const offset = plan.offset || 0;
  const header = `📦 **Pedidos — ${plan.labels.join(' · ')}**`;
  if (orders.length === 0) {
    return `${header}\n\nNenhum pedido encontrado com esses filtros no seu escopo.`;
  }
  const lines = orders.map((order) => {
    const responsible = order.assignedToName || order.createdByName || null;
    const parts = [
      `• **${order.orderNumber}** — ${order.customerName || 'cliente'} (${order.productName || order.productSummary || 'produto'})`,
      `entrega ${formatDateBr(order.deliveryDate)}`,
      STATUS_LABELS[order.status] || order.status || 'sem status',
    ];
    if (Number.isFinite(Number(order.remainingAmount))) {
      parts.push(`saldo ${formatBrl(order.remainingAmount)}`);
    }
    if (responsible) parts.push(`resp. ${responsible}`);
    return parts.join(' | ');
  });
  const showing = offset > 0
    ? `Mostrando ${offset + 1}–${offset + orders.length} de ${totalFound} encontrado(s).`
    : `Encontrei ${totalFound} pedido(s); mostrando ${orders.length}.`;
  const partial = result.isPartial
    ? '\n⚠️ A busca atingiu o limite de leitura: o total pode ser maior que o exibido.'
    : '';
  const more = result.hasMore
    ? '\nDiga **“mostra mais”** para continuar, ou **“ordena por saldo”** para reordenar.'
    : '';
  return `${header}\n${showing}${partial}\n\n${lines.join('\n')}${more}`;
}

module.exports = {
  parseOrderQuery,
  parseOrderFollowUp,
  formatOrderList,
  serializeOrderPlan,
  planFromSerialized,
  // Superfície da gramática exposta para as travas estruturais dos
  // testes (FILLER por grupo justificado, padrões compartilhados
  // extração × contabilidade e a própria contabilidade).
  ORDER_QUERY_GRAMMAR: {
    FILLER_GROUPS,
    FILLER_TOKENS,
    COURTESY_SPAN_PATTERNS,
    SORT_INTRO_SPAN_PATTERN,
    SORT_RULES,
    LIMIT_PATTERNS,
    WINDOW_INTENT_PATTERN,
    WINDOW_NEXT_WEEK_PATTERN,
    WINDOW_ROLLING_PATTERN,
    WINDOW_NEXT_DAYS_PATTERN,
    TODAY_PATTERN,
    TOMORROW_PATTERN,
    STATUS_FILTERS,
    PAYMENT_FILTERS,
    accountRemainder,
  },
};
