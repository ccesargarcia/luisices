# Status do produto em tempo real (painel → lojinha)

- **ID:** `catalog-status-realtime`
- **Status:** Fase 1 na PR #489 (branch `feat/catalogo-status-tempo-real-fase1`), incluindo a correção do P1 de perfis granulares; sem merge, sem deploy
- **Responsável:** Luisices
- **Atualizado em:** `2026-12-31`
- **Referências:** [galeria de fotos](../store-product-gallery/spec.md), [firebaseStoreProductService](../../../src/services/firebaseStoreProductService.ts), [StoreProducts](../../../src/app/pages/StoreProducts.tsx), [PublicCatalog](../../../src/app/pages/PublicCatalog.tsx), [publicCatalogApi](../../../src/app/utils/publicCatalogApi.ts), [catalogCore](../../../functions/orders/catalogCore.js), [edgePublicApi](../../../cloudflare/api-worker/src/edgePublicApi.js), [Firestore Rules](../../../firestore.rules)

## Problema e contexto

Validando no preview, o Caio relatou: trocar o estado de um produto da vitrine (ativo/pausado/oculto) no painel demora muito para refletir na lojinha pública e, ao voltar o status **para ativo**, "na maioria das vezes não volta". O painel em si é tempo real (`onSnapshot`); a cadeia quebra a jusante, em três elos provados por análise de código (relatórios PO/Técnico/Front-QA de 2026-12-31):

- **D1 — Sinal de invalidação frágil:** fora do commit de galeria e dos writers de servidor (que sobem `catalogVersion` dentro da própria transação), os escritores do painel chamavam `bumpCatalogVersion()` no cliente como escrita **separada e posterior** à gravação do produto, com o erro **engolido** (`.catch(() => {})`). Se o bump falhava ou não pousava, nenhum cache ficava sabendo da troca — e ninguém era avisado.
- **D2 — Cache de borda sem versão:** o Worker de borda (caminho principal da lojinha) serve o catálogo com chave fixa, `max-age=60, s-maxage=60, stale-while-revalidate=120`, sem relação com `catalogVersion`.
- **D3 — Cliente da lojinha sem revalidação:** a lista é buscada uma vez por carregamento (promise memoizada) e o cache local v2 (TTL 6 h) não consulta a `catalogVersion` do servidor; com a aba aberta, a troca nunca reflete até um reload.

## Decisão e invariante

O `status` gravado no documento do produto é o único fato; painel e lojinha são projeções dele. Depois que uma troca é confirmada como gravada, ela se torna visível na lojinha dentro de teto garantido (régua do P.O.): painel confirmado ≤ 2 s; lojinha no mesmo navegador ≤ 5 s; qualquer visitante ≤ 30 s. Falha de propagação **visível**, nunca silenciosa.

**Restrição inviolável do Caio:** a propagação é em tempo real e **não pode depender de cold start de function em nenhum elo** — nenhum passo do caminho crítico (escrita → sinal → invalidação → leitura) pode exigir a inicialização de uma Cloud Function.

## Fases do plano aprovado (2026-12-31)

| Fase | Escopo | Fecha |
|---|---|---|
| **1 — Sinal confiável e atômico no cliente** (esta entrega) | Todo escritor do painel grava o produto e incrementa `catalogVersion` na **mesma operação atômica** (`writeBatch`), com `FieldValue.increment(1)`; as chamadas separadas com erro engolido são removidas. Sem function no caminho. | D1 (nos escritores do cliente) |
| 2 — Borda + cliente reagem à versão | Chave de cache da borda versionada (B1) e lojinha escutando `storeSettings/public` para refazer o fetch da projeção quando a versão muda (C1). | D2, D3 |
| 3 — Feedback de propagação no painel | Estados "publicando/erro de propagação com retry" no painel, com eco de versão. **Invariante de permanência:** o estado `confirmed` (`na loja em Xs`) permanece visível por no mínimo **6s completos contados a partir da confirmação** (não do início do rastreamento), tanto em confirmação rápida (ex.: `0,5s`) quanto lenta (ex.: `5,9s`) ou via `verificar de novo` após o teto de 30s (`DISMISS_AFTER_MS = 6_000`). | Feedback (spec PO §3) |

**Trigger `onWrite` em `storeProducts`:** registrado apenas como **desenho para fase posterior** — rede de segurança para escritores externos/futuros que escapem dos writers conhecidos, **fora do caminho crítico** (a propagação dos escritores do painel não depende dele, justamente pela restrição anti-cold-start). Não implementado nesta fase.

## Escopo da Fase 1 (detalhe)

