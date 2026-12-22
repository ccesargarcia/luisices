/**
 * Análise financeira comparável do Copiloto.
 *
 * Perguntas analíticas não podem ser respondidas com um único resumo
 * formatado. Este módulo detecta a intenção, escolhe períodos comparáveis
 * e monta uma interpretação determinística a partir dos agregados que a
 * ferramenta financeira existente já retorna (sem duplicar a regra de
 * seleção/escopo e sem enviar dados de pedidos ao modelo).
 */

const { BUSINESS_TIMEZONE } = require('./config');
const { normalizeMessage } = require('./deterministicRoutes');

const MONTHS = [
  ['janeiro', 1], ['fevereiro', 2], ['marco', 3], ['abril', 4],
  ['maio', 5], ['junho', 6], ['julho', 7], ['agosto', 8],
  ['setembro', 9], ['outubro', 10], ['novembro', 11], ['dezembro', 12],
];

const FINANCIAL_TERMS = /\b(financeiro|faturamento|receita|vendas?|ticket medio|recebido|a receber|caixa|pedidos?)\b/;
const ANALYTICAL_TERMS = /\b(analis\w*|compar\w*|por ?que|porque|o que mudou|mudou|queda|caiu|cairam|subiu|subiram|aumentou|diminuiu|melhorou|piorou|desempenho|performance|explica\w*)\b/;
const WRITE_TERMS = /\b(cria|criar|cadastra|cadastrar|muda|mudar|altera|alterar|cancela|cancelar|registra|registrar|envia|enviar|exclui|excluir|apaga|apagar)\b/;

function businessYearMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE, year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(now);
  const part = (type) => Number(parts.find((entry) => entry.type === type)?.value || 0);
  return { year: part('year'), month: part('month'), day: part('day') };
}

function monthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function shiftMonth(year, month, delta) {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function extractExplicitMonths(text, now = new Date()) {
  const normalized = normalizeMessage(text);
  const { year: currentYear, month: currentMonth } = businessYearMonth(now);
  const found = [];
  const seen = new Set();
  const push = (year, month) => {
    if (month < 1 || month > 12) return;
    const key = monthKey(year, month);
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ year, month, key });
    }
  };

  for (const match of normalized.matchAll(/\b(20\d{2})[-/](0?[1-9]|1[0-2])\b/g)) {
    push(Number(match[1]), Number(match[2]));
  }
  const namedMonths = [];
  for (const [name, month] of MONTHS) {
    const pattern = new RegExp(`\\b${name}\\b(?:\\s+de)?(?:\\s+(20\\d{2}))?`, 'g');
    for (const match of normalized.matchAll(pattern)) {
      namedMonths.push({ month, explicitYear: match[1] ? Number(match[1]) : null });
    }
  }
  const sharedYears = [...new Set(namedMonths.map((entry) => entry.explicitYear).filter(Boolean))];
  for (const { month, explicitYear } of namedMonths) {
    // "setembro e outubro de 2025": o ano final vale para os dois meses.
    // Sem ano, mês futuro em relação ao atual provavelmente é do ano passado
    // numa pergunta retrospectiva; mês atual/passado é deste ano.
    const year = explicitYear
      || (namedMonths.length > 1 && sharedYears.length === 1 ? sharedYears[0] : null)
      || (month > currentMonth ? currentYear - 1 : currentYear);
    push(year, month);
  }
  return found.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Regra de rejeição de datas numéricas não representadas (achado do Codex
 * no PR #406, decisão de rejeitar em vez de suportar MM/AAAA):
 * a rota só representa fielmente, entre as formas numéricas, o mês
 * ano-primeiro COLADO `AAAA-MM`/`AAAA/MM` (consumido por
 * extractExplicitMonths) e o ano isolado `20xx` como período anual.
 * Qualquer outra expressão numérica com silhueta de data faz a rota
 * devolver null (→ Gemini) ANTES de o fallback de ano isolado
 * reinterpretar o ano dela como comparação anual ou de o plano padrão
 * responder por outro período em silêncio:
 * - silhuetas coladas MM/AAAA, DD/MM/AAAA, DD/MM/AA, MM/AA, AAAA-MM-DD,
 *   DD/MM sem ano, inclusive com separador "." ou coladas em palavra;
 * - as mesmas silhuetas com ESPAÇAMENTO ou DUPLICAÇÃO ao redor do
 *   separador ("09 / 2026", "2026 - 09", "09//2026", "09 / / 2026"): a
 *   normalização apaga essas formas do texto normalizado, então a
 *   varredura delas é no texto cru — e a forma fiel espaçada NÃO passa a
 *   ser suportada: rejeita igual;
 * - ano de 4 dígitos de QUALQUER século colado a outro grupo numérico
 *   ("09/2100", "2100/09") ou isolado ("faturamento de 2100"): fora da
 *   faixa representada 20xx, é ano não representado. Isolado, só escapa
 *   o número marcado como valor/quantia/identificador (unidade depois —
 *   "2500 reais", "2500 pedidos" —, "R$" ou rótulo de identificador
 *   antes); quantia nua de 4 dígitos, sem marca, lê como ano nesta rota
 *   e também rejeita.
 * Não é data: quantia com milhar em ponto (grupos de 3 dígitos, ex.
 * "1.500", "1.500,00"), decimal/percentual ("10,5%", "3.14"), razões
 * fora das silhuetas brasileiras ("20/30") e faixa só de anos com
 * separador espaçado ("2020 - 2026": não é silhueta de data; cada ano é
 * julgado pela regra do ano isolado).
 */
const REPRESENTED_YEAR_MONTH_TOKEN = /^20\d{2}[-/](?:0?[1-9]|1[0-2])$/;

function numericGroupsAreUnrepresentedDate(groups, dotted) {
  // Ano 19xx/20xx colado a outro grupo nunca é a forma representada: o
  // ano seria capturado isolado e o resto descartado. (Vale também para
  // tokens com ".", como desde a primeira versão da guarda.)
  if (groups.some((group) => /^(?:19|20)\d{2}$/.test(group))) return true;
  if (dotted) {
    // Com ".", milhar e decimal dividem a forma. Ano de 4 dígitos de
    // qualquer século só lê como ano na silhueta pura de data — demais
    // grupos curtos ("09.2100", "21.09.2100"); havendo grupo de milhar
    // (3 dígitos), a leitura de quantia vence ("1.500", "2.500.000").
    const hasYearGroup = groups.some((group) => /^\d{4}$/.test(group));
    if (hasYearGroup
      && groups.every((group) => group.length <= 2 || /^\d{4}$/.test(group))) return true;
    // Fora isso, só é data a silhueta completa DD.MM.AA, sem grupo de
    // milhar (3 dígitos).
    if (groups.length !== 3 || groups.some((group) => group.length === 3)) return false;
    const day = Number(groups[0]);
    const month = Number(groups[1]);
    return day >= 1 && day <= 31 && month >= 1 && month <= 12;
  }
  // Com "-" ou "/", que em pt-BR nunca separam quantia/decimal, grupo de
  // 4 dígitos de qualquer século colado a outro grupo é ano candidato:
  // fora da forma fiel já isentada pelo chamador, é data não representada
  // (18xx/21xx/99xx escapavam pelo antigo retorno antecipado de "grupo
  // com mais de 2 dígitos").
  if (groups.some((group) => /^\d{4}$/.test(group))) return true;
  if (groups.some((group) => group.length > 2)) return false;
  if (groups.length === 3) {
    const day = Number(groups[0]);
    const month = Number(groups[1]);
    return day >= 1 && day <= 31 && month >= 1 && month <= 12;
  }
  if (groups.length !== 2) return false;
  const first = Number(groups[0]);
  const second = Number(groups[1]);
  // DD/MM (dia 1–31, mês 1–12) ou MM/AA (mês 1–12, ano de 2 dígitos).
  return (first >= 1 && first <= 31 && second >= 1 && second <= 12)
    || (first >= 1 && first <= 12 && second >= 13 && second <= 99);
}

function numericTokenIsUnrepresentedDate(token, dotted) {
  if (!dotted && REPRESENTED_YEAR_MONTH_TOKEN.test(token)) return false;
  return numericGroupsAreUnrepresentedDate(token.split(/[-/.]/), dotted);
}

/**
 * Silhueta de data com espaçamento ou duplicação ao redor do separador,
 * varrida no texto cru: a normalização converte o separador não colado
 * dígito-a-dígito em espaço ("09 / 2026" vira "09 2026") e some com a
 * duplicação ("09//2026" idem), então essas formas nunca aparecem como
 * token no texto normalizado. Aqui NÃO há isenção da forma fiel: a forma
 * espaçada/duplicada não é representada e rejeita como qualquer outra.
 */
function hasLooseNumericDate(raw) {
  for (const match of raw.matchAll(/\d+(?:(?:\s*[-/])+\s*\d+)+/g)) {
    const token = match[0];
    // Sem espaço e sem separador duplicado, é o token colado já varrido
    // no texto normalizado (com a isenção da forma fiel).
    if (!/\s/.test(token) && !/[-/]{2}/.test(token)) continue;
    const groups = token.match(/\d+/g);
    // Só anos de 4 dígitos ligados pelo separador espaçado é faixa ou
    // lista de anos ("2020 - 2026"), não silhueta de data: cada ano é
    // julgado pela varredura de ano isolado.
    if (groups.every((group) => group.length === 4)) continue;
    if (numericGroupsAreUnrepresentedDate(groups, false)) return true;
  }
  return false;
}

/**
 * Ano isolado de 4 dígitos fora da faixa representada (20xx). A varredura
 * é no texto cru, com lookarounds que respeitam milhar/decimal colados
 * ("1.500", "2500,00" não casam). Número marcado como valor, quantia ou
 * identificador não é período e não rejeita: unidade monetária/de
 * quantidade depois ("2500 reais", "2500 pedidos"), "R$" antes ou
 * rótulo de identificador antes ("pedido 2500"). O ano 19xx isolado já
 * rejeita pela regra anterior em hasUnrepresentedNumericDate, inclusive
 * marcado como valor — comportamento preservado; esta varredura cobre
 * os demais séculos.
 */
function hasUnrepresentedIsolatedYear(raw) {
  for (const match of raw.matchAll(/(?<!\d)(?<!\d[.,])(\d{4})(?!\d)(?![.,]\d)(?!%)/g)) {
    const year = Number(match[1]);
    if (year >= 2000 && year <= 2099) continue;
    const before = raw.slice(0, match.index);
    const after = raw.slice(match.index + match[0].length);
    if (/r\$\s*$/i.test(before)) continue;
    if (/\b(pedidos?|numero|codigo)$/.test(normalizeMessage(before))) continue;
    if (/^(reais|real|rs|pedidos?|unidades?|itens?|pecas)\b/.test(normalizeMessage(after))) continue;
    return true;
  }
  return false;
}

function hasUnrepresentedNumericDate(text = '') {
  const raw = String(text);
  const normalized = normalizeMessage(raw);
  // Ano 19xx isolado também é período não representado (a faixa do
  // extrator é 20xx): sem a guarda, ele cairia no plano padrão em silêncio.
  if (/\b19\d{2}\b/.test(normalized)) return true;
  // "/" e "-" entre dígitos sobrevivem à normalização e não têm uso de
  // quantia/percentual em pt-BR: todo token assim é candidato a data.
  for (const match of normalized.matchAll(/\d+(?:[-/]\d+)+/g)) {
    if (numericTokenIsUnrepresentedDate(match[0], false)) return true;
  }
  // "." é apagado pela normalização, então a varredura com ponto usa o
  // texto cru, com os cortes de quantia/decimal da regra acima.
  for (const match of raw.matchAll(/\d+(?:\.\d+)+/g)) {
    if (numericTokenIsUnrepresentedDate(match[0], true)) return true;
  }
  // Separador com espaçamento/duplicação e ano isolado de qualquer
  // século só existem no texto cru (a normalização apaga os dois).
  if (hasLooseNumericDate(raw)) return true;
  if (hasUnrepresentedIsolatedYear(raw)) return true;
  return false;
}

const NON_IDENTIFIER_WORDS = new Set([
  ...MONTHS.map(([name]) => name),
  'mes', 'ano', 'semana', 'hoje', 'ontem', 'loja', 'atelie', 'empresa',
  'equipe', 'cliente', 'clientes', 'produto', 'produtos', 'categoria',
]);

function extractUserIdentifier(text = '') {
  const original = String(text);
  const explicit = original.match(/\bcolaborador(?:a)?\s+([\p{L}'-]+(?:\s+[\p{L}'-]+){0,2})/iu);
  const possessive = original.match(/\b(?:financeiro|faturamento|vendas|desempenho)\s+(?:do|da)\s+([\p{L}'-]+(?:\s+[\p{L}'-]+){0,2})/iu);
  const match = explicit || possessive;
  if (!match) return null;
  const words = match[1].trim().split(/\s+/);
  const stopWords = new Set(['em', 'no', 'na', 'com', 'porque', 'por', 'que', 'caiu', 'subiu', 'este', 'esta', 'mes', 'ano', 'semana']);
  const candidateWords = [];
  for (const word of words) {
    if (stopWords.has(normalizeMessage(word))) break;
    candidateWords.push(word);
  }
  if (candidateWords.length === 0) return null;
  if (NON_IDENTIFIER_WORDS.has(normalizeMessage(candidateWords[0]))) return null;
  return candidateWords.join(' ');
}

