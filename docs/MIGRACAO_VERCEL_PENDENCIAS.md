# 📋 Inventário e Pendências de Migração para a Vercel

Este documento consolida o estado atual da migração do ecossistema **Luisices** para a **Vercel**, separando o que já opera na Vercel, o que ainda falta migrar (em **Dev/Beta** e na **Produção**) e o que deve permanecer permanentemente no **Firebase / Google Cloud Platform (GCP)**.

> **Backlog executável e critérios de aceitação:** [spec.md](../specs/features/vercel-migration-roadmap/spec.md), [plan.md](../specs/features/vercel-migration-roadmap/plan.md) e [tasks.md](../specs/features/vercel-migration-roadmap/tasks.md).  
> **Guia operacional e runbook de rollback Dev/Beta:** [VERCEL_BETA_ROUTING.md](VERCEL_BETA_ROUTING.md).

---

## 1. Resumo Executivo (Estado em 01/12/2026)

### Já migrado na Vercel

- **Beta (projeto `luisices`):**
  - Frontend servido pela Vercel em `beta.luisices.com.br` e `loja.beta.luisices.com.br`.
  - Todas as 12 Serverless Functions (`api/*.ts`) publicadas em `gru1`.
  - Gateway Cloudflare isolado `functions-beta` (`api.beta.luisices.com.br`), incluindo servidor MCP e OAuth 2.1 públicos (`api/mcp-server.ts`).
  - **Paridade pendente de promoção manual do Beta:** as correções recentes já integradas em `develop` (`0ba69b1` onboarding por convite em `api/users-admin.ts`, `4719325` `T3` em `src/`, e `53e2a48` fallback `Sentry.startSpan` para evitar `HTTP 500` em `POST /mcp tools/list` e `tools/call`) aguardam promoção manual de um SHA completo de `develop` via [deploy-vercel-beta.yml](../.github/workflows/deploy-vercel-beta.yml) para chegarem ao projeto Vercel Beta (`luisices`).
- **Dev (projeto `luisices-dev`):**
  - Frontend servido pela Vercel nos 4 domínios com TLS ativo e DNS Cloudflare **DNS only (`proxied: false`)**:
    - `dev.luisices.com.br` via registros `A` (`216.198.79.1` e `64.29.17.1`), preservando `MX 10 receive-sae1.forge.rmta.net.`.
    - `loja.dev.luisices.com.br`, `catalogo.dev.luisices.com.br` e `lojinha.dev.luisices.com.br` via `CNAME` para `39b0e6ce7b5131f0.vercel-dns-017.com`.
  - Variável de repositório `DEV_FRONTEND_HOSTING_PROVIDER=vercel` ativa (o job de Firebase Hosting em [deploy-dev.yml](../.github/workflows/deploy-dev.yml) é pulado, com rollback rápido para `firebase`).
  - Todas as 12 Serverless Functions (`api/*.ts`) **e o servidor MCP/OAuth público (`api/mcp-server.ts`)** ativos via Worker `functions-dev` (`api.dev.luisices.com.br`), incluindo chamadas externas sem `Origin` (com rate limit por hash SHA-256 do Bearer) e as 2 chamadas residuais do frontend (`recordUserPasswordChange` e `sendWhatsAppDirectMessage`) migradas para `executeWithGcpFallback`.

---

## 2. Inventário Completo: Cloud Functions (`functions/index.js`) vs. Vercel (`api/`)

Em projetos Vite com pasta `api/`, cada arquivo sem prefixo `_` gera 1 Serverless Function pública na Vercel. Para respeitar o teto histórico de **12 Serverless Functions** do plano Hobby (`NO_MORE_FUNCTIONS`) e reduzir *cold starts*, as operações administrativas de UI foram consolidadas em **dispatchers de domínio**:

