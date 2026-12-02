# Tarefas — `beta-dashboard-redesign`

Cada tarefa aponta para requisito/critério de `spec.md`. Marque `[x]` somente após concluir e verificar.

- [x] **T1 — [RF-1, RF-2, RF-3, RF-4, RF-5, RF-6]:** Criar `src/app/components/dashboard/BetaDashboardView.tsx` traduzindo as telas Desktop e Mobile do Stitch (`Luisices Redesign`) com tokens semânticos de `src/styles/theme.css` (zero hex hardcoded), `Card`/`Badge`/`Button`/`ChartContainer` e dados reais do Dashboard.
  - Evidência: `src/app/components/dashboard/BetaDashboardView.tsx` criado; verificação `rg -n "#[0-9a-fA-F]{3,8}"` retornou `NO_RAW_HEX_FOUND`.
- [x] **T2 — [RF-1, RF-7]:** Integrar `BetaDashboardView` em `src/app/pages/Dashboard.tsx` atrás do gate `isVercelBetaHost()`, mantendo intactos a lista/grid de pedidos, busca, filtros, `DashboardBulkBar`, diálogos e o fluxo clássico para Dev/Produção.
  - Evidência: `isBetaDashboardRedesignEnabled()` em `src/app/utils/betaHost.ts` + ramo condicional em `src/app/pages/Dashboard.tsx` (em `import.meta.env.DEV` aceita `?betaRedesign=1` apenas para pré-visualização local).
- [x] **T3 — [CA-1, CA-2, CA-3, CA-4]:** Adicionar testes unitários garantindo isolamento por host (`isVercelBetaHost()`), respeito a `visibleCards`, estados vazios e ausência de regressão de grid/Sonner; executar `npm run typecheck` e testes Vitest.
  - Evidência: `npm run typecheck` (exit 0) e `vitest run tests/unit/beta-host.test.ts tests/unit/beta-dashboard-view.test.tsx` aprovados.
- [x] **T4 — Revisão documental e impacto de IA:** revisar docs/specs do domínio contra o comportamento implementado; confirmar explicitamente não impacto no Copiloto (Gemini) e MCP/ChatGPT; atualizar `specs/features/README.md`, status e evidências desta spec.
  - Evidência: `specs/features/README.md` e `spec.md` atualizados com status `Em andamento` (aguardando validação visual local do usuário antes de commit/deploy Beta); zero impacto em Copiloto/MCP confirmado.
- [ ] **T5 — Fechamento:** atualizar status após validação visual no Beta e registrar somente validações realmente executadas.
  - Evidência: aguardando validação visual local (`?betaRedesign=1`) e posterior publicação/validação em `beta.luisices.com.br`.
