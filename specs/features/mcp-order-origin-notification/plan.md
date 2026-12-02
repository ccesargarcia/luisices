# Plano de implementação — mcp-order-origin-notification

## Abordagem

Derivar uma classe de origem no resultado da autenticação OAuth ou da chave estática, propagá-la somente no contexto interno da execução MCP e persistir o valor validado junto ao pedido e ledger. O frontend traduz os valores conhecidos em rótulos no toast.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Autenticação MCP | `functions/mcp/auth.js`, `functions/mcp/oauth.js` | Anexar `authType`, `clientId` e classe confiável da credencial |
| Execução de ferramentas | `functions/mcp/endpoint.js`, `functions/ai/tools.js` | Propagar a classe em REST e JSON-RPC e persistir no pedido/ledger |
| Popup e tipo de pedido | `src/contexts/OrdersContext.tsx`, `src/app/types.ts` | Exibir os rótulos e declarar valores novos de `source` |
| Contrato MCP e guias | `functions/mcp/openapi.js`, `docs/INTEGRACAO_CHATGPT_MCP.md`, `docs/FUNCIONALIDADES.md` | Documentar que a tag acompanha a credencial verificada |

## Contratos, dados e compatibilidade

- Contratos/API/schema: argumentos e respostas MCP permanecem inalterados; descrição OpenAPI esclarece a tag gerada pelo servidor.
- Dados/migração: sem migração; documentos antigos continuam com seus valores de `source`.
- Integrações/ambientes: alteração no código compartilhado, aplicável aos projetos Beta e Dev por seus deploys normais separados; nenhuma publicação nesta tarefa.

## Segurança e integridade

- Autorização e ownership: reutilizar `validateMcpRequest` e `validateOAuthAccessToken`; não alterar escopos ou ownership.
- Validação/redação/limites: derivar origem da credencial autenticada; descartar como sinal `User-Agent`, `Origin`, tags e argumento do pedido.
- Transações/idempotência/valores: manter `orders` e `salesLedger` na mesma transação e usar idempotência existente.
- Ameaças/casos de abuso: nome/callback declarados por clientes dinâmicos não bastam; reconhecer o callback OAuth oficial exato, caso contrário usar `mcp-external`.

## UX e documentação

- UI/acessibilidade/design system: substituir texto fixo do toast por rótulo e ícone existentes; sem nova superfície interativa ou cor.
- Documentação/specs existentes revisadas: manual MCP, funcionalidades, lifecycle baseline e catálogo de specs.
- Documentação viva a atualizar: manual MCP e inventário de funcionalidades com categorias e limitação de credenciais compartilhadas.
- Copiloto (Gemini): sem impacto; não chama o caminho de autenticação MCP observado para `create_order`.
- MCP/ChatGPT: impactado no campo interno `source` e na descrição de tag gerada; escopos, OAuth público, tenant e idempotência não mudam.
- Compatibilidade/paridade entre Copiloto e MCP: não atribuir rótulos MCP ao Copiloto.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes/validações específicas: revisão dos ramos OAuth/API key e JSON-RPC/REST; suíte existente não será executada nesta etapa.
- Risco e mitigação: chamadas `curl` com OAuth ChatGPT compartilham identidade do conector e serão rotuladas pelo cliente OAuth, sem alegar detectar o executável.

## Reversão

Reverter os commits restaura o `source: 'chatgpt-mcp'` e popup original. Os valores novos já gravados permanecem compatíveis com o campo `source` string; não precisam de migração.
