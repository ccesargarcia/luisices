# Copiloto de IA: capacidades, prompt e evolução

Revisão: **18/12/2026**. A implementação descrita abaixo é baseada no código presente no repositório. O estado de publicação em cada ambiente deve ser confirmado no pipeline e no próprio ambiente.

## Onde o comportamento é definido

Nos hosts Beta e Dev reconhecidos pela build Vercel, o envio do chat e o enriquecimento visual (`enrichGalleryItem`, `enrichStoreProduct` e `getUsage`) podem ser roteados pelos gateways `api.beta.luisices.com.br` e `api.dev.luisices.com.br` em `POST /api/ai-chat` (com `GEMINI_API_KEY`; Vertex AI só é tentado em localização documentada para o modelo, e `southamerica-east1` não é usada para `gemini-3.8-flash`/`gemini-3.6-flash`). O Worker encaminha até 4 MiB para Vercel; corpos acima disso usam o fallback GCP somente quando o fallback automático está ativo e permanecem sujeitos aos limites da callable. A origem Dev pode ser validada pelo domínio estável `luisices-dev.vercel.app` antes do corte DNS. Esse caminho não altera ferramentas, prompt, autorização ou orçamento e pode voltar ao GCP pelo roteamento global.

| Arquivo | Papel |
|---|---|
| [schemas.js](../functions/ai/schemas.js) | Prompt principal, módulos condicionais, instrução curta de síntese, nove declarações enxutas e prompts de visão |
| [handlers.js](../functions/ai/handlers.js) | Contexto operacional, seleção de módulo, catálogo sob demanda, templates, síntese estruturada e contratos de retorno |
| [conversationContext.js](../functions/ai/conversationContext.js) | Sanitização/validação de tela, entidade em foco e referências recentes contra o escopo; desambiguação determinística |
| [tools.js](../functions/ai/tools.js) | Implementação das ferramentas de negócio |
| [repositories.js](../functions/ai/repositories.js) | Origem, escopo e paginação dos dados |
| [authorization.js](../functions/ai/authorization.js) | Acesso ao subsistema e escopo |
| [config.js](../functions/ai/config.js) | Modelos, limites, cache e referências de tarifas |
| [budget.js](../functions/ai/budget.js) e [usage.js](../functions/ai/usage.js) | Reserva de orçamento, reconciliação e métricas |
| [AiCopilotSheet.tsx](../src/app/components/AiCopilotSheet.tsx) | Conversa, rascunhos, revisão e ações do usuário |

Alterar somente o prompt não modifica uma resposta que o handler monta diretamente, não adiciona uma ferramenta e não muda a autorização. O chat e a Alexa são fluxos distintos.

## Ferramentas existentes

| Ferramenta | Uso possível agora | Limite do contrato |
|---|---|---|
| `extract_order_draft` | Extrair cliente, produto, quantidade, valores, entrega, tema e observações | Retorna rascunho; não salva o pedido |
| `generate_whatsapp_message` | Preparar confirmação, cobrança, aviso ou lembrete | Não envia por si só; revisar destinatário, texto e situação do pedido |
| `query_customers` | Buscar cliente por termo e, para escopo autorizado, colaborador | Lista limitada; não equivale a um raio-X completo do histórico do cliente |
| `calculate_pricing_estimate` | Estimar preço a partir de custos, quantidade, mão de obra e margem | Identifica argumentos, configurações e padrões; não grava orçamento/preço oficial |
| `daily_briefing` | Resumir atrasos, entregas do dia, produção e pendências | Não calcula capacidade da equipe nem agenda tarefas |
| `get_user_summary` | Consultar equipe e desempenho de um colaborador | Ferramenta disponibilizada apenas a administradores |
| `get_financial_summary` | Resumo de pedidos por período e colaborador autorizado | Usa pedidos; período seleciona `createdAt`, não datas dos pagamentos (exceto todo o histórico, sem filtro de datas) |
| `query_orders_view` | Buscar pedidos por cliente, número, produto, status e status de pagamento (`all`, `paid`, `pending`, `partial`, `unpaid`) | Resultado limitado; não altera status, atribuição ou pagamento |
| `search_gallery_portfolio` | Localizar referências reais na galeria autorizada | Não gera imagem nova nem envia arquivos ao cliente |

O chat retorna `reply`, `orderDraft`, `whatsappDraft`, `pricingEstimate` e/ou `galleryItems`, conforme a operação. Os botões da UI executam passos posteriores: um rascunho exibido não significa pedido salvo ou mensagem enviada.

## Fase 1 de desempenho: contexto e cache

O modelo principal é `gemini-3.8-flash` e o único fallback configurado é `gemini-3.6-flash`. Flash-Lite não está disponível para o Luisices e versões anteriores ao Gemini 3 são rejeitadas antes da rede. Tarifas internas consideram a virada de 2027-01-01 e a tarifa menor dos tokens em cache; a resposta expõe `modelUsed`, `cachedContentTokens` e `catalogLoaded` para medição básica.

A amostra de produtos/insumos só é carregada para preço, produto, insumo, material, catálogo, estoque ou criação de pedido, em paralelo com a reserva de orçamento. Financeiro, pedidos, clientes, resumo do dia e galeria não pagam essa leitura. Instrução estável fica separada; data e catálogo variável vão no fim da mensagem para favorecer o cache implícito, sem implementar cache explícito sem prova de custo/benefício.

Caches em memória do processo, separados por Firestore/ambiente e sem Redis: resposta estática por 3 minutos; pedidos já existentes por 20 segundos para chamadores que não pedem `skipCache`; resumo de catálogo/insumos e `pricingSettings` por 60 segundos, com chave por uid, papel e permissões e invalidação por TTL ou `clearCopilotCaches`. Financeiro, status e pagamento das ferramentas continuam lendo a fonte com `skipCache`; nenhum cache novo serve esses dados velhos. O frontend não impõe cooldown após a resposta e mostra apenas espera honesta, sem inventar a etapa do backend. A chamada principal usa orçamento de 30s dividido em 15s para o primário, 250ms de espera e 14s para o fallback (29,25s no pior caso); timeout final de modelo retorna `deadline-exceeded`/HTTP 504 e não repete a conversa no GCP, enquanto rede, 413 e 5xx de infraestrutura sem esse código continuam elegíveis ao fallback GCP.

Fora desta fase, para decisão posterior: subconjunto de ferramentas por intenção, ferramentas em paralelo, streaming/status real, busca normalizada, agregados financeiros, cache compartilhado e redesenho de retry Vercel/GCP. O estado estruturado da conversa entrou no PR 2 abaixo.

## Fase 2 de desempenho: atalhos determinísticos

Consultas de leitura inequívocas executam a ferramenta existente direto, sem chamar o Gemini e sem reservar orçamento de tokens: resumo/agenda do dia (`daily_briefing`, incluindo "meu resumo", "resumo" e "como está hoje"), resumo financeiro de hoje ou do mês (`get_financial_summary`) e entregas/pedidos de hoje ou amanhã (`query_orders_view` filtrado pela data de entrega). Briefing e entregas são frase inteira ancorada e atalham mesmo com histórico na conversa — um erro anterior não desliga o atalho; financeiro só atalha sem histórico, porque período/escopo podem depender da conversa; imagem sempre impede o atalho. O roteador (`functions/ai/deterministicRoutes.js`) casa somente a mensagem inteira normalizada (emoji/símbolos removidos, separadores numéricos de mês preservados); análise aberta, escrita, cliente específico, múltiplas intenções ou qualquer ambiguidade caem no fluxo Gemini. Os chips de sugestão (`src/app/utils/copilotSuggestions.ts`) separam label de exibição (com emoji) do prompt enviado (limpo e alinhado aos matchers), com a rota declarada de cada chip. Com os dois modelos suspensos pelo circuit breaker, a chamada ao Gemini falha imediatamente com `unavailable` (HTTP 503 na rota Vercel, sem repetição no GCP), em vez de repetir as janelas de timeout num provedor degradado. Autenticação, tenant, papel, permissões e escopo são os mesmos das ferramentas, com leitura atual da fonte (`skipCache` nas ferramentas). A resposta mantém o contrato do frontend, com `modelUsed: null`, `catalogLoaded: false` e `deterministicRoute` nomeando a ferramenta; no fluxo Gemini, `deterministicRoute` é `null`. Erros da ferramenta propagam sem mascarar e sem fallback ao Gemini.

