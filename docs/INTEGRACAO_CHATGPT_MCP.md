# 📄 Documentação Oficial da API de Integração: ChatGPT Actions & Model Context Protocol (MCP)

**Sistema:** Luisices — Gestão Integrada de Ateliê de Papelaria Personalizada  
**Módulo:** `functions/mcp` & `functions/ai`  
**Versão da API:** `1.0.0`  
**Padrões Suportados:** OpenAPI 3.0.3, MCP JSON-RPC 2.0, OAuth 2.1 (RFC 9728 / RFC 8414)
**Ambiente de Produção:** `https://api.luisices.com.br/chatGptToolsEndpoint`  
**Ambiente de Desenvolvimento:** `https://api.dev.luisices.com.br/chatGptToolsEndpoint`  

**Beta Vercel:** a URL MCP é `https://api.beta.luisices.com.br/mcp`. Clientes conectados antes da migração precisam autorizar novamente devido à mudança do issuer/resource OAuth. Em Dev, `https://api.dev.luisices.com.br/mcp` pode ser encaminhado ao handler MCP Vercel pelo Worker `functions-dev`; com `VERCEL_API_ROUTING_ENABLED=false`, o mesmo gateway mantém o endpoint GCP `chatGptToolsEndpoint`. A identidade Dev permanece separada da Beta.
**Revisão documental:** 07/12/2026; contratos conferidos contra os registros e executores locais. Isso não comprova publicação remota.

---

## 📑 Sumário

