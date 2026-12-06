# Diferenciação entre Pedido Concluído e Pago + Bloqueio de Arquivamento

- **ID:** `order-completed-payment-gate`
- **Status:** Concluída localmente
- **Responsável:** Equipe Luisices
- **Atualizado em:** 2026-12-06
- **Referências:**
  - `specs/features/order-lifecycle/spec.md`
  - `src/app/components/OrderCard.tsx`
  - `src/app/components/OrderDetailsDialog.tsx`
  - `src/app/components/dashboard/DashboardBulkBar.tsx`
  - `src/app/pages/Dashboard.tsx`
  - `src/app/pages/WeeklyCalendar.tsx`
  - `src/services/firebaseOrderService.ts`
  - `firestore.rules`

## Problema e contexto

No fluxo atual do Luisices, o status operacional do pedido (`pending`, `in-progress`, `completed`, `cancelled`) é independente do status financeiro de pagamento (`payment.status`: `pending`, `partial`, `paid`). Na prática do ateliê, um pedido marcado como **Concluído (`completed`)** significa que a arte/produção foi executada e está pronta, **não** significando necessariamente que o cliente já quitou o pagamento.

Entretanto, hoje:
1. Os cards de pedido concluído (`OrderCard.tsx` e cartões da agenda/painel) exibem o selo verde `Concluído` sem destacar com um alerta visual (`warning`) quando o pedido está concluído mas ainda **não foi pago** (`payment?.status !== 'paid'`).
2. O arquivamento (`isArchived: true`) em `firebaseOrderService.ts` (`archiveOrder`, `archiveOrdersBulk`, `autoArchiveEligibleOrders`, `updateOrderStatus`), `Dashboard.tsx`, `OrderDetailsDialog.tsx` e `firestore.rules` permite arquivar pedidos concluídos mesmo quando o pagamento ainda está pendente ou parcial (`payment.status !== 'paid'`), inclusive sugerindo arquivamento imediatamente ao concluir o pedido.

## Objetivos

- Tornar explícita, nos cards de pedido, a distinção entre **pedido concluído (produção/arte pronta)** e **pedido pago (`payment.status === 'paid'`)**.
- Exibir um indicador visual de **aviso (`warning`)** nos cards de pedidos que estejam **concluídos porém não pagos** (`status === 'completed' && payment?.status !== 'paid'`).
- Bloquear o arquivamento (individual, em lote, automático ou no prompt pós-conclusão) de qualquer pedido que **não** esteja simultaneamente **concluído E pago**, garantindo a regra tanto na interface quanto no serviço e em `firestore.rules`.

## Fora de escopo

- Alterar o significado ou os valores de `OrderStatus` (`pending`, `in-progress`, `completed`, `cancelled`) ou `PaymentStatus` (`pending`, `partial`, `paid`).
- Criar novos status financeiros no banco ou migrar pedidos já arquivados historicamente (pedidos já arquivados continuam visíveis em `/arquivados` e podem ser desarquivados normalmente).
- Alterar fluxos de criação de pedidos (Alexa, Lojinha, MCP).

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Proprietário / Admin / Funcionário com `orders.view` | Visualizar o aviso (`warning`) nos cards concluídos e não pagos | Não pode arquivar pedidos com pagamento pendente ou parcial |
| Usuário com `archivedOrders.create` / `orders.edit` | Arquivar pedidos **concluídos e pagos** (`status === 'completed' && payment.status === 'paid'`) | Bloqueado na UI, no `firebaseOrderService` e em `firestore.rules` se não estiver concluído e pago |
| Usuário com `archivedOrders.edit` / `orders.edit` | Desarquivar pedidos já arquivados | Sem restrição adicional de pagamento para restaurar |

## Requisitos funcionais

