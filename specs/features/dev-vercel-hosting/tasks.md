# Tarefas — separação Vercel Beta/Dev

- [x] **T1 — Projetos:** criar o projeto Vercel `luisices-dev`, sem deployment inicial; manter `luisices` para Beta.
  - Evidência: Vercel project ID `prj_a1dCjXw70P6ivtIc81ic6QY487wI`; `latestDeployment=null` na criação.
- [x] **T2 — Política de release:** Dev automático em `develop`, Beta somente por promoção manual de commit SHA.
  - Evidência: escolha explícita do usuário “Beta manual”.
- [x] **T3 — Projeto Dev estático:** criar empacotador Build Output API sem `/api`/MCP e novo workflow dirigido a `luisices-dev`.
  - Evidência: script `scripts/package-vercel-dev-output.mjs`; aguarda typecheck/parser e CI.
- [x] **T4 — Separar workflow Beta:** mover pipeline Beta para `deploy-vercel-beta.yml`, retirar domínio Dev e limitar gatilho a `workflow_dispatch` com validação do SHA.
  - Evidência: workflow criado/ajustado localmente; aguarda parser e execução.
- [ ] **T5 — Transferência do domínio:** remover `dev.luisices.com.br` do projeto Beta e associar ao Dev sem tocar DNS; conferir resultado remoto depois do deploy.
- [ ] **T6 — CI e deploy Dev:** typecheck, validar workflows, executar pipeline e verificar deployment READY/URL.
- [x] **T7 — Documentação e impacto de IA:** atualizar guia Vercel, arquitetura, changelog e catálogos; Gemini/MCP não são afetados no código ou contratos.
- [ ] **T8 — Fechamento operacional:** manter Firebase Hosting até resolver MX/corte DNS; atualizar evidências depois da pipeline.
