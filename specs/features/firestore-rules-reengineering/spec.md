# Reengenharia incremental das regras do Firestore e Storage

- **ID:** `firestore-rules-reengineering`
- **Status geral:** Etapas 0, 1, 2 e 3 concluídas. A Etapa 2 foi integrada em `develop` nos PRs #325 e #328; a Etapa 3 foi integrada pelo PR #329 (`716ca6c1`), revisada pelo Codex sem achados no commit `fc6f120`, publicada em Dev e validada pelo usuário em 09/12/2026. A etapa 4 tem correção local validada em Emulator: escritores de ledger migrados para Functions, Rules simplificadas, assignment protegido e consulta de funcionários compatível. A última suíte integrada executada passou 169/169 e o log não registrou `maximum of 1000 expressions`. Ainda falta repetir validação depois dos ajustes recentes, completar dry-run de reconciliação em Dev, CI e review do Codex; não abrir PR nem publicar antes dessas etapas. Produção permanece fora do plano.
- **Ambiente:** alterações e ataques iniciais usam somente Firebase Emulator com projeto `demo-*`. As validações manuais das etapas seguintes serão em Dev com contas e dados de teste. Não fazer deploy em Produção durante este plano.
- **Base local observada em 08/12/2026:** branch local `develop` avançada por fast-forward, sem checkout ou alteração de arquivos de trabalho, para o mesmo SHA de `origin/develop`: `f87949d81152216e8ea6866245f911b234657aa1`. A branch ativa `fix/firestore-rules-cel-budget` também permanece nesse SHA com mudanças locais não commitadas. Arquivos não rastreados do usuário foram preservados.
- **Referências:** `firestore.rules`, `storage.rules`, `tests/integration/security-tenant-scope.test.ts`, `tests/integration/security-audit-rules-regressions.test.ts`, `tests/integration/orders-backend-validation.test.ts`, `docs/MODELAGEM_AMEACAS_SEGURANCA.md`, `docs/SEGURANCA_LIMITE_CEL_PEDIDOS.md` e [integridade do ledger e agregados](../security-financial-write-authorization/spec.md).

## Objetivo

Reduzir os riscos de autorização e isolamento multi-tenant nas regras de Firestore e Storage sem quebrar operações legítimas. Cada etapa precisa de um teste sintético que demonstre a negação indevida antes da correção, regressões para os caminhos autorizados depois dela, validação estática e teste manual em Dev antes de avançar. Produção fica fora do plano.

## Posição atual no plano

| Etapa | Estado | Evidência e pendência principal |
| --- | --- | --- |
| 0 — Preparar base segura | **Concluída** | `develop` local sincronizada por fast-forward ao `origin/develop`, preservando a branch de trabalho e os arquivos locais. Inventário de escritores, regras e testes abaixo. Os callsites de upload de anexo auditados enviam após o pedido existir; `email_draft` é um fluxo separado. |
| 1 — Isolamento de tenant e `userId` | **Implementada e validada em Dev** | A mudança `e8ba731d` está em `origin/develop`. `security-tenant-scope.test.ts` cobre funcionário vinculado e não vinculado, outro tenant, consulta limitada e imutabilidade de `userId` em clientes, orçamentos, produtos e galeria. O usuário confirmou o teste em tela em Dev/Beta. |
| 2 — Anexos vinculados ao pedido e tenant | **Concluída** | O dry-run Dev analisou 988 pedidos e encontrou 5 referências; todas reconhecidas e no prefixo do proprietário. A auditoria independente percorreu 21 itens da galeria: 2 referências a anexos de pedido, ambas no prefixo correto, e 19 mídias de outros caminhos. Não houve divergências nem gravações; nenhuma cópia é necessária para os registros encontrados. Testes Emulator e unitários passaram. Regras e frontend foram publicados em Dev. O PR #328 foi publicado em Dev e Beta no commit `de9f31e3`; os dois cenários de vinculação foram confirmados em Dev. URLs com token continuam bearer e isso foi aceito explicitamente como risco residual. |
| 3 — Restringir `catalogOrders` | **Concluída** | PR #329 foi integrado após review do Codex sem achados e todos os checks passarem. Regras/Firebase, frontend Vercel Dev e Worker preview foram publicados com sucesso no SHA `716ca6c1`. O usuário confirmou em 09/12/2026 que o teste em Dev foi bem-sucedido e que conseguiu converter o pedido sem erro. |
| 4 — Ledger e resumos financeiros | **Correção local validada; aguardando PR e validação manual em Dev** | O patch usa comparações inline para rejeitar escritas financeiras diretas sem estourar CEL; migra status, workflow de produção, alterações cobertas por `updateComplexOrder` e backfill para Admin SDK; restringe assignment a admin e garante o espelho pedido/ledger. Rules separa `get` de `list`: leituras pontuais resolvem o pedido vinculado; queries de funcionários confiam no campo denormalizado. Após os últimos ajustes: 169/169 testes integrados, 2.083/2.083 unitários, lint, build, typecheck e `git diff --check` passaram; não houve logs de limite CEL. Dry-run em `luisices-dev` examinou 973 ledgers e encontrou zero divergências; nenhum dado foi alterado. Falta review/CI da PR e validação manual; nenhuma mudança foi publicada. |
| 5 — Substituir regra genérica `/users/{uid}/...` | **Pendente** | Inventariar consumidores e criar regras específicas antes de restringir a regra catch-all. |
| 6 — Permissões de `pricingSettings` e arquivos | **Pendente** | Decidir matriz de permissões de proprietário/admin e diferenças entre leitura, criação, substituição e exclusão. |