| Função Vercel (`api/*.ts`) | Escopo consolidado vs. Cloud Functions ([functions/index.js](../functions/index.js)) | Estado em Beta | Estado em Dev |
| :--- | :--- | :--- | :--- |
| [health.ts](../api/health.ts) | `GET /api/health` (diagnóstico Vercel `gru1`) | Ativo | Ativo |
| [gallery-media.ts](../api/gallery-media.ts) | `galleryMedia` | Ativo | Ativo |
| [public-catalog-products.ts](../api/public-catalog-products.ts) | `getPublicCatalogProducts` | Ativo | Ativo |
| [public-catalog-order.ts](../api/public-catalog-order.ts) | `submitPublicCatalogOrder` | Ativo | Ativo |
| [public-order-tracking.ts](../api/public-order-tracking.ts) | `getPublicOrderTracking` | Ativo | Ativo |
| [order-tracking.ts](../api/order-tracking.ts) | `createOrder`, `updateComplexOrder`, `calculateSuperfreteShipping`, `createSuperfreteLabel`, `create/list/revoke/deleteOrderTrackingLink*` | Ativo | Ativo |
| [ai-chat.ts](../api/ai-chat.ts) | `aiAgentChat`, `enrichGalleryItemWithAi`, `enrichStoreProductWithAi`, `getAiUsage` | Ativo | Ativo |
| [alexa.ts](../api/alexa.ts) | `getAlexaIntegrationStatus`, `approveAlexaPairing`, `setAlexaPermission`, `revokeAlexaBinding`, `toggleGlobalAlexaIntegration`, `approveAlexaDraft`, `cancelAlexaDraft` | Ativo | Ativo |
| [mcp-admin.ts](../api/mcp-admin.ts) | `getMcpSettingsStatus`, `createMcpApiKey`, `updateMcpApiKeyScopes`, `toggleMcpApiKey`, `revokeMcpApiKey`, `toggleGlobalMcp`, `setUserMcpEligibility`, `revokeMcpSession`, `getMcpAuditLogs`, `getMcpOpenApiSchema` | Ativo | Ativo |
| [communications-admin.ts](../api/communications-admin.ts) | 6 ações WhatsApp (`sendWhatsAppDirectMessage`, `deleteWhatsAppMessage`, `syncWhatsAppChatMessages`, `getWhatsAppInstanceStatus`, `markWhatsAppChatRead`, `ensureWhatsAppConversation`) + 2 E-mail (`sendCustomEmail`, `getEmailUsage`) | Ativo *(promoção Beta pendente para `T3` em `firebaseAiAgentService.ts`)* | Ativo (`T3` concluído) |
| [users-admin.ts](../api/users-admin.ts) | 15 ações de usuários, convites, senhas, sessões e claims | Ativo *(promoção Beta pendente para `0ba69b1` e `T3` em `AuthAction.tsx`)* | Ativo (`T3` e `sendVerificationEmail` concluídos) |
| [mcp-server.ts](../api/mcp-server.ts) | `chatGptToolsEndpoint` (`/.well-known/*`, `/oauth/*`, `/mcp`, `/openapi.json`, `/openapi.yaml`, `/tools/*`) | Ativo *(promoção Beta pendente para `53e2a48` — corrige `HTTP 500` em `POST /mcp tools/*` sem `@sentry/node`)* | Ativo (`T1`/`T2` + `53e2a48` concluídos em `gru1`) |

---

## 3. O que Ainda Falta Migrar e Concluir

### A. Prioridade Alta — Etapa 3 (Concluído em `develop`: `T1`, `T2`, `T3`; Pendente: `T4`, `T5` e promoção Beta)

