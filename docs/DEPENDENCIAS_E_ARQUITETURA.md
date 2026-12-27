# Arquitetura e dependências

Revisão estrutural inicial: **10/10/2026**. Fluxos de pedidos e publicação atualizados em **25/10/2026**; inicialização das Functions em **26/10/2026**, na `develop`. Visão de infraestrutura, ambientes, fluxos operacionais e estratégia de segredos atualizada em **20/12/2026**; integração de consulta de CEP (ViaCEP) registrada em **20/12/2026**. Este mapa descreve relações verificáveis no repositório; não substitui inventário de serviços configurados na nuvem.

> **Como manter este documento:** atualize-o sempre que mudarem domínios de Functions, Workers da Cloudflare, fluxos operacionais (e-mail, WhatsApp, Copiloto, MCP), ambientes ou a estratégia de segredos. A revisão documental faz parte de qualquer mudança nesses temas — ver a skill `luisices-documentation` em `.agents/skills/`.

## Visão geral da infraestrutura

```
                         ┌──────────────────────────── CLIENTES ────────────────────────────┐
                         │  Navegador (app web)   Alexa   ChatGPT/Muse (MCP)   WhatsApp    │
                         └──────┬──────────────────┬──────────────┬───────────────┬────────┘
                                │                  │              │               │
        ┌───────────────────────▼──────────────────▼──────────────▼───────────────▼───────────────────────┐
        │                              BORDA — CLOUDFLARE (DNS + Workers)                                │
        │   api-worker  → roteia api.* p/ Functions e Vercel (DEV/Beta), injeta token de origem (x-cf-origi│
        │   cdn-worker  → cache de mídia/assets        frontend-worker → serve o app                       │
        └──────┬──────────────────────────────────────────────┬───────────────────────┬──────────────────┘
               │                                              │                       │
   ┌───────────▼────────────┐                    ┌────────────▼───────────┐   ┌───────▼──────────────┐
   │ FRONTEND (app web)     │                    │  BACKEND — FIREBASE    │   │  GATEWAY WHATSAPP    │
   │ React 19 + Vite + TS   │                    │  Cloud Functions       │   │  Evolution API       │
   │ Tailwind "Ateliê &     │                    │  Node 22               │   │  wa.luisices.com.br  │
   │ Afeto")                │                    │  61 funções em prod    │   │                      │
   │ Produção: Cloudflare   │                    │  63 no dev             │   └───────┬──────────────┘
   │ frontend-worker (dist) │                    └────────────┬───────────┘           │
   │ DEV/Beta: Vercel       │                                 │                       │
   └───────────┬────────────┘                    ┌────────────▼───────────┐           │
               │                                 │  DADOS — FIREBASE      │           │
               └──────────────┬─────────────────▶│  Firestore, Storage,   │◀──────────┘
                              │                  │  Auth                  │   webhook de
                              │                  └────────────┬───────────┘   mensagens
                              │                               │
        ┌─────────────────────▼───────────────────────────────▼──────────────────────┐
        │                        INTEGRAÇÕES EXTERNAS                                 │
        │  Resend (e-mail)   Gemini (Copiloto)   SuperFrete   Sentry (erros)   ViaCEP  │
        └─────────────────────────────────────────────────────────────────────────────┘
```

Dispatchers serverless em `api/*.ts` (Vercel, somente nos ambientes DEV/Beta): `ai-chat`, `mcp-server`, `mcp-admin`, `alexa`, `order-tracking`, `communications-admin` e rotas do catálogo público. As duas Functions a mais no DEV são as do SuperFrete em sandbox (`calculateSuperfreteShipping` e `createSuperfreteLabel`), que só existem quando o projeto é o de desenvolvimento.

## Ambientes

| Ambiente | Projeto Firebase | Domínio de API | Branch | Publicação |
|---|---|---|---|---|
| DEV | `luisices-dev` | `api.dev.luisices.com.br` | `develop` | Automática a cada push (workflow `deploy-dev`) |
| Beta | — (projeto Vercel `luisices`) | — | SHA promovido manualmente | Promoção manual de SHA já validado no DEV |
| Produção | `papelaria-dashboard` | `api.luisices.com.br` | `main` | Release a partir da `main` (workflow `deploy-production`) |

