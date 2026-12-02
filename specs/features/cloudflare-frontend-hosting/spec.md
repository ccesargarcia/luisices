# Migração do Frontend de Produção para Cloudflare Workers Static Assets

- **ID:** `cloudflare-frontend-hosting`
- **Status:** Concluída
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-02
- **Referências:** [deploy.yml](../../../.github/workflows/deploy.yml), [deploy-production.yml](../../../.github/workflows/deploy-production.yml), [deploy-cloudflare.yml](../../../.github/workflows/deploy-cloudflare.yml), [MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md), [luisices-cloudflare SKILL](../../../.agents/skills/luisices-cloudflare/SKILL.md)

## Problema e contexto

Hoje o frontend de Produção (`luisices.com.br` e `www.luisices.com.br`) é publicado no **GitHub Pages** pelo workflow [deploy.yml](../../../.github/workflows/deploy.yml), atrás do proxy DNS da Cloudflare. Foram observados dois atritos operacionais recorrentes nesse modelo:

1. **Propagação lenta pós-release (~10 min):** o GitHub Pages aplica cache padrão de ~10 minutos na origem, fazendo usuários receberem versões antigas do `index.html` mesmo após `Production Release (main)` concluir com sucesso.
2. **Acoplamento a `actions/deploy-pages` e `404.html`:** falhas transitórias entre `upload-pages-artifact` e `deploy-pages` exigem novo workflow run limpo, e rotas profundas da SPA dependem do fallback `404.html` do GitHub Pages (o que também aparece nos logs de navegação inicial).

Como a conta Cloudflare já hospeda os Workers de API (`functions-prod`) e CDN (`luisices-cdn`), migrar os arquivos estáticos de `dist/` para **Cloudflare Workers Static Assets** permite deploy atômico, invalidação instantânea na borda, suporte nativo a SPA (`not_found_handling = "single-page-application"`) e **custo adicional \$0** para assets estáticos e banda (conforme tabela oficial da Cloudflare).

## Objetivos

- Publicar o frontend estático de Produção (`dist/`) na Cloudflare com **custo adicional \$0** de banda e requisições estáticas.
- Eliminar o atraso de cache de ~10 minutos do GitHub Pages após releases na `main`.
- Servir rotas profundas da SPA (`/`, `/login`, `/loja/`, `/acompanhar/:token`, `/configuracoes`, etc.) com HTTP `200` nativo sem depender de `404.html`.
- Manter 100% preservados: `api.luisices.com.br`, `cdn.luisices.com.br`, registros `MX`/SPF/DKIM/DMARC, e os ambientes Dev/Beta na Vercel.

## Fora de escopo

- Migrar APIs ou backend de Produção para Vercel (`luisices-prod`) ou reescrever Cloud Functions.
- Alterar o fluxo de Dev (`dev.luisices.com.br`) ou Beta (`beta.luisices.com.br`) hospedados na Vercel.
- Alterar DNS de e-mail (`MX`, Resend) ou subdomínios `api.*` / `cdn.*`.
- Executar corte DNS de Produção antes da validação em domínio/URL de pré-visualização (`workers.dev` ou subdomínio isolado).

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Visitante público | Acessar vitrine (`/` / `/loja/`), login e acompanhamento (`/acompanhar/:token`) via HTTPS. | Sem acesso a rotas administrativas sem sessão Firebase válida. |
| Equipe autenticada (Admin / Funcionário) | Acessar o painel (`Início`, pedidos, clientes, configurações) via HTTPS com tokens Firebase Auth. | Permissões continuam validadas por Firebase Auth, Firestore Rules e API Gateway. |
| Pipeline CI/CD (`deploy-production.yml`) | Gerar `dist/` com secrets `PROD_VITE_*` e publicar no Worker de frontend via `CLOUDFLARE_API_TOKEN`. | Não pode alterar registros `MX` nem misturar secrets de Dev/Beta (`luisices-dev`). |

## Requisitos funcionais

