# Tarefas — seo-loja-indexacao

- [x] **T1 — Spec & Plano:** criar `spec.md`, `plan.md`, `tasks.md` e registrar em `specs/features/README.md`.
- [x] **T2 — Sitemap, Robots e HTML base (`RF-1`, `RF-2`, `RF-3`):** atualizar `public/sitemap.xml`, `public/robots.txt` e `index.html`.
- [x] **T3 — Metadados dinâmicos e JSON-LD (`RF-4`, `CA-2`):** criar `src/app/utils/storeSeo.ts` e integrar em `src/app/pages/PublicCatalog.tsx`.
- [x] **T4 — Validação (`CA-1`–`CA-3`):** criar `tests/unit/store-seo.test.ts` e rodar `npm run typecheck` + Vitest.
- [x] **T5 — Preview SSR/HTMLRewriter na borda (`RF-5`):** criar `cloudflare/frontend-worker/src/index.js` + `binding = "ASSETS"` no `wrangler.toml` + testes em `tests/unit/cloudflare-frontend-worker.test.ts`.
- [x] **T6 — Desempenho e acessibilidade da vitrine:** limitar a espera de metadados no Worker, dividir modais em chunks sob demanda, reduzir downloads eager de imagens, restaurar zoom e rotulagem/teclado acessíveis; remover preconnects sem uso inicial e priorizar API/CDN.
  - Evidência: `npm run typecheck` passou; `npm run build` passou; 3 arquivos Vitest passaram com 37 testes (`store-seo`, `cloudflare-frontend-worker`, `cloudflare-workers`); `git diff --check` passou. Build gerou chunks separados dos três modais.
  - Limitação da medição inicial: o PSI API respondeu 429; um relatório posterior recuperado está documentado em T7, sem comparação pós-correção ainda.
  - Copiloto (Gemini) e MCP/ChatGPT sem impacto: nenhum fluxo, contrato ou endpoint foi alterado.
- [x] **T7 — LCP, dependências de inicialização e apontamentos restantes do PSI:** responder configurações públicas junto dos produtos via endpoint HTTP (campo opcional, projetado por allowlist; callable preservada), pré-carregar o primeiro banner na resposta HTML do Worker, separar chunks administrativos/Firebase/telemetria e corrigir contraste, rótulos e área de toque do carrossel.
  - Base: PSI Mobile `eevhap4ufb5jck0v4vxtzh`, LCP 9,7 s, CLS 0,209, 320 KiB estimados em imagens e acessibilidade 92.
  - Compatibilidade: quando a API Edge retorna erro, reaproveitar o fallback GCP existente e ler `storeSettings/public` sob demanda, sem bloquear o caminho de sucesso da API.
  - Isolamento do Firebase Emulator: quando `VITE_USE_FIREBASE_EMULATOR=true`, usar a callable local diretamente para que os testes recebam fixtures isolados em vez do catálogo encaminhado pelo proxy `/api`.
  - Compatibilidade do fallback: respostas não JSON da API Edge são classificadas como falha de infraestrutura para acionar o fallback GCP; em Emulator, o catálogo usa callable local e preserva fixtures isolados.
  - Evidência: typecheck/build locais passaram; 53 testes focados iniciais e 28 testes após a correção do fallback passaram; PR Fast Checks e CodeQL passaram; Dev e Beta foram publicados e responderam HTTP 200. A API pública Beta retornou `storefrontSettings` e 13 produtos.
  - Evidência adicional: PR #237 passou Fast Checks, CodeQL e Semgrep; o merge `d31cf2b` foi implantado em Dev e Beta, com vitrines HTTP 200 e API Beta respondendo configurações e 13 produtos. No PR #236, quatro shards E2E, security rules, Fast Checks, CodeQL e Semgrep passaram.
  - Pendências de mensuração: gerar nova execução PSI para comparar LCP/FCP/TBT/CLS. Redimensionamento de imagens não ativado enquanto custo/entitlement Cloudflare não estiverem confirmados; logo 404 depende de dado publicado.
