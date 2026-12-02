# Tarefas — vercel-beta-manual-promotion

- [x] **T1 — RF-1/RF-2:** Fixar projeto Beta e manter validação de SHA/branch, removendo descoberta dinâmica e mutações de projeto/domínio.
  - Evidência: `.github/workflows/deploy-vercel-beta.yml` usa IDs fixos e não contém operações Cloudflare/Firebase Auth.
- [x] **T2 — RF-3/RF-4/RF-5/RF-6/RF-7:** Exigir confirmação/marcador; manter readiness MCP read-only; propagar erros de deploy e imprimir resumo sem substituição de comando.
  - Evidência: workflow bloqueia sem confirmação/marcador; SHA é impresso literalmente; `set -euo pipefail` impede erro do Vercel ser mascarado.
- [x] **T3 — Documentação:** Atualizar fluxo de release, guia de secrets e índice de workflows.
  - Evidência: `docs/DEPLOYMENT_RELEASE_FLOW.md`, `.github/SETUP_SECRETS.md`, `.github/README.md`.
- [x] **T4 — Revisão documental e impacto de IA:** Avaliar Copiloto e MCP e revisar referências tocadas.
  - Evidência: spec registra não impacto Copiloto e impacto MCP limitado à precondição read-only; nenhum contrato alterado.
- [x] **T5 — Validação:** Executar parser YAML, `git diff --check` e `npm run typecheck`.
  - Evidência: parser YAML e `git diff --check` passaram na worktree da PR; `npm run typecheck` terminou com exit code 0 no workspace principal.
- [x] **T6 — Fechamento:** Registrar limites operacionais e confirmar o compartilhamento intencional do backend Dev.
  - Evidência: Vercel Production Beta configurada; deploy ainda não executado.
- [ ] **T7 — Sincronização segura para `develop`:** Portar workflow, documentação e correção determinística do teste Alexa para a branch que será selecionada no dispatch.
  - Evidência pendente: PR para `develop`, checks e revisão antes do dispatch.
