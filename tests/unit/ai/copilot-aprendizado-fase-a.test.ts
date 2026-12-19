import { describe, expect, it, vi, afterEach } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const {
  classifyIntent,
  questionHash,
  sanitizeChipId,
  KNOWN_CHIP_IDS,
} = require('../../../functions/ai/telemetryIntent');
import { COPILOT_SUGGESTIONS } from '../../../src/app/utils/copilotSuggestions';
// @ts-ignore - script .mjs sem tipos, núcleo puro do relatório
import { parseCopilotEvents, summarizeGaps, formatGapsReport } from '../../../scripts/copilot-gaps-report.mjs';

const adminRequest = (message: string, extra: any = {}) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data: { message, ...extra },
});

function makeDeps() {
  const generateContent = vi.fn(async () => ({
    modelUsed: 'gemini-3.8-flash',
    attempts: [{ model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 12 }],
    tokens: { totalTokens: 10, cachedContentTokens: 0 },
    data: { candidates: [{ content: { parts: [{ text: 'resposta do modelo' }] } }] },
  }));
  const toolsExecutor = {
    executeDailyBriefing: vi.fn(async () => ({
      todayDate: '2026-12-19', delayedCount: 0, todayDeliveriesCount: 0,
      inProgressCount: 0, pendingPaymentTotal: 0,
    })),
    executeFinancialSummary: vi.fn(async () => ({})),
    executeQueryOrdersView: vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false })),
    executeQueryDeliverySchedule: vi.fn(async () => ({ orders: [], totalFound: 0, hasMore: false, isPartial: false })),
  };
  return {
    deps: {
      repositories: { getCatalogKnowledge: vi.fn(async () => 'catálogo') },
      geminiClient: { generateContent },
      budgetManager: {
        reserveBudget: vi.fn(async () => ({ reservedTokens: 2000 })),
        releaseBudget: vi.fn(async () => {}),
        reconcileBudget: vi.fn(async () => {}),
      },
      toolsExecutor,
    },
    generateContent,
  };
}

function captureTelemetry() {
  const events: any[] = [];
  const spy = vi.spyOn(console, 'info').mockImplementation((line: any) => {
    try {
      const parsed = JSON.parse(String(line));
      if (parsed.event === 'copilot_chat') events.push(parsed);
    } catch { /* outros logs */ }
  });
  return { events, restore: () => spy.mockRestore() };
}

afterEach(() => {
  delete process.env.COPILOT_TELEMETRY_SALT;
  vi.restoreAllMocks();
});

