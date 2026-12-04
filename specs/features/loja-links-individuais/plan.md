# Plano — loja-links-individuais

1. Criar utilitário de slug determinístico (`src/app/utils/productSlug.ts` ou compartilhado entre frontend e `cloudflare/frontend-worker`).
2. Atualizar `src/app/routes.tsx` (`/loja/:productSlug`, `/catalogo/:productSlug`), `src/app/pages/PublicCatalog.tsx` (deep-link, sincronização de URL e ações de copiar/compartilhar no card e preview) e `src/app/utils/storeSeo.ts` (SEO por produto).
3. Atualizar `cloudflare/frontend-worker/src/index.js` para:
   - Preview Open Graph / canonical em `/loja/:productSlug` e `/catalogo/:productSlug`;
   - `GET /sitemap.xml` dinâmico com produtos ativos + fallback estático.
4. Criar/atualizar testes unitários (`tests/unit/product-slug.test.ts`, `tests/unit/store-seo.test.ts`, `tests/unit/cloudflare-frontend-worker.test.ts`), rodar `npm run typecheck` e validar em Produção após merge.

## Riscos e cuidados
- **Produtos pausados/removidos:** nunca retornar `500` nem erro quebrado na URL antiga; exibir aviso amigável na loja ou redirecionar para `/loja` e não incluir pausados no `sitemap.xml`.
- **Consistência de slug entre Worker e Frontend:** manter a mesma função de slugificação (ASCII lowercase sem acentos + hífens + `--<id>` ou `-<id>`) nos dois lados para que a URL canônica do `sitemap.xml` seja idêntica à gerada no app.

## Extensão: compartilhamento direto no WhatsApp (2026-12-04)

- A lógica de URL pública compartilhável fica em `src/app/utils/productSharing.ts` e reutiliza `resolveStorefrontShareBaseUrl`, evitando apontar links de Dev/Beta para Produção.
- O link `https://wa.me/?text=...` inclui o nome do produto e sua URL individual sem número destinatário; a consulta comercial existente permanece inalterada.
- Não há mudança de contrato de API, dados, permissões, Copiloto (Gemini) ou MCP/ChatGPT.

## Impacto em IA
- Não aplicável ao Copiloto (Gemini) nem ao MCP/ChatGPT: não há alteração em tools, schemas, permissões ou dados consultados.

## Atualização de experiência mobile

A prévia do produto usa o primitive responsivo (`ResponsiveDialog`), mostra a foto inteira com `object-fit: contain`, oferece ampliação e mantém o CTA fixo na base com safe area. Na prévia, compartilhar é um ícone do WhatsApp sem texto e sem ação de copiar link. Quando pedidos online estão ativos, o rodapé mostra apenas “Adicionar à Sacola”; quando estão desativados, a consulta comercial continua como ação principal.
