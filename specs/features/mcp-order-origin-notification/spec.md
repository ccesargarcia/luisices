# Origem autenticada nos avisos de pedidos MCP

- **ID:** `mcp-order-origin-notification`
- **Status:** Em andamento
- **Responsável:** Não definido
- **Atualizado em:** 2026-12-01
- **Referências:** `functions/mcp/auth.js`, `functions/mcp/oauth.js`, `functions/mcp/endpoint.js`, `functions/ai/tools.js`, `src/contexts/OrdersContext.tsx`

## Problema e contexto

O backend gravava `source: 'chatgpt-mcp'` em todo pedido criado pela ferramenta MCP, e o painel exibia “via ChatGPT”. Assim, uma chamada via `curl` com chave estática ou outro cliente OAuth também aparecia como ChatGPT. O popup não tinha origem confiável para distinguir essas credenciais.

## Objetivos

- Registrar no pedido a classe da credencial MCP autenticada pelo servidor.
- Exibir no aviso a classe identificada: conector ChatGPT, chave de API ou cliente MCP externo.
- Entregar o mesmo comportamento no código compartilhado dos ambientes Beta e Dev.

## Fora de escopo

- Identificar o executável HTTP usado quando mais de um programa compartilha a mesma credencial.
- Alterar autorização, escopos, protocolo MCP, payload público de `create_order` ou rotas de deploy.
- Publicar ou promover a mudança em Beta, Dev ou produção.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Cliente OAuth ChatGPT | Criar pedido dentro dos escopos concedidos | Origem determinada pela identidade OAuth/callback validado; campos de entrada não definem a origem |
| Cliente com chave API estática | Criar pedido dentro dos escopos concedidos | Marcado como `mcp-api-key`; não é rotulado como ChatGPT |
| Outro cliente OAuth MCP | Criar pedido dentro dos escopos concedidos | Marcado como `mcp-external` |
| Painel | Exibir aviso com a origem persistida | Não infere origem a partir de tags nem `User-Agent` |

## Requisitos funcionais

- **RF-1:** A autenticação MCP deve derivar a origem somente dos dados da credencial validada.
- **RF-2:** `create_order` deve gravar a origem no pedido e no ledger, mantendo o mesmo valor nos dois registros e na tag de origem.
- **RF-3:** O popup deve exibir “conector ChatGPT”, “chave de API” ou “cliente MCP externo” conforme o valor persistido; pedidos antigos com `chatgpt` continuam reconhecidos.
- **RF-4:** A classificação nova não deve confiar em `User-Agent`, tags nem campos enviados pelo cliente. A tag legada só é considerada quando o pedido não tem `source`.
- **RF-5:** O deploy compartilhado deve manter o comportamento disponível para Beta e Dev quando cada ambiente publicar esse SHA.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** Uma credencial OAuth reconhecida como ChatGPT cria pedido com `source: 'chatgpt-mcp'`.
- **CA-2 (RF-1/RF-2):** Uma chave estática cria pedido com `source: 'mcp-api-key'`; outro OAuth cria pedido com `source: 'mcp-external'`.
- **CA-3 (RF-3):** Ao receber cada um desses documentos após a carga inicial, o painel exibe o rótulo correspondente.
- **CA-4 (RF-4):** Um `User-Agent` ou tag que mencione ChatGPT não transforma uma credencial externa com `source` explícito em origem ChatGPT.
- **CA-5 (RF-5):** Nenhum domínio, workflow ou ambiente é alterado por esta mudança local; os ambientes recebem a alteração apenas nos respectivos deploys.

## Requisitos não funcionais e integridade

- Segurança/privacidade: preservar validação OAuth/chave existente; não registrar tokens nem cabeçalhos de autenticação no pedido.
- Integridade/idempotência: não mudar a chave de idempotência nem os efeitos transacionais; pedido e ledger persistem a mesma origem.
- Acessibilidade/desempenho/observabilidade: reutilizar o toast existente, sem nova consulta ou dependência.
- Compatibilidade de API/dados: adicionar valores ao campo `source`; documentos antigos continuam legíveis.

## Erros e casos-limite

- OAuth externo não reconhecido é classificado como `mcp-external`.
- `curl` com a credencial OAuth ChatGPT é identificado como conector ChatGPT; o backend não consegue provar qual executável usou uma credencial compartilhada.
- Chamadas sem metadado OAuth de cliente ou com dados inesperados caem em `mcp-external` no endpoint autenticado.
- Pedidos criados por chamadas internas legadas do executor mantêm o rótulo legado ChatGPT até serem encaminhadas pelo endpoint autenticado.

## Dados e contratos afetados

- Firestore: `orders/{orderId}.source`, `salesLedger/{orderId}.source` e tag automática de origem.
- OAuth: o contexto interno autenticado expõe tipo de credencial e `clientId` para classificar a chamada; sem alteração no schema OAuth público.
- UI: `OrdersContext` usa somente `source` persistido para o aviso.

## Impacto na documentação

- Guias/specs revisados: `docs/INTEGRACAO_CHATGPT_MCP.md`, `docs/FUNCIONALIDADES.md`, baseline do ciclo de pedido e este catálogo.
- Documentação que precisará ser atualizada: manual MCP e funcionalidades para explicar rótulos e limite de credenciais compartilhadas.
- Copiloto (Gemini): sem impacto; o executor da ferramenta `create_order` é chamado pelo endpoint MCP e a mudança só acrescenta metadado confiável de credencial.
- MCP/ChatGPT: impactado no metadado persistido e no aviso do painel; argumentos, resposta, OAuth, escopos e idempotência permanecem iguais.
- Diferenças de comportamento Copiloto/MCP a preservar ou alterar: origem específica é anexada no limite de autenticação MCP; não inferir nem alterar a origem do Copiloto.

## Decisões e dúvidas

- **Confirmado:** distinguir credenciais, não o binário que executou a chamada; cabeçalhos e payload são falsificáveis.
- **Confirmado:** ChatGPT é reconhecido pelo `clientId` interno ou callback OAuth oficial armazenado; os nomes declarados pelo cliente OAuth não são usados como identidade.
- **Proposto:** valores novos `mcp-api-key` e `mcp-external` no campo `source`.
- **Em aberto:** validação visual autenticada após publicação em Beta e Dev.

## Validação

- `npm run typecheck` (obrigatório pelo repositório).
- Revisão estática dos dois caminhos MCP (JSON-RPC e REST/OpenAPI), transação pedido/ledger e rótulos do popup.
- Testes MCP existentes não foram executados nesta etapa.

## Evidências de conclusão

- Implementação local em andamento; typecheck e validação pós-deploy ainda pendentes.
