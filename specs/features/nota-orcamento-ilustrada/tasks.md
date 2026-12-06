# Tarefas — nota-orcamento-ilustrada

- [x] **T1 — [RF-1, RF-2, RF-3]:** Criar `src/app/utils/quoteIllustratedNote.ts` com cálculo elástico de layout, renderização Canvas 2D de alta resolução (identidade Luisices Papelaria Criativa) e exportadores `downloadIllustratedQuotePNG` / `downloadIllustratedQuotePDF`.
  - Evidência: `src/app/utils/quoteIllustratedNote.ts`
- [x] **T2 — [RF-4]:** Criar componente de pré-visualização `src/app/components/quotes/QuoteIllustratedNoteDialog.tsx` e integrar em `src/app/components/quotes/QuoteDetailsDialog.tsx` com opções de baixar PNG, PDF ou ambos.
  - Evidência: `QuoteIllustratedNoteDialog.tsx` e `QuoteDetailsDialog.tsx`
- [ ] **T3 — Validação:** Executar `npm run typecheck`, testes unitários dedicados para cálculo/renderização e build de produção.
  - Reexecutar após as alterações e registrar resultados observados, inclusive verificação visual e casos de valores e descrições longas.
- [x] **T4 — Revisão documental e impacto de IA:** Atualizar `specs/features/README.md` e `docs/FUNCIONALIDADES.md`; confirmar não impacto em Copiloto (Gemini) e MCP/ChatGPT.
  - Evidência: `specs/features/README.md` e `docs/FUNCIONALIDADES.md` atualizados; sem impacto em Copiloto/MCP.
- [ ] **T5 — Fechamento:** Atualizar status da spec e registrar evidências finais observadas.
  - Atualizar status e evidências após a validação da versão final.
