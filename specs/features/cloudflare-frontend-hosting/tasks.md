# Tarefas — cloudflare-frontend-hosting

Cada tarefa aponta para requisito/critério de `spec.md`. Marque `[x]` somente após concluir e verificar.

- [x] **T1 — Criar configuração do Worker estático (`RF-1`, `RF-2`):** criar `cloudflare/frontend-worker/wrangler.toml` (`[assets]` com `directory = "../../dist"`, `not_found_handling = "single-page-application"`) e `public/_headers` com políticas de cache (`no-cache` para HTML, `immutable` para `/assets/*`) e headers de segurança.
  - Evidência: `cloudflare/frontend-worker/wrangler.toml`, `public/_headers` e `.github/workflows/deploy-cloudflare-frontend-preview.yml` criados; `npm run typecheck`, `VITE_BASE_PATH=/ npm run build` (`dist/_headers` gerado) e `vitest run tests/unit/cloudflare-workers.test.ts` (26/26) aprovados.
- [x] **T2 — Deploy e validação em preview (`RF-4`, `CA-1`):** publicar o Worker sem alterar ainda o DNS de `luisices.com.br` (testando via URL `workers.dev` ou subdomínio de preview), validando HTTP `200` em `/`, `/login`, `/loja/`, `/acompanhar/teste` e carregamento de assets.
  - Evidência: run `#46982826254` (`success`) em `https://luisices-frontend-prod.caiogarcia.workers.dev`; `/login` e `/loja/` retornaram `HTTP/2 200` com `cache-control: no-cache, no-store, must-revalidate`, `x-frame-options: DENY`, `x-content-type-options: nosniff`, `COOP: same-origin-allow-popups` e `HSTS`; `/assets/main-BMeh_xyh.js` retornou `HTTP/2 200` com `cache-control: public, max-age=31536000, immutable`.
- [x] **T3 — Atualizar workflow de Produção e realizar corte DNS (`RF-3`, `RF-5`, `CA-2`, `CA-3`):** atualizar `.github/workflows/deploy.yml` / `deploy-production.yml` para publicar `cloudflare/frontend-worker`, auditar DNS (`npm run cloudflare:status`), vincular `luisices.com.br` e `www.luisices.com.br` preservando `MX`/e-mail/aliases e validar no navegador.
  - Evidência: PR #220 mesclado em `main` (`18db354`), `Production Release (main)` (`#46985525122`) verde e `https://luisices.com.br/login` + `/assets/*` respondendo `HTTP/2 200` pela Cloudflare (`workers.dev` em `HTTP/2 404`).
- [x] **T4 — Aposentar monitoramento legado do GitHub Pages e validar (`CA-2`):** desativar `monitor-github-pages-origin-tls.yml` após estabilização e executar `npm run typecheck` + testes unitários aplicáveis.
  - Evidência: removido cron diário de `monitor-github-pages-origin-tls.yml`, removido `deploy-cloudflare-frontend-preview.yml`, e `npm run typecheck` + `tests/unit/cloudflare-workers.test.ts` (26/26) aprovados.
- [x] **T5 — Revisão documental e impacto de IA:** atualizar `docs/DEPLOYMENT_RELEASE_FLOW.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/ARQUITETURA_E_MONITORAMENTO.md` e `.agents/skills/luisices-cloudflare/SKILL.md`; confirmar não impacto em Copiloto (Gemini) e MCP/ChatGPT e conferir links.
  - Evidência: guias de release/arquitetura/Vercel e skill Cloudflare atualizados; Copiloto (Gemini) e MCP/ChatGPT confirmados sem impacto; links conferidos.
- [x] **T6 — Fechamento:** atualizar status da spec para `Concluída` após todas as validações executadas.
  - Evidência: status atualizado para `Concluída` com resultados observados registrados.
