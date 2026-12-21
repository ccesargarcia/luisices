# Funcionalidades e jornadas do Luisices

Pedidos revisados em **25/10/2026**, com base no código da branch `develop`. Este guia descreve o código atual. Disponibilidade depende de permissões, configuração das integrações e publicação no ambiente.

## Mapa do produto

| Módulo | Rota principal | Função |
|---|---|---|
| Dashboard/pedidos | `/dashboard` | Operação, indicadores, pedidos e etapas de produção |
| Arquivados | `/pedidos-arquivados` | Consulta de pedidos arquivados |
| Agenda | `/agenda` | Entregas e planejamento semanal |
| Clientes | `/clientes` | Cadastro, relacionamento, histórico e galeria por cliente |
| Produtos | `/produtos` | Catálogo interno de produtos |
| Orçamentos | `/orcamentos` | Propostas, itens, descontos, status e conversão |
| Precificação | `/precificacao` | Insumos, compras, receitas, mão de obra e preço sugerido |
| Galeria | `/galeria` | Portfólio, imagens, organização e enriquecimento por IA |
| Permutas | `/permutas` | Parcerias, conta-corrente por parceiro, contrapartidas e compensação |
| Relatórios | `/relatorios` | Indicadores e exportações |
| Loja pública | `/loja`, `/catalogo` | Vitrine e envio de encomendas |
| Produtos da loja | `/produtos-lojinha` | Catálogo publicado e ações em lote |
| Pedidos da loja | `/pedidos-lojinha` | Recebimento e conversão para a operação |
| Personalização da loja | `/personalizar-lojinha` | Apresentação e configurações comerciais |
| WhatsApp | `/whatsapp` | Conversas, mensagens e atendimento |
| E-mails | `/emails` | Composição, recebimento e histórico |
| Usuários | `/usuarios` | Contas, permissões, presença e sessões |
| Configurações/ajuda | `/configuracoes`, `/ajuda` | Preferências, integrações e instruções de uso |

Fonte das rotas e aliases: [routes.tsx](../src/app/routes.tsx). A disponibilidade de um endereço não concede acesso aos dados.

Na vitrine, cada produto ativo pode ter o link copiado ou compartilhado pelo WhatsApp na prévia; os cards não exibem mais o botão de compartilhamento. Dev e Beta preservam o host do ambiente atual no link compartilhado. Em Produção, ele usa `https://luisices.com.br/loja`; o canonical SEO permanece nesse domínio em todos os ambientes. O compartilhamento abre o WhatsApp com nome e link do produto; o botão de consulta continua direcionando a mensagem ao WhatsApp comercial da loja. A sacola permite limpar todos os itens após confirmação, removendo também as observações e a chave da tentativa de checkout salvas na sessão.

## Os módulos fazem sentido juntos?

Sim. Existem três fluxos complementares:

1. **Venda:** cliente → orçamento ou encomenda da loja → pedido → pagamento → relatório.
2. **Produção:** produto/receita e insumos → preço → pedido → etapas de trabalho → entrega → portfólio.
3. **Relacionamento:** histórico do cliente → e-mail/WhatsApp → nova encomenda.

A separação entre `products` (catálogo interno), `storeProducts` (vitrine), `supplies` (insumos) e `pricingRecipes` (composição/cálculo) tem propósito. Unificá-los apenas por semelhança de nome misturaria custos, publicação e operação. A melhoria recomendada é explicitar esses nomes na ajuda e nos formulários.

## Pedidos, produção e agenda

Pedidos reúnem cliente, produto, quantidade, preço, pagamentos, entrega e status. O workflow inclui Design, Aprovação, Impressão, Corte, Montagem, Qualidade e Embalagem. Há atribuição de pedidos a colaboradores, filtros de equipe e consulta de arquivados. Pedidos marcados como **Concluído** indicam produção/arte pronta, mas não implicam pagamento quitado: cards concluídos e não pagos exibem um aviso visual (`warning`), e o arquivamento (individual, em lote ou automático) só é permitido quando o pedido está simultaneamente **concluído e pago** (`payment.status === 'paid'`), condição validada pela UI, pelo `updateComplexOrder` e pelas Rules para gravações diretas. A Function também desarquiva quando o estado final deixa de cumprir essas condições.

