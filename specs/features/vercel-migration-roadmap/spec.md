# Roteiro de conclusão da migração para a Vercel (Etapas 3 e 4)

- **ID:** `vercel-migration-roadmap`
- **Status:** Pronta
- **Responsável:** Luisices
- **Atualizado em:** 2026-12-01
- **Referências:** [docs/MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md), [docs/VERCEL_BETA_ROUTING.md](../../../docs/VERCEL_BETA_ROUTING.md), [specs/features/dev-vercel-hosting/spec.md](../dev-vercel-hosting/spec.md), [cloudflare/api-worker/src/index.js](../../../cloudflare/api-worker/src/index.js), [cloudflare/api-worker/src/vercelGateway.js](../../../cloudflare/api-worker/src/vercelGateway.js), [cloudflare/api-worker/wrangler.toml](../../../cloudflare/api-worker/wrangler.toml), [src/app/pages/AuthAction.tsx](../../../src/app/pages/AuthAction.tsx), [src/services/firebaseAiAgentService.ts](../../../src/services/firebaseAiAgentService.ts), [functions/index.js](../../../functions/index.js)

## Problema e contexto

Em **01/12/2026**, o ambiente **Beta** (`luisices`: `beta.luisices.com.br`, `loja.beta.luisices.com.br` e `api.beta.luisices.com.br`) e o frontend + rotas `/api/*` oriundas de browser em **Dev** (`luisices-dev`: `dev.luisices.com.br`, `loja.dev.luisices.com.br`, `catalogo.dev.luisices.com.br`, `lojinha.dev.luisices.com.br`, `api.dev.luisices.com.br`) já executam na Vercel atrás dos Workers Cloudflare.

Entretanto, uma auditoria no codebase identificou lacunas objetivas que impedem a paridade total Dev/Beta e o eventual avanço seguro para Produção:

