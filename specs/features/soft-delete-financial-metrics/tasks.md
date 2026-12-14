# Tarefas — soft-delete-financial-metrics

- [x] **T1 — RF-1/RF-2:** atualizar backend para verificar recebimentos e coerência entre pedido e ledger antes de anular ou descontar agregados.
  - Evidência: `functions/orders/softDeleteOrderCore.js` e `tests/unit/soft-delete-financial-disposition.test.ts`.
- [x] **T2 — RF-3/RF-4/RF-5:** adicionar classificação e aplicá-la ao Raio X, ledger e relatórios.
  - Evidência: `src/app/utils/saleFinancialDisposition.ts`, `src/app/utils/customerLedgerHistory.ts`, `src/hooks/useSalesLedger.ts`, `src/app/pages/Customers.tsx`, `src/app/pages/Reports.tsx` e `tests/unit/customer-ledger-history.test.ts`.
- [x] **T3 — CA-1/CA-2/CA-5:** cobrir estados sem pagamento, pagamento parcial/total, divergência e idempotência nos testes unitários e Emulator.
  - Evidência: `tests/unit/customer-ledger-history.test.ts`, `tests/unit/sale-financial-disposition.test.ts`, `tests/unit/soft-delete-financial-disposition.test.ts` e `tests/integration/firebase-regressions.test.ts` (inclui tentativa negada de forjar o marcador pelas Rules).
- [x] **T4 — Documentação e IA:** atualizar specs/guias/índices; verificar links; registrar sem impacto em Copiloto e MCP.
  - Evidência: `specs/features/soft-delete-financial-metrics/`, `specs/features/order-lifecycle/spec.md`, `specs/features/security-financial-write-authorization/spec.md`, `specs/features/README.md`, `docs/README.md` e `docs/FUNCIONALIDADES.md`.
- [x] **T5 — Validação:** typecheck, testes focados, suíte unitária e integração Emulator aplicável.
  - Evidência: `npm run typecheck` passou; suíte unitária: 219 arquivos passaram, 2.061 testes passaram e 1 foi ignorado; Emulator: 43 testes passaram; lint das Functions passou.
- [ ] **T6 — Fechamento Dev/Beta:** PR para `develop`, review/CI, deploy Dev, smoke test, promoção do mesmo SHA a Beta; sem Produção.
  - Evidência: SHA, workflows e validação em tela.
