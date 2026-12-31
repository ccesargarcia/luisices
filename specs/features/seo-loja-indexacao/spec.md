# Indexação SEO da Loja Pública no Google (`seo-loja-indexacao`)

- **ID:** `seo-loja-indexacao`
- **Status:** Em andamento
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-31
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

- **RF-1:** Manter [public/sitemap.xml](../../../public/sitemap.xml) como fallback mínimo contendo apenas `https://luisices.com.br/loja`. A resposta normal de `/sitemap.xml` é gerada dinamicamente pelo Frontend Worker com as URLs canônicas dos produtos ativos do catálogo público; `/catalogo` não entra porque canonicaliza para `/loja`. Um Durable Object persistente e isolado por ambiente guarda o último sitemap dinâmico válido por até 24 horas e o devolve em falhas transitórias. Todas as respostas do sitemap usam `Cache-Control: no-store`. O arquivo estático só é usado depois de uma leitura de storage que confirme ausência/expiração de LKG; falha do Durable Object/storage retorna `503`, `Retry-After: 5` e `no-store`. A cache upstream do catálogo pode atrasar a descoberta de produtos, mas não muda a fonte de sitemap para o fallback estático depois de existir LKG.
- **RF-2:** Atualizar [public/robots.txt](../../../public/robots.txt) para bloquear também `/acompanhar` e `/oauth/`, preservando o acesso a `/loja` e `/catalogo`.
- **RF-3:** Adicionar metadados base Open Graph / Twitter em [index.html](../../../index.html).
- **RF-4:** Atualizar dinamicamente título, descrição, `canonical` (`https://luisices.com.br/loja`), Open Graph e `<script type="application/ld+json">` (`Store` + catálogo de `Product`) quando [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx) estiver montado, restaurando o título/descrição padrão e removendo tags da loja ao sair da rota.
- **RF-5:** No Worker de frontend ([cloudflare/frontend-worker/src/index.js](../../../cloudflare/frontend-worker/src/index.js)), interceptar `GET /loja`, `GET /catalogo` e URLs individuais de produto para reescrever `title`, `description`, `canonical`, `og:*` e `twitter:*` no HTML bruto via `HTMLRewriter` (com imagem do primeiro produto ativo em `/api/public-catalog-products` e fallback para `/icon-512.png`), garantindo previews ricos e metadados de produto para crawlers.
- **RF-6:** Em URLs individuais de produto, emitir `X-Robots-Tag: noindex, follow` quando uma resposta válida da API confirmar que o produto está pausado ou não existe. Se a API estiver indisponível, manter o canonical específico `https://luisices.com.br/loja/<slug>` e não emitir `noindex`; nunca canonicalizar uma URL de produto para a raiz `/loja`. A busca de metadados em Produção tem timeout de 1500 ms para tolerar cold start da API.
- **RF-7:** Em todos os hosts Vercel de Dev (`dev`, `loja.dev`, `catalogo.dev`, `lojinha.dev` e `luisices-dev.vercel.app`) e Beta (`beta`, `loja.beta` e o alias padrão `luisices.vercel.app`), enviar `X-Robots-Tag: noindex, nofollow, noarchive` em todas as rotas, inclusive sitemap. Aplicar a regra por `host` em `vercel.json`, preservando os domínios de Produção sem `noindex`. Não bloquear essas rotas no `robots.txt`, para permitir que o Google rastreie o cabeçalho e remova URLs já indexadas.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** `public/sitemap.xml` contém somente `https://luisices.com.br/loja` como fallback; `GET /sitemap.xml` inclui dinamicamente os produtos ativos recebidos do catálogo público sem exigir deploy por produto; falha temporária da API conserva o último sitemap dinâmico válido no Durable Object do ambiente, e respostas `GET`/`HEAD` usam `no-store`; saturação/falha de Durable Object/storage retorna `503` em vez de escolher o XML estático; o deploy verifica o Worker atualizado e purga o cache das URLs do sitemap depois de confirmar que a versão nova está ativa; `public/robots.txt` mantém `/loja` liberado com `Sitemap: https://luisices.com.br/sitemap.xml`.
- **CA-2 (RF-4):** Ao renderizar `PublicCatalog`, o documento recebe `canonical` `https://luisices.com.br/loja`, `og:*` preenchidos e `JSON-LD` válido de `Store` com `Product`/`Offer` em `BRL`.
- **CA-3:** `npm run typecheck` e testes unitários em `tests/unit/store-seo.test.ts` passam sem erros.
- **CA-4:** O Worker marca com `noindex, follow` somente uma rota de produto ausente/pausado confirmada por resposta válida do catálogo; produto ativo e falha/timeout da API permanecem sem esse cabeçalho. Em URL de produto, a canonical permanece específica sob `/loja/<slug>` tanto com metadados resolvidos como no fallback da API indisponível; `/catalogo/<slug>` canonicaliza para `/loja/<slug>`, e nenhuma falha pode canonicalizar o produto para a raiz `/loja`.
- **CA-5 (RF-7):** O `vercel.json` contém regras de host para todos os domínios Dev/Beta listados, incluindo o alias padrão `luisices.vercel.app`, retorna `X-Robots-Tag: noindex, nofollow, noarchive` para qualquer caminho nesses hosts e não aplica a regra a `luisices.com.br`/`www.luisices.com.br`. Validar o header por `curl -I` nos hosts Dev e Beta após cada publicação.

## Otimização de carregamento e acessibilidade (2026-12-03)

