# Plano — Nota de Orçamento Ilustrada

1. Usar as ilustrações locais de cabeçalho e rodapé e compor entre elas uma tabela dinâmica alinhada à proposta visual aprovada.
2. Reutilizar os dados e as regras de cálculo dos orçamentos; acomodar descrições e valores extensos e tratar falhas de carregamento dos elementos da arte.
3. Gerar a prévia e os arquivos a partir da mesma composição, preservando a exportação anterior, e anexar o PNG automaticamente ao aprovar orçamento em pedido.
4. Estender o modal da Nota Ilustrada com envio via WhatsApp (mensagem breve + chave Pix configurável) e reaproveitá-lo em **Novo Pedido** (`NewOrderDialog`) e **Detalhes/Edição do Pedido** (`OrderDetailsDialog` / `OrderEditForm`) via `orderToIllustratedNoteQuote`, preservando preços autoritativos, tratando totais legados indivisíveis e bloqueando pedidos de permuta (`isExchange`).
5. Adicionar `whatsappOrderAction` (`'message' | 'illustrated_note'`) e `pixKey` em `UserSettings` (`WhatsAppTemplateSection.tsx` / `firebaseSettingsService.ts`), propagando para cards, tabela e agenda.
6. Refletir o pagamento do pedido na nota (parcial/quitado/pendente, rascunhos de novo pedido/edição incluídos) via resumo somente em memória normalizado por `calculatePaymentBalance`, e melhorar o envio manual no WhatsApp Web copiando imagem + texto juntos para colar como imagem com legenda em mensagem única (sem Evolution/backend).
7. Executar as verificações aplicáveis (`npm run typecheck`, testes Vitest) e registrar resultados observados em `tasks.md` e `spec.md`.

A geração é local no navegador e os novos campos de preferência são opcionais em `UserSettings`. Não há mudança nos contratos de API backend, nas Cloud Functions, no Copiloto ou nas ferramentas MCP/ChatGPT.