**Próxima ação do plano:** abrir a PR com este diff e aguardar review do Codex/CI; o dry-run Dev já confirmou zero divergências nos 973 registros, então não houve reparos. Após aprovação e merge, validar manualmente os fluxos em Dev. Produção fica fora do plano. Separar o fonte de regras não aumenta o orçamento CEL. URLs com token seguem bearer e `email_draft` é separado.

## Inventário concluído na Etapa 0

| Dados/caminho | Leitores e escritores identificados | Regra atual / observação para a etapa correspondente |
| --- | --- | --- |
| `catalogOrders/{id}` | A criação pública passa por `src/services/firebaseCatalogOrderService.ts` → `/api/public-catalog-order` com fallback callable `submitPublicCatalogOrder` → `functions/orders/publicCatalogOrderCore.js`, que grava por transação/Admin SDK. O painel lê e atualiza status/exclui via `getCatalogOrders`, `updateCatalogOrderStatus` e `deleteCatalogOrder` no serviço do frontend. Conversão também está em `functions/orders/index.js` e `functions/ai/catalogTools.js`, que na transação criam `orders`, `salesLedger` e contador e atualizam o vínculo do catálogo. | Baseline: regras permitiam qualquer update/delete a admin ou perfil ativo com `store`. A alteração em andamento limita update de cliente a status operacional e timestamp de servidor; `converted` e `convertedOrderId` ficam sob escrita backend. Exclusão tem predicado próprio para admin, gestor `store` ou perfil com `storeProducts.delete`. Conversões server-side usam Admin SDK, revalidam pedidos legados e protegem duplicidade. |
| `salesLedger/{id}` | Criado/atualizado junto de pedido e pagamento por `functions/orders/index.js`, `functions/orders/softDeleteOrderCore.js`, `functions/ai/tools.js`, `functions/ai/catalogTools.js` e `functions/alexa/orderService.js`. Há operações diretas do cliente em `src/services/firebaseOrderService.ts`; manutenção/backfill e descarte passam por `src/services/firebaseLedgerService.ts`. | Rules em `firestore.rules` validam permissão, campos e espelho financeiro; a exclusão física é admin-only. A PR #323 cobre parte da proteção e soft delete. O follow-up de custo CEL está somente na branch local e permanece para revisão quando a sequência chegar à Etapa 4. |
| `salesMonthlySummaries/{id}` | `src/services/firebaseMonthlyRollupService.ts` lê, salva um resumo com `setDoc` e sincroniza meses fechados com `writeBatch`. | Em `firestore.rules`, leitura usa escopo de pedidos/admin; escrita de resumo é admin-only. A validação deve considerar o serviço cliente existente e confirmar a operação legítima com perfil administrador antes de restringir mais. |
| `users/{uid}/metadata/counters` e `quoteCounters` | Contador de pedidos é atualizado por `src/services/firebaseOrderService.ts`, `functions/orders/index.js`, `functions/ai/catalogTools.js`, `functions/ai/tools.js` e `functions/alexa/orderService.js`. Contador de orçamentos é atualizado por `src/services/firebaseQuoteService.ts`, `functions/ai/tools.js` e `functions/ai/repositories.js`. | A regra genérica `/users/{userId}/{document=**}` permite read/write ao próprio usuário sem distinguir documento/campo. Etapa 5 deve adicionar regras específicas e só então retirar/restringir o catch-all. |
| `users/{uid}/orders/{orderId}/{path}` | `src/services/firebaseStorageService.ts` grava anexos e thumbnails; `NewOrderDialog.tsx`, `OrderDetailsDialog.tsx` e `QuoteDetailsDialog.tsx` fazem upload com pedido existente e depois gravam metadata via `firebaseOrderService.addAttachment`. `email_draft` e cópias de e-mail usam fluxos separados. | **Baseline anterior à Etapa 2:** o caminho usava o UID autenticado, e a regra aceitava pedido inexistente para funcionário e não vinculava o prefixo ao proprietário. **Patch local:** novos uploads usam o `userId` proprietário, exigem pedido existente e prefixo correspondente. O SDK valida leitura/edição/exclusão pelo pedido; porém, o app persiste URLs `cdn...` com token Firebase e o Worker encaminha esse token ao bucket, permitindo leitura a quem detenha a URL. O patch não revoga nem substitui esse contrato bearer. `email_draft` fica inalterado. |

