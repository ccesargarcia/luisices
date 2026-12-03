# Plano — seo-loja-indexacao

1. Atualizar `public/sitemap.xml` e `public/robots.txt` com foco na vitrine pública `https://luisices.com.br/loja`.
2. Enriquecer `index.html` com metadados Open Graph e Twitter Card base.
3. Criar `src/app/utils/storeSeo.ts` com funções puras (`buildStoreJsonLd`, `applyStoreSeoMetadata`, `resetStoreSeoMetadata`) e conectá-las ao `PublicCatalog.tsx`.
4. Criar `tests/unit/store-seo.test.ts`, validar com `npm run typecheck` + Vitest e publicar na `develop`.

## Impacto em IA
- Não aplicável: alteração exclusivamente de SEO estático/client-side da vitrine pública; sem impacto no Copiloto (Gemini) nem no servidor MCP/ChatGPT.
