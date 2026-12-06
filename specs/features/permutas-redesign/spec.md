# Spec — Reformulação da Área de Permutas & Parcerias (`permutas-redesign`)

## Problema
A tela [Exchanges.tsx](../../../src/app/pages/Exchanges.tsx) funciona hoje apenas como relatório passivo de pedidos com `isExchange: true`: não possui criação direta (`+ Nova Permuta`), não separa status de produção do status de contrapartida (`Aguardando retorno`, `Parcial`, `Compensada`), não mostra o saldo consolidado por parceiro e usa classes de cor fixas fora do Design System.

## Escopo
- **Lógica de conta-corrente e compensação ([exchanges.ts](../../../src/app/utils/exchanges.ts)):**
  - `getExchangeOrderCompensationStatus(order)`: calcula `'awaiting_return' | 'partial' | 'settled'` considerando valor entregue vs recebido e suporte ao marcador `[Compensada]` em `exchangeNotes` para serviços/divulgação sem necessidade de alterar `firestore.rules`.
  - `buildPartnerExchangeAccounts(orders)`: agrupa permutas por parceiro com `deliveredTotal`, `receivedTotal`, `balance`, `openCount` e `compensationStatus`.
- **Criação direta e registro rápido de retorno:**
  - Suporte a `initialIsExchange` em [NewOrderDialog.tsx](../../../src/app/components/NewOrderDialog.tsx) para botão **`+ Nova Permuta`** em `/permutas`.
  - Modal [ExchangeReturnDialog.tsx](../../../src/app/components/exchanges/ExchangeReturnDialog.tsx) para registrar/atualizar itens ou serviços recebidos (`exchangeItems`), observações e marcação manual de permuta compensada (`[Compensada]`), persistindo via `firebaseOrderService.updateOrder`.
- **Interface `Permutas & Parcerias` ([Exchanges.tsx](../../../src/app/pages/Exchanges.tsx)):**
  - Cabeçalho com `+ Nova Permuta`, `Ocultar valores` (`useHideFinancialValues`), `CSV` e `PDF / Imprimir`.
  - 4 cards KPI (`Em aberto`, `Entregamos`, `Recebemos`, `Saldo das parcerias`) com tokens semânticos do Design System.
  - Filtros por busca, parceiro, status de compensação (`Todas`, `Aguardando retorno`, `Compensadas`) e alternância **Por Parceiro | Lista**.
  - Visão **Por Parceiro** com saldo individual, comparação **O que entregamos** × **Contrapartida**, ação rápida **`Registrar retorno`**, **PDF por parceiro** (*Somente em aberto*, *Somente compensadas* ou *Todas exibidas*) e atalho de **WhatsApp**.

## Critérios de Aceitação
- **CA-1:** O usuário pode abrir `+ Nova Permuta` diretamente em `/permutas` com `isExchange` pré-ativado.
- **CA-2:** O cálculo de compensação classifica corretamente `awaiting_return`, `partial` e `settled` (por valor recebido >= entregue, marcador `[Compensada]`, ou ambos), ignorando pedidos cancelados no saldo.
- **CA-3:** O agrupamento `buildPartnerExchangeAccounts` calcula `deliveredTotal`, `receivedTotal`, `balance` e `openCount` por parceiro corretamente.
- **CA-4:** `Ocultar valores` mascara todos os valores monetários dos KPIs, cards por parceiro e lista.
- **CA-5:** Nenhum contrato de backend (`functions/orders/index.js`), `firestore.rules` ou IA (Copiloto/MCP) é quebrado.

## Impacto em IA
- **Copiloto (Gemini) e MCP/ChatGPT:** sem alteração de ferramentas ou schemas; a lógica nova opera exclusivamente no frontend sobre `Order` existente (`isExchange`, `exchangeItems`, `exchangeNotes`).