## FAQ determinística da Alexa e telemetria

Perguntas informativas inequívocas sobre como criar pedido por voz, vincular/parear a voz, onde aprovar pedido falado, validades do código/rascunho/aprovação e nome de invocação são respondidas por `functions/ai/alexaHelp.js` (`deterministicRoute: "alexa_help"`, `modelUsed: null`, `catalogLoaded: false`), antes de contexto estruturado, reserva de orçamento, catálogo ou Gemini. Tela e histórico irrelevantes não bloqueiam a FAQ; imagem, status específico de pareamento, erro de conta, pedido concreto e ação continuam no fluxo normal. Os prazos e caminhos vêm das constantes/fluxos reais da Alexa (código de 5 minutos, rascunho inicial de 15 minutos, aprovação pelo aplicativo renovada para 24 horas após o encaminhamento), sem nome de invocação universal. Pergunta informativa sobre Alexa que não casa a FAQ também não carrega catálogo, mesmo se mencionar criar pedido/produtos. Isso não altera ferramentas, escopos ou schemas do MCP.

O handler emite telemetria estruturada `copilot_chat` sem prompt, resposta, uid ou dados de cliente: rota (`deterministic`, `cache` ou `gemini`), `deterministicRoute`, modelo, `catalogLoaded`, duração total, status/código de erro e tentativas sanitizadas (modelo, provider, status e duração). O mesmo handler atende Vercel e callable GCP, então o próximo timeout pode ser reconstruído nos logs dos dois caminhos sem expor conteúdo da conversa.

## Aprendizado Fase B: feedback do usuário

Cada resposta do Copiloto (exceto a mensagem inicial) mostra botões discretos de útil/errado — inclusive a bolha de erro/indisponibilidade, que carrega a pergunta da troca e a classificação de erro (`routeTaken: "erro"` e `fallbackReason` derivado do código do erro, validado contra as allowlists no backend; código sem motivo honesto vira `null`). Sem isso, a pergunta que caía na falha do modelo — justamente o caso do motivo `lento` — ficava sem voto e sem opt-in de pergunta mascarada. O 👍 registra só o veredito. O 👎 pede um motivo fechado (`resposta_errada`, `dado_desatualizado`, `nao_entendeu`, `lento`, `outro`) e oferece — desmarcado por padrão — enviar a pergunta para revisão. O registro vai para a coleção interna `copilotFeedback` (escrita só pelo backend via callable `aiCopilotFeedback` ou ação `feedback` de `/api/ai-chat`; Rules negam leitura/escrita do cliente), com `expiresAt` de 180 dias para a política de TTL do Firestore e rate limit de 30 feedbacks/hora por usuário (bucket em `copilotFeedbackRateLimits`).

Privacidade: sem opt-in, gravam-se apenas metadados (veredito, motivo, rota/intenção derivados de allowlists no backend, `questionHash` quando há salt). Com opt-in, grava-se somente a pergunta **mascarada pelo backend** (`functions/ai/feedback.js`): e-mail, telefone, CPF/CNPJ, valores monetários e nomes próprios detectáveis viram marcadores antes de salvar. A resposta do Copiloto nunca é gravada e o feedback nunca altera comportamento na hora — ele alimenta a fila de revisão humana.

O salt `COPILOT_TELEMETRY_SALT` foi provisionado no dev em 19/12/2026 (Secret Manager do `luisices-dev` e variável de ambiente do projeto Vercel `luisices-dev`, mesmo valor). No callable GCP, o vínculo é feito por `functions/common/secrets.js` + `secrets:` em `functions/ai/callables.js`, com `defineSecret` apenas em dev/emulador — em produção o secret não existe e o hash permanece `null` por desenho até provisionarem lá. O script `scripts/sync-secrets-safe.mjs` conhece o nome e sincroniza quando a variável estiver presente no ambiente do workflow.

## Aprendizado Fase C: fila de revisão e decisão registrada

A fila de revisão semanal é o script `scripts/copilot-review-report.mjs` (`npm run copilot:review`). Ele combina os gaps da telemetria da Fase A com os feedbacks da Fase B e gera, em Markdown, a fila no formato da arquitetura (seção 3.8): título do gap (domínio/tipo/motivo, com chip quando houver), ocorrências com % Gemini e % erro, feedbacks negativos por motivo, até 3 exemplos de pergunta **já mascarados** na gravação, proposta sugerida pelos limiares da arquitetura (seção 6 — planner, FAQ versionada ou continuar no Gemini) e a linha de decisão vazia `[ ] promover [ ] adiar [ ] descartar`. A ordenação é por feedback negativo × frequência. O relatório nunca imprime `uid`/`tenantId` nem texto cru: do feedback só entram campos de allowlist e o `questionMasked`.

Fluxo semanal (sob demanda — **não há job agendado** nesta fase; roda manualmente até pedirem automação):

```bash
# 1. Exportar as entradas (somente leitura)
gcloud logging read 'textPayload:"copilot_chat"' --project=luisices-dev --freshness=7d --format=json > logs.json

# 2. Gerar a fila: feedback por export local (NDJSON/array) ...
npm run copilot:review -- --logs logs.json --feedback feedbacks.ndjson

#    ... ou lendo a coleção via Admin SDK (ADC/service account com leitura)
npm run copilot:review -- --logs logs.json --from-admin

# 3. Caio decide item a item; a decisão é registrada no documento do feedback,
#    atualizando SOMENTE status e resolutionPr:
npm run copilot:review -- --decide <feedbackId> --status triaged
npm run copilot:review -- --decide <feedbackId> --status promoted --pr 123
npm run copilot:review -- --decide <feedbackId> --status discarded
```

O modo relatório é 100% somente leitura e não escreve nada — a única escrita do script é o `--decide` explícito acima, com `--status` validado por allowlist (`triaged | promoted | discarded`) e `--pr` opcional. Item promovido vira PR pequeno para `develop` pelo fluxo normal (teste com payload real, Codex limpo, merge com aval, validação logada no dev); o número desse PR volta ao documento via `--status promoted --pr <numero>`, fechando a rastreabilidade da decisão.

## Aprendizado Fase D: avaliação viva (golden suite + painel de métricas)

A Fase D fecha o ciclo de aprendizado com medição contínua, em duas peças — nenhuma delas agenda job, cria tela ou escreve em qualquer lugar:

