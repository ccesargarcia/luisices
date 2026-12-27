/**
 * Orquestração e adaptador de provedores do CHAT do Copiloto (Gemma 4 → Gemini).
 *
 * Mantém o payload canônico Gemini (`geminiPayload` e `synthesisPayload`)
 * como única fonte da verdade: traduz para OpenAI `/ai/v1/chat/completions`,
 * valida a resposta (incluindo `tool_calls`, `allowedToolNames`, `JSON.parse`
 * defensivo e campos `required`) e traduz de volta para o shape Gemini
 * (`data.candidates[0].content.parts`).
 *
 * Regras invariantes:
 * - Nunca muta o payload canônico recebido (nem entre rodadas nem no fallback).
 * - Com a flag desligada, sem token/account id ou com payload não traduzível,
 *   delega direto ao `geminiClient.generateContent` com zero fetch ao Gemma.
 * - Contabilidade de tokens segue exatamente a regra do PR #428
 *   (`storeVisionProvider.js`): usos conhecidos são somados campo a campo e
 *   perna Gemma sem uso conhecido recebe `UNKNOWN_USAGE_RESERVE_TOKENS`.
 */

const { TIMEOUTS, GEMMA_CHAT_CONFIG } = require('./config');
const { GemmaChatClient } = require('./gemmaChatClient');

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function convertGeminiSchemaToJsonSchema(schema) {
  if (!isPlainObject(schema)) {
    return { type: 'object', properties: {} };
  }
  const out = {};
  if (typeof schema.type === 'string' && schema.type.trim()) {
    out.type = schema.type.trim().toLowerCase();
  }
  if (typeof schema.description === 'string') {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum)) {
    out.enum = schema.enum.slice();
  }
  if (Array.isArray(schema.required)) {
    out.required = schema.required.slice();
  }
  if (isPlainObject(schema.properties)) {
    out.properties = {};
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      out.properties[key] = convertGeminiSchemaToJsonSchema(propSchema);
    }
  }
  if (isPlainObject(schema.items)) {
    out.items = convertGeminiSchemaToJsonSchema(schema.items);
  }
  return out;
}

function translateGeminiToolsToOpenAi(payload) {
  const toolEntries = Array.isArray(payload?.tools) ? payload.tools : [];
  const declarations = [];
  for (const entry of toolEntries) {
    if (Array.isArray(entry?.function_declarations)) {
      declarations.push(...entry.function_declarations);
    } else if (Array.isArray(entry?.functionDeclarations)) {
      declarations.push(...entry.functionDeclarations);
    }
  }

  const tools = [];
  const declarationByName = new Map();
  for (const decl of declarations) {
    if (!decl || typeof decl.name !== 'string' || !decl.name.trim()) continue;
    const parameters = convertGeminiSchemaToJsonSchema(decl.parameters || { type: 'OBJECT', properties: {} });
    declarationByName.set(decl.name, { decl, parameters });
    tools.push({
      type: 'function',
      function: {
        name: decl.name,
        description: decl.description || '',
        parameters,
      },
    });
  }

  return { tools, declarationByName };
}

function extractJoinedText(parts) {
  return parts
    .filter((p) => typeof p?.text === 'string' && p.text.length > 0)
    .map((p) => p.text)
    .join('\n');
}

