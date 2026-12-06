# Plano — order-completed-payment-gate

1. **Helper compartilhado de regra de negócio (`src/app/utils/orderArchiveGate.ts` ou `src/app/types.ts`):**
   - `isOrderPaid(order)`: `order.payment?.status === 'paid'`
   - `isOrderCompletedUnpaid(order)`: `order.status === 'completed' && !isOrderPaid(order)`
   - `canArchiveOrder(order)`: `order.status === 'completed' && isOrderPaid(order)`
2. **Camada de Regras (`firestore.rules` via `firestore-rules-author`):**
   - Em `canUpdateOrder` / `hasOrderArchivePermission`, bloquear transição `isArchiving` quando `next.get('status', previous.get('status', '')) != 'completed'` ou `next.get('payment', previous.get('payment', {})).get('status', 'pending') != 'paid'`.
   - Adicionar testes no Emulator em `tests/integration/orders-backend-validation.test.ts`.
3. **Camada de Serviço (`src/services/firebaseOrderService.ts`):**
   - Validar `canArchiveOrder` em `archiveOrder`, `archiveOrdersBulk`, `autoArchiveEligibleOrders` e `updateOrderStatus(..., archive=true)`.
4. **Camada de UI:**
   - `OrderCard.tsx` (compact e comfortable) e `WeeklyCalendar.tsx`: exibir badge/ícone de `warning` (`AlertTriangle`) quando `isOrderCompletedUnpaid(order)`.
   - `OrderDetailsDialog.tsx`: desabilitar botão **Arquivar** com tooltip/motivo quando `!canArchiveOrder(order)`.
   - `Dashboard.tsx` e `DashboardBulkBar.tsx`: não abrir prompt nem autoarquivar ao concluir pedido não pago; impedir arquivamento em lote de pedidos inelegíveis.
5. **Documentação e Testes:**
   - Atualizar `docs/FUNCIONALIDADES.md`, `specs/features/README.md` e status da spec.
   - Rodar `npm run typecheck`, Vitest unitário e verificar CI (`security-rules-tests` + E2E).