Os ambientes DEV e Produção são projetos Firebase separados, com Firestore, Storage e segredos próprios; não compartilham dados.

## Entrypoints e execução

- Frontend: [src/main.tsx](../src/main.tsx) → [src/app/App.tsx](../src/app/App.tsx) → [rotas](../src/app/routes.tsx).
- Backend: [functions/index.js](../functions/index.js), que resolve os exports por domínio sob demanda com o padrão lazy `expose()`, preservando a descoberta completa no deploy. São 61 Functions em produção e 63 no DEV (as 2 extras são o sandbox do SuperFrete). O deploy de Functions é seletivo por domínio: o escopo é resolvido a partir dos arquivos alterados (ver "Publicação e configuração"). Firestore Admin prefere REST na nuvem; o emulador mantém gRPC. Estratégia, custos e validação em [Desempenho das Functions](DESEMPENHO_FUNCTIONS.md).
- Build: [vite.config.ts](../vite.config.ts), com React/TypeScript e saída em `dist`.
- Runtime de Functions: **Node.js 22**, em [firebase.json](../firebase.json) e [functions/package.json](../functions/package.json).
- O protótipo Express foi removido. Não existe backend Studio separado no fluxo publicado por esses workflows.

```mermaid
flowchart TD
  UI["Aplicação React"] --> SDK["Firebase SDK"]
  SDK --> DATA["Auth, Firestore, RTDB e Storage"]
  SDK --> PROXY["Cloudflare API Worker"]
  PROXY --> FN["Cloud Functions por domínio"]
  VERCEL_BETA["Vercel Beta — projeto luisices"] --> SDK
  VERCEL_DEV["Vercel Dev — projeto luisices-dev (frontend + Functions)"] --> SDK
  VERCEL_BETA --> PROXY
  VERCEL_DEV --> PROXY
  PROXY --> VERCELEDGE["Vercel Functions (rotas selecionadas)"]
  FN --> DATA
  FN --> AI["Gemini"]
  FN --> MAIL["Resend"]
  FN --> WA["Evolution API"]
  ALEXA["Alexa Skill"] --> FN
```

O navegador também utiliza serviços de observabilidade, a consulta de CEP do ViaCEP (ver "Consulta de CEP (ViaCEP)") e URLs de mídia. O CDN de mídia é uma integração externa; não inferir configuração de cache, permissões do bucket ou disponibilidade apenas pelo domínio.

A vitrine pública usa `src/app/utils/publicCatalogApi.ts` para buscar produtos e configurações visuais em uma única resposta HTTP do catálogo; a resposta pode incluir `storefrontSettings` restrito a campos públicos. A callable `getPublicCatalogProducts` mantém seu resultado `{ products }`. A página carrega Firebase como fallback/checkout sob demanda; a autenticação administrativa também é isolada da entrada da loja.

## Dependências por responsabilidade

| Área | Pacotes/serviços | Uso |
|---|---|---|
| Aplicação | React, React DOM, TypeScript, Vite, React Router | Componentes, tipagem, build e navegação |
| Interface | Tailwind, Radix, Lucide, Sonner, Motion | Estilos, componentes e feedback |
| Formulários | React Hook Form, Zod, resolvers | Entrada e validação |
| Dados | Firebase SDK | Auth, Firestore, RTDB, Storage, Analytics e Performance; Firestore usa cache em memória; Auth usa `browserLocalPersistence` (localStorage) com sincronização entre abas e expiração configurável por inatividade |
| Backend | firebase-admin, firebase-functions | Operações administrativas, callables e eventos |
| E-mail | Resend, Firebase Storage, IndexedDB/Web Crypto no navegador | Envio/webhook Resend; corpos recebidos grandes em objetos privados carregados sob demanda e, após leitura, cache local criptografado por usuário com TTL/limites; leitura web direta exige CORS restrito aos domínios DEV/Beta em `storage.cors.dev.json` |
| WhatsApp | Evolution API via HTTP | Envio, histórico e webhook |
| Endereços | ViaCEP via HTTP (frontend) | Preenchimento automático de endereço a partir do CEP |
| IA | Gemini via HTTP | Chat com ferramentas e análise de imagens |
| Voz | ASK SDK e verificação de requisições | Integração Alexa |
| Exportação | xlsx, jspdf, jspdf-autotable | Excel e PDF sob demanda |
| Segurança de conteúdo | DOMPurify | Sanitização de conteúdo exibido |
| Observabilidade | Sentry, Firebase Analytics/Performance | Erros e métricas do frontend |
| Testes | Vitest, Playwright, rules-unit-testing, Emulator Suite | Unitários, E2E e regras |
| Imagens | sharp | Otimização local de recursos |