### Evidências permanentes já localizadas

- Tenant e `userId`: `tests/integration/security-tenant-scope.test.ts` usa `demo-luisices-review`, perfis e documentos sintéticos para dois tenants, funcionário sem vínculo, leitura/edição e remoção de `userId`.
- `catalogOrders`: `tests/integration/firebase-regressions.test.ts`, `tests/integration/create-order-function.test.ts`, `tests/unit/public-checkout-callable.test.ts` e testes de ferramentas MCP cobrem bloqueio da criação direta, submissão pública, preços e conversão. A allowlist de updates ainda não está coberta como objetivo da Etapa 3.
- Ledger e resumos: `tests/integration/security-audit-rules-regressions.test.ts`, `tests/integration/orders-backend-validation.test.ts` e `tests/integration/create-order-function.test.ts` cobrem tentativas diretas, integridade e criação. O limite CEL observado está documentado em [Segurança de pedidos e limite de expressões](../../../docs/SEGURANCA_LIMITE_CEL_PEDIDOS.md).
- Storage: `tests/integration/storage-attachments-security.test.ts` e `tests/integration/security-audit-rules-regressions.test.ts` cobrem MIME, sobrescrita, permissões e funcionário não atribuído. A nova cobertura da Etapa 2 verifica upload no prefixo do proprietário, bloqueio de caminho cruzado/pedido inexistente e compatibilidade de leitura legada.
- A validação de preparação foi executada localmente no projeto `demo-luisices-review`: `security-tenant-scope.test.ts` passou com 4/4 testes e `storage-attachments-security.test.ts` passou com 6/6 testes. Ambos os comandos terminaram com código 0; os `PERMISSION_DENIED` registrados pelo Emulator correspondem às tentativas negativas esperadas nos testes.
- A Etapa 0 não acessou base nem URL de Dev, Beta ou Produção. A validação inicial da Etapa 2 foi local e sintética. O PR #325 e seus deploys em Dev foram verificados posteriormente.

### Nota sobre o follow-up CEL da Etapa 4

A Etapa 4 já recebeu uma entrega anterior devido a risco financeiro descoberto e integrado antes da formalização deste roteiro. O diagnóstico isolado confirmou que update financeiro em `orders`, update financeiro em `salesLedger` e create forjado de ledger excediam individualmente `maximum of 1000 expressions`; helpers genéricos que repassavam mapas e algumas operações `diff().affectedKeys()` também estouravam nesse contexto. As negações eram confundidas com sucesso pelos `assertFails` antigos.

