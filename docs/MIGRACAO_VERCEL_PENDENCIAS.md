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
  - **Paridade sincronizada (`f9eb93b`):** promoção manual do Beta concluída no run `46693855519`, levando ao projeto Vercel Beta (`luisices`) o onboarding por convite (`0ba69b1`), `T3` em `src/` (`4719325`), o fallback `Sentry.startSpan` em `POST /mcp` (`53e2a48`) e as restrições iniciais de Lojinha/Atendimento (`f9eb93b`).
- **Dev (projeto `luisices-dev`):**
  - Frontend servido pela Vercel nos 4 domínios com TLS ativo e DNS Cloudflare **DNS only (`proxied: false`)**:
    - `dev.luisices.com.br` via registros `A` (`216.198.79.1` e `64.29.17.1`), preservando `MX 10 receive-sae1.forge.rmta.net.`.
    - `loja.dev.luisices.com.br`, `catalogo.dev.luisices.com.br` e `lojinha.dev.luisices.com.br` via `CNAME` para `39b0e6ce7b5131f0.vercel-dns-017.com`.
  - Variável de repositório `DEV_FRONTEND_HOSTING_PROVIDER=vercel` ativa (o job de Firebase Hosting em [deploy-dev.yml](../.github/workflows/deploy-dev.yml) é pulado, com rollback rápido para `firebase`).
  - Todas as 12 Serverless Functions (`api/*.ts`) **e o servidor MCP/OAuth público (`api/mcp-server.ts`)** ativos via Worker `functions-dev` (`api.dev.luisices.com.br`), incluindo chamadas externas sem `Origin` (com rate limit por hash SHA-256 do Bearer) e as 2 chamadas residuais do frontend (`recordUserPasswordChange` e `sendWhatsAppDirectMessage`) migradas para `executeWithGcpFallback`.

---

## 2. Inventário Completo: Cloud Functions (`functions/index.js`) vs. Vercel (`api/`)

Em projetos Vite com pasta `api/`, cada arquivo sem prefixo `_` gera 1 Serverless Function pública na Vercel. Embora o antigo limite de **12 Serverless Functions** do plano Hobby já não exista mais na conta Vercel, as operações administrativas de UI seguem organizadas em **dispatchers de domínio** por escolha arquitetural (para reduzir *cold starts* e manter o acoplamento enxuto):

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
| [communications-admin.ts](../api/communications-admin.ts) | 6 ações WhatsApp (`sendWhatsAppDirectMessage`, `deleteWhatsAppMessage`, `syncWhatsAppChatMessages`, `getWhatsAppInstanceStatus`, `markWhatsAppChatRead`, `ensureWhatsAppConversation`) + 2 E-mail (`sendCustomEmail`, `getEmailUsage`) | Ativo (`f9eb93b`) | Ativo (`T3` concluído) |
| [users-admin.ts](../api/users-admin.ts) | 15 ações de usuários, convites, senhas, sessões e claims | Ativo (`f9eb93b`) | Ativo (`T3` e `sendVerificationEmail` concluídos) |
| [mcp-server.ts](../api/mcp-server.ts) | `chatGptToolsEndpoint` (`/.well-known/*`, `/oauth/*`, `/mcp`, `/openapi.json`, `/openapi.yaml`, `/tools/*`) | Ativo (`f9eb93b`) | Ativo (`T1`/`T2` + `53e2a48` concluídos em `gru1`) |

> A branch `fix/security-financial-write-authorization` acrescenta `softDeleteOrder` ao dispatcher `order-tracking.ts`; essa ação ainda não está incluída nos estados remotos acima.

---

## 3. O que Ainda Falta Migrar e Concluir

### A. Prioridade Alta — Etapa 3 (Concluído em `develop`: `T1`, `T2`, `T3`, `T4`; Pendente: `T5`)

