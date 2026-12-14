# Autosserviço de integrações OAuth/MCP

- **ID:** `mcp-oauth-self-service-integrations`
- **Status:** Em revisão
- **Responsável:** Não definido
- **Atualizado em:** 2026-12-14
- **Referências:** `functions/mcp/oauth.js`, `functions/mcp/constants.js`, `src/app/pages/Settings.tsx`, `src/app/components/settings/McpSettingsSection.tsx`, `src/app/routes.tsx` (rota `/oauth-consent`), `docs/INTEGRACAO_CHATGPT_MCP.md`

## Problema e contexto

O servidor MCP do Luisices já suporta o fluxo OAuth completo com registro dinâmico de cliente (RFC 7591, `POST /oauth/register`), corrigido no PR #341 para aceitar metadados padrão (`scope`, `client_uri`, `logo_uri`, `contacts`, `tos_uri`, `policy_uri`, `software_id`, `software_version`, `application_type`) e validado em Dev em 2026-12-14.

Ferramentas modernas descobrem os metadados (`/.well-known/oauth-protected-resource` e `/.well-known/oauth-authorization-server`), registram-se sozinhas e mandam o usuário para a tela de consentimento (`/oauth-consent`). Para o usuário, o `client_id` não existe como conceito.

O problema são as ferramentas que **não** fazem registro dinâmico e pedem um `client_id` colado manualmente (foi o caso da tela de conexão do Muse em 2026-12-14). Hoje não há lugar no Luisices para o usuário gerar esse ID, ver quais clientes existem em seu nome, nem desativar um cliente sem acesso direto ao Firestore (`oauthClients`). A alternativa atual é alguém com acesso técnico chamar o endpoint de registro por fora, sem vínculo com o usuário e sem governança.

## Objetivos

- Permitir que o usuário logado gere um `client_id` OAuth em autosserviço, em poucos cliques, para ferramentas sem registro dinâmico.
- Vincular cada cliente manual ao usuário/tenant que o criou, com origem e data registradas.
- Permitir listar e desativar/revogar os próprios clientes, com revogação dos tokens associados.
- Reaproveitar as validações e escopos existentes (`MCP_SCOPES`, `getEffectiveUserScopes`, validação de redirect), sem criar um segundo modelo de autorização.

## Fora de escopo

- Substituir o registro dinâmico: ele continua sendo o caminho principal de conexão; esta página é o plano B e o painel de governança do próprio usuário.
- Client secret: clientes continuam públicos (`token_endpoint_auth_method: none`) com PKCE S256 obrigatório, como hoje.
- Tela admin global (ver/gerenciar clientes de todos os usuários/tenants).
- Exibir último uso por cliente e expiração configurável de tokens por cliente (futuro, ver seção própria).
- Alterar o fluxo de consentimento, o protocolo MCP ou os escopos existentes.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Dono/admin (`role: admin` ou dono do tenant) | Gerar, listar e desativar os próprios clientes; escolher qualquer escopo que o perfil pode conceder | Escopos `requiresAdmin` (`financial:read`, `team:read`) só para admin, como hoje |
| Usuário comum (`role: user`) | Idem, dentro dos escopos do perfil | Sem escopos `requiresAdmin` |
| Funcionário | **Decisão pendente do Caio** (ver Perguntas abertas) | Se permitido, somente com `permissions.mcpAccess !== false` e escopos limitados por `getEffectiveUserScopes` e `moduleAllowsMcpScope` |
| Ferramenta externa | Usar o `client_id` gerado no fluxo OAuth normal | Continua precisando do consentimento do usuário e do PKCE; o ID sozinho não concede acesso |

## Requisitos funcionais

### Página e navegação

- **RF-1:** A página fica em Configurações, como subseção “Integrações” dentro da seção MCP existente (`McpSettingsSection`, que já gerencia chaves de API e sessões MCP), sem nova rota de topo. Se a seção crescer demais, a implementação pode extrair um componente próprio (`OAuthIntegrationsSection`) montado em `Settings.tsx` ao lado da seção MCP.
- **RF-2:** A página explica em uma frase a diferença entre conexão automática (registro dinâmico, recomendado) e geração manual de `client_id` (para ferramentas que pedem o ID).

### Gerar cliente

