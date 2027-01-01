# Plano de implementação — store-product-gallery

## Abordagem

O backend de Rules, commit transacional e lifecycle de Storage já foi implementado e tem evidências focadas. T4/T5 foram liberadas na revisão independente anterior. Editor e apresentação pública estão implementados; a sincronização atual corrigiu HEIC/HEIF, a ordem do writer legado e o retry do draft, inclusive após commit confirmado e falha de leitura. Typecheck, 21 testes unitários focados e os 32 cenários Playwright passaram; o gate aguarda re-review rígida independente. As evidências de Rules/integração são anteriores ao último rebase e o Firebase CLI reportou erro ao atualizar sua configuração local.

Shape aprovado: lista ordenada `images: [{ id, url, storagePath: string | null }]` com até seis fotos; primeira URL espelhada em `imageUrl`; `galleryRevision` monotônico. O contrato público futuro retorna apenas `{id,url}` e `imageUrl`. Foto externa/legada tem `storagePath: null`. Upload sem commit fica órfão, sem sweep; path removido recebe tombstone permanente no commit Firestore e só o worker pode apagar o objeto.

## Próxima sequência de execução

1. **T4/T5 revisadas:** CEL 362/1.000, Rules fail-first e preflight da migração (3 testes) têm evidência; re-review independente do backend liberou o gate para UI.
2. **T7 concluída:** teste mantém nome e descrição editados quando chegam snapshot/categorias novas. Política v1 limita a seis imagens por produto e menos de 5 MiB por objeto; sem teto agregado nem sweep automático de órfãos.
3. **Editor implementado:** até seis fotos, miniaturas, capa por ordem, controles de mover/remover, progresso e retry idempotente. Alterações de produto enviam só campos modificados para não restaurar valores de outra sessão.
4. **Protótipo público implementado:** projeção saneada no Firebase e Workers Cloudflare; card estático com contador; carrossel manual na prévia, teclado, swipe e estado de erro acessível.
5. **Validação executada:** typecheck, lint Functions, testes focados e os 32 cenários Playwright em 360 px/desktop passaram; o destino externo do banner é interceptado no teste.
6. **Gate pendente:** a revisão rígida final desta sincronização precisa reavaliar o diff antes de liberar o protótipo local. Deploy e publicação continuam fora deste protótipo.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Modelo e escritores frontend | `src/app/types.ts`, `src/services/firebaseStoreProductService.ts` | Serviço de upload usa path imutável `store/products/store_product_{productId}_asset-{assetId}.webp`; `uploadPhoto` e alterações de capa chamam `commitStoreProductGallery` com `expectedGalleryRevision` e `operationId`. Normalização, editor e retry estão implementados. |
| Formulário de produto | `src/app/components/store/StoreProductDialog.tsx` | Substituir a entrada única por gerenciador de até seis fotos; progresso, reordenação acessível, remoção, retry e proteção contra fechamento/troca de item em voo. |
| Storage | `src/services/firebaseStorageService.ts`, `storage.rules` | Upload client-side cria objeto imutável em path canônico; metadata associa uid/productId/assetId. `update/delete` diretos em `store/products` são negados; somente worker Admin apaga path após tombstone. Não há staging privado nem sweep de órfãos sem commit. |
| Regras de documento | `firestore.rules`, testes do Emulator | Bloquear alterações diretas de `images`, `galleryRevision` e `imageUrl` em documento canônico, bloquear criação canônica e todo delete direto. Campos não relacionados e edição cover-only de legado permanecem compatíveis. A callable valida shape/teto/revision; Rules usam diff constante e não percorrem a lista. |
| Projeção pública | `functions/orders/catalogCore.js` e testes | Projetar até seis `{id,url}` validados e manter `imageUrl` capa. Nunca incluir `storagePath`. Commit grava produto, revisão e `catalogVersion` atomicamente no servidor e suporta retry idempotente. |
| Commit e limpeza | `functions/orders/storeProductGallery.js`, `functions/orders/storeProductGalleryCore.js`, `storeProductGalleryTombstones` | Callable verifica perfil, permissão, revision, idempotency key, paths/metadata e tombstones; grava produto/revisão/settings/operação/tombstones numa transação. Deletes individuais e em lote também passam pelo backend: tombstones e exclusões dos documentos são atômicos, com autorização `storeProducts.delete`; bulk limita-se a 60 produtos e falha sem efeitos acima do teto ou se um alvo não validar. UI não faz fallback para deletes individuais e preserva seleção para retry. Worker agendado apaga exclusivamente paths tombstonados; uploads sem commit ficam órfãos sem sweep nesta fase. |
| Writer de checkout | `functions/orders/publicCatalogOrderCore.js` | Preservar snapshot de uma única capa lida do Firestore, sem aceitar URL do navegador. Só mudar se o spike provar dependência atual do shape novo. |
| Card e preview | `src/app/pages/PublicCatalog.tsx`, `src/app/components/catalog/CatalogProductPreviewModal.tsx` | No protótipo, o card mantém a capa e indica quantas fotos existem; a prévia tem carrossel manual. A eventual navegação no card fica para uma etapa posterior. Respeitar rota, Escape, histórico, compartilhamento, `--store-primary` e personalização existente. |
| Sacola e outros leitores | `src/app/components/catalog/CatalogCartDrawer.tsx`, resumo de pedido, SEO/OG em `cloudflare/frontend-worker/src/index.js` | Continuar usando `imageUrl`; auditar qualquer leitor que renderize ou compartilhe imagem. Não aumentar o payload de `catalogOrders`. |
| Importação/ações em lote | `src/app/components/store/BulkStoreProductsDialog.tsx`, `src/app/components/store/ImportFromAtelierDialog.tsx`, `scripts/migrate-products-dev-to-prod.mjs` | Criar singleton/capa no bulk e import interno; script de migração preserva shape/revisão, converte URLs somente para domínios conhecidos com destino HTTPS, interrompe HTTP desconhecido e aborta se qualquer path copiado estiver tombstonado. |
| MCP e IA | `functions/ai/catalogTools.js`, `functions/ai/repositories.js`, `functions/mcp/openapi.js`, testes MCP e enrichment | MCP create/update sincroniza capa/galeria/revision pelo helper de domínio, sem oferecer URLs de galeria nem paths. Copiloto continua enriquecendo uma capa e sem novo contrato. |

