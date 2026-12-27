/**
 * Cliente do Gemma 4 (Chat multi-turno com tools) na Cloudflare Workers AI - Luisices
 *
 * Chama o endpoint OpenAI-compatível (/ai/v1/chat/completions) com
 * `chat_template_kwargs: { enable_thinking: false }` SEMPRE desligado.
 *
 * Diferente do `GemmaVisionClient` (single-turn, sem tools), este cliente
 * aceita `messages` multi-turno (texto, `image_url`, `assistant.tool_calls`
 * e `role: "tool"`) e `tools` no formato OpenAI, devolvendo o corpo bruto
 * da resposta + `usage` normalizado + `attempts` sanitizados.
 *
 * O `usage` é extraído e anexado à `attempt` ANTES de qualquer `throw`
 * que rejeite o corpo (regra do PR #428): chamadas vazias ou truncadas
 * também são faturadas e não podem sumir da contabilidade do orçamento.
 */

const { GEMMA_CHAT_CONFIG } = require('./config');

function extractUsage(data) {
  const usage = data?.usage || {};
  const promptTokens = Number(usage.prompt_tokens || 0) || 0;
  const candidatesTokens = Number(usage.completion_tokens || 0) || 0;
  const totalTokens = Number(usage.total_tokens || 0) || (promptTokens + candidatesTokens);
  const usageKnown = Boolean(usage.total_tokens || usage.prompt_tokens || usage.completion_tokens);
  return {
    usageKnown,
    promptTokens,
    cachedContentTokens: 0,
    candidatesTokens,
    reasoningTokens: 0,
    totalTokens,
  };
}

class GemmaChatClient {
  constructor(options = {}) {
    this.apiToken = options.apiToken !== undefined
      ? options.apiToken
      : (process.env[GEMMA_CHAT_CONFIG.TOKEN_ENV] || '');
    this.accountId = options.accountId !== undefined
      ? options.accountId
      : (process.env[GEMMA_CHAT_CONFIG.ACCOUNT_ID_ENV] || '');
    this.model = options.model || GEMMA_CHAT_CONFIG.MODEL;
    this.timeoutMs = options.timeoutMs || GEMMA_CHAT_CONFIG.ATTEMPT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  isConfigured() {
    return Boolean(this.apiToken && this.accountId);
  }

  buildEndpoint() {
    return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.accountId)}/ai/v1/chat/completions`;
  }

  buildPayload({ messages, tools, toolChoice, maxTokens }) {
    const payload = {
      model: this.model,
      messages,
      max_tokens: maxTokens || GEMMA_CHAT_CONFIG.MAX_TOKENS,
      // SEMPRE desligado: com thinking ligado o reasoning consome o
      // orçamento de tokens, pode retornar content: null e a latência
      // salta de ~0,8s para ~19s.
      chat_template_kwargs: { enable_thinking: false },
    };
    if (Array.isArray(tools) && tools.length > 0) {
      payload.tools = tools;
      payload.tool_choice = toolChoice || 'auto';
    }
    return payload;
  }

  /**
   * Executa uma chamada de chat completion (com ou sem tools) no Gemma 4.
   * Qualquer falha (não configurado, HTTP, timeout, rede, JSON inválido,
   * finish_reason='length') lança erro com `attempts` e `providerAttempted`.
   */
  async generateChatCompletion(request = {}, options = {}) {
    const startedAt = Date.now();
    const effectiveTimeoutMs = options.timeoutMs || this.timeoutMs;
    const attempt = {
      model: this.model,
      provider: GEMMA_CHAT_CONFIG.PROVIDER,
      status: 'started',
      usageKnown: false,
    };

    const withAttempt = (error, status) => {
      attempt.status = status;
      attempt.durationMs = Date.now() - startedAt;
      error.attempts = [{ ...attempt }];
      error.providerAttempted = true;
      error.provider = GEMMA_CHAT_CONFIG.PROVIDER;
      return error;
    };

    if (!this.isConfigured()) {
      const err = new Error('Gemma Chat (Workers AI) não configurado: token ou account id ausentes.');
      err.code = 'failed-precondition';
      err.isNonRetryable = true;
      throw withAttempt(err, 'not_configured');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
    let resp;
    let data;
    let phase = 'request';
    try {
      resp = await this.fetchFn(this.buildEndpoint(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiToken}`,
        },
        body: JSON.stringify(this.buildPayload(request)),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        const err = new Error(`Workers AI error (Status ${resp.status}): ${String(errBody).slice(0, 300)}`);
        err.status = resp.status;
        throw withAttempt(err, `http_${resp.status}`);
      }

      phase = 'body';
      data = await resp.json();
    } catch (err) {
      if (err?.attempts) throw err;
      const isTimeout = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
      const wrapped = new Error(isTimeout
        ? `Gemma Chat excedeu o timeout de ${effectiveTimeoutMs}ms.`
        : `Falha ao chamar o Gemma Chat: ${err?.message || err}`);
      if (isTimeout) wrapped.code = 'deadline-exceeded';
      throw withAttempt(wrapped, isTimeout ? 'timeout' : (phase === 'body' ? 'invalid_api_json' : 'network_error'));
    } finally {
      clearTimeout(timeoutId);
    }

    const choice = data?.choices?.[0];
    const message = choice?.message;

    // Extrai e anexa `usage` ANTES de qualquer rejeição de corpo (PR #428).
    const usage = extractUsage(data);
    attempt.usageKnown = usage.usageKnown;
    Object.assign(attempt, {
      promptTokens: usage.promptTokens,
      cachedContentTokens: usage.cachedContentTokens,
      candidatesTokens: usage.candidatesTokens,
      reasoningTokens: usage.reasoningTokens,
      totalTokens: usage.totalTokens,
    });

    if (!message || typeof message !== 'object') {
      const err = new Error('O Gemma Chat não retornou choice/message válido.');
      throw withAttempt(err, 'empty_response');
    }

    if (choice.finish_reason === 'length') {
      const err = new Error('A resposta do Gemma Chat foi truncada (finish_reason=length).');
      throw withAttempt(err, 'truncated');
    }

    attempt.status = 'success';
    attempt.durationMs = Date.now() - startedAt;

    return {
      data,
      choice,
      message,
      finishReason: choice.finish_reason || 'stop',
      modelUsed: this.model,
      provider: GEMMA_CHAT_CONFIG.PROVIDER,
      durationMs: Date.now() - startedAt,
      tokens: {
        promptTokens: usage.promptTokens,
        cachedContentTokens: usage.cachedContentTokens,
        candidatesTokens: usage.candidatesTokens,
        reasoningTokens: usage.reasoningTokens,
        totalTokens: usage.totalTokens,
      },
      attempts: [{ ...attempt }],
    };
  }
}

module.exports = { GemmaChatClient, extractUsage };