Em **Configurações > Operação & Prazos > Template de Mensagens do WhatsApp**, o usuário pode editar o texto completo aberto pelo botão de WhatsApp no pedido, escolher a ação padrão do botão WhatsApp nos pedidos (`whatsappOrderAction`: abrir a **Mensagem do WhatsApp** em texto ou abrir a **Arte da Nota Ilustrada**) e cadastrar a **Chave Pix** (`pixKey`) usada na mensagem breve da Nota Ilustrada. Pedidos de permuta (`isExchange`) continuam usando a mensagem de texto mesmo quando a ação padrão é a Nota Ilustrada. O modelo de texto aceita os campos `{empresa}`, `{nome}`, `{produto}`, `{quantidade}`, `{valor}`, `{entrega}`, `{status}`, `{pagamento}`, `{producao}` e `{observacoes}`; os três últimos podem ficar vazios quando não houver esses dados. Saudação e assinatura configuradas continuam sendo usadas no fluxo de orçamentos em texto. Fontes: [configurações](../src/app/components/settings/WhatsAppTemplateSection.tsx), [geração da mensagem](../src/app/utils/whatsapp.ts), [nota ilustrada](../src/app/utils/quoteIllustratedNote.ts).

O modal de **Detalhes do Pedido** traz a seção **Avisos de WhatsApp** para pedidos da equipe (manuais e demais origens, como web, MCP e Alexa); pedidos vindos da lojinha/catálogo público **não** exibem a seção. O gate é **fail-closed** (somente leitura, sem backfill): a seção só aparece quando o estado da carga do vínculo reverso no `OrdersContext` é `ready` **e** nenhum sinal de lojinha está presente. O vínculo reverso (ids de `catalogOrders.convertedOrderId`, status `converted`) é carregado uma única vez e cacheado pelo `OrdersContext` — nunca por abertura de modal — de forma **paginada até esgotar os resultados**, de modo que `ready` significa conjunto **completo** mesmo em tenants grandes; o estado da carga é explícito (`loading`, `denied`, `ready` ou `error`): enquanto carrega, quando a leitura da lojinha é negada por permissão ou quando qualquer página da carga falha, a seção fica **oculta** (sem spinner nem placeholder, e sem afetar o restante do modal) — nunca existe `ready` com conjunto parcial. **Trade-off aceito pelo dono do produto (2026-12-21):** quem não tem permissão de leitura da lojinha não vê a seção de avisos **nem em pedidos manuais**. Com o conjunto em `ready`, o gate esconde a seção quando **qualquer** sinal confiável de origem lojinha está presente: `source` persistido igual a `store` (comparação normalizada, sem distinção de caixa/espaços); a presença de `catalogOrderId` no pedido; o marcador estruturado `[Origem: Lojinha Online` nas observações (`notes`) — gravado pelos dois escritores de conversão, o do painel (`firebaseCatalogOrderService`) e o do MCP/AI (`catalogTools`) — ou o marcador equivalente `Pedido criado a partir da Lojinha (` em `payment.notes` (só o escritor do painel o grava; o do MCP/AI grava `payment.notes` nulo); ou o vínculo reverso, isto é, o id do pedido constar no conjunto completo. Pedidos da lojinha convertidos antigamente (legado) não têm nem `source` nem `catalogOrderId` gravados — quem os cobre são o marcador nas observações e o vínculo reverso (este último cobre inclusive o legado cujas observações foram editadas pela equipe após a conversão, apagando o marcador). Limite conhecido do desenho: um pedido da lojinha com o marcador apagado **e** cujo id não conste no conjunto completo é indistinguível de um pedido manual e exibe a seção; é por isso que a exibição exige o conjunto completo em estado `ready`. A palavra “lojinha” solta nas observações, sem o marcador estruturado, não esconde a seção (pedido manual que menciona a lojinha casualmente continua exibindo os avisos). Desde esta correção, a conversão grava a origem de ponta a ponta: o `createOrder` persiste `source: 'store'` e `catalogOrderId` derivados do vínculo validado na transação (nunca do `source` enviado pelo cliente), e a conversão via MCP/AI faz o mesmo. A seção tem três avisos fixos com arte oficial — **Pedido pronto**, **Lembrete de retirada** e **Pagamento recebido** — e um aviso **Personalizado** (texto livre, com escolha de uma das três artes ou nenhuma). Os textos padrão dos avisos fixos são editáveis na mesma tela de templates (`whatsappNoticeReadyTemplate`, `whatsappNoticePickupTemplate`, `whatsappNoticePaymentTemplate`), aceitam `{nome}`, `{produto}`, `{valor}` e `{data de entrega}` interpolados do pedido e podem ser ajustados na hora do envio; um template salvo vazio ou só com espaços significa intencionalmente "usar o texto padrão". O envio usa um helper próprio de compartilhamento (`whatsappShare.ts`; a Nota Ilustrada mantém o mecanismo dela, sem relação com este helper): compartilhamento nativo com arquivo + texto quando disponível; no desktop, baixa a arte, tenta copiá-la para a área de transferência e abre o WhatsApp com o texto pré-preenchido; se a arte não carregar, envia somente o texto; sem arte, abre só o texto. O envio é bloqueado quando o cliente não tem telefone válido, e a seção mostra aviso na tela tanto para telefone ausente quanto para telefone cadastrado inválido. Fontes: [seção no modal](../src/app/components/orders/OrderWhatsAppNoticesSection.tsx), [avisos](../src/app/utils/whatsappNotices.ts), [compartilhamento](../src/app/utils/whatsappShare.ts). Esta funcionalidade não altera as ferramentas do Copiloto; no MCP, a única mudança é a conversão de pedidos da lojinha passar a gravar `source`/`catalogOrderId` no pedido criado, sem mudar contratos, escopos ou retornos das ferramentas.

