# Nota de Orçamento Ilustrada (PNG + PDF)

- **ID:** `nota-orcamento-ilustrada`
- **Status:** Concluída
- **Responsável:** Equipe Luisices
- **Atualizado em:** 2026-12-18
- **Referências:**
  - `src/app/utils/quoteIllustratedNote.ts`
  - `src/app/utils/quoteIllustratedNote.test.ts`
  - `src/app/utils/exportPdf.ts`
  - `src/app/components/quotes/QuoteIllustratedNoteDialog.tsx`
  - `src/app/components/quotes/QuoteDetailsDialog.tsx`
  - `src/app/components/quotes/quoteHelpers.ts`
  - `src/app/components/NewOrderDialog.tsx`
  - `src/app/components/OrderDetailsDialog.tsx`
  - `src/app/components/orders/OrderEditForm.tsx`
  - `src/app/components/OrderCard.tsx`
  - `src/app/components/OrderTable.tsx`
  - `src/app/pages/WeeklyCalendar.tsx`
  - `src/app/components/settings/WhatsAppTemplateSection.tsx`
  - `src/services/firebaseSettingsService.ts`
  - `src/app/types.ts`

## Problema e contexto

Hoje, em `QuoteDetailsDialog.tsx`, o botão "Exportar PDF" chama `exportQuotePDF` (`src/app/utils/exportPdf.ts`), gerando um documento A4 corporativo padrão com `jsPDF` + `jspdf-autotable`, sem identidade visual ilustrada do ateliê e sem opção nativa de exportação em imagem (`PNG`) pronta para envio direto no WhatsApp.

A usuária deseja gerar dinamicamente a **Nota de Orçamento Ilustrada** no estilo de papelaria criativa das imagens fornecidas, seguindo a proposta visual aprovada pelo usuário em 06/12/2026, com altura elástica conforme a quantidade de itens do orçamento e exportação em **PNG** e **PDF**, entregue primeiro localmente.

## Objetivos

- Com poucos itens, reservar ao menos cinco linhas na tabela para manter a proporção próxima da referência; com mais itens ou textos longos, a nota cresce conforme o conteúdo.

- Gerar dinamicamente uma Nota de Orçamento Ilustrada a partir de qualquer `Quote` (1 ou mais itens), sem edição manual de imagem.
- Preservar a identidade visual aprovada (cabeçalho "Luisices Papelaria criativa" com caderninho ilustrado, balões de coração, fita washi, banner `NOTA DE ORÇAMENTO`, campo `Cliente:`, tabela pastel com numeração por item, quantidade, valor unitário, valor total, bloco `TOTAL A PAGAR` e rodapé afetivo com laço).
- Permitir pré-visualização da nota dentro do detalhe do orçamento e download em **PNG**, **PDF** ou **PNG + PDF**.
- Manter o PDF corporativo clássico acessível ou preservado como opção secundária se necessário, sem quebrar contratos de `Quote` nem APIs backend.

## Fora de escopo

- Alterações em Cloud Functions, Firestore Rules, schema de `Quote`, Copiloto ou MCP/ChatGPT.
- Envio automático direto de arquivo via WhatsApp Web/Evolution API (o download local em PNG/PDF já atende o compartilhamento manual).
- Deploy remoto (entrega solicitada primeiro localmente).

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Usuário com `quotes.view` | Visualizar prévia da Nota Ilustrada e baixar PNG/PDF | Não altera dados persistidos do orçamento |

## Requisitos funcionais

- **RF-1:** Disponibilizar um módulo puro de renderização (`quoteIllustratedNote.ts`) que receba um `Quote` (e `businessName` opcional) e calcule layout elástico conforme número de itens, quebra de linhas nos nomes dos itens e presença de desconto/observações/validade.
- **RF-2:** Renderizar a nota em `<canvas>` 2D de alta resolução (`2x`) com ilustrações locais e desenhos Canvas 2D, usando fontes disponíveis no projeto (sem depender de URLs externas sujeitas a CORS).
- **RF-3:** Exportar a partir do mesmo render:
  - `PNG` (`image/png`) com nome sanitizado `Nota_Orcamento_<quoteNumber>_<cliente>.png`.
  - `PDF` (`application/pdf` via `jsPDF` com proporção fiel à nota) com nome sanitizado `Nota_Orcamento_<quoteNumber>_<cliente>.pdf`.
