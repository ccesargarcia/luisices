# Tarefas — `beta-storefront-redesign`

- [x] **T1 — [RF-1, RF-2, RF-3]:** Aplicar visual Boutique Liquid Glass condicionado a `isBetaDashboardRedesignEnabled()` em `src/app/pages/PublicCatalog.tsx` (barra de busca/ações, hero, cards de produto e barra flutuante mobile da sacola).
- [x] **T2 — [CA-2, CA-3]:** Validar `npm run typecheck` e testes unitários Vitest.
- [x] **T3 — Revisão documental e impacto de IA:** atualizar `specs/features/README.md` e evidências em `spec.md`, confirmando não impacto em Copiloto/MCP.
- [x] **T4 — Paridade visual nos previews Cloudflare:** incluir `VITE_STOREFRONT_PREVIEW_ENV` no gate do redesign e cobrir os ambientes Dev/Beta em `tests/unit/beta-host.test.ts`; validar por build/teste e reimplantar o mesmo SHA em Dev/Beta.
  - Evidência: `npm run typecheck`, `npm run build` e Vitest (`beta-host.test.ts`, `cloudflare-frontend-worker.test.ts`) passaram. O SHA `c24d6932843dbf24a2b8dba106df41313f04cb72` foi publicado nos previews Worker e Vercel Dev e promovido nos previews Worker e Vercel Beta.
- [x] **T5 — Migrar a prévia para diálogo responsivo:** usar `ResponsiveDialog` e manter o botão X acima do conteúdo, com alvo tátil de 44 px e espaço reservado para compartilhar/copiar. Preservar rolagem em retrato/paisagem e deixar a rota da loja controlar o histórico sem entradas duplicadas.
  - Evidência: `PublicCatalog` usa `ResponsiveDialog` sem gerenciar histórico próprio; o fechamento substitui a rota do produto pela da loja. E2E monta o componente real e cobre `/loja`, `/catalogo` e root do subdomínio, com Back, X, troca desktop/mobile e adição à sacola sem reabrir a prévia.
- [ ] **T6 — Validar a prévia em mobile:** executar typecheck e E2E da loja; revisar a posição do painel, do X e das ações em viewport móvel antes de concluir.
  - `PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser)" npm run test:catalog-preview` passou no Termux: 14/14. Os testes focados Vitest passaram: 2 arquivos, 16/16. T6 segue aberta para conferência do teclado virtual e insets físicos; `adb devices -l` não encontrou aparelho conectado e viewport emulada não representa IME nem recorte real.
