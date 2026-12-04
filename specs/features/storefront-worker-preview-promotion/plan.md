# Plano — storefront-worker-preview-promotion

## Abordagem

Adicionar dois ambientes Wrangler sem rotas customizadas, configurar o Worker para selecionar endpoint público/CDN com base no preview e garantir noindex por cabeçalho HTTP. Um workflow único publica Dev automaticamente e permite Beta manual somente para SHA previamente publicado com sucesso em Dev. O bundle React também recebe um marcador de ambiente para as chamadas públicas e links copiados na URL workers.dev.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Worker | `cloudflare/frontend-worker/src/index.js` | Selecionar API/CDN por ambiente, fallback somente Dev→Beta e aplicar X-Robots-Tag nos previews |
| Wrangler | `cloudflare/frontend-worker/wrangler.toml` | Desabilitar workers.dev na configuração base; adicionar env Dev/Beta isolados |
| Frontend | `src/app/utils/betaHost.ts` | Roteamento explícito de API e link compartilhado quando o build identifica preview Dev/Beta |
| API Dev | `cloudflare/api-worker/src/vercelGateway.js`, `cloudflare/api-worker/wrangler.toml` | Autorizar apenas a origem workers.dev fixa do preview Dev em CORS e roteamento Vercel |
| CI/CD | `.github/workflows/deploy-storefront-worker-previews.yml`, `.github/workflows/deploy-vercel-dev.yml`, `.github/workflows/deploy-vercel-beta.yml` | Push `develop` publica os previews Vercel/Worker Dev; workflow manual existente promove Vercel e Worker Beta após os dois deploys Dev do mesmo SHA |
| Testes | `tests/unit/beta-host.test.ts`, `tests/unit/backend-routing.test.ts`, `tests/unit/cloudflare-frontend-worker.test.ts`, `tests/unit/cloudflare-workers.test.ts` | Cobrir seleção de ambiente/provedor, serialização do preload, noindex e nomes/isolamento Wrangler |

## Contratos, dados e compatibilidade

- Contratos API e Firebase não mudam.
- Produção continua em `api.luisices.com.br`, `cdn.luisices.com.br` e rotas `luisices.com.br`; sem binding de preview ou `workers.dev` em `env.production`.
- Dev usa `api.dev` primeiro e API Beta como fallback temporário de leitura para o catálogo, porque ambos compartilham Firebase Dev. Beta usa API Beta. Ambos usam `cdn-dev`.
- Vite compila `VITE_STOREFRONT_PREVIEW_ENV=dev|beta`; builds sem esse marcador mantêm seleção host-based atual.
- Reversão: desabilitar `workers_dev` no env correspondente e reverter o workflow/config; nenhum domínio ou dado persistido muda.

## Segurança e integridade

- Tokens Cloudflare vêm somente de GitHub Actions Secrets.
- Credenciais Firebase Web são públicas, já usadas nos builds Dev/Beta; nenhum service account vai ao bundle ou Worker.
- A promoção Beta consulta o GitHub Actions para exigir runs `deploy-dev.yml`, Vercel Dev e Worker preview Dev bem-sucedidos com o SHA idêntico. O workflow `deploy-dev.yml` valida/publica Cloudflare API quando qualquer commit do push altera `cloudflare/api-worker/**`.
- Os Workers de preview não recebem rotas customizadas; `run_worker_first=true` encaminha todas as respostas de assets pelo Worker, que acrescenta `X-Robots-Tag: noindex, nofollow, noarchive`.
- Se ambos endpoints do catálogo falharem, preserva HTML estático sem buscar dados de Produção.

## UX e documentação

- Nenhuma tela/estilo do Design System muda.
- Atualizar fluxo de release, arquitetura, skill Cloudflare, catálogo e esta spec.
- Copiloto (Gemini): sem impacto; não altera suas chamadas nem ferramentas.
- MCP/ChatGPT: sem impacto; não altera o gateway, schemas, OAuth nem permissões.
- Nenhuma diferença funcional entre Copiloto/MCP é alterada.

## Validação e riscos

- `npm run typecheck` e `npm run build`.
- Vitest: `tests/unit/beta-host.test.ts`, `tests/unit/cloudflare-frontend-worker.test.ts`, `tests/unit/cloudflare-workers.test.ts`.
- Validar sintaxe do TOML/YAML e inspecionar o diff staged antes de commit.
- O fallback Dev→Beta precisa ser removido se os ambientes deixarem de compartilhar Firebase Dev.
- A implantação em `workers.dev` é pública; cabeçalho noindex não é controle de acesso. O preview usa somente storefront e APIs públicas.

## Reversão

Desabilitar `workers_dev` em `[env.dev]` e `[env.beta]` ou excluir os Workers `luisices-frontend-dev-preview` e `luisices-frontend-beta-preview`; isso não altera as rotas customizadas de Produção. Reverter a configuração e workflow em PR se a automação causar regressão.