1. [Visão Geral e Arquitetura](#1-visão-geral-e-arquitetura)
2. [Desenhos de Arquitetura e Fluxos (Diagramas)](#2-desenhos-de-arquitetura-e-fluxos-diagramas)
3. [Segurança, Autenticação e Autorização](#3-segurança-autenticação-e-autorização)
4. [Endpoints de Descoberta e Infraestrutura](#4-endpoints-de-descoberta-e-infraestrutura)
5. [Catálogo MCP e exemplos de ferramentas](#5-catalogo-mcp-e-exemplos-de-ferramentas)
   * Exemplos detalhados (11 ferramentas; não é o catálogo completo)
   * [1. query_orders_view (Consultar Fila de Pedidos)](#1-query_orders_view)
   * [2. daily_briefing (Raio-X Operacional do Dia)](#2-daily_briefing)
   * [3. query_customers (Consultar Clientes)](#3-query_customers)
   * [4. get_financial_summary (Resumo Financeiro)](#4-get_financial_summary)
   * [5. calculate_pricing_estimate (Calculadora de Precificação)](#5-calculate_pricing_estimate)
   * [6. generate_whatsapp_message (Rascunho WhatsApp)](#6-generate_whatsapp_message)
   * [7. get_order_form (Formulário Estruturado de Pedido)](#7-get_order_form)
   * [8. extract_order_draft (Montar Rascunho de Pedido)](#8-extract_order_draft)
   * [9. create_order (Criar e Registrar Pedido Oficial)](#9-create_order)
   * [10. search_gallery_portfolio (Consultar Portfólio/Acervo)](#10-search_gallery_portfolio)
   * [11. get_user_summary (Desempenho de Colaboradores)](#11-get_user_summary)
   * [Catálogo completo: 45 ferramentas e escopos](#51-catálogo-de-ferramentas-e-escopos)
6. [Suporte Nativo ao Protocolo MCP (JSON-RPC 2.0)](#6-suporte-nativo-ao-protocolo-mcp-json-rpc-20)
7. [Tabela de Erros HTTP e Tratamento](#7-tabela-de-erros-http-e-tratamento)
8. [Massa de Dados Fictícios e Guia de Testes](#8-massa-de-dados-fictícios-e-guia-de-testes)

---

## 1. Visão Geral e Arquitetura

O módulo de integração **ChatGPT Actions & MCP** do Luisices transforma a inteligência artificial da OpenAI e de clientes MCP (Cursor, Claude Desktop, assistentes autônomos) em um **copiloto operacional em tempo real** para o ateliê.

Este contrato é distinto do Copiloto interno baseado em Gemini. O Copiloto declara nove ferramentas de chat; o MCP publica 45 ferramentas. Existem capacidades relacionadas, mas os catálogos, argumentos e autorizações não são equivalentes por padrão. Para a lista atual do MCP, consulte a tabela completa da seção 5.1; o endpoint OpenAPI publicado continua sendo a fonte normativa dos schemas de argumentos. Os exemplos desta página usam dados fictícios; os campos de resposta também dependem dos escopos concedidos e podem ser redigidos.

A API permite realizar consultas de estoque, fila de produção, relatórios financeiros, cálculo de precificação com margem de lucro, geração de mensagens personalizadas e criação de pedidos oficiais diretamente a partir de comandos em linguagem natural.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                          CLIENTES EXTERNOS                              │
│  ┌───────────────────────┐   ┌─────────────────┐   ┌─────────────────┐  │
│  │ ChatGPT Custom GPTs   │   │ Claude Desktop  │   │ Cursor IDE /    │  │
│  │ (OpenAPI / Actions)   │   │ (MCP JSON-RPC)  │   │ Agentes MCP     │  │
│  └───────────┬───────────┘   └────────┬────────┘   └────────┬────────┘  │
└──────────────┼────────────────────────┼─────────────────────┼───────────┘
               │ OAuth 2.1 / Bearer     │ MCP JSON-RPC 2.0    │ REST / POST
               ▼                        ▼                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                       CLOUDFLARE EDGE WORKER                            │
│           (Injeção de Cabeçalhos de Segurança & WAF Rate-Limit)          │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ x-origin-secret
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│               FIREBASE CLOUD FUNCTIONS v2 (Node.js 22)                  │
│                      chatGptToolsEndpoint                               │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │ 1. Origin Protection & Autenticação (validador de Chaves/Tokens)   │  │
│  │ 2. Router Dinâmico (OAuth 2.1, OpenAPI Spec, MCP RPC, REST)        │  │
│  │ 3. Validador Granular de Escopos (MCP_SCOPES) & RBAC               │  │
│  │ 4. Executores de Ferramentas (AiToolsExecutor / Idempotency)       │  │
│  │ 5. Gravação de Logs de Auditoria Assíncronos (mcpAuditLogs)        │  │
│  └────────────────────────────────┬──────────────────────────────────┘  │
└───────────────────────────────────┼─────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                           FIREBASE FIRESTORE                            │
│      [orders] [customers] [mcpApiKeys] [mcpAuditLogs] [products]        │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Desenhos de Arquitetura e Fluxos (Diagramas)

### 2.1 Fluxo de Autenticação OAuth 2.1 / PKCE no ChatGPT Actions

```
┌───────────┐                ┌────────────────────────┐              ┌──────────────────────┐
│  ChatGPT  │                │ Luisices OAuth Server  │              │  Usuário / Ateliê    │
└─────┬─────┘                └───────────┬────────────┘              └──────────┬───────────┘
      │                                  │                                      │
      │  1. GET /.well-known/oauth-authorization-server                         │
      ├─────────────────────────────────>│                                      │
      │  2. Retorna Metadados (authorize, token, scopes)                        │
      │<─────────────────────────────────┤                                      │
      │                                  │                                      │
      │  3. POST /oauth/register (Dynamic Client Registration)                  │
      ├─────────────────────────────────>│                                      │
      │  4. Retorna client_id                                                   │
      │<─────────────────────────────────┤                                      │
      │                                  │                                      │
      │  5. Redireciona para /oauth/authorize?response_type=code...             │
      ├────────────────────────────────────────────────────────────────────────>│
      │                                  │  6. Exibe tela de login & aceite     │
      │                                  │<─────────────────────────────────────┤
      │  7. Redireciona com authorization_code                                  │
      │<────────────────────────────────────────────────────────────────────────┤
      │                                  │                                      │
      │  8. POST /oauth/token (code + code_verifier PKCE)                       │
      ├─────────────────────────────────>│                                      │
      │  9. Emite access_token opaco / Bearer                                     │
      │<─────────────────────────────────┤                                      │
```

---

#### Validações e consentimento OAuth

O registro dinâmico aceita clientes públicos (`token_endpoint_auth_method=none`) e exige `redirect_uris` cadastrados. Cada callback é comparado por igualdade exata. HTTPS é obrigatório; HTTP só é aceito para loopback com porta explícita. Clientes desconhecidos e callbacks diferentes são recusados antes de mostrar o consentimento.

A tela de autorização abre `dev.luisices.com.br/oauth-consent` ou `luisices.com.br/oauth-consent`. O navegador autentica pelo Firebase Authentication da aplicação e envia ao endpoint OAuth somente um Firebase ID token no cabeçalho `Authorization`; o backend verifica assinatura, expiração e revogação (`verifyIdToken(..., true)`). UID e e-mail enviados no corpo são ignorados. O código só é criado após a identidade e o perfil atual passarem pelas verificações MCP. A solicitação registrada no servidor fixa cliente, callback, escopos, `state` e challenge S256 e só pode ser consumida uma vez.

A página escolhe o endpoint por domínio oficial, build local ou projeto Firebase explicitamente configurado como DEV. Hosts locais e previews sem sinal de ambiente reconhecido mostram erro e não enviam credenciais; parâmetros da URL não alteram o destino.

O endpoint de token exige `client_id`, `redirect_uri` e `code_verifier`; o cliente e o callback precisam corresponder ao código original. Código e refresh token são consumidos/rotacionados em transações Firestore. Refresh preserva cliente e escopos. Escopos administrativos são recusados para perfis comuns; escopos ausentes em tokens antigos resultam em nenhuma permissão. Clientes registrados com o método `none` não devem enviar segredo de cliente.

#### Renovação (refresh): retry, graça de 90s, replay do predecessor e reuso

Access token dura 3600s; refresh dura até 30 dias da concessão original (teto absoluto, sem janela deslizante) e **rotaciona a cada uso**: a resposta da renovação traz um par novo e o refresh anterior é substituído. Guarde o par novo antes de descartar o anterior e serialize as renovações — duas renovações simultâneas com o mesmo refresh são toleradas, mas não são o caminho esperado.

- **Retry dentro de 90s:** se a resposta da renovação se perder (timeout/rede) ou duas renovações partirem juntas, reapresentar o refresh imediatamente anterior **dentro de 90 segundos** da rotação devolve **o mesmo par já emitido**, sem cunhar tokens novos e sem estender a janela. O access token imediatamente anterior também continua válido só dentro dessa janela. Retry deve ser limitado e rápido; não guarde refresh substituído para uso posterior.
- **Predecessor imediato até 7 dias:** clientes com réplicas/caches dessincronizados podem reapresentar o refresh imediatamente anterior horas depois da rotação. Para não derrubar a sessão legítima, esse predecessor devolve o mesmo par vigente por até **7 dias** da rotação (ou até a próxima rotação, quando deixa de ser o predecessor imediato), com vínculos revalidados e evento de auditoria no replay tardio; se o access vigente já expirou, sua expiração é prorrogada por 1h sem cunhar token novo. Isso não é licença para guardar refresh antigo: serialize as renovações e guarde sempre o par mais novo.
- **Reuso além disso revoga a sessão:** reapresentar refresh mais antigo que o predecessor imediato, ou o predecessor depois dos 7 dias, é tratado como reuso (possível vazamento): o servidor revoga a sessão inteira, incluindo o par vigente, registra evento de segurança e responde `invalid_grant`. Nesse caso, não adianta repetir: é preciso **nova autorização** (consentimento) para voltar a operar. O mesmo vale para qualquer `invalid_grant` persistente na renovação.
- **`scope` opcional no refresh (RFC 6749 §6):** pode ser enviado para **estreitar** os escopos (subconjunto do concedido, sempre intersectado com o teto do cliente e com o perfil); o estreitamento é permanente para os pares seguintes. Pedir escopo fora do concedido ou inválido responde `invalid_scope` e não rotaciona. Para ampliar escopos, é preciso nova autorização.
- Parâmetros desconhecidos inofensivos são ignorados; `client_secret` e autenticação Basic continuam recusados (cliente público). `client_id` e `resource` precisam corresponder à concessão também no retry dentro da graça.

As chamadas OAuth usam limites Firestore compartilhados entre instâncias: 120 chamadas MCP por usuário/hora; 30 inícios de autorização e 30 confirmações de consentimento por IP/hora; 120 trocas/renovações de token por IP/hora; e 60 registros dinâmicos por IP/hora. Os limites MCP seguem o UID, mesmo após renovar token. O controle de chamadas MCP não depende de rate limit em memória nem de regra da Cloudflare.

Clientes dinâmicos existentes com callback HTTPS cadastrado podem continuar usando seu `client_id`. O identificador interno legado `chatgpt-mcp` permanece definido explicitamente e aceita somente `https://chatgpt.com/aip/g-mcp/oauth/callback`. Códigos emitidos antes desta alteração e refresh tokens legados sem issuer/audience precisam iniciar nova autorização. Access tokens legados só continuam válidos quando issuer/audience do token e da sessão, sessão e cliente conferem; sessões sem issuer/audience ou de outro ambiente exigem reconexão OAuth. Tokens sem escopos persistidos ficam sem permissões de ferramenta.

---

### 2.2 Ciclo de Vida de Execução de uma Ferramenta (Ação REST / MCP)

```

```
┌───────────┐          ┌──────────────────────┐        ┌──────────────────┐       ┌───────────────┐
│  Cliente  │          │ chatGptToolsEndpoint │        │ AiToolsExecutor  │       │   Firestore   │
└─────┬─────┘          └──────────┬───────────┘        └────────┬─────────┘       └───────┬───────┘
      │                           │                             │                         │
      │ 1. POST /tools/create_order                           │                         │
      ├──────────────────────────>│                             │                         │
      │    Authorization: Bearer  │                             │                         │
      │    idempotencyKey no JSON   │                             │                         │
      │                           │ 2. Valida Origem & Chave    │                         │
      │                           │    Checa Rate Limit & Scope │                         │
      │                           ├────────────────────────────>│                         │
      │                           │                             │ 3. Checa Idempotência   │
      │                           │                             ├────────────────────────>│
      │                           │                             │    Calcula Hash SHA-256 │
      │                           │                             │<────────────────────────┤
      │                           │                             │                         │
      │                           │                             │ 4. Executa Regra Negócio│
      │                           │                             │    Aplica Alerta >R$500 │
      │                           │                             ├────────────────────────>│
      │                           │                             │    Grava Pedido #2026-..│
      │                           │                             │<────────────────────────┤
      │                           │                             │                         │
      │                           │ 5. Grava mcpAuditLogs (async│                         │
      │                           ├─────────────────────────────┴────────────────────────>│
      │                           │                                                       │
      │ 6. Retorna JSON 200 OK    │                                                       │
      │<──────────────────────────┤                                                       │
```

---

## 3. Segurança, Autenticação e Autorização

### 3.1 Tipos de Autenticação Aceitos

A API suporta dois métodos equivalentes de autenticação no cabeçalho `Authorization`:

1. **Chave Privada de API (`lui_...`):**
   * Sintaxe: `Authorization: Bearer <ACCESS_TOKEN>` (Produção) ou `Authorization: Bearer <ACCESS_TOKEN>` (Desenvolvimento).
   * Geradas e gerenciadas no painel de configurações do Luisices na coleção `mcpApiKeys`.
2. **Token de Acesso OAuth 2.1 (JWT):**
   * Sintaxe: `Authorization: Bearer <ACCESS_TOKEN>`
   * Emitidos através do fluxo OAuth 2.1 com suporte a PKCE (`/oauth/authorize` e `/oauth/token`).

#### Registro de cliente OAuth: automático e manual

Ferramentas modernas usam o registro dinâmico (RFC 7591, `POST /oauth/register`) e o usuário só autoriza na tela de consentimento — esse continua sendo o caminho principal. Para ferramentas que não fazem registro dinâmico e pedem um `client_id` colado manualmente, o usuário gera o ID em **Configurações → MCP → Integrações**: escolhe a ferramenta (presets Muse/ChatGPT ou redirect manual validado), os escopos (padrão somente leitura, sempre limitados ao permissionamento do perfil) e copia o `client_id` gerado. Não há client secret (cliente público + PKCE). Na mesma página ele lista os próprios clientes — incluindo os dinâmicos vinculados no primeiro consentimento — e pode desativar qualquer um; a desativação é irreversível, revoga tokens/sessões e voltar a integrar exige gerar um novo `client_id`. Limite de 5 clientes manuais ativos por usuário; cliente manual nunca usado expira em 30 dias.

---

### 3.2 Matriz de Escopos Granulares (`MCP_SCOPES`)

| Identificador do Escopo | Módulo | Descrição / Permissões | Requer Admin? | Padrão Concedido |
| :--- | :--- | :--- | :---: | :---: |
| `orders:read` | Pedidos & Produção | Consultar fila de produção, pedidos do dia e status | Não | Sim |
| `orders:draft` | Pedidos & Produção | Gerar rascunhos de pedidos e obter formulários | Não | Não |
| `orders:create` | Pedidos & Produção | Registrar novos pedidos oficiais no sistema | Não | Sim |
| `orders:update` | Pedidos & Produção | Atualizar dados e valores de pedidos existentes | Não | Não |
| `customers:read` | Clientes | Buscar histórico e dados de contato de clientes | Não | Sim |
| `customers:create` | Clientes | Cadastrar novos clientes no ateliê | Não | Não |
| `customers:update` | Clientes | Atualizar dados cadastrais de clientes existentes | Não | Não |
| `payments:read` | Financeiro de Pedidos | Consultar pagamentos e histórico de pedidos; libera valores operacionais redigidos nas ferramentas de consulta | Não | Não |
| `payments:write` | Financeiro de Pedidos | Registrar pagamentos recebidos em pedidos | Não | Não |
| `financial:read` | Financeiro (Sensível) | Acesso a faturamento, ticket médio e valores a receber; não apura despesas, lucro ou caixa por data de pagamento | **Sim** | Não |
| `team:read` | Equipe (Sensível) | Auditar produtividade e pedidos por colaborador | **Sim** | Não |
| `pricing:estimate` | Precificação & Orçamentos | Calculadora de preços, insumos e margem | Não | Sim |
| `supplies:read` | Precificação & Insumos | Consultar insumos cadastrados, estoque e custos | Não | Sim |
| `pricing:models:read` | Precificação & Insumos | Consultar modelos e receitas salvas de precificação | Não | Sim |
| `pricing:models:write` | Precificação & Insumos | Salvar e atualizar receitas e composições salvas | Não | Não |
| `quotes:read` | Orçamentos | Consultar e pesquisar orçamentos de clientes | Não | Sim |
| `quotes:write` | Orçamentos | Criar, editar e atualizar status de orçamentos | Não | Sim |
| `store:read` | Lojinha Virtual | Consultar produtos cadastrados na vitrine online | Não | Sim |
| `store:write` | Lojinha Virtual | Cadastrar/editar produtos e gerenciar pedidos recebidos; conversão também exige `orders:create` | Não | Não |
| `products:read` | Produtos Internos | Consultar o catálogo interno autorizado | Não | Sim |
| `products:write` | Produtos Internos | Cadastrar e editar produtos internos | Não | Não |
| `whatsapp:compose` | Atendimento WhatsApp | Gerar textos de mensagens de cobrança e avisos | Não | Sim |
| `gallery:read` | Galeria & Portfólio | Buscar fotos e modelos do acervo do ateliê | Não | Sim |

#### Redação de dados financeiros nas respostas

O backend valida o escopo exigido pela ferramenta, as permissões atuais do perfil e, quando aplicável, o papel administrativo. Ter `orders:read`, `customers:read` ou `team:read` não libera automaticamente dados financeiros.

- `query_orders_view` remove `totalPrice`, `paidAmount`, `remainingAmount` e `paymentStatus` sem `payments:read` ou `financial:read`.
- `query_customers` remove `totalSpent` sem um desses dois escopos.
- `daily_briefing` remove contagens e totais de pagamentos e redige valores dos pedidos em atraso e das entregas do dia sem esses escopos.
- `get_user_summary` exige acesso administrativo à ferramenta `team:read`. Sem `financial:read`, remove métricas financeiras e `totalSpent`; os valores em `sampleOrders` só aparecem com `payments:read` ou `financial:read`.
- `payments:read` pode revelar detalhes de pagamentos, mas não libera as métricas de `financial:read`. Este último é administrativo e libera as métricas financeiras.

Os executores também limitam os dados ao tenant e às permissões de módulo atuais. A redação no endpoint é uma proteção adicional; não substitui essa autorização.

---

### 3.3 Mecanismos de Proteção e Resiliência

* **Proteção de Origem (Origin Protection):** Requisições originadas via Cloudflare Worker devem conter o cabeçalho `x-origin-secret`. Requisições diretas de Ações do ChatGPT contendo uma chave `lui_...` válida são liberadas automaticamente.
* **Rate Limiting:** Limite padrão de **60 requisições por hora por chave/usuário**. Exceder o limite resulta em erro `429 Too Many Requests`.
* **Cache em Memória (15s):** A validação de chaves e configurações globais possui cache volátil de 15 segundos para alta performance em rajadas de chamadas.
* **Aviso e aprovação de pedidos de alto valor:** a partir de R$ 500,00, o executor avalia o valor e a entrada. `requiresFinancialApproval: true` só é definido para pedido de pelo menos R$ 1.500,00, sem entrada e criado por não administrador. Sem entrada, pedidos a partir de R$ 500,00 recebem aviso; a etiqueta persistida é `Aguardando Sinal`, não `Aprovação Financeira`/`Valor Alto`.
* **Entrada financeira na criação:** informar `paidAmount` maior que zero ou `paymentMethod` requer também `payments:write`, além de `orders:create`. `payments:write` não é substituído por `payments:read`.
* **Proteção contra duplicatas (idempotência):** operações de gravação publicam `idempotencyKey` no schema e vinculam o recibo ao usuário, à ferramenta e ao conteúdo da operação. Repetir a mesma operação com a mesma chave retorna o resultado anterior; reutilizá-la com dados diferentes gera conflito. `create_order` preserva compatibilidade: omitir `confirmed` ou enviar `true` mantém a gravação direta após a autorização do usuário no host; `false` solicita apenas a prévia. Outros fluxos de edição/registro usam confirmação explícita e, quando definidos no schema, controle de versão.
* **Auditoria Contínua (`mcpAuditLogs`):** Todas as invocações (sucesso ou erro) são registradas assincronamente no Firestore contendo tempo de execução (ms), protocolo, usuário, ferramenta e número do pedido gerado.

### 3.4 Traces MCP no Sentry

Com `SENTRY_DSN` configurado, cada requisição pode gerar um span `mcp.server`, identificado pelo protocolo e pela ferramenta. Os spans filhos medem autenticação (`mcp.authenticate`), verificação de escopo (`mcp.authorize`), validação (`mcp.validate_request` / `mcp.validate`), preparação dos serviços (`mcp.services`) e execução (`mcp.execute`). Spans automáticos do SDK podem detalhar as chamadas de rede e banco, conforme as integrações habilitadas.

Filtros úteis: `mcp.protocol`, `mcp.method`, `mcp.tool`, `mcp.outcome` (`success`, `preview`, `duplicate`, `error`), `mcp.confirmation` e `mcp.idempotency_present`. A confirmação registra apenas `true`, `false`, ausência ou formato inválido; a chave de idempotência nunca é enviada. Falhas JSON-RPC são marcadas como erro mesmo quando o HTTP retorna 200. Falhas inesperadas de execução são capturadas tanto no REST quanto no JSON-RPC.

O cabeçalho de resposta `X-MCP-Trace-Id` permite localizar a chamada no Sentry quando o trace foi amostrado e enviado. O Worker propaga `sentry-trace` e `baggage` para unir borda e Functions quando os SDKs estiverem configurados de forma compatível. Cada requisição usa um escopo isolado para evitar mistura de dados entre execuções simultâneas.

A amostragem permanece em **5%** por padrão (`SENTRY_TRACES_SAMPLE_RATE` nas Functions). A instrumentação não coleta argumentos, conteúdo de respostas, nomes, telefones, IDs de pedidos ou credenciais. Spans passam por limpeza de atributos sensíveis e textos de consultas antes do envio. Nas Functions, apenas traces amostrados aguardam uma descarga limitada a 1 segundo no encerramento; falhas inesperadas também usam o mecanismo existente de captura de erros.

---

## 4. Endpoints de Descoberta e Infraestrutura

### 4.1 Discovery da Aplicação

| Método | Caminho (Path) | Descrição | Exemplo de Uso |
| :--- | :--- | :--- | :--- |
| `GET` | `/.well-known/ai-plugin.json` | Manifesto oficial do Plugin ChatGPT | Descoberta do Plugin pelo ChatGPT |
| `GET` | `/openapi.json` | Especificação OpenAPI 3.0.3 dinâmica | Leitura do Schema pelo ChatGPT / Custom GPT |
| `GET` | `/.well-known/oauth-protected-resource` | Metadados de Recurso Protegido (RFC 9728) | Descoberta de Recursos OAuth 2.1 |
| `GET` | `/.well-known/openid-configuration` | Configuração do Servidor de Autorização | Descoberta de endpoints OAuth |
| `GET` | `/health` | Checagem de integridade e status da API | Monitoramento e Liveness Check |

---

### 4.2 Exemplo de Resposta: `GET /health`

**Requisição:**
```http
GET /chatGptToolsEndpoint/health HTTP/1.1
Host: api.luisices.com.br
Accept: application/json
```

**Resposta `200 OK`:**
```json
{
  "status": "online",
  "service": "Luisices MCP & ChatGPT Tools Endpoint",
  "version": "1.0.0",
  "environment": "papelaria-dashboard",
  "schemaUrl": "https://api.luisices.com.br/chatGptToolsEndpoint/openapi.json",
  "pluginManifestUrl": "https://api.luisices.com.br/chatGptToolsEndpoint/.well-known/ai-plugin.json"
}
```

---

## 5. Catálogo MCP e exemplos de ferramentas

As 11 subseções abaixo preservam exemplos detalhados de chamada e não representam o catálogo completo. O servidor publica 45 ferramentas. A seção 5.1 lista todas elas com seus escopos; para os argumentos, tipos e limites vigentes, consulte o OpenAPI dinâmico publicado pelo endpoint. Todas as ferramentas executadas via REST são chamadas via método **`POST`** para a URL `/tools/{nome_da_ferramenta}`.

---

### <a id="1-query_orders_view"></a>1. `query_orders_view` — Consultar Fila de Pedidos & Produção

* **Escopo Requerido:** `orders:read` (e `payments:read` ou `financial:read` para filtrar por `paymentStatus` diferente de `"all"`)
* **Descrição:** Consulta a fila de pedidos cadastrados com suporte a filtros por status, status de pagamento, busca por texto ou intervalo de datas de entrega.

#### Parâmetros de Entrada (`application/json`):
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `status` | `string` | Não | `"todos"` | Enums: `"todos"`, `"pendente"`, `"em_producao"`, `"concluido"`, `"entregue"`, `"atrasado"`. |
| `paymentStatus` | `string` | Não | `"all"` | Enums: `"all"`, `"paid"`, `"pending"`, `"partial"`, `"unpaid"` (`"unpaid"` inclui pendentes e parciais, inclusive pedidos concluídos). Requer `payments:read` ou `financial:read` quando diferente de `"all"`. |
| `searchTerm` | `string` | Não | - | Filtra por nome do cliente, número do pedido (ex: `#2026-0042`) ou produto. |
| `startDate` | `string` | Não | - | Data inicial de entrega no formato `AAAA-MM-DD`. |
| `endDate` | `string` | Não | - | Data final de entrega no formato `AAAA-MM-DD`. |
| `limit` | `integer` | Não | `15` | Máximo de registros retornados (limite máximo: 50). |

Sem `payments:read` ou `financial:read`, os campos financeiros do pedido são omitidos e o filtro `paymentStatus` diferente de `"all"` é bloqueado. A ferramenta respeita o acesso do perfil aos próprios pedidos e aos pedidos compartilhados com ele.

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/query_orders_view HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "status": "em_producao",
  "searchTerm": "Cliente Exemplo",
  "limit": 5
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "query_orders_view",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "totalFound": 1,
    "hasMore": false,
    "orders": [
      {
        "orderId": "pedido-sintetico-0189",
        "orderNumber": "#2026-0189",
        "customerName": "Cliente Exemplo",
        "customerPhone": "<TELEFONE_FICTICIO>",
        "productName": "Kit Festa Luxo Safari Baby 3D",
        "quantity": 30,
        "status": "in-progress",
        "rawStatus": "em produção",
        "deliveryDate": "2026-10-25",
        "theme": "Safari Baby"
      }
    ]
  }
}
```

---

### <a id="2-daily_briefing"></a>2. `daily_briefing` — Raio-X Operacional do Dia

* **Escopo Requerido:** `orders:read`
* **Descrição:** Fornece um panorama operacional para a data especificada (ou hoje), com atrasos, entregas, produção e conclusão. Valores e contagens de pagamento só aparecem com `payments:read` ou `financial:read`.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `date` | `string` | Não | Data atual | Data de referência em formato `AAAA-MM-DD`. |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/daily_briefing HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "date": "2026-10-13"
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "daily_briefing",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "todayDate": "2026-10-13",
    "delayedCount": 1,
    "todayDeliveriesCount": 3,
    "inProgressCount": 8,
    "completedCount": 4,
    "delayedOrders": [
      {
        "orderNumber": "#2026-0160",
        "customerName": "Cliente Exemplo B",
        "productName": "Topo de Bolo Personalizado",
        "deliveryDate": "2026-10-11",
        "status": "in-progress"
      }
    ],
    "todayDeliveries": [
      {
        "orderNumber": "#2026-0175",
        "customerName": "Cliente Exemplo C",
        "productName": "Convites de Casamento",
        "deliveryDate": "2026-10-13",
        "status": "in-progress"
      }
    ]
  }
}
```

---

### <a id="3-query_customers"></a>3. `query_customers` — Consultar Clientes & Contatos

* **Escopo Requerido:** `customers:read`
* **Descrição:** Busca clientes cadastrados no banco de dados por nome, telefone WhatsApp ou cidade.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `searchTerm` | `string` | Não | - | Nome, telefone ou cidade para filtrar. |
| `limit` | `integer` | Não | `10` | Quantidade máxima de clientes retornados (limite máximo: 50). |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/query_customers HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "searchTerm": "telefone-de-exemplo",
  "limit": 5
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "query_customers",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "totalScoped": 1,
    "totalFiltered": 1,
    "isFiltered": true,
    "hasMore": false,
    "customers": [
      {
        "id": "cliente-sintetico-9842",
        "name": "Cliente Exemplo",
        "phone": "<TELEFONE_FICTICIO>",
        "city": "São Paulo",
        "state": "SP",
        "totalOrders": 4
      }
    ]
  }
}
```

---

### <a id="4-get_financial_summary"></a>4. `get_financial_summary` — Resumo Financeiro (Admin)

* **Escopo Requerido:** `financial:read`
* **Exige Perfil de Administrador:** **Sim**
* **Descrição:** Calcula faturamento realizado e volume emitido, pagamentos acumulados nos pedidos selecionados, valores a receber e ticket médio. O período seleciona pedidos por `createdAt`; não é DRE (não calcula despesas/lucro) nem apuração de caixa por data de recebimento.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `period` | `string` | Não | `"mes"` | Aceita hoje, ontem, semana/últimos 7 dias, mês atual, mês anterior, ano, `all`/`todos`, nome de mês e mês/ano como `2026-10`. |
| `userIdentifier` | `string` | Não | - | Filtra pedidos vinculados a um colaborador por proprietário, criador ou responsável; disponível para administrador. |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/get_financial_summary HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "period": "mes"
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "get_financial_summary",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "periodLabel": "Outubro de 2026 (01/10/2026 a 31/10/2026)",
    "criterioFiltro": "Data de criação do pedido (createdAt); sem data válida excluído do intervalo",
    "selectionDateField": "createdAt",
    "paymentDateBasis": "not_available",
    "paymentScopeNotice": "Pagamentos acumulados nos pedidos selecionados, inclusive registrados depois do período. Esta consulta não apura entradas de caixa por data de recebimento.",
    "excludedMissingCreationDate": 0,
    "faturamentoRealizado": 12000.00,
    "volumeTotalEmitido": 18450.00,
    "totalRecebido": 12300.00,
    "totalPendenteReceber": 6150.00,
    "ticketMedio": 439.28,
    "taxaConversao": 65.0,
    "pedidosCriadosNoPeriodo": 42,
    "pedidosConcluidos": 27,
    "pedidosEmProducao": 8,
    "pedidosPendentes": 7,
    "pedidosCancelados": 3,
    "totalPedidosValidos": 39
  }
}
```

---

### <a id="5-calculate_pricing_estimate"></a>5. `calculate_pricing_estimate` — Calculadora de Precificação

* **Escopo Requerido:** `pricing:estimate`
* **Descrição:** Realiza a estimativa de preço de venda ideal com base no custo de materiais/insumos, tempo de mão de obra e margem de lucro sobre a venda (modo padrão do sistema) ou markup sobre o custo.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `productName` | `string` | **Sim** | - | Nome do produto (ex: `"Caixa Milk 3D Shaker"`). |
| `quantity` | `integer` | **Sim** | - | Quantidade de peças. |
| `materialsCost` | `number` | Não | `0` | Custo total dos materiais empregados em R$. |
| `laborHours` | `number` | Não | `0` | Horas estimadas de trabalho/corte/montagem. |
| `targetMarginPercent` | `number` | Não | `40` | Margem de lucro desejada (%). |

Para compatibilidade, `materialsCost` é o custo total dos materiais do lote e é dividido por `quantity`; `laborHours` é o total de horas do lote e é convertido em minutos por unidade. `targetMarginPercent` é alias de `profitMarginPercent`. Os campos nativos por unidade são `rawMaterialsCost`, `laborTimeMinutes` e `profitMarginPercent`; valores conflitantes entre alias e campo nativo são rejeitados. Custos negativos/não finitos, quantidade fora de 1–100.000, margem acima de 95%, mais de 1.000 horas de mão de obra por lote, taxas acima de 100% ou perdas acima de 1.000% são rejeitados. Entradas omitidas seguem padrões/configurações atuais e são identificadas na lista de premissas do resultado.

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/calculate_pricing_estimate HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "productName": "Caixa Milk Luxo Shaker - Tema Sereia",
  "quantity": 20,
  "materialsCost": 45.00,
  "laborHours": 2.5,
  "targetMarginPercent": 45
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "calculate_pricing_estimate",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "productName": "Caixa Milk Luxo Shaker - Tema Sereia",
    "quantity": 20,
    "costBreakdown": {
      "materialsTotal": 45.00,
      "laborTotal": 75.00,
      "totalCost": 120.00,
      "unitCost": 6.00
    },
    "pricingSuggestion": {
      "targetMarginPercent": 45,
      "suggestedTotalSellingPrice": 218.18,
      "suggestedUnitPrice": 10.90,
      "estimatedNetProfit": 98.18
    }
  }
}
```

---

### <a id="6-generate_whatsapp_message"></a>6. `generate_whatsapp_message` — Gerar Rascunho de Mensagem WhatsApp

* **Escopo Requerido:** `whatsapp:compose`
* **Descrição:** Cria um texto amigável e profissional pré-formatado para envio ao cliente via WhatsApp (cobrança de saldo, aviso de pedido pronto ou confirmação).

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `recipientName` | `string` | **Sim** | - | Nome do cliente. |
| `recipientPhone` | `string` | Não | - | Telefone/WhatsApp com DDD. |
| `orderNumber` | `string` | Não | - | Número do pedido (ex: `#2026-0189`). |
| `messageType` | `string` | Não | `"confirmacao_pedido"` | Enums: `"cobranca_saldo"`, `"pedido_pronto"`, `"confirmacao_pedido"`, `"lembrete_geral"`. |
| `customText` | `string` | Não | - | Instruções adicionais para incorporar à mensagem. |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/generate_whatsapp_message HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "recipientName": "Cliente Exemplo",
  "recipientPhone": "<TELEFONE_FICTICIO>",
  "orderNumber": "#2026-0189",
  "messageType": "pedido_pronto",
  "customText": "Retirada disponível no ateliê até as 18h."
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "generate_whatsapp_message",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "recipientPhone": "<TELEFONE_FICTICIO>",
    "messageType": "pedido_pronto",
    "messageText": "Olá, Cliente Exemplo! ✨ Tudo bem?\n\nPassando para avisar que o seu pedido *#2026-0189* (Kit Festa Luxo Safari Baby 3D) ficou pronto com todo o carinho e já está disponível para retirada no ateliê!\n\n📍 *Observação:* Retirada disponível no ateliê até as 18h.\n\nQualquer dúvida, estamos à disposição! 🎨✂️"
  }
}
```

---

### <a id="7-get_order_form"></a>7. `get_order_form` — Obter Formulário Estruturado de Pedido

* **Escopo Requerido:** `orders:draft`
* **Widget MCP App:** `ui://luisices/order-create/v5.html` (anunciado em `tools/list` via `_meta.ui.resourceUri` e `openai/outputTemplate` para criação interativa com múltiplos `items[]`, brindes `isGift`, permuta `isExchange` e pagamento inicial).
* **Descrição:** Habilita o widget interativo de criação de pedido em clientes compatíveis com MCP Apps e retorna os dados estruturados de pré-preenchimento (`prefill`) para o formulário.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Descrição |
| :--- | :--- | :---: | :--- |
| `customerName` | `string` | Não | Nome do cliente se já conhecido na conversa. |
| `productCategory` | `string` | Não | Categoria do produto (ex: `"festa_infantil"`, `"casamento"`). |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/get_order_form HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "customerName": "Cliente Exemplo",
  "productCategory": "festa_infantil"
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "get_order_form",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "success": true,
    "templateTitle": "Novo pedido",
    "customerName": "Cliente Exemplo",
    "customerPhone": "",
    "productCategory": "festa_infantil",
    "deliveryDate": "",
    "notes": "",
    "prefill": {
      "customerName": "Cliente Exemplo",
      "customerPhone": "",
      "productCategory": "festa_infantil",
      "deliveryDate": "",
      "notes": ""
    },
    "instructions": "Use o widget interativo exibido para preencher e confirmar o pedido."
  }
}
```

---

### <a id="8-extract_order_draft"></a>8. `extract_order_draft` — Montar Rascunho de Pedido

* **Escopo Requerido:** `orders:draft`
* **Descrição:** Extrai os dados informados em linguagem natural pelo cliente ou atendente e consolida um rascunho formatado antes de registrar o pedido oficialmente.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Descrição |
| :--- | :--- | :---: | :--- |
| `customerName` | `string` | **Sim** | Nome do cliente. |
| `productSummary` | `string` | **Sim** | Descrição legível dos produtos encomendados. |
| `customerPhone` | `string` | Não | WhatsApp do cliente. |
| `quantity` | `integer` | Não | Quantidade de itens. |
| `totalPrice` | `number` | Não | Valor total negociado. |
| `deliveryDate` | `string` | Não | Data no formato `AAAA-MM-DD`. |
| `theme` | `string` | Não | Tema ou paleta. |
| `notes` | `string` | Não | Observações de produção. |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/extract_order_draft HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "customerName": "Cliente Exemplo",
  "customerPhone": "<TELEFONE_FICTICIO>",
  "productSummary": "20 Caixas Pyramide 3D + 1 Topo de Bolo Shaker",
  "quantity": 21,
  "totalPrice": 280.00,
  "deliveryDate": "2026-11-20",
  "theme": "Jardim Encantado"
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "extract_order_draft",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "preparationStatus": "draft_prepared",
    "customerName": "Cliente Exemplo",
    "customerPhone": "<TELEFONE_FICTICIO>",
    "productSummary": "20 Caixas Pyramide 3D + 1 Topo de Bolo Shaker",
    "quantity": 21,
    "totalPrice": 280.00,
    "deliveryDate": "2026-11-20",
    "theme": "Jardim Encantado",
    "draftSummaryMarkdown": "🔍 **Rascunho do Pedido Pronto para Conferência:**\n* **Cliente:** Cliente Exemplo (<TELEFONE_FICTICIO>)\n* **Itens:** 20 Caixas Pyramide 3D + 1 Topo de Bolo Shaker (21 peças)\n* **Tema:** Jardim Encantado\n* **Data de Entrega:** 20/11/2026\n* **Valor Total:** R$ 280,00\n\n> ⚠️ Para gravar este pedido oficialmente na fila de produção, execute a ação `create_order`."
  }
}
```

---

### <a id="9-create_order"></a>9. `create_order` — Criar e Registrar Pedido Oficial (com Idempotência & Alertas)

* **Escopo Requerido:** `orders:create`
* **Descrição:** Grava oficialmente um pedido, calcula o saldo, registra a origem autenticada (`ChatGPT`, `API externa` ou `MCP externo`) e aplica idempotência. Pedidos sem entrada a partir de R$ 500,00 recebem aviso; somente valores a partir de R$ 1.500,00 sem entrada e criados por não administrador recebem `requiresFinancialApproval: true`.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Padrão | Descrição |
| :--- | :--- | :---: | :---: | :--- |
| `customerName` | `string` | **Sim** | - | Nome do cliente. |
| `productName` | `string` | Condicional | - | Nome/descrição do item encomendado (obrigatório quando `items[]` não for informado). |
| `quantity` | `integer` | Condicional | - | Quantidade (mínimo 1; obrigatório quando `items[]` não for informado). |
| `totalPrice` | `number` | Condicional | - | Valor total em R$ (obrigatório quando `items[]` não for informado). |
| `items` | `array` | Condicional | - | Lista de 1 a 20 itens (`{ name, quantity, unitPrice, isGift }`). Quando `isGift: true`, exige `unitPrice === 0` e ao menos um item cobrado quando `!isExchange`. |
| `isExchange` | `boolean` | Não | `false` | Se `true`, registra o pedido como permuta/parceria (zera `payment` e `salesLedger`, marca `payment.status = "paid"`). |
| `exchangeItems` | `array` | Não | - | Até 20 itens recebidos em troca na permuta (`{ name, quantity, value? }`). |
| `exchangeNotes` | `string` | Não | - | Observações ou detalhes da permuta (até 1000 caracteres). |
| `deliveryDate` | `string` | **Sim** | - | Data de entrega prometida (`AAAA-MM-DD` ou `DD/MM/AAAA`). Datas passadas são recusadas. |
| `customerPhone` | `string` | Não | - | Telefone do cliente. |
| `paidAmount` | `number` ou `string` monetária | Não | `0.00` | Valor de entrada/sinal já recebido. Quando `> 0` (e `!isExchange`), grava evento em `orders/{id}/paymentEvents`; exige também `payments:write`. |
| `paymentMethod` | `string` | Não | - | Forma de pagamento já recebido. Aceita os valores do schema; informar exige também `payments:write`. |
| `theme` | `string` | Não | - | Tema ou cores. |
| `notes` | `string` | Não | - | Instruções especiais de personalização. |
| `idempotencyKey` | `string` | **Sim** | - | Campo interno de 8 a 128 caracteres. O conector deve gerar e reutilizar silenciosamente nas tentativas da mesma operação. |
| `confirmed` | `boolean` | Não | Compatibilidade | `false` prepara somente a prévia; `true` grava após autorização explícita. Conectores antigos sem esse campo mantêm a criação direta, após autorização do usuário no host. |

`create_order` é uma ação de gravação. O conector deve obter autorização explícita do usuário antes de invocá-la para criar. Para apenas preparar dados, utilize `extract_order_draft` ou `confirmed=false`. A ausência de `confirmed` preserva o contrato dos conectores antigos e não deve ser usada para solicitar uma prévia. Não é necessário pedir novamente uma autorização já dada para os mesmos dados. Uma atualização do conector de chamada sem `confirmed` para `confirmed=true` reutiliza a mesma operação idempotente e retorna o mesmo pedido. A origem persistida é derivada da credencial validada pelo servidor: o cliente OAuth oficial ChatGPT recebe `chatgpt-mcp`, chaves estáticas recebem `mcp-api-key` e outros clientes OAuth recebem `mcp-external`. O servidor não usa `User-Agent`, tags ou campos do corpo para essa classificação; portanto, uma chamada `curl` que reutilize a credencial OAuth ChatGPT continua identificada como o conector ChatGPT.

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/create_order HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "customerName": "Cliente Exemplo",
  "customerPhone": "<TELEFONE_FICTICIO>",
  "productName": "Kit Pegue e Monte Safari 3D",
  "quantity": 50,
  "totalPrice": 1600.00,
  "deliveryDate": "2026-11-15",
  "theme": "Safari Baby",
  "notes": "Incluir acabamento em verde musgo.",
  "idempotencyKey": "msp-ord-20261013-001",
  "confirmed": true
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "create_order",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "orderId": "pedido-sintetico-0201",
    "orderNumber": "#2026-0201",
    "status": "pending",
    "customerName": "Cliente Exemplo",
    "customerPhone": "<TELEFONE_FICTICIO>",
    "productName": "Kit Pegue e Monte Safari 3D",
    "quantity": 50,
    "totalPrice": 1600.00,
    "paidAmount": 0,
    "remainingAmount": 1600.00,
    "paymentStatus": "pending",
    "deliveryDate": "2026-11-15",
    "requiresFinancialApproval": true,
    "financialWarning": "Pedido de grande porte (R$ 1600.00) registrado sem entrada. A produção aguardará aprovação da administração ou pagamento de sinal mínimo (R$ 480.00).",
    "isDuplicate": false,
    "message": "Pedido #2026-0201 criado com sucesso para Cliente Exemplo!"
  }
}
```

---

### <a id="10-search_gallery_portfolio"></a>10. `search_gallery_portfolio` — Consultar Portfólio / Acervo

* **Escopo Requerido:** `gallery:read`
* **Descrição:** Pesquisa peças e fotos produzidas anteriormente no acervo do ateliê para servir de inspiração e referência ao cliente.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Descrição |
| :--- | :--- | :---: | :--- |
| `searchTerm` | `string` | Não | Palavra-chave (ex: `"masha e o urso"`, `"shaker"`). |
| `limit` | `integer` | Não (Padrão 8) | Quantidade máxima de itens retornados. |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/search_gallery_portfolio HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "searchTerm": "Masha e o Urso",
  "limit": 2
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "search_gallery_portfolio",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "totalFound": 2,
    "items": [
      {
        "id": "GAL-104",
        "title": "Topo de Bolo 3D Camadas - Masha e o Urso",
        "category": "topos_de_bolo",
        "imageUrl": "https://luisices.com.br/gallery/topo-masha.jpg",
        "tags": ["Masha e o Urso", "3D", "Camadas", "Menina"]
      },
      {
        "id": "GAL-105",
        "title": "Caixa Cenário Shaker Luxo - Masha e o Urso",
        "category": "caixas_luxo",
        "imageUrl": "https://luisices.com.br/gallery/caixa-masha.jpg",
        "tags": ["Masha e o Urso", "Shaker", "Passamanaria"]
      }
    ]
  }
}
```

---

### <a id="11-get_user_summary"></a>11. `get_user_summary` — Auditar Desempenho da Equipe (Admin)

* **Escopo Requerido:** `team:read`
* **Exige Perfil de Administrador:** **Sim**
* **Descrição:** Permite consultar os pedidos produzidos e a produtividade individual de um determinado colaborador da equipe.

#### Parâmetros de Entrada:
| Campo | Tipo | Obrigatório | Descrição |
| :--- | :--- | :---: | :--- |
| `userIdentifier` | `string` | **Sim** | Nome ou e-mail do colaborador. |

#### Exemplo de Requisição HTTP:
```http
POST /chatGptToolsEndpoint/tools/get_user_summary HTTP/1.1
Host: api.luisices.com.br
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "userIdentifier": "usuario@example.invalid"
}
```

#### Exemplo de Resposta `200 OK`:
```json
{
  "success": true,
  "tool": "get_user_summary",
  "timestamp": "2026-10-13T10:30:00.000Z",
  "data": {
    "authorized": true,
    "found": true,
    "user": {
      "uid": "colaborador-sintetico-1",
      "name": "Colaborador Exemplo",
      "email": "colaborador@example.invalid",
      "role": "funcionario"
    },
    "customers": [
      {
        "name": "Cliente Exemplo",
        "phone": "<TELEFONE_FICTICIO>",
        "totalOrders": 4,
        "recentProducts": ["Kit Festa", "Topo de Bolo"]
      }
    ],
    "totalCustomers": 1,
    "sampleOrders": [
      {
        "orderNumber": "#2026-0042",
        "customerName": "Cliente Exemplo",
        "productName": "Kit Festa",
        "status": "in-progress",
        "deliveryDate": "2026-11-15"
      }
    ],
    "metrics": {
      "totalCustomers": 1,
      "recentCustomers": ["Cliente Exemplo"],
      "totalOrders": 4,
      "totalValidOrders": 4,
      "completedOrders": 2,
      "inProgressOrders": 1,
      "pendingOrders": 1,
      "cancelledOrders": 0
    }
  }
}
```

Este exemplo mostra `team:read` sem `financial:read` nem `payments:read`; por isso, valores financeiros de clientes, pedidos e métricas não aparecem. A própria ferramenta exige perfil administrador.

---

### 5.1 Catálogo de ferramentas e escopos

O servidor publica 45 ferramentas. A lista abaixo acompanha `TOOLS_METADATA` em `functions/mcp/openapi.js` e `TOOL_SCOPE_MAP` em `functions/mcp/constants.js`; a autorização efetiva também exige que o perfil e a chave permitam o escopo indicado. O teste `tests/unit/mcp-tool-contract.test.ts` verifica nomes e escopos desta tabela contra esses registros e o dispatcher.

| Ferramenta | Escopo requerido | Descrição / Módulo |
| :--- | :--- | :--- |
| `query_orders_view` | `orders:read` | Consultar fila de produção e status de pedidos |
| `daily_briefing` | `orders:read` | Raio-x operacional de entregas e prazos do dia |
| `query_delivery_schedule` | `orders:read` | Consultar cronograma consolidado de entregas |
| `extract_order_draft` | `orders:draft` | Montar rascunho de pedido estruturado |
| `get_order_form` | `orders:draft` | Obter formulário estruturado para novo pedido (widget `ui://luisices/order-create/v5.html`) |
| `create_order` | `orders:create` | Criar e registrar pedido oficial com `items[]`, `isGift`, `isExchange` e idempotência |
| `get_order_edit_form` | `orders:update` | Obter formulário estruturado para edição (widget `ui://luisices/order-edit/v5.html`) |
| `update_order` | `orders:update` | Atualizar dados, `items[]` (com `isGift`), `isExchange` e valores de um pedido |
| `add_order_item` | `orders:update` | Incluir item (inclusive brinde `isGift`) em pedido existente |
| `update_order_status` | `orders:update` | Alterar status (`pending`, `in-progress`, `completed`, `cancelled` com `cancelReason` opcional e reabertura) |
| `archive_order` | `orders:update` | Arquivar pedido concluído (`completed`) e pago (`paid`, incluindo permutas) |
| `unarchive_order` | `orders:update` | Desarquivar pedido, restaurando-o para a fila principal |
| `update_delivery_details` | `orders:update` | Atualizar informações de entrega/frete |
| `query_order_payments` | `payments:read` | Consultar pagamentos e histórico de um pedido |
| `get_order_payment_form` | `payments:write` | Abrir formulário de registro de pagamento (widget `ui://luisices/payment-register/v5.html`) |
| `register_order_payment` | `payments:write` | Registrar pagamento recebido para um pedido |
| `query_customers` | `customers:read` | Buscar clientes e contatos no sistema |
| `get_customer_history` | `customers:read` | Obter histórico detalhado de compras do cliente |
| `create_customer` | `customers:create` | Cadastrar novo cliente na base do ateliê |
| `update_customer` | `customers:update` | Atualizar dados cadastrais de um cliente |
| `get_financial_summary` | `financial:read` | Resumo financeiro de pedidos por data de criação (Admin; não é DRE nem fluxo de caixa) |
| `get_user_summary` | `team:read` | Auditoria de desempenho da equipe (Admin) |
| `calculate_pricing_estimate` | `pricing:estimate` | Calculadora rápida de preço sugerido e margem |
| `calculate_artisan_pricing` | `pricing:estimate` | Cálculo detalhado de precificação artesanal |
| `list_supplies` | `supplies:read` | Consultar insumos, estoque disponível e custos |
| `list_pricing_models` | `pricing:models:read` | Consultar receitas salvas de precificação |
| `get_pricing_model` | `pricing:models:read` | Obter detalhes de um modelo de precificação |
| `save_pricing_model` | `pricing:models:write` | Criar ou atualizar receita/modelo de precificação (com suporte a `idempotencyKey`) |
| `get_quote_form` | `quotes:write` | Abrir formulário para criar ou editar um orçamento (widget `ui://luisices/quote-form/v7.html`) |
| `query_quotes` | `quotes:read` | Pesquisar e consultar orçamentos de clientes |
| `create_quote` | `quotes:write` | Criar orçamento com `items[]`, brinde `isGift`, desconto, permuta `isExchange`, entrega/condições e idempotência |
| `update_quote` | `quotes:write` | Editar orçamento ainda não aprovado, convertido ou cancelado (com prévia, confirmação e idempotência) |
| `update_quote_status` | `quotes:write` | Atualizar status (`draft`, `sent`, `approved`, `rejected`, `expired`) com timestamps ou converter atomicamente em pedido |
| `list_store_products` | `store:read` | Consultar produtos disponíveis na vitrine/lojinha |
| `list_products` | `products:read` | Consultar produtos internos; dados de custo não são expostos |
| `create_product` | `products:write` | Cadastrar produto interno com prévia, confirmação e idempotência |
| `update_product` | `products:write` | Editar produto interno sob escopo de proprietário/equipe |
| `create_store_product` | `store:write` | Cadastrar produto de vitrine mantendo `active` e `status` coerentes |
| `update_store_product` | `store:write` | Editar produto de vitrine e sincronizar estado de publicação |
| `toggle_store_product_status` | `store:write` | Definir status `active`, `paused` ou `hidden` |
| `list_catalog_orders` | `store:read` | Consultar pedidos recebidos pela lojinha |
| `update_catalog_order_status` | `store:write` | Atualizar pedido recebido; pedidos convertidos ficam bloqueados |
| `convert_catalog_order_to_order` | `store:write` | Requer também `orders:create`; revalida preço legado dentro da transação, cria pedido/ledger e vincula conversão atomicamente |
| `generate_whatsapp_message` | `whatsapp:compose` | Gerar mensagens para cobrança, aviso ou entrega |
| `search_gallery_portfolio` | `gallery:read` | Buscar fotos e modelos no acervo da galeria |

Ferramentas que gravam dados devem ser usadas com os campos de prévia, confirmação explícita, controle de versão e/ou idempotência definidos no schema de cada operação. A autorização é validada novamente pelo backend em cada chamada. `create_order` mantém o contrato legado de execução após autorização do host quando `confirmed` está ausente; não se deve inferir que todos os conectores apresentam a mesma tela de confirmação.

#### Paridade MCP com a loja e o catálogo (Onda 3)

* `create_customer` e `update_customer` aceitam `birthday` em `AAAA-MM-DD`, `country` e os status do frontend (`active`, `vip`, `recurring`, `defaulter`, `partner`); telefone é comparado por dígitos e duplicatas acessíveis são bloqueadas.
* `create_order` e `register_order_payment` aceitam os aliases pt-BR anunciados nos schemas e normalizam para o enum financeiro canônico (incluindo `boleto`/`outro` como forma genérica de transferência). Pagamentos em permuta ou pedido cancelado são bloqueados. Histórico, evento, pedido, ledger e recibo idempotente são escritos na mesma transação.
* `calculate_artisan_pricing` aplica `paymentFeePercent` explícito ou o percentual configurado no ateliê. O sistema não mantém alíquotas distintas por forma de pagamento; `paymentMethod` identifica o método, sem presumir taxas bancárias.
* `save_pricing_model` preserva campos de receita do frontend: perdas, modo/percentual/tempo de mão de obra, setup, taxa, kits, unidades e rendimento por folha. Edições parciais mantêm a mão de obra proporcional; quando perdas e taxa são omitidas, usa e persiste as configurações do ateliê. `list_supplies` inclui fornecedor, compra, embalagem, estoque mínimo e necessidade de reposição.
* Produtos internos usam a coleção `products`; a vitrine usa `storeProducts`. Status da vitrine é gravado em conjunto (`hidden` implica `active: false`; `active` e `paused` implicam `active: true`) e incrementa `storeSettings/public.catalogVersion` na mesma transação para invalidar o cache público.
* `create_store_product` aceita URL HTTPS externa válida como foto opcional e nasce como o front (Núcleo A, item 7): grava somente `imageUrl`, sem `images` nem `galleryRevision` — a galeria canônica nasce no primeiro commit de galeria. Se a URL resolve para um caminho gerenciado canônico, o caminho precisa pertencer ao ID novo e o objeto precisa existir com `contentType: image/webp` e metadata `productId`/`assetId`/`userId` conferindo com o caminho; qualquer divergência rejeita a criação com `invalid-argument`. URL externa não passa por validação de objeto. (Histórico: a correção do P2 da PR #480 (Codex, comentário 5106387534) tratava a foto como galeria singleton canônica já no nascimento; o comportamento foi alinhado ao do front pelo item 7.) `update_store_product` continua aceitando somente `imageUrl`: uma URL HTTPS externa pode virar a capa, e fotos já ligadas ao produto são preservadas por commit com `galleryRevision`; remover a capa promove a próxima foto quando o lifecycle do asset é rastreável. URLs novas nos domínios gerenciados de CDN/Storage precisam identificar um asset canônico do produto; referências legadas não canônicas só podem ser preservadas quando já pertencem à galeria atual e precisam de migração antes de remoção/exclusão. O MCP não recebe ferramenta de upload/reordenação nem acesso a `storagePath`; HTTP é rejeitado.
* `convert_catalog_order_to_order` exige acesso de loja e `orders:create`. Impede duplicidade, limita a conversão a 20 itens por pedido de produção, revalida preços de pedidos legados sem `verifiedByServer` dentro da transação e grava pedido, ledger, recibo e vínculo no pedido recebido juntos. As observações gravadas no pedido de produção respeitam o limite de 1.000 caracteres; o texto integral do cliente permanece no pedido original da lojinha.
* Os formulários MCP de orçamento e pagamento são widgets dedicados, vinculados a `get_quote_form` e `get_order_payment_form`, respectivamente, preservando os escopos existentes e exigindo prévia e confirmação no servidor.

#### Regras de Orçamentos, Conversão e Idempotência (Onda 2)

* **Estrutura de Orçamento (`create_quote` e `update_quote`):** Aceita múltiplos `items[]` (1 a 20 itens, com suporte a brinde `isGift: true` exigindo `unitPrice === 0`), `discount` + `discountType` (`percent` ou `fixed`), `isExchange`/`exchangeNotes`, `deliveryDate`, `deliveryType` (`pickup`/`delivery`), `deliveryAddress`, `paymentCondition`, `tags` (até 20), `validUntil` (`AAAA-MM-DD`) e `status` inicial (`draft` ou `sent`). Orçamentos com 100% de itens brinde são bloqueados quando `isExchange` não é `true`.
* **Edição (`update_quote`):** Exige prévia (`confirmed: false`) e confirmação explícita (`confirmed: true`) com `idempotencyKey`. Aceita tags como nomes em texto ou objetos `{ name, color }`, permitindo que o widget preserve as cores já cadastradas. Bloqueia edição de orçamentos com status `approved`, `rejected`, `cancelled` ou já convertidos em pedido (`orderId` / `convertedOrderId`).
* **Ciclo de Vida e Conversão Atômica (`update_quote_status`):** Registra timestamps por status (`sentAt`, `approvedAt`, `rejectedAt`, `expiredAt`) e bloqueia aprovação quando `validUntil` já venceu no fuso `America/Sao_Paulo`. Com `status: "approved"` e `convertToOrder: true`, executa transação atômica que aloca descontos proporcionalmente em `BigInt` (centavos) nos itens do pedido, preserva `isExchange` (zerando cobrança) e `tags`, cria o registro correspondente em `salesLedger` e incrementa `totalOrders`/`totalSpent` do cliente vinculado quando não é permuta.
* **Idempotência:** `create_quote`, `update_quote`, `update_quote_status` e `save_pricing_model` validam `idempotencyKey` (8 a 128 caracteres `[A-Za-z0-9._:-]`), vinculando o recibo em `mcpIdempotency` ao usuário, ferramenta e hash canônico do payload (`replayed: true` em repetição idêntica e erro `already-exists` em reuso com argumentos distintos).

## 6. Suporte Nativo ao Protocolo MCP (JSON-RPC 2.0)

Além das chamadas REST OpenAPI, o endpoint aceita requisições no padrão nativo do **Model Context Protocol (MCP)** via `POST /chatGptToolsEndpoint`.

### 6.1 Handshake Inicial (`method: "initialize"`)

**Requisição:**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2024-11-05",
    "clientInfo": {
      "name": "Claude Desktop / Cursor Agent",
      "version": "1.0"
    }
  }
}
```

**Resposta:**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2024-11-05",
    "capabilities": {
      "tools": {
        "listChanged": false
      }
    },
    "serverInfo": {
      "name": "luisices-mcp-server",
      "version": "1.0.0"
    },
    "instructions": "Servidor MCP oficial do Ateliê Luisices para consulta de pedidos, produção, clientes e orçamentos."
  }
}
```

---

### 6.2 Execução de Ferramenta via MCP (`method: "tools/call"`)

**Requisição:**
```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "query_orders_view",
    "arguments": {
      "status": "pendente",
      "limit": 2
    }
  }
}
```

**Resposta:**
```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "🔎 2 pedidos encontrados.\n• #2026-0042 · Cliente Exemplo · Kit Festa · 15/11/2026 · Em produção\n• #2026-0043 · Outra Cliente · Topo de Bolo · 16/11/2026 · Pendente"
      }
    ],
    "structuredContent": {
      "totalFound": 2,
      "hasMore": false,
      "orders": [
        {
          "orderId": "pedido-sintetico-0042",
          "orderNumber": "#2026-0042",
          "customerName": "Cliente Exemplo",
          "productName": "Kit Festa",
          "quantity": 1,
          "status": "in-progress",
          "deliveryDate": "2026-11-15"
        },
        {
          "orderId": "pedido-sintetico-0043",
          "orderNumber": "#2026-0043",
          "customerName": "Outra Cliente",
          "productName": "Topo de Bolo",
          "quantity": 1,
          "status": "pending",
          "deliveryDate": "2026-11-16"
        }
      ]
    },
    "isError": false
  }
}
```

---

### 6.3 Widgets Interativos (MCP Apps: `resources/list` e `resources/read`)

O endpoint MCP publica cinco recursos HTML (`mimeType: "text/html;profile=mcp-app"`) anunciados em `tools/list` através de `_meta.ui.resourceUri` e `openai/outputTemplate`. Os formulários declaram suporte a `inline` e `fullscreen` nos metadados do recurso e em `ui/initialize`; podem pedir tela cheia somente quando o host informar que ela está disponível, mantendo o modo inline como fallback. A lista de pedidos é um resumo compacto somente para leitura e permanece inline. O CSS respeita o tema do ChatGPT com tokens semânticos e cores do sistema, reservando a cor Luisices para acentos. Mudanças visuais devem atualizar a versão do URI `ui://`, que funciona como chave de cache do host. Nenhum recurso adiciona escopos OAuth; a listagem/leitura respeita os escopos já existentes para cada fluxo.

* `ui://luisices/order-create/v5.html` — vinculado a `get_order_form` (requer `orders:draft` ou `orders:create` para listagem/leitura). Permite montar pedidos com múltiplos `items[]`, marcação de brinde (`isGift`), permuta (`isExchange`) e pagamento inicial.
* `ui://luisices/order-edit/v5.html` — vinculado a `get_order_edit_form` (requer `orders:update` para listagem/leitura). Permite editar itens, brindes, permuta, etapa (`cancelled` com `cancelReason` opcional e reabertura) e acionar `archive_order` / `unarchive_order`.
* `ui://luisices/quote-form/v7.html` — vinculado a `get_quote_form` (requer `quotes:write`). Omissão de `quoteNumber` abre criação; informá-lo carrega orçamento editável no escopo do usuário. Permite revisar itens, brindes, desconto, permuta, entrega, validade e tags. Na edição, a mutação usa o ID resolvido do documento, mantendo o número do orçamento para exibição; voltar da prévia restaura os campos preenchidos e tags existentes mantêm nomes e cores. A comparação da data de entrega usa o valor original carregado, enquanto o rascunho mantém separadamente o valor atual do campo; assim, data antiga sem alteração é omitida do payload e alterações/limpezas explícitas sobrevivem a retornos repetidos da prévia (limpeza envia `null`). `create_quote` / `update_quote` são chamados primeiro em prévia e só gravam após confirmação no widget.
* `ui://luisices/payment-register/v5.html` — vinculado a `get_order_payment_form` (requer `payments:write`). Mostra total, recebido e saldo autorizado do pedido, coleta valor/forma/observação e exige confirmação explícita antes de chamar `register_order_payment`. O widget usa o ID resolvido do documento para registrar pagamento sem ambiguidade entre números sequenciais repetidos; ao voltar da prévia, restaura o valor parcial, a forma de pagamento e a observação digitados.
* `ui://luisices/order-list/v2.html` — vinculado a `query_orders_view` (requer `orders:read`). Exibe os resultados em cartões responsivos, com status, cliente, produto, quantidade, entrega e valor somente quando a resposta autorizada inclui dados financeiros. Não oferece ações de escrita e mantém o resultado estruturado/textual para clientes sem suporte a widgets.

O formulário de edição de pedido também cobre inclusão e remoção de itens (até 20). As demais ferramentas de consulta e mudança simples de status continuam no formato textual, pois não precisam de um formulário de coleta de dados. Os widgets de cotação e pagamento executam somente as ferramentas já autorizadas e mantêm a validação, o RBAC, as regras financeiras e a idempotência no backend.

---

## 7. Tabela de Erros HTTP e Tratamento

| Código HTTP | Erro (`error`) | Causa / Descrição | Ação Recomendada |
| :---: | :--- | :--- | :--- |
| `400` | `INVALID_ARGUMENT` | Parâmetros obrigatórios ausentes ou em formato incorreto. | Corrigir o JSON da requisição conforme a especificação. |
| `401` | `UNAUTHORIZED` | Cabeçalho `Authorization` ausente, chave desativada ou expirada. | Fornecer uma chave `lui_...` válida ou realizar login OAuth. |
| `403` | `SCOPE_PERMISSION_DENIED` | A chave/usuário não possui o escopo necessário para a ferramenta. | Atribuir o escopo requerido na chave no painel do Luisices. |
| `403` | `PROFILE_SCOPE_PERMISSION_DENIED` | A chave contém o escopo, mas o perfil não tem a permissão MCP/de módulo correspondente. | Revisar as funcionalidades MCP e a permissão do módulo no perfil. |
| `403` | `ADMIN_REQUIRED` | Tentativa de executar ferramenta administrativa de resumo financeiro ou equipe. | Utilizar uma conta com perfil Administrador. |
| `404` | `TOOL_NOT_FOUND` | O nome da ferramenta informado na URL não existe. | Verificar a ortografia do nome da ferramenta em `/openapi.json`. |
| `429` | `RATE_LIMIT_EXCEEDED` | Limite de 60 requisições/hora excedido para a chave. | Aguardar o reset da janela de tempo ou aumentar o limite. |
| `500` | `TOOL_EXECUTION_ERROR` | Erro durante o processamento interno na regra de negócio do Firebase. | Consultar os logs detalhados na coleção `mcpAuditLogs`. |

---

## 8. Massa de Dados Fictícios e Guia de Testes

Para realizar testes integrados no ChatGPT Actions ou cliente MCP, utilize os dados fictícios padronizados abaixo:

### Massa Fictícia Padronizada para Testes:
* **Cliente de Teste:** `Cliente Exemplo`
* **Telefone Fictício:** `<TELEFONE_FICTICIO>`
* **Produto de Teste 1 (Normal):** `Kit Festa Luxo Safari Baby 3D (30 peças)` — **Valor:** `R$ 350,00` — **Sinal:** `R$ 175,00`
* **Produto de Teste 2 (sem sinal; aprovação administrativa):** `50 Caixas Personalizadas Bodas de Ouro` — **Valor:** `R$ 1.600,00` — **Sinal:** `R$ 0,00`
* **Data de Entrega Futura de Teste:** `2026-11-15`

### Roteiro Recomendado de Validação no ChatGPT:
1. **Teste de Consulta:** * "Mostre o raio-x das operações de hoje do ateliê."* → Aciona `daily_briefing`.
2. **Teste de Precificação:** * "Quanto devo cobrar para fazer 20 caixas milk luxo com custo de R$ 40 de papel e 2 horas de trabalho?"* → Aciona `calculate_pricing_estimate`.
3. **Teste de Formulário:** * "Quero fazer um novo pedido."* → Aciona `get_order_form`.
4. **Teste de Rascunho:** * "Monte um rascunho de pedido para a Cliente Exemplo, telefone <TELEFONE_FICTICIO>, 30 caixas safari baby no valor de R$ 350 para o dia 15/11/2026."* → Aciona `extract_order_draft`.
5. **Teste de Registro Oficial com Idempotência & Trava Financeira:** * "Confirme e registre o pedido de 50 Caixas Bodas de Ouro para a Cliente Exemplo por R$ 750 para entrega em 15/11/2026."* → Aciona `create_order` e gera o alerta de aprovação financeira (> R$ 500).

---
*Documentação gerada e mantida no repositório em `/docs/INTEGRACAO_CHATGPT_MCP.md`.*

## Gestão de acesso no perfil do usuário

O administrador configura o acesso em **Usuários → editar usuário → Acesso pelo ChatGPT e assistentes**. O interruptor geral desativa a integração sem apagar as funcionalidades escolhidas. Uma lista explicitamente vazia não permite funcionalidades. A tela de Configurações → Integrações mantém chaves, sessões e auditoria e oferece um atalho para a gestão de usuários.

Os escopos configurados são preservados ao editar nome ou permissões de outros módulos. Clientes antigos que omitem `permissions.mcpScopes` também preservam o valor atual no backend. Um valor explícito enviado ao cadastro/edição deve ser uma lista sem duplicatas de escopos conhecidos.

Para perfis não administrativos, as funcionalidades MCP respeitam permissões explícitas dos módulos: leitura e rascunhos dependem de visualizar Pedidos; criação depende de criar Pedidos; consultas de clientes, precificação e galeria dependem de visualizar os respectivos módulos; composição de mensagens depende de WhatsApp. Perfis legados sem o módulo configurado mantêm a compatibilidade existente. Administradores continuam sujeitos à lista MCP configurada e aos escopos consentidos, com elegibilidade para funcionalidades administrativas.

Restringir um módulo não acrescenta escopos ao token. O backend recalcula a interseção nas chamadas e na renovação. Ao ampliar as permissões, o usuário pode precisar reconectar para consentir novos escopos. Presets de novos perfis contêm somente funcionalidades suportadas pelo servidor.