Versões declaradas: [package.json](../package.json) e [functions/package.json](../functions/package.json).
Versões resolvidas: [package-lock.json](../package-lock.json) e [functions/package-lock.json](../functions/package-lock.json).
Um pacote listado não comprova que todos os seus recursos estejam habilitados. Por exemplo, dependências PWA não significam que haja um service worker ativo.

## Organização interna

| Local | Responsabilidade |
|---|---|
| `src/app/pages` e `src/app/components` | Telas, formulários e componentes |
| `src/services` | Operações e contratos de acesso Firebase |
| `src/hooks` e contextos | Assinaturas, autenticação e estado compartilhado |
| `src/app/utils` | Cálculos, formatação e regras reutilizáveis |
| `functions/users` | Contas, convites, claims, sessões e sincronização |
| `functions/orders` | Criação autoritativa, edição financeira, ledger/estatísticas atômicos, recibos, encomendas públicas e acompanhamento |
| `functions/email` | Envio, recebimento, anexos, idempotência e limpeza |
| `functions/whatsapp` | Conversas, autorização, integração e persistência de eventos |
| `functions/ai` | Prompt, schemas, repositórios, ferramentas e orçamento de uso |
| `functions/mcp` | Endpoint de ferramentas MCP, OAuth, chaves de API, escopos e auditoria |
| `functions/alexa` | Identidade, diálogo, rascunhos e criação confirmada |
| `functions/superfrete` | Cotação e etiquetas de frete (sandbox, somente DEV) |
| `functions/media` | Mídia da galeria (`galleryMedia`) |
| `functions/common` | Utilitários, limites e parâmetros compartilhados |

## Dados principais

| Grupo | Coleções/serviço usados |
|---|---|
| Operação | `orders`, `customers`, `products`, `quotes`, `gallery`, `exchanges` |
| Histórico financeiro | `salesLedger`, `salesMonthlySummaries` |
| Precificação | `supplies`, `pricingRecipes`, `pricingSettings`, `purchaseHistory`, `productionTracking` |
| Loja | `storeProducts`, `catalogOrders`, `storeSettings` |
| Usuários | `userProfiles` e preferências em `users` |
| Atendimento | `sentEmails`, `whatsapp_chats`, `whatsapp_messages` e coleções auxiliares dos módulos |
| Presença | Realtime Database, separado do Firestore |
| Mídia | Cloud Storage e URLs de CDN |
| IA/Alexa | Registros de uso, orçamento, vínculos e rascunhos gerenciados pelos módulos |

Este quadro não é uma concessão de acesso. Regras executáveis: [Firestore](../firestore.rules), [RTDB](../database.rules.json), [Storage](../storage.rules); operações privilegiadas também validam o chamador nas Functions.

## Pedidos: gravação e recuperação

Toda criação do painel, incluindo importações e duplicações, usa `createOrder`. A Function valida autorização/dados e grava pedido, ledger, contador, estatísticas e eventos iniciais na transação. O Firestore nega criação direta pelo cliente. `updateComplexOrder` trata edições financeiras, itens, cliente vinculado, status, workflow de produção e archive/unarchive; operações idempotentes preservam o comando e a versão. Atualizações simples de pedido compatíveis com a allowlist do backend também passam por essa Function; campos legados não suportados continuam sujeitos à allowlist restrita das Rules. O backfill `backfillSalesLedger` cria registros ausentes sem sobrescrever ledger existente.

As mutações via Admin SDK não consomem avaliações das regras client-side. Isso retira esses cálculos do caminho sujeito ao limite CEL, mantendo as regras como barreira para acessos diretos. O limite funcional é de 1 a 20 itens estruturados (constante `MAX_ORDER_ITEMS`, no backend em `functions/ai/repositories.js` e no frontend em `src/app/utils/orderLimits.ts`); pedidos simples/legados sem lista são aceitos quando válidos.

