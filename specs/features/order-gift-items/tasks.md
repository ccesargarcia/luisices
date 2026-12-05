# Tarefas — order-gift-items

Cada tarefa aponta para requisitos e critérios de `spec.md`. Marque `[x]` somente após concluir e verificar.

- [x] **T1 — Backend `assertComplexOrderItems` & MCP (`RF-1`, `CA-1`):** incluir `'isGift'` na whitelist de `functions/orders/index.js`, validar booleano e invariante `isGift === true => unitPrice === 0 && price === 0`; garantir preservação em `orderEditWidget.js`.
- [x] **T2 — Tipos, Normalização & Reconstrução (`RF-3`, `CA-2`):** adicionar `isGift?: boolean` em `OrderItem` / `ProductItem` / `normalizeOrderItems.ts` / `reconstructOrderProducts.ts`.
- [x] **T3 — UI Novo Pedido & Edição (`RF-2`, `CA-2`):** adicionar checkbox **Brinde** por item em `NewOrderItemsSelect.tsx` e `OrderEditForm.tsx`, travar `unitPrice` em `0,00` e propagar `isGift` em `NewOrderDialog.tsx` e `OrderDetailsDialog.tsx`.
- [x] **T4 — Nota PDF, Detalhes e WhatsApp (`RF-4`, `CA-3`):** atualizar `exportOrderPDF` (`exportPdf.ts`), `OrderInfoView.tsx` e `whatsapp.ts` para exibir o item como `Brinde` sem valor monetário.
- [x] **T5 — Testes Unitários Precisos (`CA-1`–`CA-4`):** criar testes unitários estritos para `assertComplexOrderItems`, `normalizeOrderItems`, `reconstructOrderProducts`, `exportOrderPDF` e `whatsapp`; corrigir eventuais bugs encontrados sem afrouxar asserções.
- [x] **T6 — Documentação & Fechamento (`CA-4`):** executar `npm run typecheck` + Vitest, atualizar `docs/FUNCIONALIDADES.md`, registrar avaliação de IA e publicar backend antes do frontend.
