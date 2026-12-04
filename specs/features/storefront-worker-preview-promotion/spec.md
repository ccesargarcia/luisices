# Previews isolados do Worker da vitrine

- **ID:** `storefront-worker-preview-promotion`
- **Status:** Em andamento
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-03
- **Referências:** [Worker da vitrine](../../../cloudflare/frontend-worker/src/index.js), [Wrangler frontend](../../../cloudflare/frontend-worker/wrangler.toml), [gateway API Dev](../../../cloudflare/api-worker/src/vercelGateway.js), [Wrangler API](../../../cloudflare/api-worker/wrangler.toml), [workflow de previews](../../../.github/workflows/deploy-storefront-worker-previews.yml), [fluxo de release](../../../docs/DEPLOYMENT_RELEASE_FLOW.md)

## Problema e contexto

O Worker da vitrine pública tinha somente rotas customizadas em Produção. O fluxo de Dev ignorava mudanças em `cloudflare/frontend-worker/**`, e Beta publicava apenas o frontend Vercel. Isso impedia validar mudanças de HTML, canonical e preload do LCP nos ambientes de pré-produção.

O endpoint `api.dev.luisices.com.br/api/public-catalog-products` atualmente responde `503` com `vercel-disabled`; a API Beta responde `200` e usa o Firebase Dev compartilhado pelos projetos Vercel Dev/Beta. O preview Dev usa a API Dev como primária e a API Beta somente como fallback de leitura até o endpoint Dev voltar a responder normalmente. A origem fixa `https://luisices-frontend-dev-preview.caiogarcia.workers.dev` é autorizada no CORS e no roteamento Vercel do API Worker Dev para os fluxos públicos do catálogo/checkout.

## Objetivos

- Publicar automaticamente o Worker de prévia Dev quando código/frontend relevante chega a `develop`.
- Promover manualmente para um Worker de prévia Beta somente um SHA que concluiu com sucesso o deploy Dev.
- Isolar os previews em hosts `workers.dev`, sem adicionar ou alterar rotas customizadas ou DNS públicos.

## Fora de escopo

- Alterar a hospedagem principal Vercel de Dev/Beta.
- Alterar contratos de API, dados do catálogo, regras Firestore ou rotas de Produção.
- Indexar os previews ou usá-los como endereço público compartilhável da loja.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Workflow Dev em `develop` | Build e deploy do Worker `luisices-frontend-dev-preview` | Sem rotas customizadas; API Dev primária e fallback Beta de leitura no Firebase Dev compartilhado |
| Operador do workflow manual | Promover um SHA validado para `luisices-frontend-beta-preview` | Deve confirmar Beta, usar `develop`, apontar SHA completo e provar deploy Dev bem-sucedido do mesmo SHA |
| Visitante de preview | Consultar a vitrine pública de teste | Respostas recebem `X-Robots-Tag: noindex, nofollow, noarchive`; dados dependem dos endpoints públicos Dev/Beta |

## Requisitos funcionais

- **RF-1:** A configuração base do Worker não deve publicar em `workers.dev`; ambientes `dev` e `beta` publicam Workers com nomes distintos em `workers.dev`.
- **RF-2:** O workflow de push em `develop` constrói a SPA com configuração Firebase Dev e publica o Worker Dev.
- **RF-3:** O workflow manual Beta valida que o SHA pertence ao histórico atual de `develop` e tem runs `deploy-dev.yml`, Vercel Dev e Worker preview Dev concluídos com sucesso para o mesmo SHA. O workflow completo `deploy-dev.yml` cobre mudanças de API Worker em qualquer commit do push.
- **RF-4:** O Worker seleciona API/CDN por ambiente, mantém canonical de Produção e não usa API de Produção nos previews; a SPA seleciona o provedor do ambiente preview e o gateway Dev autoriza somente sua origem exata.
- **RF-5:** Todas as respostas do Worker e dos Static Assets em preview incluem `X-Robots-Tag: noindex, nofollow, noarchive`.
- **RF-6:** Após o deploy, o workflow valida HTTP 200, noindex, canonical de Produção e presença do preload em um host CDN Luisices permitido.

## Critérios de aceitação

