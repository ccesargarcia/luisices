import { describe, it, expect, vi, afterEach } from 'vitest';

const { GEMMA_CHAT_CONFIG, TIMEOUTS, isGemmaChatFlagOn } = require('../../../functions/ai/config');
const { GemmaChatClient } = require('../../../functions/ai/gemmaChatClient');
const {
  createChatProvider,
  convertGeminiSchemaToJsonSchema,
  translateGeminiToolsToOpenAi,
  translateGeminiPayloadToOpenAi,
  validateAndConvertMessage,
  aggregateFallbackTokens,
  aggregateErrorTokens,
} = require('../../../functions/ai/chatProvider');
const { createAiAgentChatHandler } = require('../../../functions/ai/handlers');
const { createAiServices } = require('../../../functions/ai/index');
const { TOOLS_DECLARATIONS } = require('../../../functions/ai/schemas');

function makeGemmaFetch(message: Record<string, unknown>, options: {
  finishReason?: string;
  usage?: Record<string, number> | null;
  status?: number;
} = {}) {
  const { finishReason = 'stop', usage = { prompt_tokens: 400, completion_tokens: 50, total_tokens: 450 }, status = 200 } = options;
  return vi.fn(async () => {
    if (status !== 200) {
      return {
        ok: false,
        status,
        text: async () => `erro ${status}`,
      };
    }
    const body: Record<string, unknown> = {
      choices: [{ message, finish_reason: finishReason }],
    };
    if (usage !== null) body.usage = usage;
    return {
      ok: true,
      status: 200,
      json: async () => body,
    };
  });
}

function makeGeminiResp(parts: Array<Record<string, unknown>>, tokens = {
  promptTokens: 500,
  cachedContentTokens: 0,
  candidatesTokens: 80,
  reasoningTokens: 0,
  totalTokens: 580,
}) {
  return {
    data: {
      candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
    },
    modelUsed: 'gemini-3.8-flash',
    provider: 'gemini-api',
    durationMs: 120,
    tokens,
    attempts: [{
      model: 'gemini-3.8-flash',
      provider: 'gemini-api',
      status: 'success',
      durationMs: 120,
      usageKnown: true,
      ...tokens,
    }],
    finishReason: 'STOP',
    isTruncated: false,
  };
}

function basePayload() {
  return {
    system_instruction: { parts: [{ text: 'Copiloto Luisices. pt-BR.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Oi, quero um rascunho.' }] },
    ],
    tools: [{
      function_declarations: [
        {
          name: 'extract_order_draft',
          description: 'Prepara rascunho; não salva.',
          parameters: {
            type: 'OBJECT',
            properties: {
              customerName: { type: 'STRING' },
              productSummary: { type: 'STRING' },
              quantity: { type: 'NUMBER' },
              totalPrice: { type: 'NUMBER' },
            },
            required: ['customerName', 'productSummary'],
          },
        },
        {
          name: 'query_orders_view',
          description: 'Busca pedidos.',
          parameters: {
            type: 'OBJECT',
            properties: {
              searchTerm: { type: 'STRING' },
              status: { type: 'STRING', enum: ['all', 'pending', 'in-progress', 'completed', 'cancelled'] },
            },
          },
        },
      ],
    }],
    generationConfig: { maxOutputTokens: 1536 },
  };
}

function makeBudgetMock() {
  return {
    reserveBudget: vi.fn(async (uid: string, amount: number) => ({ uid, reservedTokens: amount })),
    reconcileBudget: vi.fn(async () => undefined),
    releaseBudget: vi.fn(async () => undefined),
  };
}

describe('GEMMA_CHAT_CONFIG e flag', () => {
  it('flag GEMMA_CHAT_ENABLED é desligada por padrão e aceita true/1', () => {
    expect(isGemmaChatFlagOn({})).toBe(false);
    expect(isGemmaChatFlagOn({ GEMMA_CHAT_ENABLED: 'false' })).toBe(false);
    expect(isGemmaChatFlagOn({ GEMMA_CHAT_ENABLED: '0' })).toBe(false);
    expect(isGemmaChatFlagOn({ GEMMA_CHAT_ENABLED: 'true' })).toBe(true);
    expect(isGemmaChatFlagOn({ GEMMA_CHAT_ENABLED: '1' })).toBe(true);
    expect(isGemmaChatFlagOn({ GEMMA_CHAT_ENABLED: ' TRUE ' })).toBe(true);
    expect(GEMMA_CHAT_CONFIG.ATTEMPT_TIMEOUT_MS).toBe(18000);
    expect(GEMMA_CHAT_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS).toBe(2000);
  });
});