function hasUnsupportedFilter(message = '') {
  const normalized = normalizeMessage(message);
  if (/\b(cliente|clientes|produto|produtos|categoria|tema|cidade|canal|status|loja|whatsapp|instagram|shopee|mercado livre)\b/.test(normalized)) {
    return true;
  }
  // "vendas de caixas" é filtro de produto, não colaborador. Meses são
  // período e continuam suportados.
  const productMatch = normalized.match(/\bvendas de ([a-z]+)\b/);
  if (productMatch && !MONTHS.some(([name]) => name === productMatch[1])) return true;
  return false;
}

function historyUserTexts(history = []) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((item) => item && item.role === 'user' && typeof item.text === 'string')
    .map((item) => item.text);
}

function historyHasFinancialContext(history = []) {
  if (!Array.isArray(history)) return false;
  return history.some((item) => item && typeof item.text === 'string'
    && FINANCIAL_TERMS.test(normalizeMessage(item.text)));
}

function isFinancialTurnText(text = '') {
  return FINANCIAL_TERMS.test(normalizeMessage(text));
}

const PERIOD_MENTION_PATTERN = /\b(mes passado|mes anterior|semana passada|esta semana|semana|este mes|deste mes|mes atual|hoje|ontem|ano passado|ano anterior|este ano|deste ano|ano atual)\b/;

