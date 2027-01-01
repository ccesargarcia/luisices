# Tasks — catalog-status-realtime

Atualizado em: `2026-12-31`

## Fase 1 — Sinal confiável e atômico no cliente (branch `feat/catalogo-status-tempo-real-fase1`)

- [x] Inventário de todos os chamadores de `bumpCatalogVersion()` no cliente e dos escritores irmãos de `storeProducts` (service + chamadores).
- [x] Teste fail-first novo (`tests/unit/store-product-catalog-version-atomic.test.ts`): 10/13 falhando no código antigo (os 3 verdes eram as guardas de "nenhuma escrita", já verdadeiras).
- [x] Helper `addCatalogVersionIncrement(batch)` com `FieldValue.increment(1)` em `storeSettings/public` (merge), substituindo `bumpCatalogVersion()` (escrita separada com `Date.now()` e `.catch(() => {})`) — método antigo removido.
- [x] Migrados: `createStoreProduct` (3 subcaminhos), `updateStoreProduct` (sem foto), `toggleStoreProductActive`, `bulkUpdateStatus` (incremento por chunk), `bulkToggleActive` (incremento por chunk).
- [x] Conferidos sem alteração (bump já transacional no servidor): commit de galeria, exclusão individual/lote, writers MCP; chamadores que delegam: `createStoreProductWithPhoto`, `updateStoreProductWithPhoto`, `importFromInternalProduct`, `uploadPhoto`.
- [x] Testes existentes atualizados para o novo mecanismo (mesma intenção, nova prova): `store-product-toggle.test.ts`, `store-product-status-single-save.test.tsx`, `store-product-gallery-upload-retry.test.ts`, `store-product-image-persistence.test.ts` (mock de `increment`).
- [x] Validação: teste novo 13/13; suíte focada da área 71/71 (a suíte `store-product-dialog-draft-preservation` não roda nesta VM por erro ambiental de coleta `auth/invalid-api-key` — baseline conhecido, ela mocka o service inteiro); `npm run typecheck` limpo.
- [x] Spec criada (`spec.md`) registrando plano aprovado, restrição anti-cold-start e o desenho do trigger como rede de segurança fora do caminho crítico (fase posterior).
- [x] `docs/FUNCIONALIDADES.md` revisado: o documento não descreve o mecanismo interno de bump de versão (comportamento visível ao usuário não mudou) — nenhuma atualização necessária.
- [x] Correção do P1 da PR #489 (Codex): inventário de escritores refeito na dimensão função × perfil de permissão — perfis granulares `storeProducts.create`/`.edit` (sem `store`/`settings`) tinham o batch atômico inteiro negado pela Rule ampla de `storeSettings/public`.
- [x] Teste fail-first de Rules (`tests/integration/store-settings-catalog-version-rules.test.ts`, Emulator de Firestore): 3/10 falhando nas Rules antigas (batch granular, incremento isolado granular, create do doc public só com a versão) → 10/10 após a correção; matriz cobre união granular × campo único × passo +1 × doc `public`, negações (outro campo, salto/regressão/deleteField, outro docId, view-only, sem permissão, inativo, anônimo, delete do doc) e controles (admin/store/settings no caminho amplo; paridade create×edit no produto).
- [x] `firestore.rules`: helpers `canWriteStoreProducts()` + `isCatalogVersionOnlyUpdate()` e duas concessões adicionais em `storeSettings/{docId}` (update restrito e create restrito ao doc `public`), sem tocar na regra ampla existente (+39 linhas, só adição).
- [ ] Publicação (PR para `develop`) — aguarda aval do Caio; publicação é do orquestrador neste chat.

## Fase 2A — Borda versionada + eco de versão (mergeada na `develop`, PR #491 / commit `1d144da2`)