describe('Conversão de schema (Gemini → OpenAI)', () => {
  it('converte tipos MAIÚSCULOS recursivamente incluindo array items, enum e required', () => {
    const schema = {
      type: 'OBJECT',
      description: 'Pedido',
      properties: {
        name: { type: 'STRING', description: 'Nome' },
        status: { type: 'STRING', enum: ['pending', 'completed'] },
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              qty: { type: 'INTEGER' },
              price: { type: 'NUMBER' },
              gift: { type: 'BOOLEAN' },
            },
            required: ['qty'],
          },
        },
      },
      required: ['name'],
    };

    expect(convertGeminiSchemaToJsonSchema(schema)).toEqual({
      type: 'object',
      description: 'Pedido',
      properties: {
        name: { type: 'string', description: 'Nome' },
        status: { type: 'string', enum: ['pending', 'completed'] },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              qty: { type: 'integer' },
              price: { type: 'number' },
              gift: { type: 'boolean' },
            },
            required: ['qty'],
          },
        },
      },
      required: ['name'],
    });
  });

  it('converte TOOLS_DECLARATIONS reais mantendo filtro de admin (sem get_user_summary)', () => {
    const nonAdminDecls = TOOLS_DECLARATIONS.filter((t: { name: string }) => t.name !== 'get_user_summary');
    const { tools, declarationByName } = translateGeminiToolsToOpenAi({
      tools: [{ function_declarations: nonAdminDecls }],
    });
    expect(declarationByName.has('get_user_summary')).toBe(false);
    expect(declarationByName.has('daily_briefing')).toBe(true);
    expect(tools.length).toBe(nonAdminDecls.length);
    for (const tool of tools) {
      expect(tool.type).toBe('function');
      expect(tool.function.parameters.type).toBe('object');
    }
  });
});

describe('Tradução de mensagens (Gemini → OpenAI)', () => {
  it('traduz system_instruction, histórico multi-turno só texto e imagem inlineData', () => {
    const payload = {
      system_instruction: { parts: [{ text: 'Sistema' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Pergunta 1' }] },
        { role: 'model', parts: [{ text: 'Resposta 1' }] },
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } },
            { text: 'Analisa isso' },
          ],
        },
      ],
      tools: basePayload().tools,
      generationConfig: { maxOutputTokens: 1024 },
    };

    const result = translateGeminiPayloadToOpenAi(payload);
    expect(result).not.toBeNull();
    expect(result!.openAiRequest.messages).toEqual([
      { role: 'system', content: 'Sistema' },
      { role: 'user', content: 'Pergunta 1' },
      { role: 'assistant', content: 'Resposta 1' },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
          { type: 'text', text: 'Analisa isso' },
        ],
      },
    ]);
    expect(result!.openAiRequest.toolChoice).toBe('auto');
    expect(result!.openAiRequest.maxTokens).toBe(1024);
  });

  it('pareia tool_call_id em fila FIFO quando a mesma tool é chamada 2x na síntese', () => {
    const synthesisPayload = {
      system_instruction: { parts: [{ text: 'Sintetize.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Compara este mês vs mês passado.' }] },
        {
          role: 'model',
          parts: [
            { functionCall: { name: 'get_financial_summary', args: { period: 'month' } } },
            { functionCall: { name: 'get_financial_summary', args: { period: 'last_month_same_period' } } },
          ],
        },
        {
          role: 'user',
          parts: [
            { functionResponse: { name: 'get_financial_summary', response: { result: { completedVolume: 4200 } } } },
            { functionResponse: { name: 'get_financial_summary', response: { result: { completedVolume: 3500 } } } },
          ],
        },
      ],
      generationConfig: { maxOutputTokens: 768 },
    };

    const result = translateGeminiPayloadToOpenAi(synthesisPayload);
    expect(result).not.toBeNull();
    const msgs = result!.openAiRequest.messages;
    expect(msgs[2]).toMatchObject({
      role: 'assistant',
      tool_calls: [
        { id: 'call_1', function: { name: 'get_financial_summary' } },
        { id: 'call_2', function: { name: 'get_financial_summary' } },
      ],
    });
    expect(msgs[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      name: 'get_financial_summary',
      content: '{"completedVolume":4200}',
    });
    expect(msgs[4]).toEqual({
      role: 'tool',
      tool_call_id: 'call_2',
      name: 'get_financial_summary',
      content: '{"completedVolume":3500}',
    });
  });

  it('retorna null para part desconhecida ou functionResponse sem chamada correspondente', () => {
    expect(translateGeminiPayloadToOpenAi({
      contents: [{ role: 'user', parts: [{ unknownField: true }] }],
    })).toBeNull();

    expect(translateGeminiPayloadToOpenAi({
      contents: [{ role: 'user', parts: [{ functionResponse: { name: 'ghost', response: {} } }] }],
    })).toBeNull();
  });
});

