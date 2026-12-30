# Links Individuais de Produtos na Loja & Sitemap Dinâmico (`loja-links-individuais`)

- **ID:** `loja-links-individuais`
- **Status:** Em andamento
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-30
- **Referências:** [routes.tsx](../../../src/app/routes.tsx), [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), [storeSeo.ts](../../../src/app/utils/storeSeo.ts), [frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js), [public/sitemap.xml](../../../public/sitemap.xml)

## Problema e contexto

Cada produto publicado já possui URL individual, deep-link e opção de copiar o endereço na prévia. Esta extensão inclui uma ação visível para compartilhar o produto pelo WhatsApp nos cards e na prévia, preservando o host correto de Dev, Beta ou Produção.

## Objetivos

- Dar a cada produto ativo da loja uma URL própria e amigável no formato `/loja/<slug>-<id>` (sem exigir migração de banco no Firestore).
- Sincronizar abertura/fechamento do modal de produto com a URL (`/loja/:productSlug` ↔ `/loja`) e adicionar botão de compartilhamento/cópia do link do produto.
- Entregar preview Open Graph/Twitter e `canonical` específicos de cada produto direto na borda Cloudflare (`cloudflare/frontend-worker`).
- Servir `GET /sitemap.xml` dinamicamente na borda incluindo automaticamente todos os produtos ativos do catálogo público, sem exigir deploy quando o catálogo muda. O arquivo `public/sitemap.xml` é somente fallback de emergência e contém a URL canônica da loja.

## Fora de escopo

- Alterar o schema de documentos `storeProducts` no Firestore ou criar coleção separada de slugs.
- Migrar o checkout `POST /api/public-catalog-order` nesta entrega.

## Requisitos funcionais

- **RF-1 (Slug determinístico):** criar utilitário compartilhado de slug (`buildProductSlug(id, name)` / `extractProductIdFromSlug(slug)`) gerando `<slug-normalizado>-<id>` (ex.: `chaveiro-teacher-OmtaiSpXqeuDc3weE4Ff`), com suporte também a `/loja/<id>` direto.
- **RF-2 (Roteamento SPA e UX):** adicionar `/loja/:productSlug` e `/catalogo/:productSlug` em [routes.tsx](../../../src/app/routes.tsx); em [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), abrir automaticamente o produto correspondente ao acessar a URL, sincronizar URL ao abrir/fechar produto e incluir botão de copiar link no modal de detalhes.
- **RF-3 (SEO e JSON-LD por produto no client):** atualizar [storeSeo.ts](../../../src/app/utils/storeSeo.ts) para emitir `title`, `description`, `canonical` (`https://luisices.com.br/loja/<slug>`), `og:*` e `JSON-LD` focado no `Product` específico quando um produto individual estiver aberto.
- **RF-4 (Preview Open Graph na borda):** em [cloudflare/frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js), interceptar `/loja/:productSlug` e `/catalogo/:productSlug`, localizar o produto em `/api/public-catalog-products` (cache 300s) e reescrever `title`, `description`, `canonical`, `og:image` e `twitter:*` com os dados daquele produto (ou fallback seguro se não encontrado/pausado).
- **RF-5 (Sitemap dinâmico na borda):** em [cloudflare/frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js), interceptar `GET` e `HEAD /sitemap.xml` e gerar a resposta a partir do catálogo público atual: URL canônica `/loja` mais todas as URLs canônicas de produtos com `status === 'active'`. Rotas de autenticação e `/catalogo` (que canonicaliza para `/loja`) não entram. O Worker encaminha todas as requisições a um Durable Object persistente separado pelo ambiente Cloudflare (Dev/Beta/Produção). O objeto serializa o ciclo de leitura, consulta, gravação e resposta em uma fila limitada a 16; fila cheia responde `503` com `Retry-After: 5`. O último XML dinâmico válido (LKG) fica no storage persistente por até 24 horas; uma escrita válida precisa concluir antes de responder `200`. Em falha da API, servir o LKG válido; usar [public/sitemap.xml](../../../public/sitemap.xml), contendo somente `/loja`, somente quando o storage confirma ausência ou expiração do LKG. Falha do Durable Object ou do storage responde `503`, `Retry-After: 5` e `Cache-Control: no-store`, sem fallback estático. As respostas do sitemap usam `Cache-Control: no-store`; o endpoint de catálogo upstream ainda tem sua própria cache, que pode atrasar a inclusão de produtos sem causar retorno ao fallback estático depois que um LKG foi persistido. O deploy de Produção verifica o Worker novo e purga as duas URLs canônicas do sitemap antes de concluir.
- **RF-6 (Compartilhamento via WhatsApp):** oferecer nos cards e na prévia do produto uma ação que abra o seletor/conversa do WhatsApp com o nome e URL individual do produto, sem direcionar a mensagem ao WhatsApp comercial da loja. A URL deve respeitar o host do ambiente Dev/Beta e usar o domínio canônico em Produção.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** Acessar `https://luisices.com.br/loja/<slug>` abre a vitrine já com o modal daquele produto aberto; fechar o modal retorna a URL para `/loja`.
- **CA-2 (RF-3/RF-4):** `curl https://luisices.com.br/loja/<slug>` retorna `<title>`, `canonical` e `og:image` específicos do produto no HTML bruto servido pela borda.
- **CA-3 (RF-5):** `GET /sitemap.xml` retorna XML válido contendo `/loja` e as URLs individuais de todos os produtos ativos devolvidos pelo catálogo público. Quando o catálogo upstream entrega um produto novo, o sitemap o inclui sem deploy de produto; a cache upstream existente pode atrasar essa descoberta. URLs pausadas, ocultas, não canônicas e de autenticação ficam de fora. Uma falha da API preserva o LKG persistido globalmente por ambiente, válido até 24 horas; após esse prazo, o fallback mínimo `public/sitemap.xml` só pode ser usado se a leitura de storage confirmou que não há LKG válido. Todas as respostas usam `no-store`; falhas do Durable Object/storage retornam `503` com `Retry-After: 5` e `no-store`. Testes provam fila/ordem, escrita antes de `200`, PoPs usando o mesmo Durable Object, isolamento de ambiente, expiração, falha de API, storage e purge de cache após o Worker novo responder.
- **CA-4:** `npm run typecheck` e testes unitários (slugs, `storeSeo`, `cloudflare-frontend-worker`) passam sem erros.
- **CA-5 (RF-6):** nos cards e na prévia de um produto não pausado, “Compartilhar no WhatsApp” abre `wa.me` com nome e URL individual do produto; em Dev/Beta o link conserva o host atual e em Produção usa `https://luisices.com.br/loja`. O botão existente de consulta comercial continua enviando dúvidas ao WhatsApp da loja.