## Orçamentos: gravação e recuperação

Criar e editar orçamentos segue o mesmo padrão dos pedidos: o cliente chama as callables `createQuote`/`updateQuote` (`functions/orders`), que validam autorização e perfil, calculam itens, desconto e total no backend e gravam com Admin SDK — a criação também atualiza o contador de orçamentos e usa a idempotência da criação de pedidos (chave como ID do documento, recibo no próprio documento). As Rules negam toda criação direta em `quotes` e restringem o update direto aos campos de status (`status` e carimbos de transição); a exclusão continua direta, sob permissão `quotes:delete`. A família matemática CEL de orçamentos foi removida das Rules porque sua extensão desenrolada estourou o limite de 1.000 avaliações já em 11 itens (ver [segurança/CEL](SEGURANCA_LIMITE_CEL_PEDIDOS.md)). O teto de itens de orçamento é o mesmo dos pedidos: 20.

Na criação, o ID e o hash do comando distinguem repetição de nova compra. Na edição, `orders/{id}/operationReceipts/{operationId}` vincula usuário, comando e versão aplicada. Recibos são privados ao backend e preservados. O cliente conserva comandos pendentes por usuário/fluxo na mesma sessão e confirma pelo backend, em vez de inferir sucesso pelo estado atual. Ver [idempotência](IDEMPOTENCIA_PEDIDOS.md) e [segurança/CEL](SEGURANCA_LIMITE_CEL_PEDIDOS.md).

Uploads, cadastro prévio do cliente e baixa de estoque da calculadora não pertencem à transação do pedido. A garantia de idempotência do pedido não torna esses processos atômicos.

## IA: fluxo e limites

A UI envia mensagem, histórico limitado e imagem opcional a `aiAgentChat`. O backend valida a sessão, resolve escopo, reserva orçamento, prepara contexto autorizado e chama o modelo com as ferramentas declaradas. As ferramentas consultam dados ou retornam rascunhos; handlers montam boa parte das respostas de forma determinística.

Quando várias ferramentas são chamadas, pode haver uma rodada adicional de síntese. A configuração limita o trabalho por solicitação. Consultas de pedidos percorrem páginas até um teto operacional; limitar a lista exibida não garante uma quantidade equivalente de leituras no Firestore.

O cache é em memória e não é compartilhado por todas as instâncias. O orçamento possui persistência própria; a telemetria detalhada de consumo de tokens no Firestore foi desativada. Veja [Copiloto](COPILOTO_IA.md).

## Fluxos operacionais principais

### Tabela de integrações externas

Visão consolidada de tudo que o Luisices consome ou expõe para fora; os fluxos com mais detalhe têm subseção própria na sequência.