| Item | Situação observada no código/infra | O que falta fazer | Task |
| :--- | :--- | :--- | :--- |
| **1. MCP / OAuth público de Dev (`api.dev.luisices.com.br`)** | **Concluído em `develop` (`4719325` + `53e2a48`):** [cloudflare/api-worker/src/index.js](../cloudflare/api-worker/src/index.js#L36-L50) encaminha `route.kind === 'mcp'` à Vercel (`luisices-dev`) mesmo sem `Origin`, [vercelGateway.js](../cloudflare/api-worker/src/vercelGateway.js#L141-L180) usa hash SHA-256 do `Authorization` em `VERCEL_MCP_LIMITER`, e [sentry.js](../functions/common/sentry.js#L5-L30) / [tracing.js](../functions/mcp/tracing.js#L25-L37) provêm fallback seguro de `startSpan` no runtime Vercel sem `@sentry/node`. | Executar promoção manual do novo SHA no projeto Vercel Beta (`luisices`) para levar o fix `53e2a48` ao `api.beta.luisices.com.br`, e confirmar conexão de usuário real no ChatGPT em Dev. | `T1` ✅, `T2` ✅ |
| **2. Chamada residual `recordUserPasswordChange`** | **Concluído em `develop` (`4719325`):** [AuthAction.tsx](../src/app/pages/AuthAction.tsx#L114-L125) agora usa `executeWithGcpFallback('usersAdmin', () => callBetaUsersApi('recordUserPasswordChange', {}), ...)` mantendo fallback `httpsCallable`. | Promover SHA atual de `develop` no projeto Vercel Beta. | `T3` ✅ |
| **3. Chamada residual `sendWhatsAppDirectMessage` (Copiloto)** | **Concluído em `develop` (`4719325`):** [firebaseAiAgentService.ts](../src/services/firebaseAiAgentService.ts#L116-L152) (usado em [AiCopilotSheet.tsx](../src/app/components/AiCopilotSheet.tsx#L144)) agora usa `executeWithGcpFallback('communicationsAdmin', ...)` via `/api/communications-admin` preservando `requestId` e fallback GCP. | Promover SHA atual de `develop` no projeto Vercel Beta. | `T3` ✅ |
| **4. Teste controlado de rollback Dev (`T10`)** | `T10` de [dev-vercel-hosting/tasks.md](../specs/features/dev-vercel-hosting/tasks.md) documenta a sequência `globalMode=gcp` + `VERCEL_API_ROUTING_ENABLED=false` + `DEV_FRONTEND_HOSTING_PROVIDER=firebase`, mas falta validação remota controlada pós-corte DNS. | Executar exercício de validação controlado (sem perda de estado) para comprovar retorno funcional de APIs, MCP e fallback sem erros. | `T4` |
| **5. CORS direto do Storage e promoção Beta em `main`** | (a) [storage.cors.dev.json](../storage.cors.dev.json) lista apenas `https://dev.luisices.com.br` e `https://beta.luisices.com.br`; (b) [deploy-vercel-beta.yml](../.github/workflows/deploy-vercel-beta.yml) precisa constar na branch padrão `main` para habilitar o gatilho manual `workflow_dispatch`, e o projeto Vercel Beta (`luisices`) aguarda promoção do SHA atualizado de `develop`. | Revisar necessidade de ampliar `storage.cors.dev.json` para `loja.dev`/`catalogo.dev`/`lojinha.dev`, incorporar `deploy-vercel-beta.yml` à `main` e promover Beta para o SHA validado em Dev. | `T5` |

---

### B. Prioridade Média / Decisão Futura — Etapa 4 (Produção: `luisices.com.br` e `api.luisices.com.br`)

Hoje a **Produção** segue integralmente no modelo clássico: frontend publicado no GitHub Pages ([deploy-production.yml](../.github/workflows/deploy-production.yml), monitorado por [monitor-github-pages-origin-tls.yml](../.github/workflows/monitor-github-pages-origin-tls.yml)) e backend 100% em Cloud Functions (`us-central1-papelaria-dashboard.cloudfunctions.net`) atrás do Worker `functions-prod` em [wrangler.toml](../cloudflare/api-worker/wrangler.toml).

Antes de migrar Produção para a Vercel, são obrigatórios:

1. **Gate comercial e de plano (`Hobby → Pro`):** a equipe `luisices` na Vercel está no plano **Hobby** (uso não comercial, sem SLA e teto de 12 Serverless Functions). Avaliar e aprovar upgrade para **Vercel Pro** antes de hospedar Produção (`T6`).
2. **Isolamento completo em projeto dedicado (`luisices-prod`):** criar projeto separado `luisices-prod` com `LUISICES_DEPLOYMENT_ENV=prod`, credenciais exclusivas de produção (`FIREBASE_SERVICE_ACCOUNT_PROD` e demais secrets de produção sem mistura com Dev/Beta) e workflow dedicado `deploy-vercel-production.yml` (`T7`).
3. **Suporte no cliente e gateway `functions-prod`:** estender [betaHost.ts](../src/app/utils/betaHost.ts) para reconhecer hosts de produção (`VITE_VERCEL_PROD_HOSTS`) apontando para `https://api.luisices.com.br`, adicionar `VERCEL_API_*` e rate limiters próprios em `[env.production]` de [cloudflare/api-worker/wrangler.toml](../cloudflare/api-worker/wrangler.toml), preservando rollback imediato via `VERCEL_API_ROUTING_ENABLED=false` e `globalMode=gcp` (`T8`).
4. **Auditoria e corte DNS de produção:** auditar previamente registros `MX`, SPF, DKIM e TLS de `luisices.com.br` e subdomínios, validar pré-corte na URL Vercel de produção, migrar DNS com **DNS only** preservando e-mails e reavaliar ou desativar `monitor-github-pages-origin-tls.yml` após o corte definitivo (`T9`).

---

### C. Fora de Escopo Permanente — O que NÃO Deve Ser Migrado para a Vercel

Os componentes abaixo devem permanecer no **Firebase / GCP e Cloudflare**, pelos motivos técnicos objetivos:

| Recurso | Arquivo / Camada | Por que manter fora da Vercel |
| :--- | :--- | :--- |
| **Webhook Inbound E-mail (Resend)** | `resendReceivingWebhook` ([functions/email/webhook.js](../functions/email/webhook.js)) | Webhook assíncrono acoplado ao fluxo de `MX` e download de anexos/corpos grandes diretamente para o Cloud Storage; não há ganho de latência de UI ao mover para Vercel. |
| **Webhook WhatsApp (Evolution API)** | `evolutionWhatsAppWebhook` ([functions/whatsapp/webhook.js](../functions/whatsapp/webhook.js)) | Receptor server-to-server de eventos em tempo real; manter próximo ao Firestore evita acoplamento ao gateway de UI e consumo de cota/slots na Vercel. |
| **Skill Amazon Alexa (Voz)** | `alexaWebhook` ([functions/index.js](../functions/index.js#L79)) | Endpoint público consumido pela Amazon Alexa com verificação de assinatura/certificado de requisição e fluxo de voz próprio, separado do painel administrativo (`/api/alexa`). |
| **Limpeza agendada de rascunhos** | `cleanupEmailDrafts` ([functions/email/cleanup.js](../functions/email/cleanup.js)) | Trigger `onSchedule` (Cloud Scheduler nativo do GCP). |
| **Dados, Regras, Auth e CDN de Mídia** | Firebase Auth, Firestore (`firestore.rules`, `firestore.indexes.json`), RTDB (`database.rules.json`), Storage (`storage.rules`) e Cloudflare CDN (`cdn*.luisices.com.br`) | Camada autoritativa de persistência, segurança e cache de borda já desacoplada dos servidores de aplicação. |

---

## 4. Impacto nas Integrações de IA (Copiloto Gemini e MCP / ChatGPT)

- **Copiloto (Google Gemini):**
  - Concluído em `develop` (`T3` — `4719325`): `firebaseAiAgentService.sendWhatsAppDirectMessage` (acionado via [AiCopilotSheet.tsx](../src/app/components/AiCopilotSheet.tsx#L144)) agora usa `POST /api/communications-admin` via `api.dev` (e `api.beta` após promoção Beta) com fallback automático ao GCP, mantendo `requestId` de idempotência e confirmação explícita no modal.
  - Prompts, as 9 ferramentas de function calling, limites de token/orçamento e o endpoint `POST /api/ai-chat` permanecem inalterados.
- **MCP / ChatGPT:**
  - Concluído em `develop` (`T1`/`T2` — `4719325` + `53e2a48`): o servidor MCP/OAuth 2.1 público de Dev em `https://api.dev.luisices.com.br` executa em [api/mcp-server.ts](../api/mcp-server.ts) na Vercel (`gru1`), inclusive para chamadas externas sem cabeçalho `Origin`, e o fix de fallback `Sentry.startSpan` (`53e2a48`) eliminou o `HTTP 500` em `tools/list` e `tools/call`.
  - Como `VERCEL_MCP_ORIGIN` e `VERCEL_MCP_DOMAIN` continuam exatamente `https://api.dev.luisices.com.br` / `api.dev.luisices.com.br`, **o ChatGPT não precisa de nova autorização** (diferentemente do que ocorreu no Beta quando o domínio mudou de `beta.luisices.com.br` para `api.beta.luisices.com.br`).
  - As regras de rate limiting (`VERCEL_MCP_LIMITER`, `120/min` por hash SHA-256 de credencial ou IP anônimo) e o segredo de borda (`x-vercel-edge-secret`) permanecem obrigatórios, mantendo retorno imediato ao `chatGptToolsEndpoint` quando `VERCEL_API_ROUTING_ENABLED=false` ou `VERCEL_MCP_ROUTING_ENABLED=false`.
  - **Paridade Beta:** `api.beta.luisices.com.br` já usa `api-beta-worker`, mas o runtime Vercel Beta (`luisices`) precisa de promoção manual de um SHA atual de `develop` (`>= 53e2a48`) para receber o fix `53e2a48` em `POST /mcp`.
