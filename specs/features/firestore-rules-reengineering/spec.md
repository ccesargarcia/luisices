# Reengenharia incremental das regras do Firestore e Storage

- **ID:** `firestore-rules-reengineering`
- **Status geral:** Etapas 0 a 5 concluídas. Etapa 6 em implementação. Produção permanece fora do plano.
- **Ambiente:** alterações e ataques iniciais usam somente Firebase Emulator com projeto `demo-*`. As validações manuais das etapas seguintes serão em Dev com contas e dados de teste. Não fazer deploy em Produção durante este plano.
- **Base da Etapa 6:** branch `fix/pricing-settings-storage-tenant-rules` sobre `origin/develop` (`597df0a4`, PR #332 integrada e publicada em Dev). O usuário confirmou os testes manuais da Etapa 5 como bem-sucedidos.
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
| 4 — Ledger e resumos financeiros | **Concluída** | PR #331 integrada em `develop` no commit `43c6d717`; alterações de pagamento/archive e assignment foram revalidadas após o review do Codex. O usuário confirmou que todos os fluxos manuais testados funcionaram. Produção não foi envolvida. |
| 5 — Substituir regra genérica `/users/{uid}/...` | **Concluída** | PR #332 integrada em `develop` no commit `597df0a4`; checks e review do Codex passaram; deploy de Firestore/Storage Rules em `luisices-dev` concluiu com sucesso. Testes no Emulator, typecheck e unitários passaram; o usuário confirmou em 09/12/2026 que os testes em Dev foram bem-sucedidos. A suíte completa local teve 12 falhas preexistentes de Storage, sem alteração em `storage.rules` nesta etapa. |
| 6 — Permissões de `pricingSettings` e arquivos | **Aguardando Dev** | PR #333 aberta para `develop`; PR Fast Checks, CodeQL, Semgrep, suíte remota de Rules (354 aprovados, 6 ignorados), RTDB Presence e E2E passaram. Review do Codex no SHA `fe40be4d` sem achados maiores. O proprietário e admins mantêm acesso a `pricingSettings`; Storage verifica tenant e ação, preservando edição de metadados e negação de substituição do conteúdo. Falta integrar, acompanhar deploy em Dev e validar manualmente. |

**Próxima ação do plano:** integrar a PR #333 e acompanhar o deploy em Dev; em seguida, validar em Dev a privacidade de `pricingSettings` e os fluxos de arquivo por módulo/tenant. Produção fica fora do plano. Separar o fonte de regras não aumenta o orçamento CEL. URLs com token seguem bearer e `email_draft` é separado.

## Inventário concluído na Etapa 0

| Dados/caminho | Leitores e escritores identificados | Regra atual / observação para a etapa correspondente |
| --- | --- | --- |
| `catalogOrders/{id}` | A criação pública passa por `src/services/firebaseCatalogOrderService.ts` → `/api/public-catalog-order` com fallback callable `submitPublicCatalogOrder` → `functions/orders/publicCatalogOrderCore.js`, que grava por transação/Admin SDK. O painel lê e atualiza status/exclui via `getCatalogOrders`, `updateCatalogOrderStatus` e `deleteCatalogOrder` no serviço do frontend. Conversão também está em `functions/orders/index.js` e `functions/ai/catalogTools.js`, que na transação criam `orders`, `salesLedger` e contador e atualizam o vínculo do catálogo. | Baseline: regras permitiam qualquer update/delete a admin ou perfil ativo com `store`. A alteração em andamento limita update de cliente a status operacional e timestamp de servidor; `converted` e `convertedOrderId` ficam sob escrita backend. Exclusão tem predicado próprio para admin, gestor `store` ou perfil com `storeProducts.delete`. Conversões server-side usam Admin SDK, revalidam pedidos legados e protegem duplicidade. |
| `salesLedger/{id}` | Criado/atualizado junto de pedido e pagamento por `functions/orders/index.js`, `functions/orders/softDeleteOrderCore.js`, `functions/ai/tools.js`, `functions/ai/catalogTools.js` e `functions/alexa/orderService.js`. Há operações diretas do cliente em `src/services/firebaseOrderService.ts`; manutenção/backfill e descarte passam por `src/services/firebaseLedgerService.ts`. | Rules em `firestore.rules` validam permissão, campos e espelho financeiro; a exclusão física é admin-only. A PR #323 cobre parte da proteção e soft delete. O follow-up de custo CEL está somente na branch local e permanece para revisão quando a sequência chegar à Etapa 4. |
| `salesMonthlySummaries/{id}` | `src/services/firebaseMonthlyRollupService.ts` lê, salva um resumo com `setDoc` e sincroniza meses fechados com `writeBatch`. | Em `firestore.rules`, leitura usa escopo de pedidos/admin; escrita de resumo é admin-only. A validação deve considerar o serviço cliente existente e confirmar a operação legítima com perfil administrador antes de restringir mais. |
| `users/{uid}/settings/profile` | Leituras e atualizações de preferências pelo `firebaseSettingsService`, contexto de configurações e guarda de inatividade. | Cliente dono mantém read/create/update; delete não é usado pelo fluxo inventariado. Se `userId` estiver no payload, precisa corresponder ao UID do caminho. |
| `users/{uid}/metadata/counters` | Cliente incrementa `orderCounter` no fallback de numeração de pedidos em modo de teste. Functions/Admin SDK também escrevem o contador. | Cliente pode ler e criar valor inicial 1; atualização é somente incremento unitário. Escritas Admin SDK não são avaliadas pelas Rules. |
| `users/{uid}/metadata/quoteCounters` | Cliente incrementa `quoteCount` em transação ao criar orçamento; Functions/Admin SDK também atualizam o contador. | Cliente pode ler e criar valor inicial 1; atualização é somente incremento unitário. Escritas Admin SDK não são avaliadas pelas Rules. |
| Outros documentos e subcoleções em `users/{uid}` | Não foram encontrados consumidores Firestore cliente no inventário; migração entre ambientes usa Admin SDK. | Sem regra de cliente; documentos não inventariados ficam acessíveis apenas a operações confiáveis/Admin SDK. Rever se um futuro fluxo cliente for criado. |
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

A correção evita essas rotas caras: compara campos financeiros inline antes da validação detalhada; updates financeiros, status, workflow e backfill passam via Admin SDK; assignment cliente é admin-only e pareado com o pedido. `get` confere o pedido vinculado; `list` usa o espelho `assignedTo` para manter a query do funcionário. Exigir o pedido vinculado também em `list` foi rejeitado pelo Emulator (`PERMISSION_DENIED` na query real). O [reconciliador de assignments](../../../scripts/reconcile-sales-ledger-assignments.mjs) roda em dry-run por padrão. Em `luisices-dev`, leu 973 ledgers e encontrou zero órfãos, owners divergentes ou assignments inconsistentes; nenhuma gravação foi feita.

O fluxo de status, criação de ledger ausente, atualização de produção/arquivo e backfill foram movidos para Functions/Admin SDK. A função de backfill deriva escopo do perfil, percorre páginas e cria somente ledger ausente. A chamada `sync:ledger` antiga, que fazia merge direto pelo SDK cliente, foi desativada. O audit ainda precisa confirmar writers Admin SDK externos e executar a reconciliação Dev antes de considerar o espelho uma fronteira confiável.

#### Skills oficiais usadas nesta investigação

- `firestore-rules-author` e `firestore-rules-creation` foram lidas diretamente de `firebase/agent-skills`; a skill author direciona a delegação de alterações de `firestore.rules` ao especialista. O especialista recebeu o caso, inspecionou o fluxo e realizou a reprodução isolada.
- `firebase-security-rules-auditor` foi lida do mesmo repositório oficial; a página Deska informada pelo usuário a identifica como Official e aponta para `firebase/agent-skills`. A auditoria nesta tarefa é limitada a `orders`/`salesLedger` e à causa do CEL; não representa certificação do ruleset inteiro.
- **Impacto em IA:** o Copiloto pode atualizar status pela interface; esse caminho agora usa `firebaseOrderService` e `updateComplexOrder`, sem alterar prompts, ferramentas ou schemas. Nenhuma chamada em `functions/mcp` usa essa Function, então o contrato MCP não muda.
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
- **4.3 Fechar a fronteira e a política de atribuição:** `updateComplexOrder` cobre edits suportados, status, workflow e archive/unarchive; `backfillSalesLedger` cria somente registros ausentes. Assignment permanece em transação cliente para admin, pareado nas Rules. O reconciliador, em modo `--apply`, relê pedido e ledger na mesma transação para evitar restaurar assignment obsoleto após uma reatribuição concorrente.
- **4.4 Eliminar a leitura do ledger por assignment forjado:** `get` confere o pedido vinculado; `list` usa `salesLedger.assignedTo` para manter queries prováveis pelo Firestore. Owner não cria ledger nem altera assignment. O dry-run Dev confirmou espelho consistente nos 973 registros examinados.
- **4.5 Simplificar Rules depois de fechar a fronteira:** se todos os writers de ledger estiverem no backend, avaliar negar create/update diretos do cliente e remover comparação de espelho em Rules, mantendo leituras, exclusão conforme política e regras do pedido operacional mais simples. Preservar tenant scope, `userId` imutável, status, concorrência, archive/delete, soft delete e compatibilidade legada. Se algum writer cliente permanecer, reduzir sua allowlist e validar tipo/tamanho de campos descritivos e financeiros; não dar permissão ampla para contornar CEL.
- **4.6 Regressões de segurança e funcionalidade:** cobrir proprietário/admin, funcionário atribuído com/sem cada permissão, funcionário não atribuído, usuário de outro tenant, status operacional válido, alteração de preço/itens/pagamento pelo cliente, create forjado, assignment forjado em create/update, query/get de ledger atribuída e não atribuída, Function financeira, ledger legado ausente, backfill, soft delete/retry, campos desconhecidos, tipos inválidos, strings/listas grandes e bypass create/update. Testar writes separados e a transação completa.
- **4.7 Critério técnico de aprovação:** executar suites de Emulator de pedidos/ledger/auditoria com log novo; falhar o comando se qualquer log da execução contiver `maximum of 1000 expressions`, mesmo quando `assertFails` passar. Confirmar códigos de negação esperados, assignment por tenant, fluxos válidos, limite de access calls por operação e request, unitários de segurança, typecheck e CI.
- **4.8 PR e Dev:** abrir PR somente após diagnóstico, migração dos writers definida, regressões verdes e zero overflow. Aguardar CI e review do Codex antes de integrar. Depois, em Dev, validar assignment, status, pagamento/edição financeira, soft delete e consistência de pedido/ledger/resumo com dados de teste. Produção continua fora do plano.
- **Critério de saída:** todas as negativas adversariais são negações de regra esperadas, nenhum log contém estouro CEL, os fluxos legítimos acima passam e o usuário confirma a validação manual em Dev após a PR revisada.
- **Alternativa se o limite persistir:** retirar do caminho cliente qualquer gravação que acione a avaliação complexa e encaminhá-la a Functions, mantendo o Firestore. Fragmentar `firestore.rules` em fontes e concatená-las no build é apenas organização, não aumenta o orçamento CEL. Reavaliar PostgreSQL/Data Connect/Supabase somente se houver requisito de domínio por integridade relacional, consultas contábeis ou transações que o backend Firestore não atenda; uma migração exigiria plano separado de dados, Auth/RLS, consultas, listeners e reconciliação.

### Etapa 5 — Substituir a regra genérica `/users/{uid}/...`

- O inventário encontrou três caminhos cliente Firestore: `users/{uid}/settings/profile`, `users/{uid}/metadata/quoteCounters` e `users/{uid}/metadata/counters`. Caminhos `users/...` usados no Storage são separados.
- A regra catch-all foi removida. Preferências permitem read/create/update do dono, sem delete e sem permitir `userId` divergente; contadores permitem apenas get, criação no valor 1 e incremento unitário.
- `firebase-regressions.test.ts -t 'Escopo explícito'` passou com 4/4 testes; `npm run typecheck` e as duas suites unitárias exigidas passaram. Nenhum estouro CEL foi encontrado.
- PR #332 foi revisada pelo Codex sem achados, checks passaram, merge em `develop` no commit `597df0a4` e deploy Firestore/Storage Rules em Dev concluiu com sucesso.
- O usuário confirmou em 09/12/2026 que os testes manuais de Dev foram bem-sucedidos. Produção não foi envolvida.
- A execução local da suíte completa teve 12 falhas em testes existentes de Storage por erro ao ler perfil em `storage.rules:7`; 337 testes passaram e não houve mudança de `storage.rules` na Etapa 5.

### Etapa 6 — Decidir permissões de `pricingSettings` e arquivos

- **Decisão do usuário:** `pricingSettings` só pode ser lido e alterado pelo dono do documento e por admins; funcionário não recebe acesso com `pricing.view`/`pricing.edit`. Exclusão cliente segue negada porque não há consumidor inventariado.
- `pricingSettings` contém salário desejado, custos fixos, jornada e margens. A tela Pricing carrega a configuração com `targetUid`; salvamento anterior ignorava esse alvo e gravava sempre no UID autenticado. A implementação inclui o alvo no serviço e restringe a aba ao perfil dono/admin.
- Copiloto/MCP usam Admin SDK. As ferramentas de estimativa e o recálculo de receitas precisam aplicar a mesma privacidade; funcionários usam valores padrão e não consultam `pricingSettings`. Schemas/contratos das ferramentas não mudam.
- A Storage Rules atual permite acesso amplo por qualquer funcionário autorizado a `users/{uid}/gallery`, sem verificar vínculo de tenant. Uploads em `products`/`customers` sob UID proprietário também são negados a funcionário vinculado, apesar de o frontend usar `activePartnerId` e as permissões do módulo.
- A matriz em implementação preserva a leitura pública dos ativos públicos já consumidos por URLs CDN; dados de `customers` exigem leitura autenticada. Proprietário/admin gerenciam os próprios ativos; funcionário só atua no prefixo do ateliê vinculado e com a ação `create`, `edit` ou `delete` do módulo (`products`, `customers`, `gallery`). Os paths `store/*`, `email_draft`, anexos e `public/*` mantêm suas políticas próprias.
- Diferenciar create/update evita que `create` substitua arquivo existente. A política reserva `edit` para metadados; upload de conteúdo em caminho existente segue negado, e remoção exige `delete`. A regressão de tenant falhou durante as primeiras rodadas por causa da forma de selecionar `invitedBy`; a precedência foi alinhada ao Firestore e a suíte remota passou 354 casos, com 6 ignorados. A tela aguarda as configurações do UID selecionado, descarta respostas de consultas antigas e bloqueia o salvamento até os dados daquele UID carregarem.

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
