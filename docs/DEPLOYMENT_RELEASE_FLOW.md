# Fluxo coordenado de deploy: dev e produção

## Objetivo

Manter `develop` como ambiente de validação e fazer o merge em `main` publicar automaticamente somente os componentes alterados. A publicação de produção não repete a suíte completa: ela depende do processo de validação concluído em `develop` e da proteção da branch `main`.

## Desenvolvimento (`develop`)

O workflow `.github/workflows/deploy-dev.yml` continua sendo o fluxo de integração e deploy de dev. Ele detecta as alterações e executa testes antes de publicar.

Ordem quando os componentes correspondentes mudarem:

1. Testes e validações exigidos pela mudança, incluindo a suíte de integração das regras Firestore para alterações de regras/índices.
2. Índices Firestore.
3. Cloud Functions afetadas, escolhidas pelo seletor de dependências.
4. Workers Cloudflare afetados.
5. Frontend.
6. Regras Firestore, RTDB e Storage por último.

Os jobs não relacionados à mudança são ignorados. O deploy de regras não repete o deploy dos índices. A publicação de rules permanece depois da aplicação, evitando publicar uma regra incompatível antes do restante do release.

PRs que alteram exclusivamente recursos Beta e não devem publicar nada nos ambientes Dev precisam receber, antes do merge, o label `beta-only-no-dev-deploy`. No push de merge em `develop`, o workflow consulta a PR associada: mantém testes e validações, mas ignora Functions, Hosting, Rules, índices, Workers e purge de cache Dev. O label só deve ser usado quando a mudança não precisa ser promovida para Dev. Pushes diretos e dispatches manuais continuam seguindo a política normal.

Quando um push em `develop` corresponde exatamente ao merge de uma PR, o workflow só reutiliza a validação se a árvore de arquivos do merge for idêntica à árvore testada e os dois checks obrigatórios (`e2e-tests (1)` e `e2e-tests (2)`) tiverem sido aprovados na mesma execução completa da workflow `test-actions.yml`, cujo evento seja `pull_request` e cujo SHA seja exatamente o da cabeça testada da PR. Nesse caso, unitários/E2E não são repetidos após o merge. Se qualquer validação falhar, faltar, divergir ou não puder ser consultada, os testes normais permanecem antes do deploy. Pushes diretos continuam executando os testes necessários.

Quando a própria workflow `test-actions.yml` é disparada pelo push de merge em `develop`, ela usa a mesma prova (PR mesclada, árvore idêntica, dois shards aprovados na mesma execução) para não repetir a suíte. Pushes diretos, divergências ou falhas de consulta continuam executando os testes.

## Produção (`main`)

O workflow `.github/workflows/deploy-production.yml` é o único orquestrador automático disparado por push em `main`. Ele não executa novamente E2E/unitários; recebe apenas commits que foram aceitos pela política de proteção de branch.

O plano identifica alterações usando `git diff` nativo em relação ao commit anterior no `main`. As Functions alteradas são publicadas de acordo com o módulo afetado (`orders`, `users`, `whatsapp`, etc.), ou o backend completo com deploy particionado resiliente caso haja alterações abrangentes. Se for o commit inicial sem base anterior conhecida, a seleção é conservadora e inclui todas as Functions elegíveis.

Ordem de publicação:

1. Índices Firestore, quando alterados.
2. Functions afetadas, quando alteradas.
3. Worker(s) Cloudflare afetados (CDN e/ou API).
4. Purge de cache Cloudflare para metadados MCP, quando alterados.
5. Frontend, quando alterado.
6. Firestore, RTDB e Storage Rules, quando alteradas, sempre por último.

O workflow usa concorrência sem cancelamento para não interromper uma release já em andamento. Se uma etapa falhar, as etapas posteriores que dependem dela são bloqueadas e o resumo final marca a release como falha.

## Gate obrigatório antes do merge em `main`

O ruleset `Protect main: require validated PR` está ativo no GitHub e exige:

- Pull request para `main`, sem exigir aprovação humana.
- Os checks `e2e-tests (1)` e `e2e-tests (2)` concluídos com sucesso.
- Conversas de revisão resolvidas.
- Proibir push direto e force push em `main`.

Os dois checks executam a suíte antes do merge usando emuladores, incluindo unitários, integrações, lint, build e E2E. Nenhum teste automatizado escreve em dados reais de produção. Após o merge, o workflow publica apenas componentes identificados como alterados; uma checagem curta e não destrutiva confirma a saúde da aplicação.

## Promoção manual do Beta na Vercel

O workflow `.github/workflows/deploy-vercel-beta.yml` publica no projeto Vercel `luisices` somente por acionamento manual, escolhendo `develop` e informando um SHA completo presente no histórico atual dessa branch. A execução exige a confirmação do operador (`confirm_beta_environment`), a variável Production `LUISICES_DEPLOYMENT_ENV=beta` e a validação do gate de Dev por workflow: para `deploy-storefront-worker-previews.yml`, `deploy-vercel-dev.yml` e `deploy-dev.yml`, seleciona o run `event=push` mais novo em `develop` cujo `head_sha` é ancestral ou igual ao SHA informado, exige `status=completed` com `conclusion=success` e exige diff relevante vazio entre esse `head_sha` e o SHA pedido usando os próprios filtros `on.push.paths` / `on.push.paths-ignore` do workflow no checkout. O CLI usa a secret `VERCEL_TOKEN` do GitHub Actions. O workflow consulta o gateway MCP Beta somente para verificar disponibilidade e então cria um deployment Production prebuilt. Merge em `main` e deploy automático de Dev não iniciam essa promoção.

