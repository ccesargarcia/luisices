# Tarefas — vercel-beta-manual-promotion

- [x] **T1 — RF-1/RF-2:** Fixar projeto Beta e manter validação de SHA/branch, removendo descoberta dinâmica e mutações de projeto/domínio.
  - Evidência: `.github/workflows/deploy-vercel-beta.yml` usa IDs fixos e não contém operações Cloudflare/Firebase Auth.
- [x] **T2 — RF-3/RF-4/RF-5/RF-6:** Exigir confirmação e marcador; manter readiness MCP read-only, publicar build prebuilt e imprimir resumo sem substituição de comando.
  - Evidência: workflow bloqueia sem confirmação/marcador; SHA é impresso no resumo como texto literal. Prova com valor `$(touch ...)` confirmou que não houve execução de comando.
- [x] **T3 — Documentação:** Atualizar fluxo de release, guia de secrets e índice de workflows.
  - Evidência: `docs/DEPLOYMENT_RELEASE_FLOW.md`, `.github/SETUP_SECRETS.md`, `.github/README.md`.
- [x] **T4 — Revisão documental e impacto de IA:** Avaliar Copiloto e MCP e revisar referências tocadas.
  - Evidência: spec registra não impacto Copiloto e impacto MCP limitado à precondição read-only; nenhum contrato alterado.
- [x] **T5 — Validação:** Executar parser YAML, `git diff --check` e `npm run typecheck`.
  - Evidência: parser YAML e `git diff --check` passaram na worktree da PR; `npm run typecheck` terminou com exit code 0 no workspace principal.
- [x] **T6 — Fechamento:** Atualizar status e registrar limites operacionais pendentes.
  - Evidência: implementação/documentação prontas nesta PR; revisão de variáveis Production e configuração do marcador Beta permanecem pré-requisitos da primeira execução. Nenhum deploy foi executado.
