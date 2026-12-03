# Tarefas — seo-loja-indexacao

- [x] **T1 — Spec & Plano:** criar `spec.md`, `plan.md`, `tasks.md` e registrar em `specs/features/README.md`.
- [x] **T2 — Sitemap, Robots e HTML base (`RF-1`, `RF-2`, `RF-3`):** atualizar `public/sitemap.xml`, `public/robots.txt` e `index.html`.
- [x] **T3 — Metadados dinâmicos e JSON-LD (`RF-4`, `CA-2`):** criar `src/app/utils/storeSeo.ts` e integrar em `src/app/pages/PublicCatalog.tsx`.
- [x] **T4 — Validação (`CA-1`–`CA-3`):** criar `tests/unit/store-seo.test.ts` e rodar `npm run typecheck` + Vitest.
- [x] **T5 — Preview SSR/HTMLRewriter na borda (`RF-5`):** criar `cloudflare/frontend-worker/src/index.js` + `binding = "ASSETS"` no `wrangler.toml` + testes em `tests/unit/cloudflare-frontend-worker.test.ts`.
