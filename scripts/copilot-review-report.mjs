#!/usr/bin/env node
/**
 * Fila de revisão do Copiloto (Fase C do plano de aprendizado).
 *
 * Gera, em Markdown, a fila semanal de gaps combinando:
 * - telemetria `copilot_chat` (mesma entrada do copilot:gaps da Fase A:
 *   NDJSON, array JSON do gcloud ou linhas de log da Vercel);
 * - feedbacks da coleção `copilotFeedback` (Fase B), por export local
 *   (NDJSON/array) ou leitura via Admin SDK com --from-admin.
 *
 * Cada grupo sai no formato da seção 3.8 da arquitetura: título do gap,
 * ocorrências, feedbacks negativos, até 3 exemplos mascarados, proposta
 * sugerida pelos limiares da seção 6 e linha de decisão vazia.
 *
 * Privacidade: o relatório só usa campos já permitidos das duas fontes.
 * Nunca imprime uid, tenantId nem texto cru de pergunta — feedback só
 * entra com o `questionMasked` que o backend já mascarou na gravação.
 *
 * Modo relatório (padrão) é 100% SOMENTE LEITURA: não escreve em lugar
 * nenhum. A única escrita possível é o modo explícito de decisão:
 *
 *   node scripts/copilot-review-report.mjs --decide <feedbackId> \
 *     --status triaged|promoted|discarded [--pr 123]
 *
 * que atualiza SOMENTE `status` e `resolutionPr` do documento via Admin
 * SDK. Não há job agendado: o relatório roda sob demanda.
 */

import { readFileSync } from 'node:fs';
import { parseCopilotEvents } from './copilot-gaps-report.mjs';

export const FEEDBACK_STATUSES = Object.freeze(['new', 'triaged', 'promoted', 'discarded']);
export const DECISION_STATUSES = Object.freeze(['triaged', 'promoted', 'discarded']);
export const FEEDBACK_COLLECTION = 'copilotFeedback';

// Campos do feedback que o relatório pode enxergar. uid/tenantId e qualquer
// outro campo fora da lista são descartados no parse, nunca propagados.
const FEEDBACK_FIELDS = Object.freeze([
  'rating', 'reason', 'routeTaken', 'deterministicRoute', 'intentDomain',
  'intentKind', 'fallbackReason', 'chipId', 'questionHash', 'questionMasked',
  'status', 'resolutionPr',
]);

function feedbackIdOf(raw) {
  if (typeof raw.id === 'string' && raw.id) return raw.id;
  if (typeof raw.docId === 'string' && raw.docId) return raw.docId;
  // Export do Firestore REST traz o caminho completo em `name`.
  if (typeof raw.name === 'string' && raw.name.includes('/documents/')) {
    return raw.name.split('/').pop() || null;
  }
  return null;
}

function unwrapRestValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return value.timestampValue;
  return null; // nullValue e tipos fora do contrato do feedback
}

export function sanitizeFeedback(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = feedbackIdOf(raw);
  if (!id) return null;
  // Export do Firestore REST: os valores vêm tipados em raw.fields
  // ({ rating: { stringValue: 'down' } }). Decodifica antes da allowlist,
  // senão o documento entra com todos os campos apagados.
  const source = raw.fields && typeof raw.fields === 'object'
    ? Object.fromEntries(Object.entries(raw.fields).map(([key, value]) => [key, unwrapRestValue(value)]))
    : raw;
  const clean = { id };
  for (const field of FEEDBACK_FIELDS) {
    const value = source[field];
    clean[field] = typeof value === 'string' || typeof value === 'number' ? value : null;
  }
  clean.status = FEEDBACK_STATUSES.includes(clean.status) ? clean.status : 'new';
  return clean;
}

export function parseFeedbacks(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  const out = [];
  const push = (item) => {
    const clean = sanitizeFeedback(item);
    if (clean) out.push(clean);
  };
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        parsed.forEach(push);
        return out;
      }
      // Resposta crua da API REST do Firestore: { documents: [...] }.
      if (parsed && Array.isArray(parsed.documents)) {
        parsed.documents.forEach(push);
        return out;
      }
    } catch { /* cai para NDJSON */ }
  }
  for (const line of trimmed.split('\n')) {
    const cleanLine = line.trim();
    if (!cleanLine) continue;
    try { push(JSON.parse(cleanLine)); } catch { /* linha inválida é ignorada */ }
  }
  return out;
}

const valueOr = (value, fallback) => (typeof value === 'string' && value ? value : fallback);

function groupKeyOf({ intentDomain, intentKind, fallbackReason }) {
  return `${intentDomain}|${intentKind}|${fallbackReason}`;
}