A correção local evita essas rotas caras: comparação de campos financeiros inline antes da validação detalhada; writes financeiros, status, workflow e backfill via Admin SDK; atribuição cliente admin-only e pareada com o pedido. A regra de `get` confere o pedido vinculado, enquanto `list` usa o espelho `assignedTo` para manter a query do funcionário. Uma tentativa de exigir o pedido vinculado também em `list` foi rejeitada pelo Emulator (`PERMISSION_DENIED` na query real). Por isso, antes da publicação, o novo [reconciliador de assignments](../../../scripts/reconcile-sales-ledger-assignments.mjs) deve auditar ledger órfão, owner divergente e campos `assignedTo` fora do espelho; o modo padrão é dry-run e nenhuma base remota foi consultada nesta tarefa.

O fluxo de status, criação de ledger ausente, atualização de produção/arquivo e backfill foram movidos para Functions/Admin SDK. A função de backfill deriva escopo do perfil, percorre páginas e cria somente ledger ausente. A chamada `sync:ledger` antiga, que fazia merge direto pelo SDK cliente, foi desativada. O audit ainda precisa confirmar writers Admin SDK externos e executar a reconciliação Dev antes de considerar o espelho uma fronteira confiável.

#### Skills oficiais usadas nesta investigação

- `firestore-rules-author` e `firestore-rules-creation` foram lidas diretamente de `firebase/agent-skills`; a skill author direciona a delegação de alterações de `firestore.rules` ao especialista. O especialista recebeu o caso, inspecionou o fluxo e realizou a reprodução isolada.
- `firebase-security-rules-auditor` foi lida do mesmo repositório oficial; a página Deska informada pelo usuário a identifica como Official e aponta para `firebase/agent-skills`. A auditoria nesta tarefa é limitada a `orders`/`salesLedger` e à causa do CEL; não representa certificação do ruleset inteiro.
- A documentação oficial diz que o teto de 1.000 expressões é por requisição; transações também têm limites de acesso a documentos por operação e no conjunto. Como os writes isolados também excedem, otimizar apenas o total da transação não basta.

## Plano detalhado

### Etapa 0 — Preparar uma base segura — concluída em 08/12/2026

- `develop` local avançada por fast-forward para `origin/develop` (`f87949d81152216e8ea6866245f911b234657aa1`), sem checkout da branch ativa, sem reset/stash e sem apagar/sobrescrever arquivos locais.
- Mapear leitores e escritores atuais para `catalogOrders`, `salesLedger`, resumos financeiros, contadores e anexos, cobrindo cliente Firebase, Functions/Admin SDK, integrações e migrações/backfills.
- Criar ou localizar testes permanentes com dados sintéticos; registrar a reprodução atual e a negação esperada depois da correção.
- Confirmar como o perfil de funcionário identifica o tenant autorizado e como funcionam perfis legados sem `createdBy`/`invitedBy`.
- Restringir testes de segurança a projeto `demo-*` e Emulator; não acessar URLs nem credenciais de ambientes remotos durante ataques locais.
- Verificar e registrar o inventário acima, inclusive o catch-all de `users` e a exceção de upload quando o pedido ainda não existe.
- Evidência de fechamento: isolamento de tenant no Firestore Emulator, 4/4; segurança de anexos no Firestore/Storage Emulator, 6/6; ambos no projeto sintético `demo-luisices-review`, sem chamadas remotas.
- Impacto de integração: nenhum contrato, ferramenta ou escopo do Copiloto/Gemini e do MCP/ChatGPT foi alterado; a etapa foi de inventário e preparação de segurança.

### Etapa 1 — Corrigir isolamento de tenant e `userId`

- Limitar leitura e edição de clientes, produtos, orçamentos e galeria ao tenant autorizado.
- Preservar `userId` nos updates quando o documento já tem esse campo.
- Testar funcionário vinculado, não vinculado e de outro tenant; validar também consultas que precisam carregar `userId` para satisfazer as Rules.
- Em Dev, validar telas de clientes, produtos, orçamentos e galeria com contas de teste de dois tenants.

