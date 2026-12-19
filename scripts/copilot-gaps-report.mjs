#!/usr/bin/env node
/**
 * Relatório semanal de gaps do Copiloto (Fase A do plano de aprendizado).
 *
 * Lê eventos `copilot_chat` de um arquivo NDJSON ou stdin e agrupa por
 * rota, domínio, motivo de fallback, chip e hash de pergunta — sem texto
 * de pergunta nem PII, porque o evento nunca carrega isso.
 *
 * Como gerar a entrada (somente leitura):
 *   GCP:  gcloud logging read 'textPayload:"copilot_chat"' \
 *           --project=<projeto> --freshness=7d --format=json > logs.json
 *         (o script também aceita o array JSON do gcloud e linhas NDJSON
 *          com jsonPayload/textPayload)
 *   Uso:  node scripts/copilot-gaps-report.mjs logs.json
 *         cat logs.ndjson | node scripts/copilot-gaps-report.mjs
 *
 * Gap = evento que caiu no Gemini ou terminou em erro. A ordenação é por
 * frequência: é a fila de triagem para promover rota/FAQ/teste.
 */

import { readFileSync } from 'node:fs';

export function parseCopilotEvents(text) {
  const events = [];
  const trimmed = String(text || '').trim();
  if (!trimmed) return events;

  const pushCandidate = (candidate) => {
    if (!candidate || typeof candidate !== 'object') return;
    const payload = candidate.jsonPayload && typeof candidate.jsonPayload === 'object'
      ? candidate.jsonPayload
      : candidate;
    if (payload.event === 'copilot_chat') events.push(payload);
  };

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) parsed.forEach(pushCandidate);
      return events;
    } catch {
      // Cai para leitura linha a linha abaixo.
    }
  }

  for (const line of trimmed.split('\n')) {
    const clean = line.trim();
    if (!clean) continue;
    try {
      const parsed = JSON.parse(clean);
      if (typeof parsed?.textPayload === 'string') {
        try { pushCandidate(JSON.parse(parsed.textPayload)); } catch { /* linha sem evento */ }
      } else {
        pushCandidate(parsed);
      }
    } catch {
      // Linha de log comum (Vercel) pode trazer o JSON no meio do texto.
      const start = clean.indexOf('{"event":"copilot_chat"');
      if (start >= 0) {
        try { pushCandidate(JSON.parse(clean.slice(start))); } catch { /* ignora */ }
      }
    }
  }
  return events;
}

function countBy(events, keyFn) {
  const counts = new Map();
  for (const event of events) {
    const key = keyFn(event) || '(sem valor)';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

export function summarizeGaps(events) {
  const gaps = events.filter((e) => e.routeTaken === 'gemini' || e.routeTaken === 'erro' || e.route === 'gemini');
  const byHash = new Map();
  for (const event of gaps) {
    if (!event.questionHash) continue;
    const current = byHash.get(event.questionHash) || {
      questionHash: event.questionHash,
      count: 0,
      intentDomain: event.intentDomain || 'outro',
      intentKind: event.intentKind || 'consulta',
      fallbackReason: event.fallbackReason || 'sem_rota',
      chipId: event.chipId || null,
    };
    current.count += 1;
    byHash.set(event.questionHash, current);
  }
  return {
    total: events.length,
    gapTotal: gaps.length,
    withoutGemini: events.length - gaps.length,
    byRoute: countBy(events, (e) => e.routeTaken || e.route),
    byDomain: countBy(events, (e) => e.intentDomain),
    gapsByDomain: countBy(gaps, (e) => e.intentDomain),
    gapsByFallback: countBy(gaps, (e) => e.fallbackReason),
    gapsByChip: countBy(gaps.filter((e) => e.chipId), (e) => e.chipId),
    errorsByCode: countBy(events.filter((e) => e.status === 'error'), (e) => e.errorCode),
    topQuestionHashes: [...byHash.values()]
      .sort((a, b) => b.count - a.count || a.questionHash.localeCompare(b.questionHash))
      .slice(0, 20),
  };
}

function table(title, rows) {
  if (rows.length === 0) return `## ${title}\n\n(nenhum)\n`;
  const lines = rows.map((row) => `| ${row.key} | ${row.count} |`).join('\n');
  return `## ${title}\n\n| Valor | Eventos |\n|---|---:|\n${lines}\n`;
}

export function formatGapsReport(summary) {
  const pct = summary.total > 0
    ? Math.round((summary.withoutGemini / summary.total) * 100)
    : 0;
  const hashRows = summary.topQuestionHashes.length === 0
    ? '(sem hash — configure COPILOT_TELEMETRY_SALT para agrupar pergunta repetida)'
    : [
      '| Hash | Vezes | Domínio | Tipo | Motivo | Chip |',
      '|---|---:|---|---|---|---|',
      ...summary.topQuestionHashes.map((row) => `| ${row.questionHash} | ${row.count} | ${row.intentDomain} | ${row.intentKind} | ${row.fallbackReason} | ${row.chipId || '-'} |`),
    ].join('\n');
  return [
    '# Gaps do Copiloto — relatório semanal',
    '',
    `Eventos: **${summary.total}** · sem Gemini: **${summary.withoutGemini} (${pct}%)** · gaps (Gemini/erro): **${summary.gapTotal}**`,
    '',
    table('Por rota', summary.byRoute),
    table('Gaps por domínio', summary.gapsByDomain),
    table('Gaps por motivo de fallback', summary.gapsByFallback),
    table('Gaps vindos de chip', summary.gapsByChip),
    table('Erros por código', summary.errorsByCode),
    '## Perguntas repetidas (hash, sem texto)',
    '',
    hashRows,
    '',
    'Triagem: gap frequente de consulta/lista vira planner; de manual vira FAQ;',
    'chip em gap é prioridade. Nada muda sem revisão e PR.',
    '',
  ].join('\n');
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const file = process.argv[2];
  const text = file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8');
  const events = parseCopilotEvents(text);
  process.stdout.write(formatGapsReport(summarizeGaps(events)));
}
