# Plano — loja-links-individuais

1. Criar utilitário de slug determinístico (`src/app/utils/productSlug.ts` ou compartilhado entre frontend e `cloudflare/frontend-worker`).
2. Atualizar `src/app/routes.tsx` (`/loja/:productSlug`, `/catalogo/:productSlug`), `src/app/pages/PublicCatalog.tsx` (deep-link, sincronização de URL e ações de copiar/compartilhar no card e preview) e `src/app/utils/storeSeo.ts` (SEO por produto).
3. Atualizar `cloudflare/frontend-worker/src/index.js` para:
   - Preview Open Graph / canonical em `/loja/:productSlug` e `/catalogo/:productSlug`;
   - `GET` e `HEAD /sitemap.xml` dinâmicos com `/loja` e os produtos `active` recebidos do catálogo público; persistir LKG em Durable Object isolado por ambiente, não usar Cache API local como estado do sitemap, responder `no-store` e reservar `public/sitemap.xml` para ausência/expiração confirmada de LKG.
4. Criar/atualizar testes unitários (`tests/unit/product-slug.test.ts`, `tests/unit/store-seo.test.ts`, `tests/unit/cloudflare-frontend-worker.test.ts`), rodar `npm run typecheck` e validar em Produção após merge.
5. Publicar o Durable Object em Dev/Beta/Produção com migrations por ambiente; usar `scripts/verify-storefront-sitemap-worker.mjs` para confirmar `X-Sitemap-Worker-Version: durable-object-v1` e, após confirmação em Produção, purgar `/sitemap.xml` nos domínios canônicos. Falhas de confirmação ou purge bloqueiam a conclusão do deploy.

## Riscos e cuidados
- **Produtos pausados/removidos:** nunca retornar `500` nem erro quebrado na URL antiga; exibir aviso amigável na loja ou redirecionar para `/loja` e não incluir pausados no `sitemap.xml`.
- **Consistência de slug entre Worker e Frontend:** manter a mesma função de slugificação (ASCII lowercase sem acentos + hífens + `--<id>` ou `-<id>`) nos dois lados para que a URL canônica do `sitemap.xml` seja idêntica à gerada no app.

## Extensão: compartilhamento direto no WhatsApp (2026-12-04)

- A lógica de URL pública compartilhável fica em `src/app/utils/productSharing.ts` e reutiliza `resolveStorefrontShareBaseUrl`, evitando apontar links de Dev/Beta para Produção.
- O link `https://wa.me/?text=...` inclui o nome do produto e sua URL individual sem número destinatário; a consulta comercial existente permanece inalterada.
- Não há mudança de contrato de API, dados, permissões, Copiloto (Gemini) ou MCP/ChatGPT.

## Impacto em IA
- Não aplicável ao Copiloto (Gemini) nem ao MCP/ChatGPT: não há alteração em tools, schemas, permissões ou dados consultados.