- **RF-1 — Regra de elegibilidade ao arquivamento:** Um pedido só é elegível para arquivamento quando satisfizer **ambas** as condições:
  - `order.status === 'completed'`
  - `order.payment?.status === 'paid'`
  *(Observação: pedidos de permuta (`isExchange === true`) já nascem com `payment.status === 'paid'` e valor `0`, atendendo naturalmente à regra).*
- **RF-2 — Indicador de warning nos cards concluídos e não pagos:** Nos cards de pedido (`OrderCard.tsx` — modos compacto e confortável — e cartões aplicáveis na agenda semanal `WeeklyCalendar.tsx`), quando `order.status === 'completed'` e `order.payment?.status !== 'paid'`, exibir um selo/símbolo de `warning` claro (ex.: ícone `AlertTriangle` em âmbar com texto `Não pago` / `Pagamento pendente` ou `Parcial`, respeitando tokens semânticos/multi-tema e ocultação de valores).
- **RF-3 — Bloqueio de arquivamento na UI:**
  - Em `OrderDetailsDialog.tsx`: quando `!order.isArchived` e o pedido não for concluído e pago, impedir o arquivamento (desabilitar o botão/ação **Arquivar** com tooltip/mensagem explicando: *"Só é possível arquivar pedidos concluídos e pagos."*).
  - Em `Dashboard.tsx`: ao marcar um pedido como `completed`, **não** exibir o modal de confirmação de arquivamento nem executar autoarquivamento imediato (`autoArchiveDays === 0`) se `payment?.status !== 'paid'` (exibindo toast informando que o pedido foi concluído e aguarda pagamento para poder ser arquivado).
  - Em `Dashboard.tsx` / `DashboardBulkBar.tsx`: na seleção em massa para arquivar, bloquear ou impedir o arquivamento de pedidos que não estejam concluídos e pagos, informando o motivo ao usuário.
- **RF-4 — Bloqueio de arquivamento no serviço (`firebaseOrderService.ts`):**
  - `archiveOrder`, `archiveOrdersBulk`, `autoArchiveEligibleOrders` e `updateOrderStatus(..., archive=true)` devem exigir `status === 'completed' && payment?.status === 'paid'` antes de gravar `isArchived: true`.
- **RF-5 — Bloqueio autoritativo em `firestore.rules`:**
  - Na regra de `update` de `/orders/{orderId}`, quando houver transição para arquivado (`next.get('isArchived', false) == true && previous.get('isArchived', false) != true`), exigir que o estado resultante do pedido tenha `status == 'completed'` e `payment.status == 'paid'`.

## Critérios de aceitação

- **CA-1 (RF-2):** Dado um pedido com `status === 'completed'` e `payment.status` igual a `'pending'`, `'partial'` ou ausente, quando exibido em `OrderCard` (compacto ou confortável) ou na agenda, então o card exibe o símbolo de `warning` diferenciando que o pedido foi concluído mas ainda não foi pago.
- **CA-2 (RF-2):** Dado um pedido com `status === 'completed'` e `payment.status === 'paid'`, quando exibido no card, então **não** exibe o warning de pendência financeira.
- **CA-3 (RF-1, RF-3):** Dado um pedido concluído porém não pago (ou em produção/pendente mesmo que pago), quando o usuário abrir os detalhes (`OrderDetailsDialog`) ou tentar arquivar em lote (`DashboardBulkBar`), então a ação de arquivar é bloqueada com explicação clara de que apenas pedidos **concluídos e pagos** podem ser arquivados.
- **CA-4 (RF-3):** Dado um pedido com pagamento `'pending'` ou `'partial'`, quando o usuário alterar seu status para `'completed'` no `Dashboard`, então o pedido não é arquivado automaticamente nem abre o prompt `"Arquivar este pedido concluído?"`.
- **CA-5 (RF-4, RF-5):** Dado uma tentativa direta no SDK/Firestore ou via `firebaseOrderService` de definir `isArchived: true` em um pedido que não esteja `completed` e `paid`, então a escrita é rejeitada (`PERMISSION_DENIED` nas Rules e erro explícito no serviço).
- **CA-6 (RF-1):** Dado um pedido já arquivado historicamente (mesmo sem pagamento `paid`), quando o usuário clicar em **Desarquivar**, então o desarquivamento continua permitido normalmente.