### Etapa 2 — Vincular anexos ao pedido e ao tenant

- Novos anexos usam o `userId` proprietário do pedido no caminho Storage; Rules exigem pedido existente e igualdade entre prefixo e `orders/{orderId}.userId`.
- Os callsites atuais enviam após criar/converter o pedido; `email_draft` é separado. Upload antecipado de anexo de pedido não é permitido.
- Acesso pelo SDK a leitura/edição/exclusão é autorizado pelo pedido, mesmo para caminho legado que reflete o UID do funcionário. Isso não protege URLs tokenizadas já emitidas.
- Para anexos de imagem também vinculados à galeria, o documento `gallery.userId` acompanha `orders.userId`; funcionários consultam itens próprios e do tenant vinculado. O serviço cliente aplica a permissão por ação: `updateItem` exige `gallery.edit` e `deleteItem` exige `gallery.delete`, além de validar o vínculo `createdBy`/`invitedBy` com o dono do item. Os endpoints de mídia da Function e das Workers Dev/Beta exigem `gallery.view` e o mesmo vínculo de tenant, além de validar o prefixo do objeto.
- O frontend só cria o vínculo automático com a Galeria quando o perfil pode criar itens no acervo do proprietário do pedido. Se um funcionário atribuído anexar uma imagem a um pedido de outro ateliê, a imagem fica nos Anexos do pedido, sem tentativa de vinculação ou aviso de falha da Galeria.
- Testes Emulator: proprietário e funcionário atribuído enviam no prefixo correto; prefixo de outro tenant e pedido inexistente falham; proprietário e funcionário atribuído leem anexo legado; funcionário não atribuído é negado.
- Evidência local: `storage-attachments-security.test.ts` 9/9 e `security-audit-rules-regressions.test.ts` 11/11 no Emulator; testes unitários de segurança relevantes 28/28; `npm run typecheck` e `npm run build` passaram. Um run inicial falhou por usar matcher incompatível com o tipo retornado por `getBytes`; a asserção foi corrigida para `byteLength` e o run final passou.
- Impacto de integração: nenhum contrato de Gemini/Copiloto ou MCP/ChatGPT mudou; os caminhos de anexos de pedidos são acessados pelo frontend Firebase e por `email_draft` separado, que não foi modificado.
- **Decisão do usuário:** manter URL da CDN e seguir com a migração dos links. O contrato atual de URL tokenizada continua sendo bearer: qualquer pessoa que tenha a URL consegue baixar o objeto, sem nova avaliação das Storage Rules. Esta decisão preserva o comportamento existente, mas não equivale a leitura autenticada nem comprova confidencialidade multi-tenant.
- **Migração/auditoria read-only em Dev:** dry-run dos pedidos: 988 pedidos, 5 referências reconhecidas, todas no prefixo do proprietário, zero objetos planejados. Auditoria independente da galeria: 21 itens, 2 referências a anexos de pedido (ambas no prefixo do proprietário), 19 mídias fora do escopo, zero divergências, pedidos inexistentes ou formatos incompatíveis. Nenhuma gravação ocorreu.
- **Fechamento em 09/12/2026:** o PR #328 foi publicado em Dev e Beta. Em Dev, foi confirmada a mesma imagem em Anexos e na Galeria do ateliê do proprietário quando o funcionário atribuído pertence a esse ateliê. O usuário confirmou que o envio em pedido atribuído de outro ateliê ocorreu sem o aviso de Galeria após a publicação.

### Etapa 3 — Restringir `catalogOrders` — concluída em 09/12/2026

