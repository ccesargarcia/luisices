import { describe, expect, it, vi, beforeEach } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { matchDeterministicRoute, normalizeMessage } = require('../../../functions/ai/deterministicRoutes');
const { matchAlexaHelp } = require('../../../functions/ai/alexaHelp');
const { matchStoreHelp } = require('../../../functions/ai/storeHelp');
const { GeminiClient, resetModelFailures } = require('../../../functions/ai/geminiClient');
const { extractExplicitMonths } = require('../../../functions/ai/financialAnalysis');
import { COPILOT_SUGGESTIONS } from '../../../src/app/utils/copilotSuggestions';

const request = (message: string, extra: any = {}) => ({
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
  const budgetManager = {
    reserveBudget: vi.fn(async () => ({ reservedTokens: 2000 })),
    releaseBudget: vi.fn(async () => {}),
    reconcileBudget: vi.fn(async () => {}),
  };
  const repositories = { getCatalogKnowledge: vi.fn(async () => 'catálogo') };
  const toolsExecutor = {
    executeDailyBriefing: vi.fn(async () => ({
      todayDate: '2026-12-19', delayedCount: 0, todayDeliveriesCount: 0,
      inProgressCount: 0, pendingPaymentTotal: 0,
    })),
    executeFinancialSummary: vi.fn(async () => ({})),
    executeQueryOrdersView: vi.fn(async () => ({ orders: [] })),
  };
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor },
    generateContent,
    toolsExecutor,
  };
}

describe('Copiloto fase 1: chips, atalhos com histórico e fail-fast', () => {
  beforeEach(() => resetModelFailures());

  it('normalizeMessage remove emoji e símbolos', () => {
    expect(normalizeMessage('🎙️ Como criar pedidos?')).toBe('como criar pedidos');
    expect(normalizeMessage('📋 Resumo do Dia (Prazos e produção)')).toBe('resumo do dia prazos e producao');
    expect(normalizeMessage('⚠️ Quais pedidos correm risco de atraso?')).toBe('quais pedidos correm risco de atraso');
    // Separadores numéricos de mês sobrevivem para a análise financeira.
    expect(normalizeMessage('Compara o financeiro de 2026-09 com 2026-08')).toBe('compara o financeiro de 2026-09 com 2026-08');
    expect(normalizeMessage('financeiro de 09/2026')).toBe('financeiro de 09/2026');
    expect(extractExplicitMonths('Compara o financeiro de 2026-09 com 2026-08', new Date('2026-12-19T12:00:00Z'))).toHaveLength(2);
  });

  it('payload realista do screenshot: chip com emoji + histórico com erro + tela whatsapp cai na FAQ', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(request(
      '🎙️ Como criar pedidos e vincular minha voz pela Alexa?',
      {
        history: [
          { role: 'user', text: '🎙️ Como criar pedidos e vincular minha voz pela Alexa?' },
          { role: 'user', text: 'Meu resumo' },
        ],
        context: { screen: 'whatsapp', references: [] },
      },
    ));
    expect(result).toMatchObject({
      success: true, modelUsed: null, catalogLoaded: false, deterministicRoute: 'alexa_help',
    });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('contrato chip↔matcher: toda sugestão cai na rota declarada ou é livre intencional', () => {
    for (const suggestion of COPILOT_SUGGESTIONS) {
      expect(suggestion.prompt, suggestion.label).not.toMatch(/\p{Extended_Pictographic}/u);
      if (suggestion.route === 'daily_briefing') {
        expect(matchDeterministicRoute(suggestion.prompt)?.name, suggestion.label).toBe('daily_briefing');
        // Label cru colado também casa, pela defesa do normalize.
        expect(matchDeterministicRoute(suggestion.label)?.name, suggestion.label).toBe('daily_briefing');
      } else if (suggestion.route === 'alexa_help') {
        expect(matchAlexaHelp(suggestion.prompt), suggestion.label).not.toBeNull();
        expect(matchAlexaHelp(suggestion.label), suggestion.label).not.toBeNull();
      } else if (suggestion.route === 'store_help') {
        expect(matchStoreHelp(suggestion.prompt), suggestion.label).not.toBeNull();
        expect(matchStoreHelp(suggestion.label), suggestion.label).not.toBeNull();
      } else {
        expect(matchDeterministicRoute(suggestion.prompt), suggestion.label).toBeNull();
        expect(matchAlexaHelp(suggestion.prompt), suggestion.label).toBeNull();
        expect(matchStoreHelp(suggestion.prompt), suggestion.label).toBeNull();
      }
    }
  });

  it('intenção mista com emoji continua não interceptada', () => {
    expect(matchAlexaHelp('🎙️ Como criar pedidos pela Alexa? Mostre as entregas de amanhã.')).toBeNull();
    expect(matchAlexaHelp('🎙️ Como parear a Alexa e qual o resumo financeiro?')).toBeNull();
  });

  it('"Meu resumo", "resumo" e "como está hoje" são daily_briefing, inclusive com histórico', async () => {
    for (const message of ['Meu resumo', 'resumo', 'como está hoje']) {
      expect(matchDeterministicRoute(message)?.name, message).toBe('daily_briefing');
    }
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(request('Meu resumo', {
      history: [
        { role: 'user', text: '🎙️ Como criar pedidos e vincular minha voz pela Alexa?' },
        { role: 'assistant', text: 'erro anterior' },
      ],
      context: { screen: 'whatsapp', references: [] },
    }));
    expect(result.deterministicRoute).toBe('daily_briefing');
    expect(toolsExecutor.executeDailyBriefing).toHaveBeenCalledTimes(1);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('entregas com histórico atalham; financeiro com histórico não', async () => {
    expect(matchDeterministicRoute('entregas de hoje', { allowFinancial: false })?.name).toBe('query_orders_view');
    expect(matchDeterministicRoute('resumo financeiro', { allowFinancial: false })).toBeNull();
    expect(matchDeterministicRoute('resumo financeiro')?.name).toBe('get_financial_summary');
    const { deps, generateContent, toolsExecutor } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(request('resumo financeiro', {
      history: [{ role: 'user', text: 'e no mês passado?' }],
    }));
    expect(result.deterministicRoute).not.toBe('get_financial_summary');
    expect(toolsExecutor.executeFinancialSummary).not.toHaveBeenCalled();
    expect(generateContent).toHaveBeenCalled();
  });

  it('fail-fast: dois modelos suspensos retornam unavailable sem fetch', async () => {
    const mockFetch = vi.fn(async () => ({ ok: false, status: 503, text: async () => 'high demand' }));
    const client = new GeminiClient({
      apiKey: 'test-key',
      primaryModel: 'gemini-3.8-flash',
      fallbackModel: 'gemini-3.6-flash',
      fallbackModels: ['gemini-3.6-flash'],
      fetchFn: mockFetch,
    });
    for (let i = 0; i < 3; i++) {
      await client.generateContent({ contents: [] }).catch(() => {});
    }
    expect(client.isModelHealthy('gemini-3.8-flash')).toBe(false);
    expect(client.isModelHealthy('gemini-3.6-flash')).toBe(false);
    mockFetch.mockClear();
    const startedAt = Date.now();
    await expect(client.generateContent({ contents: [] })).rejects.toMatchObject({
      code: 'unavailable',
      attempts: [],
      providerAttempted: false,
    });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});
