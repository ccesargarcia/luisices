#!/usr/bin/env node
/**
 * Painel de métricas por rota do Copiloto (Fase D do plano de aprendizado).
 *
 * Lê os eventos `copilot_chat` (mesma entrada do copilot:gaps da Fase A:
 * NDJSON, array JSON do gcloud ou linhas de log da Vercel) e, quando
 * disponível, os feedbacks da coleção `copilotFeedback` (Fase B) por
 * export local (--feedback) ou Admin SDK (--from-admin, como no review).
 * Gera, em Markdown, as métricas da seção 9 da arquitetura:
 *
 * - total de mensagens e % respondidas sem Gemini (por rota e geral);
 * - p50/p95 de `durationMs` por rota (o evento carrega a duração total
 *   do handler — ver logCopilotTelemetry em functions/ai/handlers.js);
 * - taxa de erro por rota;
 * - feedback negativo por 100 respostas, por rota (cruzando copilotFeedback);
 * - custo estimado de modelo no período;
 * - gaps abertos (feedbacks com status `new`) e idade média deles.
 *
 * CUSTO — premissa declarada, não medição: o evento `copilot_chat` NÃO
 * carrega contagem de tokens (as tentativas são sanitizadas para
 * modelo/provider/status/duração em `sanitizeTelemetryAttempts`). O custo
 * é estimado por mensagem que chamou o modelo (rota `gemini`), usando a
 * mensagem típica documentada no PR #352 e na arquitetura (seção 7):
 * 5.000 tokens de entrada + 500 de saída, precificados pela tarifa
 * vigente em `MODEL_PRICING_SCHEDULES_USD` (functions/ai/config.js) na
 * data de referência (--as-of, padrão: agora) e convertidos pela
 * referência cambial documentada (R$ 5,78/US$). Eventos de erro não são
 * cobrados na estimativa (a tentativa pode ter consumido tokens — a
 * limitação é declarada no relatório).
 *
 * TEMPO ATÉ DECISÃO — limitação declarada: o `--decide` da Fase C grava
 * só `status`/`resolutionPr`, sem carimbo de data da decisão, e o parse
 * de feedback da Fase C descarta `createdAt`. Este script lê `createdAt`
 * apenas de forma agregada (nunca imprime data de documento) para a
 * idade média dos gaps ABERTOS; tempo médio até decisão não é
 * calculável com os dados atuais e o relatório diz isso em vez de
 * inventar um número.
 *
 * JANELA: --days (padrão 7) rotula o período e, quando as entradas
 * carregam `timestamp` (export do gcloud), filtra eventos fora da janela
 * terminando em --as-of. Sem timestamp nas entradas, o script confia na
 * exportação (mesma convenção dos scripts das Fases A/C: gerar o log com
 * --freshness compatível) e declara isso no relatório.
 *
 * SOMENTE LEITURA: este script não escreve em lugar nenhum, em nenhum
 * modo. Sem job agendado e sem tela — roda sob demanda.
 *
 * Uso:
 *   gcloud logging read 'textPayload:"copilot_chat"' \
 *     --project=luisices-dev --freshness=7d --format=json > logs.json
 *   npm run copilot:metrics -- logs.json [--days 7] [--feedback feedbacks.ndjson | --from-admin]
 */

import { readFileSync } from 'node:fs';
import { parseCopilotEvents } from './copilot-gaps-report.mjs';
import { parseFeedbacks } from './copilot-review-report.mjs';

// Premissa de custo documentada (PR #352 / arquitetura seção 7). Se a
// mensagem típica ou a referência cambial mudarem, muda-se aqui e o
// relatório passa a declarar a premissa nova.
export const COST_PREMISE = Object.freeze({
  promptTokensPerGeminiMessage: 5000,
  candidatesTokensPerGeminiMessage: 500,
  usdBrlReference: 5.78,
  // Espelho de MODEL_PRICING_SCHEDULES_USD (functions/ai/config.js):
  // gemini-3.8-flash e gemini-3.6-flash têm a mesma tabela hoje.
  pricingScheduleUsd: Object.freeze([
    Object.freeze({ effectiveFrom: '2026-01-01T00:00:00.000Z', promptPerMillion: 0.75, candidatesPerMillion: 3.75 }),
    Object.freeze({ effectiveFrom: '2027-01-01T00:00:00.000Z', promptPerMillion: 1.50, candidatesPerMillion: 7.50 }),
  ]),
});

