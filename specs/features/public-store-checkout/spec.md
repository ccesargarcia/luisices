# Pedido público da loja

- **ID:** `public-store-checkout`
- **Status:** Implementada e publicada em Beta
- **Responsável:** Luisices
- **Atualizado em:** 2026-12-30
- **Referências:** `docs/FUNCIONALIDADES.md`; `docs/MODELAGEM_AMEACAS_SEGURANCA.md`; `functions/README.md`; `functions/orders/catalog.js`; `functions/orders/index.js`; `functions/common/rateLimiters.js`; `src/app/pages/PublicCatalog.tsx`; `src/app/pages/StoreOrders.tsx`; `src/services/firebaseCatalogOrderService.ts`; `firestore.rules`; `tests/unit/public-checkout-callable.test.ts`; `tests/e2e/store-checkout.spec.ts`.

## Problema e contexto

A vitrine pública permite consultar produtos publicados, montar uma sacola e solicitar uma encomenda. O backend persiste uma entrada em `catalogOrders` após recalcular os valores a partir do catálogo e verificar as configurações da loja. A interface então apresenta um texto de WhatsApp pré-preenchido para o cliente.

Esta spec consolida o fluxo da encomenda e registra a proteção de borda implementada para a rota Vercel Beta. Código local não comprova que DNS, Worker ou secrets tenham sido publicados em determinado ambiente.

## Objetivos

- Registrar o caminho entre vitrine, confirmação da sacola, histórico da loja, contato via WhatsApp e conversão para produção.
- Definir critérios de regressão para preço oficial, disponibilidade, pedido mínimo, limites de abuso, idempotência e autorização.
- Evitar que a interface ou o texto de WhatsApp sejam tratados como fonte de verdade financeira ou confirmação de compra.

## Fora de escopo

- Pagamento online, cobrança, confirmação de venda ou reserva/baixa de estoque.
- Edição/publicação de produtos e personalização completa da loja, salvo as configurações que governam disponibilidade e pedido mínimo.
- Pedido da loja criado por outros canais, como Alexa/MCP, e integrações de frete.
- Migração de documentos e publicação remota manual fora dos workflows versionados.

## Atores e permissões

| Ator | Ações no fluxo | Restrições observadas |
|---|---|---|
| Visitante público | Consultar a projeção pública do catálogo, enviar uma encomenda e abrir uma conversa preparada no WhatsApp. | Não precisa de perfil de usuário Firebase para submeter; não grava `catalogOrders` diretamente no Firestore. O envio do formulário não comprova que a mensagem foi enviada no WhatsApp. |
| Administrador/gestor da loja | Consultar, acompanhar, atualizar e excluir encomendas da loja; converter uma encomenda em pedido de produção. | A leitura e gestão do histórico exigem perfil ativo e papel/permissão autorizados pelas Rules. A conversão também valida autorização no caminho oficial de criação de pedido. |
| Funcionário autorizado | Consultar e gerir pedidos da loja quando a permissão ampla `store` estiver habilitada. | A regra de `catalogOrders` usa a permissão `store`; uma permissão somente de `storeProducts` não concede acesso ao histórico de encomendas. |

## Requisitos funcionais observados

