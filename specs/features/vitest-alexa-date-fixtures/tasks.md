# Tarefas — vitest-alexa-date-fixtures

- [x] **T1 — RF-1:** Fixar relógio e restaurar timers na suíte Alexa afetada.
  - Evidência: `beforeEach` usa `vi.useFakeTimers` somente para `Date`; `afterEach` chama `vi.useRealTimers`.
- [x] **T2 — RF-2:** Configurar reporter Vitest e atualizar troubleshooting.
  - Evidência: `pr-checks.yml` usa `--reporter=dot`; `.github/TROUBLESHOOT_TESTS.md` documenta o padrão.
- [x] **T3 — Validação local:** Rodar teste focado, suíte unitária, typecheck, parser YAML e `git diff --check`.
  - Evidência: `pricing-modes.test.ts` 31/31 passou; suíte unitária 145 arquivos passou (1.535 aprovados, 1 ignorado); typecheck, YAML e diff check passaram. Dependências locais Vitest 5.1.1 diferem do lockfile da PR (5.0.1).
- [x] **T4 — Reteste CI e Codex:** Acompanhar checks e pedir revisão do Codex no head com as correções.
  - Evidência: no commit `b3b3004`, check rápido, quatro shards E2E, CodeQL, análises, Semgrep e Preview passaram; Codex terminou sem achados.
- [x] **T5 — Fechamento:** Registrar resultados finais e atualizar status.
  - Evidência: mudança concluída; não houve deploy Beta nem merge em `main`.
