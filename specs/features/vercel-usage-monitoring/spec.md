# Monitoramento de Uso de Recursos da Vercel (Alerta ≥ 80%)

- **ID:** `vercel-usage-monitoring`
- **Status:** Bloqueada (aguardando plano Vercel Pro/Enterprise para `/v1/billing/charges`)
- **Responsável:** Equipe Luisices / Antigravity
- **Atualizado em:** `2026-12-01`
- **Referências:**
  - Script: [check-vercel-usage.mjs](../../../scripts/check-vercel-usage.mjs)
  - Workflow: [monitor-vercel-usage.yml](../../../.github/workflows/monitor-vercel-usage.yml)
  - Referência similar: [monitor-github-pages-origin-tls.yml](../../../.github/workflows/monitor-github-pages-origin-tls.yml)

## Problema e contexto

Os ambientes Dev (`dev.luisices.com.br`) e Beta (`beta.luisices.com.br`) estão hospedados na Vercel (plano Hobby). Caso o consumo mensal de Fast Data Transfer, Function Invocations, Active CPU Time, Provisioned Memory ou CDN Requests atinja 100% da cota, a Vercel pode pausar recursos até o reset mensal. É necessário monitorar o consumo periodicamente e alertar assim que qualquer recurso atingir **80%** do limite.

## Objetivos

- Consultar periodicamente o uso do ciclo mensal atual na Vercel via API (`GET /v1/billing/charges` em formato FOCUS v1.3) para os tokens configurados (`VERCEL_TOKEN` e `VERCEL_DEV_TOKEN`).
- Calcular o percentual de consumo de cada métrica contra os limites do plano Hobby e disparar alerta quando qualquer recurso atingir `>= 80%`.
- Suportar notificação via **Uptime Kuma** (`UPTIME_KUMA_VERCEL_USAGE_PUSH_URL`), **GitHub Issue** automática e falha de workflow no GitHub Actions.
- Registrar claramente restrições de plano (ex.: `HTTP 403` caso a conta Hobby não libere o endpoint de billing programático) sem mascarar o resultado.

## Requisitos funcionais

- **RF-1:** Consultar `GET https://api.vercel.com/v1/billing/charges` para a janela móvel de 30 dias UTC (`now - 30 dias` → `now`) com `teamId` explícito (`team_xHdIC3D6Ap0h3WLYWz9ywzNI`) para cada ambiente com token configurado.
- **RF-2:** Mapear registros JSONL (FOCUS v1.3) para as métricas Hobby (`Fast Data Transfer`, `Fast Origin Transfer`, `Function Invocations`, `CDN Requests`, `Active CPU Time`, `Provisioned Memory Time`).
- **RF-3:** Alertar quando `percent >= 80` (configurável via `ALERT_THRESHOLD_PERCENT`) ou quando a coleta estiver incompleta (qualquer ambiente falhar ou sem `teamId`), com timeout de 10s e isolamento por canal (`Uptime Kuma`, `WhatsApp Evolution`, `GitHub Issue`) antes de falhar o workflow.

## Impacto na documentação

- **Copiloto (Gemini) e MCP/ChatGPT:** Não impactados (rotina operacional de infraestrutura em GitHub Actions).
- **Documentação atualizada:** [specs/features/README.md](../README.md).
