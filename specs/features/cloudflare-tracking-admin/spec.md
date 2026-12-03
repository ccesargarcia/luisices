# Gestão Administrativa de Links de Acompanhamento na Borda Cloudflare

- **ID:** `cloudflare-tracking-admin`
- **Status:** Em andamento
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-02
- **Referências:** [trackingAdminCore.js](../../../functions/orders/trackingAdminCore.js), [orderTrackingService.ts](../../../src/services/orderTrackingService.ts), [edgePublicApi.js](../../../cloudflare/api-worker/src/edgePublicApi.js), [backendRoutingService.ts](../../../src/services/backendRoutingService.ts)

## Problema e contexto

A consulta pública de acompanhamento (`GET|HEAD /api/public-order-tracking`) já executa diretamente nos Workers da Cloudflare (`edgePublicApi.js`), mas todas as operações administrativas de links de acompanhamento (`create`, `getForOrder`, `list`, `revoke`, `revokeById`, `delete`, `deleteBatch`) ainda dependem das Cloud Functions no GCP (ou da Vercel em Dev/Beta). Como essas operações ficam sujeitas a cold start no Cloud Run, abrir a página **Links de Acompanhamento** ou gerar/revogar um link no card do pedido apresenta latência perceptível.

## Objetivos

- Executar as ações administrativas de links de acompanhamento (`create`, `getForOrder`, `list`, `revoke`, `revokeById`, `delete`, `deleteBatch`) diretamente na borda Cloudflare (`functions-dev`, `functions-beta` e `functions-prod`).
- Preservar 100% do contrato atual de [orderTrackingService.ts](../../../src/services/orderTrackingService.ts), RBAC, ownership, criptografia `AES-256-GCM` e integridade transacional entre `orders` e `orderTrackingLinks`.
- Manter fallback automático para as Cloud Functions GCP caso as credenciais de borda não estejam configuradas ou haja falha transitória (`5xx`/rede).
- Não impactar a publicação de novos produtos nem o cache da vitrine (`storeProducts`).

## Fora de escopo

- Migrar mutações financeiras de pedidos (`createOrder`, `updateComplexOrder`, `salesLedger`) ou `superfrete` para Workers Cloudflare.
- Alterar o formato criptográfico do token (`iv.authTag.ciphertext` em `base64url` com `ORDER_TRACKING_ENCRYPTION_KEY`) ou a consulta pública `GET /api/public-order-tracking`.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Visitante anônimo / sem sessão | Nenhuma (recebe `401`). | Nunca acessa `orderTrackingLinks` nem `tokenCiphertext`. |
| Funcionário ativo (`permissions.orders` / `orders.view`) | Criar link para pedido próprio/atribuído (`userId` ou `assignedTo`), listar/revogar/excluir links criados por si (`createdByUid === uid`). | Negado para pedidos/links de outros usuários (`403`) ou contas desativadas/revogadas (`401`/`403`). |
| Administrador ativo (`role === 'admin'`) | Criar, listar, revogar e excluir links de qualquer pedido/usuário do ateliê. | Exige sessão Firebase válida e não revogada (`validSince` / `tokensValidAfterTime` / `passwordChangedAt`). |

## Requisitos funcionais

- **RF-1:** Criar endpoint Edge-Native `POST /api/tracking-admin` nos Workers (`api-worker` e `api-beta-worker`) autenticado via Firebase ID Token (JWKS + `accounts:lookup` + `userProfiles/{uid}` + checagem de revogação).
- **RF-2:** Implementar compatibilidade bit-a-bit com [trackingAdminCore.js](../../../functions/orders/trackingAdminCore.js) via Web Crypto (`crypto.subtle` AES-256-GCM no formato `iv.authTag.ciphertext` em `base64url`, e `SHA-256` hex para `tokenHash`), usando o secret `ORDER_TRACKING_ENCRYPTION_KEY`.
- **RF-3:** Implementar todas as 7 ações (`create`, `getForOrder`, `list`, `revoke`, `revokeById`, `delete`, `deleteBatch`) sobre a API REST do Firestore usando `commit` com pré-condições (`exists: false` / `updateTime`) para manter atomicidade entre `orderTrackingLinks/{linkId}` e `orders/{orderId}`.
- **RF-4:** Atualizar [orderTrackingService.ts](../../../src/services/orderTrackingService.ts) e [backendRoutingService.ts](../../../src/services/backendRoutingService.ts) para rotear `trackingAdmin` (ou ações de tracking) para `/api/tracking-admin` na borda Cloudflare em Dev, Beta e Produção, com fallback automático para as callables GCP existentes.
- **RF-5:** Provisionar `ORDER_TRACKING_ENCRYPTION_KEY` nos deploys Cloudflare Dev (`DEV_ORDER_TRACKING_ENCRYPTION_KEY`), Beta (`DEV_ORDER_TRACKING_ENCRYPTION_KEY`) e Produção (`PROD_ORDER_TRACKING_ENCRYPTION_KEY`), sem incluir nenhum segredo no frontend.