- **RF-1 — Projeção pública:** `getPublicCatalogProducts` devolve uma allowlist de campos necessários à vitrine; não entrega documentos completos de `storeProducts`. Produtos publicados como `active` ou `paused` podem aparecer na projeção; somente `active` é aceito para nova encomenda. Produtos ocultos/inválidos ficam fora do resultado. No host Beta, a leitura Vercel usa `api.beta.luisices.com.br` e exige segredo de origem; o fallback GCP e o contrato da resposta permanecem iguais.
- **RF-2 — Disponibilidade da vitrine:** se `storeSettings/public` não existe ou a loja tem `storePublished === false`, a callable de leitura devolve lista vazia. A configuração pública é legível pelas Rules, portanto esse documento só pode conter campos destinados a leitura pública.
- **RF-3 — Sacola e confirmação:** a página mantém sacola no `localStorage` e observações da encomenda na sessão do navegador. Ao confirmar, registra primeiro a encomenda via `submitPublicCatalogOrder`; somente após sucesso mostra o código oficial e monta/abre um link `wa.me`. Se o popup for bloqueado, oferece o link para abertura manual. Uma encomenda registrada não prova que o visitante enviou a mensagem ou concluiu a compra.
- **RF-4 — Dados recebidos:** a submissão persiste itens verificados, quantidades, personalização aceita, observações, subtotal oficial, subtotal submetido, código, status e indicadores de verificação. O endpoint atual não persiste nome ou telefone do visitante. Dados de contato são preenchidos no fluxo interno quando a equipe converte a encomenda.
- **RF-5 — Preço e item oficiais:** o cliente envia IDs e quantidades; o backend relê `storeProducts`, exige produto existente e ativo e usa nome/preço/imagem oficiais. Preços e nomes enviados pelo cliente não determinam o registro. A quantidade por linha é inteiro entre 1 e 100; a submissão aceita de 1 a 50 linhas distintas. Valores são acumulados em centavos seguros.
- **RF-6 — Pedido mínimo e preço alterado:** o backend exige configuração existente da loja, respeita publicação e flags de desativação de encomendas, valida o mínimo configurado e compara `submittedSubtotal` com o total recalculado. Se o preço mudou desde a exibição, rejeita com conflito e solicita revisão da sacola; não grava uma encomenda com total diferente sem confirmação do cliente.
- **RF-7 — Sanitização:** notas do cliente são limitadas e caracteres de controle são removidos antes de persistir. Personalização textual aceita também é limitada e sanitizada. O backend compõe a imagem a partir do produto oficial, não da URL fornecida pelo cliente.
- **RF-8 — Idempotência:** a interface deriva uma chave da intenção da sacola/observações e guarda a tentativa em `sessionStorage`. No backend, chave válida cria ID determinístico por hash da chave e a gravação usa transação; repetição compatível retorna o registro existente e conteúdo diferente com a mesma chave é recusado. Sem chave válida, é criado ID aleatório, sem a mesma garantia de replay determinístico.
- **RF-9 — Limite de abuso:** antes de consultar/gravar dados da encomenda, a callable consome um limitador de 10 tentativas por 15 minutos, por IP confiável, usando `RateLimiterMemory`. Esse estado é local à instância e não é compartilhado de forma distribuída. No Beta, checkout e consulta pública de produtos também passam pelo limitador Cloudflare de 30 chamadas por minuto por caminho/IP; tracking continua no mesmo gateway. O limite edge é aproximado por localidade, não global estrito.
- **RF-10 — Firestore:** regras negam criação direta em `catalogOrders` para anônimos e usuários autenticados. Leitura, atualização e exclusão do histórico exigem perfil ativo e admin ou permissão da loja. A gravação pública passa pela callable com Admin SDK.
- **RF-11 — Gestão e estados:** a tela interna lista/escuta o histórico, permite atualizar status (`received`, `in_contact`, `converted`, `cancelled`) e excluir o registro. A exclusão é definitiva no fluxo atual. A disponibilidade dos controles depende da autorização da tela e das Rules.
- **RF-12 — Conversão em produção:** pessoa autorizada informa os dados de atendimento necessários (nome, telefone e entrega) e a equipe converte pelo caminho de `createOrder`, associando o `catalogOrderId`. A transação cria pedido/ledger e marca a encomenda como convertida com referência ao pedido. Pedidos legados sem `verifiedByServer` têm preço recalculado contra o catálogo antes da conversão; pedidos verificados usam os valores oficiais persistidos na submissão. Repetir conversão reconhece o vínculo existente em vez de criar outro pedido.
- **RF-13 — Limpeza da sacola:** o visitante pode solicitar a remoção de todos os itens pela gaveta da sacola; a interface pede confirmação e, ao confirmar, remove itens persistidos no navegador, observações da encomenda e a chave de idempotência do checkout da sessão. O botão não aparece quando a sacola está vazia.
- **RF-14 — Ações nos cards:** os cards da vitrine não oferecem compartilhamento direto pelo WhatsApp; a prévia do produto mantém suas ações de compartilhamento e cópia de link, e o checkout mantém o envio do pedido pelo WhatsApp.
- **RF-15 — Voltar nativo nas camadas da sacola:** enquanto a gaveta estiver aberta, Voltar fecha somente a camada superior. Isso inclui a confirmação de limpeza e o modal de sucesso do pedido; a gaveta subjacente permanece aberta até o próximo Voltar. Itens, quantidades e observações permanecem ao fechar a gaveta. Limpeza exige confirmação explícita. Durante o envio, Voltar não descarta a operação em andamento.
- **RF-16 — Controles do carrossel responsivos:** em telas estreitas, setas não cobrem a arte; indicadores ficam em uma faixa abaixo da imagem, com alvos de pelo menos 44 px, e a navegação por toque/deslize continua disponível apenas na mídia do banner. Arrastar a faixa de indicadores rola os indicadores sem trocar o banner ativo. Quando muitos indicadores não couberem, a rolagem horizontal fica contida na faixa, sem ampliar a página. Em telas maiores, setas aparecem ao passar o ponteiro ou ao focar controles por teclado; indicadores seguem fora da arte. Carrossel com uma imagem ou controles desativados não mostra navegação.

