# Onda 3 — Paridade MCP

Status: Implementação concluída; PR pendente. Base: `origin/develop` (`06c6ab0e`).

Ampliar a paridade do MCP com o painel para clientes, pagamentos, precificação, insumos e catálogos. Validar esquemas, preservar as permissões do perfil e os escopos OAuth, proteger o isolamento de tenant e usar valores financeiros em centavos. Conversão de pedidos públicos deve ser transacional, impedir duplicação e validar preços de pedidos legados.

Critérios: campos e ferramentas refletidos no schema e na documentação; operações financeiras e conversões verificadas com testes adversariais; escopos novos sincronizados nas camadas de OAuth e permissões; typecheck e suíte unitária completos aprovados. CRUD de insumos é opcional. Widgets serão avaliados conforme segurança e utilidade; sua ausência deve ser registrada.

Impacto: MCP/ChatGPT tem ferramentas e permissões ampliadas. O Copiloto compartilha `functions/ai/`, mas `functions/ai/schemas.js` e o catálogo de ferramentas Gemini não foram alterados; a mudança de precificação afeta o executor compartilhado apenas quando os argumentos MCP adicionados são informados. `docs/COPILOTO_IA.md` foi revisado e não exige atualização nesta onda.

Validação final após o último apontamento: `npm run typecheck` passou; `npm --prefix functions run lint` passou; `npm run test:unit -- --reporter=dot` passou com 216 arquivos, 2.034 testes aprovados e 1 ignorado; o teste focado de catálogo passou (10 testes); `git diff --check` passou. Nenhum deploy foi executado.

Follow-up da revisão Codex na PR: preservado o percentual de mão de obra proporcional em edições parciais; alinhada a edição delegada de produtos à permissão `storeProducts.edit`; invalidado o cache público ao alterar a vitrine; rejeitada conversão com mais de 10 itens; aplicados/persistidos os percentuais configurados do ateliê quando omitidos; normalizados itens legados da receita antes do recálculo; e limitado a 1.000 caracteres o texto de observações da conversão, priorizando a observação do cliente e mantendo o conteúdo integral no pedido original da lojinha. Este último ajuste afeta a ferramenta MCP de conversão; o Copiloto Gemini não expõe essa operação.

Decisões: não criar CRUD opcional de insumos; não criar widgets de orçamento/pagamento porque schemas MCP cobrem os campos e os widgets existentes têm contratos específicos de pedidos. A interface de permissões `Users.tsx` já consome `McpProfilePermissions`; os tipos existentes aceitam a lista de escopos como `string[]`, portanto a UI foi atualizada no mapa central sem alterações redundantes nesses arquivos.
