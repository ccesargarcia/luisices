# Plano de implementação — soft-delete-financial-metrics

## Abordagem

Adicionar uma classificação financeira explícita ao ledger para soft deletes de pedidos que comprovadamente não receberam pagamento. Manter `isDeletedFromOrders` como marca operacional, preservar o ledger e filtrar apenas vendas anuladas das métricas comerciais. Para registros antigos, usar fallback conservador por status e valores existentes; não executar backfill amplo sem auditoria.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Exclusão backend | `functions/orders/softDeleteOrderCore.js` | Endurecer a detecção de pagamento; comparar pedido e ledger; gravar marcador financeiro na mesma transação; descontar totais somente após validação. |
| Tipos e utilitários | `src/app/types.ts`, `src/app/utils/saleFinancialDisposition.ts` | Campo opcional e predicado compartilhado com fallback estrito para registros legados. |
| Raio X do cliente | `src/app/utils/customerLedgerHistory.ts`, `src/app/pages/Customers.tsx` | Excluir vendas anuladas de histórico métrico, contagem e ticket médio. |
| Ledger e dashboard | `src/hooks/useSalesLedger.ts` | Excluir vendas anuladas de métricas de período e históricas; conservar dados brutos carregados. |
| Relatórios | `src/app/pages/Reports.tsx` | Excluir vendas anuladas de totais, tickets, conversões e listagem analítica. |
| Testes | `tests/unit/customer-ledger-history.test.ts`, novos testes de utilitário, `tests/integration/firebase-regressions.test.ts` | Cobrir legados, pagamentos, divergência, transação, idempotência e negar forja do marcador por cliente. |
| Documentação | spec de ciclo de vida, `docs/FUNCIONALIDADES.md`, índices | Registrar estados separados, impacto Dev/Beta e ausência de efeito em IA. |

## Contratos, dados e compatibilidade

- Campo opcional `isFinanciallyVoided`; campos antigos permanecem válidos.
- Nenhum contrato público ou ferramenta muda.
- Compatibilidade legada: uma linha marcada `isDeletedFromOrders` só é considerada anulada se for não permuta, pendente, pagamento pendente e `paidAmount === 0`. Não inferir a partir do marcador operacional sozinho.
- O registro já removido do usuário pode ser reclassificado apenas após verificar ordem, ledger e eventos; não ajustar novamente os agregados já descontados.
- Dev e Beta usam o mesmo Firebase Dev conforme `docs/VERCEL_BETA_ROUTING.md`; um dataset de validação, sem duplicação.

## Segurança e integridade

- Autorização e ownership: manter as validações atuais de sessão, papel, tenant, atribuição e delete.
- Classificação: se o pedido ou ledger indicar pagamento, divergência ou informação ausente, falhar fechado e preservar histórico/agregados.
- Transações: ler pedido, perfil, ledger e cliente antes de escrever; soft delete, marcador e decremento idempotente na mesma transação.
- CEL: não adicionar lógica às Firestore Rules; campo escrito pelo Admin SDK.
- Ameaça: impedir que order payment `pending` esconda um `paidAmount` positivo e impeça perda/ocultação de recebimento parcial.

## UX e documentação

- UI: nenhuma mudança visual; corrigir apenas os valores e métricas apresentados.
- Docs/specs: atualizar `specs/features/order-lifecycle/spec.md`, `docs/FUNCIONALIDADES.md`, `specs/features/README.md` e, se catalogado, `docs/README.md`.
- Copiloto (Gemini): sem mudança de prompt/ferramentas/dados de entrada; registrar ausência de impacto.
- MCP/ChatGPT: sem mudança de tools/scopes/OAuth; registrar ausência de impacto.
- Paridade: cálculo frontend comum a Dev/Beta; backend Dev é compartilhado pelos dois ambientes.

## Validação e riscos

- `npm run typecheck`.
- `npx vitest run tests/unit/customer-ledger-history.test.ts tests/unit/sale-financial-disposition.test.ts`.
- Emulator: `tests/integration/firebase-regressions.test.ts` para exclusão e agregados; usar os comandos do skill de testes.
- `npm run test:unit -- --reporter=dot` como validação de regressão antes da promoção.
- Risco: histórico legado sem `paidAmount` confiável; fallback não o classifica como anulado.
- Dev/Beta: validar pedido sintético pendente, sem pagamento, uma vez; confirmar ticket/contagens, preservação do ledger e controle de não pagamento parcial.
- Produção: fora do escopo.

## Reversão

Reverter o código reverte as métricas, mas não apaga o marcador aditivo nem o ledger. Se necessário, promover novamente a versão anterior somente em Dev/Beta e manter o registro para correção posterior. Não restaurar agregados com edição manual nem apagar documentos.