function mentionsPeriod(text = '', now = new Date()) {
  const normalized = normalizeMessage(text);
  return extractExplicitMonths(text, now).length > 0
    || PERIOD_MENTION_PATTERN.test(normalized)
    || /\b20\d{2}\b/.test(normalized);
}

/**
 * Follow-up curto/anafórico de finanças: a intenção analítica só se sustenta
 * pelo contexto financeiro do histórico, porque a mensagem não traz termo
 * financeiro próprio (ex.: "e por que caiu?" depois de um resumo financeiro).
 * Mensagem com termo financeiro próprio é pergunta nova, não anáfora.
 */
function isAnaphoricFinancialFollowUp(message = '') {
  const normalized = normalizeMessage(message);
  if (!normalized || FINANCIAL_TERMS.test(normalized)) return false;
  return normalized.split(' ').filter(Boolean).length <= 8;
}

const OTHER_SUBJECT_TERMS = /\b(entregas|agenda|clientes|galeria|whatsapp|orcamento|resumo do dia)\b/;

/**
 * Follow-up só de período dentro da conversa financeira: curto, menciona
 * período, sem termo financeiro e sem assunto novo (ex.: "e em outubro de
 * 2026?" depois de "resumo financeiro de setembro de 2026"). Ele muda o
 * período da conversa; ignorá-lo ressuscitaria o período do turno
 * financeiro anterior. Turno de outro assunto ("Entregas da semana") não é
 * follow-up de período: traz termo de outro domínio e segue bloqueado.
 */
function isPeriodOnlyFollowUp(text = '', now = new Date()) {
  const normalized = normalizeMessage(text);
  if (!normalized || FINANCIAL_TERMS.test(normalized)) return false;
  if (OTHER_SUBJECT_TERMS.test(normalized)) return false;
  if (normalized.split(' ').filter(Boolean).length > 8) return false;
  return mentionsPeriod(text, now);
}

function isFinancialAnalysisIntent(message = '', history = []) {
  const normalized = normalizeMessage(message);
  if (!normalized || WRITE_TERMS.test(normalized)) return false;
  if (!ANALYTICAL_TERMS.test(normalized)) return false;
  return FINANCIAL_TERMS.test(normalized) || historyHasFinancialContext(history);
}

/**
 * Retorna o plano de comparação ou null. Períodos do histórico só são
 * herdados de turnos do usuário que também são financeiros, de follow-ups
 * curtos só de período dentro da conversa financeira, ou quando a
 * mensagem atual é follow-up curto/anafórico de finanças; rótulos de
 * respostas anteriores nunca contam. Sem herança válida, o padrão é o MTD
 * do PR #354 (mês atual até hoje × mesmo intervalo do mês anterior).
 * Herdar de qualquer turno vazava contexto: "Entregas da semana" empurrava
 * "analisa por que o financeiro caiu" para semana × 7 dias anteriores
 * (regressão vista na validação logada de 2026-12-20).
 */