- **Mecanismo:** helper único `addCatalogVersionIncrement(batch)` no `firebaseStoreProductService`, que adiciona ao batch da escrita `set(storeSettings/public, { catalogVersion: increment(1) }, { merge: true })`. O valor anterior era `Date.now()` gravado pelo cliente (relógio do dispositivo, sujeito a regressão); o incremento atômico é monotônico sob concorrência por construção — dois salvamentos simultâneos sobem a versão duas vezes, sem leitura prévia.
- **Escritores migrados (cliente):** `createStoreProduct` (criação nova com e sem id estável; e o caminho de recuperação de rascunho já criado sem campos de galeria, onde o incremento é a única escrita e vai sozinho no batch, com falha visível), `updateStoreProduct` (subcaminho sem foto), `toggleStoreProductActive`, `bulkUpdateStatus` e `bulkToggleActive` (incremento dentro de **cada** chunk: nenhuma escrita de produto pousa sem a versão subir no mesmo commit, mesmo se um chunk vizinho falhar).
- **Conferidos e NÃO alterados:** escritas que já sobem a versão na mesma transação do servidor — commit de galeria (`commitStoreProductGallery`), exclusão individual/em lote (`deleteStoreProductsWithGallery`), writers MCP/catálogo (`functions/ai/catalogTools.js`) — e os chamadores que delegam aos migrados (`createStoreProductWithPhoto`, `updateStoreProductWithPhoto`, `importFromInternalProduct`, `uploadPhoto`).
- **Dimensão de perfis de permissão (correção do P1 da PR #489, 2026-12-31):** o inventário de escritores precisa cruzar função × **perfil de permissão**, não só função. As Rules de `storeProducts` permitem escrita a perfis granulares (`storeProducts.create`/`.edit`) **sem** `store:true` nem `settings:true` — e o painel habilita criar/editar exatamente para esses perfis (`StoreProducts.tsx`). Como a perna da versão (`set` com merge em `storeSettings/public`) vivia sob a regra ampla de settings (admin/`store`/`settings`), o `writeBatch` atômico inteiro passava a ser negado para esses perfis: criar, editar e trocar status quebravam. **Correção:** a Rule de `storeSettings/{docId}` ganhou duas concessões adicionais, sem tocar na regra ampla existente: (a) `allow update` restrito a `docId == 'public'`, ao **único** campo `catalogVersion` (`diff().affectedKeys().hasOnly(['catalogVersion'])`) e ao passo exato de **+1** sobre o valor anterior (o motor de Rules resolve o `FieldValue.increment(1)` em `request.resource.data`; salto arbitrário, regressão e `deleteField` são negados), para a união exata dos perfis que escrevem produto — helper `canWriteStoreProducts()`: admin, `store:true`, `storeProducts.create`, `storeProducts.edit`, `storeProducts.delete`; (b) `allow create` nas mesmas condições para o doc `public` ainda inexistente, contendo **somente** `catalogVersion == 1`. Nenhum outro campo de settings, nenhum outro documento de `storeSettings` e nenhum `delete` são alcançados pela exceção; quem não escreve produto (só `view`, sem permissão, inativo, anônimo) continua negado também na versão. Prova: `tests/integration/store-settings-catalog-version-rules.test.ts` (Emulator de Firestore) — fail-first 3/10 falhando nas Rules antigas (o batch granular era negado), 10/10 após a correção. Nota de desenho: a perna `storeProducts.delete` da união é hoje inerte no cliente (exclusão de produto é callable/Admin SDK), mas mantém a união fiel ao conjunto de permissões de produto — o efeito máximo desse perfil sobre a versão é forçar invalidação de cache, sem forjar valor.
- **Comportamento visível preservado:** o que é gravado em cada produto não muda (mesmos campos/valores); a guarda de `updateStoreProduct` (sem mudança real além de `updatedAt` ⇒ nenhuma escrita) é mantida. A única mudança de comportamento é a desejada: falha na gravação do sinal deixa de ser silenciosa — o commit inteiro falha junto e o chamador vê o erro.
- **Tipo persistido:** `catalogVersion` continua numérico. Os consumidores comparam por igualdade/mudança (`catalogCore.js`), não por magnitude temporal; o incremento sobre o valor legado (timestamp em ms) produz `valor + 1`, ainda crescente, e os bumps de servidor existentes (`Math.max(now, existing + 1)` / `Date.now()`) permanecem compatíveis e monotônicos em relação a ele na prática.

## Critérios de aceite desta fase

1. Para cada escritor migrado, teste automatizado prova que escrita do produto + incremento da versão ocorrem numa **única chamada de batch/commit** observável, sem nenhuma escrita avulsa (`updateDoc`/`setDoc`/`addDoc`) fora do batch.
2. Falha injetada no commit ⇒ a escrita rejeita e nada pousa separado (nem produto sem versão, nem versão sem produto).
3. Dois salvamentos simultâneos ⇒ dois incrementos atômicos (prova por sentinela de `increment(1)`, sem leitura do doc de settings para compor valor).
4. Nenhum `.catch(() => {})` nem escrita separada de bump restam no service (busca textual limpa).
5. Sem regressão na suíte focada da área (single-save, seletor otimista, toggle, upload/retry, persistência de imagem, lote de fotos, save-lock, delete em lote, IA/lightbox, roteamento de enriquecimento) e `npm run typecheck` limpo.
6. Os tetos de propagação ponta a ponta (CA-1 a CA-12 da análise do P.O.) são das fases 2 e 3 — esta fase é a pré-condição (sinal confiável), não a prova final de tempo real.

## Fora de escopo desta fase

- Trigger de Firestore (apenas desenhado, ver acima), chave de cache da borda, listener/revalidação da lojinha, feedback de propagação no painel (fases 2 e 3).
- Mudar o efeito público de pausado × oculto; push para visitante anônimo; checkout/sacola; ferramentas novas de Copiloto/MCP.
- Publicação (PR), merge e deploy — dependem de aval do Caio.