describe('GemmaChatClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sempre envia chat_template_kwargs.enable_thinking = false', async () => {
    const fetchFn = makeGemmaFetch({ content: 'Oi!' });
    const client = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    const resp = await client.generateChatCompletion({
      messages: [{ role: 'user', content: 'Oi' }],
    });
    expect(resp.provider).toBe('cloudflare-workers-ai');
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it('anexa usage antes de lançar erro em resposta truncada (finish_reason=length)', async () => {
    const fetchFn = makeGemmaFetch(
      { content: 'Texto cortado...' },
      { finishReason: 'length', usage: { prompt_tokens: 300, completion_tokens: 150, total_tokens: 450 } },
    );
    const client = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    await expect(client.generateChatCompletion({ messages: [{ role: 'user', content: 'Oi' }] }))
      .rejects.toMatchObject({
        providerAttempted: true,
        attempts: [expect.objectContaining({ status: 'truncated', usageKnown: true, totalTokens: 450 })],
      });
  });
});

describe('Validação de resposta e tool_calls', () => {
  const { declarationByName } = translateGeminiToolsToOpenAi(basePayload());

  it('aceita tool_calls com content: null (Chamada A da sonda)', () => {
    const res = validateAndConvertMessage({
      content: null,
      tool_calls: [{
        id: 'call_a',
        type: 'function',
        function: {
          name: 'extract_order_draft',
          arguments: JSON.stringify({ customerName: 'Maria', productSummary: 'Topo Safari', quantity: 20, totalPrice: 300 }),
        },
      }],
    }, declarationByName);
    expect(res).toEqual({
      ok: true,
      parts: [{
        functionCall: {
          name: 'extract_order_draft',
          args: { customerName: 'Maria', productSummary: 'Topo Safari', quantity: 20, totalPrice: 300 },
        },
      }],
    });
  });

  it('rejeita tool fora de allowedToolNames, JSON inválido, não-objeto e campo required ausente', () => {
    expect(validateAndConvertMessage({
      content: null,
      tool_calls: [{ function: { name: 'get_user_summary', arguments: '{}' } }],
    }, declarationByName).ok).toBe(false);

    expect(validateAndConvertMessage({
      content: null,
      tool_calls: [{ function: { name: 'extract_order_draft', arguments: '{quebrado' } }],
    }, declarationByName).status).toBe('invalid_tool_args');

    expect(validateAndConvertMessage({
      content: null,
      tool_calls: [{ function: { name: 'query_orders_view', arguments: '["lista"]' } }],
    }, declarationByName).status).toBe('invalid_tool_args');

    expect(validateAndConvertMessage({
      content: null,
      tool_calls: [{ function: { name: 'extract_order_draft', arguments: JSON.stringify({ customerName: 'Maria' }) } }],
    }, declarationByName).status).toBe('invalid_tool_args');
  });

  it('rejeita texto vazio/null sem tool_calls', () => {
    expect(validateAndConvertMessage({ content: null }, declarationByName).status).toBe('empty_response');
    expect(validateAndConvertMessage({ content: '   ' }, declarationByName).status).toBe('empty_response');
  });
});