- **RF-4:** Integrar um modal/seção de pré-visualização da **Nota Ilustrada** no `QuoteDetailsDialog`, com botões para **Baixar PNG**, **Baixar PDF** e **Baixar PNG + PDF**, mantendo compatibilidade com o fluxo existente de `Exportar PDF`.
- **RF-5:** Ao aprovar um orçamento em `QuoteDetailsDialog` (`handleApprove`), gerar a Nota Ilustrada em PNG e anexá-la automaticamente ao pedido criado (`firebaseStorageService.uploadOrderAttachment` + `firebaseOrderService.addAttachment`) de forma não-bloqueante.
- **RF-6:** Disponibilizar na tela `/orcamentos` (`Quotes.tsx`) um drop-down para seleção/filtragem por cliente cadastrado (além do seletor `NewOrderCustomerSelect` já existente no formulário de criação/edição).
- **RF-7:** Disponibilizar no modal `QuoteIllustratedNoteDialog` o botão **WhatsApp** quando o cliente possuir telefone válido cadastrado (enviando o PNG via compartilhamento nativo no celular ou copiando/baixando o PNG e abrindo o WhatsApp Web no desktop) acompanhado de mensagem breve com o valor total e a **chave Pix** configurada nas configurações (`pixKey`), sem repetir a lista extensa do modelo padrão de WhatsApp.
- **RF-8:** Disponibilizar a **Nota Ilustrada** (com prévia, PNG, PDF e botão **WhatsApp** quando houver telefone cadastrado) também nos modais de **Novo Pedido** (`NewOrderDialog.tsx`) e **Detalhes do Pedido** (`OrderDetailsDialog.tsx`), reaproveitando o mesmo renderizador via `orderToIllustratedNoteQuote`.
- **RF-9:** Disponibilizar a **Nota Ilustrada** também no modo de edição de pedidos existentes (`OrderEditForm.tsx` dentro de `OrderDetailsDialog.tsx`), refletindo em tempo real os dados e itens editados (exceto em pedidos de permuta `isExchange`).
- **RF-10:** Adicionar em `UserSettings` (configurável em **Configurações > WhatsApp**) a preferência `whatsappOrderAction?: 'message' | 'illustrated_note'` (padrão `'message'`) e o campo `pixKey?: string` para a chave Pix exibida no compartilhamento da Nota Ilustrada.
- **RF-11:** Quando a nota vem de um pedido, refletir o pagamento do pedido (salvo ou selecionado nos formulários de novo pedido/edição) somente em memória (`IllustratedNoteQuote.paymentSummary`, sem novo campo persistido em `Quote`/Firestore): parcial exibe Total/Já pago/Em aberto na arte (PNG e PDF, mesma composição) com destaque final no valor em aberto e mensagem cobrando o restante via Pix; pago indica quitado sem nova cobrança Pix; pendente cobra o integral; permuta segue sem cobrança. Valores legados/inconsistentes são normalizados por `calculatePaymentBalance`.
- **RF-12:** No WhatsApp Web manual (desktop, sem compartilhamento nativo), copiar imagem PNG e texto da mensagem juntos no mesmo `ClipboardItem` (`image/png` + `text/plain`) e abrir a conversa sem texto pré-preenchido, instruindo Ctrl+V para colar a nota e Ctrl+V de novo na legenda para a mensagem ir junto em uma única mensagem, sem download automático nesse caminho. Se a cópia multi-tipo falhar, tentar só a imagem com aviso; se nenhuma cópia funcionar, baixar o PNG e abrir com o texto pré-preenchido avisando que vão separados. Sem envio automático via Evolution/backend.

## Critérios de aceitação

