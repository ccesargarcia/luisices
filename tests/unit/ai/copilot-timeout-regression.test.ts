import { afterEach, describe, expect, it, vi } from 'vitest';

const { TIMEOUTS } = require('../../../functions/ai/config');
const { GeminiClient, isVertexLocationSupported } = require('../../../functions/ai/geminiClient');

function okResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
    }),
  };
}

describe('Copiloto timeout de modelo', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('usa 23s + 250ms + 22s dentro do orçamento de 48s (margem para Vercel 60s)', () => {
    expect(TIMEOUTS.CHAT_TOTAL_MS).toBe(48000);
    expect(TIMEOUTS.CHAT_ATTEMPT_MS).toBe(23000);
    expect(TIMEOUTS.CHAT_FALLBACK_ATTEMPT_MS).toBe(22000);
    expect(TIMEOUTS.CHAT_ATTEMPT_MS + TIMEOUTS.CHAT_FALLBACK_DELAY_MS + TIMEOUTS.CHAT_FALLBACK_ATTEMPT_MS)
      .toBe(45250);
  });

  it('marca timeout final como deadline-exceeded com tentativas', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const fetchFn = vi.fn((_url: string, options: any) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }));
    const client = new GeminiClient({
      apiKey: 'test-key',
      primaryModel: 'gemini-3.7-flash',
      fallbackModels: ['gemini-3.5-flash'],
      fetchFn,
    });

    const promise = client.generateContent({ contents: [] });
    const assertion = expect(promise).rejects.toMatchObject({
      code: 'deadline-exceeded',
      message: 'Modelo gemini-3.5-flash excedeu timeout de 22000ms',
      attempts: [
        expect.objectContaining({ model: 'gemini-3.7-flash', status: 'timeout' }),
        expect.objectContaining({ model: 'gemini-3.5-flash', status: 'timeout' }),
      ],
    });
    await vi.advanceTimersByTimeAsync(45250);
    await assertion;
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('não tenta Vertex em southamerica-east1 para os modelos atuais', async () => {
    const getAccessToken = vi.fn(async () => 'vertex-token');
    const fetchFn = vi.fn(async () => okResponse());
    const client = new GeminiClient({
      apiKey: 'test-key',
      primaryModel: 'gemini-3.8-flash',
      fallbackModels: ['gemini-3.6-flash'],
      fetchFn,
      vertexAi: { projectId: 'project', location: 'southamerica-east1', getAccessToken },
    });

    const result = await client.generateContent({ contents: [] });

    expect(result.attempts[0].provider).toBe('gemini-api');
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(fetchFn.mock.calls[0][0]).toContain('generativelanguage.googleapis.com');
    expect(isVertexLocationSupported('gemini-3.8-flash', 'southamerica-east1')).toBe(false);
    expect(isVertexLocationSupported('gemini-3.6-flash', 'southamerica-east1')).toBe(false);
  });

  it('usa Vertex somente em localização suportada', async () => {
    const getAccessToken = vi.fn(async () => 'vertex-token');
    const fetchFn = vi.fn(async () => okResponse());
    const client = new GeminiClient({
      apiKey: 'test-key',
      primaryModel: 'gemini-3.8-flash',
      fallbackModels: ['gemini-3.6-flash'],
      fetchFn,
      vertexAi: { projectId: 'project', location: 'global', getAccessToken },
    });

    const result = await client.generateContent({ contents: [] });

    expect(result.attempts[0].provider).toBe('vertex-ai');
    expect(getAccessToken).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toContain('aiplatform.googleapis.com');
    expect(fetchFn.mock.calls[0][0]).toContain('/locations/global/');
  });
});
