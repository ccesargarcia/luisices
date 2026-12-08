# Métricas de pedidos removidos e anulados

- **ID:** `soft-delete-financial-metrics`
- **Status:** Em andamento
- **Responsável:** Luisices
- **Atualizado em:** 2026-12-08
- **Referências:** `functions/orders/softDeleteOrderCore.js`; `src/app/utils/saleFinancialDisposition.ts`; `src/app/utils/customerLedgerHistory.ts`; `src/hooks/useSalesLedger.ts`; `src/app/pages/Reports.tsx`; `specs/features/order-lifecycle/spec.md`.

## Problema e contexto

Foi observado em Dev que um pedido pendente, sem pagamento e removido da operação continuou contribuindo para o ticket médio do cliente. O backend preserva o `salesLedger` e marca `isDeletedFromOrders`; as métricas de cliente e relatórios não excluíam essa linha. O backend também ajusta agregados do cliente nesse caminho, de modo que a tela podia divergir do cadastro.

`isDeletedFromOrders` significa remoção da visão operacional e pode existir em vendas pagas ou concluídas que devem continuar no histórico financeiro. Portanto, não é um marcador suficiente para excluir toda venda removida das métricas.

## Objetivos

- Tirar pedidos removidos, pendentes e sem recebimento das métricas operacionais/comerciais.
- Preservar o registro do ledger para auditoria.
- Manter vendas com pagamento parcial/total ou concluídas no histórico financeiro, mesmo quando removidas da operação.
- Evitar descontar agregados do cliente quando houver pagamento ou inconsistência entre pedido e ledger.

## Fora de escopo

- Exclusão física de vendas ou migração ampla de dados em Produção.
- Alteração de ferramentas, escopos ou contratos MCP/Copiloto.
- Alteração de regras do Firestore sem necessidade comprovada.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Proprietário/admin autorizado | Remover pedido pela operação existente. | Backend valida sessão, tenant e permissão de exclusão; cliente não define a classificação financeira. |
| Painel e relatórios | Consultar métricas calculadas do ledger. | Linhas anuladas não entram em indicadores comerciais; ledger continua preservado. |

## Requisitos funcionais

- **RF-1:** o backend marca como financeiramente anulado apenas pedido pendente, não permuta e sem valor efetivamente recebido; verifica também o estado financeiro espelhado no ledger quando ele existe.
- **RF-2:** ledger divergente, com campos financeiros ausentes ou com pagamento registrado impede a anulação e o desconto dos agregados.
- **RF-3:** `isDeletedFromOrders` e `isFinanciallyVoided` têm semânticas distintas; preservar ledger e distinguir remoção operacional de anulação financeira.
- **RF-4:** métricas de cliente, dashboard e relatórios excluem pedidos financeiramente anulados, mas preservam registros removidos e pagos/concluídos.
- **RF-5:** dados antigos sem o novo marcador usam uma compatibilidade conservadora baseada em remoção operacional, status pendente, pagamento pendente, zero pago e não permuta.
- **RF-6:** retry de exclusão não reaplica ajuste de cliente nem nova anulação.

## Critérios de aceitação

- **CA-1 (RF-1):** pedido pendente sem recebimento removido grava `isDeletedFromOrders=true` e `isFinanciallyVoided=true`; ledger permanece existente.
- **CA-2 (RF-2):** pedido com pagamento positivo, histórico financeiro, ledger divergente ou status financeiro insuficiente não recebe o marcador de anulação e não reduz agregados.
- **CA-3 (RF-3):** remoção de venda paga/concluída não apaga seu valor do histórico financeiro.
- **CA-4 (RF-4, RF-5):** pedido legado removido, pendente e com pagamento pendente/zero não eleva ticket médio, volume ou valor em produção; vendas pagas removidas continuam computadas.
- **CA-5 (RF-6):** repetir a exclusão não altera novamente o documento do cliente nem o ledger.
- **CA-6:** Dev e Beta exibem as mesmas métricas para o mesmo conjunto de dados; Produção permanece inalterada.
- **CA-7:** tentativa de gravar `isFinanciallyVoided` diretamente pelo SDK do cliente é negada pelas Rules.
- **CA-8:** quando o backend mantém o registro financeiro por pagamento, permuta ou divergência/inconsistência, grava `isFinanciallyVoided=false`; esse valor explícito prevalece sobre a inferência legada.

## Requisitos não funcionais e integridade

- Segurança/privacidade: classificação financeira é feita pelo backend; isolamento multi-tenant e autorização existentes permanecem.
- Integridade/idempotência: transação mantém pedido, ledger e agregados atômicos; valores continuam em centavos inteiros.
- Compatibilidade de API/dados: campo opcional aditivo; documentos antigos continuam legíveis.
- Rules/CEL: não ampliar expressões de regras; mutação do campo é pelo Admin SDK.

## Erros e casos-limite

- Pedido permutado ou concluído.
- Pagamento `partial`/`paid`, `paidAmount` positivo, histórico de pagamento com atividade, ou payment status divergente.
- Ledger ausente: dados do pedido podem ajustar agregado vinculado, sem criar ledger de auditoria incompleto.
- Ledger existente divergente ou incompleto: preservar para revisão e não ajustar agregado.
- Cliente inexistente ou de outro tenant.
- Pedido já removido: resposta idempotente sem repetir efeitos.

## Dados e contratos afetados

- `salesLedger/{orderId}.isFinanciallyVoided` (booleano opcional), além do marcador operacional existente `isDeletedFromOrders`.
- `customers/{customerId}.totalOrders` e `totalSpent` apenas para a elegibilidade validada existente.
- Sem mudança no contrato de callables, gateway, MCP ou Copiloto.

## Impacto na documentação

- Guias/specs revisados: `specs/features/order-lifecycle/spec.md`, `docs/FUNCIONALIDADES.md`, auditoria do ledger e fontes de implementação.
- Documentação a atualizar: ciclo de vida, funcionalidade de clientes e catálogo de specs.
- Índices afetados: `specs/features/README.md`, `docs/README.md` se a spec passar a ser indexada ali.
- Copiloto (Gemini): não impactado; nenhuma ferramenta, prompt ou capacidade muda.
- MCP/ChatGPT: não impactado; nenhuma tool, escopo ou contrato muda.
- Diferenças Copiloto/MCP: não aplicável.

## Decisões e dúvidas

- **Confirmado:** pedidos excluídos continuam no ledger; métricas atuais não filtram uniformemente o novo estado.
- **Proposto:** `isFinanciallyVoided` identifica explicitamente pedido removido antes de recebimento; compatibilidade legada usa apenas evidência estrita presente no ledger.
- **Em aberto:** registros históricos com dados incompletos devem permanecer contabilizados até conferência, sem backfill amplo automático.

## Validação

- `npm run typecheck`.
- Testes focados de métricas e Emulator para a transação de soft delete.
- Testes unitários relevantes para cálculos de ledger/relatórios.
- Após merge em `develop`, validar um pedido sintético não pago em Dev; Beta compartilha Firebase Dev. Não testar nem publicar em Produção.

## Evidências de conclusão

- `npm run typecheck`: passou.
- Testes focados: 15 passaram.
- `npm run test:unit -- --reporter=dot`: 219 arquivos passaram, 2.061 testes passaram e 1 foi ignorado.
- Firestore/Storage Emulator, `tests/integration/firebase-regressions.test.ts`: 43 passaram, incluindo negação de escrita direta do marcador.
- `npm --prefix functions run lint`: passou (118 arquivos JavaScript verificados).
- Dev/Beta e PR ainda pendentes; nenhuma publicação desta correção foi feita.
