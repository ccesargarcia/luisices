# Tarefas — loja-links-individuais

- [x] **T1 — Utilitário de Slug (`RF-1`):** criar helper determinístico de slug `<nome-slug>-<id>` com extração segura de `id` e testes unitários.
- [x] **T2 — Roteamento SPA & Modal Deep-Link (`RF-2`, `CA-1`):** adicionar `/loja/:productSlug` e `/catalogo/:productSlug` em `src/app/routes.tsx`, sincronizar URL ao abrir/fechar produto em `PublicCatalog.tsx` e adicionar botão de compartilhar/copiar link.
- [x] **T3 — SEO Client-Side por Produto (`RF-3`):** estender `src/app/utils/storeSeo.ts` para metadados e `JSON-LD` do produto ativo.
- [x] **T4 — Borda Cloudflare: Preview por Produto + Sitemap Dinâmico (`RF-4`, `RF-5`, `CA-2`, `CA-3`):** atualizar `cloudflare/frontend-worker/src/index.js` e adicionar testes em `tests/unit/cloudflare-frontend-worker.test.ts`.
- [x] **T5 — Validação & Documentação (`CA-4`):** executar `npm run typecheck`, Vitest, revisar docs/specs e publicar na `develop`.

- [x] **T6 — Compartilhamento WhatsApp (`RF-6`, `CA-5`):** adicionar URL de compartilhamento reutilizável, botão nos cards e botão ao lado de “Copiar link” na prévia. Preservar o ambiente da URL, abrir WhatsApp sem destinatário fixo e manter o CTA de consulta comercial separado.
  - Evidência: `src/app/utils/productSharing.ts` reutiliza a resolução de host existente; `npm run typecheck` passou.
  - Copiloto (Gemini) e MCP/ChatGPT sem impacto: ação apenas de frontend para compartilhar link público; nenhuma ferramenta, permissão, contrato ou dado do backend é alterado.
- [x] **T7 — Atualizar documentação e validar (`CA-5`):** atualizar este spec, plano, índice de specs e guia de funcionalidades; executar `npm run typecheck` e registrar evidências.
  - Evidência: spec, plano, índice e `docs/FUNCIONALIDADES.md` atualizados; links locais conferidos; `npm run typecheck` e `git diff --check` passaram.
- [ ] **T8 — Validar em Dev/Beta e preparar promoção (`CA-5`):** revisar os botões em viewport móvel e confirmar URLs geradas em Dev/Beta antes de preparar entrega em Produção.
  - Evidência: deploys Dev/Beta concluídos no SHA `667f001d3e3f694e7021e299a709dbe6ec4eeb36`; `dev.luisices.com.br`, `beta.luisices.com.br` e `loja.beta.luisices.com.br` responderam HTTP 200. Revisão visual mobile dos botões ainda pendente.

- [x] **T13 — Reverter prévia mobile e corrigir apontamento Codex:** restaurar o modal anterior a pedido da pessoa usuária e substituir as cores hexadecimais reintroduzidas pela reversão por tokens semânticos do Design System. Sem impacto em API, Copiloto Gemini ou MCP/ChatGPT.
