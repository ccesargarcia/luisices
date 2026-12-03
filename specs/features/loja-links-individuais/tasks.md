# Tarefas — loja-links-individuais

- [x] **T1 — Utilitário de Slug (`RF-1`):** criar helper determinístico de slug `<nome-slug>-<id>` com extração segura de `id` e testes unitários.
- [x] **T2 — Roteamento SPA & Modal Deep-Link (`RF-2`, `CA-1`):** adicionar `/loja/:productSlug` e `/catalogo/:productSlug` em `src/app/routes.tsx`, sincronizar URL ao abrir/fechar produto em `PublicCatalog.tsx` e adicionar botão de compartilhar/copiar link.
- [x] **T3 — SEO Client-Side por Produto (`RF-3`):** estender `src/app/utils/storeSeo.ts` para metadados e `JSON-LD` do produto ativo.
- [x] **T4 — Borda Cloudflare: Preview por Produto + Sitemap Dinâmico (`RF-4`, `RF-5`, `CA-2`, `CA-3`):** atualizar `cloudflare/frontend-worker/src/index.js` e adicionar testes em `tests/unit/cloudflare-frontend-worker.test.ts`.
- [x] **T5 — Validação & Documentação (`CA-4`):** executar `npm run typecheck`, Vitest, revisar docs/specs e publicar na `develop`.