## Contratos, dados e compatibilidade

- Contrato público `getPublicCatalogProducts`: acrescenta `images` como no máximo seis objetos `{id,url}` públicos saneados; mantém `imageUrl`. A projeção não expõe revisão, dono, `storagePath` ou metadata.
- Contrato de checkout: continua recebendo IDs/quantidades, recalculando preço/status no backend e persistindo `items[].imageUrl` como a capa oficial. Não muda `catalogOrders` nem conversão para pedido interno.
- Contrato MCP existente: preserva schema de `imageUrl`, scopes e chave de idempotência. Callers de update sem `imageUrl` não alteram a galeria; HTTP retorna `invalid-argument` sem mutação. Update válido com `imageUrl` sincroniza capa mantendo fotos secundárias.
- Legado: leitura sem `images` produz gallery de uma imagem ou nenhuma. Sem backfill em massa. Primeira mutação grava o estado normalizado e revisado. Dados antigos malformados não entram no carrossel.
- Reversão: voltar os consumidores para `imageUrl` mantém a capa. Os novos campos podem permanecer sem efeito. A remoção de Storage não deve ocorrer em lote na reversão; não se apagam objetos referenciados por documento legado.

## Segurança e integridade

- Rules de `storeProducts` aplicam permissões globais `storeProducts`/`store`; não isolam escrita pelo proprietário do produto. Firestore bloqueia escrita direta de galeria e exclusão de produto. Storage em `store/products` continua legível publicamente; create exige usuário ativo, permissão de loja, path/metadata coerentes e WebP abaixo de 5 MiB. Update/delete diretos desse prefixo são negados; o Admin worker apaga somente tombstones.
- Para criar foto: preservar validação de conteúdo de arquivo, otimização e tamanho estritamente menor que 5 MiB (5.242.880 bytes) por objeto; extensão/MIME do nome não é a fonte suficiente. URL ativa somente HTTPS. Até seis fotos referenciadas, sem teto agregado de bytes de armazenamento proposto.
- Nunca aceitar path para exclusão da chamada do cliente. Upload cria um path imutável com assetId randômico; callable valida nome, metadata, productId e existência do objeto. A transação autenticada calcula delta e grava tombstone permanente para path removido. Todo commit/Admin writer verifica tombstone e Rules bloqueiam alterações diretas dos campos de galeria. Não há sweep de objeto sem commit: uploads órfãos permanecem até uma futura política de quota/limpeza segura.
- Firestore e Storage não são uma transação. Testar races update/delete, retry idempotente, falha parcial e leitura antiga. Upload pendente, fechamento/troca de modal e exclusão do produto durante upload têm resultado definido. Bulk delete transacional de produtos é permitido até o teto de 60; limpeza em massa de objetos órfãos ou legados fica fora desta etapa.
- `galleryRevision`: callable exige revisão esperada exata, incrementa uma vez na mesma transação da lista, versão pública, chave/hash idempotente e tombstones. Replay idempotente retorna resultado anterior sem incremento. Escritores Admin SDK MCP/funções usam helper; script operacional preserva revisão/shape, reescreve URLs e recusa paths tombstonados.
- Limites: callable valida lista de zero a seis, IDs/URLs únicos, HTTPS, alias, revisão e Storage metadata. Rules não varrem arrays; cobrir caminho de 0/1/6 fotos no Emulator e observar logs CEL/AST no request completo.