- Cliente com permissão de gestão da loja pode alterar somente `status` e `updatedAt`, usando timestamp de servidor e estados `received`, `in_contact` ou `cancelled`; um pedido convertido ou com vínculo não nulo não pode ser reaberto pelo cliente.
- O status `converted`, `convertedOrderId`, preços e demais campos do pedido são escritos apenas pelo backend confiável; a transação de conversão continua responsável por validar preço legado e idempotência.
- Exclusão é validada separadamente e permitida a admin, gestor com permissão ampla `store` ou perfil com `storeProducts.delete`. O painel oculta a ação para quem não possui esses papéis.
- Testar atualização operacional, alteração de preço/campos, conversão/vínculo forjados, exclusão por papel e conversão idempotente com preço revalidado.
- Em Dev, atualizar status pela tela e converter pedido de teste; confirmar que operações diretas não alteram preço nem vínculo. O usuário confirma manualmente essa validação antes do fechamento.
- Evidência de fechamento: Emulator 45/45; unitários de segurança/permissões 22/22; `npm run typecheck`; CI e review do Codex sem achados após correção; PR #329 integrado e deploy Dev concluído. O usuário confirmou que o teste em Dev foi bem-sucedido e conseguiu converter o pedido sem erro.

### Etapa 4 — Proteger ledger e resumos financeiros

- **4.1 Isolar a expressão que estoura:** iniciar cada reprodução com log limpo do Emulator e dados sintéticos; testar separadamente update de preço em `orders`, update financeiro em `salesLedger` e create falso de ledger, além do cenário transacional combinado. Os três tipos já foram reproduzidos isoladamente. Em uma cópia descartável do ruleset/checkout, remover ou simplificar um ramo por vez (perfil/RBAC, `diff/hasOnly`, validador, fallback, `get/getAfter` e espelho) e registrar qual alteração elimina o overflow. Preservar a branch e as edições locais atuais; nunca usar `assertFails` isoladamente como prova da causa.
- **4.2 Fechar o inventário de escritores:** o levantamento inicial encontrou writes de cliente em `commitAssignments` (atribuição e create do ledger legado), `updateOrderStatus` (status e create legado), ramo não financeiro de `updateOrder` (pedido+ledger), e `useSalesLedger` → `syncExistingOrdersToLedger` (backfill em batches). `updateProductionStep` não tem caller de UI encontrado, mas possui teste de integração e não pode ser tratado como morto sem validação de produto. Mutators de `firebaseLedgerService` além do backfill não têm caller em `src`; verificar testes e APIs antes de retirar. Comparar todos com Functions/Admin SDK e contratos de tela/ferramenta.
- **4.3 Fechar a fronteira e a política de atribuição:** avaliar mover todas as mutações de `salesLedger` para Functions/Admin SDK. `updateComplexOrder` já cobre finanças e metadados/status ordinários, mas não assignment, workflow nem archive/unarchive; esses campos precisam de política/endpoint explícito. Atribuição de funcionário é admin-only no serviço atual; manter essa política na Rule e na Function, validar vínculo do funcionário ao tenant e derivar nome do perfil confiável. Backfill servidor deve derivar UID/papel do token e perfil, paginar, ser idempotente e não sobrescrever ledger existente sem reconciliação. Não bloquear writers do cliente antes de migrar e testar os callsites.
- **4.4 Eliminar a leitura do ledger por assignment forjado:** usar `orders/{saleId}.assignedTo` como fonte de autorização para funcionário, inclusive em `get` e queries do ledger. Não confiar apenas em `salesLedger.assignedTo`; o owner create/update não pode divergir essa cópia do pedido. Corrigir também a Rule do pedido para que proprietário não altere `assignedTo` se a política continuar admin-only. Cobrir o caso legado em que a atribuição do ledger está ausente.
- **4.5 Simplificar Rules depois de fechar a fronteira:** se todos os writers de ledger estiverem no backend, avaliar negar create/update diretos do cliente e remover comparação de espelho em Rules, mantendo leituras, exclusão conforme política e regras do pedido operacional mais simples. Preservar tenant scope, `userId` imutável, status, concorrência, archive/delete, soft delete e compatibilidade legada. Se algum writer cliente permanecer, reduzir sua allowlist e validar tipo/tamanho de campos descritivos e financeiros; não dar permissão ampla para contornar CEL.
- **4.6 Regressões de segurança e funcionalidade:** cobrir proprietário/admin, funcionário atribuído com/sem cada permissão, funcionário não atribuído, usuário de outro tenant, status operacional válido, alteração de preço/itens/pagamento pelo cliente, create forjado, assignment forjado em create/update, query/get de ledger atribuída e não atribuída, Function financeira, ledger legado ausente, backfill, soft delete/retry, campos desconhecidos, tipos inválidos, strings/listas grandes e bypass create/update. Testar writes separados e a transação completa.
- **4.7 Critério técnico de aprovação:** executar suites de Emulator de pedidos/ledger/auditoria com log novo; falhar o comando se qualquer log da execução contiver `maximum of 1000 expressions`, mesmo quando `assertFails` passar. Confirmar códigos de negação esperados, assignment por tenant, fluxos válidos, limite de access calls por operação e request, unitários de segurança, typecheck e CI.
- **4.8 PR e Dev:** abrir PR somente após diagnóstico, migração dos writers definida, regressões verdes e zero overflow. Aguardar CI e review do Codex antes de integrar. Depois, em Dev, validar assignment, status, pagamento/edição financeira, soft delete e consistência de pedido/ledger/resumo com dados de teste. Produção continua fora do plano.
- **Critério de saída:** todas as negativas adversariais são negações de regra esperadas, nenhum log contém estouro CEL, os fluxos legítimos acima passam e o usuário confirma a validação manual em Dev após a PR revisada.
- **Alternativa se o limite persistir:** retirar do caminho cliente qualquer gravação que acione a avaliação complexa e encaminhá-la a Functions, mantendo o Firestore. Fragmentar `firestore.rules` em fontes e concatená-las no build é apenas organização, não aumenta o orçamento CEL. Reavaliar PostgreSQL/Data Connect/Supabase somente se houver requisito de domínio por integridade relacional, consultas contábeis ou transações que o backend Firestore não atenda; uma migração exigiria plano separado de dados, Auth/RLS, consultas, listeners e reconciliação.

