/**
 * Cliente Resiliente da API Gemini - Luisices
 *
 * Gerencia chamadas HTTP seguras com fallback Gemini 3.x limitado por tempo,
 * circuit breaker por modelo, timeout compartilhado cobrindo body stream e
 * extração sanitizada de tokens.
 */

const { TIMEOUTS, MODEL_CONFIG, isSupportedGeminiModel } = require('./config');

// Estado compartilhado de falhas dos modelos no processo Node
const SHARED_MODEL_FAILURES = new Map(); // model -> { count, lastFailedAt }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isTransientStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

// Localizações Vertex documentadas para os modelos atuais. southamerica-east1
// não consta para 3.8/3.6 Flash; tentar ali só consome a janela da tentativa
// antes do fallback para a Gemini Developer API.
const VERTEX_SUPPORTED_LOCATIONS = {
  'gemini-3.8-flash': new Set(['global', 'us', 'eu', 'northamerica-northeast1', 'asia-northeast1']),
  'gemini-3.6-flash': new Set(['global', 'us', 'eu']),
};

function isVertexLocationSupported(model, location) {
  return VERTEX_SUPPORTED_LOCATIONS[model]?.has(location) === true;
}


function getFallbackDelayMs(baseMs, attempts, totalTimeoutMs, startTime) {
  const remainingBudget = Math.max(0, totalTimeoutMs - (Date.now() - startTime) - 1000);
  const exponentialDelay = baseMs * (2 ** Math.max(0, attempts - 1));
  const jitteredDelay = Math.floor(exponentialDelay * (0.75 + Math.random() * 0.5));
  return Math.min(jitteredDelay, remainingBudget);
}

class GeminiClient {
  constructor(options = {}) {
    this.apiKey = options.apiKey !== undefined ? options.apiKey : (process.env.GEMINI_API_KEY || '');
    this.primaryModel = options.primaryModel || MODEL_CONFIG.PRIMARY_CHAT_MODEL;
    this.fallbackModels = options.fallbackModels || (options.fallbackModel ? [options.fallbackModel] : (Array.isArray(MODEL_CONFIG.FALLBACK_CHAT_MODELS) ? MODEL_CONFIG.FALLBACK_CHAT_MODELS : [MODEL_CONFIG.FALLBACK_CHAT_MODEL].filter(Boolean)));
    this.fallbackModel = options.fallbackModel || this.fallbackModels[0] || MODEL_CONFIG.FALLBACK_CHAT_MODEL;
    this.modelFailures = SHARED_MODEL_FAILURES;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.vertexAi = options.vertexAi || null;
  }

  isModelHealthy(model) {
    const info = this.modelFailures.get(model);
    if (!info) return true;
    if (info.count >= MODEL_CONFIG.CIRCUIT_BREAKER_FAIL_THRESHOLD) {
      if (Date.now() - info.lastFailedAt < MODEL_CONFIG.CIRCUIT_BREAKER_COOLDOWN_MS) {
        return false; // Circuit aberto (em suspensão)
      }
      // Cooldown expirou, tenta reabilitar
      console.info(`[GeminiClient] Circuit breaker cooldown expirou para o modelo ${model}. Reabilitando modelo para nova tentativa.`);
      this.modelFailures.delete(model);
    }
    return true;
  }

  recordModelSuccess(model) {
    if (this.modelFailures.has(model)) {
      console.info(`[GeminiClient] Modelo ${model} restabelecido com sucesso. Resetando contador de falhas.`);
      this.modelFailures.delete(model);
    }
  }