- [x] Leitura de `storeSettings/public` antecipada para antes do `cache.match` em `cloudflare/api-worker/src/edgePublicApi.js` e `cloudflare/api-beta-worker/src/edgePublicApi.js` (diff vazio entre os dois), reutilizando `accessToken` e `settings` no MISS (sem leitura dupla).
- [x] Chave de cache versionada `?v=<catalogVersion>` (precedente `?hash=` do tracking); headers `Cache-Control` mantidos inalterados (`max-age=60, s-maxage=60, stale-while-revalidate=120`).
- [x] Eco aditivo `catalogVersion` no payload de topo da borda e paridade em `functions/orders/catalogCore.js` (sem incluir `catalogVersion` na allowlist `PUBLIC_STORE_SETTING_FIELDS`).
- [x] Degradação segura: falha ao ler `storeSettings/public` não vira erro de catálogo — cai para chave fixa em cache ou fallback upstream. Micro-cache de versão no isolate permanece desligado.
- [x] Testes fail-first: 2 falhas antes (`cloudflare-edge-public-api.test.ts` e `public-catalog-callable.test.ts`) → 3 arquivos, 23 testes verdes, `functions` lint e `typecheck` limpos.
- [x] Publicação (PR #491 mergeada em `develop` via `1d144da2`).

## Fase 2B — Lojinha escutando `catalogVersion` + refresh sem reload (branch `feat/catalogo-status-tempo-real-fase2b-lojinha`)

- [x] `src/app/utils/publicCatalogApi.ts`: `fetchPublicCatalogSnapshotFresh({ version })` não memoizado (com `?v=<versão>` + `cache: 'no-store'` em refreshes por versão para furar o cache HTTP do navegador; `getPublicCatalogSnapshot()` mantém leitura inicial sem `no-store` delegando a ele), eco aditivo `catalogVersion` no snapshot, `normalizeCatalogVersion()`, `subscribeCatalogVersion(onVersion, onHeartbeat?)` sobre `storeSettings/public` via SDK Firestore direto (import dinâmico, sem cold start de function, sem tocar em `firestore.rules`), e `readPublicCatalogVersion()` para o safety net.
- [x] `src/app/utils/publicCatalogRefreshController.ts`: controlador puro com linha de base reconciliada durante carga inicial/fallback (P2-a), fallback inicial dentro da guarda de sequência (P2-b), dedupe por versão, coalescência de no máximo 1 refresh extra pendente em rajada, last-request-wins por sequência + guarda de coerência de versão (R6), degradação graciosa quando o payload não traz `catalogVersion`, `retryIfUnapplied` restrito ao safety net throttled, e `shouldWriteCatalogCacheSeed()`.
- [x] `src/app/pages/PublicCatalog.tsx`: todos os caminhos de aplicação (`startInitialLoad`, `fetchInitialFallback`, `fetchFresh` por listener e safety net) submetidos à guarda do controlador; `processProducts` reutilizado com `appliedVersion` sem ligar `loadingProducts`, sem limpar lista e sem desmontar UI; seed localStorage v2 grava `catalogVersion` apenas quando uma resposta nova é aplicada (não renova TTL de 6h com payload velho/igual); migração transparente de v2 sem `catalogVersion`; safety net `visibilitychange` com throttle > 60s e 1 `getDoc`.
- [x] `src/app/utils/catalogGallery.ts`: tipo opcional `catalogVersion?: number | string | null` em `isCurrentCatalogProductsCache` (compatível com seed v2 antigo sem o campo).
- [x] Testes fail-first: 11 falhas / 4 verdes (base 2B) + 4 falhas / 15 verdes (correção PR #492: P1, P2-a, P2-b, P2-b2) → 39/39 verdes (5 arquivos: `public-catalog-api`, `public-catalog-refresh-controller`, `public-catalog-products-api`, `catalog-gallery-normalization`, `cloudflare-edge-public-api`) e `npm run typecheck` limpo.
- [x] Spec Playwright de dois contextos pronta para preview dev real (`playwright.catalog-realtime.config.ts` + `tests/e2e/catalog-status-realtime.spec.ts`), sem API stubada, medindo cada troca (pausar → reativar → ocultar → reativar) contra o teto de 30s do P.O. (meta ≤10s) e registrando `X-Edge-Cache`.
- [ ] Execução viva da spec Playwright contra o preview dev real (pós-merge/deploy da 2B, guiada pelo Muse com credenciais de teste via env vars).
- [ ] Publicação (PR para `develop`) — sem push/PR local; publicação é do Muse.

## Fases seguintes (não iniciadas)

- [ ] Fase 3 — Feedback de propagação no painel (eco de versão, erro com retry).
- [ ] Follow-up fora desta fase: piso monotônico `Math.max(now, existing + 1)` no writer MCP (`functions/ai/catalogTools.js`).
- [ ] (Desenho) Trigger `onWrite` em `storeProducts` como rede de segurança para escritores externos/futuros — fora do caminho crítico, nunca como dependência da propagação.
