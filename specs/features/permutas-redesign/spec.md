# Spec — Reformulação da Área de Permutas & Parcerias (`permutas-redesign`)

## Problema
A tela [Exchanges.tsx](../../../src/app/pages/Exchanges.tsx) funciona hoje apenas como relatório passivo de pedidos com `isExchange: true`: não possui criação direta (`+ Nova Permuta`), não separa status de produção do status de contrapartida (`Aguardando retorno`, `Parcial`, `Compensada`), não mostra o saldo consolidado por parceiro e usa classes de cor fixas fora do Design System.

## Escopo
- **Modelo de contrapartida (`ExchangeItem` em [types.ts](../../../src/app/types.ts)):**
  - `status?: 'promised' | 'received'` separa o que foi combinado/previsto (`promised`) do que foi efetivamente recebido e confirmado (`received`).
  - `receivedAt?: string | null` registra o carimbo ISO de confirmação do recebimento.
  - Registros legados sem `status` são tratados como **combinados** (não contabilizados como recebidos até confirmação explícita no [ExchangeReturnDialog.tsx](../../../src/app/components/exchanges/ExchangeReturnDialog.tsx)), sem sobrescrever o documento.
  - Validação opcional de `status` (`'promised' | 'received'`) adicionada em [functions/orders/index.js](../../../functions/orders/index.js), mantendo `firestore.rules` inalterado (`exchangeItems` já é permitido).
- **Lógica de conta-corrente e compensação ([exchanges.ts](../../../src/app/utils/exchanges.ts)):**
  - `getExchangePromisedItems` / `getExchangePromisedItemsValue`: itens combinados (incluindo legados sem `status`).
  - `getExchangeReceivedItems` / `getExchangeReceivedItemsValue`: apenas itens confirmados como `received`.
  - `getExchangeOrderCompensationDetail(order)`: calcula `status` (`'awaiting_return' | 'partial' | 'settled'`), `settlementType` (`'none' | 'by_value' | 'manual' | 'cancelled'`), `promisedTotal`, `receivedTotal`, `balance` (`received - delivered`) e `hasUnconfirmedLegacyItems`, distinguindo quitação manual (`[Compensada]`) de compensação por valor.
  - `buildPartnerExchangeAccounts(orders)`: agrupa permutas por parceiro com `deliveredTotal`, `promisedTotal`, `receivedTotal`, `balance`, `openCount`, `compensationStatus` e `settlementType`.
- **Isolamento financeiro ([saleFinancialDisposition.ts](../../../src/app/utils/saleFinancialDisposition.ts), [useSalesLedger.ts](../../../src/hooks/useSalesLedger.ts)):**
  - `isMonetarySale` exclui permutas (`isExchange === true`), cancelados e anulados financeiros de receita, recebimentos, contas a receber e ticket médio monetário.
  - Na UI de pedidos ([OrderInfoView.tsx](../../../src/app/components/orders/OrderInfoView.tsx), [OrderTable.tsx](../../../src/app/components/OrderTable.tsx)), exibe `Permuta — sem cobrança monetária` / badge `Permuta` no lugar de `Pago — R$ 0,00`.
- **Criação direta e registro rápido de retorno:**
  - Suporte a `initialIsExchange` em [NewOrderDialog.tsx](../../../src/app/components/NewOrderDialog.tsx) para botão **`+ Nova Permuta`** em `/permutas`, gravando novos itens com `status: 'promised'`.
  - Modal [ExchangeReturnDialog.tsx](../../../src/app/components/exchanges/ExchangeReturnDialog.tsx) permite separar/confirmar recebimento item a item e marcar quitação manual sem alterar o status de produção do pedido.
  - [OrderDetailsDialog.tsx](../../../src/app/components/OrderDetailsDialog.tsx) preserva `status` e `receivedAt` ao editar outros campos do pedido.
- **Interface `Permutas & Parcerias` ([Exchanges.tsx](../../../src/app/pages/Exchanges.tsx)):**
  - Cabeçalho com `+ Nova Permuta`, `Ocultar valores` (`useHideFinancialValues`), `CSV` e `PDF / Imprimir` (com seções/colunas separadas para combinados e recebidos).
  - 4 cards KPI (`Em aberto` respeitando os filtros aplicados, `Entregamos`, `Recebemos` com confirmado + combinado separado, `Saldo das parcerias`).

## Critérios de Aceitação
- **CA-1:** O usuário pode abrir `+ Nova Permuta` diretamente em `/permutas` com `isExchange` pré-ativado; itens iniciais são gravados como `promised`.
- **CA-2:** O cálculo de compensação classifica corretamente `awaiting_return`, `partial`, `settled` (`by_value` ou `manual`) e `cancelled`, ignorando pedidos cancelados no saldo e não contando itens `promised`/legados como recebidos.
- **CA-3:** O agrupamento `buildPartnerExchangeAccounts` calcula `deliveredTotal`, `promisedTotal`, `receivedTotal`, `balance` e `openCount` por parceiro corretamente.
- **CA-4:** `Ocultar valores` mascara todos os valores monetários dos KPIs, cards por parceiro e lista.
- **CA-5:** Permutas não afetam receita, recebimentos, contas a receber nem ticket médio monetário; pedidos exibem `Permuta — sem cobrança monetária`.
- **CA-6:** A validação de `exchangeItems[].status` em `functions/orders/index.js` aceita `undefined`, `'promised'` ou `'received'`; `firestore.rules` e contratos MCP/Copiloto permanecem compatíveis.

## Impacto em IA
- **Copiloto (Gemini) e MCP/ChatGPT:** sem alteração de ferramentas ou schemas; a validação opcional de `exchangeItems[].status` em `functions/orders/index.js` é retrocompatível com clientes atuais.
