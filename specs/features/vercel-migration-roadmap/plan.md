# Plano de implementação — `vercel-migration-roadmap`

## Abordagem

Executar o restante da migração para a Vercel em duas ondas independentes e reversíveis, detalhadas em [docs/MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md) e especificadas em [spec.md](spec.md):

1. **Etapa 3 (Paridade 100% Dev/Beta):** destravar no Worker `functions-dev` o roteamento do servidor MCP/OAuth público já implantado em `luisices-dev` (`api/mcp-server.ts`) inclusive para clientes externos sem `Origin`, alinhar o rate limiting MCP para hash SHA-256 do `Authorization` (paridade com `functions-beta`), migrar as 2 chamadas `httpsCallable` residuais no cliente (`recordUserPasswordChange` e `sendWhatsAppDirectMessage`) para `executeWithGcpFallback` e concluir as verificações operacionais pendentes (`T10`, `storage.cors.dev.json` e `deploy-vercel-beta.yml` em `main`).
2. **Etapa 4 (Produção — condicionada a gate comercial):** após aprovação comercial para Produção (o antigo teto de 12 Functions do plano Hobby já foi removido na conta Vercel), criar projeto isolado `luisices-prod`, workflow próprio, roteamento gradual em `functions-prod` (`wrangler.toml` `[env.production]`), suporte no `betaHost.ts` e corte DNS preservando registros de e-mail (`MX`/SPF/DKIM) e plano de reversão ao GitHub Pages.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Worker Dev (`api.dev`) | [cloudflare/api-worker/src/index.js](../../../cloudflare/api-worker/src/index.js), [cloudflare/api-worker/src/vercelGateway.js](../../../cloudflare/api-worker/src/vercelGateway.js), [cloudflare/api-worker/wrangler.toml](../../../cloudflare/api-worker/wrangler.toml) | Encaminhar `route.kind === 'mcp'` em Dev sem exigir `Origin` quando `VERCEL_API_ROUTING_ENABLED === 'true'`; usar hash SHA-256 do `Authorization` na chave de `VERCEL_MCP_LIMITER`; em Etapa 4, configurar `[env.production]` |
| Cliente — Senha | [src/app/pages/AuthAction.tsx](../../../src/app/pages/AuthAction.tsx) | Rotear `recordUserPasswordChange` via `executeWithGcpFallback('usersAdmin', () => callBetaUsersApi('recordUserPasswordChange', {}), ...)` |
| Cliente — Copiloto WhatsApp | [src/services/firebaseAiAgentService.ts](../../../src/services/firebaseAiAgentService.ts), [src/services/firebaseWhatsAppService.ts](../../../src/services/firebaseWhatsAppService.ts) | Rotear `sendWhatsAppDirectMessage` via `executeWithGcpFallback('communicationsAdmin', ...)` preservando `requestId` e assinatura de erro |
| Cliente — Host de Produção (Etapa 4) | [src/app/utils/betaHost.ts](../../../src/app/utils/betaHost.ts) | Adicionar detecção de `VITE_VERCEL_PROD_HOSTS` apontando para `https://api.luisices.com.br` |
| Pipelines e Storage | [.github/workflows/deploy-vercel-beta.yml](../../../.github/workflows/deploy-vercel-beta.yml), [storage.cors.dev.json](../../../storage.cors.dev.json), `.github/workflows/deploy-vercel-production.yml` *(a criar na Etapa 4)* | Sincronizar workflow Beta na `main`, avaliar CORS das vitrines Dev e criar pipeline isolada de Produção na Etapa 4 |
| Testes | [tests/unit/cloudflare-workers.test.ts](../../../tests/unit/cloudflare-workers.test.ts), testes unitários de serviços/páginas | Cobrir MCP Dev sem `Origin` na Vercel, rollback com flag `false`, chave SHA-256 de rate limit e os 2 fluxos migrados para `executeWithGcpFallback` |
| Documentação | [docs/MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md), [docs/VERCEL_BETA_ROUTING.md](../../../docs/VERCEL_BETA_ROUTING.md), [docs/DEPENDENCIAS_E_ARQUITETURA.md](../../../docs/DEPENDENCIAS_E_ARQUITETURA.md), [docs/INTEGRACAO_CHATGPT_MCP.md](../../../docs/INTEGRACAO_CHATGPT_MCP.md), [specs/features/README.md](../README.md) | Manter inventário, contratos, evidências de validação e avaliação de impacto Copiloto/MCP sincronizados em cada tarefa |

## Contratos, dados e compatibilidade