- Auditoria local confirmou que o Worker aguardava a API pública por até 800 ms antes de responder HTML com metadados; o limite foi reduzido para 350 ms, mantendo o fallback de metadados e o enriquecimento OG por produto quando a API responde.
- Em 2026-12-31, o primeiro fetch de uma URL real de produto retornou title/description da loja e canonical `https://luisices.com.br/loja`; após aquecimento da API, o mesmo URL retornou metadados e canonical próprios. O código confirma o mecanismo que produz a canonical errada quando a busca falha: timeout de 350 ms e fallback para `/loja`. O primeiro fetch não registrou motivo de falha, então o cold start é uma causa provável, não uma causa observada em log. A correção eleva o timeout para 1500 ms e mantém a canonical solicitada no fallback.
- Os três modais da loja agora são carregados sob demanda, e apenas a primeira imagem do catálogo é eager/high priority. Imagens subsequentes usam lazy loading.
- O HTML permite zoom do navegador, e a busca e a abertura de produtos têm nomes acessíveis e suporte a teclado. Foram removidos preconnects sem uso inicial e incluídos os hosts da API e CDN utilizados pela vitrine.
- Verificação HTTP em 2026-12-03: `loja.luisices.com.br/` responde 301 em um salto para `luisices.com.br/loja/`; `/loja` e `/loja/` respondem 200. A URL sem barra mantém canonical sem barra. Nenhuma mudança de redirect foi necessária.
- **Impacto no Copiloto (Gemini):** nenhum; somente HTML e carregamento da vitrine pública.
- **Impacto no MCP/ChatGPT:** nenhum; contratos MCP/OAuth e APIs públicas não foram alterados.
- **Indexação de ambientes:** Dev/Beta Vercel não herdam o `X-Robots-Tag` dos Workers `workers.dev`, pois os domínios customizados respondem pela Vercel. As regras por host em `vercel.json` estão implementadas localmente e, após publicação, impedirão indexação sem bloquear o rastreamento; Produção segue indexável.
- **PSI Mobile (relatório `eevhap4ufb5jck0v4vxtzh`, 2026-12-03):** Performance 55, Acessibilidade 92, Boas Práticas 96, SEO 100; FCP 0,9 s, LCP 9,7 s, TBT 130 ms, CLS 0,209 e Speed Index 9,3 s. O LCP é o primeiro banner: o navegador só descobre a URL após a inicialização da interface, com atraso de descoberta de 5,727 s; o tempo de rede do recurso é 584 ms. A auditoria estima 320 KiB de economia nas imagens por dimensões/formato de entrega, com seis imagens superdimensionadas.
- **Achados adicionais do relatório:** deslocamento `main.relative` de 0,190; contraste 4,03:1 no texto de prazo; alvos do carrossel menores que 24 px; nomes acessíveis que não incluem o texto visível em alguns botões; erros de timeout de listeners Firestore e um logo de catálogo 404 (este último depende de dado publicado).
- **T7 — Resposta mais cedo e redução do caminho crítico (em andamento):** fornecer configurações públicas junto ao endpoint público de produtos, reutilizar a resposta no primeiro acesso, carregar Firebase/rotas administrativas sob demanda e pré-carregar no HTML do Worker o primeiro banner validado do CDN. A callable mantém `{ products }`; a resposta HTTP adiciona somente o campo opcional `storefrontSettings`, projetado por allowlist. Ampliar alvos de toque, nomes acessíveis e contraste com tokens semânticos.
- **Compatibilidade de ambiente:** se a API Edge responder 5xx, falhar na rede ou devolver uma resposta não JSON, `publicCatalogApi.ts` delega produtos ao fallback GCP existente em `firebaseCatalogOrderService` e lê as configurações públicas via Firestore. Com `VITE_USE_FIREBASE_EMULATOR=true`, o catálogo vai direto à callable local, evitando que o proxy de `/api` traga produtos reais em testes. A resposta rápida continua sem carregar Firebase quando a API responde com sucesso.
- A auditoria também estima 601 KiB de JavaScript não usado, sobretudo chunks Firebase, PDF e gráficos. O desacoplamento de Firebase/rotas e telemetria deve ser confirmado no build; TBT baixo (130 ms) indica que a causa dominante do LCP é descoberta tardia e transferência de imagens, não bloqueio prolongado do thread principal.
- **Limite pendente:** PSI estima cerca de 320 KiB de economia nas imagens. Transformação/redimensionamento no Cloudflare Images pode ter custo por transformação, e o plano atual identificado no audit é Free Website; não habilitar serviço cobrado sem verificar preço/entitlement. O logo 404 requer corrigir a URL nos dados publicados, fora deste patch.
- **Impacto no Copiloto (Gemini):** nenhum; catálogo público e carregamento de frontend não afetam ferramentas, dados, prompt ou orçamento do Copiloto.
- **Impacto no MCP/ChatGPT:** nenhum; a mudança é restrita à resposta HTTP do catálogo público e não altera APIs MCP/OAuth nem a callable pública.
- **Validação PSI:** não declarar melhora quantitativa até gerar uma nova execução após Dev/Beta/Prod. O PSI API ainda respondeu 429 quando consultada.

## Compartilhamento de links de produto por ambiente

- O botão de copiar link na prévia do produto usa a origem atual nos hosts Dev e Beta, para que links de teste permaneçam nesses ambientes.
- Em Produção e hosts públicos alternativos, o link compartilhado continua usando `https://luisices.com.br/loja`.
- O canonical SEO e o JSON-LD continuam apontando para Produção em todos os ambientes.
- Copiloto (Gemini) e MCP/ChatGPT não são afetados; a alteração muda somente a URL copiada pelo frontend.
