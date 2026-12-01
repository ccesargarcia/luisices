# Tarefas — beta-dashboard-redesign

- [x] **T1 — RF-1/RF-5:** implementar gate de allowlist e interruptor de rollback.
  - Evidência: `src/app/utils/betaHost.ts`.
- [x] **T2 — RF-2/RF-3:** priorizar alertas no Beta e melhorar grade responsiva de KPIs sem alterar o fluxo de pedidos.
  - Evidência: `Dashboard.tsx`, `DashboardHeaderMetrics.tsx`, `theme.css`.
- [x] **T3 — RF-4:** aplicar estilo Beta aos toasts usando tokens e safe area.
  - Evidência: `sonner.tsx`, `theme.css`.
- [x] **T4 — Validação local:** executar typecheck obrigatório e revisar gate/escopo CSS/documentação; inspeção visual autenticada fica pendente.
  - Evidência: `npm run typecheck` concluiu com código 0; `git diff --check` sem apontamentos. Sem deploy.
- [x] **T5 — Revisão documental e impacto de IA:** atualizar guias/specs e registrar não impacto de Copiloto/MCP.
  - Evidência: `docs/FUNCIONALIDADES.md`, `docs/VERCEL_BETA_ROUTING.md`, `design.md`, índice; Gemini e MCP sem mudança de contrato.
- [x] **T6 — Fechamento local:** registrar resultados reais e manter sem deploy; a spec continua Em andamento até validação visual no Beta.
  - Evidência: implementação e documentação locais concluídas; nenhuma publicação executada.