Pedidos estruturados aceitam de 1 a 10 produtos e mantêm seus preços individuais em reais. Cada item também pode ser marcado como **brinde** (`isGift`), travando o valor unitário em `R$ 0,00` e exibindo-o como `Brinde` na nota em PDF, na Nota Ilustrada, nos detalhes do pedido e nas mensagens de WhatsApp, sem somar ao total financeiro. Em pedidos normais (não permuta), ao incluir um brinde é obrigatório haver pelo menos um item cobrado; o backend (`assertComplexOrderItems`) rejeita pedidos 100% brinde fora de permuta e bloqueia brindes com preço positivo. Nos modais de **Novo Pedido** (`NewOrderDialog`) e **Detalhes do Pedido** (`OrderDetailsDialog`, inclusive no modo de edição via `OrderEditForm`), é possível visualizar e exportar a **Nota Ilustrada** (PNG, PDF e envio via WhatsApp com mensagem breve e chave Pix; em pagamento parcial a arte/PDF mostram Total/Já pago/Em aberto com destaque no saldo e a mensagem cobra o restante, pedido pago aparece quitado sem nova cobrança, e no WhatsApp Web a nota e a mensagem são copiadas juntas para colar como imagem com legenda em uma mensagem só), preservando preços autoritativos quando não há alteração financeira e agrupando totais legados indivisíveis pela quantidade sem erro de arredondamento; pedidos de permuta (`isExchange`) não exibem a Nota Ilustrada. No fluxo de IA, o Copiloto (Gemini) não teve alteração de ferramentas e o widget MCP de edição (`orderEditWidget.js`) preserva `isGift` sem perder o marcador ao editar outros campos. Criação e alterações financeiras são validadas no backend. Se a resposta de salvamento se perder, o modal conserva a tentativa e oferece confirmação antes de permitir outra operação. A calculadora, o orçamento rápido e a duplicação também preservam os dados da tentativa. A retomada cobre a mesma sessão do navegador; em outro dispositivo ou após limpar a sessão, consulte os pedidos antes de recriar. Detalhes e limites estão no [guia de recuperação](IDEMPOTENCIA_PEDIDOS.md).

A importação de pedidos por `.xlsx`, `.xls` ou `.csv` permite revisar e editar cada linha antes de gravar. É possível alterar cliente e contatos, produto, quantidade, valores, entrega, status, pagamento, etiquetas e observações. Os pedidos válidos começam selecionados; o usuário pode marcar ou desmarcar linhas, selecionar as linhas visíveis no filtro ou limpar toda a seleção. Trocar o filtro não altera os pedidos escolhidos.

