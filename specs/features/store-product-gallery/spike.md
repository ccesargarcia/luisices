# Spike técnico — ciclo de vida da galeria

## Escopo e resultado

Este spike começou como inventário estático e protocolo de lifecycle; agora registra também a validação executável de Rules, concorrência, migração e budget CEL. Não alterou dados remotos nem fez deploy.

## Fontes e writers encontrados

| Superfície | Evidência atual | Consequência para a galeria |
|---|---|---|
| Cadastro/edição | `StoreProductDialog.tsx` envia um arquivo; `firebaseStoreProductService.ts` persiste `imageUrl` e `uploadPhoto()` sobrescreve a capa | Editor deve manter rascunho e salvar galeria/revisão como operação coordenada |
| Criação em lote/importação | `BulkStoreProductsDialog.tsx` cria o produto e faz upload de uma foto; `ImportFromAtelierDialog.tsx` usa `importFromInternalProduct()` com `photoUrl` | v1 mantém uma foto inicial nessas superfícies; converter para galeria singleton |
| Serviço Firestore | `createStoreProduct`, `updateStoreProduct`, `uploadPhoto`, status em lote e delete vivem em `firebaseStoreProductService.ts` | Auditar campos em todos os updates; status/descrição não podem regravar ou apagar galeria |
| MCP/Admin SDK | `functions/ai/catalogTools.js` cria e atualiza `storeProducts` diretamente com Admin SDK | Rules não protegem esse writer; handler deve usar a mesma normalização/commit e preservar fotos secundárias |
| Migração operacional | `scripts/migrate-products-dev-to-prod.mjs` copia documentos `storeProducts` com Admin SDK e `normalizeObjectUrls()` reescreve domínios Dev→Prod recursivamente | Exceção operacional: preservar shape/revisão, converter apenas domínios conhecidos com destino HTTPS e falhar para domínio HTTP desconhecido; não limpar Storage |
| Leitores | `functions/orders/catalogCore.js` projeta `imageUrl` e só fallback para `images[0]`; checkout usa a capa em `publicCatalogOrderCore.js`; UI e Alexa/AI também consultam o documento | Projeção pública pode expor URLs, nunca `storagePath`; pedido continua recebendo apenas a capa |

## Fronteiras atuais verificadas

- Firestore `storeProducts` aceita leitura/escrita para perfis ativos com permissões globais `storeProducts`/`store`; as Rules não vinculam documento a um tenant por produto.
- Storage `store/products/{fileName}` é público para leitura. Upload exige usuário ativo, tamanho menor que 5 MiB e tipo de imagem permitido. Update/delete exigem metadata `userId` igual ao usuário atual, salvo admin. Um funcionário autorizado pode conseguir editar o documento e ainda não conseguir apagar um objeto enviado por colega.
- `uploadStoreProductPhoto()` otimiza para WebP até 1.000 px e gera nome baseado em productId + timestamp; o documento não guarda `storagePath` exato.
- `deleteStoreProduct()` e `bulkDeleteStoreProducts()` removem documentos Firestore, não os objetos Storage.
- `isValidProduct()` é compartilhado entre `products` e `storeProducts`; valida somente preço/nome. Não deve ser apertado para galeria sem criar uma regra específica de `storeProducts`.
- O MCP hoje aceita URLs HTTP(S) sem credenciais para `imageUrl`; a spec propõe somente HTTPS ativo e rejeição MCP de HTTP com `invalid-argument`, sem mutação. Fotos externas existentes não têm necessariamente um objeto Storage deletável.

## Protocolo aprovado para o gate executável

