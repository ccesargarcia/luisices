# Plano — loja-links-individuais

1. Criar utilitário de slug determinístico (`src/app/utils/productSlug.ts` ou compartilhado entre frontend e `cloudflare/frontend-worker`).
2. Atualizar `src/app/routes.tsx` (`/loja/:productSlug`, `/catalogo/:productSlug`), `src/app/pages/PublicCatalog.tsx` (deep-link, sincronização de URL e botão copiar link no preview) e `src/app/utils/storeSeo.ts` (SEO por produto).
3. Atualizar `cloudflare/frontend-worker/src/index.js` para:
   - Preview Open Graph / canonical em `/loja/:productSlug` e `/catalogo/:productSlug`;
   - `GET /sitemap.xml` dinâmico com produtos ativos + fallback estático.
4. Criar/atualizar testes unitários (`tests/unit/product-slug.test.ts`, `tests/unit/store-seo.test.ts`, `tests/unit/cloudflare-frontend-worker.test.ts`), rodar `npm run typecheck` e validar em Produção após merge.

## Riscos e cuidados
- **Produtos pausados/removidos:** nunca retornar `500` nem erro quebrado na URL antiga; exibir aviso amigável na loja ou redirecionar para `/loja` e não incluir pausados no `sitemap.xml`.
- **Consistência de slug entre Worker e Frontend:** manter a mesma função de slugificação (ASCII lowercase sem acentos + hífens + `--<id>` ou `-<id>`) nos dois lados para que a URL canônica do `sitemap.xml` seja idêntica à gerada no app.

## Impacto em IA
- Não aplicável diretamente ao Copiloto (Gemini) nem ao MCP/ChatGPT (sem alteração de tools/schemas), embora o link individual possa ser compartilhado opcionalmente no futuro.