O botão de importar mostra a quantidade selecionada e fica bloqueado enquanto houver edição aberta, nenhuma linha selecionada ou uma linha selecionada com erro. As edições são revalidadas ao salvar, recalculando o saldo do pagamento. A opção de cadastro automático de clientes atua somente sobre os pedidos efetivamente importados. Editar a prévia não altera o arquivo original nem grava dados no sistema; a gravação começa ao confirmar a importação. No celular a prévia usa cartões; no desktop, tabela com rolagem horizontal.

A leitura aceita arquivos de até 10 MB, com até 1.000 pedidos e 64 colunas. Quantidade, valores, datas e dados do cliente são revalidados antes de gravar; a criação passa por `createOrder`, que repete autorização e validação no servidor. As regras bloqueiam a criação direta. A restauração de tentativas do modal não constitui retomada automática de uma importação inteira: confira o resultado por linha antes de reimportar.

Fontes da importação: [modal](../src/app/components/orders/ImportOrdersDialog.tsx), [edição](../src/app/components/orders/ImportOrderRowEditor.tsx), [revisão e seleção](../src/app/utils/importOrdersReview.ts), [parsing e gravação](../src/app/utils/importOrdersExcel.ts).

A agenda organiza entregas. Não existe no Copiloto uma ferramenta dedicada para capacidade produtiva, dependências entre etapas ou alteração de responsável.

Na agenda semanal, o filtro de tags e o filtro de **Permutas** combinam com o filtro de status; o seletor de tags permanece visível mesmo quando a semana não tem tags (nesse caso fica desativado e informa isso). Os cartões mostram as tags cadastradas no pedido e exibem o botão de atalho para envio de mensagem no WhatsApp sempre que o pedido possuir telefone cadastrado. A visualização permite alternar entre semana inteira, apenas um dia e **Próximos** (14 ou 30 dias a partir de hoje, agrupando somente dias com entrega em *Esta semana*, *Próxima semana* e *Mais adiante*), além de exibir um chip clicável no topo com a contagem de entregas da próxima semana. Em telas abaixo de 1280 px (`xl`), o quadro semanal usa cartões com largura legível e navegação horizontal por toque ou arraste; a partir de 1280 px, organiza os sete dias em grade ocupando toda a largura da tela. A agenda também oferece o botão **Nova janela** (`/agenda/janela`, sem menu lateral, preservando `view` e `horizon`) e o controle **Ocultar valores**, que mascara valores monetários (`R$ •••••`) nos cartões da agenda e nos cartões/tabela de pedidos com sincronização entre abas e janelas. Copiloto (Gemini) e MCP/ChatGPT não sofrem alteração de ferramentas por esta visualização.

O tema Pink Luisices (`rose-atelier`) está disponível como opção clara nas preferências visuais. Seus tokens ficam isolados do tema Warm Paper e dos demais temas; a vitrine pública restaura corretamente a preferência Pink ao retornar ao painel.

O autoarquivamento atual é acionado pela interface do dashboard conforme dados carregados e preferências. Não deve ser apresentado como agendamento autônomo garantido no servidor quando ninguém abre o sistema.

Fontes: [Dashboard](../src/app/pages/Dashboard.tsx), [serviço de pedidos](../src/services/firebaseOrderService.ts), [agenda](../src/app/pages/WeeklyCalendar.tsx).

## Frete e etiquetas SuperFrete

