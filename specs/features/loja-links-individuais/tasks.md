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

- [x] **T14 — Corrigir seleção de URLs do sitemap dinâmico (`RF-5`, `CA-3`):** manter `/sitemap.xml` alimentado pelo catálogo público atual, incluir somente `/loja` e produtos ativos, retirar rotas de autenticação e a rota `/catalogo` que canonicaliza para `/loja`; deixar `public/sitemap.xml` como fallback mínimo. Provar com chamadas consecutivas que um produto recém-adicionado ao payload do catálogo aparece sem alteração de código.
  - Evidência fail-first: antes da correção, `npx vitest run tests/unit/cloudflare-frontend-worker.test.ts tests/unit/store-seo.test.ts --reporter=verbose` falhou em 2 testes: o sitemap incluía `/catalogo`/auth e o fallback estático tinha entradas não canônicas. Depois da correção, o mesmo comando passou com 2 arquivos e 19 testes.
  - Produtos continuam dinâmicos: são lidos de `/api/public-catalog-products`; não há deploy por inclusão. A resposta pode levar o tempo normal de atualização das camadas de cache.
  - Copiloto (Gemini) e MCP/ChatGPT sem impacto: mudança apenas na lista pública de URLs da resposta HTTP do Worker, sem alterar contratos, ferramentas ou dados dessas integrações.

- [x] **T15 — Manter sitemap estável em falha transitória da API (`RF-5`, `CA-3`):** armazenar o último XML dinâmico válido por ambiente, servi-lo durante falhas transitórias e usar o arquivo estático mínimo somente antes do primeiro sucesso; limitar cache público a 60 segundos.
  - Evidência fail-first: o novo teste reproduziu que, após um sitemap dinâmico válido, uma resposta 503 fazia o Worker retornar `<urlset>static</urlset>` e perder URLs de produtos.
  - Testes direcionados após a correção: `tests/unit/cloudflare-frontend-worker.test.ts` e `tests/unit/store-seo.test.ts` passaram (24/24), cobrindo retenção e atualização dos produtos, catálogo vazio, Prod/Dev/Beta, fallback Dev→API Beta, `HEAD` e falhas de cache. `npm run typecheck` e `npm run build` passaram. A suíte completa ficou em 4.579 aprovados, 1 ignorado e 2 falhas não relacionadas em `firebase-storage-notice-image.test.ts` (espera URL direta Firebase, recebe CDN Dev; arquivos fora do escopo desta mudança).
  - Copiloto (Gemini) e MCP/ChatGPT sem impacto: cache interno do XML público no Worker; sem alteração de contratos, ferramentas ou dados dessas integrações.

- [x] **T16 — Impedir indexação de Dev/Beta nos hosts Vercel (`RF-7`, `CA-5`):** enviar `X-Robots-Tag: noindex, nofollow, noarchive` em todas as rotas dos hosts Dev/Beta, inclusive `luisices.vercel.app`, via `vercel.json`, sem aplicar a regra aos domínios de Produção. Validar os hosts ao vivo depois do deploy.
  - Evidência fail-first: `curl -I` em `dev.luisices.com.br/loja` e `beta.luisices.com.br/loja` retornou HTTP 200 sem `X-Robots-Tag`; as respostas vieram da Vercel. Os Workers `workers.dev` com noindex não atendem esses domínios customizados.
  - Teste fail-first: `tests/unit/vercel-preview-indexing.test.ts` falhou antes da regra por host. Depois, os testes de sitemap/indexação passaram (3 arquivos, 25/25), o teste isolado passou (1/1) e `npm run typecheck` passou.
  - Deploy Dev: Vercel `52841968624` e Worker preview `52841968653` passaram; o workflow Dev `52841968636` também concluiu com sucesso. `curl -I` confirmou o header nos cinco hosts Dev.
  - Deploy Beta: workflow de promoção `52842522209` passou. `curl -I` confirmou o header nos dois hosts customizados Beta, no alias padrão `luisices.vercel.app` e nos sitemaps Beta. Produção (`https://luisices.com.br/loja`) respondeu HTTP 200 sem `X-Robots-Tag`.
  - Copiloto (Gemini) e MCP/ChatGPT sem impacto: cabeçalho de indexação das páginas web, sem alteração de APIs, ferramentas ou permissões.