function translateGeminiPayloadToOpenAi(payload) {
  if (!isPlainObject(payload) || !Array.isArray(payload.contents) || payload.contents.length === 0) {
    return null;
  }

  const messages = [];
  const sysParts = payload.system_instruction?.parts || payload.systemInstruction?.parts || [];
  if (Array.isArray(sysParts) && sysParts.length > 0) {
    for (const p of sysParts) {
      if (!isPlainObject(p) || typeof p.text !== 'string') return null;
    }
    const sysText = extractJoinedText(sysParts);
    if (sysText.trim()) {
      messages.push({ role: 'system', content: sysText });
    }
  }

  const pendingToolCallIds = new Map();
  let toolCallSeq = 0;

  for (const content of payload.contents) {
    if (!isPlainObject(content) || !Array.isArray(content.parts) || content.parts.length === 0) {
      return null;
    }
    const role = content.role === 'model' ? 'model' : (content.role === 'user' ? 'user' : null);
    if (!role) return null;

    if (role === 'model') {
      const textParts = [];
      const toolCalls = [];
      for (const part of content.parts) {
        if (!isPlainObject(part)) return null;
        if (part.functionCall && isPlainObject(part.functionCall)) {
          const name = part.functionCall.name;
          if (typeof name !== 'string' || !name.trim()) return null;
          toolCallSeq += 1;
          const id = `call_${toolCallSeq}`;
          const args = isPlainObject(part.functionCall.args) ? part.functionCall.args : {};
          toolCalls.push({
            id,
            type: 'function',
            function: {
              name,
              arguments: JSON.stringify(args),
            },
          });
          if (!pendingToolCallIds.has(name)) pendingToolCallIds.set(name, []);
          pendingToolCallIds.get(name).push(id);
        } else if (typeof part.text === 'string') {
          textParts.push(part);
        } else if (part.thought === true) {
          // Ignora partes de pensamento interno do Gemini ao traduzir pro Gemma.
          continue;
        } else {
          return null;
        }
      }
      if (toolCalls.length > 0) {
        messages.push({
          role: 'assistant',
          content: extractJoinedText(textParts),
          tool_calls: toolCalls,
        });
      } else {
        messages.push({
          role: 'assistant',
          content: extractJoinedText(textParts),
        });
      }
      continue;
    }

    // role === 'user'
    const hasFunctionResponse = content.parts.some((p) => isPlainObject(p) && p.functionResponse);
    if (hasFunctionResponse) {
      for (const part of content.parts) {
        if (!isPlainObject(part) || !isPlainObject(part.functionResponse)) return null;
        const fr = part.functionResponse;
        const name = fr.name;
        if (typeof name !== 'string' || !name.trim()) return null;
        const queue = pendingToolCallIds.get(name);
        if (!queue || queue.length === 0) return null;
        const toolCallId = queue.shift();
        const body = fr.response && Object.prototype.hasOwnProperty.call(fr.response, 'result')
          ? fr.response.result
          : (fr.response ?? {});
        messages.push({
          role: 'tool',
          tool_call_id: toolCallId,
          name,
          content: JSON.stringify(body),
        });
      }
      continue;
    }

    const contentParts = [];
    let hasImage = false;
    for (const part of content.parts) {
      if (!isPlainObject(part)) return null;
      if (isPlainObject(part.inlineData) && typeof part.inlineData.data === 'string' && part.inlineData.data) {
        hasImage = true;
        const mimeType = part.inlineData.mimeType || 'image/jpeg';
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:${mimeType};base64,${part.inlineData.data}` },
        });
      } else if (typeof part.text === 'string') {
        contentParts.push({ type: 'text', text: part.text });
      } else {
        return null;
      }
    }

    if (hasImage) {
      messages.push({ role: 'user', content: contentParts });
    } else {
      messages.push({
        role: 'user',
        content: contentParts.map((p) => p.text).join('\n'),
      });
    }
  }

  const { tools, declarationByName } = translateGeminiToolsToOpenAi(payload);
  const maxTokens = Number(payload.generationConfig?.maxOutputTokens) || GEMMA_CHAT_CONFIG.MAX_TOKENS;

  return {
    openAiRequest: {
      messages,
      tools: tools.length > 0 ? tools : undefined,
      toolChoice: tools.length > 0 ? 'auto' : undefined,
      maxTokens,
    },
    declarationByName,
  };
}

function validateAndConvertMessage(message, declarationByName) {
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];

  if (toolCalls.length > 0) {
    const parts = [];
    if (typeof message.content === 'string' && message.content.trim()) {
      parts.push({ text: message.content });
    }

    for (const tc of toolCalls) {
      const fn = tc?.function;
      const name = typeof fn?.name === 'string' ? fn.name.trim() : '';
      if (!name || !declarationByName.has(name)) {
        return { ok: false, status: 'invalid_tool_call', reason: `Tool não permitida ou inválida: ${name || '(vazia)'}` };
      }

      const rawArgs = fn.arguments;
      let parsedArgs;
      if (rawArgs === undefined || rawArgs === null || (typeof rawArgs === 'string' && !rawArgs.trim())) {
        parsedArgs = {};
      } else if (typeof rawArgs === 'string') {
        try {
          parsedArgs = JSON.parse(rawArgs);
        } catch {
          return { ok: false, status: 'invalid_tool_args', reason: `Argumentos JSON inválidos para ${name}` };
        }
      } else if (isPlainObject(rawArgs)) {
        parsedArgs = rawArgs;
      } else {
        return { ok: false, status: 'invalid_tool_args', reason: `Argumentos fora do formato objeto para ${name}` };
      }

      if (!isPlainObject(parsedArgs)) {
        return { ok: false, status: 'invalid_tool_args', reason: `Argumentos não são objeto simples para ${name}` };
      }

      const { parameters } = declarationByName.get(name);
      const requiredFields = Array.isArray(parameters?.required) ? parameters.required : [];
      for (const req of requiredFields) {
        if (!Object.prototype.hasOwnProperty.call(parsedArgs, req) || parsedArgs[req] === undefined || parsedArgs[req] === null) {
          return { ok: false, status: 'invalid_tool_args', reason: `Campo obrigatório '${req}' ausente em ${name}` };
        }
      }

      parts.push({ functionCall: { name, args: parsedArgs } });
    }

    return { ok: true, parts };
  }

  const text = message?.content;
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, status: 'empty_response', reason: 'O Gemma Chat retornou conteúdo vazio sem tool_calls.' };
  }

  return { ok: true, parts: [{ text }] };
}

function sumKnownUsage(attempts) {
  const totals = {
    promptTokens: 0,
    cachedContentTokens: 0,
    candidatesTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
  let anyKnown = false;
  for (const a of Array.isArray(attempts) ? attempts : []) {
    if (!a || !a.usageKnown) continue;
    anyKnown = true;
    totals.promptTokens += Number(a.promptTokens || 0) || 0;
    totals.cachedContentTokens += Number(a.cachedContentTokens || 0) || 0;
    totals.candidatesTokens += Number(a.candidatesTokens || 0) || 0;
    totals.reasoningTokens += Number(a.reasoningTokens || 0) || 0;
    totals.totalTokens += Number(a.totalTokens || 0) || 0;
  }
  return { totals, anyKnown };
}

function applyUnknownUsageReserve(resp) {
  const attempts = Array.isArray(resp?.attempts) ? resp.attempts : [];
  const lastAttempt = attempts[attempts.length - 1];
  const usageKnown = lastAttempt
    ? Boolean(lastAttempt.usageKnown)
    : (resp?.tokens?.totalTokens || 0) > 0;
  if (usageKnown || (resp?.tokens?.totalTokens || 0) > 0) return resp;
  const reserveTokens = GEMMA_CHAT_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS;
  return {
    ...resp,
    tokens: { ...resp.tokens, totalTokens: reserveTokens },
    attempts: attempts.map((a) => (
      a && a.status === 'success' ? { ...a, totalTokens: reserveTokens } : a
    )),
  };
}

function gemmaUsageTotals(attempts) {
  const { totals, anyKnown } = sumKnownUsage(attempts);
  if (!anyKnown) {
    return { ...totals, totalTokens: GEMMA_CHAT_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS };
  }
  return totals;
}

function aggregateFallbackTokens(gemmaAttempts, geminiResp) {
  const gemma = gemmaUsageTotals(gemmaAttempts);
  const g = geminiResp?.tokens || {};
  return {
    promptTokens: (Number(g.promptTokens || 0) || 0) + gemma.promptTokens,
    cachedContentTokens: (Number(g.cachedContentTokens || 0) || 0) + gemma.cachedContentTokens,
    candidatesTokens: (Number(g.candidatesTokens || 0) || 0) + gemma.candidatesTokens,
    reasoningTokens: (Number(g.reasoningTokens || 0) || 0) + gemma.reasoningTokens,
    totalTokens: (Number(g.totalTokens || 0) || 0) + gemma.totalTokens,
  };
}

function aggregateErrorTokens(gemmaAttempts, geminiAttempts) {
  const gemma = sumKnownUsage(gemmaAttempts);
  const gemini = sumKnownUsage(geminiAttempts);
  const totals = {
    promptTokens: gemma.totals.promptTokens + gemini.totals.promptTokens,
    cachedContentTokens: gemma.totals.cachedContentTokens + gemini.totals.cachedContentTokens,
    candidatesTokens: gemma.totals.candidatesTokens + gemini.totals.candidatesTokens,
    reasoningTokens: gemma.totals.reasoningTokens + gemini.totals.reasoningTokens,
    totalTokens: gemma.totals.totalTokens + gemini.totals.totalTokens,
  };
  const gemmaAttempted = Array.isArray(gemmaAttempts) && gemmaAttempts.length > 0;
  if (gemmaAttempted && !gemma.anyKnown) {
    totals.totalTokens += GEMMA_CHAT_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS;
  }
  return totals.totalTokens > 0 ? totals : null;
}

function createChatProvider({ geminiClient, gemmaClient, enabled = false } = {}) {
  if (!geminiClient || typeof geminiClient.generateContent !== 'function') {
    throw new Error('createChatProvider exige um geminiClient com generateContent.');
  }

  const gemma = gemmaClient || new GemmaChatClient({});
  const gemmaActive = Boolean(
    enabled
    && typeof gemma.generateChatCompletion === 'function'
    && typeof gemma.isConfigured === 'function'
    && gemma.isConfigured(),
  );

  async function generateContent(payload, options = {}) {
    if (!gemmaActive) {
      return geminiClient.generateContent(payload, options);
    }

    const translated = translateGeminiPayloadToOpenAi(payload);
    if (!translated) {
      return geminiClient.generateContent(payload, options);
    }

    const totalTimeoutMs = options.totalTimeoutMs || TIMEOUTS.CHAT_TOTAL_MS;
    const gemmaTimeoutMs = Math.min(
      GEMMA_CHAT_CONFIG.ATTEMPT_TIMEOUT_MS,
      Math.max(1000, totalTimeoutMs - 1000),
    );
    const startedAt = Date.now();
    let gemmaAttempts = [];

    try {
      const gemmaResp = await gemma.generateChatCompletion(translated.openAiRequest, {
        timeoutMs: gemmaTimeoutMs,
      });
      gemmaAttempts = gemmaResp.attempts || [];

      const converted = validateAndConvertMessage(gemmaResp.message, translated.declarationByName);
      if (!converted.ok) {
        const err = new Error(converted.reason);
        err.code = 'invalid-response';
        err.attempts = gemmaAttempts.map((a) => (
          a && a.status === 'success' ? { ...a, status: converted.status } : a
        ));
        err.providerAttempted = true;
        throw err;
      }

      const normalized = {
        data: {
          candidates: [{
            content: { role: 'model', parts: converted.parts },
            finishReason: 'STOP',
          }],
        },
        modelUsed: gemmaResp.modelUsed,
        provider: GEMMA_CHAT_CONFIG.PROVIDER,
        durationMs: gemmaResp.durationMs,
        tokens: gemmaResp.tokens,
        attempts: gemmaAttempts,
        finishReason: 'STOP',
        isTruncated: false,
      };
      return applyUnknownUsageReserve(normalized);
    } catch (gemmaErr) {
      gemmaAttempts = gemmaErr?.attempts || gemmaAttempts;
      const elapsedMs = Date.now() - startedAt;
      const remainingTotalMs = Math.max(1000, totalTimeoutMs - elapsedMs);
      const providerRemainingMs = TIMEOUTS.CHAT_TOTAL_MS - elapsedMs;
      const geminiWindowMs = Math.max(1000, Math.min(remainingTotalMs, providerRemainingMs));

      try {
        const geminiResp = await geminiClient.generateContent(payload, {
          ...options,
          totalTimeoutMs: geminiWindowMs,
        });
        return {
          ...geminiResp,
          tokens: aggregateFallbackTokens(gemmaAttempts, geminiResp),
          attempts: [...gemmaAttempts, ...(geminiResp.attempts || [])],
          chatFallback: {
            from: GEMMA_CHAT_CONFIG.PROVIDER,
            reason: gemmaAttempts[gemmaAttempts.length - 1]?.status || 'error',
          },
        };
      } catch (geminiErr) {
        const geminiAttempts = geminiErr?.attempts || [];
        geminiErr.attempts = [...gemmaAttempts, ...geminiAttempts];
        geminiErr.providerAttempted = true;
        const errorTokens = aggregateErrorTokens(gemmaAttempts, geminiAttempts);
        if (errorTokens && geminiErr && typeof geminiErr === 'object') {
          geminiErr.tokens = errorTokens;
        }
        throw geminiErr;
      }
    }
  }

  return { generateContent, gemmaActive };
}

module.exports = {
  createChatProvider,
  convertGeminiSchemaToJsonSchema,
  translateGeminiToolsToOpenAi,
  translateGeminiPayloadToOpenAi,
  validateAndConvertMessage,
  aggregateFallbackTokens,
  aggregateErrorTokens,
};