| Integração | Funcionalidade | Onde é utilizada | Observações |
|---|---|---|---|
| Resend (`api.resend.com`) | Envio e recebimento de e-mails; caixa de entrada do app | `functions/email` (`sendCustomEmail`, `resendReceivingWebhook`) e painel de e-mails | Chave `RESEND_API_KEY` no Secret Manager; webhook com `RESEND_WEBHOOK_SECRET` pareado (ver "E-mail recebido (Resend)"); DEV e Produção |
| ViaCEP (`viacep.com.br`) | Preenchimento de endereço a partir do CEP | Frontend: `src/app/utils/cepLookup.ts`; `CustomerFormDialog`, `BusinessInfoSection`, `SuperfreteGenerateLabelDialog` | API pública, sem chave e sem custo; chamada direta do navegador; falha não bloqueia o formulário (ver "Consulta de CEP (ViaCEP)") |
| Google Gemini (`generativelanguage.googleapis.com`) | Copiloto (chat com ferramentas) e enriquecimento de galeria/loja | `functions/ai` (`aiAgentChat`, `enrichGalleryItemWithAi`, `enrichStoreProductWithAi`); `api/ai-chat.ts` (DEV/Beta) | Chave `GEMINI_API_KEY` no Secret Manager; orçamento de uso próprio do módulo de IA |
| Cloudflare Workers AI — Gemma 4 (`api.cloudflare.com/.../ai/v1/chat/completions`) | Provedor primário de visão do enriquecimento de produto da lojinha e do enriquecimento de item da galeria, com Gemini de fallback automático | `functions/ai` (`gemmaClient.js`, `storeVisionProvider.js`, via `enrichStoreProductWithAi` e `enrichGalleryItemWithAi`); `api/ai-chat.ts` (DEV/Beta) | Atrás das flags `GEMMA_VISION_STORE_ENABLED` e `GEMMA_VISION_GALLERY_ENABLED` (desligadas por padrão); token dedicado `CLOUDFLARE_WORKERS_AI_TOKEN` no Secret Manager (só DEV nesta fase; sincronizado pelo step de secrets do `deploy-dev.yml` a partir do secret `DEV_CLOUDFLARE_WORKERS_AI_TOKEN` do GitHub, opcional — ausência não falha o deploy) e `CLOUDFLARE_ACCOUNT_ID` como configuração; thinking sempre desligado; o chat não usa |
| SuperFrete (`sandbox.superfrete.com`) | Cotação de frete e geração de etiquetas | `functions/orders/superfrete.js` e diálogos de envio do app | Somente DEV (sandbox); token `SUPERFRETE_SANDBOX_TOKEN`; as Functions nem são expostas em Produção |
| Evolution API (`wa.luisices.com.br`) | Gateway de WhatsApp: envio, recebimento e sincronização de conversas | `functions/whatsapp` (`evolutionWhatsAppWebhook`, `sendWhatsAppDirectMessage`, sincronização de conversas) | Instância própria (servidor do Caio); chave `EVOLUTION_API_KEY` no Secret Manager |
| Amazon Alexa | Skill de voz: pareamento, rascunhos de pedido e gestão do vínculo | `functions/alexa` (`alexaWebhook` e gestão); `api/alexa.ts` (DEV/Beta) | Verificação das requisições da skill e HMAC de identidade (`ALEXA_IDENTITY_HMAC_KEY`) |
| Sentry | Monitoramento de erros | Frontend e Functions (`functions/common/sentry.js`) | DSN por ambiente (`SENTRY_DSN`) |
| Cloudflare | DNS, Workers de borda (`api-worker`, `cdn-worker`, `frontend-worker`) e cache | Todos os ambientes; frontend de Produção via `frontend-worker` | Injeta o token de origem (`x-cf-origin-token`) que as Functions exigem |
| Vercel | Hospedagem do app e das rotas serverless `api/*.ts` | Somente DEV/Beta (projetos `luisices-dev` e `luisices`) | Produção não usa Vercel: o frontend sai pelo `frontend-worker` da Cloudflare |
| Firebase / Google Cloud | Firestore, Storage, Auth, Cloud Functions e Secret Manager | Plataforma base de todo o sistema | Dois projetos isolados: `luisices-dev` (DEV) e `papelaria-dashboard` (Produção) |
| Home Assistant (`ha.luisices.com.br`) | Encaminha eventos de WhatsApp para a caixa de entrada do Luisices | Integração de entrada, via Worker da Cloudflare | Sistema do próprio Caio; não é serviço de terceiros |
| Clientes MCP (Claude/ChatGPT) | Consomem o endpoint MCP do Luisices (superfície de integração) | `functions/mcp`; `api/mcp-server.ts` (DEV/Beta) | OAuth com registro dinâmico, escopos por chave e auditoria (ver "MCP (ChatGPT/Claude)") |

Links de saída exibidos no app (como `wa.me` e Instagram) são apenas links, não integrações de API, e não entram nesta tabela.

### E-mail recebido (Resend)

```
Remetente → Resend → entrega nos DOIS webhooks (dev + prod)
   → cada função valida a assinatura Svix com o segredo do seu webhook
   → destinatário é do outro ambiente? ── sim → repassa com assinatura interna → projeto dono salva
   └─ não → salva em receivedEmails do próprio Firestore (+ Storage se o corpo for grande)
```