function planFinancialAnalysis(message = '', history = [], now = new Date()) {
  if (!isFinancialAnalysisIntent(message, history)) return null;
  if (hasUnsupportedFilter(message)) return null;
  if (/\b(trimestre|semestre|quinzena|ultimos \d+ dias|desde)\b/.test(normalizeMessage(message))) return null;
  if (/\b(entregas|agenda|clientes|galeria|whatsapp|orcamento|resumo do dia)\b/.test(normalizeMessage(message))
    || /\be (lista|listar|mostra|mostrar|traz|trazer|quais)\b/.test(normalizeMessage(message))) return null;
  // Data numérica que o extrator não representa fielmente rejeita a rota
  // inteira (regra em hasUnrepresentedNumericDate): sem isto, o fallback
  // de ano isolado abaixo reinterpretaria "09/2026" como ano de 2026.
  if (hasUnrepresentedNumericDate(message)) return null;

  const normalized = normalizeMessage(message);
  const userHistory = historyUserTexts(history);
  const lastUserHistory = userHistory[userHistory.length - 1] || '';
  if (lastUserHistory && hasUnsupportedFilter(lastUserHistory)
    && !/\b(financeiro|faturamento|vendas|desempenho)\b/.test(normalized)) return null;
  const anaphoricFollowUp = isAnaphoricFinancialFollowUp(message);
  const contextText = [...userHistory].reverse().find((text) => (
    mentionsPeriod(text, now)
    && (anaphoricFollowUp || isFinancialTurnText(text) || isPeriodOnlyFollowUp(text, now))
  )) || '';
  const periodText = extractExplicitMonths(message, now).length > 0
    || /\b(mes passado|mes anterior|semana|este mes|deste mes|mes atual|hoje|ontem|ano passado|ano anterior|este ano|deste ano|ano atual)\b/.test(normalized)
    || /\b20\d{2}\b/.test(normalized)
    ? message
    : contextText;
  // O período herdado do histórico passa pela mesma regra: um turno
  // financeiro com data não representada não vira período desta análise.
  if (periodText !== message && hasUnrepresentedNumericDate(periodText)) return null;
  const periodNormalized = normalizeMessage(periodText);
  const explicitMonths = extractExplicitMonths(periodText, now);
  const { year, month } = businessYearMonth(now);
  const explicitPersonalScope = /\b(meu|minha)\b/.test(normalized);
  const explicitGlobalScope = /\b(geral|todo o atelie|do atelie|da empresa)\b/.test(normalized);
  let userIdentifier = extractUserIdentifier(message);
  let selfScope = explicitPersonalScope && !userIdentifier;
  if (!userIdentifier && !explicitPersonalScope && !explicitGlobalScope) {
    for (const text of [...userHistory].reverse()) {
      const historicalIdentifier = extractUserIdentifier(text);
      const historicalNormalized = normalizeMessage(text);
      if (historicalIdentifier) {
        userIdentifier = historicalIdentifier;
        break;
      }
      if (/\b(meu|minha)\b/.test(historicalNormalized)) {
        selfScope = true;
        break;
      }
      if (/\b(geral|todo o atelie|do atelie|da empresa)\b/.test(historicalNormalized)) {
        break;
      }
    }
  }

  let currentPeriod;
  let previousPeriod;
  let contextPeriod = null;
  let basis;

  const explicitYears = explicitMonths.length === 0
    ? [...new Set([...periodNormalized.matchAll(/\b(20\d{2})\b/g)].map((match) => Number(match[1])))].sort()
    : [];
  const mentionsCurrentMonth = /\b(este mes|deste mes|mes atual)\b/.test(periodNormalized);
  const mentionsLastMonth = /\b(mes passado|mes anterior)\b/.test(periodNormalized);

  if (explicitYears.length >= 1) {
    const currentYear = explicitYears[explicitYears.length - 1];
    const previousYear = explicitYears.length >= 2
      ? explicitYears[explicitYears.length - 2]
      : currentYear - 1;
    if (currentYear === year) {
      currentPeriod = 'year';
      previousPeriod = previousYear === year - 1
        ? 'previous_year_same_period'
        : String(previousYear);
      basis = 'ano atual até hoje contra o ano de comparação explicitado';
    } else {
      currentPeriod = String(currentYear);
      previousPeriod = String(previousYear);
      basis = 'anos explicitamente mencionados';
    }
  } else if (explicitMonths.length === 1 && (mentionsCurrentMonth || mentionsLastMonth)) {
    const named = explicitMonths[0];
    const immediatePrevious = shiftMonth(year, month, -1);
    const namedIsImmediatePrevious = named.year === immediatePrevious.year
      && named.month === immediatePrevious.month;
    if (mentionsCurrentMonth) {
      currentPeriod = 'month';
      previousPeriod = namedIsImmediatePrevious ? 'last_month_same_period' : named.key;
      contextPeriod = namedIsImmediatePrevious ? 'last_month' : null;
      basis = 'mês atual até hoje contra o mês explicitamente mencionado';
    } else {
      currentPeriod = 'last_month';
      previousPeriod = named.key;
      basis = 'mês anterior completo contra o mês explicitamente mencionado';
    }
  } else if (explicitMonths.length >= 2) {
    const previous = explicitMonths[explicitMonths.length - 2];
    const current = explicitMonths[explicitMonths.length - 1];
    previousPeriod = previous.key;
    if (current.year === year && current.month === month) {
      currentPeriod = 'month';
      const immediatePrevious = shiftMonth(year, month, -1);
      if (previous.year === immediatePrevious.year && previous.month === immediatePrevious.month) {
        previousPeriod = 'last_month_same_period';
        contextPeriod = 'last_month';
      }
    } else {
      currentPeriod = current.key;
    }
    basis = 'meses explicitamente mencionados';
  } else if (explicitMonths.length === 1) {
    const current = explicitMonths[0];
    if (current.year === year && current.month === month) {
      currentPeriod = 'month';
      previousPeriod = 'last_month_same_period';
      contextPeriod = 'last_month';
      basis = 'mês atual até hoje contra o mesmo intervalo de dias do mês anterior';
    } else {
      const previous = shiftMonth(current.year, current.month, -1);
      currentPeriod = current.key;
      previousPeriod = monthKey(previous.year, previous.month);
      basis = 'mês mencionado contra o mês imediatamente anterior, ambos completos';
    }
  } else if (/\b(este mes|deste mes|mes atual)\b/.test(periodNormalized)
    || /\bcom (o )?(mes passado|mes anterior)\b/.test(periodNormalized)) {
    currentPeriod = 'month';
    previousPeriod = 'last_month_same_period';
    contextPeriod = 'last_month';
    basis = 'mês atual até hoje contra o mesmo intervalo de dias do mês anterior';
  } else if (/\b(mes passado|mes anterior)\b/.test(periodNormalized)) {
    const previousMonth = shiftMonth(year, month, -1);
    const beforeThat = shiftMonth(year, month, -2);
    currentPeriod = 'last_month';
    previousPeriod = monthKey(beforeThat.year, beforeThat.month);
    basis = `mês anterior completo (${monthKey(previousMonth.year, previousMonth.month)}) contra o mês anterior a ele, ambos completos`;
  } else if (/\bsemana\b/.test(periodNormalized)) {
    if (/\b(semana passada|semana anterior)\b/.test(periodNormalized)
      && !/\b(esta semana|semana atual|com a semana passada|com a semana anterior)\b/.test(periodNormalized)) {
      currentPeriod = 'previous_7_days';
      previousPeriod = 'seven_days_before_previous';
      basis = 'semana passada contra os 7 dias anteriores a ela';
    } else {
      currentPeriod = 'week';
      previousPeriod = 'previous_7_days';
      basis = 'últimos 7 dias contra os 7 dias anteriores';
    }
  } else if (/\bhoje\b/.test(periodNormalized) && !/\bmes\b/.test(periodNormalized)) {
    currentPeriod = 'today';
    previousPeriod = 'yesterday';
    basis = 'hoje, ainda parcial, contra ontem completo';
  } else if (/\bontem\b/.test(periodNormalized)) {
    currentPeriod = 'yesterday';
    previousPeriod = 'two_days_ago';
    basis = 'ontem contra anteontem, ambos completos';
  } else if (/\b(ano passado|ano anterior|este ano|deste ano|ano atual)\b/.test(periodNormalized)) {
    if (/\b(ano passado|ano anterior)\b/.test(periodNormalized)
      && !/\b(este ano|deste ano|ano atual|com o ano anterior|com o ano passado)\b/.test(periodNormalized)) {
      currentPeriod = String(year - 1);
      previousPeriod = String(year - 2);
      basis = 'ano anterior completo contra o ano anterior a ele';
    } else {
      currentPeriod = 'year';
      previousPeriod = 'previous_year_same_period';
      basis = 'ano atual até hoje contra o mesmo período do ano anterior';
    }
  } else {
    currentPeriod = 'month';
    previousPeriod = 'last_month_same_period';
    contextPeriod = 'last_month';
    basis = 'mês atual até hoje contra o mesmo intervalo de dias do mês anterior';
  }

  const withUser = (period) => (userIdentifier ? { period, userIdentifier } : { period });
  const metricPatterns = [
    [/\b(volume(?: total)? emitido|volume de pedidos|pedidos nao cancelados)\b/g,
      { field: 'volumeTotalEmitido', label: 'volume de pedidos não cancelados' }],
    [/\b(faturamento|receita|concluidos?)\b/g,
      { field: 'faturamentoRealizado', label: 'valor de pedidos concluídos' }],
    [/\b(recebido|recebimento|caixa)\b/g,
      { field: 'totalRecebido', label: 'valor já recebido nesses pedidos' }],
    [/\ba receber\b/g,
      { field: 'totalPendenteReceber', label: 'valor a receber' }],
    [/\bticket\b/g,
      { field: 'ticketMedioValido', label: 'ticket médio por pedido válido' }],
  ];
  const chooseMetric = (text) => {
    let chosen = null;
    let chosenIndex = -1;
    for (const [pattern, candidate] of metricPatterns) {
      for (const match of text.matchAll(pattern)) {
        if (match.index > chosenIndex) {
          chosen = candidate;
          chosenIndex = match.index;
        }
      }
    }
    return chosen;
  };
  const metric = chooseMetric(normalized)
    || [...userHistory].reverse().map(normalizeMessage).map(chooseMetric).find(Boolean)
    || { field: 'volumeTotalEmitido', label: 'volume de pedidos não cancelados' };
  return {
    currentArgs: withUser(currentPeriod),
    previousArgs: withUser(previousPeriod),
    contextArgs: contextPeriod ? withUser(contextPeriod) : null,
    basis,
    userIdentifier,
    selfScope,
    metric,
  };
}