1. Foto nova recebe `assetId` randômico imutável e path plano `store/products/store_product_{productId}_asset-{assetId}.webp`; `assetId` é também o `id` canônico. Storage create é limitado ao path e metadata de uploader/produto/asset; overwrite e delete diretos em `store/products` são negados. URL ativa é gerada no servidor para CDN configurado; URL externa HTTPS usa `storagePath: null`.
2. Cliente faz upload antes do commit. Um upload sem commit, parcial ou que perdeu conflito permanece órfão e não é apagado automaticamente nesta fase. Não há limpeza por busca de “sem referência”, atraso, expiração ou varredura de bucket, pois isso pode apagar um rascunho ainda em voo. Quota agregada fica explicitamente pendente.
3. `commitStoreProductGallery` valida auth/perfil ativo/revogação, permissão efetiva edit, `productId`, `expectedGalleryRevision`, chave de idempotência, lista final ≤6, ids/URLs únicos, alias, HTTPS, paths canônicos, metadata do objeto novo e ausência de tombstone. Nenhum dado de path é confiado apenas ao cliente.
4. Transação lê produto, profile, idempotency record, `storeSettings/public` e tombstones de todos os paths do resultado/delta. Exige revisão persistida exata; no legado sem revisão, valor efetivo é zero. Na mesma transação grava estado final, `imageUrl` como item zero (ou ausente), revision + 1, incremento numérico de `catalogVersion`, hash/resultado da operação e tombstone permanente para cada path removido. Replay com chave/hash iguais retorna resultado já gravado; chave igual/hash diferente falha. Falha antes do commit não muda galeria, revisão ou versão.
5. Tombstone ID é hash determinístico do path. Tombstone nunca expira nem é removido. Toda callable/Admin writer, inclusive MCP, rejeita path já tombstonado; Rules impedem cliente de alterar campos protegidos do produto. O script Dev→Prod aborta se copiar qualquer path tombstonado.
6. Worker agendado consulta somente tombstones pendentes, valida formato/path, exclui via Admin Storage e marca concluído. Delete 404 é sucesso; falha mantém estado pendente para próxima tentativa. Worker nunca aceita path arbitrário da chamada.
7. Produto excluído durante upload: callable posterior falha `not-found`; o upload não referenciado permanece órfão. `deleteStoreProduct` e `bulkDeleteStoreProducts` deixam de apagar documentos pelo cliente e usam callable(s) autenticada(s) transacional(is), protegidas pela permissão atual `storeProducts.delete`. O delete individual lê produto/settings/perfil, grava tombstones de todos os paths persistidos e apaga o produto no mesmo commit. O bulk valida todos os IDs e permissões e grava todos os tombstones/deletes atomicamente; falha de um alvo rejeita o lote inteiro sem efeitos parciais. Limite de 60 produtos por callable: no pior caso são 420 writes de tombstone+delete, mais writes auxiliares; acima do limite a chamada falha sem efeitos. A UI remove fallback para exclusões unitárias depois de erro do bulk, mantém a seleção e oferece retry explícito. As Rules negam delete direto de `storeProducts` para clientes.
8. Concorrência: dois commits da revisão N competem transacionalmente; só um avança N→N+1. A outra chamada recebe conflito. Remoção vencedora tombstoneia path; edição concorrente stale/re-add falha. Worker só apaga paths com tombstone; nenhum writer pode restaurá-los. Upload que perdeu a corrida fica órfão, sem cleaner para competir com reapply de draft.
9. Firestore Rules não percorrem a lista: bloqueiam client writes de `images`/`galleryRevision` e de `imageUrl` em documento canônico; legados sem galeria podem manter update cover-only enquanto os escritores antigos migram. A callable é a autoridade de formato/teto/revisão/idempotência/tombstones. Testes medem o caminho Rules em docs 0/1/6 e confirmam que não há estouro; custos CEL/AST não são estimados a partir de índice desenrolado.

## Verificações executadas

