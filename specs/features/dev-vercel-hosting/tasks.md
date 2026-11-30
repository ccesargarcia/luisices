# Tarefas — dev-vercel-hosting

- [x] **T1 — RF-1/CA-1:** adicionar associação idempotente de `dev.luisices.com.br` ao projeto detectado, sem operação de DNS.
  - Evidência: `.github/workflows/deploy-vercel-dev.yml`, step `Associar domínio Dev à Vercel (sem alterar DNS)` consulta o domínio no projeto, adiciona se ausente e verifica associação do projeto em caso de conflito.
- [x] **T2 — RF-2/RF-3/CA-2/CA-3:** incluir host Dev em Firebase Auth e preservar a lista DNS limitada ao Beta.
  - Evidência: saída `domains` inclui Dev; `customDomains` continua com `beta` e `loja.beta`.
- [x] **T3 — RF-4/CA-4:** tornar o deploy Firebase Hosting selecionável sem afetar backend e demais jobs.
  - Evidência: condição de `deploy-frontend` consulta `vars.DEV_FRONTEND_HOSTING_PROVIDER`.
- [x] **T4 — CA-5:** não alterar DNS, Worker Dev, APIs, MCP, Functions ou produção.
  - Evidência: diff contém apenas preparação do frontend, workflows, documentação e spec; não há mudança em DNS, Worker, API, Functions ou produção.
- [x] **T5 — Revisão documental e impacto de IA:** documentar rollout seguro e registrar que Gemini/MCP não são alterados.
  - Evidência: `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md` e esta spec.
- [x] **T6 — RF-6/CA-6:** reconhecer o host Dev somente no frontend servido pela build Vercel, sem liberar roteamento backend Vercel.
  - Evidência: workflow Vercel define `VITE_VERCEL_DEV_HOSTS`; `betaHost.ts` usa a allowlist; `resolveEffectiveProvider` continua passando `isVercelBetaHost()` por padrão.
- [x] **T7 — Validação:** executar typecheck e revisão estática dos diffs.
  - Evidência: `npm run typecheck` e `git diff --check` terminaram sem erros; não rodei testes nem deploy.
- [x] **T8 — Fechamento desta etapa:** atualizar status e registrar resultado; manter a feature “Em andamento” até validação do host e decisão sobre rotas/backend.
  - Evidência: spec continua “Em andamento”; não há evidência de deploy, corte ou teste remoto.