| Item | Situação observada no código/infra | O que falta fazer | Task |
| :--- | :--- | :--- | :--- |
| **1. MCP / OAuth público de Dev (`api.dev.luisices.com.br`)** | **Concluído em `develop` (`4719325` + `53e2a48`) e Beta (`f9eb93b`):** [cloudflare/api-worker/src/index.js](../cloudflare/api-worker/src/index.js#L36-L50) encaminha `route.kind === 'mcp'` à Vercel (`luisices-dev`) mesmo sem `Origin`, [vercelGateway.js](../cloudflare/api-worker/src/vercelGateway.js#L141-L180) usa hash SHA-256 do `Authorization` em `VERCEL_MCP_LIMITER`, e [sentry.js](../functions/common/sentry.js#L5-L30) / [tracing.js](../functions/mcp/tracing.js#L25-L37) provêm fallback seguro de `startSpan` no runtime Vercel sem `@sentry/node`. | Confirmar uso contínuo por usuário real no ChatGPT em Dev/Beta. | `T1` ✅, `T2` ✅ |
| **2. Chamada residual `recordUserPasswordChange`** | **Concluído em `develop` (`4719325`) e Beta (`f9eb93b`):** [AuthAction.tsx](../src/app/pages/AuthAction.tsx#L114-L125) agora usa `executeWithGcpFallback('usersAdmin', () => callBetaUsersApi('recordUserPasswordChange', {}), ...)` mantendo fallback `httpsCallable`. | Concluído em Dev e Beta. | `T3` ✅ |
| **3. Chamada residual `sendWhatsAppDirectMessage` (Copiloto)** | **Concluído em `develop` (`4719325`) e Beta (`f9eb93b`):** [firebaseAiAgentService.ts](../src/services/firebaseAiAgentService.ts#L116-L152) (usado em [AiCopilotSheet.tsx](../src/app/components/AiCopilotSheet.tsx#L144)) agora usa `executeWithGcpFallback('communicationsAdmin', ...)` via `/api/communications-admin` preservando `requestId` e fallback GCP. | Concluído em Dev e Beta. | `T3` ✅ |
| **4. Teste controlado de rollback Dev (`T10`)** | **Concluído em `develop` (01/12/2026):** teste remoto controlado em `functions-dev` comprovou `VERCEL_API_ROUTING_ENABLED=false` devolvendo `HTTP 503` (`vercel-disabled`) em `/api/health` e `/api/public-catalog-products` e `POST /mcp initialize` (`200`, sem `x-vercel-id`) direto no GCP, com restauração completa via `deploy-cloudflare.yml` (run `46695795562`); `storeSettings/public.backendRouting` validado em `tests/unit/backend-routing.test.ts` (`globalMode: 'vercel'`). | Alternância manual de `globalMode=gcp` no painel administrativo permanece opcional para inspeção visual. | `T4` ✅ |
| **5. CORS direto do Storage e workflow Beta em `main`** | (a) [storage.cors.dev.json](../storage.cors.dev.json) lista apenas `https://dev.luisices.com.br` e `https://beta.luisices.com.br`; (b) [deploy-vercel-beta.yml](../.github/workflows/deploy-vercel-beta.yml) precisa constar na branch padrão `main` para habilitar o gatilho manual `workflow_dispatch` na UI do GitHub Actions. | Revisar necessidade de ampliar `storage.cors.dev.json` para `loja.dev`/`catalogo.dev`/`lojinha.dev` e incorporar `deploy-vercel-beta.yml` à `main`. | `T5` |

---

### B. Prioridade Média / Decisão Futura — Etapa 4 (Produção: `luisices.com.br` e `api.luisices.com.br`)

Hoje a **Produção** não usa Vercel: o frontend estático (`luisices.com.br` e `www`) é publicado via **Cloudflare Workers Static Assets** (`cloudflare/frontend-worker/`, workflow [deploy.yml](../.github/workflows/deploy.yml) chamado por [deploy-production.yml](../.github/workflows/deploy-production.yml)), com **leituras Edge-Native na Cloudflare** para 3 rotas específicas e o restante das operações em **Cloud Functions** (`us-central1-papelaria-dashboard.cloudfunctions.net`) atrás do Worker `functions-prod` em [wrangler.toml](../cloudflare/api-worker/wrangler.toml):

- **Leituras & Tracking Admin Edge-Native em Produção (`functions-prod` / `api.luisices.com.br`):** [cloudflare/api-worker/src/index.js](../cloudflare/api-worker/src/index.js) atende diretamente na borda `GET|HEAD /api/health`, `/api/public-catalog-products`, `/api/public-order-tracking` (protegido por `PUBLIC_ORDER_TRACKING_LIMITER`), `/api/gallery-media` e `POST /api/tracking-admin` ([edgeTrackingAdmin.js](../cloudflare/api-worker/src/edgeTrackingAdmin.js), requerendo `ORDER_TRACKING_ENCRYPTION_KEY`) usando `FIREBASE_SERVICE_ACCOUNT_JSON` (provisionado por [deploy-cloudflare.yml](../.github/workflows/deploy-cloudflare.yml)). Sem essas credenciais ou em indisponibilidade da borda (`503`/`404`/rede), o frontend ([backendRoutingService.ts](../src/services/backendRoutingService.ts)) faz fallback automático para as Cloud Functions GCP.
- **Operações em Cloud Functions (sem Vercel):** todas as mutações, rotas administrativas, webhooks, MCP/OAuth e callables fora dessas 3 leituras Edge-Native continuam **100% em Cloud Functions** (`us-central1-papelaria-dashboard.cloudfunctions.net`).
- **Rollback em Produção sem redeploy:** no painel [BackendRoutingSettingsSection.tsx](../src/app/components/settings/BackendRoutingSettingsSection.tsx) (`storeSettings/backendRouting`), alternar `globalMode` para `'gcp'` ou definir override `'gcp'` individual para `publicCatalogProducts`, `publicOrderTracking` ou `galleryMedia` reverte imediatamente a respectiva leitura de Produção para o GCP (`resolveEffectiveProductionProvider`); as demais rotas permanecem sempre GCP independentemente dessas chaves.

Antes de migrar as demais APIs ou o frontend de Produção para a Vercel, continuam obrigatórios:

1. **Gate comercial e operacional para Produção:** o antigo limite de 12 Serverless Functions do plano Hobby já não existe na conta Vercel; resta apenas a aprovação formal comercial/operacional de Produção antes de provisionar `luisices-prod` (`T6`).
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
  - **Paridade Beta:** `api.beta.luisices.com.br` usa `api-beta-worker`, e o runtime Vercel Beta (`luisices`) foi promovido em `f9eb93b` (run `46693855519`), já contendo o fix `53e2a48` em `POST /mcp`, `0ba69b1` e `4719325`.