describe('Fase A: telemetria de intenção sem PII', () => {
  it('contrato chip↔allowlist: todo chip tem id único conhecido pelo backend', () => {
    const ids = COPILOT_SUGGESTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(KNOWN_CHIP_IDS).toContain(id);
    expect(sanitizeChipId('resumo_dia')).toBe('resumo_dia');
    expect(sanitizeChipId('forjado')).toBeNull();
    expect(sanitizeChipId(123)).toBeNull();
    expect(sanitizeChipId(undefined)).toBeNull();
  });

  it('classifica rotas conhecidas e gaps por domínio/tipo/motivo', () => {
    expect(classifyIntent('Como criar pedidos e vincular minha voz pela Alexa?', { deterministicRoute: 'alexa_help', route: 'deterministic' }))
      .toMatchObject({ intentDomain: 'ajuda', intentKind: 'ajuda', routeTaken: 'faq', fallbackReason: null });
    expect(classifyIntent('Como publicar produtos em lote por fotos na lojinha?', { deterministicRoute: 'store_help', route: 'deterministic' }))
      .toMatchObject({ intentDomain: 'lojinha', intentKind: 'ajuda', routeTaken: 'faq' });
    expect(classifyIntent('Quais pedidos estão atrasados?', { deterministicRoute: 'order_query', route: 'deterministic' }))
      .toMatchObject({ intentDomain: 'pedidos', intentKind: 'lista', routeTaken: 'planner', fallbackReason: null });
    expect(classifyIntent('analisa por que o financeiro caiu', { deterministicRoute: 'financial_analysis', route: 'deterministic' }))
      .toMatchObject({ intentDomain: 'financeiro', intentKind: 'analise', routeTaken: 'planner' });
    expect(classifyIntent('Quais pedidos estão atribuídos à minha equipe?', { route: 'gemini' }))
      .toMatchObject({ routeTaken: 'gemini', fallbackReason: 'filtro_nao_suportado' });
    expect(classifyIntent('Quais pedidos correm risco de atraso?', { route: 'gemini' }))
      .toMatchObject({ intentDomain: 'pedidos', intentKind: 'analise', routeTaken: 'gemini', fallbackReason: 'sem_rota' });
    expect(classifyIntent('histórico da cliente Maria', { route: 'gemini' }))
      .toMatchObject({ intentDomain: 'clientes', routeTaken: 'gemini' });
    expect(classifyIntent('analise esta foto', { route: 'gemini', hasImage: true }))
      .toMatchObject({ routeTaken: 'gemini', fallbackReason: 'imagem' });
    expect(classifyIntent('pedidos atrasados', { route: 'gemini', status: 'error', errorCode: 'deadline-exceeded' }))
      .toMatchObject({ routeTaken: 'erro', fallbackReason: 'erro_modelo' });
    expect(classifyIntent('pedidos atrasados', { deterministicRoute: 'order_query', route: 'deterministic', status: 'error', errorCode: 'permission-denied' }))
      .toMatchObject({ routeTaken: 'erro', fallbackReason: 'permissao' });
    expect(classifyIntent('pedidos atrasados e concluídos', { deterministicRoute: 'order_query_clarification', route: 'deterministic' }))
      .toMatchObject({ routeTaken: 'esclarecimento', fallbackReason: 'ambiguo' });
  });

  it('hash agrupável só com salt forte; estável, por tenant e sem texto', () => {
    expect(questionHash('Quais pedidos estão atrasados?')).toBeNull();
    expect(questionHash('Quais pedidos estão atrasados?', { salt: 'curto' })).toBeNull();
    const salt = 'salt-de-teste-com-mais-de-16-chars';
    const a = questionHash('🎙️ Quais pedidos estão atrasados?', { salt, tenantScope: 'tenant-1' });
    const b = questionHash('quais pedidos estao atrasados', { salt, tenantScope: 'tenant-1' });
    const otherTenant = questionHash('quais pedidos estao atrasados', { salt, tenantScope: 'tenant-2' });
    expect(a).toBe(b);
    expect(a).not.toBe(otherTenant);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it('evento do chip da Alexa: intenção, chip, tela e histórico, sem PII nem texto', async () => {
    const { events, restore } = captureTelemetry();
    const { deps, generateContent } = makeDeps();
    const chip = COPILOT_SUGGESTIONS.find((s) => s.id === 'alexa_criar_pedidos');
    const result = await createAiAgentChatHandler(deps)(adminRequest(chip!.label, {
      chipId: chip!.id,
      history: [{ role: 'assistant', text: 'erro anterior' }],
      context: { screen: 'whatsapp', references: [] },
    }));
    restore();
    expect(result.deterministicRoute).toBe('alexa_help');
    expect(generateContent).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      routeTaken: 'faq',
      deterministicRoute: 'alexa_help',
      intentDomain: 'ajuda',
      intentKind: 'ajuda',
      fallbackReason: null,
      chipId: 'alexa_criar_pedidos',
      screen: 'whatsapp',
      hasHistory: true,
      hasImage: false,
      questionHash: null,
    });
    const serialized = JSON.stringify(events[0]);
    expect(serialized).not.toContain('Alexa?');
    expect(serialized).not.toContain('admin-1');
    for (const forbidden of ['message', 'reply', 'uid', 'email', 'phone', 'customerName', 'orderId']) {
      expect(events[0]).not.toHaveProperty(forbidden);
    }
  });

  it('chip free cai no Gemini como gap; chipId forjado e tela fora da allowlist viram null', async () => {
    const { events, restore } = captureTelemetry();
    const { deps } = makeDeps();
    await createAiAgentChatHandler(deps)(adminRequest('Quais pedidos correm risco de atraso?', {
      chipId: 'pedidos_risco_atraso',
      context: { screen: 'whatsapp', references: [] },
    }));
    await createAiAgentChatHandler(deps)(adminRequest('Quais pedidos correm risco de atraso?', {
      chipId: 'injecao-de-log',
      context: { screen: 'tela-forjada', references: [] },
    }));
    restore();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      routeTaken: 'gemini', intentDomain: 'pedidos', intentKind: 'analise',
      fallbackReason: 'sem_rota', chipId: 'pedidos_risco_atraso', screen: 'whatsapp',
    });
    expect(events[1]).toMatchObject({ chipId: null, screen: null });
  });

  it('com salt configurado, evento traz hash agrupável e continua sem texto', async () => {
    process.env.COPILOT_TELEMETRY_SALT = 'salt-de-teste-com-mais-de-16-chars';
    const { events, restore } = captureTelemetry();
    const { deps } = makeDeps();
    await createAiAgentChatHandler(deps)(adminRequest('Meu resumo'));
    await createAiAgentChatHandler(deps)(adminRequest('meu resumo'));
    restore();
    expect(events).toHaveLength(2);
    expect(events[0].questionHash).toMatch(/^[0-9a-f]{16}$/);
    expect(events[0].questionHash).toBe(events[1].questionHash);
    expect(JSON.stringify(events)).not.toContain('resumo');
  });
});

