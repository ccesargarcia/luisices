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

## Fase 2A — Borda versionada + eco de versão (branch `feat/catalogo-status-tempo-real-fase2a-borda`)

- [x] Leitura de `storeSettings/public` antecipada para antes do `cache.match` em `cloudflare/api-worker/src/edgePublicApi.js` e `cloudflare/api-beta-worker/src/edgePublicApi.js` (diff vazio entre os dois), reutilizando `accessToken` e `settings` no MISS (sem leitura dupla).
- [x] Chave de cache versionada `?v=<catalogVersion>` (precedente `?hash=` do tracking); headers `Cache-Control` mantidos inalterados (`max-age=60, s-maxage=60, stale-while-revalidate=120`).
- [x] Eco aditivo `catalogVersion` no payload de topo da borda e paridade em `functions/orders/catalogCore.js` (sem incluir `catalogVersion` na allowlist `PUBLIC_STORE_SETTING_FIELDS`).
- [x] Degradação segura: falha ao ler `storeSettings/public` não vira erro de catálogo — cai para chave fixa em cache ou fallback upstream. Micro-cache de versão no isolate permanece desligado.
- [x] Testes fail-first: 2 falhas antes (`cloudflare-edge-public-api.test.ts` e `public-catalog-callable.test.ts`) → 3 arquivos, 23 testes verdes, `functions` lint e `typecheck` limpos.
- [ ] Publicação (PR para `develop`) — aguarda aval do Caio; publicação é do orquestrador (Muse).

## Fases seguintes (não iniciadas)

- [ ] Fase 2B — Lojinha escutando `storeSettings/public` (`publicCatalogApi.ts` + `PublicCatalog.tsx`), seed com `catalogVersion`, safety net de `visibilitychange` e Playwright de dois contextos contra preview dev real (prova viva da Cache API do Cloudflare).
- [ ] Fase 3 — Feedback de propagação no painel (eco de versão, erro com retry).
- [ ] Follow-up fora desta fase: piso monotônico `Math.max(now, existing + 1)` no writer MCP (`functions/ai/catalogTools.js`).
- [ ] (Desenho) Trigger `onWrite` em `storeProducts` como rede de segurança para escritores externos/futuros — fora do caminho crítico, nunca como dependência da propagação.