function formatBrl(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatSignedBrl(value) {
  const number = Number(value || 0);
  if (number === 0) return formatBrl(0);
  return `${number > 0 ? '+' : '−'}${formatBrl(Math.abs(number))}`;
}

function percentChange(current, previous) {
  if (!previous) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

function formatPercent(value) {
  if (value === null || !Number.isFinite(value)) return 'percentual indisponível com base zero';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(1).replace('.', ',')}%`;
}

function metric(fin, field) {
  const value = Number(fin?.[field]);
  return Number.isFinite(value) ? value : 0;
}

function validTicket(fin) {
  const orders = metric(fin, 'totalPedidosValidos');
  return orders > 0 ? metric(fin, 'volumeTotalEmitido') / orders : 0;
}

function comparisonLine(label, current, previous, formatter = formatBrl) {
  const diff = current - previous;
  return `• ${label}: ${formatter(current)} vs. ${formatter(previous)} (${formatSignedBrl(diff)}; ${formatPercent(percentChange(current, previous))})`;
}

function countLine(label, current, previous) {
  const diff = current - previous;
  const signed = diff > 0 ? `+${diff}` : diff < 0 ? `−${Math.abs(diff)}` : '0';
  return `• ${label}: ${current} vs. ${previous} (${signed}; ${formatPercent(percentChange(current, previous))})`;
}

function formatFinancialAnalysis(current, previous, context, plan) {
  if (current.collaboratorNotFound || previous.collaboratorNotFound) {
    return `Não encontrei registros para "${plan.userIdentifier}" no seu escopo, então não consigo comparar o financeiro desse colaborador.`;
  }

  const currentVolume = metric(current, 'volumeTotalEmitido');
  const previousVolume = metric(previous, 'volumeTotalEmitido');
  const volumeDiff = currentVolume - previousVolume;
  const currentOrders = metric(current, 'totalPedidosValidos');
  const previousOrders = metric(previous, 'totalPedidosValidos');
  const currentTicket = validTicket(current);
  const previousTicket = validTicket(previous);

  const metricField = plan.metric?.field || 'volumeTotalEmitido';
  const metricLabel = plan.metric?.label || 'volume de pedidos não cancelados';
  const currentMetric = metricField === 'ticketMedioValido' ? currentTicket : metric(current, metricField);
  const previousMetric = metricField === 'ticketMedioValido' ? previousTicket : metric(previous, metricField);
  const metricDiff = currentMetric - previousMetric;
  let headline;
  if (metricDiff < 0) {
    headline = `Caiu nessa base comparável: o ${metricLabel} ficou ${formatBrl(Math.abs(metricDiff))} abaixo (${formatPercent(percentChange(currentMetric, previousMetric))}).`;
  } else if (metricDiff > 0) {
    headline = `Não caiu nessa base comparável: o ${metricLabel} ficou ${formatBrl(metricDiff)} acima (${formatPercent(percentChange(currentMetric, previousMetric))}).`;
  } else {
    headline = `Não caiu nessa base comparável: o ${metricLabel} ficou igual.`;
  }
  if (metricField !== 'volumeTotalEmitido') {
    headline += ` Como contexto, o volume de pedidos não cancelados variou ${formatSignedBrl(volumeDiff)} (${formatPercent(percentChange(currentVolume, previousVolume))}).`;
  }

  const lines = [
    `**Análise financeira — ${plan.basis}.**`,
    headline,
    '',
    `**Atual (${current.periodLabel || current.period}) vs. base (${previous.periodLabel || previous.period}):**`,
    comparisonLine('Volume de pedidos não cancelados', currentVolume, previousVolume),
    countLine('Pedidos válidos', currentOrders, previousOrders),
    comparisonLine('Ticket médio por pedido válido', currentTicket, previousTicket),
    comparisonLine('Valor de pedidos concluídos', metric(current, 'faturamentoRealizado'), metric(previous, 'faturamentoRealizado')),
    countLine('Pedidos concluídos', metric(current, 'pedidosConcluidos'), metric(previous, 'pedidosConcluidos')),
    comparisonLine('Já recebido nesses pedidos', metric(current, 'totalRecebido'), metric(previous, 'totalRecebido')),
    comparisonLine('Falta receber', metric(current, 'totalPendenteReceber'), metric(previous, 'totalPendenteReceber')),
    countLine('Pedidos cancelados', metric(current, 'pedidosCancelados'), metric(previous, 'pedidosCancelados')),
  ];

  if (metric(current, 'volumeCancelado') || metric(previous, 'volumeCancelado')) {
    lines.push(comparisonLine('Volume cancelado', metric(current, 'volumeCancelado'), metric(previous, 'volumeCancelado')));
  }

  lines.push('', '**Leitura dos números:**');
  const ordersDiff = currentOrders - previousOrders;
  const ticketDiff = currentTicket - previousTicket;
  if (ordersDiff < 0 && ticketDiff < 0) {
    lines.push('• A queda combina menos pedidos válidos e ticket médio menor; os dois efeitos puxaram o volume para baixo.');
  } else if (ordersDiff < 0 && ticketDiff > 0) {
    lines.push('• Houve menos pedidos válidos, mas o ticket médio maior compensou parte do efeito no volume.');
  } else if (ordersDiff > 0 && ticketDiff < 0) {
    lines.push('• Houve mais pedidos válidos, mas o ticket médio menor limitou o volume.');
  } else if (ordersDiff > 0 && ticketDiff > 0) {
    lines.push('• Mais pedidos válidos e ticket médio maior puxaram o volume para cima.');
  } else if (ordersDiff !== 0) {
    lines.push('• A variação veio principalmente da quantidade de pedidos válidos; o ticket médio ficou estável.');
  } else if (ticketDiff !== 0) {
    lines.push('• A quantidade de pedidos válidos ficou estável; a variação veio do ticket médio.');
  } else {
    lines.push('• Quantidade de pedidos válidos e ticket médio ficaram estáveis nessa comparação.');
  }

  const currentConcentration = metric(current, 'concentracaoMaiorPedidoPercent');
  const previousConcentration = metric(previous, 'concentracaoMaiorPedidoPercent');
  if (currentConcentration >= 50 || previousConcentration >= 50) {
    lines.push(`• Há concentração em poucos pedidos: o maior pedido representa ${currentConcentration.toFixed(1).replace('.', ',')}% do volume atual e ${previousConcentration.toFixed(1).replace('.', ',')}% da base, então um pedido grande a mais ou a menos muda bastante o resultado.`);
  }
  if (currentOrders <= 3 || previousOrders <= 3) {
    lines.push('• A amostra é pequena em pelo menos um dos períodos; trate percentuais grandes com cautela.');
  }
  if (context && !context.collaboratorNotFound) {
    lines.push(`• Contexto: o mês anterior completo fechou com ${formatBrl(metric(context, 'volumeTotalEmitido'))} em ${metric(context, 'totalPedidosValidos')} pedido(s) válido(s); ele não é diretamente comparável ao mês atual ainda em andamento.`);
  }

  lines.push(
    '',
    '**Limitação:** estes agregados mostram onde a variação aconteceu, mas não provam uma causa externa como demanda, divulgação ou sazonalidade. Os pedidos são selecionados pela data de criação e o “já recebido” é o acumulado atual desses pedidos, não entradas de caixa ocorridas somente no período.',
  );
  return lines.join('\n');
}

module.exports = {
  isFinancialAnalysisIntent,
  planFinancialAnalysis,
  formatFinancialAnalysis,
  extractExplicitMonths,
};
