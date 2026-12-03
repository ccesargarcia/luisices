# Indexação SEO da Loja Pública no Google (`seo-loja-indexacao`)

- **ID:** `seo-loja-indexacao`
- **Status:** Concluída
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-03
- **Referências:** [public/sitemap.xml](../../../public/sitemap.xml), [public/robots.txt](../../../public/robots.txt), [index.html](../../../index.html), [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx)

## Problema e contexto

A vitrine pública (`/loja` e `/catalogo`) não estava listada em [public/sitemap.xml](../../../public/sitemap.xml) (que continha apenas `/login`, `/registrar` e `/recuperar-senha`), o `index.html` exibia apenas metadados do sistema de gestão interna e `PublicCatalog.tsx` não atualizava `document.title`, `meta[name="description"]`, `link[rel="canonical"]`, Open Graph nem dados estruturados (`JSON-LD`). Além disso, `https://loja.luisices.com.br/` já realiza `HTTP 301` na Cloudflare para `https://luisices.com.br/loja/`, tornando `https://luisices.com.br/loja` a URL canônica da vitrine.

## Objetivos

- Expor a vitrine pública para indexação no Google Search Console via `sitemap.xml` e `robots.txt` adequados.
- Definir `https://luisices.com.br/loja` como URL canônica única (evitando duplicidade com `/catalogo` e alinhando ao `301` de `loja.luisices.com.br`).
- Fornecer metadados dinâmicos (`title`, `description`, `og:*`) e dados estruturados `JSON-LD` (`Store` + `Product`/`Offer`) na página da loja.

## Fora de escopo

- Alterar regras de redirect DNS/Page Rule de `loja.luisices.com.br` na Cloudflare (que já redireciona `301` para `https://luisices.com.br/loja/`).
- Criar SSR completo em Node/Cloudflare Worker para HTML por produto.

## Requisitos funcionais

- **RF-1:** Atualizar [public/sitemap.xml](../../../public/sitemap.xml) para incluir `https://luisices.com.br/loja` e `https://luisices.com.br/catalogo`, mantendo URLs que retornam `HTTP 200` (sem URLs `301`).
- **RF-2:** Atualizar [public/robots.txt](../../../public/robots.txt) para bloquear também `/acompanhar` e `/oauth/`, preservando o acesso a `/loja` e `/catalogo`.
- **RF-3:** Adicionar metadados base Open Graph / Twitter em [index.html](../../../index.html).
- **RF-4:** Atualizar dinamicamente título, descrição, `canonical` (`https://luisices.com.br/loja`), Open Graph e `<script type="application/ld+json">` (`Store` + catálogo de `Product`) quando [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx) estiver montado, restaurando o título/descrição padrão e removendo tags da loja ao sair da rota.
- **RF-5:** No Worker de frontend ([cloudflare/frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js)), interceptar `GET /loja` e `GET /catalogo` para reescrever `title`, `description`, `canonical`, `og:*` e `twitter:*` no HTML bruto via `HTMLRewriter` (com imagem do primeiro produto ativo em `/api/public-catalog-products` e fallback para `/icon-512.png`), garantindo preview rico no WhatsApp, Instagram e Telegram.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** `public/sitemap.xml` contém `https://luisices.com.br/loja` e `public/robots.txt` mantém `/loja` liberado com `Sitemap: https://luisices.com.br/sitemap.xml`.
- **CA-2 (RF-4):** Ao renderizar `PublicCatalog`, o documento recebe `canonical` `https://luisices.com.br/loja`, `og:*` preenchidos e `JSON-LD` válido de `Store` com `Product`/`Offer` em `BRL`.
- **CA-3:** `npm run typecheck` e testes unitários em `tests/unit/store-seo.test.ts` passam sem erros.

## Otimização de carregamento e acessibilidade (2026-12-03)

- Auditoria local confirmou que o Worker aguardava a API pública por até 800 ms antes de responder HTML com metadados; o limite foi reduzido para 350 ms, mantendo o fallback de metadados e o enriquecimento OG por produto quando a API responde.
- Os três modais da loja agora são carregados sob demanda, e apenas a primeira imagem do catálogo é eager/high priority. Imagens subsequentes usam lazy loading.
- O HTML permite zoom do navegador, e a busca e a abertura de produtos têm nomes acessíveis e suporte a teclado. Foram removidos preconnects sem uso inicial e incluídos os hosts da API e CDN utilizados pela vitrine.
- Verificação HTTP em 2026-12-03: `loja.luisices.com.br/` responde 301 em um salto para `luisices.com.br/loja/`; `/loja` e `/loja/` respondem 200. A URL sem barra mantém canonical sem barra. Nenhuma mudança de redirect foi necessária.
- **Impacto no Copiloto (Gemini):** nenhum; somente HTML e carregamento da vitrine pública.
- **Impacto no MCP/ChatGPT:** nenhum; contratos MCP/OAuth e APIs públicas não foram alterados.
- **Limitação da auditoria PSI:** o relatório fornecido não ficou acessível pelo leitor; a API PageSpeed respondeu 429 (quota diária do projeto sem cota) e o navegador automatizado estava sem Chromium. Scores e a lista exata de auditorias sinalizadas não foram confirmados.
- Permanecem para medição PSI: bytes/formato/dimensões reais das imagens, contraste em conteúdo customizado e impacto quantitativo em LCP/FCP/TBT/CLS.
