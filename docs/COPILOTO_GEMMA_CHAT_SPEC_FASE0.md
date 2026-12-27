# Fase 0 — Especificação: Chat do Copiloto no Gemma 4 (Workers AI)

> **Status:** Spec para aprovação do Muse na ponte antes de qualquer código de produto.
> **Branch local:** `feat/copiloto-gemma-chat` (worktree `/home/hatch/workspace/luisices-gemma-chat`, base `origin/develop` `45b5407a`, pós-PR #430).
> **Regra de publicação:** trabalho local apenas nesta VM; revisão independente do Muse + aval do Caio antes de qualquer push/PR/merge.

---

## 1. Inventário completo de mecanismos (`aiChat`)

| Mecanismo | Localização exata (`origin/develop`) | Comportamento atual |
|---|---|---|
| Entrada callable | `functions/ai/callables.js:28-44` (`aiAgentChat`) | `timeoutSeconds: 120`, `memory: '1GiB'`, `maxInstances: 10`, `secrets: [GEMINI_API_KEY, ...copilotSaltSecrets]`. **Não** vincula `CLOUDFLARE_WORKERS_AI_TOKEN` ainda. |
| Wiring de serviços | `functions/ai/index.js:20-55` (`createAiServices`) | Injeta `geminiClient`, `repositories`, `toolsExecutor`, `budgetManager`, `cache`, `db` em `createAiAgentChatHandler`. |
| Desvios determinísticos | `functions/ai/handlers.js:818-1690` | FAQ (`alexa_help`, `store_help`, `team_help`), desambiguação, `matchDeterministicRoute`, planners (`Order`/`Customer`/`Catalog`/`Team`) e `planFinancialAnalysis`. **Imagem sempre pula** essas rotas (`!(image && image.base64)`). |
| Cache simétrico | `functions/ai/handlers.js:1692-1715` | Só hit quando `!hasImage && !hasHistory && !hasClientContext`. Só grava quando não houve tool nem dado dinâmico (`handlers.js:2002-2007`). |
| Reserva de orçamento | `functions/ai/handlers.js:1718-1729`, `functions/ai/budget.js` | Reserva fixa de `2000` tokens via `budgetManager.reserveBudget(scope.uid, 2000)` em paralelo com `getCatalogKnowledge` (se `catalogNeeded`). |
| Payload canônico (Rodada 1) | `functions/ai/handlers.js:1738-1810` | `system_instruction` (`buildCopilotSystemInstruction`), `contents` (histórico ≤6 msgs / ≤10.000 chars, **só texto**, papéis `user`/`model` + turno atual com `inlineData` ≤10MB opcional, `cleanMessage`, `catalogContext` opcional, `buildOperationalContext`), `tools: [{ function_declarations: activeDeclarations }]` (9 tools; `get_user_summary` excluída se `!scope.isAdmin`), `generationConfig: { maxOutputTokens: 1536, thinkingConfig: { thinkingLevel: 'LOW' } }`. |
| Ciclo de tools | `functions/ai/handlers.js:1822-1915` | `MAX_MODEL_ROUNDS = 2`, `MAX_TOOL_CALLS_PER_REQUEST = 4` (`config.js:163`). Extrai `functionCall` de `candidates[0].content.parts`, executa cada tool, produz `answers` (templates determinísticos) e `toolResults`. |
| Síntese (Rodada 2) | `functions/ai/handlers.js:1917-1975` | Opcional: roda se `(financialAnalysisIntent \|\| analyticalIntent \|\| (functionCalls.length > 1 && !containsFormattedResults)) && MAX_MODEL_ROUNDS > 1 && answers.length > 0 && structuredJson.length <= 8000 && remainingMs > 1000`. Payload: `COPILOT_SYNTHESIS_INSTRUCTION`, `[...contents, { ...candidate.content, role: 'model' }, { role: 'user', parts: functionResponseParts }]`, `maxOutputTokens: 768`. Falha cai silenciosamente nos templates determinísticos e soma `synthesisError.attempts`. |
| Reconciliação e falha | `functions/ai/handlers.js:573-582, 2010-2032` | Sucesso: `reconcileBudget(reservation, totalTokensConsumed)`. Erro: `settleFailedReservation` (se `knownTokens > 0`, reconcilia com `knownTokens`; senão, se `error.providerAttempted \|\| attempts.length > 0`, mantém `reservation.reservedTokens`; senão, `releaseBudget`). |
| Telemetria | `functions/ai/handlers.js:235-275` (`logCopilotTelemetry`) | Evento `copilot_chat` com `attempts` sanitizados (`model`, `provider`, `status`, `durationMs`), **sem PII**. |
| Timeouts | `functions/ai/config.js:14-17` | `CHAT_TOTAL_MS = 48000`, `CHAT_ATTEMPT_MS = 23000`, `CHAT_FALLBACK_ATTEMPT_MS = 22000`, `CHAT_FALLBACK_DELAY_MS = 250`. |
| Secrets | `functions/common/secrets.js:44-52` | `CLOUDFLARE_WORKERS_AI_TOKEN` já declarado com `defineSecret` somente em dev/emulador (`isDevOrEmulator`). |

---

## 2. Invariantes obrigatórios

1. **Fonte da verdade canônica:** o payload Gemini montado em `handlers.js` (`geminiPayload` e `synthesisPayload`) permanece a única fonte da verdade. O adaptador Gemma traduz **para** OpenAI `/ai/v1/chat/completions` e traduz a resposta **de volta** para `{ data: { candidates: [{ content: { role: 'model', parts }, finishReason }] }, tokens, attempts, modelUsed, provider }`. O frontend e os handlers de tool não mudam de contrato.
2. **Histórico nunca corrompido:**
   - Entre turnos: o histórico recebido do frontend contém apenas `{ role, text }`.
   - Intra-turno (rodada 1 → rodada 2): **nenhum** objeto mutado do formato OpenAI (`tool_calls`, `role: 'tool'`) entra em `contents` ou `geminiPayload`. Se a rodada 1 ou a rodada 2 cair no Gemini, o Gemini recebe o payload canônico intacto.
3. **Thinking sempre desligado no Gemma:** toda chamada do `GemmaChatClient` envia `chat_template_kwargs: { enable_thinking: false }`.
4. **Flag desligada por padrão:** `GEMMA_CHAT_ENABLED` (default `false`). Sem flag ligada, ou sem `CLOUDFLARE_WORKERS_AI_TOKEN`, ou sem `CLOUDFLARE_ACCOUNT_ID`, a chamada delega direto ao `geminiClient.generateContent` com zero fetch para a Cloudflare e zero alteração de comportamento.
5. **Segurança e permissão preservadas:** `activeDeclarations` já exclui `get_user_summary` para não-admin antes de chegar ao provedor. O adaptador também rejeita/não aceita qualquer `tool_call` cujo `name` não esteja na lista `activeDeclarations` enviada naquela rodada (trata como falha de contrato → fallback Gemini).

---

## 3. Regra de decisão de roteamento (por rodada)

### Entrada da decisão
Cada chamada do handler ao `chatProvider.generateContent(payload, options)` é uma rodada independente (Rodada 1 = `hasTools: true`; Rodada 2 síntese = `hasFunctionResponses: true`, sem `tools`).

### Regra (determinística)
1. **Desligado / não configurado:** se `!enabled || !gemmaClient.isConfigured()` → chama `geminiClient.generateContent(payload, options)` direto.
2. **Payload não traduzível:** se o tradutor Gemini→OpenAI falhar em mapear `contents`/`tools` (ex.: parte desconhecida) → chama `geminiClient.generateContent(payload, options)` direto.
3. **Rota primária (Gemma 4):** tenta `gemmaClient.generateChatCompletion(openAiPayload, { timeoutMs })`.
   - Timeout do Gemma: `GEMMA_CHAT_CONFIG.ATTEMPT_TIMEOUT_MS = 18000` (limitado a `Math.min(18000, Math.max(1000, remainingMs - 1000))` se `remainingMs` for menor).
   - **Por que 18s?** Dentro de `CHAT_TOTAL_MS = 48000`, sobram **30s** para o fallback Gemini na mesma rodada ou para a síntese — preservando a margem de 12s abaixo do `maxDuration = 60` da Vercel.
4. **Critérios de aceitação da resposta do Gemma (Rodada 1):**
   - HTTP 200 e JSON de API válido com `choices[0].message`.
   - `finish_reason` diferente de `'length'` (truncada = falha → fallback Gemini).
   - **Caso `tool_calls` presente e não vazio:**
     - `content: null` ou vazio é **VÁLIDO** (confirmado na Chamada A da sonda!).
     - Cada item deve ter `function.name` presente em `allowedToolNames` (extraído de `payload.tools[0].function_declarations`).
     - `function.arguments` deve ser string JSON parseável em objeto simples (ou objeto simples já parseado); se ausente/vazia em tool sem `required`, normaliza para `{}`; se inválida, array, primitivo ou faltar campo `required` da declaração → tentativa marcada como `invalid_tool_args` e fallback Gemini.
     - Gera `parts` com `{ functionCall: { name, args } }` (e preserva `text` se houver conteúdo não vazio antes, e `id` sintético ou real em metadado paralelo fora do shape Gemini para correlação intra-turno na síntese).
   - **Caso sem `tool_calls`:**
     - `message.content` deve ser string não vazia após `trim()` (se `null`/vazio → tentativa marcada como `empty_response` e fallback Gemini).
     - Gera `parts: [{ text }]`.
5. **Critérios de aceitação da resposta do Gemma (Rodada 2 — síntese):**
   - Deve correlacionar cada `functionResponse` do payload canônico com um `tool_call_id` sintético ou real no par `assistant.tool_calls` → `role: "tool"`.
   - `content` deve ser string não vazia e `finish_reason !== 'length'`.
   - Qualquer falha na síntese (timeout, HTTP, vazio, truncada) cai primeiro para o **Gemini** (se houver janela ≥ 1000ms) ou, se o handler já tratar `synthesisError`, preserva o **template determinístico** existente — nunca perde os dados reais das ferramentas.
6. **Condição de fallback por rodada:** qualquer falha/rejeição do Gemma na rodada → chama `geminiClient.generateContent(payload, { ...options, totalTimeoutMs: geminiWindowMs })`, onde:
   - `geminiWindowMs = Math.max(1000, Math.min(remainingTotalMs, providerBudgetRemainingMs))`.
   - `remainingTotalMs = Math.max(1000, totalTimeoutMs - elapsedMs)`.
   - `providerBudgetRemainingMs = TIMEOUTS.CHAT_TOTAL_MS - elapsedMs` (ou o teto passado em `options.totalTimeoutMs`).

---

## 4. Tradução de schema e mensagens

### 4.1 `TOOLS_DECLARATIONS` (Gemini → OpenAI)
Regra recursiva `convertGeminiSchemaToJsonSchema(schema)`:
- `type`: converte string para minúsculas (`'OBJECT'→'object'`, `'STRING'→'string'`, `'NUMBER'→'number'`, `'INTEGER'→'integer'`, `'BOOLEAN'→'boolean'`, `'ARRAY'→'array'`).
- `properties`: aplica recursivamente em cada propriedade.
- `items`: aplica recursivamente em schema de array.
- `enum`, `description`, `required`: preservados (cópia rasa/array).
- Wrapper OpenAI:
  ```js
  {
    type: 'function',
    function: {
      name: decl.name,
      description: decl.description,
      parameters: convertGeminiSchemaToJsonSchema(decl.parameters || { type: 'OBJECT', properties: {} }),
    },
  }
  ```
- `tool_choice`: `'auto'` quando `tools.length > 0`.

### 4.2 `contents` (Gemini → OpenAI `messages`)
1. `system_instruction.parts` → `{ role: 'system', content: joinedText }` (se não vazio).
2. Cada item de `contents`:
   - `role === 'user'` com `functionResponse` parts: emite **uma mensagem por part**:
     `{ role: 'tool', tool_call_id, name, content: JSON.stringify(part.functionResponse.response?.result ?? part.functionResponse.response ?? {}) }`.
   - `role === 'user'` normal (texto e/ou `inlineData`):
     - Só texto → `{ role: 'user', content: joinedText }` (mais compatível/enxuto).
     - Com `inlineData` → `{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:<mime>;base64,<data>' } }, { type: 'text', text: joinedText }] }`.
   - `role === 'model'` com `functionCall` parts:
     - Gera `tool_call_id` determinístico (`call_1`, `call_2`, …) ou usa `id` preservado na rodada 1.
     - Emite `{ role: 'assistant', content: textOrEmpty, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args || {}) } }] }`.
   - `role === 'model'` só texto → `{ role: 'assistant', content: joinedText }`.

> **Atenção à correlação de `tool_call_id`:** na síntese, os `functionResponse` parts seguem a mesma ordem de `structuredResults` / `functionCalls`. O tradutor pareia por ordem dentro do mesmo `name` (fila FIFO por `name`), garantindo `tool_call_id` exato mesmo quando a mesma tool é chamada 2 vezes na mesma rodada (ex.: `get_financial_summary` para dois períodos).

---

## 5. Contabilidade de tokens e orçamento (regra do PR #428)

Reutiliza **exatamente** a mesma regra consolidada no PR #428 (`storeVisionProvider.js`):
1. `GemmaChatClient` extrai `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`) e anexa à `attempt` (`usageKnown`, `promptTokens`, `cachedContentTokens: 0`, `candidatesTokens`, `reasoningTokens: 0`, `totalTokens`) **antes** de qualquer `throw` por `empty_response`, `truncated` ou `invalid_tool_args`.
2. **Sucesso direto do Gemma:** se `usageKnown === false` (nenhuma tentativa com uso conhecido), aplica reserva conservadora (`GEMMA_CHAT_CONFIG.UNKNOWN_USAGE_RESERVE_TOKENS = 2000`, mesmo valor passado a `reserveBudget`).
3. **Fallback Gemma → Gemini (sucesso):** `totalTokens = soma(usos conhecidos de Gemma) + (reserva se perna Gemma não tem nenhum uso conhecido) + tokens do Gemini`.
4. **Falha dupla (Gemma + Gemini):** anexa `error.tokens` com a mesma fórmula (conhecidos somados + reserva uma única vez se a perna Gemma não teve uso conhecido), e `error.attempts = [...gemmaAttempts, ...geminiAttempts]`, `error.providerAttempted = true`.
5. **Entre Rodada 1 e Rodada 2 (síntese):** `totalTokensConsumed` soma o `totalTokens` da rodada 1 + o `totalTokens` (ou `error.tokens` / reserva de perna com uso desconhecido) da rodada 2.
6. **Telemetria (`copilot_chat`):** `attempts` registra `provider: 'cloudflare-workers-ai'` para pernas Gemma e `provider: 'gemini-api'` / `'vertex-ai'` para pernas Gemini. `modelUsed` reflete o modelo que entregou a resposta final da rodada 1.

