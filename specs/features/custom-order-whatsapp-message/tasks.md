# Tarefas — custom-order-whatsapp-message

- [x] **T1 — RF-1/RF-2:** adicionar campo de configuração, editor e placeholders.
  - Evidência: `firebaseSettingsService.ts`, `Settings.tsx`, `WhatsAppTemplateSection.tsx`.
- [x] **T2 — RF-3/RF-4/RF-5:** usar modelo nos botões e cobrir renderização com teste unitário.
  - Evidência: `whatsapp.ts`, `OrderCard.tsx`, `OrderTable.tsx`, `whatsapp-utils.test.ts`.
- [x] **T3 — Documentação e impacto de IA:** atualizar guia e registrar que Copiloto/MCP não são afetados.
  - Evidência: `docs/FUNCIONALIDADES.md` e `spec.md`.
- [x] **T4 — Validação:** executar typecheck, teste unitário relevante e build.
  - Evidência: typecheck aprovado, 16 testes aprovados; build concluído com avisos de placeholders de assets não resolvidos em build time.
- [x] **T5 — Fechamento:** registrar status e resultados reais.
  - Evidência: implementação e validações locais concluídas; deploy não realizado.
