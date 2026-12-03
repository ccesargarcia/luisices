# Tarefas — cloudflare-tracking-admin

Cada tarefa aponta para requisito/critério de `spec.md`. Marque `[x]` somente após concluir e verificar.

- [x] **T1 — Módulo Edge Tracking Admin & Web Crypto AES-256-GCM (`RF-1`, `RF-2`, `RF-3`, `CA-1`, `CA-2`):** implementar `edgeTrackingAdmin.js` em `cloudflare/api-worker/src/` e `cloudflare/api-beta-worker/src/` com suporte a `create`, `getForOrder`, `list`, `revoke`, `revokeById`, `delete` e `deleteBatch`, incluindo RBAC, checagem de revogação e transações Firestore REST.
  - Evidência: `edgeTrackingAdmin.js` criado e integrado em `index.js` (Prod/Dev/Beta) e `vercelGateway.js` (Dev) com `503` quando sem key/SA.
- [x] **T2 — Provisionamento de `ORDER_TRACKING_ENCRYPTION_KEY` no CI (`RF-5`):** atualizar `.github/workflows/deploy-cloudflare.yml`, `deploy-cloudflare-beta.yml`, `deploy-dev.yml` e `deploy-production.yml` para gravar `ORDER_TRACKING_ENCRYPTION_KEY` nos 3 Workers (`functions-dev`, `functions-beta`, `functions-prod`).
  - Evidência: workflows atualizados sem exposição de segredo em logs.
- [x] **T3 — Integração no Frontend com Fallback GCP (`RF-4`, `CA-3`, `CA-4`):** atualizar `backendRoutingService.ts` e `orderTrackingService.ts` para rotear gestão de tracking via `/api/tracking-admin` mantendo fallback automático para callables GCP.
  - Evidência: `trackingAdmin` adicionado em `EDGE_NATIVE_ROUTE_KEYS`, `BackendRoutingSettingsSection.tsx` e `orderTrackingService.ts` roteado via `executeEdgeOrGcpFallback`.
- [x] **T4 — Validação e Testes (`CA-1`–`CA-4`):** criar `tests/unit/cloudflare-tracking-admin.test.ts` (interoperabilidade Node ↔ Web Crypto, RBAC, transações e fallback) e executar `npm run typecheck` + suíte Vitest aplicável.
  - Evidência: `tests/unit/cloudflare-tracking-admin.test.ts` criado e validado com `npm run typecheck` + suíte Vitest Cloudflare/Routing.
- [x] **T5 — Revisão documental e impacto de IA:** atualizar `.agents/skills/luisices-cloudflare/SKILL.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md` e `docs/DEPENDENCIAS_E_ARQUITETURA.md`; registrar não impacto em Copiloto (Gemini) e MCP/ChatGPT e conferir links.
  - Evidência: guias e catálogo atualizados; Copiloto (Gemini) e MCP/ChatGPT não impactados (sem alteração de schema/ferramentas IA).
- [x] **T6 — Fechamento:** validar em Dev/Beta, promover para Produção e atualizar status da spec para `Concluída`.
  - Evidência: deploys verificados em Dev (`functions-dev`), Beta (`functions-beta`) e Produção (`functions-prod` / execução `47012233260`) com smoke tests `HTTP 401` (`x-edge-handler: cloudflare-worker`).
