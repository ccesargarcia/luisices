# Tarefas — firestore-rules-reengineering

## Etapa 0 — Preparar uma base segura

- [x] Identificar como o perfil de funcionário vincula o tenant: `createdBy` ou `invitedBy`; funcionários sem vínculo ficam restritos ao próprio escopo.
- [x] Preservar arquivos locais do usuário e criar branch de trabalho a partir do SHA atual de `origin/develop` (`f87949d`).
- [x] Fast-forward da referência local `develop` para `origin/develop` (`f87949d81152216e8ea6866245f911b234657aa1`) sem checkout, reset, stash ou alteração dos arquivos locais.
- [x] Mapear escritores/leitores de `catalogOrders`, `salesLedger`, resumos, contadores e anexos; registrar que os callsites de anexos normais usam pedido existente e `email_draft` é separado.
- [x] Mapear lacunas para as próximas etapas: updates diretos amplos em `catalogOrders`, exceção Storage para funcionário e pedido inexistente, ausência de comparação explícita caminho/pedido, catch-all de `/users/{uid}/...`.
- [x] Confirmar que testes de segurança desta etapa usam Firestore Emulator e projeto `demo-luisices-review`, sem URL ou base remota.
- [x] Executar no Emulator a suíte de isolamento de tenant: `security-tenant-scope.test.ts` — 4/4 testes aprovados.
- [x] Executar no Emulator a suíte de anexos: `storage-attachments-security.test.ts` — 6/6 testes aprovados.
- [x] Confirmar que os testes de Storage e Firestore encerraram com código 0; as mensagens `PERMISSION_DENIED` esperadas nos testes negativos não indicaram falha da suíte.
- [x] Revisar impacto nas integrações: nenhuma mudança em contratos do Copiloto/Gemini ou MCP/ChatGPT; esta etapa inventaria regras e fluxos já existentes.

## Etapa 1 — Isolamento de tenant e `userId`

- [x] Restringir funcionário ao tenant `createdBy`/`invitedBy` em clientes, produtos, orçamentos e galeria.
- [x] Tornar `userId` imutável nos documentos existentes cobertos.
- [x] Cobrir acesso autorizado, cruzamento de tenant, perfil sem vínculo, consultas e tentativa de remover `userId` em `tests/integration/security-tenant-scope.test.ts`.
- [x] Merge em `develop` e validação manual em Dev/Beta confirmada pelo usuário; Produção não envolvida.

## Etapa 2 — anexos vinculados ao pedido/tenant — ajuste de interface em validação

- [x] Confirmar que `NewOrderDialog`, `OrderDetailsDialog` e `QuoteDetailsDialog` enviam o arquivo depois da criação/conversão do pedido; `email_draft` é um fluxo separado.
- [x] Definir política: novo upload exige pedido existente e usa `orders/{order.userId}`; uploads prévios de pedido inexistente são negados.
- [x] Preservar acesso aos anexos legados via autorização do pedido, pois o caminho antigo usa UID do remetente. `email_draft` não foi alterado.
- [x] Atualizar `firebaseStorageService` e callsites para gravar novos anexos/thumbnails no prefixo do proprietário do pedido.
- [x] Vincular itens de galeria gerados por anexos ao `userId` proprietário; listar itens do funcionário e do tenant autorizado; validar acesso à mídia por vínculo de tenant em Functions e Workers Dev/Beta.
- [x] Cobrir proprietário, funcionário atribuído, prefixo de outro tenant, pedido inexistente, leitura legada e funcionário não atribuído.
- [x] Validar `storage-attachments-security.test.ts` no Emulator — 9/9; unitários relevantes — 28/28; `npm run typecheck` passou.
- [x] Revisar a rota de leitura: o app persiste URLs `cdn...` com token Firebase e o Worker encaminha esse token ao bucket; essas URLs são bearer e ignoram a autorização de sessão das Storage Rules.
- [x] Decisão do usuário: manter URL da CDN e migrar os links para o prefixo do proprietário; registrar que tokens de download mantêm semântica bearer e não fornecem leitura autenticada.
- [x] Criar migração idempotente, read-only por padrão, que copia anexos e thumbnails, atualiza `orders.attachments` e `gallery.imageUrl`, preserva origens e é limitada a Dev/Emulator; validar no Emulator.
- [x] Executar primeiro dry-run remoto em Dev: 988 pedidos lidos, zero objetos planejados e zero ausências/conflitos/erros; nenhuma gravação ocorreu.
- [x] Executar dry-run atualizado em Dev: 988 pedidos, 5 referências reconhecidas, 5 no prefixo do proprietário, zero fora do escopo/divergentes, zero objetos planejados e zero ausências/conflitos/erros. Nenhuma gravação ocorreu; não é necessária cópia para essas referências.
- [x] Auditar a galeria separadamente em Dev, em modo read-only: 21 itens, 2 referências a anexos de pedido já no prefixo do proprietário, 19 mídias fora do escopo, zero divergências ou referências sem pedido/dono.
- [x] Decidir não executar apply em Dev: as 7 referências de anexos de pedido encontradas já usam o prefixo proprietário; não há objetos ou links para migrar. Origem/destino não foram alterados.
- [x] Confirmar integração do PR #325 em `develop`, CI e deploys de frontend, regras e Workers em Dev.
- [ ] Confirmar no CI a regressão red-team atualizada: as Rules de Storage delegam às permissões do helper `canAccessOrderAttachment` e ao vínculo do pedido.
- [x] Validar o ajuste local com typecheck, build, 12 testes unitários focados e 14 testes no Emulator de Firestore/Storage com projeto `demo-luisices-review`.

- [x] Reproduzir em Dev o envio de anexo de um pedido de teste com funcionário atribuído de outro ateliê. O anexo persistiu e a criação do item na Galeria retornou `permission-denied`.
- [ ] Publicar o ajuste do frontend em Dev/Beta e validar em Dev: envio em pedido de outro ateliê salva apenas o anexo e não mostra aviso de vinculação. Em pedido do mesmo ateliê com permissão de criação, o vínculo automático continua funcionando.

## Etapas 3–6 — pendentes

- [ ] **Etapa 3:** restringir campos/status de `catalogOrders`; preservar conversão revalidada/idempotente; Emulator e Dev.
- [ ] **Etapa 4:** fechar mapa financeiro e revisar o follow-up CEL local de `salesLedger`; Emulator, typecheck e Dev.
- [ ] **Etapa 5:** substituir `/users/{uid}/{document=**}` após inventário dos consumidores; Emulator e Dev.
- [ ] **Etapa 6:** definir matriz de pricing settings e arquivos; Emulator e Dev.

## Acompanhamento local separado da Etapa 4

- [x] Reproduzir que a negação pode atingir 1.000 avaliações CEL e não provar RBAC.
- [x] Otimizar fallback de funcionário em criação/backfill e update do ledger e adicionar teste red-team.
- [x] Validar localmente: pedidos 76/76, auditoria 11/11 em execuções separadas no Emulator, unitários de segurança 12/12, typecheck e diff check.
- [ ] Revisão independente/CI e decisão de publicação em Dev quando a sequência do plano chegar à Etapa 4.
- [ ] Não publicar em Produção.