describe('createChatProvider: roteamento, fallback e contabilidade PR #428', () => {
  it('flag off ou sem credenciais: 0 fetch ao Gemma e delega direto ao Gemini', async () => {
    const fetchFn = vi.fn();
    const geminiClient = { generateContent: vi.fn(async () => makeGeminiResp([{ text: 'do Gemini' }])) };
    const gemmaClient = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });

    const disabledProvider = createChatProvider({ geminiClient, gemmaClient, enabled: false });
    const r1 = await disabledProvider.generateContent(basePayload());
    expect(r1.modelUsed).toBe('gemini-3.8-flash');
    expect(fetchFn).not.toHaveBeenCalled();

    const unconfiguredClient = new GemmaChatClient({ apiToken: '', accountId: 'acc', fetchFn });
    const unconfiguredProvider = createChatProvider({ geminiClient, gemmaClient: unconfiguredClient, enabled: true });
    await unconfiguredProvider.generateContent(basePayload());
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sucesso Gemma sem usage aplica UNKNOWN_USAGE_RESERVE_TOKENS (2000)', async () => {
    const fetchFn = makeGemmaFetch({ content: 'Resposta direta' }, { usage: null });
    const geminiClient = { generateContent: vi.fn() };
    const gemmaClient = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    const provider = createChatProvider({ geminiClient, gemmaClient, enabled: true });

    const resp = await provider.generateContent(basePayload());
    expect(resp.tokens.totalTokens).toBe(2000);
    expect(resp.attempts[0].usageKnown).toBe(false);
    expect(resp.attempts[0].provider).toBe('cloudflare-workers-ai');
    expect(geminiClient.generateContent).not.toHaveBeenCalled();
  });

  it('fallback Gemma (invalid_tool_args com usage) → Gemini soma os dois e preserva payload canônico', async () => {
    const payload = basePayload();
    const snapshot = JSON.stringify(payload);
    const fetchFn = makeGemmaFetch({
      content: null,
      tool_calls: [{ function: { name: 'extract_order_draft', arguments: '{invalido' } }],
    }, { usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 } });

    const geminiClient = {
      generateContent: vi.fn(async (received: unknown) => {
        expect(JSON.stringify(received)).toBe(snapshot);
        return makeGeminiResp([{ text: 'Salvo pelo Gemini' }]);
      }),
    };
    const gemmaClient = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    const provider = createChatProvider({ geminiClient, gemmaClient, enabled: true });

    const resp = await provider.generateContent(payload);
    expect(resp.tokens.totalTokens).toBe(340 + 580);
    expect(resp.attempts).toHaveLength(2);
    expect(resp.attempts[0]).toMatchObject({ provider: 'cloudflare-workers-ai', status: 'invalid_tool_args' });
    expect(resp.attempts[1]).toMatchObject({ provider: 'gemini-api', status: 'success' });
  });

  it('fallback Gemma (HTTP 500 sem usage) → Gemini soma reserva 2000 + Gemini', async () => {
    const fetchFn = makeGemmaFetch({}, { status: 500 });
    const geminiClient = { generateContent: vi.fn(async () => makeGeminiResp([{ text: 'Fallback' }])) };
    const gemmaClient = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    const provider = createChatProvider({ geminiClient, gemmaClient, enabled: true });

    const resp = await provider.generateContent(basePayload());
    expect(resp.tokens.totalTokens).toBe(2000 + 580);
  });

  it('falha dupla (Gemma + Gemini) agrega error.tokens e attempts corretamente', async () => {
    const fetchFn = makeGemmaFetch({ content: '' }, { usage: { prompt_tokens: 200, completion_tokens: 10, total_tokens: 210 } });
    const geminiErr: Error & { attempts?: unknown[] } = new Error('Gemini falhou');
    geminiErr.attempts = [{
      model: 'gemini-3.8-flash',
      provider: 'gemini-api',
      status: 'http_503',
      usageKnown: true,
      promptTokens: 100,
      cachedContentTokens: 0,
      candidatesTokens: 0,
      reasoningTokens: 0,
      totalTokens: 100,
    }];
    const geminiClient = { generateContent: vi.fn(async () => { throw geminiErr; }) };
    const gemmaClient = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    const provider = createChatProvider({ geminiClient, gemmaClient, enabled: true });

    await expect(provider.generateContent(basePayload())).rejects.toMatchObject({
      providerAttempted: true,
      tokens: expect.objectContaining({ totalTokens: 310 }),
      attempts: [
        expect.objectContaining({ provider: 'cloudflare-workers-ai', status: 'empty_response' }),
        expect.objectContaining({ provider: 'gemini-api', status: 'http_503' }),
      ],
    });

    expect(aggregateErrorTokens(
      [{ provider: 'cloudflare-workers-ai', usageKnown: false }],
      [{ provider: 'gemini-api', usageKnown: false }],
    )).toEqual({
      promptTokens: 0,
      cachedContentTokens: 0,
      candidatesTokens: 0,
      reasoningTokens: 0,
      totalTokens: 2000,
    });
    expect(aggregateFallbackTokens(
      [{ provider: 'cloudflare-workers-ai', usageKnown: false }],
      { tokens: { promptTokens: 10, cachedContentTokens: 0, candidatesTokens: 5, reasoningTokens: 0, totalTokens: 15 } },
    ).totalTokens).toBe(2015);
  });

  it('limita timeout do Gemma a 18s para sobrar janela dentro de CHAT_TOTAL_MS (48s)', async () => {
    const gemmaClient = {
      isConfigured: () => true,
      generateChatCompletion: vi.fn(async (_req: unknown, opts: { timeoutMs: number }) => {
        expect(opts.timeoutMs).toBe(18000);
        return {
          message: { content: 'ok' },
          modelUsed: GEMMA_CHAT_CONFIG.MODEL,
          durationMs: 10,
          tokens: { promptTokens: 10, cachedContentTokens: 0, candidatesTokens: 5, reasoningTokens: 0, totalTokens: 15 },
          attempts: [{ model: GEMMA_CHAT_CONFIG.MODEL, provider: 'cloudflare-workers-ai', status: 'success', usageKnown: true, promptTokens: 10, candidatesTokens: 5, totalTokens: 15 }],
        };
      }),
    };
    const geminiClient = { generateContent: vi.fn() };
    const provider = createChatProvider({ geminiClient, gemmaClient, enabled: true });
    await provider.generateContent(basePayload(), { totalTimeoutMs: TIMEOUTS.CHAT_TOTAL_MS });
    expect(gemmaClient.generateChatCompletion).toHaveBeenCalledTimes(1);
  });
});