- **RF-3:** O usuário escolhe a ferramenta em uma lista de presets conhecidos, cada um com nome e redirect URI pré-preenchidos:
  - Muse — `https://agent.meta.ai/api/hatch/oauth/callback`
  - ChatGPT — `https://chatgpt.com/aip/g-mcp/oauth/callback`
  - Outra ferramenta — nome livre (até 120 caracteres, mesma regra do registro) e redirect URI colado pelo usuário.
- **RF-4:** O redirect URI é validado com a mesma regra atual (`validRedirectUri`): HTTPS obrigatório, HTTP somente em loopback com porta, sem credenciais, sem fragmento, até 2048 caracteres. Erro de validação é exibido no formulário, sem criar cliente.
- **RF-5:** O usuário escolhe os escopos em checkboxes agrupados por módulo (`module` de `MCP_SCOPES`: Pedidos & Produção, Clientes, Financeiro de Pedidos, Precificação & Orçamentos, etc.), exibindo `label` e `description` de cada escopo. O padrão pré-selecionado é **somente leitura** (escopos `*:read` e equivalentes de consulta que o perfil pode conceder); escopos de escrita nascem desmarcados.
- **RF-6:** Escopos que o perfil não pode conceder (ex.: `requiresAdmin` para não-admin, ou fora de `permissions.mcpScopes`/`moduleAllowsMcpScope`) aparecem desabilitados com explicação, nunca apenas ocultos sem motivo. A validação definitiva é sempre no backend.
- **RF-7:** Ao confirmar, o backend cria o cliente e a página exibe o `client_id` gerado com botão de copiar e instrução curta de onde colar na ferramenta. Não há segredo para exibir.
- **RF-8:** Limite de clientes manuais ativos por usuário (proposta: 10; valor final é decisão pendente). Ao atingir o limite, a página orienta desativar um cliente antigo.

### Listar e desativar

- **RF-9:** A página lista os clientes do usuário (manuais e, quando houver vínculo, dinâmicos): nome, origem (manual/dinâmico), escopos, redirect URIs, criado em, estado (ativo/desativado/expirado sem uso).
- **RF-10:** Desativar um cliente pede confirmação explicando o efeito (a ferramenta perde acesso imediatamente) e executa a revogação descrita em RF-13.
- **RF-11:** Cliente desativado não pode ser reativado pela página na primeira versão; gerar um novo é o caminho. (Reativação pode ser avaliada depois; ver Perguntas abertas.)

### Backend

- **RF-12 (decisão de desenho):** Criar endpoint autenticado novo (ex.: callable ou rota autenticada `POST /oauth/clients` no mesmo gateway MCP), em vez de a página chamar o `/oauth/register` público. Justificativa:
  - O `/oauth/register` é público e anônimo por desenho (RFC 7591); ele não sabe quem é o usuário, então não consegue gravar vínculo, aplicar limite por usuário nem limitar escopos ao perfil de quem gera.
  - O endpoint autenticado recebe o ID token Firebase (mesmo padrão do consentimento em `handleOAuthAuthorize`), resolve o perfil, aplica `getEffectiveUserScopes` sobre os escopos pedidos e grava o vínculo.
  - A lógica de validação/criação é compartilhada: extrair de `handleOAuthRegister` uma função interna de criação de cliente reutilizada pelos dois caminhos, para as regras não divergirem.
- **RF-13:** Desativar grava `enabled: false` no cliente e revoga os tokens/sessões associados (`oauthAccessTokens`, `oauthRefreshTokens`, sessões MCP do cliente: `revoked: true`/`active: false`). Hoje `enabled: false` já bloqueia authorize, token, refresh e uso do access token; a revogação explícita evita depender só dessa checagem e deixa a auditoria clara.
- **RF-14:** Listagem retorna somente clientes do usuário autenticado (filtro por `ownerUserId`), nunca clientes de outro usuário/tenant.
- **RF-15:** Os escopos gravados no cliente manual são um **teto**, não apenas um registro: no consentimento, na emissão do token e no refresh, os escopos efetivos são a interseção de (escopos solicitados) ∩ (escopos do cliente) ∩ (escopos que o perfil pode conceder). Hoje o fluxo aplica somente `getEffectiveUserScopes(requestedScopes, profile)`, sem consultar `client.scope`; sem esta exigência, uma ferramenta poderia pedir escopo de escrita permitido pelo perfil e recebê-lo mesmo com cliente gerado somente leitura. Cliente dinâmico legado sem `scope` gravado mantém o comportamento atual (sem teto de cliente); cliente dinâmico com `scope` gravado também respeita o teto.

