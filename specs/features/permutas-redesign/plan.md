# Plano — permutas-redesign

1. **Utilitários puros (`src/app/utils/exchanges.ts`):**
   - Implementar `isExchangeManuallySettled`, `stripExchangeSettledMarker`, `setExchangeSettledMarker`, `getExchangeOrderCompensationStatus` e `buildPartnerExchangeAccounts`.
2. **Criação direta & Modal de Retorno:**
   - Adicionar `initialIsExchange?: boolean` em `NewOrderDialog.tsx`.
   - Criar `src/app/components/exchanges/ExchangeReturnDialog.tsx` para registrar retorno (material ou serviço/divulgação) e marcar/desmarcar como compensada.
3. **Refatoração de `src/app/pages/Exchanges.tsx`:**
   - Header com `+ Nova Permuta`, `Ocultar valores`, `CSV`, `PDF / Imprimir`.
   - 4 KPIs + filtros (`Todas`, `Aguardando retorno`, `Compensadas`) + alternância `Por Parceiro | Lista` com tokens semânticos do Design System.
4. **Testes & Documentação:**
   - Atualizar/criar testes unitários em `tests/unit/exchanges-utils.test.ts`.
   - Atualizar `docs/FUNCIONALIDADES.md`, `specs/features/README.md` e validar com `npm run typecheck` + Vitest (mantendo local sem commit/push até validação do usuário).
