# Plano de implementação — firestore-rules-reengineering

## Abordagem

Restringir as gravações diretas de clientes na coleção `catalogOrders` ao fluxo operacional que o painel realmente precisa. A tela poderá alterar status não convertido e timestamp do servidor. O backend segue como autoridade para criar pedido público e converter, recalculando preços legados e gravando o vínculo de forma transacional e idempotente. A exclusão usa um predicado próprio e a interface reflete essa permissão.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Firestore Rules | `firestore.rules`, match `/catalogOrders/{orderId}` | Helpers separados para gestão, update operacional e exclusão; allowlist de campos/status; impedir alteração cliente de conversão e vínculos. |
| Serviço e tipos | `src/services/firebaseCatalogOrderService.ts`, `src/app/types.ts` | Status operacional exclui `converted`; usar `serverTimestamp()` em updates. |
| Interface | `src/app/pages/StoreOrders.tsx`, `src/app/utils/userPermissions.ts` | Remover ação manual “Convertido”; exibir exclusão apenas a admin, gerente da loja ou permissão `storeProducts.delete`. |
| Regressões | `tests/integration/firebase-regressions.test.ts` | Exercitar updates permitidos e negados, exclusão por papel e conversão repetida/concurrente. |
| Documentação da etapa | `spec.md`, `tasks.md` | Registrar decisões, evidências locais, review obrigatório e confirmação em Dev. |

## Contratos, dados e compatibilidade

- Contratos/API/schema: sem alteração de APIs públicas. O tipo de status persistido continua incluindo `converted`; apenas a operação cliente recebe tipo mais restrito.
- Dados/migração: nenhuma migração; pedidos existentes não são regravados. Pedidos já convertidos permanecem legíveis e não editáveis por cliente.
- Integrações/ambientes: testes de abuso somente em projeto `demo-*` com Emulator; publicação de regras/frontend apenas em Dev após review do Codex e merge. Produção fora do escopo.

## Segurança e integridade

- Autorização e ownership: leitura/update via permissão de gestão de loja; exclusão por admin, permissão ampla `store` ou `storeProducts.delete`. Firestore Rules são autoridade do cliente; UI é apenas affordance.
- Validação/redação/limites: update exige chaves alteradas apenas `status`/ `updatedAt`, status válido e timestamp igual a `request.time`. Criação direta permanece bloqueada.
- Transações/idempotência/valores: conversão continua em backend/Admin SDK, com validação de preços e vínculo idempotente; testar concorrência e replay porque Admin SDK não herda Rules.
- Ameaças/casos de abuso: tentativa de adulterar subtotal/item, forjar status convertido/vínculo, reabrir pedido convertido, anexar campo arbitrário e excluir sem papel.

## UX e documentação

- UI/acessibilidade/design system: mantém componentes existentes; retira opção “Convertido” do seletor manual e oculta exclusão sem autorização. Sem novas cores/elementos.
- Documentação/specs existentes revisadas: `AGENTS.md`, regras Firestore, teste do domínio, `spec.md`, `tasks.md`, guias das skills Firestore, testes, design e documentação.
- Documentação viva a atualizar: esta spec registra a política da coleção, evidências e impacto de integração.
- Índices, exemplos, comandos e links a conferir: manter referências a testes e arquivos ativos; sem mudança de índice geral.
- Copiloto (Gemini): não impactado; nenhuma ferramenta, prompt, schema ou permissão da integração muda. A criação continua no backend confiável.
- MCP/ChatGPT: não impactado no contrato; conversões existentes usam backend/Admin SDK e permanecem sob validação autoritativa e transação.
- Compatibilidade/paridade entre Copiloto e MCP: ambos preservam o uso de backend para conversão; regras do cliente não governam Admin SDK, por isso os testes de idempotência/preço dos caminhos backend permanecem necessários.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes/validações específicas: dois testes unitários de segurança exigidos pela skill Firestore; teste de integração `firebase-regressions.test.ts` no Emulator; suite de integração se viável; revisar diagnósticos CEL e CI do PR.
- Validação manual em Dev: usuário altera status e converte pedido de teste; confirmar que preço e vínculo não podem ser alterados por cliente. Aguardar review do Codex na PR antes de merge e fechamento.
- Risco e mitigação: regra muito estreita pode impedir operações administrativas legítimas; validar a UI e conversão no Emulator e Dev antes de fechar. Exclusão continua destrutiva e limitada a permissões nomeadas.

## Reversão

Reverter a PR remove o estreitamento das Rules e restaura o comportamento anterior; não há migração nem mudança de dados. A remoção da opção manual “Convertido” pode ser revertida separadamente, mas não deve voltar sem resolver o risco de status falso.