## Dados e contratos afetados

Novos campos em `oauthClients/{clientId}` (todos opcionais para compatibilidade):

| Campo | Tipo | Descrição |
|---|---|---|
| `ownerUserId` | string | Usuário que gerou o cliente manualmente; ausente em clientes dinâmicos legados |
| `ownerTenantId` | string | Tenant do dono no momento da criação, quando aplicável ao modelo atual |
| `origin` | `'manual' \| 'dynamic'` | Como o cliente foi criado; ausente equivale a `dynamic` legado |
| `createdBy` | string | UID de quem criou (igual a `ownerUserId` na primeira versão; separado para permitir criação por admin em nome de outro no futuro) |
| `scope` | string | Escopos concedidos ao cliente, normalizados (o registro dinâmico já grava quando informado) |
| `lastUsedAt` | timestamp | Futuro; não exigido nesta spec |

- Compatibilidade/migração: clientes dinâmicos existentes não têm dono e continuam funcionando exatamente como hoje; nenhuma migração obrigatória. Eles simplesmente não aparecem na lista de nenhum usuário até que um vínculo seja estabelecido (ver Perguntas abertas sobre vincular no primeiro consentimento).
- Expiração de cliente manual nunca usado: cliente manual que nunca completar um fluxo de autorização expira após um prazo (proposta: 30 dias; decisão pendente), via `expiresAt` já existente no documento (hoje gravado como `0` = sem expiração no registro dinâmico) e checagem no authorize/token. Cliente já usado não expira por essa regra.
- Firestore Rules: `oauthClients` continua acessível somente pelo backend; a página fala apenas com o endpoint autenticado, nunca lê/escreve a coleção direto do cliente.

## Segurança

- **Quem pode usar:** usuário autenticado com perfil ativo e `permissions.mcpAccess !== false` (mesma trava do consentimento). Funcionário: decisão pendente do Caio.
- **Escopos:** o conjunto gravado no cliente é a interseção do pedido com o que o perfil pode conceder (`getEffectiveUserScopes`), incluindo `requiresAdmin`, `permissions.mcpScopes` e `moduleAllowsMcpScope`. No consentimento e no token, a interseção é reaplicada como hoje, então reduzir permissão do perfil reduz o acesso efetivo mesmo sem tocar no cliente.
- **Redirect arbitrário:** risco principal de gerar cliente manual é registrar redirect de terceiro e induzir consentimento. Mitigações: validação idêntica à atual, presets para ferramentas conhecidas, aviso visual quando o redirect é manual/fora dos presets, e o consentimento continua exibindo nome do cliente e escopos antes de autorizar. O `client_id` sozinho, sem consentimento e sem PKCE, não concede acesso.
- **Escopo amplo:** padrão somente leitura, escrita desmarcada, escopos sensíveis (`financial:read`, `team:read`) destacados. A página mostra um resumo em linguagem simples do que a ferramenta poderá fazer antes de gerar.
- **Rate limit:** reaproveitar o rate limit existente do registro (`register`, 60/hora por IP) e adicionar limite por usuário no endpoint autenticado (proposta: 10 criações/hora), além do teto de clientes ativos (RF-8).
- **Auditoria:** registrar criação e desativação (quem, quando, cliente, escopos, origem) no mecanismo de auditoria MCP existente (`McpAuditLog`/equivalente), sem gravar tokens.
- **Sem segredo:** nada de client secret novo; não exibir nem logar tokens na página ou no endpoint.

## Critérios de aceitação

