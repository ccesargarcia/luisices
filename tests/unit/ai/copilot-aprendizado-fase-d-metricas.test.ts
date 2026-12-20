import { describe, expect, it } from 'vitest';

// @ts-ignore - script .mjs sem tipos, núcleo puro do painel
import {
  COST_PREMISE,
  estimateMessageCostUsd,
  formatMetricsReport,
  parseArgs,
  parseCopilotEventsWithTimestamps,
  parseFeedbacksWithCreatedAt,
  percentile,
  pricingForDate,
  summarizeMetrics,
} from '../../../scripts/copilot-metrics-report.mjs';

// Fixture 100% fictícia: eventos e feedbacks inventados para o teste,
// nos formatos reais das fontes (payload do copilot_chat e documento de
// copilotFeedback já sanitizado pela allowlist da Fase C + createdAt).
const AS_OF = new Date('2026-12-19T20:00:00.000Z');

const ev = (overrides: any = {}) => ({
  event: 'copilot_chat',
  routeTaken: 'planner',
  deterministicRoute: 'daily_briefing',
  intentDomain: 'agenda',
  intentKind: 'consulta',
  fallbackReason: null,
  chipId: null,
  hasHistory: false,
  hasImage: false,
  questionHash: null,
  modelUsed: null,
  durationMs: 100,
  status: 'success',
  errorCode: null,
  ...overrides,
});