describe('Integração createAiAgentChatHandler + synthesisError.tokens + createAiServices', () => {
  it('soma synthesisError.tokens no orçamento e preserva template determinístico', async () => {
    const budgetManager = makeBudgetMock();
    const synthesisErr: Error & { attempts?: unknown[]; tokens?: Record<string, number> } = new Error('Síntese falhou');
    synthesisErr.attempts = [{ model: GEMMA_CHAT_CONFIG.MODEL, provider: 'cloudflare-workers-ai', status: 'timeout', usageKnown: false }];
    synthesisErr.tokens = { promptTokens: 0, cachedContentTokens: 0, candidatesTokens: 0, reasoningTokens: 0, totalTokens: 2000 };

    const chatProvider = {
      generateContent: vi.fn()
        .mockResolvedValueOnce({
          ...makeGeminiResp([
            { functionCall: { name: 'query_customers', args: { searchTerm: 'Maria' } } },
            { functionCall: { name: 'query_customers', args: { searchTerm: 'João' } } },
          ], {
            promptTokens: 300,
            cachedContentTokens: 0,
            candidatesTokens: 40,
            reasoningTokens: 0,
            totalTokens: 340,
          }),
          modelUsed: GEMMA_CHAT_CONFIG.MODEL,
          provider: 'cloudflare-workers-ai',
        })
        .mockRejectedValueOnce(synthesisErr),
    };

    const handler = createAiAgentChatHandler({
      geminiClient: { generateContent: vi.fn() },
      chatProvider,
      repositories: { getCatalogKnowledge: vi.fn(async () => '') },
      toolsExecutor: {
        executeQueryCustomers: vi.fn(async ({ searchTerm }: { searchTerm: string }) => ({
          customers: [{ name: searchTerm, phone: '11999990000', city: 'SP' }],
          totalScoped: 10,
          totalFiltered: 1,
        })),
      },
      budgetManager,
      cache: null,
      db: null,
    });

    const resp = await handler({
      auth: { uid: 'u1' },
      authProfile: { role: 'admin', isActive: true, displayName: 'Caio' },
      data: { message: 'Preciso revisar o contexto de Maria e João antes do atendimento' },
    });

    expect(resp.success).toBe(true);
    expect(resp.synthesisUsed).toBe(false);
    expect(resp.modelUsed).toBe(GEMMA_CHAT_CONFIG.MODEL);
    expect(budgetManager.reconcileBudget).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'u1' }),
      2340,
    );
  });

  it('createAiServices expõe chatProvider e mantém compatibilidade sem secret provisionado', () => {
    const services = createAiServices(
      { firestore: () => null, auth: () => null },
      'gemini-key',
      { gemma: { apiToken: '', accountId: 'acc', chatEnabled: true } },
    );
    expect(services.chatProvider).toBeDefined();
    expect(services.chatProvider.gemmaActive).toBe(false);
  });

  it('settle da rodada 1 em falha dupla promove error.tokens quando maior que a reserva (5000 vs 2000)', async () => {
    const budgetManager = makeBudgetMock();
    const doubleErr: Error & { providerAttempted?: boolean; attempts?: unknown[]; tokens?: Record<string, number> } = new Error('Falha dupla');
    doubleErr.providerAttempted = true;
    doubleErr.attempts = [
      { model: GEMMA_CHAT_CONFIG.MODEL, provider: 'cloudflare-workers-ai', status: 'empty_response', usageKnown: true, totalTokens: 3200 },
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_503', usageKnown: true, totalTokens: 1800 },
    ];
    doubleErr.tokens = { promptTokens: 4000, cachedContentTokens: 0, candidatesTokens: 1000, reasoningTokens: 0, totalTokens: 5000 };

    const handler = createAiAgentChatHandler({
      geminiClient: { generateContent: vi.fn() },
      chatProvider: { generateContent: vi.fn(async () => { throw doubleErr; }) },
      repositories: { getCatalogKnowledge: vi.fn(async () => '') },
      toolsExecutor: {},
      budgetManager,
      cache: null,
      db: null,
    });

    await expect(handler({
      auth: { uid: 'u1' },
      authProfile: { role: 'admin', isActive: true, displayName: 'Caio' },
      data: { message: 'Me ajuda a pensar numa mensagem carinhosa' },
    })).rejects.toThrow('Falha dupla');

    expect(budgetManager.reconcileBudget).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'u1', reservedTokens: 2000 }),
      5000,
    );
  });

  it('settle da rodada 1 em falha dupla promove error.tokens quando menor que a reserva (310 vs 2000)', async () => {
    const budgetManager = makeBudgetMock();
    const doubleErr: Error & { providerAttempted?: boolean; attempts?: unknown[]; tokens?: Record<string, number> } = new Error('Falha dupla leve');
    doubleErr.providerAttempted = true;
    doubleErr.attempts = [
      { model: GEMMA_CHAT_CONFIG.MODEL, provider: 'cloudflare-workers-ai', status: 'empty_response', usageKnown: true, totalTokens: 210 },
      { model: 'gemini-3.8-flash', provider: 'gemini-api', status: 'http_503', usageKnown: true, totalTokens: 100 },
    ];
    doubleErr.tokens = { promptTokens: 300, cachedContentTokens: 0, candidatesTokens: 10, reasoningTokens: 0, totalTokens: 310 };

    const handler = createAiAgentChatHandler({
      geminiClient: { generateContent: vi.fn() },
      chatProvider: { generateContent: vi.fn(async () => { throw doubleErr; }) },
      repositories: { getCatalogKnowledge: vi.fn(async () => '') },
      toolsExecutor: {},
      budgetManager,
      cache: null,
      db: null,
    });

    await expect(handler({
      auth: { uid: 'u1' },
      authProfile: { role: 'admin', isActive: true, displayName: 'Caio' },
      data: { message: 'Me ajuda a pensar numa mensagem carinhosa' },
    })).rejects.toThrow('Falha dupla leve');

    expect(budgetManager.reconcileBudget).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'u1', reservedTokens: 2000 }),
      310,
    );
  });

  it('ciclo completo com createChatProvider real dentro do handler: rodada 1 Gemma → tools → síntese Gemma com tool_call_id FIFO', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchFn = vi.fn(async (_url: string, init: { body: string }) => {
      const parsed = JSON.parse(init.body);
      capturedBodies.push(parsed);
      if (capturedBodies.length === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  { id: 'orig_1', type: 'function', function: { name: 'query_customers', arguments: JSON.stringify({ searchTerm: 'Maria' }) } },
                  { id: 'orig_2', type: 'function', function: { name: 'query_customers', arguments: JSON.stringify({ searchTerm: 'João' }) } },
                ],
              },
            }],
            usage: { prompt_tokens: 400, completion_tokens: 50, total_tokens: 450 },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            finish_reason: 'stop',
            message: { content: 'Maria e João estão ativos em SP.' },
          }],
          usage: { prompt_tokens: 600, completion_tokens: 30, total_tokens: 630 },
        }),
      };
    });

    const geminiClient = { generateContent: vi.fn() };
    const gemmaClient = new GemmaChatClient({ apiToken: 'tok', accountId: 'acc', fetchFn });
    const realProvider = createChatProvider({ geminiClient, gemmaClient, enabled: true });
    const budgetManager = makeBudgetMock();

    const handler = createAiAgentChatHandler({
      geminiClient,
      chatProvider: realProvider,
      repositories: { getCatalogKnowledge: vi.fn(async () => '') },
      toolsExecutor: {
        executeQueryCustomers: vi.fn(async ({ searchTerm }: { searchTerm: string }) => ({
          customers: [{ name: searchTerm, phone: '11999990000', city: 'SP' }],
          totalScoped: 10,
          totalFiltered: 1,
        })),
      },
      budgetManager,
      cache: null,
      db: null,
    });

    const resp = await handler({
      auth: { uid: 'u1' },
      authProfile: { role: 'admin', isActive: true, displayName: 'Caio' },
      data: { message: 'Preciso revisar o contexto de Maria e João antes do atendimento' },
    });

    expect(resp.success).toBe(true);
    expect(resp.synthesisUsed).toBe(true);
    expect(resp.reply).toBe('Maria e João estão ativos em SP.');
    expect(resp.modelUsed).toBe(GEMMA_CHAT_CONFIG.MODEL);
    expect(geminiClient.generateContent).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(budgetManager.reconcileBudget).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'u1' }),
      450 + 630,
    );

    const synthesisMessages = capturedBodies[1].messages as Array<Record<string, unknown>>;
    const assistantMsg = synthesisMessages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
    const toolMsgs = synthesisMessages.filter((m) => m.role === 'tool');
    expect(assistantMsg?.tool_calls).toEqual([
      expect.objectContaining({ id: 'call_1', function: expect.objectContaining({ name: 'query_customers' }) }),
      expect.objectContaining({ id: 'call_2', function: expect.objectContaining({ name: 'query_customers' }) }),
    ]);
    expect(toolMsgs).toHaveLength(2);
    expect(toolMsgs[0]).toMatchObject({ role: 'tool', tool_call_id: 'call_1', name: 'query_customers' });
    expect(toolMsgs[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_2', name: 'query_customers' });
    expect(String(toolMsgs[0].content)).toContain('Maria');
    expect(String(toolMsgs[1].content)).toContain('João');
  });
});
