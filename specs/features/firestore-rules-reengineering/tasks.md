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

## Etapa 2 — anexos vinculados ao pedido/tenant — concluída em 09/12/2026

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
- [x] Confirmar no CI do PR #328 a regressão red-team atualizada: as Rules de Storage delegam às permissões do helper `canAccessOrderAttachment` e ao vínculo do pedido.
- [x] Validar o ajuste local com typecheck, build, 12 testes unitários focados e 14 testes no Emulator de Firestore/Storage com projeto `demo-luisices-review`.

- [x] Reproduzir em Dev o envio de anexo de um pedido de teste com funcionário atribuído de outro ateliê. O anexo persistiu e a criação do item na Galeria retornou `permission-denied`.
- [x] Publicar o ajuste do frontend em Dev e Beta (PR #328, commit `de9f31e3`).
- [x] Validar em Dev o pedido atribuído do mesmo ateliê. A consulta confirmou a mesma imagem em Anexos e na Galeria do proprietário.
- [x] Confirmar com o usuário o envio em Dev em pedido atribuído de outro ateliê. O teste após a publicação ocorreu sem aviso de falha da Galeria.

## Etapa 3 — restringir `catalogOrders` — concluída em 09/12/2026

- [x] Limitar gravações do cliente a status operacionais (`received`, `in_contact`, `cancelled`) e `updatedAt == request.time`; usar `serverTimestamp()`.
- [x] Impedir alteração cliente de preço, campos adicionais, status `converted` e `convertedOrderId`; bloquear reabertura de pedido convertido/vinculado.
- [x] Separar a autorização de exclusão e esconder a ação de UI sem papel; manter acesso de admin, gestor `store` e `storeProducts.delete`.
- [x] Preservar conversão pelo backend/Admin SDK, que revalida preço legado e idempotência.
- [x] Adicionar regressões no Emulator para status legítimo, adulteração, reabertura, exclusão por papel e replay após conversão.
- [x] Revisar impacto: Copiloto e MCP não têm mudança de contrato; suas conversões usam backend autoritativo.
- [x] Validação local: `npm run typecheck`, suites unitárias de segurança/permissões 22/22 e `firebase-regressions.test.ts` no Emulator 45/45 passaram.
- [x] Conferir logs CEL: esta execução registrou estouros existentes em `salesLedger` (`firestore.rules` linha 837), já pertencentes à pendência da Etapa 4; nenhum dos testes de `catalogOrders` apresentou erro de avaliação.
- [x] CI da PR passou. O primeiro review do Codex encontrou controle de status ativo após conversão e estado otimista aplicado mesmo quando a escrita falha; os controles foram atualizados para pedidos convertidos/vinculados e o estado local agora só muda após sucesso.
- [x] Segundo review do Codex no commit `fc6f120` concluiu sem achados; o comentário anterior foi resolvido após a correção.
- [x] PR #329 integrado por squash em `develop` no commit `716ca6c1`; checks Lint/Unit/Build, CodeQL e Semgrep passaram.
- [x] Publicação Dev confirmada no mesmo SHA: Rules/Firebase, frontend Vercel Dev e Worker preview concluídos com sucesso; Produção não acionada.
- [x] Validação manual em Dev confirmada pelo usuário em 09/12/2026: teste aprovado e conversão do pedido de teste concluída sem erro.
- [x] Registrar a evidência da validação manual e concluir a Etapa 3; Produção não foi envolvida.

## Etapa 4 — ledger e resumos financeiros — concluída em 09/12/2026

- [x] Reproduzir limite CEL em `orders` e `salesLedger`; confirmar que 76/76 assertions podem passar por `assertFails` apesar do erro de avaliação.
- [x] Isolar os writes: update de preço em `orders`, update financeiro em `salesLedger` e create de ledger falso também estouram individualmente; a causa não é apenas o custo acumulado da transação.
- [x] Ler a documentação oficial de limites: o teto de 1.000 expressões é por requisição; limites de acesso a documentos têm teto por operação e por requisição multiwrite.
- [x] Remover do update do `salesLedger` a comparação de espelho que ficou redundante após negar todas as alterações financeiras diretas; 4 testes focados passaram, mas o overflow dos writes inválidos permanece.
- [x] Delegar a autoria/análise de `firestore.rules` à skill `firestore-rules-author` e avaliar o resultado com a lista `firebase-security-rules-auditor` oficial; achados são limitados aos caminhos desta etapa.
- [x] Reproduzir em Emulator que proprietário pode mudar `orders.assignedTo` diretamente e forjar `salesLedger.assignedTo` em create/update; funcionário não atribuído lê ledger adulterado. Adicionar testes de regressão em `orders-backend-validation.test.ts`; os dois novos cenários permanecem falhando até a correção das Rules.
- [x] Completar o bisection dos writes isolados. Identificou-se custo excessivo em membership/map dinâmicos e em helpers genéricos/`diff().affectedKeys()` no caminho complexo; comparações financeiras inline removem o estouro nos casos reproduzidos.
- [x] Inventariar e definir a fronteira dos writers: status, atualização operacional suportada, workflow de produção, archive/unarchive e backfill passam por Functions; assignment continua em transação cliente apenas para admin, pareado e validado pelas Rules. Leituras permanecem no cliente.
- [x] Reduzir Rules para negar alteração financeira direta, impedir assignment por proprietário/funcionário e exigir que o ledger espelhe pedido nas operações clientes permitidas. `get` valida o pedido vinculado; `list` usa `assignedTo` denormalizado para preservar a query de funcionário.
- [x] Cobrir owner/admin, funcionários atribuídos e não atribuídos, permissão ausente, outro tenant, update operacional, adulteração direta, create falso, Functions, ledger legado, backfill, soft delete/retry, campos extras e dados inválidos nos testes focados.
- [x] Validar que o Emulator não registrou `maximum of 1000 expressions`, independentemente de `assertFails`; a suíte combinada passou 169/169.
- [x] Primeira rodada após a correção: Emulator 169/169, unitários 2.083/2.083, typecheck/build/lint e `git diff --check`; nenhum `maximum of 1000 expressions`. A PR #331 teve todos os checks de CI aprovados.
- [x] Executar dry-run do reconciliador em `luisices-dev`; examinou 973 ledgers e encontrou zero órfãos, divergências de owner/identidade ou assignments inconsistentes. Nenhuma gravação necessária ou executada.
- [x] Confirmar fronteira de consulta de funcionário contra dados existentes: o espelho `assignedTo` está consistente nos 973 registros do projeto Dev.
- [x] Abrir PR #331 e solicitar review do Codex; o primeiro review identificou dois achados P2 sobre estado final do pagamento no archive e corrida de assignment no reconciliador.
- [x] Corrigir os dois achados e adicionar regressões para pagamento final e releitura transacional de pedido/ledger.
- [x] Revalidar correções do review do Codex, aguardar CI/review e integrar PR #331 em `develop` no commit `43c6d717`.
- [x] Validar manualmente em Dev; o usuário confirmou que todos os fluxos testados funcionaram. Produção permanece fora do plano.
- [x] Encaminhar para Functions as escritas complexas que ultrapassavam o limite; a alternativa de trocar o banco não é necessária para esta correção. Considerar PostgreSQL/Data Connect/Supabase somente mediante requisito de domínio que justifique uma migração arquitetural separada.

## Etapa 5 — substituir a regra genérica de `/users/{uid}/...` — concluída em 09/12/2026

- [x] Inventariar consumidores cliente e separar usos de Firestore de caminhos Storage: `settings/profile`, `metadata/quoteCounters` e `metadata/counters` são os três caminhos Firestore encontrados.
- [x] Confirmar que o contador de pedidos no cliente é fallback de testes; produção cria pedidos e incrementa contadores por Functions/Admin SDK. O incremento cliente de orçamentos permanece em uso.
- [x] Adicionar regras específicas: preferências do usuário sem exclusão; leitura/criação inicial e incremento unitário para cada contador; sem autorização a documentos/subcoleções desconhecidos.
- [x] Adicionar regressões positivas e negativas para preferências, transação de criação de orçamentos, incrementos, mutações indevidas, UID cruzado e caminhos não inventariados.
- [x] Executar regressões da Etapa 5 no Emulator: `firebase-regressions.test.ts -t 'Escopo explícito'` — 4/4 aprovadas. Nenhum `maximum of 1000 expressions` no log.
- [x] Rodar `npm run typecheck` e suites unitárias obrigatórias (`security-attack-simulations` e `security-audit-fixes-verification`) — typecheck passou e 12/12 testes passaram. `git diff --check` passou.
- [x] Executar a suíte de integração completa: 337 passaram e 12 falharam em quatro arquivos de Storage (`email-permissions`, `firebase-regressions`, `security-audit-rules-regressions`, `storage-attachments-security`). Os erros apontam para `storage.rules:7` ao consultar `userProfiles` no Storage Emulator; não houve alteração em `storage.rules` nesta etapa. O mesmo padrão já havia sido registrado em execução anterior de Storage. Nenhum estouro `maximum of 1000 expressions` foi encontrado; regressões específicas da Etapa 5 passaram.
- [x] Impacto registrado: Copiloto/MCP continuam usando Functions/Admin SDK; contratos não mudaram. Uploads em caminhos `users/...` do Storage não são afetados pelas regras Firestore.
- [x] PR #332 integrada após review do Codex sem achados e checks aprovados; deploy Firestore/Storage Rules em Dev concluiu com sucesso.
- [x] Validação manual em Dev confirmada pelo usuário em 09/12/2026. Produção não foi envolvida.

## Etapa 6 — `pricingSettings` e arquivos — concluída

- [x] Registrar decisão do usuário: somente proprietário do documento e admins acessam `pricingSettings`; funcionário não lê nem grava, mesmo com `pricing.view`/`pricing.edit`.
- [x] Inventariar leitores/escritores de `pricingSettings`: `firebasePricingService.getStudioSettings/saveStudioSettings`, tela `Pricing` e `StudioSettingsTab`. Não há caller cliente de exclusão.
- [x] Inventariar prefixos Storage: imagens pessoais, products, customers, gallery, store/catalog, anexos, email_draft e public; identificar criação, substituição, exclusão e leitura pública versus autenticada.
- [x] Detectar ausência de vínculo de tenant em Storage gallery e incompatibilidade que bloqueia fotos de produtos/clientes de funcionários vinculados ao dono do recurso.
- [x] Implementar Rules para `pricingSettings` somente owner/admin; create/update validam o UID embutido e delete/list permanecem negados.
- [x] Restringir a aba de custos privados no Pricing para owner/admin, passar o `targetUid` tanto para leitura quanto salvamento e manter defaults locais para funcionário.
- [x] Cobrir o acesso Admin SDK de estimativas IA/MCP: funcionário não lê configuração privada em chamadas de ferramenta nem no recálculo transacional de receita; sem alteração de schemas/contratos.
- [x] Separar create/update/delete em Storage e vincular ações de funcionário para produtos, clientes e galeria ao UID do tenant via `createdBy`/`invitedBy`.
- [x] Regressão Firestore `pricingSettings` passou 1/1 no Emulator. Suíte completa remota de regras: 354 passaram, 6 foram ignorados; `storage-attachments-security.test.ts` passou 13/13 e os seis testes RTDB de presença passaram. Não houve `maximum of 1000 expressions`.
- [x] Confirmado no Storage Emulator que `edit` permite atualizar metadados, enquanto upload de conteúdo para objeto existente permanece negado, conforme a política estabelecida em testes anteriores. Manteve-se essa fronteira; a criação de novo arquivo exige `create`. A precedência `createdBy`/fallback `invitedBy` segue o Firestore e a regressão de tenant do convidante passou.
- [x] Review do Codex encontrou risco de salvar configurações do parceiro anterior ao trocar filtro durante o carregamento. O formulário agora é chaveado por UID, ignora respostas obsoletas e só habilita salvamento depois da leitura do alvo; review final do commit `fe40be4d` não encontrou achados maiores.
- [x] Validação de implementação: `npm run typecheck`, `npm run build`, lint de Functions, suites unitárias obrigatórias 12/12 e suites IA/MCP 228/228 passaram. Nenhum `maximum of 1000 expressions` foi encontrado.
- [x] Validar Rules e Storage no Emulator e conferir logs CEL: suíte remota 354 aprovados/6 ignorados, Storage 13/13, RTDB Presence 6/6; nenhum `maximum of 1000 expressions`.
- [x] Rodar typecheck, build e `git diff --check` após corrigir o feedback do Codex. Suites unitárias obrigatórias e IA/MCP passaram antes do último ajuste da UI.
- [x] PR #333 aberta para `develop`; PR Fast Checks, CodeQL, Semgrep, Rules Emulator, RTDB Presence e E2E passaram; review do Codex sem achados maiores.
- [x] Integrar PR #333 (`fcd7d2aa`) e acompanhar o deploy de Functions, Firestore e Storage Rules em Dev; concluído em 09/12/2026. Produção não foi envolvida.
- [x] Validação manual confirmada pelo usuário em 10/12/2026: os subpassos executados funcionaram. O subpasso 3 da validação de arquivos (tentar upload no tenant de outro ateliê) foi pulado. A negação cross-tenant passou nos testes automatizados do Emulator, mas não foi confirmada pela interface.