describe('Fase A: relatório semanal de gaps', () => {
  const fixture = [
    { event: 'copilot_chat', routeTaken: 'faq', intentDomain: 'ajuda', intentKind: 'ajuda', fallbackReason: null, chipId: 'alexa_criar_pedidos', status: 'success' },
    { event: 'copilot_chat', routeTaken: 'planner', intentDomain: 'pedidos', intentKind: 'lista', fallbackReason: null, chipId: null, status: 'success' },
    { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: 'pedidos_risco_atraso', questionHash: 'abc123abc123abcd', status: 'success' },
    { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: 'pedidos_risco_atraso', questionHash: 'abc123abc123abcd', status: 'success' },
    { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'equipe', intentKind: 'lista', fallbackReason: 'filtro_nao_suportado', chipId: 'pedidos_equipe', questionHash: 'def456def456defa', status: 'success' },
    { event: 'copilot_chat', routeTaken: 'erro', intentDomain: 'financeiro', intentKind: 'analise', fallbackReason: 'erro_modelo', chipId: null, status: 'error', errorCode: 'deadline-exceeded' },
  ];

  it('parseia NDJSON, textPayload do GCP e array do gcloud', () => {
    const ndjson = fixture.map((e) => JSON.stringify(e)).join('\n');
    expect(parseCopilotEvents(ndjson)).toHaveLength(6);
    const gcp = fixture.map((e) => JSON.stringify({ textPayload: JSON.stringify(e) })).join('\n');
    expect(parseCopilotEvents(gcp)).toHaveLength(6);
    expect(parseCopilotEvents(JSON.stringify(fixture.map((e) => ({ textPayload: JSON.stringify(e) }))))).toHaveLength(6);
    expect(parseCopilotEvents('linha qualquer sem evento')).toHaveLength(0);
  });

  it('agrupa gaps por domínio/motivo/chip/hash, ordenado por frequência', () => {
    const summary = summarizeGaps(fixture as any);
    expect(summary.total).toBe(6);
    expect(summary.withoutGemini).toBe(2);
    expect(summary.gapTotal).toBe(4);
    expect(summary.gapsByDomain[0]).toEqual({ key: 'pedidos', count: 2 });
    expect(summary.gapsByFallback[0]).toEqual({ key: 'sem_rota', count: 2 });
    expect(summary.gapsByChip[0]).toEqual({ key: 'pedidos_risco_atraso', count: 2 });
    expect(summary.topQuestionHashes[0]).toMatchObject({ questionHash: 'abc123abc123abcd', count: 2 });
    const report = formatGapsReport(summary);
    expect(report).toContain('sem Gemini: **2 (33%)**');
    expect(report).toContain('pedidos_risco_atraso');
    expect(report).not.toContain('Quais pedidos');
  });
});