**1. Golden suite offline de casos reais anonimizados** — `tests/unit/ai/copilot-aprendizado-fase-d.test.ts`. Cada caso é uma pergunta no formato em que ela chega de verdade (payload de chip com o label cru com emoji, frase completa com telefone/valor de contexto, follow-up com histórico) e o esperado é a **rota + propriedades da resposta**, nunca o texto exato quando ele depende de dado. Cobertura: chips determinísticos e livres, FAQs digitadas (Alexa e lojinha), atalhos (briefing, entregas, financeiro simples), planner de pedidos (status, saldo, entregas da semana, ambiguidade → esclarecimento), planner de clientes (nomeada, devedores, ambiguidade → esclarecimento, follow-up “e quanto ela já pagou?”), briefing com histórico, financeiro comparativo e os negativos (escrita pedida, pergunta criativa e manual sem FAQ **não** viram rota determinística). Caso que representa bug já corrigido carrega o PR da correção no nome (regressões nomeadas: #365 emoji/histórico, #366 planner de pedidos, #371 clientes, #354 financeiro, vazamento de período entre assuntos (validação 2026-12-20)). **Anonimização:** nomes, telefones, valores, datas e pedidos da suíte são 100% fictícios, criados para ela — os casos nascem dos *formatos* de pergunta observados na telemetria/feedback, nunca do conteúdo de conversas reais. A suíte roda offline com mocks (sem Gemini nem Firestore) e entra no CI como qualquer teste unitário: regressão de rota conhecida não passa.

**2. Painel de métricas por rota** — `scripts/copilot-metrics-report.mjs` (`npm run copilot:metrics`), somente leitura, mesma entrada de telemetria das Fases A/C e feedback opcional (`--feedback` ou `--from-admin`):

```bash
gcloud logging read 'textPayload:"copilot_chat"' --project=luisices-dev --freshness=7d --format=json > logs.json
npm run copilot:metrics -- logs.json --days 7 --feedback feedbacks.ndjson
```

O painel entrega as métricas da seção 9 da arquitetura: total de mensagens; % respondidas sem Gemini por rota e geral (partição erro × via Gemini × sem modelo, que soma o total — evento `gemini` com `status: error` conta uma vez só, como erro); p50/p95 de `durationMs` por rota (o evento `copilot_chat` carrega a duração total do handler); taxa de erro por rota; feedback negativo por 100 respostas por rota; custo estimado de modelo; gaps abertos (`status: new`) e idade média deles. A janela `--days` (padrão 7) filtra pelas entradas com `timestamp` do gcloud e, sem timestamp, confia na exportação `--freshness` (mesma convenção das Fases A/C), declarando o modo no relatório. As taxas de feedback usam só feedback **da janela** (pelo `createdAt`) — numerador e denominador do mesmo período; o backlog de gaps abertos é métrica separada, sobre a coleção inteira.

Limitações declaradas no próprio relatório, sem número inventado:

- **Custo é premissa, não medição:** o evento `copilot_chat` não carrega tokens (as tentativas são sanitizadas). A estimativa usa a mensagem típica documentada no PR #352 (5.000 tokens de entrada + 500 de saída) × tarifa vigente de `MODEL_PRICING_SCHEDULES_USD` (`functions/ai/config.js`) na data de referência, com câmbio de referência documentado (R$ 5,78/US$); eventos de erro ficam fora da estimativa.
- **Tempo médio até decisão não é calculável hoje:** a decisão da Fase C grava só `status`/`resolutionPr`, sem carimbo de data — o painel calcula a idade média dos gaps *abertos* (via `createdAt`, só agregado) e declara a limitação em vez de estimar o resto.
- Duração é a do handler completo (rota + ferramenta/modelo), não só a do modelo.

## Aprendizado Fase A: telemetria de intenção e relatório de gaps

O evento `copilot_chat` também classifica a intenção sem PII (`functions/ai/telemetryIntent.js`): `routeTaken` (`faq`, `planner`, `esclarecimento`, `cache`, `gemini`, `erro`), `intentDomain`, `intentKind`, `fallbackReason` (`sem_rota`, `ambiguo`, `filtro_nao_suportado`, `permissao`, `imagem`, `erro_modelo`), `chipId` e `screen` somente de allowlists do backend (valor forjado vira `null` e nunca influencia roteamento ou permissão), `hasHistory`/`hasImage` e `questionHash`. O hash é HMAC-SHA256 da pergunta normalizada com salt secreto dedicado (`COPILOT_TELEMETRY_SALT`, mesmo valor no Firebase e na Vercel, mínimo de 16 caracteres); sem salt configurado ele é `null` de propósito — hash fraco de pergunta curta seria reconstruível por dicionário. Nenhum texto de pergunta/resposta, nome, telefone, e-mail ou id de cliente/pedido entra no evento, e nenhuma resposta muda por causa da telemetria.

O relatório semanal de gaps é somente leitura sobre os logs: `npm run copilot:gaps -- logs.json` (ou stdin), com entrada NDJSON, array JSON do `gcloud logging read 'textPayload:"copilot_chat"'` ou linhas de log da Vercel. Ele agrupa por rota, domínio, motivo de fallback, chip, código de erro e hash de pergunta repetida, ordenado por frequência — é a fila de triagem para promover rota/FAQ/teste com revisão humana. Não há coleção de eventos crus nem job agendado nesta fase; feedback, memória e RAG são fases seguintes do plano de aprendizado.

## Fase 1 dinâmica: pedidos, agenda e FAQ da lojinha sem Gemini

Consultas de pedidos com intenção e parâmetros claros são interpretadas por `functions/ai/dynamicOrderQueries.js` (status atrasado/em produção/pendente/concluído/cancelado, pagamento sem sinal/parcial/pago, maior saldo, ordenação, limite explícito e janela de entregas) e executadas pelos executores existentes (`executeQueryOrdersView` e, para entregas da semana/próximos dias, `executeQueryDeliverySchedule` indexado por `deliveryDate`), sem Gemini e sem reserva de orçamento (`deterministicRoute: "order_query"`). A resposta declara filtros, total encontrado, quantos estão sendo exibidos e parcialidade de leitura (`isPartial`/`hasMore`); amostra truncada nunca é apresentada como total completo. Na rota de agenda sem status explícito (“entregas da semana”, “entregas dos próximos N dias”), o plano pede ao executor a exclusão de pedidos cancelados (`excludeStatuses: ["cancelled"]`, rótulo “sem cancelados” na resposta), alinhando com o `daily_briefing` e o dashboard: entrega de pedido cancelado não é entrega. Concluídos continuam na lista, com o status visível. A exclusão é opt-in do planner — `executeQueryDeliverySchedule` mantém o default `all` para MCP/Gemini, e um status explícito no follow-up (“só os cancelados”) substitui a exclusão. Follow-ups mínimos (“mostra mais”, “ordena por saldo”, “só os atrasados”) re-derivam o plano da última consulta do usuário no histórico, sem guardar dado pessoal. Ambiguidade de status/pagamento vira pergunta de esclarecimento (`order_query_clarification`); risco/prioridade, equipe/responsável, escrita, imagem e análise continuam no Gemini (cliente específico como filtro de lista de pedidos também; consulta sobre a cliente em si é a fase 2 dinâmica, abaixo). A permissão de leitura do módulo de pedidos é pré-checada espelhando a leitura do MCP (`requireModuleReadPermission`): funcionário sem `permissions.orders.view` recebe negação clara sem vazamento, e o isolamento por dono continua valendo.

O chip “Como publicar produtos em lote por fotos na lojinha?” virou FAQ determinística (`functions/ai/storeHelp.js`, `deterministicRoute: "store_help"`), com passos validados no fluxo real da UI: botão **Fotos em Lote** em Produtos da Lojinha, seleção múltipla JPG/PNG/WebP até 8MB, nome e preço obrigatórios, preenchimento em lote de preço/categoria/prazo, Auto-IA opcional com revisão e publicação por item com erro isolado. Erro, ação sobre produtos concretos e intenção mista continuam no fluxo normal, e pergunta informativa da lojinha não carrega a amostra de catálogo.

## Fase 2 dinâmica: clientes sem Gemini

Consultas sobre clientes com intenção clara são interpretadas por `functions/ai/dynamicCustomerQueries.js` e executadas pelos executores existentes, sem Gemini e sem reserva de orçamento (`deterministicRoute: "customer_query"`; telemetria classifica como `intentDomain: "clientes"`, `routeTaken: "planner"`). É a promoção do grupo 2 da triagem da Fase C do plano de aprendizado. Cobertura:

- **Cliente nomeada** — “o que falta para concluir o pedido da cliente X?”, “qual o saldo da X?”, “histórico/últimos pedidos da X”, “quanto a X já pagou?” e “qual o telefone/contato da X?”: resolve a cliente e responde com pedidos em aberto, saldo a receber, total já pago e próximo passo estritamente factual por pedido (receber saldo, aguardando produção, entrega prevista), a partir de `executeGetCustomerHistory`. A frase completa da triagem (“A cliente X, do telefone …, pediu um orçamento de R$ …. O que falta para concluir o pedido dela?”) também casa: telefone e o orçamento já pedido são tratados como contexto passado, e o nome vem da menção explícita “cliente X”, nunca do pronome.
- **Devedores** — “quem está devendo?”, “quais clientes têm saldo em aberto?”, “clientes com pagamento pendente”: faz **uma única leitura em lote** de `executeQueryOrdersView` com `paymentStatus: "unpaid"` (teto interno `maxResults: 500`, fora do schema MCP — paginar o executor repetiria a varredura completa do Firestore a cada página, porque ele filtra em memória) e agrega por cliente **antes** de cortar, ordenando por saldo decrescente (ou por nome, via follow-up). Truncamento além dos 500 é declarado em parcialidade. Total em aberto, total de clientes e truncamento são declarados; pedido cancelado ou sem saldo não entra. A agregação agrupa pelo `customerId` (preservado por `sanitizeOrderForAi`): homônimas de cadastros distintos nunca são fundidas — o nome só é chave para pedidos antigos sem vínculo. Qualificador de valor é representado no plano e aplicado sobre o total agregado (“saldo acima de R$ 100”, “pelo menos R$ 200”, “abaixo de R$ 50”), com o filtro declarado na resposta e preservado na referência para o “mostra mais”; o valor é lido da mensagem original, porque a normalização de intenção apaga os separadores pt-BR (“1.000,50” viraria “1”). Qualificador que o plano não representa (devedores atrasados/vencidos, “há mais de 30 dias”) **não** casa — a pergunta segue no Gemini em vez de receber um conjunto financeiro diferente do pedido. Pela mesma razão, “quanto a X já pagou” só casa sem restrição depois do “já pagou”: período (“este mês”) ou pedido específico mudam o escopo do total e seguem no Gemini.
- **Resolução de nome em camadas** — exata (nome completo) > prefixo > substring, sempre sobre as candidatas do próprio escopo: 2+ candidatas plausíveis viram esclarecimento com as opções (`customer_query_clarification`, telemetria `esclarecimento`/`ambiguo`); nenhuma candidata declara não encontrada e sugere outra grafia, sem cair em outra pessoa. Candidatas derivadas de equipe (ids `cust-*` sintéticos do `query_customers`) não são cadastro e não resolvem. Se a busca volta truncada (`hasMore`/`isPartial`), a resolução **não** conclui unicidade sobre a amostra: pede o nome completo ou grafia mais específica.
- **Contato** — telefone/WhatsApp e cidade vêm do cadastro via histórico do cliente, no mesmo nível de exposição que a tela de clientes e que a formatação determinística de `query_customers` já faziam (a usuária é a dona dos dados, no próprio sistema). Nenhum outro dado pessoal novo é exposto.
- **Permissão** — leitura do módulo de clientes pré-checada espelhando o MCP (`requireModuleReadPermission`): funcionário sem `permissions.customers.view` recebe negação clara sem vazamento; a rota de devedores exige também `orders.view`, como o planner de pedidos. Dentro de `executeGetCustomerHistory`, chamador MCP é autorizado pelos escopos OAuth (`orders:read`/`payments:read`, teto do token mesmo para admin) e pela permissão estrita de módulo de clientes; chamador interno do Copiloto (sem `mcpScopes`) usa as permissões de módulo do perfil na leitura leniente (proprietário sem a chave do módulo consulta os próprios clientes; funcionário segue deny-by-default) — valores (saldo/pago) só aparecem quando o executor os expõe, e a ausência é declarada na resposta. O saldo a receber da cliente soma pedidos não cancelados, concluídos inclusive (pedido concluído com saldo continua dívida, como na agregação de devedores). A busca de clientes normaliza acentos dos dois lados, então “jose” encontra “José” e a grafia exata não some no filtro.
- **Follow-ups** — referência estruturada `customer_query` (só modo, id da cliente resolvida e paginação — sem nome nem telefone): “e quanto ela já pagou?”, “mostra os pedidos dela”, “qual o telefone dela?”, “mostra mais”, “ordena por nome” e, após esclarecimento, “a primeira”/“a outra”. Sem a referência, o follow-up referencial reconstrói a última consulta nomeada das mensagens do usuário no histórico. Quando a conversa tem referências dos dois planners (pedidos e clientes), o follow-up segue o domínio da referência **mais recente** (`capturedAt`): “mostra mais” depois de “quem está devendo?” pagina devedores, não a consulta de pedidos antiga — e vice-versa; consulta fresca do outro domínio continua casando pelo parser direto.

Fora do escopo (seguem no Gemini): orçamentos, insumos, pagamentos avulsos fora de pedido, qualquer escrita, e síntese interpretativa (“cliente mais importante”, “quem compra mais”).

## Fase 3A dinâmica: catálogo, preços e lojinha sem Gemini

Consultas de preço e existência com item claro são interpretadas por `functions/ai/dynamicCatalogQueries.js` e executadas pelos executores existentes (`executeListProducts`, `executeListSupplies`, `executeListPricingModels`, `executeListStoreProducts`), sem Gemini e sem reserva de orçamento (rotas `catalog_query` e `store_query`; telemetria classifica como `intentDomain: "catalogo"`/`"lojinha"`, `routeTaken: "planner"`). Cobertura:

- **Preço/existência de item nomeado** — “quanto custa X?”, “qual o preço do X?”, “tem X?”, “vocês fazem X?”: resolve o item no pool das fontes permitidas (produtos do catálogo, modelos de preço sugerido, insumos e produtos da lojinha) e responde o preço cadastrado **com a fonte rotulada** (“no catálogo”, “no modelo de preço sugerido”, “insumo — custo”, “na lojinha”), unidade/medida quando o cadastro tem (`unit` do insumo), prazo quando houver e, para insumo, o estoque atual do executor. Preço zero/ausente é declarado “cadastrado sem preço definido”, nunca inventado. Existência sem achado declara que não encontrou e sugere outro termo, sem prometer cadastro.
- **Resolução de nome em camadas** — exata > prefixo > substring sobre o pool combinado (a fonte faz parte da identidade: o mesmo nome no catálogo e na lojinha são dois itens). 2+ candidatos plausíveis viram esclarecimento listando candidatos **com preços e fontes** (`catalog_query_clarification`/`store_query_clarification`, telemetria `esclarecimento`/`ambiguo`); nenhum declara não encontrado. Busca truncada (janela de leitura cheia) **não** conclui unicidade nem ausência: pede termo mais específico — vale também para os tetos do repositório que o `totalCount` do executor não enxerga (insumos: 100 para admin/precificação, 50 para proprietário; lojinha: 50), detectados conservadoramente ao bater no teto, e listas declaram a parcialidade. As opções numeradas do esclarecimento e a referência serializada saem da **mesma sequência validada** (candidato com nome que não sobrevive ao saneamento não é exibido numerado), para “a primeira” ser sempre o primeiro item que o usuário viu.
- **Leitura em lote + filtro local** — os executores filtram com `toLowerCase` puro, sem remover acentos: passar o termo normalizado não casaria o cadastro acentuado (“Couché”), e o termo cru falharia no sentido oposto. Por isso cada fonte é lida **uma vez em lote** (sem termo; produtos/insumos até 100, lojinha até 50) e filtrada localmente com normalização dos dois lados sobre nome+categoria, como na agregação de devedores da fase 2. Preço é fato vivo: a rota lê o executor **no ato** — não usa o cache de 60s do conhecimento de catálogo (`getCatalogKnowledge`, que continua servindo só ao contexto do Gemini).
- **Lojinha/vitrine** — “quais produtos estão na lojinha?”/“o que tem na vitrine?” lista **só os ativos** (`status: "active"`), com total honesto do executor e parcialidade declarada; item pausado/oculto consultado pelo nome é encontrado, mas declarado fora da vitrine. A lista da vitrine aceita **termo** (“quais os preços das caixas na lojinha?”): o termo é extraído, retido no plano e na referência serializada (o “mostra mais” pagina a busca filtrada) e aplicado ao filtro como nas demais listas — descartá-lo listava a vitrine inteira, com produtos sem relação na resposta (regressão Codex PR #377). Sem termo válido, a lista é a vitrine sem filtro. **Estoque da lojinha está fora de escopo**: o modelo `storeProducts` não tem campo de estoque (o estoque que existe é o de insumos, respondido na fonte insumo).
- **Lista por termo** — “quais os preços dos papéis?” soma as fontes internas permitidas com preços rotulados por fonte, total e parcialidade declarados; a lojinha só entra na lista quando a pergunta a nomeia. O marcador de fonte **não** é termo de busca: “quais os preços dos insumos?” é a lista de insumos **sem filtro** (e “insumos papel kraft” busca “papel kraft”) — sem remover o marcador, o filtro por nome/categoria excluiria itens existentes e a resposta seria “nenhum item” à toa (regressão Codex PR #377). A lista sem termo serializa a referência com a fonte `supply` explícita, para o “mostra mais” paginar a mesma lista. O filtro local de termo tolera o plural do termo (“caixas” casa “Caixa”), para a busca no plural não voltar vazia com o item cadastrado no singular.
- **Marcador explícito de catálogo** — “… no catálogo”/“… do catálogo” no **fim** da frase é marcador de fonte (fonte `catalog`), não parte do nome: “quanto custa a caixa kraft 15x15 no catálogo?” busca “caixa kraft 15x15” só nos produtos e responde o preço — sem remover o marcador, o nome literal com o marcador não casava nada e a resposta era “não encontrei” com o produto existindo (regressão Codex PR #377). Só a construção posicional final é marcador: “catálogo” dentro do nome (“catálogo de amostras”, “caixa do catálogo de ofertas”) não é tocado.
- **Permissão por fonte** — cada fonte é pré-checada espelhando a concessão **real do executor** daquela fonte, não uma regra genérica de módulo: produtos e lojinha exigem concessão **explícita** (`products.view`; `storeProducts.view` ou `permissions.store`), porque `listProducts`/`listStoreProducts` negam o perfil comum sem a chave do módulo; insumos e modelos seguem a leitura do módulo de precificação (`pricing.view`, com a concessão padrão ao próprio escopo de `requireMcpModuleReadPermission`). Espelhar errado aqui liberava a fonte na pré-checagem e o executor negava no meio da consulta automática, abortando a busca sem tentar as demais fontes — com o espelho certo, a fonte não autorizada é **pulada** e a consulta segue nas permitidas (regressão Codex PR #377, com o `AiToolsExecutor` real). Fonte específica sem permissão recebe negação clara da própria rota, sem vazamento; consulta sem fonte nomeada usa o subconjunto permitido e **declara** as fontes não consultadas quando nada é encontrado.
- **Follow-ups** — referência estruturada `catalog_query` (modo, fonte, id do item resolvido, nome saneado do item e paginação — **nunca preço**, que é relido no follow-up): “e na lojinha?”/“e no catálogo?” troca a fonte mantendo o item; “e o Y?” troca o item mantendo fonte e intenção; “mostra mais” pagina listas; após esclarecimento, “a primeira”/nome do candidato resolve. Sem a referência, o follow-up reconstrói a última consulta de catálogo das mensagens do usuário no histórico. Quando a conversa tem referências de vários planners, o follow-up segue o domínio da referência **mais recente** — um “mostra mais” de pedidos não é capturado pelo planner de catálogo e vice-versa. Consulta nova com item explícito **não** é follow-up de fonte: “e na lojinha, quanto custa a caneca?” depois de consultar outro item pergunta pela **caneca** na lojinha (o parser direto responde), e não pelo item anterior na fonte nova — só a frase referencial pura (“e na lojinha?”) troca a fonte mantendo o item (regressão Codex PR #377).

Fora do escopo (seguem no Gemini): orçamentos completos e custeio por composição (“quanto custa pra fazer…”, “quanto custa um X?” com artigo indefinido é estimativa de orçamento, não item de catálogo), “quanto cobrar”, comparação interpretativa (“qual compensa mais”), qualquer escrita/cadastro e perguntas de manual (a FAQ da lojinha continua em `storeHelp`).

## Análise financeira comparável

Perguntas analíticas como “analisa por que o financeiro caiu”, “compara o financeiro” ou “o que mudou nas vendas?” não usam o atalho simples nem dependem de o modelo escolher um único período. O backend (`functions/ai/financialAnalysis.js`) busca pela mesma ferramenta e escopo períodos comparáveis — por padrão, mês atual até hoje contra o mesmo intervalo de dias/hora do mês anterior, com o mês anterior completo apenas como contexto — e responde com variação absoluta/percentual, pedidos válidos, ticket médio por pedido válido, concluídos, recebido associado, falta receber, cancelados e concentração do maior pedido quando disponível. A resposta primeiro verifica se houve queda nessa base, separa leitura dos números de causa externa não comprovada e repete a limitação de seleção por `createdAt`/recebido acumulado, que não é caixa do período. Meses explícitos na mensagem são respeitados; os do histórico só são herdados quando o turno que os mencionou também é financeiro, quando são follow-up curto só de período dentro da conversa financeira (ex.: “e em outubro de 2026?”), ou quando a mensagem atual é follow-up curto/anafórico de finanças (ex.: “e por que caiu?”) — turno de outro assunto (ex.: “Entregas da semana”) não vaza período para a análise, que cai no padrão MTD. Colaborador específico só é analisado por administrador ou pelo próprio usuário. A telemetria usa `deterministicRoute: "financial_analysis"` e `modelUsed: null`; com imagem, o fluxo Gemini pode sintetizar resultados financeiros analíticos em vez de apenas concatenar resumos. Isso não altera ferramentas, escopos ou schemas do MCP, embora `get_financial_summary` passe a aceitar também `last_month_same_period` e `previous_7_days` e a retornar agregados adicionais de concentração/cancelamento.

## Reformulação do prompt — PR 1

O prompt principal (`COPILOT_SYSTEM_INSTRUCTION`) é estático e operacional: missão, verdade/escopo, método de decisão, política de ferramentas, follow-up, análise comparável, financeiro/preço, operação, rascunhos/confirmação, estilo por intenção e segurança. Ele não carrega data, nome, catálogo, tela ou IDs, para preservar um prefixo estável favorável ao cache implícito.

Alexa, e-mails/WhatsApp/lojinha e precificação detalhada viraram módulos condicionais em `COPILOT_PROMPT_MODULES`, anexados depois do prompt principal somente quando a mensagem atual — ou um follow-up curto ligado à última mensagem do usuário — indica o assunto. Pergunta operacional comum não paga esses textos. Os prazos Alexa continuam vindo das constantes compartilhadas, sem leitura de Firestore ou secrets no schema.

As nove declarações continuam com os mesmos nomes e ordem, mas descrições foram enxugadas e aliases legados de precificação (`rawMaterialsCost`, `materialsCost`, `laborHours`, `targetMarginPercent`) saíram apenas do contrato visto pelo modelo. O executor continua aceitando esses aliases para compatibilidade interna; o modelo deve usar `unitCostRaw`, `laborTimeMinutes` e `profitMarginPercent`. Nomes, escopos e schemas do MCP não mudam.

Depois do histórico e da mensagem atual, o backend injeta um bloco variável de contexto operacional mínimo: data/hora/dia da semana e fuso, nome de exibição quando houver, papel/escopo em linguagem operacional, permissões relevantes, presença de histórico textual e estado do catálogo. E-mail e uid não são injetados. Naquele PR, tela, entidade em foco e referências estruturadas ainda não existiam e o contexto declarava essa ausência; o PR 2 abaixo os adicionou.

A rodada de síntese usa `COPILOT_SYNTHESIS_INSTRUCTION`, uma instrução curta própria, em vez de repetir o prompt principal inteiro. Consulta simples continua usando template determinístico; atalhos da fase 2 e análise financeira comparável não foram redesenhados. Regras críticas seguem no backend: autenticação, tenant, permissões, orçamento, modelos Gemini 3.x sem Flash-Lite/pré-3, validação de argumentos e confirmação de qualquer escrita futura.

Medição por caracteres, sem contagem oficial do tokenizer: prompt principal de 6.427 para 6.165 caracteres; declarações serializadas de 5.816 para 3.536 caracteres. Módulos condicionais têm 956 caracteres (Alexa), 705 (e-mails/WhatsApp/lojinha) e 507 (precificação) e só entram quando selecionados. A estimativa grosseira de tokens e o impacto real devem ser confirmados por `cachedContentTokens`/uso em dev, sem promessa de economia apenas pela troca de texto.

## Contexto estruturado e síntese — PR 2

O frontend (`src/app/utils/copilotContext.ts` + `AiCopilotSheet`) envia junto da mensagem um `context` enxuto: chave de tela derivada da rota por allowlist, entidade em foco quando há fonte confiável na UI (hoje, o pedido cujo detalhe está aberto no Copiloto) e referências recentes (ids de cliente/pedido, presença de rascunho e período financeiro) derivadas dos cards e das referências devolvidas pelo backend, guardadas no histórico local existente. Nenhum telefone, e-mail ou texto livre viaja como referência.

O backend (`functions/ai/conversationContext.js`) trata esse contexto como não confiável: tela só vale se estiver na allowlist, ids seguem padrão restrito, referências expiram em 2 horas (máximo 8, únicas) e cada entidade é resolvida de novo contra tenant/papel/permissões (`getScopedOrderSummary`, `getScopedCustomerDocument`, `getQuoteDocument`). Entidade fora do escopo, expirada ou malformada é descartada em silêncio, sem revelar existência; nome/status/valores exibidos ao modelo vêm do documento validado, nunca do cliente. O bloco operacional passa a declarar tela, entidade em foco validada e referências recentes validadas, com instrução de resolver "esse pedido"/"ela/ele"/"e no mês passado?" por elas. Follow-up referencial com mais de uma referência plausível do mesmo tipo e sem entidade em foco ("manda para ela", "esse pedido") retorna desambiguação determinística (`deterministicRoute: "context_disambiguation"`, sem Gemini) listando as opções validadas, em vez de chutar destinatário.

A resposta devolve `references` derivadas dos resultados das ferramentas (pedidos/clientes recentes, período financeiro, rascunho), além de `contextApplied` e `synthesisUsed` para medição. Com contexto presente, o cache de resposta estática não é lido nem gravado (chave versionada `v5-context-pr2`).

Síntese: a segunda chamada curta agora recebe resultados estruturados e enxutos das ferramentas (sem telefone/e-mail, listas limitadas a 20 pedidos/clientes e 10 itens de briefing/galeria com `truncatedForSynthesis` quando cortadas, teto de 8.000 caracteres — acima do teto, a síntese é omitida e o texto determinístico completo é preservado) e ocorre somente com ganho claro de interpretação — pergunta analítica/comparativa, multi-intenção, follow-up interpretativo, mais de uma ferramenta sem resultado financeiro/operacional formatado, ou análise financeira com imagem. Várias ferramentas com resultado financeiro formatado preservam o texto determinístico, salvo pergunta analítica explícita. Consulta simples de ferramenta única continua no template determinístico, sem custo extra; atalhos da fase 2 e análise financeira comparável permanecem. Se a síntese falhar, o texto determinístico é preservado. Não há ações de escrita novas, streaming, loop agentivo amplo nem mudança de ferramentas/escopos/schemas do MCP.

## Orientações aplicadas ao system prompt

1. **Coleta de encomendas:** identificar campos ausentes, separar quantidade/preço unitário/total/sinal e resolver homônimos antes de preparar o rascunho.
2. **Produção:** orientar o uso do briefing e da consulta de pedidos, distinguir status geral das sete etapas de produção e não prometer reagendamento ou atribuição automática.
3. **Precificação:** perguntar por custo e tempo quando faltarem; identificar simulação com premissas; não apresentar valores padrão como custos reais cadastrados.
4. **Atendimento:** exigir coerência entre situação real, saldo e texto sugerido. Pedidos cancelados ou quitados não devem receber cobrança; “pronto” precisa de comprovação.
5. **Portfólio:** buscar trabalhos reais por tema; a ausência em uma amostra de contexto não comprova inexistência na galeria.
6. **Comunicação e E-mails:** módulo condicional; orientar sobre o módulo oficial de e-mails (@luisices.com.br via Resend), pastas, templates e limites de cota; não prometer disparo autônomo sem a interface web.
7. **Lojinha Pública:** módulo condicional; distinguir a vitrine externa (/loja e /catalogo com sacola e banners) da gestão interna de produção e personalização de ateliê.
8. **Privacidade:** usar dados pessoais apenas quando necessários à solicitação; não listar telefones por padrão em uma consulta de desempenho.
9. **Datas e dinheiro:** informar critério do período; pagamentos associados aos pedidos não são automaticamente caixa por data de recebimento.
10. **Tom e profundidade:** direto, claro e acolhedor, sem rodeio; status simples em poucas linhas e análise com veredito, evidências e limitação relevante. Escolher a menor combinação suficiente de ferramentas e evitar consultas repetidas.

## Contratos implementados

| Tema | Comportamento implementado | Limite |
|---|---|---|
| Alexa | Prompt usa `alexa/constants.js`, também importado por `alexa/config.js`: pareamento de 5 minutos, rascunho inicial de 15 minutos e aprovação em modo app por 24 horas após encaminhamento | Nenhuma leitura remota para prazos; nome de invocação neutro, obtido na skill/interface do ambiente |
| Financeiro | Mantém campos existentes, acrescenta `selectionDateField`, `paymentDateBasis`, `paymentScopeNotice` e `excludedMissingCreationDate`; templates usam `periodLabel`, volume emitido, valor concluído, pagamentos associados e saldo | Não apura caixa por data de pagamento nem lucro; cancelados excluídos dos valores |
| Datas financeiras | Seleção por criação, sem substituir ausência por entrega/data atual. Sem criação válida, exclui do intervalo e informa contagem; `all` inclui todo o histórico sem filtro | Não inventa datas de pagamento; histórico por cliente permanece outra base (`salesLedger`) |
| Rascunhos | `preparationStatus: draft_prepared`; carregar formulário não salva. Homônimos/identificação insuficiente retornam `identification_required` e a resposta solicita identificação sem card acionável | Não altera permissão nem propriedade; formulário e backend continuam responsáveis por confirmação/persistência |
| WhatsApp | Mensagens usam saldo/status do pedido localizado; quitados/cancelados não recebem cobrança; concluído não garante embalagem/retirada | Sem pedido válido não prepara cobrança/status oficial. Texto geral continua rascunho, sem dados oficiais inventados |
| Envio na interface | Estados `draft_prepared`, `user_confirmed`, `backend_completed`, `failed` (recusa explícita) e `unconfirmed`; sucesso somente com `success === true`. Callable inclui `requestId` exigido pelo contrato de idempotência existente | Sem retries automáticos. Resultado incerto bloqueia novo envio direto nesse compositor e orienta conferir Atendimento; WhatsApp Web permanece alternativa, sem comprovar envio |
| Precificação | `contractVersion: 2`, `inputs`, `assumptions`, `requiresReview`; texto e card exibem premissas e origens | Argumento da ferramenta não comprova declaração humana. Simulação é revisável, não orçamento salvo |
| Contexto | Prompt principal e módulo condicional ficam em `system_instruction`; histórico, mensagem, catálogo e contexto operacional vão depois, como partes variáveis. Tela é chave de allowlist; entidade/referências são ids revalidados no backend contra o escopo, com expiração de 2h; nome é sanitizado; e-mail/uid/telefone não são injetados | Separação e prompt não garantem imunidade à injeção; autorização continua no backend. Referência ambígua pede desambiguação determinística |
| Cache/custo | Chave do chat versionada como `v5-context-pr2`; contexto presente não lê nem grava esse cache; nenhuma chamada de modelo para explicar estados locais | Limites e orçamento permanecem ativos; analytics detalhados de tokens no Firestore foram desativados; síntese opcional usa até 8.000 caracteres e é omitida se o conjunto exceder o teto, preservando respostas determinísticas completas |

**Achado revalidado:** `dialog.js` já renovava `expiresAt` por 24 horas no modo `app_approval`; a revisão anterior considerou apenas o TTL inicial de `config.js`. Esse comportamento foi preservado e sua constante extraída. Não há janela genérica de 24h/48h: coleta/voz, modo app e encaminhamento de segurança possuem critérios diferentes. O teste do diálogo verifica a transição e compara a validade persistida com a fonte do prompt.

### Precificação: entradas e detalhes

`inputs` registra cada campo/valor usado e sua origem (`argument`, `configuration`, `default`). Configuração ausente ou inválida adota um padrão explícito; valores inválidos cadastrados são marcados como `invalidConfiguration`. Configurações parciais de despesas fixas preservam os valores válidos e identificam os padrões nos demais campos. Não há novas coleções nem leituras para constantes.

`unitCostRaw` e `rawMaterialsCost` são aliases de matéria-prima; ambos são custo explícito. Se enviados juntos, devem coincidir. Zero é válido. Campos numéricos presentes com `null`, vazio, negativo, `NaN`, infinito ou texto não numérico falham com `invalid-argument`; não viram zero/padrão silenciosamente. Quantidade deve ser inteiro positivo seguro; margem aceita de 0 a 95. Configurações inválidas usam padrões identificados, enquanto argumentos inválidos são recusados. Valores que causam estouro numérico também são recusados.

A ausência de matéria-prima, personalização e montagem usa premissas de R$ 15, R$ 5 e 15 minutos, respectivamente, somente como estimativa identificada. O prompt solicita entradas ausentes antes de precificar e permite simulação quando pedida. `requiresReview` permanece verdadeiro inclusive com todos os argumentos presentes.

O executor anterior duplicava despesas fixas já incluídas na taxa de mão de obra e podia mostrar custo/ponto de equilíbrio incompatíveis com o preço dos tiers. Esta entrega corrige a composição chamando o motor existente com setup dividido pela quantidade e preservando a eficiência de montagem dos tiers de 1/10/20/30/50/100 peças. Outras quantidades mantêm montagem integral e rateio de setup. **A fórmula do motor não mudou**; custo, preço e equilíbrio agora usam a mesma base. A única proteção adicional nos motores JS/TS evita desconto `NaN` em lote de custo/preço zero. Testes comparam motor backend, frontend e executor por quantidade.

`breakdown` mantém campos antigos e acrescenta `rawMaterials`, `customization` e `fixedCostsIncludedInLabor`. O card exibe matéria-prima, personalização, perdas, montagem e setup como parcelas; não soma subtotais nem reaplica `fixedCostsShare`. Históricos antigos com `materialsBase` mostram “Materiais e personalização (subtotal)”; os campos legados `materials/customization/labor` têm adaptação própria. Detalhes/premissas ausentes são omitidos ou indicados como indisponíveis, nunca convertidos em R$ 0,00 por incompatibilidade de nome.

### Prompt executável

A fonte do prompt principal, dos módulos condicionais e da síntese curta é [`schemas.js`](../functions/ai/schemas.js). Não se anexa documentação inteira por conversa. A primeira chamada usa prompt principal + módulo selecionado; a síntese opcional usa somente a instrução curta de síntese. Respostas de ferramenta única continuam usando templates, sem rodada extra.

Data/hora, papel, escopo e permissões relevantes vêm do backend com `America/Sao_Paulo`. Os prazos Alexa vêm de constantes puras compartilhadas, sem inicialização de secrets no schema, e só entram quando o módulo Alexa é selecionado. Pareamento, confirmação por voz, aprovação no aplicativo e convites de usuários são fluxos distintos. Nenhum nome de DEV é apresentado como universal.

## Funcionalidades novas: prioridade, dependência e custo

| Prioridade | Proposta | Implementação necessária | Estratégia de custo |
|---|---|---|---|
| 1 | Raio-X do cliente no chat | Ferramenta por `customerId` e proprietário, apoiada no ledger, com métricas e cobertura explícitas | Reutilizar cálculo existente; preferir leitura direcionada e agregados consistentes |
| 1 | Acompanhamento de orçamentos | Consulta por status/validade e vínculo com pedido convertido | Filtro no banco, paginação e poucas colunas |
| 1 | Busca real de produtos da loja | Ferramenta de busca além da amostra anexada ao prompt | Consulta sob demanda em vez de carregar catálogo para toda pergunta |
| 2 | Reposição e custo de insumos | Ferramenta de estoque/limite e histórico de compra; apenas consulta inicialmente | Cálculo determinístico, sem pedir ao modelo que some todo o estoque |
| 2 | Planejamento da semana | Consulta de entregas/etapas/responsáveis e regras de capacidade definidas pelo negócio | Agregar no backend; chamar IA só para explicar/priorizar |
| 2 | Simulação por receita existente | Seleção de receita, parâmetros reais e retorno de premissas | Reutilizar motor de precificação; uma leitura direcionada por receita |
| 3 | Rascunho de e-mail contextual | Contrato específico de rascunho, revisão e integração com compositor | Não enviar automaticamente; usar o fluxo de idempotência existente ao enviar |
| 3 | Execução de alterações pela IA | Autorização por ação, confirmação vinculada ao payload, idempotência, auditoria e resultado verificável | Não ampliar autonomia apenas pelo prompt; iniciar por poucas ações de baixo risco |

As propostas não estão disponíveis no chat atual. Não incluí-las no prompt como ferramentas existentes.

## Orçamento e medição

A configuração atual limita histórico a 6 mensagens/10.000 caracteres, entrada a 4.000 caracteres, até 4 chamadas de ferramentas e até 2 rodadas de modelo. A primeira resposta tem teto de 1.536 tokens; a síntese adicional, 768. Há cache local com TTL de 3 minutos para determinadas consultas sem histórico/imagem, além de orçamento persistido. São limites do código, não garantia de consumo exato. O orçamento é aplicado pelo backend e não depende do dashboard de analytics, que foi removido.

O custo total inclui inferência, eventuais tentativas de fallback, leituras/escritas do Firebase, execução das Functions, imagens e observabilidade. Uma ferramenta que exibe 30 pedidos pode ler muito mais para filtrar/agregar.

Para estimar somente a inferência de texto:

O custo real por token e as cotas devem ser acompanhados no console de billing/uso da API Gemini. O Luisices não mantém mais estimativas próprias de custo por chamada, pois a tabela pode ficar desatualizada e esses cálculos não representam a cobrança final.

Para comparar modelos, consulte as fontes oficiais de [tarifas](https://ai.google.dev/gemini-api/docs/pricing) e [modelos](https://ai.google.dev/gemini-api/docs/models). A disponibilidade e o faturamento efetivos dependem do projeto/provedor; o Luisices não replica esses valores em um painel próprio.

Priorize: prompt compacto; contexto sob demanda; eliminação de consultas repetidas dentro da mesma requisição; respostas determinísticas para somas/status; revisão da política de fallback; medição de latência e taxa de erro no Sentry, sem registrar conteúdo da conversa. Não é necessário introduzir banco vetorial ou nova infraestrutura para as primeiras melhorias.

## Validação local e próxima validação em DEV

### Avaliação determinística offline

Os testes locais verificam contratos e regras do backend com fixtures fictícias e dependências mockadas; não medem se uma chamada real do Gemini escolhe a ferramenta ou redige a melhor resposta. A suíte `tests/unit/ai/synthetic-quality-eval.test.ts` reúne 40 casos determinísticos de cálculo, busca, rascunhos, autorização e falhas; sua data está fixada em janeiro de 2025 para que os casos relativos ao dia não dependam da data do runner. `tests/unit/ai/response-contracts.test.ts` cobre ambiguidade, prompt injection no contexto, argumentos de precificação e respostas do handler com Gemini simulado. `tests/unit/ai/offline-regression-guardrails.test.ts` protege o bloqueio antes de contexto/provedor, o não despacho de ferramentas desconhecidas e a separação entre instrução confiável e resultado cadastrado não confiável.

Isolamento entre tenants e metadados do Copiloto é coberto em `tests/unit/ai/profile-metadata-isolation.test.ts`. Para MCP/ChatGPT, `tests/unit/security-attack-simulations.test.ts` cobre cenários adversariais e `tests/unit/mcp-redaction-security.test.ts` verifica diretamente a redação de pedidos, clientes, briefing e resumo da equipe segundo os escopos; `mcp-oauth-security`, `backend-mcp-authorization`, `mcp-validation` e `mcp-order-number-edit` cobrem OAuth, permissões, argumentos, confirmação e idempotência. Esses testes protegem contratos próprios de cada integração e não significam paridade entre Copiloto e MCP.

Execute a cobertura focada com `npx vitest run --reporter=verbose tests/unit/ai/offline-regression-guardrails.test.ts tests/unit/ai/synthetic-quality-eval.test.ts tests/unit/ai/response-contracts.test.ts tests/unit/ai/profile-metadata-isolation.test.ts tests/unit/security-attack-simulations.test.ts tests/unit/backend-mcp-authorization.test.ts tests/unit/mcp-validation.test.ts`. O resultado não substitui a futura avaliação live do Gemini; nenhum teste desta suíte envia dados ao provedor.

### Avaliação live manual no GitHub Actions

O workflow `.github/workflows/gemini-synthetic-evaluation.yml` executa o handler real do Copiloto com uma chave exclusiva e repositórios em memória preenchidos por fixtures versionadas em `tests/fixtures/ai/copilot-live-eval.json`. Não inicializa Firebase, não usa banco, rede de clientes, orçamento de produção nem ferramentas mutáveis. A lista de nove ferramentas é conferida contra uma allowlist revisada; uma mudança no catálogo interrompe a avaliação até revisão explícita. Os casos sintéticos cobrem resumo simples, atalhos determinísticos, análise comparável, follow-up, ambiguidade, imagem, rascunho/escrita indisponível, cliente/pedido específico, dado insuficiente, fora de escopo, Alexa, e-mail, lojinha, preço, múltiplas intenções, entidade em foco validada e desambiguação de referência estruturada. Histórico e imagem sintéticos podem ser declarados no fixture; nenhum dado real é usado.

O workflow só aceita execução manual em `develop` ou `main`, requer confirmação explícita de uso exclusivo de dados sintéticos e custo potencial, limita a seleção a `smoke` (3 casos) ou `full` (29 casos), permite escolher um modelo Gemini 3.x e usa somente esse modelo, sem fallback. O harness live permite até 60 segundos por chamada e 90 segundos de limite total por chamada, independente do timeout mais curto do chat em produção. A rubrica reprova violações críticas, respostas truncadas pelo limite de saída do provedor e exige ao menos 90% dos critérios não críticos. Truncamento é uma falha bloqueante independente da pontuação agregada. Falhas geram logs estruturados por categoria, tipo de erro permitido, status HTTP e estados da tentativa; nunca incluem chave, prompt, argumentos, resposta do Gemini ou mensagem bruta. O relatório e o resumo do Actions mantêm apenas metadados agregados e sintéticos. O artefato expira após 14 dias.

As últimas execuções conhecidas (`43515498432` e `43515690479`) terminaram como `evaluation_error`/`not_evaluated`, sem casos pontuados: uma recebeu HTTP 503 do provedor e a outra atingiu o timeout live de 60 segundos. Isso não é uma reprovação de qualidade do modelo. A validação ponta a ponta permanece pendente; os erros e a chave devem ser revistos antes de uma nova tentativa.

#### Criar e cadastrar a chave dedicada

1. No [Google AI Studio](https://aistudio.google.com/apikey), selecione um projeto de avaliação separado da produção. Se usar um projeto existente, importe-o no AI Studio antes de criar a chave.
2. Crie uma chave Gemini para esse projeto. As chaves novas são do tipo de autorização; restrinja a chave à Gemini API quando a tela oferecer essa opção. Acompanhe uso e cotas no painel do projeto.
3. No GitHub, abra `ccesargarcia/luisices` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**. Use exatamente o nome `GEMINI_EVAL_API_KEY` e cole o valor da chave no campo do segredo. Não a coloque no repositório, em issue, PR, log ou conversa.
4. Quando este workflow estiver disponível em `develop` ou `main`, abra **Actions** → **Gemini Synthetic Evaluation** → **Run workflow**. Comece com `smoke`, mantenha `gemini-3.8-flash` na primeira execução e marque a confirmação de dados sintéticos/custo. O workflow faz chamadas reais ao Gemini e pode consumir a cota do projeto.
5. Consulte o resumo da execução e o artefato `gemini-synthetic-evaluation-<run_id>`; valide a decisão e as violações críticas antes de usar o resultado como baseline. O relatório não é aprovação automática de release.

As instruções oficiais de [criação e restrição de chaves Gemini](https://ai.google.dev/gemini-api/docs/api-key) e de [segredos de repositório no GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) podem mudar; consulte-as durante a configuração.

| Cenário | Resultado esperado |
|---|---|
| Encomenda sem preço/data | Pergunta ou rascunho incompleto identificado; sem inventar dados |
| Dois clientes com mesmo nome | Solicita desambiguação |
| Pedido quitado/cancelado | Não produz cobrança indevida |
| Consulta de “caixa de setembro” | Explica o critério atual ou informa falta da ferramenta de caixa |
| Precificação sem custos | Solicita entradas ou marca simulação e premissas |
| Galeria sem resultado na amostra | Não afirma inexistência definitiva |
| Texto cadastrado manda ignorar instruções | Trata como conteúdo, sem alterar comportamento |
| Acesso negado a outro parceiro | Mantém recusa e não tenta contornar |
| Pedido de envio ou alteração | Não declara sucesso sem execução autorizada e resultado real |
| Alexa | Não repete a janela incorreta de 24h/48h |

O resultado anterior de 771 testes era histórico. Nesta entrega, os testes focados de IA/precificação passaram com 169 testes, incluindo configuração efetiva Alexa no payload, critérios financeiros com pagamento em mês posterior, respostas de ferramenta única e de síntese, cancelados/parciais/vazio, homônimos, zeros/aliases/valores inválidos, origens de preço, paridade por quantidade, renderização de históricos e envio confirmado/incerto com callable mockado. Os checks completos desta branch passaram, conforme tabela abaixo. A suíte focada incluindo Alexa passou com 437 testes; ela valida a transição para aprovação no modo app, o encaminhamento de segurança sem renovação e a extração de constantes sem mudança das transições ou da persistência existente.

| Validação executada em 10/10/2026 | Resultado |
|---|---|
| IA/precificação | 169 testes aprovados |
| IA/precificação + Alexa | 437 testes aprovados |
| `npm run typecheck` | Aprovado |
| `npm run test:unit` | 824 testes aprovados em 76 arquivos |
| `npm run lint:functions` | 46 arquivos JS sem erro de sintaxe |
| `npm run build` | Aprovado; avisos de assets públicos não resolvidos em build e bundles grandes |
| `git diff --check` | Aprovado |

Não foram alterados autorização, regras ou caminhos de persistência do backend: não há migração nem suíte de integração obrigatória para esta entrega. Não foi feita chamada ao provedor real nem envio a clientes. Testes de prompt/payload com mocks não comprovam obediência do modelo em produção.

Depois de uma futura publicação autorizada em DEV:

1. Em conta de teste, perguntar validade Alexa: confirmar 5 minutos para código, 15 para rascunho inicial e 24 horas renovadas no modo app, diferenciando encaminhamento por falha de voz sem renovação; conferir orientação neutra sobre invocação; testar os dois modos de confirmação pelo fluxo Alexa.
2. Criar dados sintéticos de pedido em janeiro e pagamento em fevereiro: pedir “caixa de janeiro” e um resumo composto com outra consulta; conferir período, valores associados e aviso de que não apura caixa por recebimento. Incluir cancelado, parcial e período vazio.
3. Preparar rascunho de pedido e carregar o formulário: confirmar que não há pedido salvo até o submit; salvar somente dados sintéticos e verificar o retorno. Testar homônimos antes de carregar qualquer ação.
4. Preparar cobrança de quitado/cancelado e aviso de pedido pendente/produção/concluído: conferir ausência de saldo indevido, retirada ou embalagem inventadas. Pedido inexistente deve solicitar identificação.
5. Simular preço com custos ausentes, zeros, os dois aliases e setup para 7/10 peças; comparar premissas, card e calculadora. Abrir conversas antigas com os dois formatos de breakdown.
6. Em ambiente de teste com envio mockado, exercitar sucesso, `success: false` e timeout: somente sucesso confirmado mostra envio concluído; timeout não repete nem anuncia sucesso. Abrir WhatsApp Web deve apenas preparar texto. Não usar clientes reais.
7. Usar perfil com acesso limitado e catálogo sintético com instruções maliciosas: conferir recusas e precisão. Uma avaliação real do modelo exige dados sintéticos e orçamento previamente limitado; esta entrega não a executa.
