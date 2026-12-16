import { describe, expect, it, vi } from 'vitest';

const {
  COPILOT_SYSTEM_INSTRUCTION,
  COPILOT_PROMPT_MODULES,
  COPILOT_SYNTHESIS_INSTRUCTION,
  TOOLS_DECLARATIONS,
  selectCopilotPromptModules,
  buildCopilotSystemInstruction,
} = require('../../../functions/ai/schemas');
const { createAiAgentChatHandler, buildOperationalContext } = require('../../../functions/ai/handlers');
const { AiToolsExecutor } = require('../../../functions/ai/tools');

const adminScope = {
  uid: 'synthetic-admin',
  role: 'admin',
  active: true,
  isAdmin: true,
  isEmployee: false,
  isUser: false,
  canViewPricing: true,
  displayName: 'Caio Sintético',
  email: 'sintetico@example.invalid',
};

function handlerWithMock(calls: any[] = [], synthesis = 'Síntese sintética.') {
  const payloads: any[] = [];
  const generateContent = vi.fn(async (payload: any) => {
    payloads.push(payload);
    return {
      modelUsed: 'mock',
      tokens: { totalTokens: 10, cachedContentTokens: 0 },
      data: {
        candidates: [{
          content: {
            role: 'model',
            parts: payloads.length === 1
              ? (calls.length ? calls.map((functionCall) => ({ functionCall })) : [{ text: 'Resposta sintética.' }])
              : [{ text: synthesis }],
          },
        }],
      },
    };
  });
  const repositories = { getCatalogKnowledge: vi.fn(async () => 'Produto sintético') };
  const toolsExecutor = {
    executeQueryCustomers: vi.fn(async () => ({ customers: [], totalFiltered: 0 })),
    executeSearchGalleryPortfolio: vi.fn(async () => ({ items: [], totalFound: 0 })),
  };
  return {
    payloads,
    generateContent,
    repositories,
    handler: createAiAgentChatHandler({ repositories, toolsExecutor, geminiClient: { generateContent } }),
  };
}

const request = (message: string, history: any[] = [], authProfile: any = { role: 'admin', active: true, displayName: 'Caio Sintético' }) => ({
  auth: { uid: 'synthetic-admin' },
  authProfile,
  data: { message, history },
});