export function pricingForDate(at) {
  const timestamp = at instanceof Date ? at.getTime() : new Date(at).getTime();
  const effective = Number.isFinite(timestamp) ? timestamp : Date.now();
  let selected = COST_PREMISE.pricingScheduleUsd[0];
  for (const entry of COST_PREMISE.pricingScheduleUsd) {
    if (effective >= new Date(entry.effectiveFrom).getTime()) selected = entry;
  }
  return selected;
}

export function estimateMessageCostUsd(at) {
  const pricing = pricingForDate(at);
  return (COST_PREMISE.promptTokensPerGeminiMessage / 1_000_000) * pricing.promptPerMillion
    + (COST_PREMISE.candidatesTokensPerGeminiMessage / 1_000_000) * pricing.candidatesPerMillion;
}

/** Percentil por posto mais próximo (nearest-rank), como em painéis de log. */
export function percentile(values, p) {
  const sorted = (Array.isArray(values) ? values : [])
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function routeOf(event) {
  return event.routeTaken || event.route || 'sem_rota';
}

function isErrorEvent(event) {
  return routeOf(event) === 'erro' || event.status === 'error';
}

function isGeminiEvent(event) {
  return routeOf(event) === 'gemini';
}

/**
 * Parseia os eventos preservando o `timestamp` da entrada de log quando
 * ele existe (array JSON do gcloud ou NDJSON com jsonPayload), para a
 * janela --days poder filtrar. Reutiliza o parser da Fase A por entrada.
 */
export function parseCopilotEventsWithTimestamps(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  const entries = [];
  const pushEntry = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const parsed = parseCopilotEvents(JSON.stringify([entry]));
    const ts = typeof entry.timestamp === 'string' ? entry.timestamp
      : typeof entry.receiveTimestamp === 'string' ? entry.receiveTimestamp
        : null;
    for (const event of parsed) entries.push({ ...event, _entryTs: ts });
  };
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        parsed.forEach(pushEntry);
        return entries;
      }
    } catch { /* cai para linha a linha */ }
  }
  for (const line of trimmed.split('\n')) {
    const clean = line.trim();
    if (!clean) continue;
    try { pushEntry(JSON.parse(clean)); } catch {
      // Linha de log comum (Vercel): sem timestamp estruturado da entrada.
      for (const event of parseCopilotEvents(clean)) entries.push({ ...event, _entryTs: null });
    }
  }
  return entries;
}

function parseCreatedAt(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fields = raw.fields && typeof raw.fields === 'object' ? raw.fields : raw;
  const value = fields.createdAt;
  if (!value) return null;
  if (typeof value === 'string') {
    const ts = Date.parse(value);
    return Number.isFinite(ts) ? ts : null;
  }
  if (typeof value === 'object') {
    if (typeof value.timestampValue === 'string') {
      const ts = Date.parse(value.timestampValue);
      return Number.isFinite(ts) ? ts : null;
    }
    if (Number.isFinite(value._seconds)) return value._seconds * 1000;
  }
  return null;
}

function feedbackIdOfRaw(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id === 'string' && raw.id) return raw.id;
  if (typeof raw.docId === 'string' && raw.docId) return raw.docId;
  if (typeof raw.name === 'string' && raw.name.includes('/documents/')) {
    return raw.name.split('/').pop() || null;
  }
  return null;
}

/**
 * Como parseFeedbacks da Fase C, mas preservando `createdAt` (epoch ms)
 * SOMENTE para agregação de idade — o campo nunca é impresso por
 * documento. Aceita os mesmos formatos (array, NDJSON, resposta REST).
 */
export function parseFeedbacksWithCreatedAt(text) {
  const clean = parseFeedbacks(text);
  const createdById = new Map();
  const trimmed = String(text || '').trim();
  if (trimmed) {
    const collect = (item) => {
      const id = feedbackIdOfRaw(item);
      const createdAt = parseCreatedAt(item);
      if (id && createdAt) createdById.set(id, createdAt);
    };
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) parsed.forEach(collect);
        else if (parsed && Array.isArray(parsed.documents)) parsed.documents.forEach(collect);
      } catch { /* cai para NDJSON */ }
    }
    if (createdById.size === 0) {
      for (const line of trimmed.split('\n')) {
        const cleanLine = line.trim();
        if (!cleanLine) continue;
        try { collect(JSON.parse(cleanLine)); } catch { /* ignora */ }
      }
    }
  }
  return clean.map((feedback) => ({
    ...feedback,
    createdAtMs: createdById.get(feedback.id) || null,
  }));
}

