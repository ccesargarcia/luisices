# Tarefas — weekly-calendar-tag-filter

- [x] **T1 — RF-1/RF-2:** derivar as tags da semana e aplicar filtro combinado com status.
  - Evidência: `WeeklyCalendar.tsx` e `orderTagFilters.ts`.
- [x] **T2 — RF-3:** mostrar chips coloridos em ambos os modos da agenda.
  - Evidência: cartões mobile e quadro semanal.
- [x] **T3 — CA-1/CA-2/CA-3/CA-6:** executar typecheck, build e teste unitário, incluindo a tag `all`.
  - Evidência: typecheck, build e `tests/unit/order-tag-filters.test.ts` passaram; Playwright não iniciou neste Android (`Unsupported platform: android`).
- [x] **T6 — CA-5:** recalcular overflow após loading/error sem troca de modo.
  - Evidência: o efeito de `ResizeObserver` é reexecutado quando `loading` ou `error` muda.
- [x] **T7 — apontamentos da revisão Codex:** separar valores das tags do sentinel e cobrir `all` em teste.
  - Evidência: `getOrderTagFilterValue` codifica tags como `tag:<valor>` e o teste confirma que `all` continua filtrável.
- [x] **T9 — novo apontamento Codex:** limpar gesto pendente se o botão esquerdo não estiver pressionado e cobrir a liberação fora do quadro em E2E.
  - Evidência: `WeeklyCalendar.tsx` consulta `event.buttons`; `tests/e2e/weekly-calendar.spec.ts` verifica que o cursor não inicia arraste após soltar fora do quadro.
- [x] **T4 — Revisão documental e impacto de IA:** atualizar guia e registrar não impacto no Copiloto/MCP.
  - Evidência: `docs/FUNCIONALIDADES.md` e esta spec.
- [x] **T5 — Fechamento:** registrar validações e status.
  - Evidência: correções dos dois achados P2 implementadas; typecheck, build e teste unitário passaram localmente.
- [ ] **T8 — Publicar o SHA corrigido em Dev/Beta:** aguardar deploy automático Dev e promover o mesmo SHA para Beta.
  - Evidência pendente até a conclusão dos workflows e smoke checks.
