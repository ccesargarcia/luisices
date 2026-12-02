# Plano de implementação — cloudflare-frontend-hosting

## Abordagem

Substituir o destino de publicação do frontend estático de Produção (`dist/`) do **GitHub Pages** para **Cloudflare Workers Static Assets** em um Worker dedicado (`cloudflare/frontend-worker/`), usando `not_found_handling = "single-page-application"` para servir rotas SPA diretamente com HTTP `200`, sem executar código JS no Worker para requisições de assets (custo adicional \$0). A transição é feita em 2 etapas: primeiro deploy em URL de pré-visualização para validação sem risco, depois corte DNS controlado de `luisices.com.br` e `www.luisices.com.br`.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Worker Frontend (novo) | `cloudflare/` | Criar `cloudflare/frontend-worker/wrangler.toml` com `[assets]` apontando para `../../dist` e `not_found_handling = "single-page-application"`. |
| Headers estáticos | `public/` | Adicionar/revisar `public/_headers` (`Cache-Control: public, max-age=0, must-revalidate` para HTML e `max-age=31536000, immutable` para `/assets/*`, além de headers de segurança). |
| Workflow Produção | `.github/workflows/deploy.yml` e `deploy-production.yml` | Substituir (ou parametrizar) `upload-pages-artifact` / `deploy-pages` por `npx wrangler deploy -c cloudflare/frontend-worker/wrangler.toml` usando `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`. |
| Monitor TLS Pages | `.github/workflows/monitor-github-pages-origin-tls.yml` | Desativar/arquivar após confirmar o corte DNS definitivo (quando `luisices.com.br` não apontar mais para o GitHub Pages). |
| Docs & Skills | `docs/DEPLOYMENT_RELEASE_FLOW.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md`, `.agents/skills/luisices-cloudflare/SKILL.md` | Atualizar arquitetura de Produção, comandos de deploy e runbook de rollback. |

## Contratos, dados e compatibilidade

- **Contratos/API/schema:** nenhum impacto em Cloud Functions, REST `/api/*`, Firestore ou Storage.
- **Dados/migração:** não aplicável (apenas arquivos estáticos de frontend).
- **Integrações/ambientes:** `api.luisices.com.br`, `cdn.luisices.com.br`, `dev.luisices.com.br`, `beta.luisices.com.br` e todos os registros `MX`/SPF/DKIM/DMARC permanecem intactos.

## Segurança e integridade

- **Autorização e ownership:** deploy executado exclusivamente via GitHub Actions (`main`) com `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`.
- **Validação/redação/limites:** apenas variáveis públicas `PROD_VITE_*` entram no bundle `dist/`. Nenhuma credencial de serviço (`FIREBASE_SERVICE_ACCOUNT_*`) é enviada ao Worker de frontend.
- **Ameaças/casos de abuso:** cabeçalhos de segurança (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`) entregues via `_headers` nos assets estáticos.

## UX e documentação

- **UI/acessibilidade/design system:** sem alteração visual; melhora a experiência de navegação eliminando `404` transitório em rotas profundas e o atraso de 10 min após deploy.
- **Documentação/specs existentes revisadas:** `MIGRACAO_VERCEL_PENDENCIAS.md`, `DEPLOYMENT_RELEASE_FLOW.md`, `GITHUB_PAGES_CERT_RECOVERY.md`, `GITHUB_PAGES_ORIGIN_TLS_MONITORING.md`, `luisices-cloudflare/SKILL.md`.
- **Documentação viva a atualizar:** atualizar os mesmos guias e `docs/DEPENDENCIAS_E_ARQUITETURA.md` / `docs/ARQUITETURA_E_MONITORAMENTO.md` após o corte.
- **Copiloto (Gemini):** sem impacto (usa `/aiAgentChat` e `api.luisices.com.br`, inalterados).
- **MCP/ChatGPT:** sem impacto (usa `api.luisices.com.br` / `api.dev` / `api.beta`, inalterados).

## Validação e riscos

- **Typecheck:** `npm run typecheck`
- **Build e testes:** `VITE_BASE_PATH=/ npm run build` e `./node_modules/.bin/vitest run tests/unit/cloudflare-workers.test.ts`
- **Risco principal e mitigação:** erro no corte DNS de `luisices.com.br` / `www`. Mitigado auditando todos os registros DNS antes via `npm run cloudflare:status`, mantendo `GitHub Pages` publicado como backup durante a janela de transição e testando primeiro na URL de preview do Worker.

## Reversão

1. Antes do corte de rotas: basta não publicar `[env.production]` com as rotas em `luisices.com.br/*` e `www.luisices.com.br/*` (zero impacto em Produção).
2. Após o corte (baseado em Worker Routes): os 4 registros `A` de `luisices.com.br` e o `CNAME` de `www.luisices.com.br` apontando para o GitHub Pages permanecem preservados na Cloudflare. Para reverter imediatamente para o GitHub Pages, basta **remover ou desabilitar as duas Worker Routes** (`luisices.com.br/*` e `www.luisices.com.br/*`) vinculadas ao Worker `luisices-frontend-prod` no painel/API da Cloudflare, validar que `https://luisices.com.br` voltou a responder pela origem do GitHub Pages e, se necessário, reverter o commit de `deploy.yml` em `main`.