## UX e documentação

- O formulário aproveita `Dialog`, `Button`, `Input` e padrões compartilhados; tokens semânticos e atual identidade boutique, sem hex novo. Alvos de pelo menos 44 px em mobile, foco visível, estados de upload/erro/salvamento, safe areas e sem overflow em 360 px.
- Protótipo: card com capa e contador; carrossel manual na prévia, sem autoplay. Swipe horizontal não bloqueia scroll vertical. Controles têm pelo menos 44 px no mobile e funcionam sem hover; não sobrepõem fechar/compartilhar/WhatsApp. Controles no card ficam para fase posterior.
- Ao implementar, revisar `docs/FUNCIONALIDADES.md`, `specs/features/public-store-checkout/spec.md`, `specs/features/README.md`, `docs/MODELAGEM_AMEACAS_SEGURANCA.md` e guias de Rules/Storage/auditoria pré-release conforme caminhos/coleções realmente alterados. A nova coleção de fila/tombstone, se necessária, exige atualizar auditoria e docs antes de criar.
- Copiloto: nenhuma nova ferramenta/lista; mantém foto/capa única para enriquecimento e revisão humana. Validar chamadas e não enviar caminhos internos.
- MCP: os writers atuais podem atualizar capa. Especificação OpenAPI e testes devem permanecer coerentes se o handler for ajustado para sincronizar `images` e revision. Sem tool de gestão da galeria nesta entrega.
- Preservar diferenças entre a leitura pública (projeção allowlist), serviço interno de gestão, MCP e Copiloto. Não permitir que o contrato de checkout ou os consumidores de pedido recebam URLs de galeria não verificadas.

## Validação e riscos

- **Backend T4/T5 implementado e validado:** testes próprios no Emulator cobrem Rules diretas, shape, matriz de permissões, revisão, idempotência, concorrência, exclusão transacional, tombstone e worker. A medição CEL (362/1.000), o fail-first das Rules e da migração, e o harness de preflight (3 testes) estão registrados em `tasks.md` e `spike.md`. A revisão independente final liberou os gates após as correções.
- **Antes do rollout:** qualquer etapa futura de publicação deve revalidar a versão candidata. A política v1 aceita explicitamente o risco de órfãos sem teto agregado; não publicar infraestrutura nesta etapa.
- **Validação final:** repetir typecheck, testes focados e Playwright após qualquer correção da re-review; manter registro do limite de viewport emulada sem iPhone físico. Rules Emulator, unitários e evidências de fail-first já estão registrados em `tasks.md`.
- **Riscos:** usuário/editor pode não ser dono do objeto Storage referenciado; endpoints MCP com Admin SDK ignoram Rules; cache público pode ocultar alteração; lista inválida ou grande pode ampliar superfície de abuso/CEL; upload e Firestore podem divergir em falha; URL legacy externa pode ter política diferente do CDN; swipe pode conflitar com scroll e modal/histórico.
- **Evidência no spike atual:** Rules/lifecycle têm 28 testes focados passando; os 8 arquivos unitários focados anteriores têm 76 passando; o harness de migração e preservação de rascunho têm 4 testes aprovados; os testes focados da galeria têm 34 aprovações, o typecheck e lint passaram, e o full integration anterior tem 458 aprovados/6 ignorados. A validação de viewport mobile não equivale a teste em iPhone físico.

## Reversão

Reverter primeiro a UI/projeção para `imageUrl` e deixar `images`/`galleryRevision` persistidos, sem migração destrutiva. Manter os objetos Storage. Só remover campos em migração futura se leitores, writers e pedidos antigos tiverem sido inventariados; não limpar fotos em lote durante rollback.
