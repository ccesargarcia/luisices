# Tarefas — nota-orcamento-ilustrada

- [x] **T1 — [RF-1, RF-2, RF-3]:** Criar `src/app/utils/quoteIllustratedNote.ts` com cálculo elástico de layout, renderização Canvas 2D de alta resolução (identidade Luisices Papelaria Criativa) e exportadores `downloadIllustratedQuotePNG` / `downloadIllustratedQuotePDF`.
  - Evidência: `src/app/utils/quoteIllustratedNote.ts`
- [x] **T2 — [RF-4]:** Criar componente de pré-visualização `src/app/components/quotes/QuoteIllustratedNoteDialog.tsx` e integrar em `src/app/components/quotes/QuoteDetailsDialog.tsx` com opções de baixar PNG, PDF ou ambos.
  - Evidência: `QuoteIllustratedNoteDialog.tsx` e `QuoteDetailsDialog.tsx`
- [x] **T3 — [RF-5, RF-6]:** Anexar automaticamente a Nota Ilustrada PNG ao aprovar orçamento (`QuoteDetailsDialog.handleApprove`) e adicionar filtro por cliente cadastrado em `/orcamentos` (`Quotes.tsx`).
  - Evidência: `src/app/components/quotes/QuoteDetailsDialog.tsx`, `src/app/pages/Quotes.tsx`
- [x] **T4 — [RF-7]:** Adicionar botão **WhatsApp** em `QuoteIllustratedNoteDialog` com `buildIllustratedNoteWhatsAppMessage` (mensagem breve com total e `pixKey`).
  - Evidência: `src/app/components/quotes/QuoteIllustratedNoteDialog.tsx`, `src/app/utils/quoteIllustratedNote.ts`
- [x] **T5 — [RF-8, RF-9]:** Integrar Nota Ilustrada em `NewOrderDialog` e `OrderDetailsDialog` (inclusive modo edição em `OrderEditForm`, preservação de preços autoritativos, guarda de permuta `isExchange` e totais legados indivisíveis via `orderToIllustratedNoteQuote`).
  - Evidência: `src/app/components/NewOrderDialog.tsx`, `src/app/components/OrderDetailsDialog.tsx`, `src/app/components/orders/OrderEditForm.tsx`, `src/app/utils/quoteIllustratedNote.ts`
- [x] **T6 — [RF-10]:** Adicionar `whatsappOrderAction` e `pixKey` em `UserSettings` (`WhatsAppTemplateSection.tsx`, `Settings.tsx`, `firebaseSettingsService.ts`) e propagar para `OrderCard`, `OrderTable`, `WeeklyCalendar`, `Dashboard` e `ArchivedOrders`.
  - Evidência: `src/app/components/settings/WhatsAppTemplateSection.tsx`, `src/services/firebaseSettingsService.ts`, `src/app/components/OrderCard.tsx`, `src/app/components/OrderTable.tsx`, `src/app/pages/WeeklyCalendar.tsx`
- [x] **T7 — Validação:** Executar `npm run typecheck` e testes unitários dedicados (`src/app/utils/quoteIllustratedNote.test.ts`).
  - Evidência: `npm run typecheck` aprovado; testes unitários de `quoteIllustratedNote.test.ts` e suíte de pedidos aprovados.
- [x] **T8 — Revisão documental e impacto de IA:** Atualizar `specs/features/README.md`, `specs/features/nota-orcamento-ilustrada/{spec.md,plan.md,tasks.md}` e `docs/FUNCIONALIDADES.md`; confirmar não impacto em Copiloto (Gemini) e MCP/ChatGPT.
  - Evidência: `specs/features/README.md`, `docs/FUNCIONALIDADES.md` e `specs/features/nota-orcamento-ilustrada/` atualizados; sem impacto em Copiloto/MCP.
- [x] **T9 — Fechamento:** Atualizar status da spec para `Concluída` e registrar evidências finais observadas.
  - Evidência: `specs/features/nota-orcamento-ilustrada/spec.md` e `specs/features/README.md`.
