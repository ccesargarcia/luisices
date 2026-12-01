# Tarefas — `vercel-migration-roadmap`

Cada tarefa aponta para requisito/critério de [spec.md](spec.md). Marque `[x]` somente após concluir e verificar.

## Etapa 3 — Paridade 100% Dev/Beta (Recomendação imediata)

- [ ] **T1 (RF-1 / RF-2 / CA-1) — Roteamento e rate limit MCP público em `functions-dev`:** atualizar [cloudflare/api-worker/src/index.js](../../../cloudflare/api-worker/src/index.js) e [cloudflare/api-worker/src/vercelGateway.js](../../../cloudflare/api-worker/src/vercelGateway.js) para encaminhar `route.kind === 'mcp'` à Vercel (`luisices-dev`) mesmo sem cabeçalho `Origin` quando `VERCEL_API_ROUTING_ENABLED === 'true'`, usar hash SHA-256 do `Authorization` (fallback por IP anônimo) na chave de `VERCEL_MCP_LIMITER`, preservar retorno ao `chatGptToolsEndpoint` GCP com a flag em `false` e cobrir o comportamento em [tests/unit/cloudflare-workers.test.ts](../../../tests/unit/cloudflare-workers.test.ts).
  - Evidência: `<pendente — diff Worker, testes unitários Vitest e validação tomllib>`
- [ ] **T2 (RF-1 / RF-2 / CA-1) — Publicação e validação remota do MCP público Dev na Vercel:** publicar `functions-dev` via `develop` e validar ao vivo `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/openapi.json`, `/mcp` (com e sem `Origin`) e chamada autenticada em `https://api.dev.luisices.com.br` executando na Vercel (`gru1`) sem re-autorização do ChatGPT e mantendo `403` sem segredo na origem Vercel.
  - Evidência: `<pendente — workflow run, respostas HTTP e validação sem re-autenticação>`
- [ ] **T3 (RF-3 / CA-2) — Migrar as 2 chamadas `httpsCallable` residuais no frontend:** atualizar `recordUserPasswordChange` em [src/app/pages/AuthAction.tsx](../../../src/app/pages/AuthAction.tsx) e `sendWhatsAppDirectMessage` em [src/services/firebaseAiAgentService.ts](../../../src/services/firebaseAiAgentService.ts) para usar `executeWithGcpFallback` (`usersAdmin` e `communicationsAdmin`), preservando `requestId` para idempotência e cobrindo com testes unitários.
  - Evidência: `<pendente — typecheck, testes unitários e revisão dos dispatchers>`
- [ ] **T4 (RF-4 / CA-3) — Validação controlada de rollback Dev (`T10`):** executar teste operacional controlado da sequência `globalMode=gcp` + `VERCEL_API_ROUTING_ENABLED=false` (e retorno à operação normal na Vercel), registrando conclusão também em `T10` de [dev-vercel-hosting/tasks.md](../dev-vercel-hosting/tasks.md).
  - Evidência: `<pendente — registro de execução sem perda de estado>`
- [ ] **T5 (RF-4 / CA-3) — Fechamento operacional Dev/Beta (`storage.cors.dev.json` e `main`):** avaliar necessidade e, se aplicável, incluir `loja.dev.luisices.com.br`, `catalogo.dev.luisices.com.br` e `lojinha.dev.luisices.com.br` em [storage.cors.dev.json](../../../storage.cors.dev.json); incorporar [.github/workflows/deploy-vercel-beta.yml](../../../.github/workflows/deploy-vercel-beta.yml) à branch padrão `main` para habilitar `workflow_dispatch` manual do Beta.
  - Evidência: `<pendente — decisão documentada sobre CORS e workflow disponível em main>`

## Etapa 4 — Migração de Produção (Decisão futura condicionada a aprovação)

- [ ] **T6 (RF-5 / CA-4) — Gate comercial e de plano Vercel (`Hobby → Pro`):** avaliar requisitos comerciais, limites de funções/bandwidth e SLA de produção na Vercel e aprovar upgrade do plano antes de criar recursos produtivos.
  - Evidência: `<pendente — decisão explícita do proprietário da conta>`
- [ ] **T7 (RF-6 / CA-5) — Provisionar projeto Vercel `luisices-prod` e pipeline isolada:** criar projeto separado `luisices-prod`, configurar secrets exclusivos de produção (`LUISICES_DEPLOYMENT_ENV=prod`, `FIREBASE_SERVICE_ACCOUNT_PROD` etc.) e criar workflow dedicado `deploy-vercel-production.yml` sem acoplamento com Dev ou Beta.
  - Evidência: `<pendente — projectId prod, marcador de ambiente validado e build verde>`
- [ ] **T8 (RF-6 / CA-5) — Suporte a Produção em `betaHost.ts` e `functions-prod`:** estender [src/app/utils/betaHost.ts](../../../src/app/utils/betaHost.ts) para `VITE_VERCEL_PROD_HOSTS` roteando para `https://api.luisices.com.br`, e configurar roteamento Vercel + bindings de rate limit dedicados em `[env.production]` de [cloudflare/api-worker/wrangler.toml](../../../cloudflare/api-worker/wrangler.toml) com rollback rápido para GCP.
  - Evidência: `<pendente — typecheck, testes Worker prod e deploy em alias pré-corte>`
- [ ] **T9 (RF-7 / CA-5) — Auditoria DNS/MX, corte de Produção e monitor TLS:** auditar registros DNS, `MX`, SPF e DKIM de `luisices.com.br` e subdomínios, validar site/APIs na URL pré-corte da Vercel, executar corte DNS **DNS only** preservando e-mails e reavaliar [monitor-github-pages-origin-tls.yml](../../../.github/workflows/monitor-github-pages-origin-tls.yml).
  - Evidência: `<pendente — snapshot DNS pré/pós-corte, TLS ativo e saúde das rotas>`

## Validação e documentação

- [ ] **T10 (Transversal) — Validação técnica por etapa concluída:** executar `npm run typecheck`, suítes Vitest afetadas, validação YAML/TOML e testes remotos após cada entrega implementada (T1–T9).
  - Evidência: `<pendente — comandos executados após cada etapa>`
- [ ] **T11 (Obrigatória) — Revisão documental e impacto de IA:** revisar [docs/MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md), [docs/VERCEL_BETA_ROUTING.md](../../../docs/VERCEL_BETA_ROUTING.md), [docs/DEPENDENCIAS_E_ARQUITETURA.md](../../../docs/DEPENDENCIAS_E_ARQUITETURA.md), [docs/INTEGRACAO_CHATGPT_MCP.md](../../../docs/INTEGRACAO_CHATGPT_MCP.md) e [specs/features/README.md](../README.md) ao concluir cada entrega; registrar impacto explícito no Copiloto (Gemini) e MCP/ChatGPT, conferir links relativos e atualizar status desta spec.
  - Evidência inicial (01/12/2026): plano e documentação baseline criados em `docs/MIGRACAO_VERCEL_PENDENCIAS.md`, `specs/features/vercel-migration-roadmap/*`, `docs/README.md`, `docs/VERCEL_BETA_ROUTING.md` e `specs/features/README.md`; pendência de atualização viva conforme conclusão de T1–T9.