O Beta desta migração valida a hospedagem/frontend na Vercel e usa intencionalmente o backend Firebase Dev, incluindo a conta de serviço `FIREBASE_SERVICE_ACCOUNT_DEV`. Portanto, os deploys Vercel são independentes, mas dados e chamadas de backend continuam compartilhados com Dev. O workflow não altera DNS, domínios, branch de produção, variáveis Vercel, Firebase Auth, Workers ou Functions.

## Preview isolado do Worker da vitrine (Cloudflare)

O frontend Worker também possui previews isolados no Cloudflare Workers Free (`workers.dev`), sem rotas customizadas:

1. O workflow `.github/workflows/deploy-storefront-worker-previews.yml` publica automaticamente `luisices-frontend-dev-preview` a partir de `develop` para os caminhos frontend, API e Functions promovíveis, mantendo o SHA igual ao deploy Vercel Dev.
2. Após validar Dev, o operador aciona `.github/workflows/deploy-vercel-beta.yml` manualmente na branch `develop`, informando o SHA completo da `develop` e confirmando Beta. O gate avalia independentemente `deploy-storefront-worker-previews.yml`, `deploy-vercel-dev.yml` e `deploy-dev.yml`, exigindo para cada um o run `push` mais novo ancestral-ou-igual ao SHA com `completed` + `success` e **sem mudanças relevantes** (pelos filtros `paths`/`paths-ignore` do próprio workflow) entre o `head_sha` desse run e o SHA pedido. Se algum workflow não tiver run ancestral, tiver run mais novo falhando/em execução, ou tiver diff relevante pendente, a promoção é bloqueada. O workflow `deploy-dev.yml` cobre o deploy do API Worker Dev mesmo quando as alterações chegam em vários commits no mesmo push, antes de publicar Vercel e `luisices-frontend-beta-preview`.
3. O smoke test tenta o preload por até 15 segundos para absorver a propagação do deploy, exige `cdn-dev`, e verifica a loja em `/loja/`, canonical de Produção e `X-Robots-Tag` em `/loja/` e `/index.html`. `run_worker_first=true` garante o cabeçalho também em assets diretos. Os previews não recebem domínios públicos nem substituem os deploys Vercel Dev/Beta.

O Worker Dev consulta `api.dev` primeiro e usa `api.beta` apenas como fallback temporário de leitura: o endpoint `api.dev` atualmente retorna `503 vercel-disabled`, enquanto Beta compartilha Firebase Dev. Ambos os previews usam `cdn-dev`; o bundle React marca `VITE_STOREFRONT_PREVIEW_ENV` para direcionar API e links copiados ao ambiente selecionado. O timeout de metadados é 1500 ms por API somente nesses previews; Produção mantém 350 ms. A origem exata do Worker Dev também está na allowlist CORS e na allowlist de roteamento Vercel do API Worker Dev para permitir catálogo e checkout sem curinga. Se Dev/Beta deixarem de compartilhar Firebase Dev, remover o fallback Dev→Beta antes da migração.

Impacto em IA: Copiloto/Gemini não muda. MCP/ChatGPT não tem contrato, ferramenta, escopo ou OAuth alterado; o gateway é apenas consultado em modo read-only como pré-condição da publicação.

## Entradas de deploy manual

Os dispatches manuais de Functions, Cloudflare e índices continuam limitados a `dev`. A promoção Beta da Vercel é um fluxo independente descrito acima. O Pages de produção, as Rules de produção e os deploys de produção dos Workers/Functions são reutilizáveis e chamados pelo orquestrador. Isso reduz caminhos que poderiam publicar apenas parte de uma versão em produção.

## Secrets e permissões

Os workflows reutilizáveis recebem secrets com `secrets: inherit`. Conferir a existência de secrets de produção antes de ativar o fluxo:

- `FIREBASE_SERVICE_ACCOUNT_PROD` (ou o fallback legado usado no workflow).
- Secrets `PROD_VITE_FIREBASE_*` necessários ao build de produção.
- `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` se Workers forem publicados.
- Secrets de Functions e `PROD_ORIGIN_SECRET` se houver alteração de Functions.

O frontend de Produção é publicado diretamente em **Cloudflare Workers Static Assets** (`cloudflare/frontend-worker/`, via `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`). Não armazenar credenciais ou dados de clientes no repositório.

## Rollback operacional

1. Interromper novas promoções para `main` enquanto a release estiver sendo analisada.
2. Reverter o merge problemático em `develop`, validar os checks e promover o revert para `main`; o mesmo orquestrador publica o estado revertido.
3. Para Functions, preservar versões antigas dos secrets: o deploy automático já evita `functions:secrets:prune` em produção.
4. Rules e índices podem exigir rollback específico. Revisar a compatibilidade do schema e das regras antes de restaurar uma versão anterior; nunca remover índices em uso sem verificar consultas.
5. Confirmar manualmente os fluxos críticos em produção e monitorar erros/latência antes de retomar merges.

Este documento descreve o comportamento esperado dos workflows. A ativação inicial do orquestrador deve usar um PR de escopo controlado. A configuração da regra de rate limit WAF para acompanhamento e loja pública fica fora desse primeiro lote e exige uma promoção própria após validação em dev.