const events = [
  ev({ durationMs: 100 }),
  ev({ durationMs: 200 }),
  ev({ durationMs: 300, deterministicRoute: 'order_query' }),
  ev({ routeTaken: 'faq', deterministicRoute: 'alexa_help', intentDomain: 'ajuda', intentKind: 'ajuda', durationMs: 50 }),
  ev({ routeTaken: 'gemini', deterministicRoute: null, intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', modelUsed: 'gemini-3.8-flash', durationMs: 5000 }),
  ev({ routeTaken: 'gemini', deterministicRoute: null, intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', modelUsed: 'gemini-3.8-flash', durationMs: 9000 }),
  ev({ routeTaken: 'gemini', deterministicRoute: null, intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'sem_rota', modelUsed: 'gemini-3.6-flash', durationMs: 7000 }),
  // Dado real de 19/12/2026: chamada ao modelo que falhou mantém a rota
  // gemini e ganha status 'error' — a partição conta o evento uma vez só.
  ev({ routeTaken: 'gemini', deterministicRoute: null, intentDomain: 'outro', intentKind: 'consulta', fallbackReason: 'erro_modelo', modelUsed: 'gemini-3.8-flash', status: 'error', errorCode: 'unavailable', durationMs: 4000 }),
  ev({ routeTaken: 'erro', deterministicRoute: null, intentDomain: 'financeiro', intentKind: 'analise', fallbackReason: 'erro_modelo', status: 'error', errorCode: 'deadline-exceeded', durationMs: 30000 }),
  ev({ routeTaken: 'esclarecimento', deterministicRoute: 'order_query_clarification', intentDomain: 'pedidos', intentKind: 'lista', fallbackReason: 'ambiguo', durationMs: 80 }),
  ev({ routeTaken: 'cache', deterministicRoute: null, intentDomain: 'outro', durationMs: 20 }),
];

const feedbacksRaw = [
  {
    id: 'fb-1', rating: 'down', reason: 'lento', routeTaken: 'gemini', status: 'new',
    createdAt: '2026-12-17T20:00:00.000Z', uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    id: 'fb-2', rating: 'down', reason: 'resposta_errada', routeTaken: 'gemini', status: 'triaged',
    createdAt: '2026-12-18T20:00:00.000Z', uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    id: 'fb-3', rating: 'up', reason: null, routeTaken: 'planner', status: 'promoted',
    createdAt: '2026-12-19T10:00:00.000Z', uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    id: 'fb-4', rating: 'down', reason: 'nao_entendeu', routeTaken: 'planner', status: 'new',
    createdAt: '2026-12-19T20:00:00.000Z', uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    // Regressão do review do PR #372: 👎 antigo (fora da janela) não pode
    // inflar a taxa de feedback negativo da semana na rota gemini.
    id: 'fb-5', rating: 'down', reason: 'lento', routeTaken: 'gemini', status: 'promoted',
    createdAt: '2026-10-01T20:00:00.000Z', uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
];

describe('Fase D: percentis do painel de métricas', () => {
  it('nearest-rank: p50/p95 sobre conjuntos pequenos e vazios', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([40, 10, 30, 20], 50)).toBe(20); // ordena antes
    expect(percentile([100, Number.NaN, 300, 200], 50)).toBe(200); // ignora não-finitos
    const oneToTwenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
    expect(percentile(oneToTwenty, 50)).toBe(1000);
    expect(percentile(oneToTwenty, 95)).toBe(1900);
  });
});

describe('Fase D: custo estimado com premissa declarada', () => {
  it('tarifa vigente segue a tabela de functions/ai/config.js (dobra em 2027)', () => {
    expect(pricingForDate(new Date('2026-12-19T00:00:00Z'))).toMatchObject({
      promptPerMillion: 0.75, candidatesPerMillion: 3.75,
    });
    expect(pricingForDate(new Date('2027-01-01T00:00:00Z'))).toMatchObject({
      promptPerMillion: 1.5, candidatesPerMillion: 7.5,
    });
  });

  it('mensagem típica do PR #352: 5.000 entrada + 500 saída', () => {
    // 5000×0,75/1M + 500×3,75/1M = 0,00375 + 0,001875 = US$ 0,005625
    expect(estimateMessageCostUsd(new Date('2026-12-19T00:00:00Z'))).toBeCloseTo(0.005625, 8);
    expect(estimateMessageCostUsd(new Date('2027-02-01T00:00:00Z'))).toBeCloseTo(0.01125, 8);
    expect(COST_PREMISE.usdBrlReference).toBe(5.78);
  });
});

describe('Fase D: resumo de métricas por rota', () => {
  const feedbacks = parseFeedbacksWithCreatedAt(JSON.stringify(feedbacksRaw));
  const summary = summarizeMetrics(events, feedbacks, { days: 7, asOf: AS_OF });

  it('totais: partição erro × via Gemini × sem Gemini soma o total, sem dupla contagem', () => {
    expect(summary.total).toBe(11);
    expect(summary.geminiTotal).toBe(3); // só respostas entregues pelo modelo
    expect(summary.errorTotal).toBe(2); // rota erro + gemini com status error
    expect(summary.withoutGemini).toBe(6);
    expect(summary.withoutGemini + summary.geminiTotal + summary.errorTotal).toBe(summary.total);
    expect(summary.withoutGeminiPct).toBeCloseTo(54.5, 1);
    expect(summary.geminiPct).toBeCloseTo(27.3, 1);
    expect(summary.errorPct).toBeCloseTo(18.2, 1);
  });

  it('por rota: contagem, erro e percentis de durationMs', () => {
    const planner = summary.byRoute.find((r: any) => r.route === 'planner');
    expect(planner).toMatchObject({ count: 3, errors: 0, errorRatePct: 0, p50Ms: 200, p95Ms: 300 });
    const gemini = summary.byRoute.find((r: any) => r.route === 'gemini');
    expect(gemini).toMatchObject({ count: 4, errors: 1, errorRatePct: 25, p50Ms: 5000, p95Ms: 9000 });
    const erro = summary.byRoute.find((r: any) => r.route === 'erro');
    expect(erro).toMatchObject({ count: 1, errors: 1, errorRatePct: 100, p50Ms: 30000 });
    expect(summary.p50Ms).toBe(300);
    expect(summary.durationsCount).toBe(11);
  });

  it('feedback negativo por 100 respostas cruza copilotFeedback pela rota, só com feedback da janela', () => {
    const gemini = summary.byRoute.find((r: any) => r.route === 'gemini');
    // fb-5 (👎 de outubro, fora da janela de 7 dias) NÃO entra na taxa,
    // mas continua contando no total da coleção e nos decididos.
    expect(summary.feedbackInWindow).toBe(4);
    expect(gemini.feedbacks).toBe(2);
    expect(gemini.negativeFeedbacks).toBe(2);
    expect(gemini.negativePer100).toBe(50);
    const planner = summary.byRoute.find((r: any) => r.route === 'planner');
    expect(planner.positiveFeedbacks).toBe(1);
    expect(planner.negativeFeedbacks).toBe(1);
    expect(planner.negativePer100).toBeCloseTo(33.3, 1);
  });

  it('custo: só mensagens da rota gemini, pela premissa', () => {
    expect(summary.cost.geminiMessages).toBe(3);
    expect(summary.cost.perMessageUsd).toBeCloseTo(0.005625, 6);
    expect(summary.cost.totalUsd).toBeCloseTo(0.0169, 4);
    expect(summary.cost.totalBrl).toBeCloseTo(0.1, 2);
  });

  it('gaps abertos e idade média; tempo até decisão declarado não calculável', () => {
    expect(summary.feedbackTotal).toBe(5);
    expect(summary.openGaps).toBe(2);
    expect(summary.decidedFeedbacks).toBe(3);
    // fb-1: 2 dias; fb-4: 0 dias → média 1 dia
    expect(summary.openGapAvgAgeDays).toBe(1);
    expect(summary.openGapsWithAge).toBe(2);
    expect(summary.decisionTimeCalculable).toBe(false);
  });

  it('relatório declara premissas e limitações e nunca vaza uid/tenant', () => {
    const report = formatMetricsReport(summary);
    expect(report).toContain('sem Gemini: **6 (54.5%)**');
    expect(report).toContain('Premissa (não é medição)');
    expect(report).toContain('não calculável');
    expect(report).toContain('copilot_chat');
    expect(report).not.toContain('segredo-uid');
    expect(report).not.toContain('segredo-tenant');
    expect(report).not.toContain('fb-1');
  });
});

describe('Fase D: parse de entradas do painel', () => {
  it('preserva timestamp da entrada do gcloud e a janela filtra fora do período', () => {
    const gcloudJson = JSON.stringify([
      { timestamp: '2026-12-19T19:00:00.000Z', textPayload: JSON.stringify(ev({ durationMs: 111 })) },
      { timestamp: '2026-12-01T19:00:00.000Z', textPayload: JSON.stringify(ev({ durationMs: 222 })) },
      { timestamp: '2026-12-18T19:00:00.000Z', jsonPayload: ev({ durationMs: 333 }) },
    ]);
    const parsed = parseCopilotEventsWithTimestamps(gcloudJson);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]._entryTs).toBe('2026-12-19T19:00:00.000Z');
    const summary = summarizeMetrics(parsed, [], { days: 7, asOf: AS_OF });
    expect(summary.windowApplied).toBe(true);
    expect(summary.eventsInWindow).toBe(2);
    expect(summary.eventsDiscardedByWindow).toBe(1);
  });

  it('NDJSON sem timestamp: janela confia na exportação e declara', () => {
    const ndjson = [ev(), ev({ routeTaken: 'gemini', modelUsed: 'gemini-3.8-flash' })]
      .map((e) => JSON.stringify(e)).join('\n');
    const parsed = parseCopilotEventsWithTimestamps(ndjson);
    expect(parsed).toHaveLength(2);
    const summary = summarizeMetrics(parsed, [], { days: 7, asOf: AS_OF });
    expect(summary.windowApplied).toBe(false);
    expect(summary.eventsInWindow).toBe(2);
    expect(formatMetricsReport(summary)).toContain('janela aplicada pela exportação');
  });

  it('createdAt aceita string ISO, timestampValue do REST e _seconds; some do documento limpo', () => {
    const restDoc = {
      name: 'projects/x/databases/(default)/documents/copilotFeedback/fb-rest',
      fields: {
        rating: { stringValue: 'down' },
        routeTaken: { stringValue: 'gemini' },
        status: { stringValue: 'new' },
        createdAt: { timestampValue: '2026-12-15T20:00:00.000Z' },
        uid: { stringValue: 'segredo-uid' },
      },
    };
    const parsed = parseFeedbacksWithCreatedAt(JSON.stringify({ documents: [restDoc] }));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 'fb-rest', rating: 'down', status: 'new' });
    expect(parsed[0].createdAtMs).toBe(Date.parse('2026-12-15T20:00:00.000Z'));
    expect(parsed[0]).not.toHaveProperty('uid');

    const secondsDoc = { id: 'fb-sec', rating: 'up', routeTaken: 'faq', status: 'new', createdAt: { _seconds: 1766000000 } };
    const parsed2 = parseFeedbacksWithCreatedAt(JSON.stringify([secondsDoc]));
    expect(parsed2[0].createdAtMs).toBe(1766000000000);
  });

  it('parseArgs valida --days e --as-of', () => {
    expect(parseArgs([])).toMatchObject({ days: 7, logsFile: null });
    expect(parseArgs(['logs.json', '--days', '14'])).toMatchObject({ days: 14, logsFile: 'logs.json' });
    expect(() => parseArgs(['--days', '0'])).toThrow(/--days inválido/);
    expect(() => parseArgs(['--days', 'abc'])).toThrow(/--days inválido/);
    expect(() => parseArgs(['--as-of', 'não-é-data'])).toThrow(/--as-of inválido/);
    expect(() => parseArgs(['--desconhecida'])).toThrow(/Opção desconhecida/);
  });

  it('entrada vazia gera painel zerado sem quebrar', () => {
    const summary = summarizeMetrics([], [], { days: 7, asOf: AS_OF });
    expect(summary.total).toBe(0);
    expect(summary.withoutGeminiPct).toBe(0);
    expect(summary.p50Ms).toBeNull();
    expect(summary.openGapAvgAgeDays).toBeNull();
    expect(formatMetricsReport(summary)).toContain('Mensagens: **0**');
    expect(formatMetricsReport(summary)).toContain('sem gaps abertos na entrada');
  });
});
