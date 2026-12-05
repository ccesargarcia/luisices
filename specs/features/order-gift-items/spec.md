# Item como Brinde em Pedidos (`order-gift-items`)

- **ID:** `order-gift-items`
- **Status:** Em andamento
- **Responsável:** Engenharia Luisices
- **Atualizado em:** 2026-12-05
- **Referências:** [NewOrderItemsSelect.tsx](../../../src/app/components/orders/NewOrderItemsSelect.tsx), [OrderEditForm.tsx](../../../src/app/components/orders/OrderEditForm.tsx), [NewOrderDialog.tsx](../../../src/app/components/NewOrderDialog.tsx), [OrderDetailsDialog.tsx](../../../src/app/components/OrderDetailsDialog.tsx), [exportPdf.ts](../../../src/app/utils/exportPdf.ts), [OrderInfoView.tsx](../../../src/app/components/orders/OrderInfoView.tsx), [whatsapp.ts](../../../src/app/utils/whatsapp.ts), [functions/orders/index.js](../../../functions/orders/index.js)

## Problema e contexto

Hoje, ao adicionar itens no card de **Novo Pedido** (ou na edição de pedido), todo item exige um valor unitário numérico e é somado ao total financeiro. Quando o ateliê deseja enviar um item extra como **brinde** (sem valor monetário, `R$ 0,00`), falta uma marcação explícita que:
1. Trave o valor do item em `0` na interface sem somar no total do pedido;
2. Destaque esse item claramente como **Brinde** na nota (PDF), nos detalhes do pedido e na mensagem de WhatsApp;
3. Seja aceita e validada com rigor no backend (`assertComplexOrderItems` em `functions/orders/index.js`), que hoje rejeita qualquer chave fora de `['id', 'name', 'quantity', 'unitPrice', 'price']`.

## Objetivos

- Permitir marcar/desmarcar qualquer item do pedido como **Brinde** (`isGift: true`).
- Garantir integridade financeira: item marcado como brinde tem `unitPrice === 0` e `price === 0` validados no servidor, não altera `order.price` nem `salesLedger`.
- Exibir o item como **Brinde** na nota PDF (`exportOrderPDF`), na visualização de detalhes (`OrderInfoView`) e na mensagem de WhatsApp (`whatsapp.ts`).
- Preservar `isGift` ao editar ou reconstruir itens do pedido (`reconstructOrderProducts`, `normalizeOrderItems`).

## Fora de escopo

- Brinde automático por valor mínimo de sacola na vitrine pública (`/loja`).
- Controle separado de estoque de brindes.

## Regra de negócio confirmada

- **Pedido 100% brinde não permitido (`!isExchange`):** quando não for permuta, todo pedido que possuir item(ns) marcado(s) como brinde deve conter **pelo menos um item cobrado** (`unitPrice > 0`).

## Requisitos funcionais

- **RF-1 (Contrato & Validação Backend):** Em `assertComplexOrderItems` ([functions/orders/index.js](../../../functions/orders/index.js#L216-L266)):
  - Adicionar `'isGift'` na whitelist de chaves permitidas do item.
  - Se `item.isGift !== undefined`, validar `typeof item.isGift === 'boolean'`.
  - Se `item.isGift === true`, exigir `unitPrice === 0` e `price === 0` (rejeitando `invalid-argument` se houver valor monetário diferente de zero).
  - Normalizar `isGift: true` apenas quando marcado (omitir ou manter `false` nos demais itens para compatibilidade com pedidos legados).
  - Quando não for permuta (`!isExchange`) e houver ao menos 1 item marcado com `isGift: true`, exigir que exista **pelo menos 1 item cobrado** (`!i.isGift && i.unitPrice > 0`).
- **RF-2 (UI de Criação e Edição):** Em [NewOrderItemsSelect.tsx](../../../src/app/components/orders/NewOrderItemsSelect.tsx) e [OrderEditForm.tsx](../../../src/app/components/orders/OrderEditForm.tsx):
  - Exibir checkbox **Brinde** por item.
  - Ao marcar **Brinde**, zerar `unitPrice` para `'0,00'` e desabilitar a edição de valor unitário daquele item, exibindo indicação visual `Brinde`.
  - Ao desmarcar **Brinde**, reabilitar o campo de valor unitário.
- **RF-3 (Persistência & Reconstrução):**
  - Atualizar tipos (`OrderItem`, `ProductItem`, `OrderItemLike`), [normalizeOrderItems.ts](../../../src/app/utils/normalizeOrderItems.ts) e [reconstructOrderProducts.ts](../../../src/app/utils/reconstructOrderProducts.ts) para preservar `isGift`.
  - Em [NewOrderDialog.tsx](../../../src/app/components/NewOrderDialog.tsx) e [OrderDetailsDialog.tsx](../../../src/app/components/OrderDetailsDialog.tsx), incluir `(Brinde)` no `productName` para itens marcados e enviar `items` estruturados preservando `isGift: true` mesmo em pedido de 1 item pago + 1 brinde.
- **RF-4 (Nota PDF, Detalhes e WhatsApp):**
  - Em `exportOrderPDF` ([exportPdf.ts](../../../src/app/utils/exportPdf.ts)): quando `order.items` existir, gerar as linhas da tabela da nota a partir de `order.items`, exibindo o item brinde identificado como `(Brinde)` e sem valor monetário (`Brinde` na coluna de valor).
  - Em [OrderInfoView.tsx](../../../src/app/components/orders/OrderInfoView.tsx): exibir badge `Brinde` e rótulo `Brinde` no lugar do subtotal monetário.
  - Em [whatsapp.ts](../../../src/app/utils/whatsapp.ts): formatar itens marcados com `isGift` exibindo `(Brinde)` sem valor monetário.

## Critérios de aceitação

- **CA-1 (RF-1 — Invariantes do Backend):**
  - `assertComplexOrderItems` aceita pedido com item pago + item `{ name, quantity, unitPrice: 0, price: 0, isGift: true }` somando apenas os itens pagos em `price`.
  - `assertComplexOrderItems` **rejeita** (`invalid-argument`) item com `isGift: true` e `unitPrice > 0` ou `price > 0`.
  - `assertComplexOrderItems` **rejeita** (`invalid-argument`) item com `isGift` não booleano (ex.: `'true'`, `1`).
  - `assertComplexOrderItems` **rejeita** (`invalid-argument`) pedido não-permuta que possua `isGift: true` sem nenhum item cobrado (`unitPrice > 0`).
- **CA-2 (RF-2/RF-3 — Criação, Edição & Reconstrução):**
  - Marcar **Brinde** no formulário zera `unitPrice`, não soma ao `totalPrice` e mantém `isGift: true` após normalização e reconstrução na edição.
- **CA-3 (RF-4 — Nota PDF & Visualização):**
  - `exportOrderPDF` renderiza na nota o item pago com valor e o item brinde identificado como `Brinde` (sem valor monetário), mantendo o `Total` exato do pedido.
  - `OrderInfoView` e mensagem de WhatsApp identificam o item como `Brinde` sem exibir `R$ 0,00` enganoso ou cobrar por ele.
- **CA-4 (Qualidade & Ordem de Deploy):**
  - `npm run typecheck` e testes unitários precisos (`assertComplexOrderItems`, `normalizeOrderItems`, `reconstructOrderProducts`, `exportOrderPDF`, `whatsapp`) passam sem relaxamento de asserções.
  - Deploy do backend (`functions` / `orders` e `api/order-tracking.ts`) precede o frontend para evitar rejeição pela whitelist.
