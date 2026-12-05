# Plano — order-gift-items

## Arquitetura e Sequência Segura

1. **Backend primeiro (`functions/orders/index.js`):**
   - Atualizar `assertComplexOrderItems` com whitelist incluindo `'isGift'`, validação estrita de tipo booleano e invariante `isGift === true => unitPrice === 0 && price === 0`.
   - Como [api/order-tracking.ts](../../../api/order-tracking.ts) importa `handleCreateOrder` e `handleUpdateComplexOrder` direto de `functions/orders/index.js`, ambos os ambientes (GCP e Vercel Dev/Beta) passam a aceitar `isGift` em um único ponto.
   - Garantir que `orderEditWidget.js` (MCP) não descarte `isGift` caso edite pedidos existentes.

2. **Camada de Domínio & Nota (`src/app/utils/`):**
   - Atualizar `OrderItem` / `OrderItemLike` em `types`, `normalizeOrderItems.ts` e `reconstructOrderProducts.ts`.
   - Atualizar `exportOrderPDF` em `src/app/utils/exportPdf.ts` para usar `order.items` quando disponível (com fallback legado para `order.productName`), exibindo coluna de valor e marcação `Brinde`.
   - Atualizar `whatsapp.ts` para exibir `(Brinde)` na lista de itens da mensagem.

3. **Interface (`NewOrderItemsSelect.tsx`, `OrderEditForm.tsx`, `NewOrderDialog.tsx`, `OrderDetailsDialog.tsx`, `OrderInfoView.tsx`):**
   - Usar componentes do Design System (`Checkbox` de `src/app/components/ui/checkbox`, `Badge`, tokens semânticos — sem cores hexadecimais soltas).
   - Ao marcar **Brinde**, zerar `unitPrice`, travar o input de valor da linha e recalcular totais imediatamente.

4. **Testes Unitários Precisos (sem afrouxar asserções):**
   - Testes backend para `assertComplexOrderItems` cobrindo caminho feliz (`pago + brinde`), tentativa de fraude/bug (`isGift: true` com `unitPrice > 0`), tipo inválido (`isGift: 'sim'`), e soma de `quantity` (incluindo quantidade do brinde) vs soma financeira (`totalItemsCents`).
   - Testes frontend para `normalizeOrderItems`, `reconstructOrderProducts`, `exportOrderPDF` (verificando chamada ao `autoTable` com linhas de brinde e total exato) e `whatsapp`.

## Impacto em IA
- **Copiloto (Gemini) & MCP/ChatGPT:** verificar se o widget [orderEditWidget.js](../../../functions/mcp/orderEditWidget.js) e tools de leitura/edição de pedidos preservam `isGift` ao manipular `order.items`; não há alteração de escopos OAuth nem de ferramentas MCP públicas.

## Riscos Mapeados
- **Deploy desordenado (Crítico):** publicar frontend antes do backend quebra criação/edição de pedidos com brinde devido à whitelist estrita em `assertComplexOrderItems`.
- **Pedido 100% brinde (Alto):** precisa decisão na spec (`price === 0` permitido vs exigir ao menos 1 item cobrado).
- **Quantidade total do pedido (Atenção):** `assertComplexOrderItems` exige `orderData.quantity === soma(item.quantity)`. O frontend já soma a quantidade de todas as linhas — manter esse comportamento na UI para o brinde também contar na quantidade física de itens enviados.
