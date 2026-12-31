# Tarefas — gsc-sitemap-submit

- [x] **T1 — RF-1/RF-2:** observar transições de URLs públicas por produto e publicação, coalescendo eventos em fila privada.
  - Evidência: `functions/orders/gscSitemapSubmission.js`; eventos de produto só entram quando a projeção da URL muda.
- [x] **T2 — RF-3/RF-4/RF-5:** submeter somente depois de comprovar que o sitemap servido está atualizado; não expor gatilhos em Dev/Beta.
  - Evidência: fila privada e espera 210s; confere apenas os produtos alterados normalmente e o catálogo completo ao republicar a loja; guardas por `GCLOUD_PROJECT`.
- [x] **T3 — Deploy:** atualizar mapa e fixture sem incluir exports de produção em Dev.
  - Evidência: `scripts/functions-deploy-map.mjs`, `tests/fixtures/functions-exports.json` e teste de cobertura.
- [x] **T4 — Validação e revisão rígida local:** executar testes/typecheck/lint e concluir varredura independente completa.
  - Evidência: teste focado de 4 arquivos/67 testes aprovado; Firestore Emulator 2/2; typecheck; lint 140 arquivos Functions; `git diff --check`; revisor independente local aprovou a matriz completa. A CI e a revisão externa da PR ainda ficam pendentes no T7.
- [ ] **T5 — Permissão remota:** autorizar a service account de runtime em `sc-domain:luisices.com.br` e confirmar uma submissão real.
  - Evidência: ainda pendente; permissão Owner do usuário humano não comprova permissão do runtime.
- [x] **T6 — Documentação e impacto de IA:** revisar guias e declarar impacto no Copiloto/MCP.
  - Evidência: docs e catálogo atualizados; Copiloto/MCP sem impacto porque nenhum contrato ou fluxo foi alterado.
- [ ] **T7 — Fechamento:** status Concluída somente após testes, revisão, CI e autorização real.
  - Evidência: pendente.