- `rg -n "firebaseStoreProductService\\.(createStoreProduct|updateStoreProduct|uploadPhoto|importFromInternalProduct)|collection\\(['\"]storeProducts|collection\\(db, STORE_PRODUCTS_COLLECTION\\)|db\\.collection\\('storeProducts'\\)" src functions scripts tests/unit` — encontrou writers do serviço Firebase, importações, MCP/Admin SDK e script de migração listados acima.
- `npm ci` — concluído; instalou 1.393 pacotes do lockfile. Nenhuma versão declarada foi alterada.
- `npm run typecheck` — passou após a implementação T4/T5.
- `node node_modules/vitest/vitest.mjs run tests/unit/migrate-products-dev-to-prod-preflight.test.ts --maxWorkers=2 --reporter=verbose` — passou: 1 arquivo, 3 testes. Exercita freeze não confirmado e tombstone somente em Dev/Prod; com tombstone, nenhum `batch.set`, `batch.commit`, `storeSettings.set` ou `Storage.save` no destino ocorre.
- Fail-first da migração: a guarda foi temporariamente movida para dentro do catch legado. Os casos Dev-only e Prod-only falharam e observaram `firestore-document-set`, `firestore-batch-set` e `firestore-batch-commit`; a guarda correta foi restaurada e os mesmos testes passaram. A migração exige `STORE_PRODUCT_GALLERY_WRITE_FREEZE_CONFIRMED=true`, depois de pausar gravações da galeria em Dev e Prod.
- `node scripts/measure-store-product-gallery-rules-budget.mjs` via Firestore Emulator — o update autenticado negado em `storeProducts.images` executou 362 avaliações CEL; limite comparado: 1.000. Esta medição cobre esse caminho/request específico, não todos os caminhos de Rules.
- Fail-first de Rules — uma cópia em memória de `firestore.rules` substituiu a proteção `galleryFieldsUnchanged()` por `return true`; o teste de bloqueio detectou a mutação permissiva. Nenhum arquivo de Rules foi modificado para a mutation. O Vitest/script saiu com código 0; Firebase CLI terminou com código 2 ao tentar salvar sua configuração local.
- Prova de transporte (Storage Emulator isolado, config temporário `/tmp`): `PUT /internal/setRules` recebeu HTTP 200 para rule mínima (76 ms) e `storage.rules` real (1,42 s); `initializeTestEnvironment` Storage-only passou.
- Prova de setup: 3 inicializações concorrentes Firestore+Storage e 6 sequenciais, todas com Rules reais, concluíram.
- Seis suites anteriormente bloqueadas, executadas nas portas oficiais 8080/9199 com `--maxWorkers=3 --reporter=dot`: 6 files passed, 90 tests passed (baseline antes desta implementação).
- Testes focados T4/T5: `store-product-gallery-rules.test.ts` e `store-product-gallery-lifecycle.test.ts`, 2 files passed, 24 tests passed.
- Testes unitários focados de cobertura/deploy, inicialização, MCP, retry, migração, diálogos e AlertDialog real do Radix: 8 files passed, 76 tests passed.
- Suíte de integração completa após as mudanças, com `--maxWorkers=3 --reporter=dot`: 19 files passed, 1 skipped; 458 tests passed, 6 skipped; duration 134.16 s. O Vitest reportou sucesso; o Firebase CLI terminou com erro ao atualizar sua configuração local.
- `firestore.indexes.json` agora inclui o índice `{ status: ASCENDING, createdAt: ASCENDING }` da fila de tombstones; `firebase.json` aponta para esse arquivo e o workflow de índices publica mudanças nesse caminho.
- As linhas `MetadataLookupWarning` para `169.254.169.254` são tentativas de metadata de ambiente negadas pela sandbox e não impediram a execução das assertions.
- O firebase-tools imprimiu após o resultado dos testes um erro genérico ao consultar/gravar a config de update; o próprio runner registrou `Script exited successfully (code 0)` e a contagem do Vitest foi emitida. Não foi alterado arquivo de Rules, teste ou código produto nesta investigação.

## Decisão do spike

O fluxo antigo não oferecia transação Firestore+Storage nem registrava paths exatos. A conexão do Emulator está resolvida; para chamadas locais é necessário remover as variáveis de proxy do Node. Rules, core/worker, delete transacional e testes T4/T5 foram implementados e liberados por re-review independente. O orçamento CEL (362/1.000), fail-first de Rules/migração e preflight (3/3) têm evidência. O protótipo também inclui editor, projeção Firebase/Cloudflare Dev+Beta, card com contador e carrossel na prévia; typecheck, lint, Emulator, unitários e Playwright estão registrados em `tasks.md`. Teto agregado de Storage continua sem política; órfãos não são limpos automaticamente. A re-review rígida final liberou a versão anterior do protótipo; após a sincronização de 2026-12-31, T11 está aberta até nova re-review. Sem deploy, publicação ou migração.
