# Plano de implementação — gsc-sitemap-submit

## Abordagem

Gatilhos Firestore de produção observam mudanças em `storeProducts/{productId}` e publicação da loja. Cada evento elegível grava um documento independente na fila privada para evitar contenção de um único documento. Um agendador roda a cada minuto, espera 210 segundos, relê somente os produtos com URLs pendentes, compara esses endereços com o sitemap servido e então envia um único PUT ao Search Console. Ao republicar a loja, ele confere o catálogo completo, pois produtos alterados enquanto a loja estava oculta também voltam a ser URLs públicas. A espera excede o `max-age=60` + `stale-while-revalidate=120` da cache da API.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Sitemap | `cloudflare/frontend-worker/src/index.js`, `cloudflare/frontend-worker/src/productSlug.js` | Usar a mesma regra de slug/visibilidade para detectar mudanças de URL. |
| Cloud Functions | `functions/index.js`, `functions/orders/` | Expor gatilhos de produto/publicação e flush agendado só em `papelaria-dashboard`; implementação isolada no domínio de pedidos. |
| Deploy Functions | `scripts/functions-deploy-map.mjs`, fixture de exports e testes de cobertura/startup | Incluir os gatilhos em produção e excluí-los do mapa de Dev. |
| Documentação | `functions/README.md`, `docs/FUNCIONALIDADES.md`, arquitetura e skill de deploy | Registrar runtime, isolamento, permissão da identidade e contagem de exports. |

## Contratos, dados e compatibilidade

- Contratos públicos: nenhum.
- Dados/migração: nenhuma.
- Integrações: `PUT` na Search Console Sitemaps API usando `sc-domain:luisices.com.br` e `https://luisices.com.br/sitemap.xml`.
- Dev/Beta: sem export de gatilho; cabeçalhos/robots `noindex` existentes permanecem intactos.

## Segurança e integridade

- OAuth ADC do service account Cloud Functions; sem chave JSON/segredo no repositório.
- O primeiro deploy de produção exige os vínculos IAM de Pub/Sub/Eventarc/Cloud Run descritos no [runbook de rollback](./rollback.md); Dev/Beta não recebem os exports nem esses gatilhos.
- A API `searchconsole.googleapis.com` deve estar habilitada no projeto e o service account runtime deve ter permissão Full na propriedade `sc-domain:luisices.com.br`.
- Verificação dupla do projeto dentro do export e da função de submissão.
- `401/403` bloqueiam o token atual e geram log de autorização; erros transitórios ficam pendentes para o próximo ciclo.
- O flush verifica os URLs dos produtos alterados e, ao republicar a loja, todas as URLs públicas do catálogo; ao despublicar, confirma que só resta `/loja`. Deixa os eventos pendentes quando a cache ainda está desatualizada.
- Alterações em lote ficam em documentos separados e são consolidadas em um único PUT por ciclo.
- O runtime precisa ser incluído como usuário Full da propriedade no Search Console. A propriedade Owner da conta humana não autoriza a service account implicitamente.

## UX e documentação

- UI: sem impacto.
- Documentação revisada/atualizada: skill Functions, README Functions, funcionalidades, arquitetura, catálogo e spec/plan/tasks.
- Copiloto e MCP/ChatGPT: não impactados; nenhum contrato, ferramenta, dado ou permissão dessas integrações foi alterado.

## Validação e riscos

- `npm run typecheck`.
- `npm --prefix functions run lint`.
- Vitest focado para URL de produto, gatilhos, ambiente e deploy map.
- Revisão rígida independente e checks CI antes de PR.
- Risco principal: falta de autorização GSC no service account. Não executar deploy/submit real até confirmar a identidade e seu papel na propriedade.
- Custo: um job do Cloud Scheduler. O preço oficial é US$ 0,10 por job a cada 31 dias após os três jobs gratuitos por conta de faturamento; as 1.440 invocações/dia não são tarifadas pelo Scheduler por execução. Firestore/Functions continuam sujeitos aos respectivos níveis gratuitos e preços do projeto. Leituras Firestore no flush são proporcionais aos produtos alterados, exceto na republicação da loja, que lê o catálogo completo para garantir que todos os itens públicos estejam no sitemap.

## Reversão

O procedimento operacional completo está em
[`rollback.md`](./rollback.md). Ele cobre a PR de reversão, o deploy normal pelo
workflow de produção, a contenção emergencial com remoção seletiva dos três
gatilhos e a verificação de que a fila privada não precisa ser apagada. Não há
alteração nos produtos, pedidos, no XML do sitemap ou nos cabeçalhos noindex.