- **CA-1 (RF-1):** Wrangler configura `workers_dev = false` na raiz/Produção e workers.dev apenas em `env.dev` e `env.beta`, sem `routes` nos dois previews.
- **CA-2 (RF-2/RF-3):** O workflow publica Dev no push da branch `develop`; a promoção Beta falha sem confirmação, sem SHA ancestral ou sem runs `deploy-dev.yml`, Vercel Dev e Worker preview Dev bem-sucedidos para o mesmo SHA.
- **CA-3 (RF-4/RF-5/RF-6):** Testes unitários cobrem seleção de API/CDN e provedor por ambiente, allowlist CORS exata do preview Dev, fallback explicitamente compartilhado Dev→Beta, canonical de Produção e cabeçalho noindex; smoke test remoto repete falhas transitórias de transporte/status e ausência de preload até o prazo total de 15 segundos, exige `cdn-dev` e confirma noindex em `/loja/` e `/index.html` (incluindo propagação temporária do cabeçalho após o deploy).

## Requisitos não funcionais e integridade

- Segurança/privacidade: `workers.dev` é acessível publicamente; não há rotas customizadas, dados privados nem credenciais Firebase Admin nos Worker previews. O bundle recebe somente configuração Firebase Web pública já utilizada em Dev/Beta.
- Integridade: somente endpoints `GET` públicos de catálogo são consultados para metadados; o checkout não é alterado.
- Desempenho/observabilidade: mantém timeout de 350 ms em Produção e usa 1500 ms por chamada apenas em Dev/Beta para tolerar latência de cold start; Dev mantém fallback de leitura explícito. Workers recebem observabilidade Cloudflare.
- Compatibilidade de API/dados: preserva o endpoint e o payload existentes; usa Beta como fallback apenas porque a API Beta atualmente compartilha Firebase Dev.

## Erros e casos-limite

- API Dev e Beta indisponíveis: preview serve a SPA com metadados padrão e o smoke test falha se não houver preload.
- SHA inválido, não ancestral ou sem deploy Dev verde: promoção Beta é interrompida antes do build/deploy.
- Variáveis Cloudflare ou configuração Firebase obrigatória ausentes: workflow falha sem publicar.
- Host CDN ou ambiente inválido: o Worker não gera preload externo; previews continuam noindex.

## Dados e contratos afetados

- Nenhuma coleção ou contrato é modificado.
- O gateway Dev recebe somente a origem workers.dev exata do Worker preview nas allowlists CORS e Vercel; nenhum domínio-curinga é adicionado.
- O Worker usa `GET https://api.dev.luisices.com.br/api/public-catalog-products`, fallback de leitura `GET https://api.beta.luisices.com.br/api/public-catalog-products` somente em Dev, e `GET https://api.beta.luisices.com.br/api/public-catalog-products` em Beta.

## Impacto na documentação

- Guias revisados: [Deployment release flow](../../../docs/DEPLOYMENT_RELEASE_FLOW.md), [Dependências e arquitetura](../../../docs/DEPENDENCIAS_E_ARQUITETURA.md), [skill Cloudflare](../../../.agents/skills/luisices-cloudflare/SKILL.md).
- Copiloto (Gemini): sem impacto; nenhuma ferramenta, prompt, permissão, dado ou orçamento é alterado.
- MCP/ChatGPT: sem impacto; nenhum schema, endpoint, scope ou fluxo OAuth é alterado.
- Diferenças entre Copiloto e MCP: preservadas; nenhum dos dois integra o Worker preview.

## Decisões e dúvidas

- **Confirmado:** Beta Vercel compartilha Firebase Dev; API Beta responde `200`; API Dev atualmente retorna `503 vercel-disabled`.
- **Confirmado:** preview em workers.dev sem route mantém isolado o domínio canônico da vitrine e pode ser desativado pelo respectivo ambiente Wrangler.
- **Proposto:** manter o fallback API Beta em Dev até `api.dev` servir catálogo público corretamente; o fallback deve ser removido quando a causa do `503` for resolvida.

## Validação

- `npm run typecheck`
- `npm run build`
- Vitest focado em `tests/unit/beta-host.test.ts`, `tests/unit/cloudflare-frontend-worker.test.ts` e `tests/unit/cloudflare-workers.test.ts`
- Deploy automático Dev após merge em `develop`; promoção manual Beta após o run Dev bem-sucedido do mesmo SHA.

## Evidências de conclusão

- Deploys Dev e Beta concluídos no SHA `9c2d4b4ca082eb6891279391f49acc31d842ffd3`; runs, URLs e resultados dos smokes estão registrados em [tasks.md](tasks.md).