## Critérios de aceitação

- **CA-1 (RF-2):** Dado um `tokenCiphertext` gerado por Node `crypto` em `trackingAdminCore.js`, quando descriptografado no Worker via Web Crypto (e vice-versa), então o texto plano retornado é idêntico.
- **CA-2 (RF-1/RF-3):** Dado usuário sem sessão ou com sessão revogada/sem permissão de pedidos, quando chamar `POST /api/tracking-admin`, então recebe `401`/`403` direto na borda sem alterar `orders` ou `orderTrackingLinks`.
- **CA-3 (RF-3/RF-4):** Dado usuário autorizado, quando criar, listar, revogar ou excluir link em `/api/tracking-admin`, então `orders/{orderId}` e `orderTrackingLinks/{linkId}` permanecem consistentes e o link gerado funciona imediatamente em `GET /api/public-order-tracking`.
- **CA-4 (RF-4/RF-5):** Dado Worker sem `ORDER_TRACKING_ENCRYPTION_KEY` ou erro `5xx`, quando o Worker retornar `503` (ou erro elegível), então o cliente aciona o fallback GCP automaticamente sem erro para o usuário.

## Requisitos não funcionais e integridade

- **Segurança/privacidade:** respostas sempre com `Cache-Control: no-store`; nunca vazar `tokenCiphertext` ou secrets em logs/respostas; validar formato de `orderId`/`linkId` (`/^[A-Za-z0-9_-]{1,128}$/`).
- **Integridade/idempotência:** `create` bloqueia criação duplicada se o pedido já tiver link ativo não expirado (`409` / `already-exists`); `revoke`/`delete` verificam `orderId` e ownership antes da escrita.
- **Desempenho:** zero cold start de Cloud Run para gestão de links; nenhuma interferência com cache de catálogo (`storeProducts`).

## Erros e casos-limite

- Pedido arquivado ou com status diferente de `'pending'` / `'in-progress'` retorna `failed-precondition` (`400`/`412` mapeado igual ao core).
- Link já existente e ativo retorna `already-exists` (`409`).
- `deleteBatch` limitado a 100 IDs por lote, preservando comportamento de sucesso parcial/falha do serviço atual.

## Dados e contratos afetados

- Coleções Firestore lidas/escritas: `userProfiles`, `orders`, `orderTrackingLinks` (mesmo schema atual, sem migração).
- Novo endpoint de borda: `POST /api/tracking-admin` (não altera `POST /api/order-tracking` nem as callables GCP existentes).

## Impacto na documentação

- **Guias/specs existentes revisados:** [EDGE_PUBLIC_API](../../../cloudflare/api-worker/src/edgePublicApi.js), [luisices-cloudflare SKILL](../../../.agents/skills/luisices-cloudflare/SKILL.md), [MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md), [ARQUITETURA_E_MONITORAMENTO.md](../../../docs/ARQUITETURA_E_MONITORAMENTO.md).
- **Documentação que precisará ser atualizada na implementação:** `.agents/skills/luisices-cloudflare/SKILL.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md` e `docs/DEPENDENCIAS_E_ARQUITETURA.md`.
- **Impacto no Copiloto (Gemini):** não impactado (Copiloto não cria/revoga links de acompanhamento).
- **Impacto no MCP/ChatGPT:** não impactado (ferramentas e contratos MCP/OAuth não são alterados).

## Decisões e dúvidas

- **Confirmado:** `ORDER_TRACKING_ENCRYPTION_KEY` já existe nos secrets do GitHub para Dev e Produção (`DEV_ORDER_TRACKING_ENCRYPTION_KEY` e `PROD_ORDER_TRACKING_ENCRYPTION_KEY`).
- **Proposto:** usar endpoint dedicado `POST /api/tracking-admin` separado de `/api/order-tracking` (que continua atendendo `createOrder`, `updateComplexOrder` e `superfrete` na Vercel em Dev/Beta).

## Validação

- `npm run typecheck`
- Testes unitários de interoperabilidade Node `crypto` ↔ Web Crypto `AES-256-GCM`, RBAC, transações simuladas e fallback (`tests/unit/cloudflare-tracking-admin.test.ts` + `tests/unit/beta-gcp-routing-functional.test.ts`)
- Validação em Dev/Beta antes de liberar em Produção

## Evidências de conclusão

- Pendente implementação (spec em estado `Rascunho`).
