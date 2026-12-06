# Plano — agenda-popout-window

1. **Hook de privacidade financeira (`src/hooks/useHideFinancialValues.ts`):**
   - Persistir estado booleano em `localStorage` (`luisices:hide-financial-values`).
   - Sincronizar via `CustomEvent` (mesma janela) e evento `storage` (janelas/abas distintas, como `/agenda/janela`).
   - Exportar `formatMaskedCurrency(value, hideValues)` retornando `'R$ •••••'` quando oculto.
2. **Rota destacada (`src/app/routes.tsx`):**
   - Adicionar rota `/agenda/janela` com `ProtectedRoute`, `UserSettingsProvider`, `OrdersProvider`, `CustomersProvider` e `PermissionRoute`, renderizando `<WeeklyCalendar standalone />` sem `<Layout />`.
3. **Agenda e Cartões (`WeeklyCalendar.tsx`, `OrderCard.tsx`, `OrderTable.tsx`):**
   - Em `WeeklyCalendar.tsx`: aceitar `standalone?: boolean`, ler `view`/`horizon` da URL, aplicar tema quando `standalone`, adicionar botões **Ocultar valores** e **Nova janela** (ou **Abrir painel** no modo `standalone`) e mascarar valores no resumo e nos 3 modos de cartão.
   - Em `OrderCard.tsx` e `OrderTable.tsx`: usar `useHideFinancialValues()` para mascarar `order.price` e `order.payment.remainingAmount` quando `hideValues === true`.
4. **Testes & Documentação:**
   - Criar `tests/unit/hide-financial-values.test.ts` testando persistência, sincronização entre instâncias e formatação mascarada.
   - Atualizar `docs/FUNCIONALIDADES.md`, `specs/features/README.md` e validar com `npm run typecheck` + Vitest.