No ambiente de desenvolvimento, administradores e usuários com permissão explícita podem cotar fretes e emitir etiquetas para pedidos permitidos. O recurso usa credencial Sandbox e permanece restrito a `luisices-dev`/emulador. A emissão só é habilitada depois que uma opção de frete com preço positivo for cotada e selecionada para o CEP e as dimensões atuais do pacote; alterar esses dados invalida a cotação anterior até o novo cálculo. A etiqueta só é apresentada como liberada quando a SuperFrete confirma um status de pagamento concluído ou fornece link para impressão. Respostas que indicam falta de saldo ficam em `pending_payment`; respostas sem confirmação clara ficam em `payment_unconfirmed`. Em ambos os casos, a interface bloqueia nova emissão para evitar cobrança duplicada e orienta a conferência no app/painel SuperFrete. Pagamentos externos ainda precisam ser reconciliados no Luisices, pois essa sincronização não é automática. A SuperFrete diferencia “Aguardando pagamento” de “Processando” (pagamento confirmado), conforme [sua central de ajuda](https://ajuda.superfrete.com/artigo/o-que-significam-os-status-das-etiquetas-geradas-via-integracao-na-superfrete/). CPF e CNPJ são validados no formulário e no servidor; CNPJs numéricos antigos e alfanuméricos novos são aceitos com verificação dos dígitos verificadores. O CNPJ alfanumérico tem 14 posições, com dois dígitos verificadores numéricos. Copiloto (Gemini) e MCP/ChatGPT não usam essa interface nem têm alteração de contrato por esta validação.

Em Configurações > Informações do Negócio, o endereço de origem inclui bairro. Ao informar um CEP brasileiro, a consulta ViaCEP preenche rua, bairro, cidade e UF quando esses dados são retornados; todos os campos continuam editáveis. A emissão SuperFrete usa o bairro salvo como endereço de origem.

Fontes: [informações do negócio](../src/app/components/settings/BusinessInfoSection.tsx), [configurações SuperFrete](../src/app/components/settings/SuperfreteSettingsSection.tsx), [emissão de etiqueta](../src/app/components/shipping/SuperfreteGenerateLabelDialog.tsx), [validação compartilhada do frontend](../src/app/utils/documentFormat.ts), [validação backend](../functions/orders/superfrete.js).

## Clientes e histórico

Cadastro com contatos, classificação, endereço e aniversário. A interface oferece consulta de endereço por CEP e preenchimento manual.

Os indicadores históricos do cliente usam `salesLedger`, associados por identificador do cliente e proprietário. Pedidos removidos sem pagamento são marcados como anulados financeiramente e deixam de compor ticket médio e métricas comerciais; o registro permanece no ledger para auditoria. Vendas pagas ou concluídas removidas da operação continuam no histórico. A lista de pedidos operacionais pode ter cobertura diferente. A galeria no histórico usa páginas de até 30 documentos, com carregamento incremental.

Excluir/alterar um cadastro não deve ser interpretado como remoção automática do histórico contábil.

## Orçamentos, produtos e precificação

Orçamentos têm itens, descontos, status, filtro por cliente cadastrado na listagem, exportação (PDF simples e Nota de Orçamento Ilustrada dinâmica em PNG + PDF no detalhe do orçamento, com envio direto via WhatsApp acompanhado de mensagem breve e chave Pix configurada) e conversão em pedido (que também anexa automaticamente a Nota Ilustrada ao pedido aprovado de forma não-bloqueante). Produtos internos e itens da loja são cadastros distintos. A precificação trabalha com insumos, compras, receitas, perdas, mão de obra, setup, despesas e margem.

A estimativa do Copiloto reutiliza o motor de regras com setup rateado pela quantidade. O texto e o card identificam argumentos recebidos, configurações cadastradas e padrões assumidos; um argumento da ferramenta não comprova que foi informado pelo usuário. Zeros explícitos são preservados e argumentos inválidos são recusados. Os detalhes distinguem materiais, personalização, perdas, montagem e setup sem duplicar despesas fixas. Históricos antigos continuam visíveis com adaptação explícita. Não equivale a preço aprovado nem orçamento salvo; o atendente precisa revisar as premissas.

Fontes: [Quotes](../src/app/pages/Quotes.tsx), [Pricing](../src/app/pages/Pricing.tsx), [serviço de precificação](../src/services/firebasePricingService.ts).
O MCP/ChatGPT também oferece CRUD de produtos internos, gestão da vitrine e consulta/conversão de pedidos da loja com permissões e transações descritas em [Integração MCP](INTEGRACAO_CHATGPT_MCP.md).

## Loja pública

Vitrine com produtos, imagens, opções comerciais, personalização e envio de encomendas. O catálogo público recebe campos liberados pelo backend; produtos ocultos e metadados internos não são expostos. O envio passa por `submitPublicCatalogOrder`, que revalida disponibilidade, preço e pedido mínimo; a tela de gestão (`/pedidos-lojinha`) e a personalização (`/personalizar-lojinha`) exigem a permissão `store` (alinhada às `firestore.rules` de `catalogOrders`), enquanto `/produtos-lojinha` aceita `storeProducts.view` ou `store`.

O enriquecimento visual por IA sugere textos e campos do produto. Prazo, preço, disponibilidade e selos comerciais precisam de conferência humana; uma fotografia não comprova estoque, prazo de fabricação ou popularidade.

Fontes: [PublicCatalog](../src/app/pages/PublicCatalog.tsx), [StoreProducts](../src/app/pages/StoreProducts.tsx), [StoreOrders](../src/app/pages/StoreOrders.tsx), [backend](../functions/orders/index.js).

## Atendimento

**E-mail:** envio e recebimento via Resend, anexos e acompanhamento de consumo. O backend aceita administradores ou contas com a permissão de envio correspondente. O formulário mantém chave de idempotência em repetições da mesma tentativa. Clicar em uma mensagem abre um modal de leitura dentro da Central, mantendo a caixa de entrada no contexto. Corpos recebidos grandes são mantidos em objetos privados do Firebase Storage e carregados ao abrir a mensagem; a busca usa uma prévia limitada. Após a leitura completa, o corpo pode ser reutilizado em cache local criptografado no IndexedDB do navegador, limitado a 8 mensagens, 25 MiB e 7 dias, vinculado à conta autenticada. O cache não sincroniza entre dispositivos e é limpo ao sair ou trocar de conta; falha de cache mantém a leitura pelo Storage. Na leitura, texto/prévia aparece antes do HTML e falhas do Storage têm timeout e código diagnóstico para evitar espera indefinida. Mensagens cujo corpo ultrapasse 15 MiB mantêm metadados e anexos, com aviso de que o conteúdo não foi armazenado. O encaminhamento entre projetos autentica a assinatura interna e só confirma ao Resend depois da aceitação pelo ambiente de destino.

**Armazenamento local e sessão:** todo dado da aplicação salvo em IndexedDB precisa ser criptografado antes da gravação. Firestore mantém cache apenas em memória; o Auth usa `browserLocalPersistence` em localStorage, que compartilha login entre abas e persiste após fechar o navegador. Em **Configurações > Avançado**, cada conta escolhe encerramento após 15, 30 (padrão) ou 60 minutos sem atividade, ou **Desativado — sem limite**. A atividade em qualquer aba renova o prazo compartilhado; ao reabrir o app, a inatividade anterior também é verificada. O modo sem limite desativa somente o logout automático por inatividade; logout manual, revogação e controles de conta continuam valendo. A preferência é por conta, não uma política administrativa para toda a organização. A persistência do Auth em localStorage não é cifrada pela aplicação e não usa IndexedDB; o cache de corpos de e-mail é cifrado com AES-GCM. O conteúdo Firestore deixa de ficar disponível offline após reload. A limpeza do cache Firestore legado pode não concluir se uma aba antiga mantiver o banco aberto.

**WhatsApp:** rascunho e envio são operações distintas. A central consulta mensagens e permite ações conforme autorização. O Copiloto prepara um rascunho; o usuário revisa e confirma o envio. A interface mostra sucesso somente após retorno `success === true` do backend; um resultado incerto não gera repetição automática e orienta conferir o Atendimento. Abrir WhatsApp Web apenas carrega o texto. Homônimos/pedidos não localizados exigem identificação; cobrança e status usam somente fatos comprovados, sem presumir embalagem por pedido concluído.

O acesso às conversas depende das permissões e da configuração do módulo de atendimento.

## Relatórios e conceitos financeiros

| Conceito | Interpretação |
|---|---|
| Volume emitido | Valor dos pedidos válidos no conjunto consultado |
| Faturamento concluído | Valor dos pedidos concluídos no conjunto consultado |
| Valor recebido associado aos pedidos | Soma dos pagamentos registrados nesses pedidos |
| Saldo pendente | Valor ainda devido conforme os registros consultados |
| Caixa por data de pagamento | Exige selecionar eventos de pagamento pela data de recebimento; não é sinônimo dos itens acima |

O financeiro do Copiloto filtra pedidos por `createdAt` (ou todo o histórico sem filtro). Pedidos sem criação válida ficam fora de intervalos, sem usar entrega ou data atual como substituto. “Pagamentos registrados nos pedidos selecionados” refere-se aos pagamentos acumulados desses pedidos; não comprova entradas de caixa ocorridas no período solicitado. Ele consulta `orders`, enquanto o histórico de clientes utiliza o ledger. Não prometer igualdade entre bases sem reconciliação.

Relatórios permitem exportações; o Copiloto não tem ferramenta para gerar/anexar esses arquivos.

## Administração, sessões e presença

Há papéis `admin`, `funcionario` e `user`, permissões por módulo e verificações no backend/regras. Convites, recuperação de acesso e mudanças administrativas têm fluxos próprios. Novos perfis não administradores (criados manualmente ou via convite) nascem sem acesso à **Lojinha Online** (`store`, `storeProducts`), ao **Atendimento** (`whatsapp`, `emails`) e ao **Copiloto de IA** (`aiCopilot`) por padrão, até liberação explícita por um administrador (mantendo `mcpAccess: true` conforme os escopos do perfil).

A atualização visual de permissões depende de listeners e conectividade. Desconexão individual é cooperativa; revogação global é outra operação. A sincronização entre Auth, Firestore e RTDB pode ter etapas pendentes e não constitui uma transação única entre serviços.

## IA e Alexa

O Copiloto tem nove ferramentas de consulta/preparação; enriquecimento de imagens usa callables separados. No Beta, o chat pode passar por `api.beta.luisices.com.br`; corpos acima de 4 MiB podem usar fallback GCP sujeito à configuração e aos limites da callable. Leia [capacidades, contratos e prompt aplicado](COPILOTO_IA.md) e o [roteamento Beta](VERCEL_BETA_ROUTING.md).

O acesso do ChatGPT e de outros clientes MCP é uma integração separada, com catálogo próprio de ferramentas, OAuth/chaves, escopos e permissões atuais do perfil. Os widgets de pedido, orçamento e pagamento fornecem formulários mobile de alto contraste e mantêm prévia e confirmação para as gravações aplicáveis; a consulta de pedidos pode ser exibida em cartões somente para leitura. Consultar pedidos ou equipe não libera por si só os valores financeiros: as respostas são redigidas conforme `payments:read` e `financial:read`. Pedidos criados por essa integração registram a classe da credencial autenticada (`chatgpt-mcp`, `mcp-api-key` ou `mcp-external`), e o aviso em tempo real identifica essa classe. O rótulo descreve a credencial, não o programa que executou a chamada: um `curl` com o mesmo OAuth do ChatGPT não pode ser distinguido do conector. Leia o [manual ChatGPT/MCP](INTEGRACAO_CHATGPT_MCP.md); a presença do código não confirma publicação remota.

Alexa é uma integração independente, com pareamento, autorização e modos de confirmação por voz ou aprovação no app. A configuração atual estabelece 15 minutos para rascunhos iniciais e 5 minutos para códigos de pareamento. No modo `app_approval`, o diálogo renova a validade para 24 horas ao encaminhar para o aplicativo; o encaminhamento de segurança após falhas de voz mantém a validade inicial. O prompt diferencia essas condições a partir de constantes compartilhadas. Consulte a interface e a configuração do ambiente; não aplicar a janela de convites de usuários a rascunhos Alexa.

Links públicos de acompanhamento de pedidos podem ser criados, listados, copiados, revogados e excluídos conforme o estado do pedido e a autorização do usuário. A configuração do template e da identidade visual pertence às configurações da loja; o acesso público é servido por endpoint próprio. A disponibilidade depende da publicação das Functions e do secret `ORDER_TRACKING_ENCRYPTION_KEY` no ambiente.

No Beta Vercel, submissão da loja pública e consultas/gestão de links de acompanhamento usam `api.beta.luisices.com.br`, com limite Cloudflare e segredo de origem Worker→Vercel. A cobertura remota depende da configuração de DNS, Worker e secrets pelos workflows; consulte o [guia de roteamento Beta](VERCEL_BETA_ROUTING.md).

Fontes: [constantes compartilhadas](../functions/alexa/constants.js), [configuração Alexa](../functions/alexa/config.js), [diálogo](../functions/alexa/dialog.js), [Functions de acompanhamento](../functions/orders/index.js).

## Mobile e instalação

Layout responsivo, manifest e ícones de instalação fazem parte do frontend. O entrypoint desregistra service workers e limpa caches legados; não anunciar suporte offline completo. Confirme atualização, rolagem e ações nos dispositivos usados pelo ateliê.