- **CA-1 (RF-1, RF-2):** Dado um orçamento com 1 item ou com 12+ itens e descrições longas, quando a Nota Ilustrada for gerada, então todas as linhas quebram corretamente sem sobreposição e o bloco `TOTAL A PAGAR` e o rodapé acompanham a altura total dinamicamente.
- **CA-2 (RF-1, RF-3):** Dado um orçamento com desconto (`fixed` ou `percentage`), quando a nota for renderizada, então o subtotal/desconto é exibido de forma clara junto ao total final (`quote.totalPrice`), mantendo a matemática de `calculateQuoteTotals`.
- **CA-3 (RF-3, RF-4):** Dado o diálogo de detalhes de um orçamento em `/orcamentos`, quando o usuário abrir a Nota Ilustrada, então verá a prévia fiel e poderá baixar o `.png` e o `.pdf` localmente sem erros de console.
- **CA-4 (RF-5, RF-6):** Ao aprovar um orçamento em `QuoteDetailsDialog`, a Nota Ilustrada em PNG é anexada automaticamente ao pedido criado sem bloquear a conversão caso o upload falhe; na listagem `/orcamentos`, é possível filtrar orçamentos por cliente cadastrado.
- **CA-5 (RF-7):** Quando o cliente possuir telefone válido, `QuoteIllustratedNoteDialog` exibe o botão **WhatsApp**, enviando mensagem breve com o valor total e a `pixKey` configurada (quando preenchida).
- **CA-6 (RF-8, RF-9):** Nos modais **Novo Pedido** (`NewOrderDialog`) e **Detalhes do Pedido** (`OrderDetailsDialog`, inclusive no modo de edição via `OrderEditForm`), pedidos normais exibem a **Nota Ilustrada** com prévia fiel aos itens atuais (preservando preços autoritativos na edição quando não há alteração financeira e mantendo totais legados indivisíveis sem erro de arredondamento), enquanto pedidos de permuta (`isExchange`) ficam bloqueados de gerar Nota Ilustrada.
- **CA-8 (RF-11):** Dado pedido parcial (ex.: total R$ 180,00, já pago R$ 80,00), a prévia/PNG/PDF mostram Total/Já pago/Em aberto (R$ 100,00) com destaque no em aberto e a mensagem cita total, já pago e cobra R$ 100,00; pedido pago mostra quitado sem chave Pix de cobrança; pendente e orçamento sem resumo cobram o integral como antes.
- **CA-9 (RF-12):** No desktop, clicar em WhatsApp copia nota + mensagem, abre a conversa sem texto pré-preenchido e orienta os dois Ctrl+V (nota e legenda) sem baixar PNG; falha de cópia cai para download + texto pré-preenchido com aviso explícito.
- **CA-7 (RF-10):** Em **Configurações > Template de Mensagens do WhatsApp** (`WhatsAppTemplateSection`), o usuário pode escolher `whatsappOrderAction` (`'message'` ou `'illustrated_note'`) e definir `pixKey`; cards, tabela e agenda respeitam a ação padrão configurada, mantendo pedidos de permuta na mensagem de texto.

## Requisitos não funcionais e integridade

- **Segurança/privacidade:** Renderização 100% client-side; nenhum dado de cliente sai do navegador nem é enviado a serviços externos. Sanitização de nome de arquivo na exportação.
- **Integridade/matemática:** Subtotais por item e descontos reutilizam `lineSubtotal` e `calculateQuoteTotals` de `src/app/components/quotes/quoteHelpers.ts`. Na conversão de pedidos legados sem `items`, `orderToIllustratedNoteQuote` verifica divisibilidade exata em centavos (`safePriceCents % legacyQty === 0`) para evitar distorção de arredondamento.
- **Desempenho:** Carregamento sob demanda (`import('jspdf')` dinâmico) para não aumentar o bundle inicial; Canvas gerado apenas ao abrir a prévia ou exportar.
- **Design System / UI:** O modal de pré-visualização no app respeita tokens semânticos do Tailwind (`bg-background`, `text-foreground`, `bg-card`, `border-border`) para os controles de UI, enquanto a arte da nota imprimível/compartilhável segue a paleta e a composição da referência aprovada para o documento.

## Erros e casos-limite

