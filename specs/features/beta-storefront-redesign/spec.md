# Redesign da Lojinha Online — Vitrine Boutique Liquid Glass (Somente Beta)

- **ID:** `beta-storefront-redesign`
- **Status:** Em andamento
- **Responsável:** Equipe Luisices / Antigravity
- **Atualizado em:** `2026-12-01`
- **Referências:**
  - Projeto Google Stitch: `Luisices Redesign` (`projects/5507668555602872362`)
    - Desktop (`c149b89e1a5348c0b8aa724c3e29283e` — `Luisices — Lojinha Boutique & Afeto Artesanal`)
    - Mobile (`8d73330e77c24f87bbb5c6e7795474a6` — `Luisices — Lojinha Boutique Mobile`)
  - Código atual: [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), [betaHost.ts](../../../src/app/utils/betaHost.ts), [theme.css](../../../src/styles/theme.css)
  - Design System: [luisices-design-system](../../../.agents/skills/luisices-design-system/SKILL.md)

## Problema e contexto

A vitrine pública atual ([PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx)) possui muitas cores hexadecimais hardcoded (`#1f191b`, `#ebcdcd`, `#504444`, `#c9c0b8`, etc.) e blocos visuais heterogêneos entre claro e escuro. O Stitch gerou as telas Desktop e Mobile em estética Boutique Liquid Glass, que precisam ser aplicadas exclusivamente no ambiente Beta (`loja.beta.luisices.com.br` / `?betaRedesign=1` em dev local) sem afetar o checkout público nem a vitrine de produção.

## Objetivos

- Aplicar a estética **Boutique Liquid Glass** (Desktop e Mobile) na barra de busca/sacola, hero da loja, cards de produto e barra flutuante mobile da sacola, usando tokens semânticos de [theme.css](../../../src/styles/theme.css) (zero hex novo).
- Garantir ergonomia mobile (`min-h-[44px]`, `safe-area-inset-bottom`) e sincronização com modo claro/escuro.
- Manter 100% intactos `BannerCarousel`, `CatalogCartDrawer` (SuperFrete + checkout), `CatalogProductPreviewModal`, `CatalogOrderSuccessModal`, `CatalogFloatingWhatsApp` e `StoreCustomization`.

## Fora de escopo

- Alteração da vitrine em Produção (`loja.luisices.com.br`) ou Dev (`loja.dev.luisices.com.br`).
- Alteração de fluxos de pagamento, cálculo SuperFrete ou regras de estoque/pedidos.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Cliente na Loja Beta (`loja.beta.luisices.com.br`) | Navega na vitrine redesenhada, filtra, abre prévia, adiciona à sacola e finaliza pedido | Mesmas regras de estoque, validação server-side e preços |
| Cliente em Produção/Dev | Continua vendo a vitrine atual inalterada | Sem ativação do redesign Beta |

## Requisitos funcionais

- **RF-1:** Ativar o visual Boutique Liquid Glass somente quando `isBetaDashboardRedesignEnabled()` retornar `true`.
- **RF-2:** Atualizar barra de busca/ações, Hero da loja, cards da grade de produtos e barra flutuante mobile da sacola com tokens semânticos (`bg-card`, `border-glass-border`, `text-foreground`, `text-muted-foreground`, `bg-primary`, `shadow-[var(--glass-shadow)]`).
- **RF-3:** Preservar `BannerCarousel`, personalização `--store-primary` quando configurada, busca, filtros de categorias, `CatalogCartDrawer`, WhatsApp e modais existentes.
- **RF-4:** Nos previews isolados `workers.dev`, ativar a mesma apresentação da vitrine do ambiente correspondente (Dev ou Beta), para que a validação visual represente a versão que será promovida.

## Critérios de aceitação

- **CA-1:** Em `loja.luisices.com.br` e `loja.dev.luisices.com.br`, a vitrine permanece inalterada.
- **CA-2:** No Beta (`loja.beta.luisices.com.br` ou `/loja?betaRedesign=1` local), barra de ações, hero, cards e barra mobile da sacola exibem Liquid Glass semântico em modo claro e escuro, sem cores hex novas e com alvos táteis adequados.
- **CA-3:** `npm run typecheck` e testes unitários passam sem regressões.
- **CA-4:** Builds dos previews Dev e Beta ativam `isBetaDashboardRedesignEnabled()` quando `VITE_STOREFRONT_PREVIEW_ENV` está definido para aquele ambiente.

## Impacto na documentação

- **Guias/specs revisados:** [specs/features/README.md](../README.md), [public-store-checkout](../public-store-checkout/spec.md), [luisices-design-system](../../../.agents/skills/luisices-design-system/SKILL.md).
- **Copiloto (Gemini) e MCP/ChatGPT:** Não impactados (mudança exclusivamente visual na vitrine pública Beta).

## Evidências de conclusão

- Implementação local concluída em [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx) atrás de `isBetaDashboardRedesignEnabled()` (sem commit/deploy).
- `npm run typecheck` -> exit code `0`.
- `./node_modules/.bin/vitest run tests/unit/beta-host.test.ts tests/unit/beta-dashboard-view.test.tsx --reporter=verbose` -> **2 arquivos, 5 testes passaram** (`5/5`).
- Pendente: validação visual local em `/loja?betaRedesign=1` e posterior publicação/validação em `loja.beta.luisices.com.br`.