export function summarizeMetrics(events, feedbacks, options = {}) {
  const days = Number.isFinite(options.days) && options.days > 0 ? options.days : 7;
  const asOf = options.asOf instanceof Date ? options.asOf : new Date(options.asOf || Date.now());
  const asOfMs = asOf.getTime();
  const windowStartMs = asOfMs - days * 24 * 60 * 60 * 1000;

  const timestamped = events.filter((event) => event._entryTs);
  const windowApplied = timestamped.length > 0;
  const inWindow = events.filter((event) => {
    if (!event._entryTs) return true; // sem timestamp: confia na exportação
    const ts = Date.parse(event._entryTs);
    return !Number.isFinite(ts) || (ts >= windowStartMs && ts <= asOfMs);
  });

  const byRouteMap = new Map();
  const ensureRoute = (route) => {
    if (!byRouteMap.has(route)) {
      byRouteMap.set(route, {
        route, count: 0, errors: 0, geminiCalls: 0, durations: [],
        negativeFeedbacks: 0, positiveFeedbacks: 0, feedbacks: 0,
      });
    }
    return byRouteMap.get(route);
  };

  for (const event of inWindow) {
    const row = ensureRoute(routeOf(event));
    row.count += 1;
    if (isErrorEvent(event)) row.errors += 1;
    if (isGeminiEvent(event)) row.geminiCalls += 1;
    if (Number.isFinite(event.durationMs)) row.durations.push(event.durationMs);
  }

  // Taxas por rota usam SÓ feedback da janela: numerador e denominador
  // precisam cobrir o mesmo período, senão um 👎 antigo infla a taxa da
  // semana (achado do review do PR #372). Feedback sem createdAt legível
  // não pode ser provado fora da janela e entra; o backlog de gaps
  // abertos, abaixo, continua sendo sobre a coleção inteira.
  const feedbacksInWindow = feedbacks.filter((feedback) => (
    !Number.isFinite(feedback.createdAtMs)
    || (feedback.createdAtMs >= windowStartMs && feedback.createdAtMs <= asOfMs)
  ));
  for (const feedback of feedbacksInWindow) {
    const row = ensureRoute(feedback.routeTaken || 'sem_rota_registrada');
    row.feedbacks += 1;
    if (feedback.rating === 'down') row.negativeFeedbacks += 1;
    else if (feedback.rating === 'up') row.positiveFeedbacks += 1;
  }

  const total = inWindow.length;
  // Partição em 3 baldes que somam o total (dado real de 19/12/2026:
  // evento da rota gemini que falha mantém routeTaken 'gemini' — ou o
  // campo ausente, com route 'gemini' — e status 'error'; contar erro e
  // gemini separados subtrairia o mesmo evento duas vezes):
  // erro = status 'error' ou rota 'erro'; via Gemini = rota gemini sem
  // erro; sem Gemini = o resto (resposta entregue sem chamar o modelo).
  const errorTotal = inWindow.filter(isErrorEvent).length;
  const geminiTotal = inWindow.filter((event) => !isErrorEvent(event) && isGeminiEvent(event)).length;
  const withoutGemini = total - geminiTotal - errorTotal;
  const allDurations = inWindow.map((event) => event.durationMs).filter(Number.isFinite);

  const byRoute = [...byRouteMap.values()].map((row) => ({
    route: row.route,
    count: row.count,
    pct: total > 0 ? Math.round((row.count / total) * 1000) / 10 : 0,
    errors: row.errors,
    errorRatePct: row.count > 0 ? Math.round((row.errors / row.count) * 1000) / 10 : 0,
    p50Ms: percentile(row.durations, 50),
    p95Ms: percentile(row.durations, 95),
    feedbacks: row.feedbacks,
    negativeFeedbacks: row.negativeFeedbacks,
    positiveFeedbacks: row.positiveFeedbacks,
    negativePer100: row.count > 0
      ? Math.round((row.negativeFeedbacks / row.count) * 1000) / 10
      : null,
  })).sort((a, b) => b.count - a.count || a.route.localeCompare(b.route));

  const openFeedbacks = feedbacks.filter((feedback) => feedback.status === 'new');
  const openAgesDays = openFeedbacks
    .map((feedback) => feedback.createdAtMs)
    .filter((ms) => Number.isFinite(ms))
    .map((ms) => Math.max(0, (asOfMs - ms) / (24 * 60 * 60 * 1000)));
  const decidedCount = feedbacks.length - openFeedbacks.length;

  const costPerMessageUsd = estimateMessageCostUsd(asOf);
  const costUsd = geminiTotal * costPerMessageUsd;

  return {
    days,
    asOf: asOf.toISOString(),
    windowApplied,
    eventsInWindow: total,
    eventsDiscardedByWindow: events.length - inWindow.length,
    total,
    geminiTotal,
    errorTotal,
    withoutGemini,
    withoutGeminiPct: total > 0 ? Math.round((withoutGemini / total) * 1000) / 10 : 0,
    geminiPct: total > 0 ? Math.round((geminiTotal / total) * 1000) / 10 : 0,
    errorPct: total > 0 ? Math.round((errorTotal / total) * 1000) / 10 : 0,
    p50Ms: percentile(allDurations, 50),
    p95Ms: percentile(allDurations, 95),
    durationsCount: allDurations.length,
    byRoute,
    feedbackTotal: feedbacks.length,
    feedbackInWindow: feedbacksInWindow.length,
    openGaps: openFeedbacks.length,
    decidedFeedbacks: decidedCount,
    openGapAvgAgeDays: openAgesDays.length > 0
      ? Math.round((openAgesDays.reduce((sum, value) => sum + value, 0) / openAgesDays.length) * 10) / 10
      : null,
    openGapsWithAge: openAgesDays.length,
    // Sem carimbo de data na decisão (Fase C grava só status/resolutionPr),
    // tempo até decisão não é calculável — declarado, nunca estimado.
    decisionTimeCalculable: false,
    cost: {
      geminiMessages: geminiTotal,
      perMessageUsd: Number(costPerMessageUsd.toFixed(6)),
      totalUsd: Number(costUsd.toFixed(4)),
      totalBrl: Number((costUsd * COST_PREMISE.usdBrlReference).toFixed(2)),
      pricing: pricingForDate(asOf),
    },
  };
}