- **RF-1:** Novo Worker dedicado de frontend estático (ex.: `cloudflare/frontend-worker/wrangler.toml`, nome `luisices-frontend-prod`) configurado com `[assets]` (`directory = "../../dist"`, `not_found_handling = "single-page-application"`) e `html_handling = "auto-trailing-slash"` (ou padrão SPA equivalente).
- **RF-2:** Preservar os cabeçalhos de segurança e cache adequados: `index.html` sem cache longo (`no-cache` / revalidação imediata) e assets versionados (`/assets/*`) com cache imutável.
- **RF-3:** Preservar redirecionamentos públicos de `loja.luisices.com.br`, `catalogo.luisices.com.br` e `lojinha.luisices.com.br` para a vitrine em `luisices.com.br/loja` (via Redirect Rules existentes ou configuração explícita).
- **RF-4:** Permitir validação pré-corte em URL de preview (`*.workers.dev` com `FIREBASE_PROJECT_ID=papelaria-dashboard`, adicionando o domínio temporário aos Domínios Autorizados do Firebase Auth apenas durante o teste, ou usando subdomínio de teste `preview.luisices.com.br`) antes do corte DNS de `luisices.com.br` e `www.luisices.com.br`.
- **RF-5:** Atualizar `.github/workflows/deploy.yml` (ou novo workflow `deploy-frontend-cloudflare.yml` chamado por `deploy-production.yml`) mantendo compatibilidade de rollback rápido para o GitHub Pages durante a janela de transição.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** Dado um build de produção (`VITE_BASE_PATH=/`), quando publicado via `wrangler deploy`, então todas as rotas profundas (`/login`, `/loja/`, `/acompanhar/...`) respondem HTTP `200` com o `index.html` mais recente imediatamente após o deploy.
- **CA-2 (RF-1/RF-3):** Dado acesso a `luisices.com.br` e `www.luisices.com.br` após o corte DNS, quando o usuário carrega o painel ou a vitrine, então os assets são servidos pela Cloudflare sem chamadas ao GitHub Pages e os aliases `loja`/`catalogo`/`lojinha` continuam redirecionando corretamente.
- **CA-3 (RF-4/RF-5):** Dado um erro pós-corte, quando o administrador reverter o DNS para os IPs do GitHub Pages (ou reabilitar o job legado), então o sistema volta ao estado anterior sem perda de dados ou indisponibilidade de API/e-mail.

## Requisitos não funcionais e integridade

- **Segurança/privacidade:** nenhum segredo pode ser embutido no bundle `dist/` além das variáveis públicas `VITE_*` já existentes; manter cabeçalhos HTTP de segurança (`X-Content-Type-Options`, `Referrer-Policy`, etc.) via `_headers` em `public/`.
- **Custos:** apenas assets estáticos sem `run_worker_first` para garantir custo **\$0** em banda e requisições estáticas (sem consumir cota diária de Worker dinâmico para servir o site).
- **Observabilidade:** após o corte definitivo, revisar/desativar o monitor diário exclusivo do certificado de origem do GitHub Pages ([monitor-github-pages-origin-tls.yml](../../../.github/workflows/monitor-github-pages-origin-tls.yml)) e manter as sondas HTTPS P0 em `luisices.com.br` e `www.luisices.com.br`.

## Erros e casos-limite

- **Quota/limites de arquivos estáticos:** Workers Static Assets suporta até 20.000 arquivos no Free (e 100.000 no Paid) com até 25 MiB por arquivo; verificar tamanho do `dist/` (~3,3 MiB hoje no zip do Pages, dezenas de arquivos — amplamente dentro do limite).
- **Roteamento via Worker Routes (sem apagar DNS de fallback):** o corte usa Worker Routes (`luisices.com.br/*` e `www.luisices.com.br/*`) em `[env.production]` com os registros `A`/`CNAME` proxied do GitHub Pages preservados, **sem tocar** nos registros `MX`, `TXT` (SPF/DKIM/DMARC) nem `api`/`cdn`/`dev`/`beta`. Para reverter ao GitHub Pages, basta remover ou desabilitar as duas Worker Routes.
- **Domínios autorizados Firebase Auth:** garantir que `luisices.com.br` e `www.luisices.com.br` continuam autorizados no Firebase Auth de `papelaria-dashboard` (já estão hoje).

## Dados e contratos afetados

- Nenhuma coleção Firestore, regra de segurança (`firestore.rules`), Storage ou Cloud Function é alterada.
- Apenas infraestrutura de hospedagem estática (`cloudflare/frontend-worker/`), workflows de deploy de Produção e DNS `A`/`AAAA`/`CNAME` de `luisices.com.br` e `www`.

## Impacto na documentação