- Contratos/API/schema: não altera coleções Firestore, campos financeiros ou definições OpenAPI/MCP; mantém assinaturas existentes de `/api/users-admin`, `/api/communications-admin` e `/api/mcp-server`.
- Dados/migração: sem migração de dados; em Dev, preserva `issuer/resource` `https://api.dev.luisices.com.br` para que conexões OAuth do ChatGPT continuem válidas sem re-autorização.
- Integrações/ambientes: `resendReceivingWebhook`, `evolutionWhatsAppWebhook`, `alexaWebhook`, `cleanupEmailDrafts` e `cdn*.luisices.com.br` permanecem inalterados no Firebase/GCP e Cloudflare CDN.

## Segurança e integridade

- Autorização e ownership: mantém `assertActiveSessionFromBearer` nas Vercel Functions, validação em tempo constante de `x-vercel-edge-secret`, OAuth 2.1/API Keys em `/mcp` e Firebase Auth nas callables.
- Validação/redação/limites: aplica hash SHA-256 de `Authorization` (nunca armazena nem registra tokens em claro na chave do `VERCEL_MCP_LIMITER`); mantém limite de 64 KiB em MCP e CORS restrito a origens exatas em chamadas com `Origin`.
- Transações/idempotência/valores: preserva `requestId` em `sendWhatsAppDirectMessage` tanto na Vercel (`/api/communications-admin`) quanto no fallback GCP.
- Ameaças/casos de abuso: na Etapa 4, valida marcador `LUISICES_DEPLOYMENT_ENV=prod` no pipeline antes de publicar para impedir cruzamento de credenciais entre Dev/Beta e Produção.

## UX e documentação

- UI/acessibilidade/design system: não aplicável (nenhuma alteração visual prevista; comportamento transparente ao usuário final).
- Documentação/specs existentes revisadas: `docs/MIGRACAO_VERCEL_PENDENCIAS.md`, `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/INTEGRACAO_CHATGPT_MCP.md`, `docs/README.md`, `specs/features/dev-vercel-hosting/` e `specs/features/README.md`.
- Documentação viva a atualizar: nesta entrega documental foram criados o guia de pendências e esta spec e atualizados os índices; nas execuções T1–T9, atualizar evidências, diagramas e status conforme cada etapa concluir.
- Índices, exemplos, comandos e links a conferir: `docs/README.md`, `specs/features/README.md` e links relativos nas specs/guias.
- Copiloto (Gemini): `T3` altera apenas o transporte de `sendWhatsAppDirectMessage` acionado por `AiCopilotSheet.tsx` para usar `api.dev`/`api.beta` (`/api/communications-admin`) com fallback GCP e `requestId`; prompts, 9 ferramentas e orçamentos em `functions/ai/` não mudam.
- MCP/ChatGPT: `T1`/`T2` movem a execução do servidor MCP/OAuth público Dev para `api/mcp-server.ts` na Vercel preservando `https://api.dev.luisices.com.br` como issuer/resource (sem re-autenticação do ChatGPT) e mantendo rollback imediato ao GCP; Etapa 4 (`T6`–`T9`) preserva a mesma semântica em `https://api.luisices.com.br` quando aprovada.
- Compatibilidade/paridade entre Copiloto e MCP: contratos separados das 9 ferramentas internas do Copiloto e 31 ferramentas MCP são preservados integralmente.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes/validações específicas: `CI=true ./node_modules/.bin/vitest run tests/unit/cloudflare-workers.test.ts tests/unit/beta-host.test.ts tests/unit/mcp-vercel-origin.test.ts --reporter=verbose`, validação Python `tomllib`/`yaml`, verificação de links Markdown e smoke tests HTTP em `https://api.dev.luisices.com.br` (`/mcp`, `/.well-known/oauth-protected-resource`, `/openapi.json`) após deploy em `develop`.
- Risco e mitigação: risco de impacto no ChatGPT em Dev ao ligar MCP na Vercel — mitigado mantendo exatamente o mesmo `issuer/resource` (`https://api.dev.luisices.com.br`), testando descoberta e chamada autenticada pós-deploy e preservando rollback em 1 variável (`VERCEL_API_ROUTING_ENABLED=false`). Risco em Produção — mitigado exigindo plano Vercel Pro, projeto `luisices-prod` isolado e auditoria completa de DNS/`MX` antes do corte.

## Reversão

- **Etapa 3:** definir `VERCEL_API_ROUTING_ENABLED=false` no `functions-dev` devolve o MCP/OAuth público Dev ao `chatGptToolsEndpoint` (GCP); no frontend, `globalMode=gcp` redireciona imediatamente `recordUserPasswordChange` e `sendWhatsAppDirectMessage` de volta às Cloud Functions.
- **Etapa 4:** `VERCEL_API_ROUTING_ENABLED=false` em `functions-prod`, `globalMode=gcp` e restauração dos registros DNS de `luisices.com.br` para o GitHub Pages preservando `MX`/SPF/DKIM.
