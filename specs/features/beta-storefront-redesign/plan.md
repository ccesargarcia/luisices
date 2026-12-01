# Plano de implementação — `beta-storefront-redesign`

## Abordagem

Usar `isBetaDashboardRedesignEnabled()` em [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx) (`isBetaStorefront`) para aplicar a estética **Boutique Liquid Glass** (inspirada nas telas Stitch `c149b89e1a5348c0b8aa724c3e29283e` e `8d73330e77c24f87bbb5c6e7795474a6`) na barra de busca/ações, hero da loja, cards de produto e barra flutuante mobile da sacola, usando tokens semânticos de `theme.css` sem alterar contratos de checkout, SuperFrete ou produção.

## Componentes existentes

| Área | Arquivo atual | Alteração proposta |
|---|---|---|
| Gate Beta-only | `src/app/utils/betaHost.ts` | Reutilizar `isBetaDashboardRedesignEnabled()` |
| Vitrine Pública | `src/app/pages/PublicCatalog.tsx` | Aplicar classes condicionais `isBetaStorefront` com tokens semânticos (`border-glass-border`, `bg-card/80`, `backdrop-blur-xl`, `shadow-[var(--glass-shadow)]`, `min-h-[44px]`) |

## Validação e riscos

- `npm run typecheck`
- Testes unitários Beta (`beta-host.test.ts`, `beta-dashboard-view.test.tsx`)
- Risco: quebrar contrastes de `StoreCustomization` ou botões da sacola. Mitigação: preservar variáveis `--store-primary` / `--btn-*` existentes e usar fallback semântico sem hex hardcoded.
