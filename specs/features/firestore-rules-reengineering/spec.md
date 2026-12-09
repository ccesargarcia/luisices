# Reengenharia incremental das regras do Firestore e Storage

- **ID:** `firestore-rules-reengineering`
- **Status geral:** Etapas 0, 1, 2 e 3 concluídas. A Etapa 2 foi integrada em `develop` nos PRs #325 e #328; a Etapa 3 foi integrada pelo PR #329 (`716ca6c1`), revisada pelo Codex sem achados no commit `fc6f120`, publicada em Dev e validada pelo usuário em 09/12/2026, que confirmou conversão de pedido de teste sem erro. O usuário decidiu manter URLs da CDN. A auditoria Dev encontrou 5 referências em pedidos e 2 referências na galeria ligadas a pedidos; todas já estão no prefixo do proprietário, sem cópia ou reescrita necessária para esses registros. O acesso bearer por token permanece como risco residual aceito. O ajuste da Galeria foi publicado em Dev e Beta e confirmado em Dev em 09/12/2026. Etapas 4, 5 e 6 pendentes. A Etapa 4 tem uma proteção anterior publicada e um follow-up CEL local ainda não publicado.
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
| 4 — Ledger e resumos financeiros | **Parcial, com pendência de CEL** | A proteção financeira da PR #323 já foi integrada em `develop` e publicada em Dev/Beta. Um follow-up local em `fix/firestore-rules-cel-budget` reduz o fallback de funcionário e adiciona teste red-team; não foi publicado. A validação local recente passou: pedidos 76/76, auditoria 11/11 em Emulators separados, unitários de segurança 12/12 e `npm run typecheck`. Esta validação não conclui a etapa nem autoriza avançar fora de ordem. |
| 5 — Substituir regra genérica `/users/{uid}/...` | **Pendente** | Inventariar consumidores e criar regras específicas antes de restringir a regra catch-all. |
| 6 — Permissões de `pricingSettings` e arquivos | **Pendente** | Decidir matriz de permissões de proprietário/admin e diferenças entre leitura, criação, substituição e exclusão. |

**Próxima ação do plano:** não executar `--apply`: a auditoria encontrou 5 referências em pedidos e 2 referências na galeria a anexos de pedido, todas no prefixo do proprietário. Nenhuma gravação é necessária para os links encontrados. O próximo trabalho é a Etapa 3, para restringir alterações diretas em `catalogOrders` e preservar a conversão pelo backend; Produção permanece fora do plano. URLs com token seguem bearer e a escolha da CDN não muda essa propriedade. Os callsites não enviam anexo antes de criar/converter o pedido; `email_draft` é separado e não foi alterado.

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

### Nota sobre o follow-up local da Etapa 4

A etapa 4 já recebeu uma entrega anterior devido a risco financeiro descoberto e integrado antes da formalização deste roteiro. O follow-up CEL permanece separado e local. Não deve ser descrito como publicado nem usado como motivo para pular as etapas 2 e 3. Quando a sequência chegar à etapa 4, revisar esse diff junto com o mapa completo de escritores, repetir os testes e então decidir revisão/entrega em Dev.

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

### Etapa 3 — Restringir `catalogOrders` — em implementação

- Cliente com permissão de gestão da loja pode alterar somente `status` e `updatedAt`, usando timestamp de servidor e estados `received`, `in_contact` ou `cancelled`; um pedido convertido ou com vínculo não nulo não pode ser reaberto pelo cliente.
- O status `converted`, `convertedOrderId`, preços e demais campos do pedido são escritos apenas pelo backend confiável; a transação de conversão continua responsável por validar preço legado e idempotência.
- Exclusão é validada separadamente e permitida a admin, gestor com permissão ampla `store` ou perfil com `storeProducts.delete`. O painel oculta a ação para quem não possui esses papéis.
- Testar atualização operacional, alteração de preço/campos, conversão/vínculo forjados, exclusão por papel e conversão idempotente com preço revalidado.
- Em Dev, atualizar status pela tela e converter pedido de teste; confirmar que operações diretas não alteram preço nem vínculo. O usuário confirma manualmente essa validação antes do fechamento.

### Etapa 4 — Proteger ledger e resumos financeiros

- Mapear todos os escritores e leitores antes de ampliar restrições.
- Impedir edição/exclusão direta que divirja do pedido/operação financeira, preservando gravações legítimas do backend.
- Testar ledger espelhado, alteração isolada, resumo mensal arbitrário e fluxos de pagamento, edição e exclusão.
- Examinar os diagnósticos do Emulator para separar negação por RBAC de estouro CEL; `assertFails` sozinho não basta.
- Em Dev, validar pedido de teste, pagamento, reversão permitida e consistência de pedido, ledger, cliente e resumo.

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