## Critérios de aceitação do baseline

- **CA-1 (RF-1, RF-2):** leitura pública não expõe campos internos do produto; loja ausente ou não publicada não apresenta produtos; produto `paused` pode ser exibido, mas não pode ser submetido.
- **CA-2 (RF-3, RF-4):** submissão bem-sucedida mostra o código retornado pelo servidor e apresenta o link WhatsApp; bloqueio do popup não perde a confirmação. Registro não é descrito como mensagem enviada nem como venda paga.
- **CA-3 (RF-5):** adulterar preço/nome/imagem enviados pelo cliente não altera o preço ou metadados oficiais persistidos; produto inativo/inexistente, quantidade inválida ou limites de carrinho excedidos são recusados sem documento criado.
- **CA-4 (RF-6):** loja desabilitada, configuração ausente/inválida, subtotal abaixo do mínimo ou total desatualizado impedem persistência; preço desatualizado exige revisão antes de nova confirmação.
- **CA-5 (RF-7):** caracteres de controle e strings excessivas não chegam sem sanitização ao registro; imagem persistida vem do produto oficial.
- **CA-6 (RF-8):** retry com mesma chave e payload confirmado devolve o mesmo ID/código sem duplicar; mesma chave com conteúdo diferente falha; uma nova intenção de compra gera chave diferente.
- **CA-7 (RF-9):** o checkout mantém o limite backend existente e, quando roteado pela Vercel Beta, também passa pelo Worker em `api.beta`, limitado a 30 chamadas/minuto por caminho/IP. O Worker exige segredo de origem e o handler Vercel rejeita chamadas sem ele. O limite Cloudflare é aproximado por localidade, não global estrito; a proteção remota só é considerada ativa após confirmação do workflow.
- **CA-8 (RF-10):** escrita direta em `catalogOrders` é negada a anônimos e autenticados; operador sem perfil ativo/permissão da loja não pode consultar ou gerir o histórico.
- **CA-9 (RF-11, RF-12):** status e exclusão só mudam pelo operador autorizado; conversão cria no máximo um pedido interno vinculado e persiste o vínculo de conversão. Dados legados sem verificação server-side são revalidados antes de virarem pedido de produção.
- **CA-10 (RF-4, RF-12):** dados de contato inseridos durante a conversão passam a compor o pedido interno, mas a submissão pública inicial não afirma armazenar o nome ou telefone do visitante.
- **CA-11 (RF-1, RF-9):** no host Beta, a leitura pública do catálogo passa pelo Worker `functions-beta`, mantém o mesmo payload e fallback GCP e retorna os dados sem cache. A Vercel recusa chamada direta sem `x-beta-edge-secret`; a rota do Worker permite apenas GET/HEAD, aplica limite por caminho/IP e não encaminha a rota para outras origens/hosts.
- **CA-12 (interface mobile):** quando a barra fixa da sacola estiver visível, o atalho flutuante do WhatsApp fica acima dela em telas estreitas; sem a barra, e em telas `sm` ou maiores, mantém o posicionamento habitual. Ambos continuam acessíveis.
- **CA-13 (RF-13, RF-14):** limpar a sacola exige confirmação; ao confirmar, a lista fica vazia, as observações e a chave de idempotência anterior são apagadas e a persistência local é atualizada. Cancelar preserva os dados. Os cards não mostram o botão de compartilhar no WhatsApp, e as demais ações da prévia e do checkout continuam disponíveis.
- **CA-14 (RF-15):** com sacola aberta em `/loja`, `/catalogo` ou rota raiz da loja, Voltar fecha a gaveta sem navegar para fora nem perder itens/observações. Com confirmação de limpeza ou sucesso do pedido sobre a gaveta, o primeiro Voltar fecha apenas essa camada superior e o segundo fecha a gaveta. Durante envio, Back mantém a camada até a operação terminar.
- **CA-15 (RF-16):** até 767 px, nenhuma seta cobre a arte; indicadores operam com toque e deslizar na mídia troca o banner, mas deslizar na faixa de indicadores não o troca. Em 320 px, oito alvos continuam com pelo menos 44 px, podem ser rolados até o último e não causam overflow horizontal no documento. Em 768 px ou mais, setas não capturam toque enquanto estão visualmente ocultas. Em desktop, hover e foco por teclado revelam setas. Uma imagem e `showControls=false` não expõem controles; ativar um banner com link continua abrindo seu destino.

