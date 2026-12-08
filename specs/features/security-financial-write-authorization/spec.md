# Autorização de escrita financeira e soft delete de pedidos

- **ID:** `security-financial-write-authorization`
- **Status:** Implementação local em validação
- **Branch:** `fix/security-financial-write-authorization`
- **Atualizado em:** 2026-12-08
- **Referências:** `firestore.rules`; `functions/orders/softDeleteOrderCore.js`; `functions/orders/softDeleteOrder.js`; `src/services/firebaseOrderService.ts`; `src/services/firebaseLedgerService.ts`; `src/services/firebaseCustomerService.ts`; `docs/MODELAGEM_AMEACAS_SEGURANCA.md`; `docs/VERCEL_BETA_ROUTING.md`.

## Contexto e risco comprovado

Uma auditoria local com Firestore Emulator demonstrou que um proprietário sem permissões de pedidos conseguia alterar campos descritivos e excluir documentos em `salesLedger`; um perfil com `customers.edit` podia sobrescrever `customers.totalSpent` e `customers.totalOrders`. A interface também fazia o soft delete em `orders`, o marcador do ledger e o ajuste de estatísticas do cliente em gravações separadas.

O teste foi sintético e local. Não acessou nem alterou Dev, Beta ou Produção, e não demonstra que as regras publicadas sejam iguais ao checkout.

## Objetivos

- Autorizar leitura do ledger por escopo de `orders.view`.
- Exigir `orders.create` para criar projeções do ledger e `orders.edit` para atualizar campos operacionais permitidos.
- Impedir exclusão física do ledger por cliente e restringir escrita de resumos mensais ao backend/admin.
- Tornar `totalSpent` e `totalOrders` campos não editáveis pelo cliente.
- Remover pedido, atualizar marcador do ledger e corrigir os totais do cliente atomicamente no servidor.
- Preservar RBAC, ownership/atribuição, sessão ativa/revogada e matemática monetária em centavos inteiros.

## Decisões de implementação

- A callable `softDeleteOrder` e a ação correspondente em `POST /api/order-tracking` compartilham o core transacional.
- O servidor relê perfil e pedido dentro da transação; valida perfil ativo, `tokensValidAfterTime`, papel, tenant e permissão de exclusão, incluindo a permissão separada de pedidos arquivados.
- O retry de um pedido já removido retorna sucesso sem repetir ajuste de estatísticas.
- Mantém-se a regra de negócio existente para ajustar estatísticas: pedido não-permuta, cliente vinculado, preço não-zero, status pendente e pagamento ausente/pendente.
- A interface deixa de fazer mutações subsequentes no ledger/cliente.
- A sincronização histórica do ledger permanece possível sob permissão de criação e validação de espelhamento. Não há alteração nos contratos de criação, atualização, pagamento, MCP ou IA.

## Fora de escopo

- Deploy, migração ou reparo de dados em Dev, Beta ou Produção.
- Exclusão física ou recomputação em lote de dados já existentes.
- Reescrita dos demais fluxos de edição de pedidos, rollups ou estatísticas da IA.
- Mudança de Storage Rules ou dados financeiros públicos.

## Critérios de aceitação

1. Usuário sem `orders.view` não lê o ledger do tenant; usuário sem `orders.edit` não altera registros existentes; não-admin não apaga vendas nem escreve resumos.
2. Perfil com `customers.edit` não consegue sobrescrever agregados, mesmo mantendo documento válido.
3. Soft delete autorizado atualiza o pedido, marcador do ledger e estatísticas relacionadas em uma transação; permuta, pedido pago/concluído e pedido sem cliente preservam a regra existente.
4. Sessão inativa/revogada, pedido de outro tenant, funcionário não atribuído ou permissão ausente são recusados.
5. Repetição após sucesso não incrementa versão nem decrementa estatísticas outra vez.
6. Emulator, typecheck, testes unitários e revisão independente passam antes de merge. Nenhum deploy nesta PR.

## Validação planejada

- Testes unitários focados em autorização, idempotência, route dispatch e descoberta isolada da callable.
- `npm run typecheck` e lint do domínio de Functions.
- `npm run test:integration` para Firestore/Storage Emulator, incluindo casos de negação e fluxo autorizado.
- `npm run test:unit -- --reporter=dot` para regressões de Rules, startup e mapa de deploy.

## Impacto em integrações

- **Gemini/Copiloto:** sem mudança de ferramentas ou contrato; as funções Admin continuam podendo atualizar agregados com suas próprias autorizações.
- **MCP/ChatGPT:** sem mudança de tools/scopes. A autorização MCP permanece independente das Rules de cliente.
- **Frontend e API:** o frontend continua chamando `firebaseOrderService.deleteOrder`; o método agora usa o gateway Beta/Vercel ou callable GCP conforme roteamento atual.

## Estado de publicação

Esta branch não deve ser publicada automaticamente em ambiente algum. A aprovação desta PR não comprova publicação das Firestore Rules/Functions e não autoriza deploy; a promoção deve ser uma etapa posterior e explícita.