export function suggestProposal(group) {
  const { intentDomain, intentKind, fallbackReason, occurrences, negativeFeedbacks, chipId } = group;
  if (fallbackReason === 'erro_modelo') {
    return 'Continuar no Gemini e monitorar o erro do provedor — não é gap de rota; revisar se o erro persistir.';
  }
  if (intentDomain === 'ajuda' || intentDomain === 'lojinha' || intentKind === 'ajuda') {
    return occurrences >= 3 || chipId || negativeFeedbacks >= 1
      ? 'FAQ versionada: pergunta de manual com resposta estável (limiar da seção 6: ≥3/semana, chip ou feedback negativo).'
      : 'Continuar no Gemini e observar até o limiar de FAQ (≥3/semana ou chip).';
  }
  if (['consulta', 'lista', 'detalhe'].includes(intentKind)) {
    return occurrences >= 5 || negativeFeedbacks >= 2 || chipId
      ? 'Planner/rota determinística: consulta sobre dado estruturado no limiar da seção 6 (≥5/semana, chip ou feedback negativo repetido).'
      : 'Continuar no Gemini e observar até o limiar de planner (≥5/semana, chip ou feedback repetido).';
  }
  return 'Continuar no Gemini: caso analítico/criativo/livre abaixo dos limiares; revisar se a frequência subir.';
}

/**
 * Combina gaps de telemetria e feedbacks numa fila única de revisão.
 * Grupo = domínio + tipo de intenção + motivo de fallback. Feedback entra
 * no grupo pelos mesmos campos que o backend derivou de allowlists.
 */
export function buildReviewQueue(events, feedbacks) {
  const groups = new Map();
  const ensure = (parts) => {
    const key = groupKeyOf(parts);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        intentDomain: parts.intentDomain,
        intentKind: parts.intentKind,
        fallbackReason: parts.fallbackReason,
        chipId: null,
        occurrences: 0,
        geminiCount: 0,
        errorCount: 0,
        negativeFeedbacks: 0,
        positiveFeedbacks: 0,
        negativeReasons: new Map(),
        examples: [],
        feedbackIds: [],
      });
    }
    return groups.get(key);
  };

  // Índices de correlação: feedback real do caminho Gemini chega com
  // intentDomain/intentKind/fallbackReason null (o backend grava null em
  // vez de chutar), mas pode trazer questionHash e chipId — que são as
  // chaves que a telemetria usou para classificar a mesma pergunta.
  const keyByHash = new Map();
  const keyByChip = new Map();
  const addCandidate = (map, id, key) => {
    if (!id) return;
    const list = map.get(id) || [];
    if (!list.includes(key)) list.push(key);
    map.set(id, list);
  };
  // Entre os grupos candidatos da mesma pergunta/chip, prefere o cujo
  // motivo de fallback é compatível com o que o feedback já conhece —
  // correlação nunca sobrescreve metadado populado do feedback.
  const pickCandidate = (keys, feedback) => {
    if (!keys || keys.length === 0) return null;
    if (feedback.fallbackReason) {
      const compatible = keys.find((key) => key.split('|')[2] === feedback.fallbackReason);
      if (compatible) return compatible;
    }
    // Sem motivo conhecido, a rota conhecida do feedback decide: voto em
    // resposta do Gemini não vai para o grupo de erro do provedor, e voto
    // da bolha de erro não vai para o grupo da resposta.
    if (feedback.routeTaken === 'erro') {
      const errorGroup = keys.find((key) => key.split('|')[2] === 'erro_modelo');
      if (errorGroup) return errorGroup;
    }
    if (feedback.routeTaken === 'gemini') {
      const answerGroup = keys.find((key) => key.split('|')[2] !== 'erro_modelo');
      if (answerGroup) return answerGroup;
    }
    return keys[0];
  };

  for (const event of events) {
    const route = event.routeTaken || event.route;
    if (route !== 'gemini' && route !== 'erro') continue; // gap = Gemini ou erro
    const group = ensure({
      intentDomain: valueOr(event.intentDomain, 'outro'),
      intentKind: valueOr(event.intentKind, 'consulta'),
      fallbackReason: valueOr(event.fallbackReason, 'sem_rota'),
    });
    group.occurrences += 1;
    if (route === 'erro') group.errorCount += 1;
    else group.geminiCount += 1;
    if (!group.chipId && event.chipId) group.chipId = event.chipId;
    addCandidate(keyByHash, event.questionHash, group.key);
    addCandidate(keyByChip, event.chipId, group.key);
  }

  for (const feedback of feedbacks) {
    let parts = {
      intentDomain: valueOr(feedback.intentDomain, 'outro'),
      intentKind: valueOr(feedback.intentKind, 'consulta'),
      fallbackReason: valueOr(feedback.fallbackReason, 'sem_rota'),
    };
    // Sem intenção populada, correlaciona pelo hash da pergunta ou pelo
    // chip antes de cair no grupo genérico — senão o feedback negativo
    // real nunca afeta a prioridade do gap correspondente. A correlação
    // só PREENCHE campos vazios do feedback: domínio/tipo/motivo que o
    // feedback já traz (ex.: erro_modelo da bolha de erro) são mantidos,
    // e o candidato preferido é o de motivo compatível.
    if (!feedback.intentDomain) {
      const correlated = pickCandidate(keyByHash.get(feedback.questionHash), feedback)
        || pickCandidate(keyByChip.get(feedback.chipId), feedback);
      if (correlated) {
        const [intentDomain, intentKind, fallbackReason] = correlated.split('|');
        parts = {
          intentDomain: feedback.intentDomain || intentDomain,
          intentKind: feedback.intentKind || intentKind,
          fallbackReason: feedback.fallbackReason || fallbackReason,
        };
      }
    }
    const group = ensure(parts);
    group.feedbackIds.push(feedback.id);
    if (!group.chipId && feedback.chipId) group.chipId = feedback.chipId;
    if (feedback.rating === 'down') {
      group.negativeFeedbacks += 1;
      const reason = valueOr(feedback.reason, 'outro');
      group.negativeReasons.set(reason, (group.negativeReasons.get(reason) || 0) + 1);
      if (feedback.questionMasked && group.examples.length < 3) {
        group.examples.push({ id: feedback.id, questionMasked: feedback.questionMasked });
      }
    } else if (feedback.rating === 'up') {
      group.positiveFeedbacks += 1;
    }
  }

  const queue = [...groups.values()].map((group) => ({
    ...group,
    negativeReasons: [...group.negativeReasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    errorPct: group.occurrences > 0 ? Math.round((group.errorCount / group.occurrences) * 100) : 0,
    geminiPct: group.occurrences > 0 ? Math.round((group.geminiCount / group.occurrences) * 100) : 0,
    // Ordenação da fila: feedback negativo × frequência (seção 5 do plano).
    priority: group.negativeFeedbacks * (group.occurrences + 1),
    proposal: suggestProposal(group),
  }));

  queue.sort((a, b) => b.priority - a.priority
    || b.negativeFeedbacks - a.negativeFeedbacks
    || b.occurrences - a.occurrences
    || a.key.localeCompare(b.key));
  return queue;
}

