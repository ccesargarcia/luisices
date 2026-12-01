# ▲ Vercel Beta e preparação do Dev (`Vercel ↔ GCP`)

Este guia documenta os projetos Vercel separados de Beta e Dev. Beta usa `beta.luisices.com.br` e `loja.beta.luisices.com.br` no projeto `luisices`; Dev usa `dev.luisices.com.br` no projeto `luisices-dev`. Ambos partem do mesmo repositório, mas têm publicação, aliases e rollback independentes. Os dois projetos publicam frontend e as Functions selecionadas em `api/`; ambos usam o Firebase Dev existente como backend de dados. O gateway Cloudflare mantém o roteamento de API e a possibilidade de voltar ao GCP.

---

## 1. Domínios e Deploy Paralelo

- **Firebase Hosting (Dev tradicional):** `dev.luisices.com.br` e `loja.dev.luisices.com.br`, publicados via [deploy-dev.yml](../.github/workflows/deploy-dev.yml).
- **Vercel Beta:** `beta.luisices.com.br` e `loja.beta.luisices.com.br` ficam no projeto `luisices`. O workflow [deploy-vercel-beta.yml](../.github/workflows/deploy-vercel-beta.yml) só executa por promoção manual de um SHA completo pertencente à branch `develop`; a pipeline de Dev não publica nem altera o projeto Beta. Para habilitar o botão manual do GitHub, esse workflow ainda precisa ser incorporado à branch padrão `main` ([regra do `workflow_dispatch`](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)). O projeto Beta preserva as rotas de API/MCP de [vercel.json](../vercel.json).
- **Vercel Dev:** `dev.luisices.com.br` fica no projeto isolado `luisices-dev`. A associação foi transferida do projeto Beta para Dev em 30/11/2026 (horário de Brasília) pela integração Vercel. O workflow [deploy-vercel-dev.yml](../.github/workflows/deploy-vercel-dev.yml) publica frontend e Functions de `develop`, incluindo a mesma superfície `/api`, MCP e OAuth do Beta. O workflow sincroniza as variáveis de runtime a partir dos secrets GitHub e preserva `VERCEL_EDGE_ORIGIN_SECRET` para proteção das rotas.
- **Domínio Dev e DNS:** a associação dos projetos na Vercel não cria, remove nem altera registros Cloudflare. O DNS ainda mantém o site no Firebase Hosting; o corte continua manual e separado. O registro MX para receber e-mails em `dev.luisices.com.br` precisa ter solução antes de trocar o CNAME.
- **Bloqueio antes do corte DNS:** a auditoria Cloudflare de 30/11/2026 encontrou `dev.luisices.com.br` com CNAME proxied para `luisices-dev.web.app` e também um registro MX para `receive-sae1.forge.rmta.net`. O backend recebe e-mails em `@dev.luisices.com.br` ([webhook Resend](../functions/email/webhook.js)); a Cloudflare informa que um CNAME proxied não atende consultas de outros tipos no mesmo nome. Não trocar esse DNS até definir como preservar o recebimento de e-mail e confirmar o desenho com o provedor.
- **Seleção do Hosting Dev:** o job Firebase Hosting é mantido por padrão. Depois de validar a build Vercel, domínio, autenticação e rotas, a variável de repositório `DEV_FRONTEND_HOSTING_PROVIDER=vercel` faz o workflow deixar de publicar somente o frontend no Firebase Hosting; deploys de Functions, regras e índices continuam independentes. Reverter a variável para `firebase` reativa a publicação do Hosting Firebase.
- **Backend Dev:** a Vercel usa credenciais do projeto Firebase `luisices-dev`; Vercel Functions e Firebase Functions compartilham serviços e dados. O domínio `api.dev.luisices.com.br` continua no Worker Cloudflare `functions-dev`, que pode encaminhar as rotas selecionadas para Vercel ou GCP.
- **Gateway de APIs selecionadas:** `api.beta.luisices.com.br` é associado ao Worker isolado `functions-beta`, separado de `functions-dev` (`api.dev`). O Worker encaminha `GET|HEAD /api/public-catalog-products`, `GET|HEAD /api/gallery-media`, `POST /api/public-catalog-order`, `GET|HEAD /api/public-order-tracking`, `POST /api/order-tracking`, `POST /api/mcp-admin`, `POST /api/alexa` e `POST /api/ai-chat`; demais rotas recebem 404/405. As rotas protegidas, exceto galeria, usam o limite de 30 chamadas por minuto e caminho/IP (`6634920188`); galeria tem binding próprio de 240/minuto e caminho/IP. O chat limita o corpo encaminhado à Vercel a 4 MiB.
- **Proteção da origem Vercel:** o Worker injeta `x-vercel-edge-secret` no Dev e `x-beta-edge-secret` no Beta; os handlers verificam ambos em tempo constante contra `VERCEL_EDGE_ORIGIN_SECRET` (ou o nome legado `BETA_VERCEL_ORIGIN_SECRET`) antes do processamento. Os workflows sincronizam o segredo de origem e os Workers mantêm seus próprios bindings. A galeria mantém CORS por origem permitida, streaming e `private, no-store`; o Worker não emite CORS wildcard nessa rota.
- **Pré-validação Dev sem DNS:** a build Vercel reconhece `luisices-dev.vercel.app`, o CORS do Worker aceita essa origem e o Worker usa o domínio estável como upstream. Depois de publicar o Vercel Dev, `api.dev` pode ser testado sem apontar `dev.luisices.com.br` para fora do Firebase.
- **Origem do MCP no runtime:** o handler Vercel compara o `Origin` de `/mcp` com `VERCEL_MCP_APP_ORIGIN` e a lista exata `VERCEL_MCP_ALLOWED_APP_ORIGINS`; Dev inclui o domínio oficial, a loja e `luisices-dev.vercel.app`. Beta continua usando sua origem de app configurada.
- **Estado da migração MCP Admin:** publicada em 16/11/2026 (horário de Brasília) em duas fases. O [workflow do Worker Beta](https://github.com/ccesargarcia/luisices/actions/runs/43984969755) concluiu com sucesso antes do [deploy Vercel](https://github.com/ccesargarcia/luisices/actions/runs/43985221593). Verificação remota: `POST` pelo gateway sem sessão retornou 401; chamada direta à origem Vercel retornou 403; preflight `OPTIONS` retornou 204; `GET` no gateway retornou 405. No workflow de Dev da segunda fase, deploys de Worker Dev e Functions Dev foram ignorados; o frontend Firebase Dev foi publicado.
- **Estado da migração Alexa Admin:** Worker e Vercel publicados em 16/11/2026 (horário de Brasília). Os [workflows do Worker Beta](https://github.com/ccesargarcia/luisices/actions/runs/43987633541) e [Vercel](https://github.com/ccesargarcia/luisices/actions/runs/43987891619) concluíram com sucesso. Verificação remota: gateway sem sessão 401, origem Vercel direta 403, OPTIONS 204 e GET 405. O usuário confirmou o painel funcionando com sessão autorizada. Worker Dev e Functions Dev ficaram `skipped`; o workflow publicou o frontend Firebase Dev. O webhook e o fluxo de voz continuam separados.
- **Observabilidade:** `@vercel/speed-insights` e `@vercel/analytics` em [App.tsx](../src/app/App.tsx) (`VercelBetaTelemetry`) são montados nos hosts Beta e no host Dev somente quando `VITE_VERCEL_DEV_HOSTS` está presente na build Vercel ([betaHost.ts](../src/app/utils/betaHost.ts)). A allowlist Dev é injetada somente pelo workflow do projeto `luisices-dev`; builds Firebase não a recebem.

### MCP público pelo gateway Beta

A migração do MCP público foi publicada após o merge do PR #188. O endereço canônico Beta agora é `https://api.beta.luisices.com.br/mcp`; clientes MCP existentes precisam autorizar novamente devido à troca do issuer/resource OAuth. `api.dev.luisices.com.br` conserva sua rota e identidade de OAuth próprias.

Após publicar, o Worker `api.beta` encaminhará allowlist específica para descoberta OAuth, OpenAPI, `/mcp`, `/tools/:toolName` e OAuth (`/oauth/authorize`, `/oauth/consent`, `/oauth/register`, `/oauth/token`, `/oauth/revoke`). O acesso direto à origem Vercel MCP exigirá o segredo do Worker. A tela `/oauth-consent` continuará na aplicação `beta.luisices.com.br`, enquanto suas chamadas de API usarão `api.beta`.

O MCP terá binding de rate limit isolado (120/minuto por hash de bearer; IP para chamadas anônimas), corpo máximo de 64 KiB e CORS restrito à origem da aplicação Beta. O binding nativo é aproximado por localização; as quotas de chave/usuário e OAuth no backend continuam sendo os limites autoritativos. O namespace `6634920189` precisa ser conferido como único na conta Cloudflare antes da publicação.

A origem/resource/issuer OAuth mudou de `beta.luisices.com.br` para `api.beta.luisices.com.br`. Conexões e tokens Beta existentes precisam de nova autorização; não há aceitação simultânea dos dois issuers. O workflow Vercel aguarda o Worker publicar `/mcp` antes de implantar a proteção e a nova identidade. PRs futuros que forem exclusivos do Beta e não devam publicar Firebase/Cloudflare Dev devem receber o label `beta-only-no-dev-deploy` antes do merge; os testes continuam, enquanto todos os alvos de deploy Dev são ignorados.

---

## 2. Vercel Functions (`api/`) e Núcleos Compartilhados

Para evitar dependência de `@sentry/node` e `firebase-functions` (exclusivos de `functions/package.json`) no runtime da Vercel, a lógica de negócio fica isolada em módulos `*Core.js` sem dependências externas:

| Rota Vercel (`gru1`) | Cloud Function Equivalente (GCP) | Núcleo Compartilhado |
| :--- | :--- | :--- |
| `GET /api/health` | — | [api/health.ts](../api/health.ts) |
| `GET /api/gallery-media` | `galleryMedia` | [functions/media/galleryCore.js](../functions/media/galleryCore.js) |
| `GET /api/public-catalog-products` | `getPublicCatalogProducts` | [functions/orders/catalogCore.js](../functions/orders/catalogCore.js) |
| `POST /api/public-catalog-order` | `submitPublicCatalogOrder` | [functions/orders/publicCatalogOrderCore.js](../functions/orders/publicCatalogOrderCore.js) |
| `GET /api/public-order-tracking` | `getPublicOrderTracking` | [functions/orders/trackingCore.js](../functions/orders/trackingCore.js) |
| `POST /api/order-tracking` | `createOrder`, `updateComplexOrder`, `calculateSuperfreteShipping`, `createSuperfreteLabel`, `create/list/revoke/deleteOrderTrackingLink*` | [functions/orders/index.js](../functions/orders/index.js), [superfrete.js](../functions/orders/superfrete.js), [trackingAdminCore.js](../functions/orders/trackingAdminCore.js) |
| `POST /api/ai-chat` | `aiAgentChat`, `enrichGalleryItemWithAi`, `enrichStoreProductWithAi`, `getAiUsage` | [functions/ai/index.js](../functions/ai/index.js), [enrichmentServices.js](../functions/ai/enrichmentServices.js), [usageHandler.js](../functions/ai/usageHandler.js) |
| `POST /api/alexa` | `getAlexaIntegrationStatus`, `approveAlexaPairing`, `setAlexaPermission`, `revokeAlexaBinding`, `toggleGlobalAlexaIntegration`, `approveAlexaDraft`, `cancelAlexaDraft` | [functions/alexa/callables.js](../functions/alexa/callables.js) + [runtimeCompat.js](../functions/common/runtimeCompat.js) |
| `POST /api/mcp-admin` | `getMcpSettingsStatus`, `createMcpApiKey`, `updateMcpApiKeyScopes`, `toggleMcpApiKey`, `revokeMcpApiKey`, `toggleGlobalMcp`, `setUserMcpEligibility`, `revokeMcpSession`, `getMcpAuditLogs`, `getMcpOpenApiSchema` | [functions/mcp/callables.js](../functions/mcp/callables.js) + [runtimeCompat.js](../functions/common/runtimeCompat.js) |
| `POST /api/communications-admin` | `sendWhatsAppDirectMessage`, `deleteWhatsAppMessage`, `syncWhatsAppChatMessages`, `getWhatsAppInstanceStatus`, `markWhatsAppChatRead`, `ensureWhatsAppConversation`, `sendCustomEmail`, `getEmailUsage` | [api/_communicationsActionDispatcher.ts](../api/_communicationsActionDispatcher.ts), [functions/whatsapp/](../functions/whatsapp/send.js), [functions/email/](../functions/email/send.js) |
| `POST /api/users-admin` | `createUser`, `updateUser`, `deleteUser`, `createUserInvitation`, `validateUserInvitation`, `completeUserInvitation`, `sendVerificationEmail`, `sendPasswordResetEmail`, `sendAdminPasswordReset`, `getUserAccountMetadata`, `recordUserPasswordChange`, `registerDeviceSession`, `revokeAllSessions`, `revokeDeviceSession`, `repairUserClaims` | [api/_usersActionDispatcher.ts](../api/_usersActionDispatcher.ts), [functions/users/](../functions/users/index.js) |
| `/.well-known/*`, `/oauth/*`, `/mcp`, `/openapi.json`, `/tools/*` | `chatGptToolsEndpoint` | [api/mcp-server.ts](../api/mcp-server.ts) + [functions/mcp/endpoint.js](../functions/mcp/endpoint.js) |

*(Nota: o webhook de entrada da Amazon Alexa `alexaWebhook` e o servidor MCP oficial em `api.dev.luisices.com.br` continuam ativos no GCP em paralelo; na Vercel, `https://beta.luisices.com.br` expõe o servidor MCP completo com OAuth 2.1 apontando para `beta.luisices.com.br`.)*

- **Inicialização compartilhada na Vercel:** [api/_firebaseAdmin.ts](../api/_firebaseAdmin.ts) inicializa o `firebase-admin` com `preferRest: true` e valida sessões ativas via `assertActiveSessionFromBearer`.
- **Convenção `api/_*.ts` e dispatchers de domínio:** em projetos Vite com pasta `api/`, todo arquivo sem prefixo `_` é publicado pela Vercel como 1 Serverless Function pública. Helpers internos devem usar prefixo `_` (`api/_firebaseAdmin.ts`, `api/_aiActionDispatcher.ts`, `api/_orderTrackingActionDispatcher.ts`) e novas operações devem ser consolidadas em dispatchers de domínio para reduzir *cold starts* e preservar compatibilidade com o limite histórico de 12 Serverless Functions por deployment no plano Hobby (`NO_MORE_FUNCTIONS`).
- **Galeria interna:** [firebaseGalleryImageService.ts](../src/services/firebaseGalleryImageService.ts) mantém cache LRU em memória na sessão (até 80 blobs, limpo ao trocar de usuário) e deduplicação de fetches simultâneos; [galleryCore.js](../functions/media/galleryCore.js) mantém cache de 15s de `userProfiles`.

---

## 3. Feature Flag Granular e Fallback Automático

O roteamento é controlado em tempo real via documento `storeSettings/public` (campo `backendRouting`), gerenciado por [backendRoutingService.ts](../src/services/backendRoutingService.ts) e editável por administradores em **Configurações → Avançado & Segurança** ([BackendRoutingSettingsSection.tsx](../src/app/components/settings/BackendRoutingSettingsSection.tsx)).

- **`globalMode` (`'vercel' | 'gcp'`):** chave mestre global. Mudar para `'gcp'` redireciona imediatamente todas as rotas de volta para o Firebase Cloud Functions sem redeploy.
- **`autoFallbackToGcp` (`boolean`):** quando ativo, falhas de infraestrutura na Vercel (`5xx`, timeout ou erro de rede) acionam automaticamente a Cloud Function equivalente no GCP via `executeWithGcpFallback`. No chat, o erro específico `vercel-payload-too-large` (413) também aciona o fallback para corpos acima de 4 MiB; o limite da Cloud Function continua valendo. Erros de negócio/validação e rate limit (`400`, `401`, `403`, `404`, `409`, `412`, `429`) não acionam fallback.
- **`routes.*` (`'inherit' | 'vercel' | 'gcp'`):** permite forçar rotas individuais (`galleryMedia`, `publicCatalogProducts`, `publicCatalogOrder`, `publicOrderTracking`, `orderTrackingAdmin`, `aiChat`, `alexa`, `mcpAdmin`, `communicationsAdmin`, `usersAdmin`) sem alterar as demais.
- **Segurança por host:** fora dos hosts Beta e dos hosts Dev incluídos na build Vercel (`VITE_VERCEL_DEV_HOSTS`), `resolveEffectiveProvider` sempre retorna `'gcp'`.
- **Chamadas de API Dev/Beta:** as rotas migradas usam `api.dev.luisices.com.br` ou `api.beta.luisices.com.br` conforme o host quando o provedor Vercel está efetivo; ao escolher GCP, o frontend chama Firebase Functions. A proteção de origem impede chamadas diretas às rotas Vercel protegidas sem passar pelo Worker.
- **Monitoramento e gráfico de fallbacks:** sempre que `executeWithGcpFallback` aciona o fallback para GCP, um evento é gravado localmente e sincronizado (para sessões autenticadas com permissão) em `storeSettings/backendRoutingTelemetry`. Os eventos novos guardam rota, operação, duração e resumos de erro Beta/GCP (nome, código e status), sem mensagens livres, payloads ou credenciais. A lista mostra todos os eventos mantidos (até 50); eventos antigos que só têm `reason` continuam legíveis. A gravação usa transação para evitar que chamadas simultâneas sobrescrevam eventos umas das outras.
- **Diagnóstico do Worker Dev:** logs de invocação do Worker `functions-dev` permanecem desativados por restrição operacional; portanto, falhas de rede/borda que não chegam às Cloud Functions podem não ter evidência no GCP. Diagnosticar esse trecho exige acesso aos logs da Cloudflare, sem alterar ou publicar `api.dev` nesta etapa.

---

## 4. Impacto nas Integrações de IA (Copiloto e MCP)

- **Copiloto e Enriquecimento Visual (Gemini):** quando `aiChat` está roteado para `'vercel'` em `beta.luisices.com.br`, o chat (`aiAgentChat`), o enriquecimento visual da Galeria (`enrichGalleryItemWithAi`) e da Vitrine Pública (`enrichStoreProductWithAi`), além de `getAiUsage`, vão pelo Worker a `POST /api/ai-chat` (tentando Vertex AI `southamerica-east1` com fallback automático para `GEMINI_API_KEY` em [geminiClient.js](../functions/ai/geminiClient.js)). O Worker encaminha até 4 MiB para a Vercel; um corpo maior pode usar o fallback GCP conforme `autoFallbackToGcp` e os limites existentes da callable. O system prompt, as 9 ferramentas, permissões e orçamentos em `functions/ai/` permanecem inalterados; ao alternar para `'gcp'`, o frontend chama diretamente as Cloud Functions equivalentes.
- **Alexa:** o painel administrativo chama `POST /api/alexa` quando `alexa` estiver roteado para Vercel. Após a migração, o painel Beta usa o Worker e mantém Firebase Auth e as autorizações por ação nos callables. O endpoint público da skill, a verificação Amazon e os fluxos de voz não passam por esse gateway e não são alterados.
- **MCP / ChatGPT:** as operações administrativas do painel rodam em `POST /api/mcp-admin` nos domínios `beta` quando `mcpAdmin` estiver em `'vercel'` (com fallback automático para GCP). Além disso, `https://beta.luisices.com.br` também expõe o servidor MCP/OAuth 2.1 completo via [api/mcp-server.ts](../api/mcp-server.ts) e rewrites em [vercel.json](../vercel.json), permitindo conectar o ChatGPT em paralelo a `https://beta.luisices.com.br` sem alterar `https://api.dev.luisices.com.br`.

## Provisionamento e limites operacionais

- [deploy-vercel-beta.yml](../.github/workflows/deploy-vercel-beta.yml) promove manualmente um SHA aprovado para o projeto Beta. O projeto tem deploys automáticos por Git desativados em [vercel.json](../vercel.json). [deploy-vercel-dev.yml](../.github/workflows/deploy-vercel-dev.yml) publica frontend e Functions no projeto `luisices-dev` com o secret próprio `VERCEL_DEV_TOKEN` e inclui o host nos Authorized Domains do Firebase Auth. A associação `dev.luisices.com.br` já está no projeto Dev; esse workflow não gerencia domínios nem DNS. [deploy-cloudflare-beta.yml](../.github/workflows/deploy-cloudflare-beta.yml) publica somente `functions-beta` e configura o segredo de origem; o workflow Cloudflare Dev é independente e o roteamento Vercel/GCP é controlado por `VERCEL_API_ROUTING_ENABLED`.
- Os rate limiters do Worker são aproximados por localização da Cloudflare, não contadores globais estritos: 30/min nas rotas de catálogo/pedidos e MCP Admin e 240/min na mídia privada da galeria. A proteção de origem evita bypass direto das seis rotas; os limites podem variar entre localidades.
- A criação remota do DNS e o deploy só são comprovados após execução bem-sucedida dos workflows com `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VERCEL_TOKEN` e `DEV_ORIGIN_SECRET` (ou `ORIGIN_SECRET`) configurados.

## 5. Rollback completo para Firebase/GCP

O retorno é em camadas e não exige apagar Functions, dados, projetos Vercel ou configurações. O controle `backendRouting.globalMode=gcp` é compartilhado em `storeSettings/public`: ele afeta simultaneamente as sessões Dev e Beta que usam esse documento. O roteamento público MCP/OAuth é independente do controle da interface e requer também o switch do Worker.

### Ativar e validar Dev antes do corte DNS

1. Aguarde o workflow Vercel Dev publicar frontend e Functions; abra `https://luisices-dev.vercel.app` e confirme a tela e login usando Firebase Dev.
2. Com Vercel pronto, execute **Deploy Cloudflare Workers (CDN & API Gateway)** em GitHub Actions com `target_environment=dev` e `target_worker=api`. A configuração Dev continua `VERCEL_API_ROUTING_ENABLED=false` inicialmente; para ativar as APIs, altere esse valor para `true` em `cloudflare/api-worker/wrangler.toml` e publique essa revisão antes de seguir. Esse fluxo não altera DNS.
3. Valide `/api/health` via `https://api.dev.luisices.com.br/api/health`, preflight CORS a partir da origem `luisices-dev.vercel.app` e uma leitura autenticada não destrutiva pela aplicação. Confirme que chamada direta às rotas administrativas na origem `luisices-dev.vercel.app/api/...` retorna 403 sem o segredo de borda.
4. Acesse Configurações → Roteamento e confira que Dev e Beta continuam separados por projeto, embora o documento de seleção global e os dados Firebase sejam compartilhados. O cutover de `dev.luisices.com.br` continua pendente do MX e da aprovação operacional.

### A. Desviar imediatamente as chamadas da aplicação ao GCP

1. Acesse **Configurações → Avançado & Segurança → Roteamento de Backend** em um host administrativo e selecione **Migrar tudo para GCP** (`globalMode=gcp`). Isso faz as chamadas do frontend usarem as Firebase Cloud Functions.
2. Confirme no painel que `Global: GCP (Firebase)` aparece e faça uma operação não destrutiva de leitura em Dev e Beta. O ajuste é gravado em Firestore; atualizar o frontend ou redeploy não é necessário.
3. Se a Vercel estiver indisponível e impedir a abertura do painel, atualize `storeSettings/public.backendRouting`: defina `globalMode=gcp` e cada uma das dez chaves de `routes` (`galleryMedia`, `publicCatalogProducts`, `publicCatalogOrder`, `publicOrderTracking`, `orderTrackingAdmin`, `aiChat`, `alexa`, `mcpAdmin`, `communicationsAdmin`, `usersAdmin`) como `inherit`. Isso reproduz o botão, que limpa overrides por rota; não sobrescreva o documento completo.
4. Em **Configurações → Roteamento**, mantenha `autoFallbackToGcp` habilitado enquanto a Vercel estiver em uso. O fallback automático é uma proteção adicional, não substitui o modo global GCP.

### B. Desativar o proxy das Functions Vercel e devolver MCP/OAuth ao GCP

1. No Worker `functions-beta`, defina `VERCEL_API_ROUTING_ENABLED=false` no ambiente `dev` e publique o Worker. As rotas públicas `/mcp`, `/oauth`, `/tools` e descoberta passam a usar `chatGptToolsEndpoint` nas Firebase Functions; chamadas `/api/*` antigas recebem 503 recuperável para acionar o fallback do frontend.
2. No Worker `functions-dev`, mantenha ou defina `VERCEL_API_ROUTING_ENABLED=false` e publique. Este é o valor seguro inicial de Dev. As rotas MCP não são encaminhadas à Vercel quando o switch está desligado; seguem o roteamento GCP já existente no Worker.
3. Verifique os domínios `api.beta` e `api.dev`: operações MCP/OAuth devem responder pelo backend GCP; chamadas administrativas autenticadas devem completar pela Firebase Function equivalente.
4. Não remova `ORIGIN_SECRET`, `VERCEL_EDGE_ORIGIN_SECRET` nem `BETA_VERCEL_ORIGIN_SECRET` durante o rollback. A proteção de origem das Functions GCP e a possibilidade de retorno posterior à Vercel continuam dependendo deles.

### C. Restaurar o frontend Dev no Firebase Hosting

1. Em GitHub **Settings → Secrets and variables → Actions → Variables**, defina `DEV_FRONTEND_HOSTING_PROVIDER=firebase` (ou remova a variável para usar o padrão Firebase).
2. Execute novamente o workflow [deploy-dev.yml](../.github/workflows/deploy-dev.yml) na branch `develop`/SHA que deseja servir. Aguarde o job **Firebase Hosting (Dev)** concluir com sucesso e confirme a URL `luisices-dev.web.app`.
3. No Cloudflare DNS, restaure o CNAME original de `dev.luisices.com.br` para `luisices-dev.web.app`, preservando a configuração de proxy que estava ativa antes do corte. Não altere nem apague o registro MX `receive-sae1.forge.rmta.net`.
4. Para `loja.dev.luisices.com.br`, restaure o destino que estava configurado para Firebase Hosting, se ele tiver sido alterado. Confirme DNS, TLS, autenticação Firebase e navegação SPA após propagação.

### D. Restaurar Beta no Firebase Hosting (se também quiser retirar o frontend Beta da Vercel)

1. Antes de tocar o DNS, confirme no Firebase Hosting que os domínios `beta.luisices.com.br` e `loja.beta.luisices.com.br` estão associados ao site correto, certificados ativos e versão Firebase publicada. Essa associação ainda precisa ser verificada operacionalmente; não presuma que o rollback de Dev cobre Beta.
2. Publique o SHA escolhido no Hosting Beta/Firebase conforme o workflow e o site Firebase efetivamente associados. Só então restaure os registros Cloudflare para os alvos Firebase documentados no painel DNS.
3. Preserve os domínios `api.beta` e `api.dev` no Worker Cloudflare se quiser manter a mesma URL de API; com os switches acima, eles encaminham ao GCP. O Worker é a borda de roteamento, enquanto execução e dados voltam ao GCP.

### Critério de conclusão e reversão da reversão

Considere o rollback completo apenas quando (a) `globalMode=gcp`, (b) ambos Workers estiverem com o proxy Vercel desligado, (c) domínio(s) frontend desejados resolverem para Firebase Hosting com TLS válido, (d) uma leitura autenticada e uma operação de escrita controlada funcionarem em cada ambiente e (e) MCP/OAuth responderem no GCP. Para voltar à Vercel, publique primeiro Functions/Workers com rotas habilitadas, mude o modo global para Vercel por rota ou globalmente e, por último, altere o DNS do frontend; no Dev, resolva antes o MX do hostname raiz.

**Limites conhecidos:** o rollback mantém o Cloudflare Worker como gateway nas URLs `api.*`; portanto, o plano devolve execução/API e Hosting ao GCP/Firebase sem retirar a camada DNS/proxy Cloudflare. A confirmação do site Firebase Beta e dos seus domínios é um gate antes de qualquer retorno do frontend Beta.
