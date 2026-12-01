# Plano de implementação — `vercel-usage-monitoring`

## Abordagem

Implementar `scripts/check-vercel-usage.mjs` em Node.js ESM sem dependências externas e orquestrá-lo em `.github/workflows/monitor-vercel-usage.yml` a cada 6 horas (`cron`) e via `workflow_dispatch`.

## Validação

- `npm run typecheck`
- `npx vitest run tests/unit/check-vercel-usage.test.ts` (parse JSONL FOCUS v1.3, cálculo de %, disparo do alerta em `>= 80%`, tratamento de `403` em conta Hobby).
- Execução remota via `workflow_dispatch` após sincronização do workflow na branch padrão (`main`).