### Etapa 5 — Substituir a regra genérica `/users/{uid}/...`

- Inventariar todos os consumidores antes de remover/restringir a regra catch-all.
- Criar regras específicas para contadores e demais caminhos que comprovadamente precisem de acesso do cliente.
- Testar incremento legítimo, mutação direta de contador e escrita em subcoleção sem uso autorizado.
- Em Dev, criar pedido de teste e tentar alterar contador diretamente.

### Etapa 6 — Decidir permissões de `pricingSettings` e arquivos

- Definir a matriz proprietário sem permissão, proprietário autorizado e administrador.
- Decidir leitura, criação, substituição e exclusão de cada prefixo de arquivo; não assumir que todos compartilham a mesma permissão.
- Testar criação versus atualização de arquivo e salvar configurações.
- Em Dev, salvar configuração de preço e atualizar imagens pela UI, confirmando ações permitidas e revogadas.

## Portões de avanço

Uma etapa só pode ser marcada como concluída e a próxima iniciada quando todos estes pontos tiverem evidência registrada:

1. Testes de Emulator passam para negações e fluxos autorizados, sem chamadas a Dev/Beta/Produção durante o teste local.
2. `npm run typecheck` passa.
3. Teste manual em Dev com contas/dados de teste é confirmado pelo usuário; não usar registros reais.
4. Diff e regras são revisados, com decisão registrada sobre riscos residuais e compatibilidade.
5. Skills e documentação afetadas são atualizadas. Sem mudança nos contratos de Gemini/Copiloto e MCP/ChatGPT, registrar essa conclusão; integrações que usem Admin SDK não herdam automaticamente as restrições de Rules.

## Não escopo

- Qualquer deploy em Produção durante este roteiro.
- Ataques contra dados reais ou chamadas automatizadas a URLs Dev/Beta/Produção como parte dos testes sintéticos locais.
- Remover acesso legado sem inventário e decisão documentada.

### Impacto nas integrações

O fluxo frontend autenticado ganha restrições de Rules. Copiloto/Gemini e MCP/ChatGPT não mudam seus contratos: ferramentas existentes de conversão usam backend/Admin SDK e devem continuar submetendo atualizações transacionais autoritativas. A validação de conversão existente continua necessária para garantir idempotência e preço, pois Admin SDK não herda Firestore Rules.