- Há um webhook do Resend por ambiente, apontando para a `resendReceivingWebhook` do respectivo projeto. Como o Resend entrega **todo** evento `email.received` nos **dois** webhooks, cada função decide pelo domínio do destinatário: processa o que é seu e repassa o restante ao projeto irmão, com assinatura interna de encaminhamento.
- O isolamento de caixas é rígido: DEV só processa `@dev.luisices.com.br` e Produção só `@luisices.com.br` (prefixos permitidos: `caio`, `amanda`, `suporte`, `noreply`, `contato`, `atendimento`, com suporte a plus-addressing). Evento cujo destinatário não é permitido é descartado com HTTP 200, sem gravação.
- **`RESEND_WEBHOOK_SECRET`:** guarda o **par** de segredos de assinatura dos dois webhooks, separados por vírgula, **nos dois projetos**. A validação (Svix direta e encaminhamento) aceita qualquer candidato da lista; a assinatura de encaminhamento usa o primeiro. O segredo vive **somente no Secret Manager**: os segredos homônimos do repositório no GitHub (`DEV_RESEND_WEBHOOK_SECRET` e `PROD_RESEND_WEBHOOK_SECRET`) foram removidos em **20/12/2026**, porque o passo "Sincronizar Secrets no Secret Manager (Dev)" do `deploy-dev.yml` — que roda sempre que Functions mudam e chama `scripts/sync-secrets-safe.mjs` — gravava o valor do GitHub por cima do Secret Manager e desfez o par. Com os segredos ausentes no GitHub, a sincronização não fornece valor para o `RESEND_WEBHOOK_SECRET` e o ignora (comprovado no run #1563 do `deploy-dev`, que não criou versão nova do segredo). Se os segredos de assinatura dos webhooks forem rotacionados no painel do Resend, o par precisa ser atualizado **manualmente** no Secret Manager dos dois projetos.
- Histórico: a rejeição da assinatura de encaminhamento (401 nos dois sentidos) fazia o Resend desativar o webhook de DEV repetidamente; a causa e a correção estão registradas na memória operacional de 20/12/2026.

### WhatsApp (Evolution API)

A Evolution API (`wa.luisices.com.br`) recebe as mensagens e chama o webhook das Functions, que persiste conversas e mensagens no Firestore. Adicionalmente, o Home Assistant encaminha eventos para a caixa de entrada do Luisices através do Worker da Cloudflare.

### Copiloto

A UI chama `aiAgentChat` (`functions/ai`). Planners determinísticos (pedidos, clientes, catálogo e equipe) respondem a partir do banco de dados; o que não é determinístico é tratado pelo Gemini. Detalhes de fluxo, limites e orçamento na seção "IA: fluxo e limites" acima e em [Copiloto](COPILOTO_IA.md). Esta seção não altera comportamento do Copiloto; apenas o referencia.

### MCP (ChatGPT/Claude)

O endpoint MCP é exposto pelas Functions (`functions/mcp`) atrás do Worker de API. O acesso usa OAuth com registro dinâmico de cliente, chaves com escopos por chave e logs de auditoria das chamadas. Contrato e escopos em [Integração ChatGPT/MCP](INTEGRACAO_CHATGPT_MCP.md). Esta seção não altera comportamento do MCP; apenas o referencia.

### Consulta de CEP (ViaCEP)

O frontend consulta o ViaCEP (`https://viacep.com.br/ws/{cep}/json/`) diretamente do navegador para preencher o endereço (logradouro, bairro, cidade e UF) a partir do CEP digitado. A consulta central está em `src/app/utils/cepLookup.ts` (`fetchAddressByCep`, com `normalizeCepDigits` e `formatCepInput`), usada pelo diálogo de etiqueta do SuperFrete (`SuperfreteGenerateLabelDialog`); o formulário de cliente (`CustomerFormDialog`) e as informações do negócio (`BusinessInfoSection`) fazem a mesma consulta com chamada direta própria. É uma API pública: sem chave, sem segredo e sem custo, e nenhuma parte passa pelo backend. CEP inexistente (campo `erro` na resposta) ou falha na consulta só exibe um aviso no formulário ("Não foi possível consultar o CEP. Preencha o endereço manualmente."); o preenchimento manual continua disponível — a consulta é conveniência, não dependência.

## Publicação e configuração

A [configuração Firebase](../firebase.json) aponta para regras e índices versionados. O workflow [DEV](../.github/workflows/deploy-dev.yml) pode publicar Hosting, Functions, Firestore/RTDB/Storage e índices. O frontend Dev permanece no Firebase Hosting por padrão; após validação e corte DNS manual, a variável `DEV_FRONTEND_HOSTING_PROVIDER=vercel` pula somente o deploy de Hosting, sem suspender deploys do backend ou regras. Em paralelo, [deploy-vercel-dev.yml](../.github/workflows/deploy-vercel-dev.yml) publica frontend e Functions selecionadas no projeto Vercel separado `luisices-dev`, sem alterar DNS nem Cloudflare por si só. O projeto Beta `luisices` é publicado separadamente por SHA e somente por execução manual de [deploy-vercel-beta.yml](../.github/workflows/deploy-vercel-beta.yml). O [workflow de preview do Worker da vitrine](../.github/workflows/deploy-storefront-worker-previews.yml) publica Dev automaticamente de `develop` e permite promoção manual Beta do mesmo SHA após comprovação de sucesso em Dev; os dois Workers ficam em `workers.dev`, sem rotas customizadas e com `X-Robots-Tag: noindex`. Os dois projetos Vercel compartilham o Firebase Dev configurado; a seleção global `backendRouting.globalMode=gcp` e os switches dos Workers permitem retornar chamadas de aplicação, MCP/OAuth e APIs ao GCP. O [workflow de produção](../.github/workflows/deploy.yml) publica o frontend estático de Produção via **Cloudflare Workers Static Assets** (`cloudflare/frontend-worker/`, rotas `luisices.com.br/*` e `www.luisices.com.br/*`); o [orquestrador de Produção](../.github/workflows/deploy-production.yml) publica seletivamente índices, Functions, Workers, frontend e regras conforme o diff na `main`.

Parâmetros secretos devem ser fornecidos pelos mecanismos de secrets do ambiente. Templates públicos devem conter somente nomes e placeholders. Rotação, permissões de contas de serviço e estado de deploy precisam ser verificados na infraestrutura; não são comprovados por este documento.

### Segredos e observabilidade

- O fluxo geral de segredos é **GitHub Secrets → Secret Manager → Functions**, com dois comportamentos de sincronização distintos:
  - **DEV (automático):** o `deploy-dev.yml` executa o passo "Sincronizar Secrets no Secret Manager (Dev)" **sempre que Functions mudam** (não depende de `update_secrets`), chamando `scripts/sync-secrets-safe.mjs`. O script cria uma nova versão para cada valor **não vazio** vindo do GitHub que difira do valor atual no Secret Manager (valores vazios ou idênticos são ignorados). Consequência prática: um valor rotacionado manualmente no Secret Manager **não sobrevive** ao próximo deploy de DEV se o valor antigo ainda existir como segredo do GitHub.
  - **Workflow reutilizável/manual e Produção:** a sincronização só acontece quando o deploy roda com `update_secrets: true`; a release de produção (`deploy-production`) passa `update_secrets: false`.
  - O `RESEND_WEBHOOK_SECRET` é a exceção controlada: vive somente no Secret Manager (ver "E-mail recebido (Resend)"), porque os segredos homônimos foram removidos do GitHub em 20/12/2026.
- Push na `develop` dispara o `deploy-dev`, cujo escopo de Functions é resolvido por `scripts/functions-deploy-map.mjs` a partir dos domínios alterados. Merge na `main` dispara a release de produção (`deploy-production`), que planeja e publica frontend, Functions, Workers e Rules juntos.
- Um deploy só é considerado concluído com o run correspondente em `completed` + `success` no GitHub Actions.
- Observabilidade: Sentry (frontend e Functions) e logs das Functions no Cloud Run, consultáveis via `gcloud logging`.

## Decisões e cuidados

- **Produção só via release:** nenhuma escrita manual em produção; mudanças são validadas primeiro no DEV (`develop`) e promovidas por merge para a `main`.
- **Proteção de origem:** as Functions rejeitam chamadas diretas sem o token de origem injetado pelo Worker da Cloudflare (`x-cf-origin-token`); o caminho público é sempre pela borda.
- **Isolamento de caixas de e-mail:** DEV e Produção não compartilham mensagens; o encaminhamento entre projetos move o evento para o dono sem gravar cópia no projeto errado.
- **Deploy seletivo de Functions:** domínios são deployados isoladamente pelo padrão lazy `expose()`; mudanças em arquivos compartilhados (`functions/common`, `index.js`) ampliam o escopo para `all`.

## Custo e evolução

- Paginar antes da leitura evita carregar coleções inteiras para depois usar `slice`.
- O histórico completo usado por telas e agregações merece medição de leituras, latência e crescimento.
- Carregar contexto de catálogo em cada solicitação de IA pode custar leituras e tokens mesmo para perguntas simples.
- Limitar o tamanho do prompt, reutilizar dados dentro da mesma requisição e usar respostas determinísticas pode reduzir trabalho; a economia deve ser medida.
- Índices e resumos materializados exigem contratos de atualização, recomputação e definição de período.
- Agrupar modelos sob uma única tarifa ou ignorar tentativas de fallback pode distorcer a estimativa de IA.

Os **771 testes em 73 arquivos** pertencem à revisão documental anterior. Nesta revisão de pedidos, passaram 195 testes unitários/regressão focados e 171 de integração focada, além de typecheck, build e sintaxe de 68 arquivos de Functions. Após adaptar os testes de importação à Function, a integração completa local teve 266 aprovações, zero falhas e seis testes RTDB reservados ao comando próprio. A suíte unitária completa local teve 1.317 aprovações e uma falha de ambiente do `sharp` no Android; a CI Linux confirmou os 1.318 unitários. Esses resultados não comprovam carga ou publicação. O estado de cada run é a fonte para E2E e deploy.

## Responsabilidades e refatoração gradual

As versões atuais e os critérios de instalação estão nos manifests e no [guia do backend](../functions/README.md); os resultados históricos da migração estão no [changelog](../CHANGELOG.md).

O critério de modularização é a responsabilidade, não apenas a quantidade de linhas. Telas devem coordenar a interação; regras de domínio devem ser testáveis separadamente; consultas e gravações devem permanecer em componentes de acesso a dados identificáveis. Evite módulos genéricos de utilidades que misturem domínios distintos.

Primeira separação aplicada ao diálogo de voz:

| Módulo | Responsabilidade |
|---|---|
| [dialogInput.js](../functions/alexa/dialogInput.js) | Validar e normalizar entradas, sem consultar ou gravar dados |
| [dialogSpeech.js](../functions/alexa/dialogSpeech.js) | Formatar e sanitizar respostas, sem acesso à persistência |
| [dialogPrompts.js](../functions/alexa/dialogPrompts.js) | Escolher a próxima pergunta a partir do estado recebido, sem consultas ou gravações |
| [dialog.js](../functions/alexa/dialog.js) | Orquestrar estados, integrações, consultas e persistência; manter a interface pública existente |

As funções foram movidas preservando seus corpos e os exports públicos de `dialog.js`. Os testes existentes verificam o comportamento do fluxo e, no teste básico de diálogo, as funções de entrada e formatação são importadas diretamente dos módulos responsáveis. A separação não elimina a concentração de responsabilidades do processador principal; sua decomposição por intenções permanece como próxima etapa.

Ordem sugerida para os próximos grupos:

| Prioridade | Área | Próxima separação | Critério de validação |
|---|---|---|---|
| 1 | Diálogo de voz | Consultas de catálogo e pedidos, seguidas dos handlers por intenção | Preservar transições, respostas, autorização e gravações com testes de cenário |
| 2 | E-mails | Separar envio, webhook e limpeza em módulos próprios após isolar `getEmailUsage` | Preservar idempotência, anexos, assinatura do webhook, autorização e limpeza de dados |
| 3 | Catálogo público | Seleção/sacola, envio da encomenda e apresentação dos produtos | Preservar valores, dados enviados e validação do formulário |
| 4 | Personalização da loja | Estado e persistência separados dos componentes de apresentação | Preservar o resultado salvo e a prévia da loja |

Cada grupo deve ser uma mudança revisável, com validação em DEV antes de produção. Mantenha os contratos públicos enquanto há consumidores antigos; qualquer remoção de compatibilidade deve ser uma mudança explícita. Refatorações estruturais não devem ser misturadas com novos recursos ou mudanças visuais no mesmo grupo.
