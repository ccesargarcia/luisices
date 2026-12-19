import { describe, expect, it, vi } from 'vitest';

const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { matchAlexaHelp, isAlexaInformationalQuestion } = require('../../../functions/ai/alexaHelp');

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
  return {
    deps: { repositories, geminiClient: { generateContent }, budgetManager, toolsExecutor: {} },
    generateContent,
    budgetManager,
    repositories,
  };
}

describe('Copiloto: FAQ determinística da Alexa', () => {
  it('frase exata do screenshot responde sem Gemini, budget ou catálogo', async () => {
    const { deps, generateContent, budgetManager, repositories } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(
      request('Como criar pedidos e vincular minha voz pela Alexa?'),
    );
    expect(result).toMatchObject({
      success: true, modelUsed: null, catalogLoaded: false, deterministicRoute: 'alexa_help',
    });
    expect(result.reply).toContain('Criar pedido pela Alexa');
    expect(result.reply).toContain('Configurações > Criação de Pedidos por Alexa');
    expect(result.reply).toContain('5 minutos');
    expect(result.reply).toContain('15 minutos');
    expect(generateContent).not.toHaveBeenCalled();
    expect(budgetManager.reserveBudget).not.toHaveBeenCalled();
    expect(repositories.getCatalogKnowledge).not.toHaveBeenCalled();
  });

  it('cobre parear, aprovar, validades e invocação', () => {
    expect(matchAlexaHelp('Como parear a Alexa?')?.topic).toBe('pairing');
    expect(matchAlexaHelp('Onde aprovo um pedido falado?')?.reply).toContain('Pedidos Falados Aguardando Sua Aprovação');
    expect(matchAlexaHelp('Quanto tempo vale o código de pareamento?')?.reply).toContain('5 minutos');
    expect(matchAlexaHelp('Qual a validade do rascunho da Alexa?')?.reply).toContain('15 minutos');
    expect(matchAlexaHelp('Quanto tempo vale a aprovação pelo aplicativo da Alexa?')?.reply).toContain('24 horas');
    expect(matchAlexaHelp('Qual é o nome de invocação da skill Alexa?')?.topic).toBe('invocation');
  });

  it('não intercepta status específico, erro ou ação', () => {
    for (const message of [
      'Minha voz já está vinculada na Alexa?',
      'Qual o status do meu pareamento Alexa?',
      'Como vincular minha voz se deu erro na Alexa?',
      'Aprova esse pedido falado para mim',
      'Cria um pedido para a Maria pela Alexa',
      'Como criar pedidos pela Alexa? Mostre as entregas de amanhã.',
      'Como parear a Alexa e qual o resumo financeiro?',
    ]) {
      expect(matchAlexaHelp(message), message).toBeNull();
    }
  });

  it('tela WhatsApp e histórico curto não bloqueiam a FAQ', async () => {
    const { deps, generateContent } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(request(
      'Como criar pedidos e vincular minha voz pela Alexa?',
      {
        history: [{ role: 'user', text: 'oi' }],
        context: { screen: 'whatsapp', references: [] },
      },
    ));
    expect(result.deterministicRoute).toBe('alexa_help');
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('pergunta informativa Alexa fora da FAQ não carrega catálogo', async () => {
    const message = 'Como configuro os produtos que a Alexa reconhece no catálogo?';
    expect(matchAlexaHelp(message)).toBeNull();
    expect(isAlexaInformationalQuestion(message)).toBe(true);
    const { deps, generateContent, repositories } = makeDeps();
    const result = await createAiAgentChatHandler(deps)(request(message));
    expect(result.catalogLoaded).toBe(false);
    expect(repositories.getCatalogKnowledge).not.toHaveBeenCalled();
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('telemetria estruturada não inclui prompt, uid nem dados do cliente', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { deps } = makeDeps();
      await createAiAgentChatHandler(deps)(request('Explique em uma frase o que você consegue fazer'));
      const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('copilot_chat'));
      expect(lines).toHaveLength(1);
      const telemetry = JSON.parse(lines[0]);
      expect(telemetry).toMatchObject({ event: 'copilot_chat', route: 'gemini', modelUsed: 'gemini-3.8-flash' });
      expect(telemetry.attempts[0]).toEqual({
        model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'success', durationMs: 12,
      });
      expect(lines[0]).not.toContain('admin-1');
      expect(lines[0]).not.toContain('Explique');
    } finally {
      info.mockRestore();
    }
  });
});
