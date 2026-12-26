/**
 * Cliente do Gemma 4 na Cloudflare Workers AI - Luisices
 *
 * Chama o endpoint OpenAI-compatível (/ai/v1/chat/completions) com a imagem
 * como image_url data-URI e o thinking SEMPRE desligado
 * (chat_template_kwargs.enable_thinking=false): medido em 2026-12-26,
 * 0,6–0,9s com thinking off contra 18,9s com thinking on na mesma
 * pergunta visual.
 *
 * O retorno espelha o contrato do GeminiClient.generateContent
 * ({ data.candidates[0].content.parts[0].text, tokens, attempts,
 * modelUsed }) para o handler de enriquecimento consumir sem mudança, e
 * cada tentativa registra provider 'cloudflare-workers-ai' para a
 * telemetria/orçamento distinguirem a origem. Erros carregam `attempts` e
 * `providerAttempted`, como no GeminiClient, para a orquestração de
 * fallback e o settleFailedReservation se comportarem igual.
 */

const { GEMMA_CONFIG } = require('./config');

class GemmaVisionClient {
  constructor(options = {}) {
    this.apiToken = options.apiToken !== undefined
      ? options.apiToken
      : (process.env[GEMMA_CONFIG.TOKEN_ENV] || '');
    this.accountId = options.accountId !== undefined
      ? options.accountId
      : (process.env[GEMMA_CONFIG.ACCOUNT_ID_ENV] || '');
    this.model = options.model || GEMMA_CONFIG.MODEL;
    this.timeoutMs = options.timeoutMs || GEMMA_CONFIG.ATTEMPT_TIMEOUT_MS;
    this.maxTokens = options.maxTokens || GEMMA_CONFIG.MAX_TOKENS;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  isConfigured() {
    return Boolean(this.apiToken && this.accountId);
  }

  buildEndpoint() {
    return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.accountId)}/ai/v1/chat/completions`;
  }

  buildPayload({ promptText, imageBase64, mimeType }) {
    return {
      model: this.model,
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
          { type: 'text', text: promptText },
        ],
      }],
      max_tokens: this.maxTokens,
      // SEMPRE desligado: com thinking ligado o reasoning consome o
      // orçamento de tokens e a latência medida salta de ~0,8s para ~19s.
      chat_template_kwargs: { enable_thinking: false },
    };
  }

  /**
   * Executa uma chamada de visão e devolve o texto do modelo no contrato
   * do GeminiClient. Qualquer falha (não configurado, HTTP, timeout, rede,
   * resposta vazia ou truncada) lança erro com `attempts` preenchido.
   */
  async generateVisionText({ promptText, imageBase64, mimeType }) {
    const startedAt = Date.now();
    const attempt = {
      model: this.model,
      provider: GEMMA_CONFIG.PROVIDER,
      status: 'started',
      usageKnown: false,
    };
    const withAttempt = (error, status) => {
      attempt.status = status;
      attempt.durationMs = Date.now() - startedAt;
      error.attempts = [{ ...attempt }];
      error.providerAttempted = true;
      error.provider = GEMMA_CONFIG.PROVIDER;
      return error;
    };

    if (!this.isConfigured()) {
      const err = new Error('Gemma (Workers AI) não configurado: token ou account id ausentes.');
      err.code = 'failed-precondition';
      err.isNonRetryable = true;
      throw withAttempt(err, 'not_configured');
    }

    const controller = new AbortController();
    // O timeout cobre a resposta E a leitura do corpo, como no GeminiClient.
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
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
        body: JSON.stringify(this.buildPayload({ promptText, imageBase64, mimeType })),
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
      if (err?.attempts) throw err; // Já classificado acima (HTTP)
      const isTimeout = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
      const wrapped = new Error(isTimeout
        ? `Gemma excedeu o timeout de ${this.timeoutMs}ms.`
        : `Falha ao chamar o Gemma: ${err?.message || err}`);
      if (isTimeout) wrapped.code = 'deadline-exceeded';
      throw withAttempt(wrapped, isTimeout ? 'timeout' : (phase === 'body' ? 'invalid_api_json' : 'network_error'));
    } finally {
      clearTimeout(timeoutId);
    }

    const choice = data?.choices?.[0];
    const text = choice?.message?.content;

    // O `usage` é extraído e anexado à attempt ANTES de qualquer throw
    // que rejeite o corpo (achado do Codex, rodada 2 do PR #428): a
    // chamada truncada ou vazia também foi faturada, e descartar o uso
    // reportado aqui faria o agregador do fallback tratá-lo como
    // desconhecido e subcontar o orçamento com a reserva fixa. Sem
    // `usage` na resposta, a attempt segue com usageKnown=false e o
    // comportamento anterior (reserva no agregador) se mantém.
    const usage = data?.usage || {};
    const promptTokens = Number(usage.prompt_tokens || 0) || 0;
    const candidatesTokens = Number(usage.completion_tokens || 0) || 0;
    const totalTokens = Number(usage.total_tokens || 0) || (promptTokens + candidatesTokens);
    attempt.usageKnown = Boolean(usage.total_tokens || usage.prompt_tokens || usage.completion_tokens);
    Object.assign(attempt, {
      promptTokens,
      cachedContentTokens: 0,
      candidatesTokens,
      reasoningTokens: 0,
      totalTokens,
    });

    if (typeof text !== 'string' || !text.trim()) {
      const err = new Error('O Gemma não retornou conteúdo para a análise da imagem.');
      throw withAttempt(err, 'empty_response');
    }
    if (choice.finish_reason === 'length') {
      // JSON truncado no meio não é parseável: trata como falha para a
      // orquestração cair no Gemini em vez de entregar sugestão quebrada.
      const err = new Error('A resposta do Gemma foi truncada (finish_reason=length).');
      throw withAttempt(err, 'truncated');
    }

    attempt.status = 'success';
    attempt.durationMs = Date.now() - startedAt;

    return {
      data: {
        candidates: [{
          content: { parts: [{ text }] },
          finishReason: 'STOP',
        }],
      },
      modelUsed: this.model,
      provider: GEMMA_CONFIG.PROVIDER,
      durationMs: Date.now() - startedAt,
      tokens: {
        promptTokens,
        cachedContentTokens: 0,
        candidatesTokens,
        reasoningTokens: 0,
        totalTokens,
      },
      attempts: [{ ...attempt }],
      finishReason: 'STOP',
      isTruncated: false,
    };
  }
}

module.exports = { GemmaVisionClient };