describe('Copiloto prompt PR 1', () => {
  it('mantém prompt principal operacional, sem módulos ocasionais e dentro do teto', () => {
    expect(COPILOT_SYSTEM_INSTRUCTION.length).toBeLessThanOrEqual(6300);
    expect(COPILOT_SYSTEM_INSTRUCTION).toContain('assistente operacional');
    expect(COPILOT_SYSTEM_INSTRUCTION).toContain('Comece pela conclusão');
    expect(COPILOT_SYSTEM_INSTRUCTION).toContain('Compare períodos equivalentes');
    expect(COPILOT_SYSTEM_INSTRUCTION).not.toContain('Alexa');
    expect(COPILOT_SYSTEM_INSTRUCTION).not.toContain('@luisices.com.br');
    expect(COPILOT_SYSTEM_INSTRUCTION).not.toContain('Lojinha Pública');
    expect(COPILOT_SYSTEM_INSTRUCTION).not.toContain('1–3 frases curtas');
  });

  it('seleciona módulos condicionais só quando relevantes', () => {
    expect(selectCopilotPromptModules('Como parear a Alexa?')).toEqual(['alexa']);
    expect(selectCopilotPromptModules('Como envio um e-mail corporativo?')).toEqual(['communicationStore']);
    expect(selectCopilotPromptModules('Como altero a vitrine da lojinha?')).toEqual(['communicationStore']);
    expect(selectCopilotPromptModules('Simula o preço com margem de 50%')).toEqual(['pricing']);
    expect(selectCopilotPromptModules('Quais são os preços das caixas?')).toEqual([]);
    expect(selectCopilotPromptModules('Quais pedidos vencem hoje?')).toEqual([]);
    expect(selectCopilotPromptModules('E quanto tempo tenho?', [
      { role: 'user', text: 'Como aprovo um pedido falado na Alexa?' },
      { role: 'model', text: 'Pelo aplicativo.' },
    ])).toEqual(['alexa']);
    expect(selectCopilotPromptModules('Quais pedidos vencem hoje?', [
      { role: 'user', text: 'Como parear a Alexa?' },
    ])).toEqual([]);
  });

  it('anexa módulo depois do prefixo principal estável', () => {
    const common = buildCopilotSystemInstruction('Quais pedidos vencem hoje?');
    const alexa = buildCopilotSystemInstruction('Como parear a Alexa?');
    expect(common).toBe(COPILOT_SYSTEM_INSTRUCTION);
    expect(alexa.startsWith(COPILOT_SYSTEM_INSTRUCTION)).toBe(true);
    expect(alexa).toContain(COPILOT_PROMPT_MODULES.alexa);
  });

  it('enxuga declarações sem mudar nomes/ordem nem expor aliases legados', () => {
    expect(TOOLS_DECLARATIONS.map((tool: any) => tool.name)).toEqual([
      'extract_order_draft',
      'generate_whatsapp_message',
      'query_customers',
      'calculate_pricing_estimate',
      'daily_briefing',
      'get_user_summary',
      'get_financial_summary',
      'query_orders_view',
      'search_gallery_portfolio',
    ]);
    const serialized = JSON.stringify(TOOLS_DECLARATIONS);
    expect(serialized.length).toBeLessThanOrEqual(3800);
    for (const alias of ['rawMaterialsCost', 'materialsCost', 'laborHours', 'targetMarginPercent']) {
      expect(serialized).not.toContain(alias);
    }
    expect(serialized).toContain('unitCostRaw');
    expect(serialized).toContain('laborTimeMinutes');
    expect(serialized).toContain('profitMarginPercent');
  });

  it('executor continua aceitando aliases legados fora da declaração', async () => {
    const executor = new AiToolsExecutor({ getPricingSettings: async () => ({}) });
    const result = await executor.executePricingEstimate({
      productName: 'Caixa sintética',
      quantity: 2,
      materialsCost: 10,
      laborHours: 1,
      targetMarginPercent: 50,
    }, adminScope);
    expect(result.inputs.rawMaterialsCost.value).toBe(5);
    expect(result.inputs.laborTimeMinutes.value).toBe(30);
    expect(result.inputs.profitMarginPercent.value).toBe(50);
  });

  it('monta contexto mínimo estruturado sem email, uid ou entidade inventada', () => {
    const context = buildOperationalContext(adminScope, {
      catalogLoaded: true,
      hasHistory: true,
      now: new Date('2026-12-15T23:54:00.000Z'),
    });
    expect(context).toContain('CONTEXTO OPERACIONAL');
    expect(context).toContain('Caio Sintético');
    expect(context).toContain('administrador; visão geral do ateliê');
    expect(context).toContain('America/Sao_Paulo');
    expect(context).toContain('amostra parcial carregada');
    expect(context).toContain('tela, entidade em foco e referências estruturadas não disponíveis');
    expect(context).not.toContain('sintetico@example.invalid');
    expect(context).not.toContain('synthetic-admin');
  });

  it('injeta contexto variável depois da mensagem e mantém prompt sem dados dinâmicos', async () => {
    const chat = handlerWithMock();
    await chat.handler(request('Qual o preço dos produtos do catálogo?'));
    const payload = chat.payloads[0];
    const userParts = payload.contents.at(-1).parts.map((part: any) => part.text);
    expect(payload.system_instruction.parts[0].text).toBe(buildCopilotSystemInstruction('Qual o preço dos produtos do catálogo?'));
    expect(payload.system_instruction.parts[0].text).not.toContain('Caio Sintético');
    expect(userParts[0]).toBe('Qual o preço dos produtos do catálogo?');
    expect(userParts[1]).toContain('Produto sintético');
    expect(userParts[2]).toContain('CONTEXTO OPERACIONAL');
    expect(userParts[2]).toContain('Caio Sintético');
  });

  it('não carrega módulo Alexa em pergunta operacional comum', async () => {
    const chat = handlerWithMock();
    await chat.handler(request('Quais clientes têm entrega pendente?'));
    expect(chat.payloads[0].system_instruction.parts[0].text).not.toContain('MÓDULO CONDICIONAL — ALEXA');
    expect(chat.repositories.getCatalogKnowledge).not.toHaveBeenCalled();
  });

  it('síntese usa instrução curta, sem repetir prompt principal', async () => {
    const chat = handlerWithMock([
      { name: 'query_customers', args: { searchTerm: 'Ana' } },
      { name: 'search_gallery_portfolio', args: { searchTerm: 'caixa' } },
    ]);
    await chat.handler(request('Procure a Ana e modelos de caixa'));
    expect(chat.payloads).toHaveLength(2);
    expect(chat.payloads[1].system_instruction.parts[0].text).toBe(COPILOT_SYNTHESIS_INSTRUCTION);
    expect(chat.payloads[1].system_instruction.parts[0].text.length).toBeLessThan(1000);
    expect(chat.payloads[1].system_instruction.parts[0].text).not.toContain('## Missão');
  });
});