- **CA-1 (RF-3/RF-7):** Usuário logado gera cliente pelo preset Muse e recebe um `client_id` no formato `client_<24 hex>`, copiável, com documento em `oauthClients` contendo `origin: 'manual'`, `ownerUserId` e escopos escolhidos.
- **CA-2 (RF-4):** Redirect `http://` fora de loopback, com fragmento ou com credenciais é recusado com erro no formulário e nenhum cliente é criado.
- **CA-3 (RF-5/RF-6):** Formulário abre com somente leitura pré-selecionado; usuário não-admin não consegue selecionar nem gravar `financial:read`/`team:read`, mesmo forjando a requisição ao endpoint (backend recusa ou reduz, com erro claro).
- **CA-4 (RF-9/RF-14):** A lista mostra somente clientes do usuário autenticado; cliente de outro usuário não aparece nem pode ser desativado por ele (endpoint retorna 403/404).
- **CA-5 (RF-10/RF-13):** Após desativar, novo authorize com esse `client_id` falha, refresh falha e access token previamente emitido é recusado; sessões do cliente constam revogadas.
- **CA-6 (compatibilidade):** Cliente dinâmico legado sem dono continua conectando normalmente após a mudança; registro dinâmico público segue inalterado.
- **CA-7 (expiração):** Cliente manual nunca usado além do prazo definido não autoriza mais e aparece como expirado na lista; cliente já usado não é afetado.
- **CA-8 (RF-15):** Cliente manual gerado somente leitura, com ferramenta solicitando também escopo de escrita permitido pelo perfil, resulta em token somente com os escopos de leitura do cliente (ou recusa, se nenhum escopo restar); o mesmo vale no refresh. Cliente dinâmico legado sem `scope` continua como hoje.
- **CA-9 (fluxo completo em Dev):** Gerar cliente na página em Dev, conectar uma ferramenta com esse ID (consentimento + token), chamar uma tool de leitura com sucesso, desativar na página e confirmar que a chamada seguinte falha.

## Plano de testes

- Unitários (padrão de `tests/unit/mcp-oauth-security.test.ts`):
  - Endpoint autenticado: sem token, perfil inativo e `mcpAccess: false` recusam; escopo fora do perfil recusa/reduz; redirect inválido recusa; limite por usuário e teto de ativos recusam; criação grava vínculo e origem.
  - Desativação: somente dono desativa; revoga tokens/sessões; cliente desativado falha em authorize/token/refresh/uso.
  - Expiração de manual nunca usado e não-expiração de cliente usado.
  - Teto de escopos do cliente (RF-15): consentimento, emissão e refresh intersectam com `client.scope`; cliente somente leitura nunca emite token com escrita, mesmo se o perfil permitir; legado sem `scope` não muda.
  - Regressão do registro dinâmico público (testes existentes continuam verdes).
- E2E em Dev (manual ou automatizado, conforme cobertura atual): fluxo gerar → conectar → ler → desativar do CA-9, incluindo preset e redirect manual.
- Validação em Dev antes de promover, com review do Codex sem achados novos, conforme regra do projeto.

## Fora de escopo / futuro

- Tela admin global de clientes OAuth (todos os usuários/tenants).
- Exibir último uso, total de chamadas e expiração de tokens por cliente na página.
- Reativar cliente desativado; editar escopos/redirect de cliente existente (gerar novo é o caminho).
- Vincular automaticamente clientes dinâmicos ao usuário no primeiro consentimento (avaliar; ver Perguntas abertas).
- Presets adicionais de ferramentas conforme demanda.

## Impacto na documentação

- Atualizar `docs/INTEGRACAO_CHATGPT_MCP.md` (ou guia MCP equivalente) com o caminho manual de geração de `client_id` e quando ele é necessário.
- Atualizar `docs/FUNCIONALIDADES.md` e este catálogo ao concluir a implementação.
- Copiloto (Gemini): sem impacto; a página não altera o executor interno de ferramentas.
- MCP/ChatGPT: sem alteração de protocolo, escopos ou payloads; apenas um novo caminho de criação de cliente e campos opcionais em `oauthClients`.

## Decisões e dúvidas

- **Confirmado (Caio, 2026-12-14):** página de autosserviço “Integrações” em vez de tela admin de cadastro; registro dinâmico continua sendo o caminho principal.
- **Proposta desta spec:** endpoint autenticado novo reaproveitando a validação do registro; padrão somente leitura; desativação com revogação de tokens; expiração de cliente manual nunca usado.

### Perguntas abertas (decisão pendente do Caio)

1. Funcionário pode gerar o próprio cliente, ou somente dono/admin? Se puder, com quais escopos máximos?
2. Teto de clientes manuais ativos por usuário (proposta: 10) e prazo de expiração de cliente nunca usado (proposta: 30 dias) estão adequados?
3. Cliente dinâmico deve ser vinculado ao usuário no primeiro consentimento para aparecer na lista dele (e poder ser desativado por ele), ou a lista mostra só clientes manuais?
4. Desativar deve ser irreversível na primeira versão, ou a página deve permitir reativar?