  recordModelFailure(model, error) {
    const isFatalAuthError = error?.status === 401 || error?.status === 403;
    if (isFatalAuthError) return; // Erros de credenciais não são falha de saúde do modelo

    const current = this.modelFailures.get(model) || { count: 0, lastFailedAt: 0 };
    const nextCount = current.count + 1;
    this.modelFailures.set(model, {
      count: nextCount,
      lastFailedAt: Date.now(),
    });

    if (nextCount >= MODEL_CONFIG.CIRCUIT_BREAKER_FAIL_THRESHOLD) {
      console.warn(`[GeminiClient] Circuit breaker acionado para o modelo ${model} (${nextCount} falhas consecutivas). Suspenso por ${MODEL_CONFIG.CIRCUIT_BREAKER_COOLDOWN_MS / 1000}s.`);
    }
  }

  /**
   * Executa geração de conteúdo com política estrita de fallback
   */
  async generateContent(payload, options = {}) {
    const key = options.apiKey !== undefined ? options.apiKey : this.apiKey;
    const vertexCfg = options.vertexAi !== undefined ? options.vertexAi : this.vertexAi;
    if (!key && !vertexCfg) {
      const err = new Error('Chave GEMINI_API_KEY não configurada no ambiente.');
      err.code = 'failed-precondition';
      err.isNonRetryable = true;
      throw err;
    }

    const totalTimeoutMs = options.totalTimeoutMs || TIMEOUTS.CHAT_TOTAL_MS;
    const primaryAttemptTimeoutMs = options.primaryAttemptTimeoutMs || TIMEOUTS.CHAT_ATTEMPT_MS;
    const fallbackAttemptTimeoutMs = options.fallbackAttemptTimeoutMs || TIMEOUTS.CHAT_FALLBACK_ATTEMPT_MS;
    const fallbackDelayMs = options.fallbackDelayMs ?? TIMEOUTS.CHAT_FALLBACK_DELAY_MS;
    const startTime = Date.now();

    const configuredModels = [
      options.primaryModel || this.primaryModel,
      ...(options.fallbackModels || this.fallbackModels || [this.fallbackModel]),
    ].filter((m, i, arr) => Boolean(m) && arr.indexOf(m) === i);
    const unsupportedModels = configuredModels.filter((model) => !isSupportedGeminiModel(model));
    if (unsupportedModels.length > 0) {
      const err = new Error(`Modelos Gemini não utilizáveis no Luisices (somente Flash 3.x, sem Flash-Lite): ${unsupportedModels.join(', ')}.`);
      err.code = 'failed-precondition';
      err.isNonRetryable = true;
      throw err;
    }
    const candidateModels = configuredModels.filter((model) => this.isModelHealthy(model));

    if (candidateModels.length === 0) {
      // Fail-fast: com todos os modelos suspensos pelo circuit breaker,
      // repetir as tentativas só cobra do usuário a espera inteira de novo
      // num provedor já degradado. Erro imediato, sem fetch.
      const err = new Error('O Copiloto está temporariamente indisponível. Tente novamente em instantes.');
      err.code = 'unavailable';
      err.isNonRetryable = true;
      err.attempts = [];
      err.providerAttempted = false;
      throw err;
    }

    let lastError = null;
    let attempts = 0;
    const attemptLog = [];

    for (const model of candidateModels) {
      if (attempts > MODEL_CONFIG.MAX_FALLBACK_ATTEMPTS) break;
      attempts++;

      const elapsed = Date.now() - startTime;
      const remainingTime = totalTimeoutMs - elapsed;
      if (remainingTime <= 1000) {
        const timeoutErr = new Error(`Tempo total de execução excedido (${totalTimeoutMs}ms).`);
        timeoutErr.code = 'deadline-exceeded';
        timeoutErr.attempts = attemptLog;
        timeoutErr.providerAttempted = attemptLog.length > 0;
        throw timeoutErr;
      }

      const controller = new AbortController();
      const configuredAttemptTimeout = attempts === 1 ? primaryAttemptTimeoutMs : fallbackAttemptTimeoutMs;
      const perAttemptTimeout = Math.min(remainingTime, configuredAttemptTimeout || TIMEOUTS.FETCH_STREAM_MS || 35000);
      const timeoutId = setTimeout(() => controller.abort(), perAttemptTimeout);

      let url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const reqHeaders = {
        'Content-Type': 'application/json',
      };
      let usingVertex = false;
      const vertexLocation = vertexCfg?.location || 'southamerica-east1';
      const vertexSupported = Boolean(vertexCfg && vertexCfg.projectId && typeof vertexCfg.getAccessToken === 'function' && isVertexLocationSupported(model, vertexLocation));
      if (vertexCfg && !vertexSupported && !key) {
        const err = new Error(`Vertex AI não suporta ${model} em ${vertexLocation} e GEMINI_API_KEY não está configurada.`);
        err.code = 'failed-precondition';
        err.isNonRetryable = true;
        err.attempts = attemptLog;
        err.providerAttempted = attemptLog.length > 0;
        clearTimeout(timeoutId);
        throw err;
      }
      if (vertexSupported) {
        try {
          const accessToken = await vertexCfg.getAccessToken();
          const loc = vertexLocation;
          const hostPrefix = loc === 'global' ? 'aiplatform.googleapis.com' : `${loc}-aiplatform.googleapis.com`;
          url = `https://${hostPrefix}/v1/projects/${encodeURIComponent(vertexCfg.projectId)}/locations/${encodeURIComponent(loc)}/publishers/google/models/${model}:generateContent`;
          reqHeaders.Authorization = `Bearer ${accessToken}`;
          usingVertex = true;
        } catch (vertexTokenErr) {
          if (!key) throw vertexTokenErr;
          reqHeaders['x-goog-api-key'] = key;
        }
      } else {
        reqHeaders['x-goog-api-key'] = key;
      }

      const attemptStartedAt = Date.now();
      const attempt = { model, status: 'started', usageKnown: false, provider: usingVertex ? 'vertex-ai' : 'gemini-api' };
      let attemptRecorded = false;

      try {
        let resp = await this.fetchFn(url, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        // Se o Vertex AI regional rejeitar (ex.: API não habilitada ou modelo indisponível na região) e houver GEMINI_API_KEY, faz fallback imediato para a Gemini Developer API.
        if (usingVertex && !resp.ok && [401, 403, 404].includes(resp.status) && key) {
          attempt.vertexFallbackStatus = resp.status;
          attempt.provider = 'gemini-api';
          resp = await this.fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
        }

        // O timeout cobre tanto a resposta quanto o streaming do corpo HTTP
        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          const status = resp.status;
          const error = new Error(`Gemini API error (Status ${status}): ${errBody.slice(0, 300)}`);
          error.status = status;
          attempt.status = `http_${status}`;
          attempt.durationMs = Date.now() - attemptStartedAt;
          attemptRecorded = true;
          attemptLog.push({ ...attempt });

          // Classificação de erros fatais de autenticação que afetam toda a conta (401, 403)
          if (status === 401 || status === 403) {
            error.isNonRetryable = true;
            this.recordModelFailure(model, error);
            throw error;
          }

          // Repetir ou trocar modelo não corrige payloads inválidos nem erros
          // de cobrança. Evita chamadas redundantes e não marca o modelo como
          // indisponível por um erro causado pelo cliente.
          if ([400, 402, 422].includes(status)) {
            error.isNonRetryable = true;
            throw error;
          }

          // 404 pode indicar um modelo removido; erros transitórios aguardam
          // um backoff curto com jitter antes de tentar o próximo modelo.
          this.recordModelFailure(model, error);
          lastError = error;
          if (isTransientStatus(status) && attempts < candidateModels.length && fallbackDelayMs > 0) {
            const delay = getFallbackDelayMs(fallbackDelayMs, attempts, totalTimeoutMs, startTime);
            if (delay > 0) await sleep(delay);
          }
          continue;
        }

        const data = await resp.json();
        this.recordModelSuccess(model);

        // Validação da resposta
        const candidate = data?.candidates?.[0];
        if (!candidate) {
          const noCandidateErr = new Error('A API Gemini não retornou nenhum candidato de resposta.');
          attempt.status = 'empty_response';
          attempt.durationMs = Date.now() - attemptStartedAt;
          attemptRecorded = true;
          attemptLog.push({ ...attempt });
          this.recordModelFailure(model, noCandidateErr);
          lastError = noCandidateErr;
          continue;
        }

        const finishReason = candidate.finishReason;
        if (finishReason === 'SAFETY') {
          const safetyErr = new Error('A resposta foi bloqueada pelos filtros de segurança.');
          safetyErr.isBlocked = true;
          safetyErr.isNonRetryable = true;
          throw safetyErr;
        }

        const isTruncated = finishReason === 'MAX_TOKENS';

        // Extração de telemetria de tokens incluindo reasoning / thoughts (R14)
        const meta = data.usageMetadata || {};
        const promptTokens = meta.promptTokenCount || meta.promptTokens || 0;
        const candidatesTokens = meta.candidatesTokenCount || meta.candidatesTokens || 0;
        const reasoningTokens = meta.thoughtsTokenCount || meta.candidatesTokenDetails?.[0]?.thoughtsTokenCount || 0;
        const cachedContentTokens = Math.min(
          promptTokens,
          Math.max(0, Number(meta.cachedContentTokenCount || meta.cachedContentTokens || 0) || 0),
        );
        const totalTokens = meta.totalTokenCount || meta.totalTokens || (promptTokens + candidatesTokens + reasoningTokens);
        attempt.status = isTruncated ? 'truncated' : 'success';
        attempt.durationMs = Date.now() - attemptStartedAt;
        attempt.usageKnown = Boolean(meta.totalTokenCount || meta.totalTokens || promptTokens || candidatesTokens || reasoningTokens);
        Object.assign(attempt, { promptTokens, cachedContentTokens, candidatesTokens, reasoningTokens, totalTokens });
        attemptRecorded = true;
        attemptLog.push({ ...attempt });

        return {
          data,
          modelUsed: model,
          durationMs: Date.now() - startTime,
          tokens: {
            promptTokens,
            cachedContentTokens,
            candidatesTokens,
            reasoningTokens,
            totalTokens,
          },
          attempts: attemptLog,
          finishReason,
          isTruncated,
        };
      } catch (err) {
        if (!attemptRecorded) {
          attempt.status = err?.name === 'AbortError' || err?.code === 'ABORT_ERR' ? 'timeout' : 'network_or_parse_error';
          attempt.durationMs = Date.now() - attemptStartedAt;
          attemptLog.push({ ...attempt });
          attemptRecorded = true;
        }
        if (err.isNonRetryable) {
          err.attempts = attemptLog;
          err.providerAttempted = true;
          throw err;
        }

        const isTimeout = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
        if (isTimeout) {
          const timeoutErr = new Error(`Modelo ${model} excedeu timeout de ${perAttemptTimeout}ms`);
          timeoutErr.code = 'deadline-exceeded';
          this.recordModelFailure(model, timeoutErr);
          lastError = timeoutErr;
        } else {
          this.recordModelFailure(model, err);
          lastError = err;
        }

        const isNetworkFailure = err?.status === undefined && !err?.isNonRetryable;
        if ((isTimeout || isNetworkFailure) && attempts < candidateModels.length && fallbackDelayMs > 0) {
          const delay = getFallbackDelayMs(fallbackDelayMs, attempts, totalTimeoutMs, startTime);
          if (delay > 0) await sleep(delay);
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }

    const finalError = lastError || new Error('Nenhum modelo Gemini disponível respondeu com sucesso.');
    finalError.attempts = attemptLog;
    finalError.providerAttempted = attemptLog.length > 0;
    throw finalError;
  }
}

function resetModelFailures() {
  SHARED_MODEL_FAILURES.clear();
}

module.exports = {
  GeminiClient,
  isSupportedGeminiModel,
  isVertexLocationSupported,
  resetModelFailures,
};