export function summarizeFeedbacks(feedbacks) {
  const byStatus = Object.fromEntries(FEEDBACK_STATUSES.map((status) => [status, 0]));
  const byRouteReasonDomain = new Map();
  for (const feedback of feedbacks) {
    byStatus[feedback.status] = (byStatus[feedback.status] || 0) + 1;
    const key = `${valueOr(feedback.routeTaken, 'sem_rota_registrada')} + ${valueOr(feedback.reason, 'sem_motivo')} + ${valueOr(feedback.intentDomain, 'outro')}`;
    byRouteReasonDomain.set(key, (byRouteReasonDomain.get(key) || 0) + 1);
  }
  return {
    total: feedbacks.length,
    byStatus,
    byRouteReasonDomain: [...byRouteReasonDomain.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
  };
}

export function formatReviewReport({ events, feedbacks }) {
  const queue = buildReviewQueue(events, feedbacks);
  const feedbackSummary = summarizeFeedbacks(feedbacks);
  const gapTotal = events.filter((e) => {
    const route = e.routeTaken || e.route;
    return route === 'gemini' || route === 'erro';
  }).length;

  const lines = [
    '# Fila de revisão do Copiloto — Fase C',
    '',
    `Eventos de telemetria: **${events.length}** · gaps (Gemini/erro): **${gapTotal}** · feedbacks: **${feedbackSummary.total}**`,
    '',
    '## Feedback por status',
    '',
    '| Status | Feedbacks |',
    '|---|---:|',
    ...FEEDBACK_STATUSES.map((status) => `| ${status} | ${feedbackSummary.byStatus[status] || 0} |`),
    '',
    '## Feedback por rota + motivo + domínio',
    '',
    ...(feedbackSummary.byRouteReasonDomain.length === 0
      ? ['(nenhum feedback na entrada)']
      : [
        '| Rota + motivo + domínio | Feedbacks |',
        '|---|---:|',
        ...feedbackSummary.byRouteReasonDomain.map((row) => `| ${row.key} | ${row.count} |`),
      ]),
    '',
    '## Fila de gaps (feedback negativo × frequência)',
    '',
  ];

  if (queue.length === 0) {
    lines.push('(nenhum gap na entrada)', '');
  }

  queue.forEach((group, index) => {
    const title = `Gap: ${group.intentDomain}/${group.intentKind} — ${group.fallbackReason}`
      + (group.chipId ? ` (chip: ${group.chipId})` : '');
    lines.push(`### ${index + 1}. ${title}`, '');
    lines.push(`- Ocorrências: **${group.occurrences}** · % Gemini: **${group.geminiPct}%** · % erro: **${group.errorPct}%**`);
    const reasons = group.negativeReasons.length > 0
      ? ` (${group.negativeReasons.map((r) => `${r.reason} ×${r.count}`).join(', ')})`
      : '';
    lines.push(`- Feedbacks negativos: **${group.negativeFeedbacks}**${reasons} · positivos no grupo: ${group.positiveFeedbacks}`);
    lines.push('- Exemplos mascarados:');
    if (group.examples.length === 0) {
      lines.push('  - (nenhum feedback com opt-in neste grupo)');
    } else {
      for (const example of group.examples) {
        lines.push(`  - “${example.questionMasked}” (\`${example.id}\`)`);
      }
    }
    lines.push(`- Proposta: ${group.proposal}`);
    if (group.feedbackIds.length > 0) {
      lines.push(`- Feedbacks do grupo (ids para \`--decide\`): ${group.feedbackIds.map((id) => `\`${id}\``).join(', ')}`);
    }
    lines.push('- Decisão: [ ] promover [ ] adiar [ ] descartar');
    lines.push('');
  });

  lines.push('Triagem: decisão registrada com `--decide <feedbackId> --status ... [--pr N]`;');
  lines.push('promoção vira PR pequeno para `develop`. Nada muda sem decisão do Caio.', '');
  return lines.join('\n');
}

export function validateDecision({ feedbackId, status, pr }) {
  if (!feedbackId || typeof feedbackId !== 'string') {
    throw new Error('--decide exige o id do documento de feedback.');
  }
  if (!DECISION_STATUSES.includes(status)) {
    throw new Error(`--status inválido: ${status || '(vazio)'}. Use ${DECISION_STATUSES.join(' | ')}.`);
  }
  let resolutionPr = null;
  if (pr !== undefined && pr !== null && pr !== '') {
    const parsed = Number(pr);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`--pr inválido: ${pr}. Use o número do PR (inteiro positivo) ou omita.`);
    }
    resolutionPr = parsed;
  }
  return { feedbackId, status, resolutionPr };
}

/**
 * Única escrita do script, atrás do modo explícito --decide.
 * `db` é injetável para teste; em produção vem do Admin SDK.
 * Atualiza SOMENTE status e resolutionPr — nenhum outro campo é tocado.
 */
export async function applyDecision(db, decision) {
  const { feedbackId, status, resolutionPr } = validateDecision(decision);
  const ref = db.collection(FEEDBACK_COLLECTION).doc(feedbackId);
  const patch = { status, resolutionPr };
  await ref.update(patch);
  return { feedbackId, ...patch };
}

export function parseArgs(argv) {
  const args = { mode: 'report', logsFile: null, feedbackFile: null, fromAdmin: false, decide: null, status: null, pr: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--logs') args.logsFile = argv[++i];
    else if (arg === '--feedback') args.feedbackFile = argv[++i];
    else if (arg === '--from-admin') args.fromAdmin = true;
    else if (arg === '--decide') { args.mode = 'decide'; args.decide = argv[++i]; }
    else if (arg === '--status') args.status = argv[++i];
    else if (arg === '--pr') args.pr = argv[++i];
    else if (arg.startsWith('--')) throw new Error(`Opção desconhecida: ${arg}`);
    else positional.push(arg);
  }
  if (!args.logsFile && positional.length > 0) args.logsFile = positional[0];
  if (args.mode === 'decide') {
    validateDecision({ feedbackId: args.decide, status: args.status, pr: args.pr });
  }
  return args;
}

async function loadAdminDb() {
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  initializeApp({ credential: applicationDefault() });
  return getFirestore();
}

async function readFeedbacksFromAdmin(db) {
  const snapshot = await db.collection(FEEDBACK_COLLECTION).get();
  const feedbacks = [];
  snapshot.forEach((doc) => {
    const clean = sanitizeFeedback({ id: doc.id, ...doc.data() });
    if (clean) feedbacks.push(clean);
  });
  return feedbacks;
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
  if (args.mode === 'decide') {
    const db = await loadAdminDb();
    const result = await applyDecision(db, { feedbackId: args.decide, status: args.status, pr: args.pr });
    process.stdout.write(`${JSON.stringify({ decided: result })}\n`);
  } else {
    const logsText = args.logsFile ? readFileSync(args.logsFile, 'utf8') : readFileSync(0, 'utf8');
    const events = parseCopilotEvents(logsText);
    let feedbacks = [];
    if (args.feedbackFile) {
      feedbacks = parseFeedbacks(readFileSync(args.feedbackFile, 'utf8'));
    } else if (args.fromAdmin) {
      feedbacks = await readFeedbacksFromAdmin(await loadAdminDb());
    }
    process.stdout.write(formatReviewReport({ events, feedbacks }));
  }
}
