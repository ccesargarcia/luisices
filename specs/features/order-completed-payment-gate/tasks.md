# Tarefas — order-completed-payment-gate

- [x] **T1 — [RF-1]:** Criar helpers compartilhados (`isOrderPaid`, `isOrderCompletedUnpaid`, `canArchiveOrder`, `getArchiveIneligibleReason`) e cobrir com testes unitários.
  - Evidência: `src/app/utils/orderArchiveGate.ts` e `src/app/utils/orderArchiveGate.test.ts` (3/3)
- [x] **T2 — [RF-5]:** Atualizar `firestore.rules` (via `firestore-rules-author`) para bloquear arquivamento quando pedido não estiver `completed` e `payment.status == 'paid'`, com testes no Emulator.
  - Evidência: `firestore.rules` (`isValidArchiveTransition`) e `tests/integration/orders-backend-validation.test.ts` (75/75)
- [x] **T3 — [RF-4]:** Aplicar regra `canArchiveOrder` em `firebaseOrderService.ts` (`archiveOrder`, `archiveOrdersBulk`, `autoArchiveEligibleOrders`, `updateOrderStatus`).
  - Evidência: `src/services/firebaseOrderService.ts`
- [x] **T4 — [RF-2, RF-3]:** Exibir ícone/badge de `warning` em `OrderCard.tsx` e `WeeklyCalendar.tsx` para pedidos concluídos e não pagos, e bloquear ações de arquivamento em `OrderDetailsDialog.tsx` e `Dashboard.tsx`.
  - Evidência: `OrderCard.tsx`, `WeeklyCalendar.tsx`, `OrderDetailsDialog.tsx`, `Dashboard.tsx`
- [x] **T5 — Revisão documental e impacto de IA:** Revisar `docs/FUNCIONALIDADES.md`, `specs/features/README.md` e confirmar que `functions/mcp/` não altera `isArchived`.
  - Evidência: `docs/FUNCIONALIDADES.md` e `specs/features/README.md` atualizados; `rg` em `functions/mcp/` sem ocorrências.
- [x] **T6 — Validação e fechamento:** Executar `npm run typecheck`, suíte unitária e atualizar status final da spec.
  - Evidência: `npm run typecheck` e `vitest` aprovados.