const fmtMs = (value) => (value === null || value === undefined ? '—' : `${value} ms`);
const fmtPer100 = (value) => (value === null || value === undefined ? '— (sem respostas na telemetria)' : String(value));

export function formatMetricsReport(summary) {
  const lines = [
    '# Métricas do Copiloto por rota — Fase D',
    '',
    `Janela: **${summary.days} dia(s)** até ${summary.asOf} · eventos na janela: **${summary.eventsInWindow}**`
      + (summary.windowApplied
        ? ` · fora da janela (descartados pelo timestamp): ${summary.eventsDiscardedByWindow}`
        : ' · entradas sem timestamp: janela aplicada pela exportação (--freshness), como nas Fases A/C'),
    '',
    `Mensagens: **${summary.total}** · sem Gemini: **${summary.withoutGemini} (${summary.withoutGeminiPct}%)**`
      + ` · via Gemini: **${summary.geminiTotal} (${summary.geminiPct}%)** · erro: **${summary.errorTotal} (${summary.errorPct}%)**`,
    `Duração geral (durationMs do handler, ${summary.durationsCount} eventos com duração): p50 **${fmtMs(summary.p50Ms)}** · p95 **${fmtMs(summary.p95Ms)}**`,
    '',
    '## Por rota',
    '',
    '| Rota | Respostas | % | Erros | Taxa de erro | p50 | p95 | Feedbacks | 👎 | 👎/100 respostas |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...(summary.byRoute.length === 0
      ? ['| (nenhum evento) | 0 | 0 | 0 | 0 | — | — | 0 | 0 | — |']
      : summary.byRoute.map((row) => `| ${row.route} | ${row.count} | ${row.pct}% | ${row.errors} | ${row.errorRatePct}% | ${fmtMs(row.p50Ms)} | ${fmtMs(row.p95Ms)} | ${row.feedbacks} | ${row.negativeFeedbacks} | ${fmtPer100(row.negativePer100)} |`)),
    '',
    '## Custo estimado de modelo',
    '',
    `Mensagens via Gemini no período: **${summary.cost.geminiMessages}** · custo estimado: **US$ ${summary.cost.totalUsd.toFixed(4)} (≈ R$ ${summary.cost.totalBrl.toFixed(2)})**`,
    '',
    `Premissa (não é medição): o evento \`copilot_chat\` não carrega tokens. Estimativa por mensagem típica documentada no PR #352: `
      + `${COST_PREMISE.promptTokensPerGeminiMessage} tokens de entrada + ${COST_PREMISE.candidatesTokensPerGeminiMessage} de saída, `
      + `à tarifa vigente em ${summary.asOf.slice(0, 10)} (US$ ${summary.cost.pricing.promptPerMillion}/1M entrada, US$ ${summary.cost.pricing.candidatesPerMillion}/1M saída, `
      + `tabela de \`functions/ai/config.js\`) = US$ ${summary.cost.perMessageUsd.toFixed(6)}/mensagem, câmbio de referência R$ ${COST_PREMISE.usdBrlReference}/US$. `
      + 'Eventos de erro não entram na estimativa (a tentativa pode ter consumido tokens).',
    '',
    '## Gaps e feedback',
    '',
    `Feedbacks na entrada: **${summary.feedbackTotal}** · dentro da janela (base das taxas por rota): **${summary.feedbackInWindow}** · gaps abertos (status \`new\`, coleção inteira): **${summary.openGaps}** · já decididos: **${summary.decidedFeedbacks}**`,
    summary.openGaps === 0
      ? 'Idade média dos gaps abertos: — (sem gaps abertos na entrada; todos os feedbacks já foram decididos).'
      : summary.openGapAvgAgeDays !== null
        ? `Idade média dos gaps abertos: **${summary.openGapAvgAgeDays} dia(s)** (sobre ${summary.openGapsWithAge} gap(s) com \`createdAt\` legível).`
        : 'Idade média dos gaps abertos: não calculável (feedbacks sem `createdAt` legível na entrada).',
    'Tempo médio até decisão: **não calculável** — a decisão da Fase C grava só `status`/`resolutionPr`, sem carimbo de data; o painel declara a limitação em vez de estimar.',
    '',
    '## Limitações',
    '',
    '- Duração é a do handler completo (rota + ferramenta/modelo), não só do modelo.',
    '- A entrada define a fonte: export só dos logs GCP não enxerga respostas servidas pelo caminho da Vercel, e vice-versa — some as duas fontes para o retrato completo do período.',
    '- Feedback entra pela rota gravada no documento; feedback sem telemetria correspondente na janela aparece na tabela com 👎/100 indisponível.',
    '- Nenhum dado pessoal entra neste relatório: só enums de rota, contagens, durações e os campos de allowlist do feedback.',
    '',
  ];
  return lines.join('\n');
}

