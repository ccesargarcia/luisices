# Tarefas — `vercel-usage-monitoring`

- [x] **T1:** Criar `scripts/check-vercel-usage.mjs` com parser FOCUS v1.3, limites Hobby e alertas em `>= 80%`.
- [x] **T2:** Criar `.github/workflows/monitor-vercel-usage.yml`.
- [x] **T3:** Criar testes unitários em `tests/unit/check-vercel-usage.test.ts` e validar `npm run typecheck` + Vitest.
- [x] **T4:** Validar execução remota com `VERCEL_TOKEN` / `VERCEL_DEV_TOKEN` no GitHub Actions.
  - Evidência: run `46768447820` confirmou fluxo de alerta (Uptime Kuma + Issue), porém a Vercel retornou `HTTP 404: Plan not found.` em `/v1/billing/charges` no plano Hobby; `cron` removido para evitar falsos alertas até upgrade para Pro.
