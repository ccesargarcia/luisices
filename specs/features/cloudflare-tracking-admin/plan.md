# Plano de implementação — cloudflare-tracking-admin

## Abordagem

Extrair um módulo Edge compartilhável (em `cloudflare/api-worker/src/edgeTrackingAdmin.js` e espelhado em `cloudflare/api-beta-worker/src/edgeTrackingAdmin.js`, reutilizando os helpers de auth/JWT/Firestore REST de `edgePublicApi.js`) para atender `POST /api/tracking-admin` na borda Cloudflare com criptografia `AES-256-GCM` via Web Crypto e transações Firestore REST. O frontend (`orderTrackingService.ts`) passa a usar `/api/tracking-admin` como caminho primário Edge-Native (com fallback transparente para as callables GCP existentes).

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Workers Cloudflare | `cloudflare/api-worker/src/index.js`, `edgePublicApi.js`, `cloudflare/api-beta-worker/src/` | Exportar helpers de auth/Firestore REST de `edgePublicApi.js` e adicionar `edgeTrackingAdmin.js` para `POST /api/tracking-admin` (retornando `503` se `ORDER_TRACKING_ENCRYPTION_KEY` ou Service Account faltar). |
| Workflows CI/CD | `.github/workflows/deploy-cloudflare.yml`, `deploy-cloudflare-beta.yml`, `deploy-dev.yml`, `deploy-production.yml` | Provisionar `ORDER_TRACKING_ENCRYPTION_KEY` nos Workers `functions-dev`, `functions-beta` e `functions-prod`. |
| Frontend Routing & Service | `src/services/backendRoutingService.ts`, `src/services/orderTrackingService.ts` | Adicionar rota Edge-Native `trackingAdmin` (ou `executeEdgeOrGcpFallback`) para `create`, `getForOrder`, `list`, `revoke`, `revokeById`, `delete`, `deleteBatch` com fallback automático para `httpsCallable`. |
| Testes | `tests/unit/` | Criar `tests/unit/cloudflare-tracking-admin.test.ts` cobrindo compatibilidade `AES-256-GCM` Node ↔ Web Crypto, RBAC/ownership, revogação de sessão, `already-exists`, `deleteBatch` e fallback `503`. |

## Contratos, dados e compatibilidade

- **Contratos/API/schema:** mesmos payloads e códigos de erro (`unauthenticated`, `permission-denied`, `not-found`, `failed-precondition`, `already-exists`, `invalid-argument`) de `trackingAdminCore.js`.
- **Dados/migração:** zero migração; leitura e escrita nas mesmas coleções `orders` e `orderTrackingLinks`.

## Segurança e integridade

- **Autorização e ownership:** validação completa do Firebase ID Token via JWKS + `accounts:lookup` (`validSince` / `disabled`) + `userProfiles/{uid}` (`active`, `tokensValidAfterTime`, `passwordChangedAt`, `role`, `permissions.orders`) + ownership por pedido/link.
- **Validação/redação/limites:** validação estrita de IDs (`/^[A-Za-z0-9_-]{1,128}$/`), validade (`7 | 30 | 90 | null`), limite de 100 IDs em `deleteBatch`, `Cache-Control: no-store`.
- **Transações/idempotência:** uso de `:commit` do Firestore REST com `currentDocument` (`exists: false` na criação de `orderTrackingLinks/{linkId}` e `updateTime` em `orders/{orderId}`).

## UX e documentação

- **UI/acessibilidade:** sem mudança visual; redução expressiva do tempo de resposta ao abrir **Links de Acompanhamento** e ao gerar/revogar links.
- **Documentação viva a atualizar:** `.agents/skills/luisices-cloudflare/SKILL.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`.
- **Copiloto (Gemini) e MCP/ChatGPT:** sem impacto.

## Validação e riscos

- **Typecheck:** `npm run typecheck`
- **Testes:** `vitest run tests/unit/cloudflare-tracking-admin.test.ts tests/unit/cloudflare-edge-public-api.test.ts tests/unit/cloudflare-workers.test.ts tests/unit/backend-routing.test.ts tests/unit/beta-gcp-routing-functional.test.ts`
- **Risco e mitigação:** divergência sutil no formato `base64url` AES-GCM entre Node e Web Crypto. Mitigado por teste unitário cruzado cifrando com `trackingAdminCore.js` (Node) e decifrando com `edgeTrackingAdmin.js` (Web Crypto) e vice-versa.

## Reversão

- Alternar `trackingAdmin` (ou `globalMode`) para `'gcp'` em `storeSettings/backendRouting` reverte imediatamente para as Cloud Functions sem redeploy; ou remover o secret `ORDER_TRACKING_ENCRYPTION_KEY` do Worker para acionar fallback `503` → GCP.
