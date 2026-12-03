# Tarefas — storefront-worker-preview-promotion

Cada tarefa aponta para requisito/critério de `spec.md`. Marque `[x]` somente após concluir e verificar.

- [x] **T1 — Isolar ambientes Wrangler (`RF-1`, `RF-4`):** criar Worker Dev/Beta com workers.dev e desativar o deploy base, mantendo produção inalterada.
  - Evidência: teste de configuração confirma nomes distintos, ausência de rotas de preview e `workers_dev=false` no ambiente base.
- [x] **T2 — Seleção de ambiente no Worker/frontend (`RF-4`, `RF-5`):** API/CDN por preview, fallback Dev→Beta compartilhado, canonical de Produção, noindex e API/link por ambiente no bundle preview.
  - Evidência: testes cobrem API/CDN, token/query, noindex e origem do link.
- [x] **T3 — Deploy automático Dev e promoção Beta (`RF-2`, `RF-3`, `RF-6`):** workflows Dev cobrem todos os caminhos promovíveis, smoke test e workflow manual Beta existente com confirmação, ancestralidade e runs Vercel/Worker Dev verdes no mesmo SHA.
  - Evidência: no SHA `9c2d4b4ca082eb6891279391f49acc31d842ffd3`, `deploy-dev.yml` (#47216675772), Vercel Dev (#47216675656) e Worker Dev (#47216675710) concluíram com sucesso; a promoção Beta (#47217131557) validou o mesmo SHA e publicou a Vercel e o Worker preview sem custom routes.
- [x] **T4 — Validação local:** typecheck, build e quatro arquivos de teste unitário relevantes.
  - Evidência: `npm run typecheck` passou; Vitest passou com 54 testes em 4 arquivos; `npm run build` concluiu com sucesso e manteve seis avisos conhecidos de `__VITE_PUBLIC_ASSET__...` não resolvidos no build. YAML e TOML dos dois Workers são válidos.
  - Limitação: dry-run local do Wrangler não executa em Android arm64 (workerd não oferece essa plataforma); o deploy e smoke test serão validados no runner Linux após o merge.
- [x] **T5 — Revisão documental e impacto de IA:** atualizar documentação viva, spec, índice e links; confirmar não impacto em Copiloto e MCP.
  - Evidência: documentos revisados e justificativa de integrações incluída.
- [x] **T6 — Fechamento:** registrar runs, SHA e URLs dos dois previews; só concluir quando ambos os smoke tests passarem.
  - Evidência: SHA `9c2d4b4ca082eb6891279391f49acc31d842ffd3`; Dev Worker run [47216675710](https://github.com/ccesargarcia/luisices/actions/runs/47216675710) — `https://luisices-frontend-dev-preview.caiogarcia.workers.dev/loja/`; Beta promotion run [47217131557](https://github.com/ccesargarcia/luisices/actions/runs/47217131557) — Vercel `https://luisices-qt6yfbsdk-luisices.vercel.app` e Worker `https://luisices-frontend-beta-preview.caiogarcia.workers.dev/loja/`. Ambos os smokes passaram: HTTP 200, canonical de Produção, noindex e preload em `cdn-dev`; `/index.html` confirmou HTTP 200 com `X-Robots-Tag: noindex` após seguir a normalização 307.