- Orçamento/pedido sem `customerName`, sem `deliveryDate`, ou com `items` vazio: usar fallbacks seguros (`Cliente`, omitir campos opcionais).
- Nomes de item muito longos: quebra automática por largura máxima da coluna `ITEM` com aumento proporcional da altura da linha.
- Fontes ainda carregando: aguardar `document.fonts?.ready` quando disponível no navegador.
- Pedidos de permuta (`isExchange`): não exibem botão/prévia da Nota Ilustrada e continuam usando mensagem de texto no atalho WhatsApp mesmo com `whatsappOrderAction === 'illustrated_note'`.
- Pedidos legados com total indivisível pela quantidade (ex.: `R$ 100,00` para `3` unidades): agrupar em 1 linha (`1 x "<produto> (3 un.)"`) preservando o total exato.
- Edição de pedido sem alteração de preços/quantidades/brindes: preservar preços autoritativos originais na prévia da Nota Ilustrada.

## Dados e contratos afetados

- Adição dos campos opcionais `whatsappOrderAction?: 'message' | 'illustrated_note'` e `pixKey?: string` em `UserSettings` (`users/{uid}/settings/profile`, via `firebaseSettingsService.ts`).
- Nenhuma Cloud Function, Firestore Rules de pedidos/orçamentos ou contrato MCP/Copiloto alterado. O resumo de pagamento da nota (`paymentSummary`) existe só em memória no cliente e não é gravado em `Quote`/Firestore.

## Impacto na documentação

- **Guias/specs existentes revisados:** `specs/features/README.md`, `specs/features/quote-to-order/spec.md`, `specs/features/custom-order-whatsapp-message/spec.md`, `docs/FUNCIONALIDADES.md`, `docs/COPILOTO_IA.md`, `docs/INTEGRACAO_CHATGPT_MCP.md`.
- **Documentação atualizada:** `specs/features/README.md`, `specs/features/nota-orcamento-ilustrada/{spec.md,plan.md,tasks.md}` e `docs/FUNCIONALIDADES.md` (incluindo Nota Ilustrada em Pedidos, envio WhatsApp com `pixKey` e preferência `whatsappOrderAction`).
- **Impacto no Copiloto (Gemini):** Não impactado (recurso exclusivamente visual/exportação e preferência de interface client-side em `/orcamentos`, `/dashboard`, `/agenda` e `/configuracoes`; sem alteração de prompts, ferramentas em `functions/ai/` ou permissões).
- **Impacto no MCP/ChatGPT:** Não impactado (ferramentas em `functions/mcp/`, schema OpenAPI e escopos `quotes:read`/`quotes:write`/`orders:read`/`orders:write` permanecem inalterados).

## Decisões e dúvidas

- **Confirmado:** Entregar **PNG + PDF** primeiro localmente (`QuoteDetailsDialog` + gerador Canvas 2D + `jsPDF`) e expandir para Pedidos (`NewOrderDialog`, `OrderDetailsDialog` e `OrderEditForm`) e Configurações (`WhatsAppTemplateSection`).
- **Confirmado:** Layout visual baseado nas imagens de referência e na proposta visual apresentada pelo Codex e aprovada pelo usuário. A proposta é uma imagem de referência, não uma fonte de valores para a nota.

## Validação

- `npm run typecheck`
- `npx vitest run src/app/utils/quoteIllustratedNote.test.ts` e suíte unitária de pedidos/configurações
- Verificação visual no navegador local (ou render de prova) com orçamento/pedido de exemplo

## Evidências de conclusão

- PRs `#275`, `#277`, `#281`, `#282` e `#283` integrados na branch `develop`.
- `npm run typecheck` aprovado após os últimos merges.
- Suíte Vitest focada (16 arquivos, incluindo `src/app/utils/quoteIllustratedNote.test.ts`, `tests/unit/settings-and-dashboard-cards.test.ts`, `tests/unit/order-table-view.test.tsx` e `tests/unit/orders/`): 187 testes aprovados.
- A aprovação visual da proposta não constitui validação da saída gerada, da impressão ou dos cálculos.