---

## 6. Arquivos previstos para a implementação (pós-aprovação da Fase 0)

| Arquivo | Mudança |
|---|---|
| `functions/ai/config.js` | `GEMMA_CHAT_CONFIG` (`ENABLED_ENV: 'GEMMA_CHAT_ENABLED'`, `ATTEMPT_TIMEOUT_MS: 18000`, `MAX_TOKENS: 1536`, `SYNTHESIS_MAX_TOKENS: 768`, `UNKNOWN_USAGE_RESERVE_TOKENS: 2000`) + `isGemmaChatFlagOn(env)`. |
| `functions/ai/gemmaChatClient.js` *(novo)* | `GemmaChatClient` (multi-turn, `tools`, `tool_calls`, `image_url`, `enable_thinking: false`, `usage` anexado antes de `throw`). **Não** altera `GemmaVisionClient`. |
| `functions/ai/chatProvider.js` *(novo)* | Conversor de schema, tradutor Gemini↔OpenAI (com fila FIFO de `tool_call_id`), validador de `tool_calls` (`allowedToolNames`, `JSON.parse`, `required`), orquestrador Gemma→Gemini por rodada e contabilidade de tokens (regra PR #428). |
| `functions/ai/index.js` | Injeta `chatProvider` (com `gemmaChatClient`, `geminiClient`, `enabled: isGemmaChatFlagOn()`) em `createAiAgentChatHandler` (mantendo compatibilidade quando `chatProvider` não é injetado em testes antigos). |
| `functions/ai/callables.js` | Vincula `cloudflareWorkersAiSecrets` em `aiAgentChat` (mesmo padrão seguro de `enrichmentCallables.js`) e passa `{ gemma: { apiToken } }` para `createAiServices`. |
| `functions/ai/handlers.js` | Troca chamadas diretas a `geminiClient.generateContent` dentro de `createAiAgentChatHandler` por `activeChatClient.generateContent` (`chatProvider || geminiClient`), somando `synthesisError.tokens` se presente. |
| `tests/unit/ai/gemma-chat.test.ts` *(novo)* | Testes fail-first + matriz adversarial completa (ver seção 7). |

> **Fora de escopo:** frontend, `GemmaVisionClient`, `storeVisionProvider.js`, rotas determinísticas, prompts principais, workflows de deploy e produção.

---

## 7. Plano de testes (fail-first + varredura adversarial)

1. **Conversão de schema (sem sonda):** recursão `OBJECT`/`STRING`/`NUMBER`/`ARRAY`, `required`, `enum`, `description`, `properties` vazio (`daily_briefing`), filtro de admin (`get_user_summary` ausente).
2. **Tradução de mensagens (sem sonda):** `system_instruction`, histórico multi-turno só texto, turno com `image_url` + texto, rodada 2 com 2 chamadas à mesma tool (`get_financial_summary` → fila FIFO de `tool_call_id`).
3. **Adaptador de resposta (sem sonda):**
   - `tool_calls` com `content: null` → shape Gemini com `functionCall` válido.
   - `tool_calls` com `arguments` inválido / não-objeto / faltando `required` / tool fora de `allowedToolNames` → rejeita e cai no Gemini.
   - `tool_calls` duplicadas / excesso de chamadas (handler aplica `slice(0, 4)`).
   - Texto puro com `content: null` / vazio / espaços → `empty_response` e fallback Gemini.
   - `finish_reason: 'length'` → `truncated` e fallback Gemini.
4. **Ciclo de vida e concorrência:**
   - Flag off / token ausente / account id ausente → 0 chamadas fetch ao Gemma, Gemini direto.
   - Fallback intra-turno na rodada 1 não corrompe `geminiPayload` passado ao Gemini.
   - Fallback intra-turno na rodada 2 (síntese) → Gemini ou template determinístico preservado.
   - Timeout do Gemma (18s) deixa janela ≥ 1s para o fallback dentro de `CHAT_TOTAL_MS` (48s).
5. **Contabilidade (regra PR #428):**
   - Sucesso Gemma com `usage` → soma real.
   - Sucesso Gemma sem `usage` → `UNKNOWN_USAGE_RESERVE_TOKENS` (2000).
   - Fallback Gemma (com `usage` antes do throw por truncamento/vazio/invalid_tool_args) + Gemini → soma dos dois.
   - Fallback Gemma (sem `usage`) + Gemini → reserva + tokens do Gemini.
   - Falha dupla (Gemma + Gemini) → `error.tokens` correto e `attempts` completo (conhecido soma; reserva entra 1× só).
   - Rodada 1 Gemma + Rodada 2 síntese (sucesso ou falha com `usage`).

---

## 8. Dependência da sonda (pendência explícita)

- **Confirmado via ponte (`my55ttqu-e56a6e10`, leitura parcial):**
  - **Chamada A** (`tools` + `image_url` + PT-BR, thinking off): **HTTP 200 em 1,60s**, `finish_reason: "tool_calls"`, `content: null`, chamou `extract_order_draft` com os 4 argumentos corretos (`customerName`, `productSummary`, `quantity`, `totalPrice`). `usage`: 474 in / 38 out = 512 tokens (~5,35 neurônios).
- **A confirmar na aprovação da Fase 0:** a leitura de `my55ttqu-e56a6e10` sofreu `IncompleteRead` no meio da resposta da ponte antes das **ressalvas da Chamada A** e dos resultados crus das **Chamadas B (síntese multi-turno)** e **C (negativo sem tool)**. Pedimos ao Muse reenviar/resumir apenas B, C e a ressalva de A junto com a aprovação da spec.
