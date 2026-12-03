# Tarefas — `beta-storefront-redesign`

- [x] **T1 — [RF-1, RF-2, RF-3]:** Aplicar visual Boutique Liquid Glass condicionado a `isBetaDashboardRedesignEnabled()` em `src/app/pages/PublicCatalog.tsx` (barra de busca/ações, hero, cards de produto e barra flutuante mobile da sacola).
- [x] **T2 — [CA-2, CA-3]:** Validar `npm run typecheck` e testes unitários Vitest.
- [x] **T3 — Revisão documental e impacto de IA:** atualizar `specs/features/README.md` e evidências em `spec.md`, confirmando não impacto em Copiloto/MCP.
- [ ] **T4 — Paridade visual nos previews Cloudflare:** incluir `VITE_STOREFRONT_PREVIEW_ENV` no gate do redesign e cobrir os ambientes Dev/Beta em `tests/unit/beta-host.test.ts`; validar por build/teste e reimplantar o mesmo SHA em Dev/Beta.