- **Guias/specs existentes revisados:** [MIGRACAO_VERCEL_PENDENCIAS.md](../../../docs/MIGRACAO_VERCEL_PENDENCIAS.md), [DEPLOYMENT_RELEASE_FLOW.md](../../../docs/DEPLOYMENT_RELEASE_FLOW.md), [GITHUB_PAGES_CERT_RECOVERY.md](../../../docs/GITHUB_PAGES_CERT_RECOVERY.md), [GITHUB_PAGES_ORIGIN_TLS_MONITORING.md](../../../docs/GITHUB_PAGES_ORIGIN_TLS_MONITORING.md), [.agents/skills/luisices-cloudflare/SKILL.md](../../../.agents/skills/luisices-cloudflare/SKILL.md).
- **Documentação que precisará ser atualizada na implementação:** `docs/DEPLOYMENT_RELEASE_FLOW.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/ARQUITETURA_E_MONITORAMENTO.md` e `.agents/skills/luisices-cloudflare/SKILL.md` (atualizando a origem de Produção de GitHub Pages para Cloudflare Workers Static Assets e ajustando o status do monitor TLS do GitHub Pages).
- **Impacto no Copiloto (Gemini):** não impactado (Copiloto usa `/aiAgentChat` no GCP e `api.luisices.com.br`; nenhuma ferramenta, prompt, limite ou UI do Copiloto muda).
- **Impacto no MCP/ChatGPT:** não impactado (MCP/OAuth continua exclusivamente em `api.luisices.com.br`, `api.dev.luisices.com.br` e `api.beta.luisices.com.br`).
- **Diferenças de comportamento Copiloto/MCP a preservar:** todas preservadas integralmente.

## Decisões e dúvidas

- **Confirmado:** Workers Static Assets sem script dinâmico (`run_worker_first` desligado) não consome requisições pagas de Worker e tem banda ilimitada gratuita.
- **Proposto:** criar `cloudflare/frontend-worker/` usando `wrangler.toml` com `[assets]` (`not_found_handling = "single-page-application"`) e fazer deploy em preview primeiro antes do corte DNS de `luisices.com.br`.
- **Confirmado (corte T3):** adotar Worker Routes (`luisices.com.br/*` e `www.luisices.com.br/*`) em `[env.production]` mantendo os registros `A`/`CNAME` do GitHub Pages preservados para rollback instantâneo sem alterar DNS/certificados.

## Validação

- `npm run typecheck`
- `npm run build` (com `VITE_BASE_PATH=/`) verificando ausência de erros e tamanho de `dist/`
- Testes unitários de Workers (`vitest run tests/unit/cloudflare-workers.test.ts`)
- Smoke check pós-deploy em preview (`200` em `/`, `/login`, `/loja/`, `/acompanhar/teste`, headers de cache e login Firebase Auth) e pós-corte em `https://luisices.com.br`

## Evidências de conclusão

- **T2 concluída (2026-12-02):** run `#46982826254` (`success`) publicado em `https://luisices-frontend-prod.caiogarcia.workers.dev`. Validado via `curl`: `/login` e `/loja/` com `HTTP/2 200` e `cache-control: no-cache, no-store, must-revalidate` + headers de segurança (`X-Frame-Options: DENY`, `nosniff`, `HSTS`, `COOP: same-origin-allow-popups`); `/assets/main-BMeh_xyh.js` com `HTTP/2 200` e `cache-control: public, max-age=31536000, immutable`.
- **T3–T6 concluídas (2026-12-02):** PR #220 mesclado em `main` (`18db354`), `Production Release (main)` (`#46985525122`) concluído com `success`. Validado ao vivo em `https://luisices.com.br/login` (`HTTP/2 200`, `server: cloudflare`, `cache-control: no-cache, no-store, must-revalidate`, `X-Frame-Options: DENY`, `nosniff`, `COOP: same-origin-allow-popups`) e `/assets/main-BMeh_xyh.js` (`HTTP/2 200`, `cache-control: public, max-age=31536000, immutable`); endpoints `*.workers.dev` fechados (`HTTP/2 404`). Removido cron de `monitor-github-pages-origin-tls.yml` e workflow temporário de preview, e atualizados `docs/DEPLOYMENT_RELEASE_FLOW.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/MIGRACAO_VERCEL_PENDENCIAS.md` e `.agents/skills/luisices-cloudflare/SKILL.md`.