export function parseArgs(argv) {
  const args = { logsFile: null, feedbackFile: null, fromAdmin: false, days: 7, asOf: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--logs') args.logsFile = argv[++i];
    else if (arg === '--feedback') args.feedbackFile = argv[++i];
    else if (arg === '--from-admin') args.fromAdmin = true;
    else if (arg === '--days') args.days = Number(argv[++i]);
    else if (arg === '--as-of') args.asOf = argv[++i];
    else if (arg.startsWith('--')) throw new Error(`Opção desconhecida: ${arg}`);
    else positional.push(arg);
  }
  if (!args.logsFile && positional.length > 0) args.logsFile = positional[0];
  if (!Number.isInteger(args.days) || args.days <= 0) {
    throw new Error(`--days inválido: ${args.days}. Use um inteiro positivo (padrão 7).`);
  }
  if (args.asOf !== null && !Number.isFinite(Date.parse(args.asOf))) {
    throw new Error(`--as-of inválido: ${args.asOf}. Use uma data ISO.`);
  }
  return args;
}

async function loadAdminFeedbacks() {
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  initializeApp({ credential: applicationDefault() });
  const db = getFirestore();
  const snapshot = await db.collection('copilotFeedback').get();
  const docs = [];
  snapshot.forEach((doc) => docs.push({ id: doc.id, ...doc.data() }));
  return parseFeedbacksWithCreatedAt(JSON.stringify(docs));
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Erro: ${error.message}\n`);
    process.exit(2);
  }
  const logsText = args.logsFile ? readFileSync(args.logsFile, 'utf8') : readFileSync(0, 'utf8');
  const events = parseCopilotEventsWithTimestamps(logsText);
  let feedbacks = [];
  if (args.feedbackFile) {
    feedbacks = parseFeedbacksWithCreatedAt(readFileSync(args.feedbackFile, 'utf8'));
  } else if (args.fromAdmin) {
    feedbacks = await loadAdminFeedbacks();
  }
  const summary = summarizeMetrics(events, feedbacks, {
    days: args.days,
    asOf: args.asOf ? new Date(args.asOf) : new Date(),
  });
  process.stdout.write(formatMetricsReport(summary));
}