## Requisitos não funcionais e integridade

- **Confiança:** o navegador não é fonte de verdade para preço, disponibilidade, subtotal final, dados de produto ou autorização de gravação.
- **Privacidade:** minimizar dados do visitante persistidos; notas e personalização são entrada não confiável e devem permanecer sanitizadas nos registros e mensagens.
- **Disponibilidade:** chamadas usam o caminho configurado do Firebase/Cloudflare conforme o cliente. Código local e CORS não provam configuração de gateway, `ORIGIN_SECRET`, WAF ou deployment.
- **Abuso/custo:** manter limites de tamanho/quantidade e medir o risco residual de `RateLimiterMemory` por instância. Se a arquitetura de proteção mudar, especificar controles distribuídos/edge e validar ambientes antes de anunciar cobertura.
- **Integridade:** o registro público e a conversão interna são operações distintas. A conversão não pode alterar a verdade financeira do pedido interno nem duplicar ledger/estatísticas.

## Erros e casos-limite

- Configuração pública inexistente ou com pedido desabilitado; mínimo inválido.
- Produto apagado, oculto, pausado, com preço inválido ou alterado após o carrinho ser exibido.
- Quantidade fracionária/zero/negativa/acima do máximo, ID inválido, sacola vazia ou acima de 50 linhas.
- Subtotal enviado em formato inválido ou divergente do total recalculado.
- Chave inválida, repetida com payload distinto, replay após falha de rede ou sessionStorage indisponível.
- Limitador excedido, IP não confiável, timeout, falha ao gravar e popup de WhatsApp bloqueado.
- Operador sem permissão, pedido já convertido, produto legado removido ou divergência de preço em documento antigo.
- Exclusão definitiva de um pedido da loja e risco de perder a trilha de atendimento antes da conversão.

## Dados e contratos afetados

- Leitura pública: callable `getPublicCatalogProducts`; escrita pública: callable `submitPublicCatalogOrder`.
- Firestore: `storeSettings/public`, `storeProducts/{productId}`, `catalogOrders/{orderId}`. Conversão cria `orders/{orderId}`, `salesLedger/{orderId}` e atualiza cliente/contador conforme o contrato de pedidos internos.
- Resposta de confirmação: `orderId`, `orderCode`, `subtotal`, `totalItems`, `verifiedByServer`, `isIdempotentReplay`.
- Estado de atendimento: `received | in_contact | converted | cancelled`.
- Mensagem WhatsApp é um link profundo gerado no navegador; seu envio depende de ação do usuário no serviço externo.

## Decisões e dúvidas