## Requisitos não funcionais e integridade

- **Segurança/Rules (`firestore.rules`):** Delegar edição de `firestore.rules` ao subagente `firestore-rules-author`, mantendo avaliação abaixo de 1.000 expressões CEL e adicionando testes no Firestore Emulator (`tests/integration/orders-backend-validation.test.ts`).
- **Design System:** Seguir `.agents/skills/luisices-design-system/SKILL.md` (sem cores hexadecimais soltas, compatível com todos os temas claro/escuro).
- **Compatibilidade:** Não quebrar `unarchiveOrder` / `unarchiveOrdersBulk` nem pedidos de permuta (`isExchange`).

## Erros e casos-limite

- Pedido legado sem objeto `payment` definido: tratado como não pago (`payment?.status !== 'paid'`), portanto exibe warning se `completed` e não pode ser arquivado.
- Pedido `completed` com pagamento `partial`: ainda não está totalmente pago (`remainingAmount > 0`), portanto exibe warning e não pode ser arquivado até atingir `paid`.
- Pedido `paid` porém `pending` ou `in-progress`: está pago, mas produção ainda não concluída, portanto não pode ser arquivado até mudar para `completed`.
- Autoarquivamento (`autoArchiveEligibleOrders`): só considera pedidos com `status === 'completed' && payment?.status === 'paid' && !isArchived`.

## Dados e contratos afetados

- `Order.status` e `Order.payment.status` (sem alteração de schema; nova invariante de arquivamento em `firestore.rules` e `firebaseOrderService.ts`).

## Impacto na documentação

- **Guias/specs existentes revisados:** `specs/features/order-lifecycle/spec.md`, `docs/FUNCIONALIDADES.md`.
- **Documentação que precisará ser atualizada:** `specs/features/README.md`, `specs/features/order-lifecycle/spec.md` (nota de referência para a regra atualizada) e `docs/FUNCIONALIDADES.md`.
- **Impacto no Copiloto (Gemini):** Não impactado (Copiloto não realiza arquivamento de pedidos; apenas consulta/estimativa).
- **Impacto no MCP/ChatGPT:** Avaliar ferramentas MCP de atualização de pedidos (`functions/mcp/`): confirmar se alguma ferramenta altera `isArchived` diretamente e garantir aderência à regra se aplicável.

## Decisões e dúvidas

- **Confirmado:** `isExchange` (permuta) já grava `payment.status === 'paid'`, atendendo naturalmente à condição `completed && paid`.
- **Proposto:** Exibir badge/ícone `AlertTriangle` (`Não pago` / `Pgto parcial`) em âmbar no `OrderCard` e na `WeeklyCalendar` quando `status === 'completed' && payment?.status !== 'paid'`.

## Validação

- `npm run typecheck`
- Testes unitários de regra de elegibilidade (`canArchiveOrder`) e UI (`OrderCard` / `firebaseOrderService`)
- Testes de integração no Firestore Emulator (`tests/integration/orders-backend-validation.test.ts` / `security-audit-rules-regressions.test.ts`)

## Evidências de conclusão

- `npm run typecheck`: aprovado sem erros.
- `npx vitest run --reporter=verbose src/app/utils/orderArchiveGate.test.ts`: 3/3 testes passaram.
- `tests/integration/orders-backend-validation.test.ts` (Firestore Emulator): 75/75 testes passaram (incluindo os 5 cenários de arquivamento/desarquivamento).
- Revisão documental em `specs/features/README.md` e `docs/FUNCIONALIDADES.md`; Copiloto Gemini e MCP/ChatGPT não impactados.
