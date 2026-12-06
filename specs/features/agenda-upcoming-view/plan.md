# Plano — agenda-upcoming-view

1. **Utilitário puro (`src/app/utils/weeklyCalendarUpcoming.ts`):**
   - `buildUpcomingOrderGroups(orders, todayStr, horizonDays)` para filtrar pedidos não arquivados na janela `[todayStr, todayStr + horizonDays - 1]`, agrupar por `deliveryDate` em ordem crescente e classificar cada dia em `'this-week' | 'next-week' | 'later'`.
   - `countNextWeekDeliveries(orders, todayStr)` para o chip resumo no topo da agenda.
2. **UI (`src/app/pages/WeeklyCalendar.tsx`):**
   - Expandir `CalendarViewMode` para `'adaptive' | 'board' | 'day' | 'upcoming'`.
   - Adicionar `upcomingHorizon` (`14 | 30`, padrão `14`).
   - Adicionar botão `Próximos` no grupo de visualização, seletor `14 dias | 30 dias` no topo quando `viewMode === 'upcoming'`, e chip clicável `Próx. semana: X entregas`.
   - Renderizar a linha do tempo agrupada por seção/dia reutilizando os tokens semânticos do Design System (`bg-card`, `border-primary/60`, `text-foreground`, `text-muted-foreground`) e abrindo `OrderDetailsDialog` ao clicar em qualquer card.
3. **Testes & Documentação:**
   - Criar `tests/unit/agenda-upcoming-view.test.ts` validando janela de 14/30 dias, exclusão de arquivados e passados, classificação de seções (`Esta semana`, `Próxima semana`, `Mais adiante`) e contagem da próxima semana.
   - Atualizar `docs/FUNCIONALIDADES.md`, `specs/features/README.md` e executar `npm run typecheck` + Vitest.