- **Confirmado:** checkout cria `catalogOrders` antes de abrir WhatsApp e não coleta/persiste nome/telefone nesse endpoint.
- **Confirmado:** `RateLimiterMemory` está configurado para 10 tentativas/15 minutos/IP no código, mas o estado não é distribuído.
- **Confirmado:** o skill Cloudflare e os documentos consultados identificam proteção edge para tracking; isso não comprova uma regra WAF para o checkout.
- **Confirmado:** cliente e telefone são fornecidos pela equipe ao converter para o pedido interno.
- **Em aberto:** política de retenção e prazo de exclusão dos registros não está estabelecida nesta spec.
- **Isolamento de deploy:** `api.beta.luisices.com.br` é associado ao Worker dedicado `functions-beta`. O workflow Beta publica esse Worker e atualiza somente a associação do Custom Domain `api.beta`, preservando o vínculo independente de `api.dev` com `functions-dev`. O gateway encaminha quatro rotas públicas/selecionadas, incluindo a leitura pública do catálogo; as respectivas Vercel Functions exigem `BETA_VERCEL_ORIGIN_SECRET`, inclusive a leitura de catálogo, para impedir bypass direto da borda. A mudança preserva o payload/fallback da leitura e não altera os contratos do Copiloto (Gemini) ou MCP/ChatGPT. Worker e Vercel foram publicados; a leitura via `api.beta` respondeu 200 e o acesso direto pela Vercel respondeu 403. O workflow de Dev não publicou o Worker de `api.dev` nem Cloud Functions.
- **Em aberto:** a composição integral do documento público `storeSettings/public` deve continuar restrita a configurações que podem ser lidas anonimamente; alterações nesse schema requerem revisão de privacidade.

## Validação

- Revisão documental e das fontes de código listadas acima.
- `npm run typecheck`, testes dedicados `tests/unit/api-beta-worker.test.ts` e `git diff --check`.
- Para a limpeza da sacola e remoção do compartilhamento nos cards: validar confirmação/cancelamento, persistência e fluxo do checkout em viewport mobile; Copiloto (Gemini) e MCP/ChatGPT não têm impacto porque endpoints, dados e contratos permanecem inalterados.
- Para Voltar nativo e o carrossel: a suíte Playwright de viewport verifica camadas/histórico, preservação de itens e notas, confirmação de limpeza, viewport estreita/paisagem/tablet/desktop, foco, hover, indicadores, gesto de toque e estados sem controles. Copiloto (Gemini) e MCP/ChatGPT não têm impacto: a mudança é local à navegação e apresentação da vitrine, sem API, dados ou contrato de integração.
- Para mudanças futuras do checkout: `tests/unit/public-checkout-callable.test.ts`, `tests/unit/security-hardening.test.ts`, `tests/unit/security-attack-simulations.test.ts`, `tests/e2e/store-checkout.spec.ts` e validação no emulador/ambiente compatível conforme o domínio alterado.
- Validação local após os achados P2 do Codex: Playwright `test:catalog-preview` passou **21/21**, incluindo Back/X do modal de sucesso, conclusão com limpeza sem sentinel fantasma e rolagem dos indicadores sem alterar o banner; `tests/unit/modal-history.test.ts` passou **2/2**; `npx vite build` e `git diff --check` passaram. `npm run typecheck` reporta 10 erros em `OrderDetailsDialog`, `EmailComposerModal`, `ui/calendar`, `ChatArea` e `ChatInput`; os mesmos aparecem no `develop` limpo e nenhum está nos arquivos alterados. A suíte unitária completa não foi rerodada depois destes ajustes; sua execução anterior teve 335 arquivos aprovados e 8 falhos (4.452 testes aprovados, 10 falhos, 1 ignorado e 1 erro não tratado). A revisão independente integral dos achados P2 está em andamento; nada foi publicado.

## Evidências de conclusão

- Revisados `docs/VERCEL_BETA_ROUTING.md`, `docs/MODELAGEM_AMEACAS_SEGURANCA.md`, `docs/FUNCIONALIDADES.md` e workflows; impacto Copiloto/MCP: nenhum, pois os endpoints e contratos dessas integrações não mudam.
- Worker `functions-beta` atualizado no workflow `43975604342`; Vercel e cliente publicados no workflow `43976983202`.
- Verificação remota: `GET https://api.beta.luisices.com.br/api/public-catalog-products` retornou 200 com `server: cloudflare`, `cf-ray` e `x-vercel-id`; a chamada equivalente em `https://beta.luisices.com.br/api/public-catalog-products` retornou 403 com `server: Vercel`.
- O workflow Firebase Dev registrou `Deploy Cloudflare Workers (Dev)` e `Deploy Firebase Functions (Dev)` como skipped; somente o frontend de `dev.luisices.com.br` foi publicado. Nenhuma rota/Worker ou Function de `api.dev` foi alterada por esta migração.
