# Envio automático do sitemap ao Google Search Console

- **ID:** `gsc-sitemap-submit`
- **Status:** Em andamento
- **Responsável:** Luisices
- **Atualizado em:** 2026-12-30
- **Referências:** Google Search Console Sitemaps API; `cloudflare/frontend-worker/src/index.js`; `functions/`

## Problema e contexto

O sitemap de produção é dinâmico: produtos ativos podem entrar, sair ou mudar de URL sem um deploy do frontend. O Search Console precisa ser solicitado a reler o sitemap depois dessas alterações.

## Objetivos

- Submeter novamente `https://luisices.com.br/sitemap.xml` à propriedade de domínio `sc-domain:luisices.com.br` quando a lista de URLs públicas mudar.
- Manter Dev e Beta fora da indexação e sem acesso à automação do Search Console.

## Fora de escopo

- Garantir indexação imediata ou de cada URL individual; a API apenas solicita nova leitura do sitemap.
- Usar a Indexing API ou o endpoint de ping de sitemap descontinuado.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Cloud Function de produção | Enviar o sitemap canônico via OAuth ADC | Só `papelaria-dashboard`; nenhuma submissão para host Dev/Beta |
| Dev e Beta | Continuar servindo `noindex` | Não exportam nem chamam a integração GSC |

## Requisitos funcionais

- **RF-1:** Mudanças que alteram a URL pública de produto e transições no estado publicado da loja enfileiram uma submissão do sitemap canônico.
- **RF-2:** Escritas que não mudam URLs públicas não submetem o sitemap.
- **RF-3:** A função usa `sc-domain:luisices.com.br` e ADC com escopo `webmasters`, sem chave privada em código.
- **RF-4:** A função existe somente no projeto Firebase de produção `papelaria-dashboard`.
- **RF-5:** O envio é coalescido; só ocorre depois que o sitemap servido corresponde às URLs alteradas, ou a todo o catálogo ao republicar a loja. Falhas transitórias são tentadas no próximo ciclo e falta permanente de autorização é bloqueada para o mesmo evento.

## Critérios de aceitação

- **CA-1:** Criar/ativar/renomear/desativar/excluir um produto elegível e mudar a publicação da loja enfileiram o sitemap canônico; preço/descrição não geram URL nova.
- **CA-2:** Alterar descrição/preço ou outros campos sem mudar URL não submete.
- **CA-3:** Alternar `storePublished` submete; atualizações de configurações sem essa transição não submetem.
- **CA-4:** Testes provam que Dev/Beta não expõem a função nem enviam requisições GSC.
- **CA-5:** O worker aguarda o período de assentamento e verifica URLs alteradas contra Firestore; ao republicar, verifica todos os produtos públicos antes do `PUT`.
- **CA-6:** Falha 401/403 bloqueia o mesmo token sem loop; erro transitório permanece pendente para tentativa no ciclo seguinte.
- **CA-7:** O deploy/submissão real permanece bloqueado até a service account ter permissão suficiente na propriedade.

## Requisitos não funcionais e integridade

- OAuth ADC e permissão mínima necessária para submeter sitemaps.
- Repetições são seguras: PUT de submissão é idempotente.
- Dev e Beta seguem `X-Robots-Tag: noindex, nofollow, noarchive` e não aparecem na propriedade ou nas URLs submetidas.

## Erros e casos-limite

- HTTP 401/403: registrar falha de permissão; não repetir indefinidamente.
- Erros transitórios de rede/5xx: propagar para retry do evento.
- Eventos duplicados: podem repetir a mesma submissão idempotente.
- Google não garante que submissão resulte em indexação.

## Dados e contratos afetados

- Firestore: `storeProducts/{productId}`, `storeSettings/public` e documentos privados em `internalJobs/gscSitemapSubmission/events`; o flush relê somente produtos com mudanças pendentes, exceto ao republicar a loja, quando verifica o catálogo completo.
- Search Console Sitemaps API: `PUT` sem corpo para `sc-domain:luisices.com.br` e sitemap de produção.
- Sem alteração de dados de cliente, catálogo ou contrato público.

## Impacto na documentação

- Guias/specs revisados: deployment Functions, catálogo público e Worker de sitemap.
- Copiloto (Gemini): não impactado; não há ferramentas ou dados de IA alterados.
- MCP/ChatGPT: não impactado; não há schema, ferramenta ou permissão MCP alterada.

## Decisões e dúvidas

- **Confirmado:** a propriedade informada é `luisices.com.br`, uma Domain Property; a API usa `sc-domain:luisices.com.br`.
- **Confirmado:** Dev e Beta nunca devem ser indexados.
- **Em aberto:** conceder ao service account de runtime de produção permissão `Full` na propriedade Search Console; o papel Owner da conta humana não se transfere automaticamente ao runtime.

## Validação

- Testes unitários de URL/credenciais/ambiente e integração de export/deploy map.
- `npm run typecheck`, lint Functions e testes focados; revisão independente rígida antes de PR.
- Verificação remota da service account e submissão real somente depois de autorização no GSC.

## Evidências de conclusão

- Implementação ainda não validada remotamente; manter status Em andamento até testes, revisão e autorização do runtime.