1. **MCP/OAuth público de Dev (`api.dev.luisices.com.br`):** [cloudflare/api-worker/src/index.js](../../../cloudflare/api-worker/src/index.js#L36-L46) só encaminha à Vercel requisições com cabeçalho `Origin` aprovado por `isVercelDevCanaryOrigin`; clientes externos sem `Origin` (como o ChatGPT) seguem caindo em `chatGptToolsEndpoint` no GCP, sofrendo *cold start*, mesmo com [api/mcp-server.ts](../../../api/mcp-server.ts) já publicado em `luisices-dev` e `VERCEL_MCP_LIMITER` (`namespace_id = "6634920189"`, `120/min`) já declarado em [wrangler.toml](../../../cloudflare/api-worker/wrangler.toml#L85-L91). Além disso, [vercelGateway.js](../../../cloudflare/api-worker/src/vercelGateway.js#L157-L162) limita MCP por `mcp:dev:${clientIp}` em vez de hash SHA-256 do `Authorization` como em [api-beta-worker/src/index.js](../../../cloudflare/api-beta-worker/src/index.js#L83-L89).
2. **Duas chamadas diretas residuais ao GCP no frontend:** `recordUserPasswordChange` ([AuthAction.tsx](../../../src/app/pages/AuthAction.tsx#L114)) e `sendWhatsAppDirectMessage` ([firebaseAiAgentService.ts](../../../src/services/firebaseAiAgentService.ts#L96-L113)) ainda usam `httpsCallable` direto sem passar por `executeWithGcpFallback`, apesar de [api/users-admin.ts](../../../api/users-admin.ts#L85) e [api/communications-admin.ts](../../../api/communications-admin.ts#L57) já implementarem ambos os handlers na Vercel.
3. **Pendências operacionais Dev/Beta:** validação remota controlada do rollback Dev (`T10` de [dev-vercel-hosting/tasks.md](../dev-vercel-hosting/tasks.md)), revisão do CORS direto em [storage.cors.dev.json](../../../storage.cors.dev.json) para os subdomínios de vitrine Dev e incorporação de [deploy-vercel-beta.yml](../../../.github/workflows/deploy-vercel-beta.yml) na branch `main`.
4. **Produção (`luisices.com.br` e `api.luisices.com.br`):** ainda opera integralmente no GitHub Pages e Cloud Functions GCP, dependendo de avaliação comercial do plano **Vercel Pro**, criação do projeto isolado `luisices-prod` e corte DNS preservando registros de e-mail.

## Objetivos

- **Etapa 3 (Curto prazo — Paridade 100% Dev/Beta):** concluir a migração de tráfego MCP/OAuth público de Dev e das 2 chamadas residuais do frontend para a Vercel, mantendo fallback e rollback GCP intactos, e fechar as verificações operacionais Dev/Beta.
- **Etapa 4 (Decisão futura — Produção):** estruturar pré-requisitos técnicos, comerciais e de segurança para migrar `luisices.com.br` e `api.luisices.com.br` com isolamento completo e rollback seguro para GitHub Pages/GCP.
- **Documentar a fronteira permanente:** manter fora da Vercel webhooks assíncronos (`resendReceivingWebhook`, `evolutionWhatsAppWebhook`, `alexaWebhook`), scheduler (`cleanupEmailDrafts`), regras/dados Firebase e CDN de mídia Cloudflare.

## Fora de escopo

- Alterar ou migrar para a Vercel: `resendReceivingWebhook`, `evolutionWhatsAppWebhook`, `alexaWebhook`, `cleanupEmailDrafts`, Firebase Auth, Firestore, Realtime Database, Cloud Storage, Regras de Segurança e Workers CDN (`cdn.luisices.com.br` / `cdn-dev.luisices.com.br`).
- Executar deploy, alteração de código executável, corte de DNS ou criação de projetos em nuvem na entrega desta especificação documental.
- Alterar prompts, escopos OAuth, contratos financeiros ou regras multi-tenant do backend.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Usuário autenticado / Administrador Dev/Beta | Executar ações de painel via `api.dev` / `api.beta` com fallback GCP e alternar roteamento global | Sem acesso direto às origens Vercel sem segredo de borda; RBAC mantido nos handlers |
| Cliente MCP externo (ex.: ChatGPT) | Acessar descoberta OAuth/OpenAPI, `/mcp`, `/oauth/*` e `/tools/*` via `api.dev.luisices.com.br` | Sujeito ao `VERCEL_MCP_LIMITER` (`120/min`) e OAuth 2.1/API keys; sem acesso direto à origem Vercel |
| Usuário em redefinição de senha (`AuthAction`) | Registrar troca de senha (`recordUserPasswordChange`) após `signInWithEmailAndPassword` | Continua autenticado pelo Firebase Auth antes da chamada |
| Operador / Engenheiro de Release | Promover alterações Dev/Beta/Prod, validar rollback e executar corte DNS de produção | Etapa 4 condicionada à aprovação comercial/operacional de Produção e auditoria prévia de DNS/MX (teto histórico de 12 Functions já removido na conta Vercel) |

## Requisitos funcionais

- **RF-1:** Rotear rotas públicas MCP/OAuth em `api.dev.luisices.com.br` (incluindo requisições sem cabeçalho `Origin`, descoberta `/.well-known/*`, `/openapi.json`, `/oauth/*`, `/mcp` e `/tools/*`) para [api/mcp-server.ts](../../../api/mcp-server.ts) na Vercel (`luisices-dev`) quando `VERCEL_API_ROUTING_ENABLED === 'true'`, mantendo `issuer/resource` `https://api.dev.luisices.com.br` e revertendo integralmente para `chatGptToolsEndpoint` (GCP) quando `VERCEL_API_ROUTING_ENABLED === 'false'`.
- **RF-2:** Aplicar rate limit no `VERCEL_MCP_LIMITER` do Worker `functions-dev` usando chave por hash SHA-256 do cabeçalho `Authorization` (`mcp:credential:<sha256>`) com fallback por IP anônimo (`mcp:ip:<clientIp>`), em paridade com [cloudflare/api-beta-worker/src/index.js](../../../cloudflare/api-beta-worker/src/index.js#L83-L89).
- **RF-3:** Migrar `recordUserPasswordChange` ([AuthAction.tsx](../../../src/app/pages/AuthAction.tsx#L114)) para `executeWithGcpFallback('usersAdmin', ...)` e `sendWhatsAppDirectMessage` ([firebaseAiAgentService.ts](../../../src/services/firebaseAiAgentService.ts#L96-L113)) para `executeWithGcpFallback('communicationsAdmin', ...)`, preservando o parâmetro `requestId` para idempotência e mantendo a callable Firebase como fallback.
- **RF-4:** Validar remotamente o procedimento de rollback completo Dev (`T10`), revisar a lista de origens em [storage.cors.dev.json](../../../storage.cors.dev.json) para os subdomínios de vitrine Dev e incorporar [deploy-vercel-beta.yml](../../../.github/workflows/deploy-vercel-beta.yml) à branch padrão `main`.
- **RF-5 (Etapa 4 — Gate Produção):** Condicionar o início da migração de Produção à avaliação e aprovação formal comercial/operacional para Produção *(o antigo limite de 12 Functions do plano Hobby já foi removido na conta Vercel)*.
- **RF-6 (Etapa 4 — Produção):** Criar projeto Vercel isolado `luisices-prod` (`LUISICES_DEPLOYMENT_ENV=prod`), workflow dedicado `deploy-vercel-production.yml` com secrets exclusivos de produção, suporte a `VITE_VERCEL_PROD_HOSTS` em [betaHost.ts](../../../src/app/utils/betaHost.ts) e configuração Vercel + rate limiters dedicados em `[env.production]` de [cloudflare/api-worker/wrangler.toml](../../../cloudflare/api-worker/wrangler.toml).
- **RF-7 (Etapa 4 — Produção):** Auditar registros DNS, `MX`, SPF e DKIM de `luisices.com.br` e subdomínios, validar o novo projeto em URL de pré-corte, executar corte DNS **DNS only** preservando integralmente e-mails de produção e reavaliar [monitor-github-pages-origin-tls.yml](../../../.github/workflows/monitor-github-pages-origin-tls.yml).

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** Dado `VERCEL_API_ROUTING_ENABLED=true` em `functions-dev`, quando um cliente MCP externo sem cabeçalho `Origin` requisitar `/.well-known/oauth-protected-resource`, `/openapi.json` ou `/mcp` em `https://api.dev.luisices.com.br`, então a requisição executa na Vercel (`gru1`) com issuer `https://api.dev.luisices.com.br`, bloqueio `403` em chamadas diretas sem segredo de borda e rate limit chaveado por hash SHA-256 do `Authorization`; quando a flag voltar para `false`, o Worker devolve o tráfego para `chatGptToolsEndpoint` no GCP.
- **CA-2 (RF-3):** Dado um navegador em host Vercel Dev ou Beta com `globalMode='vercel'`, quando o usuário concluir redefinição de senha em `AuthAction` ou disparar WhatsApp pelo Copiloto em `AiCopilotSheet`, então as chamadas usam `POST /api/users-admin` (`recordUserPasswordChange`) e `POST /api/communications-admin` (`sendWhatsAppDirectMessage` com `requestId`), acionando a callable GCP apenas em falha de infraestrutura coberta por `executeWithGcpFallback`.
- **CA-3 (RF-4):** Dado o ambiente Dev após corte DNS, quando o exercício controlado de rollback for executado e revertido, então todas as rotas e Hosting voltam a responder pelo GCP/Firebase sem perda de dados, `storage.cors.dev.json` reflete a decisão sobre vitrines e o workflow Beta aparece habilitado em `main`.
- **CA-4 (RF-5):** Nenhuma criação de projeto `luisices-prod`, workflow de produção ou corte DNS ocorre antes de decisão explícita sobre o plano Vercel Pro.
- **CA-5 (RF-6/RF-7):** Dado o projeto `luisices-prod` aprovado e publicado, quando o DNS de produção for cortado preservando `MX`/SPF/DKIM, então `luisices.com.br` e `api.luisices.com.br` respondem via Vercel com TLS válido, fallback GCP preservado e plano de reversão ao GitHub Pages validado.

## Requisitos não funcionais e integridade

- **Segurança/privacidade:** Preservar proteção de borda (`x-vercel-edge-secret`), validação estrita de `Origin` para chamadas de browser, segredos separados por ambiente (`DEV_*` vs produção) e uso de hash SHA-256 no rate limit MCP para nunca expor ou registrar tokens em claro.
- **Integridade/idempotência:** Manter o envio de `requestId` em `sendWhatsAppDirectMessage` no caminho Vercel e no fallback GCP; manter contratos e assinaturas das callables sem quebra.
- **Acessibilidade/desempenho/observabilidade:** Reduzir *cold starts* remanescentes de MCP Dev e das 2 ações diretas sem alterações visuais ou regressão no monitoramento Sentry/telemetria.
- **Compatibilidade de API/dados:** Manter `issuer/resource` `https://api.dev.luisices.com.br` inalterado para evitar quebra de sessões ChatGPT já conectadas; dados e regras Firebase permanecem únicos por ambiente.

## Erros e casos-limite

- Se `VERCEL_MCP_LIMITER` estiver ausente ou sem binding válido em `functions-dev`, `proxyVercelDevRequest` deve continuar falhando de forma segura (`503 unavailable`) conforme [vercelGateway.js](../../../cloudflare/api-worker/src/vercelGateway.js#L152-L154).
- Redefinição de senha sem sessão autenticada válida em `AuthAction` ou falha transitória de rede continua tratada em bloco `catch` sem bloquear o redirecionamento pós-reset, mantendo assinatura silenciosa de erro não crítico.
- Na Etapa 4, reutilizar acidentalmente IDs ou secrets de Dev/Beta em Produção causaria vazamento entre ambientes; por isso `LUISICES_DEPLOYMENT_ENV=prod` deve ser validado no workflow de produção antes do build/deploy.

## Dados e contratos afetados

- Nenhuma coleção Firestore ou schema de ferramenta MCP é alterado.
- Headers/roteamento do Worker `functions-dev` passam a incluir roteamento MCP sem `Origin` apenas quando `route.kind === 'mcp'` e `VERCEL_API_ROUTING_ENABLED === 'true'`.
- Em Produção (Etapa 4), `wrangler.toml` `[env.production.vars]` e `[[env.production.ratelimits]]` receberão variáveis e namespaces próprios de rate limit, além de `VITE_VERCEL_PROD_HOSTS` na build Vercel de produção.

## Impacto na documentação

- **Guias/specs existentes revisados:** [docs/VERCEL_BETA_ROUTING.md](../../../docs/VERCEL_BETA_ROUTING.md), [docs/DEPENDENCIAS_E_ARQUITETURA.md](../../../docs/DEPENDENCIAS_E_ARQUITETURA.md), [docs/INTEGRACAO_CHATGPT_MCP.md](../../../docs/INTEGRACAO_CHATGPT_MCP.md), [docs/README.md](../../../docs/README.md), [specs/features/dev-vercel-hosting/spec.md](../dev-vercel-hosting/spec.md) e [specs/features/README.md](../README.md).
- **Documentação viva a atualizar nesta etapa e nas entregas seguintes:** criado [docs/MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md) e atualizados [docs/README.md](../../../docs/README.md), [docs/VERCEL_BETA_ROUTING.md](../../../docs/VERCEL_BETA_ROUTING.md) e [specs/features/README.md](../README.md). Ao executar T1–T9, atualizar os guias afetados com evidências reais.
- **Índices, exemplos, comandos ou links afetados:** entradas no catálogo de specs e no índice `docs/README.md`.
- **Impacto no Copiloto (Gemini):** `T3` passa a rotear `sendWhatsAppDirectMessage` (disparado via `AiCopilotSheet.tsx`) por `POST /api/communications-admin` com fallback GCP, preservando `requestId`, confirmação explícita do usuário e sem alterar prompts, as 9 ferramentas ou orçamentos em `functions/ai/`.
- **Impacto no MCP/ChatGPT:** `T1`/`T2` movem a execução do servidor MCP/OAuth público de Dev (`https://api.dev.luisices.com.br`) do GCP (`chatGptToolsEndpoint`) para a Vercel (`api/mcp-server.ts`), preservando `issuer/resource` `https://api.dev.luisices.com.br` (sem exigir nova autorização no ChatGPT), escopos e ferramentas, e mantendo retorno ao GCP pela flag `VERCEL_API_ROUTING_ENABLED`. `T6`–`T9` repetirão o mesmo isolamento para `https://api.luisices.com.br` quando Produção for aprovada.
- **Diferenças de comportamento Copiloto/MCP a preservar:** permanecem independentes as 9 ferramentas internas do Copiloto (`functions/ai/`) e as 31 ferramentas/escopos OAuth 2.1 do servidor MCP (`functions/mcp/`).

## Decisões e dúvidas

- **Confirmado:** webhooks inbound (`resendReceivingWebhook`, `evolutionWhatsAppWebhook`, `alexaWebhook`), scheduler (`cleanupEmailDrafts`) e dados/regras Firebase + CDN Workers não serão migrados para a Vercel.
- **Confirmado:** [api/mcp-server.ts](../../../api/mcp-server.ts) já está implantado no projeto Dev `luisices-dev` com `VERCEL_MCP_ORIGIN=https://api.dev.luisices.com.br` e `VERCEL_MCP_LIMITER` (`namespace_id = "6634920189"`).
- **Proposto:** priorizar Etapa 3 imediatamente após validação visual em navegador pelo usuário; manter Etapa 4 bloqueada por decisão comercial/aprovação do plano Vercel Pro.
- **Em aberto:** (1) aprovação de upgrade Vercel Hobby → Pro antes da Etapa 4; (2) confirmar se há fluxos web autenticados que leem diretamente do Storage em `loja.dev`/`catalogo.dev`/`lojinha.dev` sem passar pelo `cdn-dev` para decidir edição em `storage.cors.dev.json`.

## Validação

- Nesta entrega documental: verificação automatizada de links Markdown relativos, `npm run typecheck` e `git diff --check` sem alteração de código executável ou deploy.
- Nas implementações futuras (T1–T11): `npm run typecheck`, `CI=true ./node_modules/.bin/vitest run` nas suítes unitárias afetadas (`cloudflare-workers.test.ts`, `beta-host.test.ts`, serviços/páginas migrados), validação `tomllib`/`yaml` e testes remotos em `develop` antes de qualquer promoção.

## Evidências de conclusão

- Pendente de execução das tarefas `T1` a `T11` em [tasks.md](tasks.md).
