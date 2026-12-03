# Links Individuais de Produtos na Loja & Sitemap Dinâmico (`loja-links-individuais`)

- **ID:** `loja-links-individuais`
- **Status:** Em andamento
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-03
- **Referências:** [routes.tsx](../../../src/app/routes.tsx), [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), [storeSeo.ts](../../../src/app/utils/storeSeo.ts), [frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js), [public/sitemap.xml](../../../public/sitemap.xml)

## Problema e contexto

Hoje todos os produtos da vitrine pública compartilham a URL única `https://luisices.com.br/loja` (abrindo detalhes apenas em modal local). Embora a página `/loja` já seja indexada no Google, cada produto individual não possui URL própria compartilhável no WhatsApp/Instagram nem entrada individual no `sitemap.xml` para ranquear isoladamente nas buscas por nome do produto.

## Objetivos

- Dar a cada produto ativo da loja uma URL própria e amigável no formato `/loja/<slug>-<id>` (sem exigir migração de banco no Firestore).
- Sincronizar abertura/fechamento do modal de produto com a URL (`/loja/:productSlug` ↔ `/loja`) e adicionar botão de compartilhamento/cópia do link do produto.
- Entregar preview Open Graph/Twitter e `canonical` específicos de cada produto direto na borda Cloudflare (`cloudflare/frontend-worker`).
- Servir `GET /sitemap.xml` dinamicamente na borda incluindo automaticamente todos os produtos ativos (com fallback para `public/sitemap.xml`).

## Fora de escopo

- Alterar o schema de documentos `storeProducts` no Firestore ou criar coleção separada de slugs.
- Migrar o checkout `POST /api/public-catalog-order` nesta entrega.

## Requisitos funcionais

- **RF-1 (Slug determinístico):** criar utilitário compartilhado de slug (`buildProductSlug(id, name)` / `extractProductIdFromSlug(slug)`) gerando `<slug-normalizado>-<id>` (ex.: `chaveiro-teacher-OmtaiSpXqeuDc3weE4Ff`), com suporte também a `/loja/<id>` direto.
- **RF-2 (Roteamento SPA e UX):** adicionar `/loja/:productSlug` e `/catalogo/:productSlug` em [routes.tsx](../../../src/app/routes.tsx); em [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), abrir automaticamente o produto correspondente ao acessar a URL, sincronizar URL ao abrir/fechar produto e incluir botão de copiar/compartilhar link no modal de detalhes.
- **RF-3 (SEO e JSON-LD por produto no client):** atualizar [storeSeo.ts](../../../src/app/utils/storeSeo.ts) para emitir `title`, `description`, `canonical` (`https://luisices.com.br/loja/<slug>`), `og:*` e `JSON-LD` focado no `Product` específico quando um produto individual estiver aberto.
- **RF-4 (Preview Open Graph na borda):** em [cloudflare/frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js), interceptar `/loja/:productSlug` e `/catalogo/:productSlug`, localizar o produto em `/api/public-catalog-products` (cache 300s) e reescrever `title`, `description`, `canonical`, `og:image` e `twitter:*` com os dados daquele produto (ou fallback seguro se não encontrado/pausado).
- **RF-5 (Sitemap dinâmico na borda):** em [cloudflare/frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js), interceptar `GET /sitemap.xml` para listar as rotas fixas + todas as URLs canônicas dos produtos ativos (`status !== 'paused'`), fazendo fallback para o arquivo estático `public/sitemap.xml` em caso de falha da API.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** Acessar `https://luisices.com.br/loja/<slug>` abre a vitrine já com o modal daquele produto aberto; fechar o modal retorna a URL para `/loja`.
- **CA-2 (RF-3/RF-4):** `curl https://luisices.com.br/loja/<slug>` retorna `<title>`, `canonical` e `og:image` específicos do produto no HTML bruto servido pela borda.
- **CA-3 (RF-5):** `GET /sitemap.xml` retorna XML válido contendo `/loja` e as URLs individuais de todos os produtos ativos; quando `/api/public-catalog-products` falha, retorna o `public/sitemap.xml` estático (`200`).
- **CA-4:** `npm run typecheck` e testes unitários (slugs, `storeSeo`, `cloudflare-frontend-worker`) passam sem erros.
