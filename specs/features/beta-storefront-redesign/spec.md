# Redesign da Lojinha Online — Vitrine Boutique Liquid Glass (Somente Beta)

- **ID:** `beta-storefront-redesign`
- **Status:** Em andamento
- **Responsável:** Equipe Luisices / Antigravity
- **Atualizado em:** `2026-12-30`
- **Referências:**
  - Projeto Google Stitch: `Luisices Redesign` (`projects/5507668555602872362`)
    - Desktop (`c149b89e1a5348c0b8aa724c3e29283e` — `Luisices — Lojinha Boutique & Afeto Artesanal`)
    - Mobile (`8d73330e77c24f87bbb5c6e7795474a6` — `Luisices — Lojinha Boutique Mobile`)
  - Código atual: [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), [betaHost.ts](../../../src/app/utils/betaHost.ts), [theme.css](../../../src/styles/theme.css)
  - Design System: [luisices-design-system](../../../.agents/skills/luisices-design-system/SKILL.md)

## Problema e contexto

A vitrine pública atual ([PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx)) possui muitas cores hexadecimais hardcoded (`#1f191b`, `#ebcdcd`, `#504444`, `#c9c0b8`, etc.) e blocos visuais heterogêneos entre claro e escuro. O Stitch gerou as telas Desktop e Mobile em estética Boutique Liquid Glass, que precisam ser aplicadas exclusivamente no ambiente Beta (`loja.beta.luisices.com.br` / `?betaRedesign=1` em dev local) sem afetar o checkout público nem a vitrine de produção.

## Objetivos

- Aplicar a estética **Boutique Liquid Glass** (Desktop e Mobile) na barra de busca/sacola, hero da loja, cards de produto e barra flutuante mobile da sacola, usando tokens semânticos de [theme.css](../../../src/styles/theme.css) (zero hex novo).
- Garantir ergonomia mobile (`min-h-[44px]`, `safe-area-inset-bottom`) e sincronização com modo claro/escuro.
- Preservar o conteúdo e os fluxos de `BannerCarousel`, `CatalogCartDrawer` (SuperFrete + checkout), `CatalogProductPreviewModal`, `CatalogOrderSuccessModal`, `CatalogFloatingWhatsApp` e `StoreCustomization`. A camada de abertura da prévia do produto pode adotar o `ResponsiveDialog` compartilhado para corrigir posicionamento e ergonomia mobile; essa correção funcional vale em Dev, Beta e Produção, sem ativar o redesign visual fora do Beta.

## Fora de escopo

- Alteração da vitrine em Produção (`loja.luisices.com.br`) ou Dev (`loja.dev.luisices.com.br`).
- Alteração de fluxos de pagamento, cálculo SuperFrete ou regras de estoque/pedidos.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Cliente na Loja Beta (`loja.beta.luisices.com.br`) | Navega na vitrine redesenhada, filtra, abre prévia, adiciona à sacola e finaliza pedido | Mesmas regras de estoque, validação server-side e preços |
| Cliente em Produção/Dev | Continua vendo a vitrine atual inalterada | Sem ativação do redesign Beta |

## Requisitos funcionais

- **RF-1:** Ativar o visual Boutique Liquid Glass somente quando `isBetaDashboardRedesignEnabled()` retornar `true`.
- **RF-2:** Atualizar barra de busca/ações, Hero da loja, cards da grade de produtos e barra flutuante mobile da sacola com tokens semânticos (`bg-card`, `border-glass-border`, `text-foreground`, `text-muted-foreground`, `bg-primary`, `shadow-[var(--glass-shadow)]`).
- **RF-3:** Preservar o conteúdo e as funções de `BannerCarousel`, personalização `--store-primary` quando configurada, busca, filtros de categorias, `CatalogCartDrawer`, WhatsApp e modais existentes. Os controles do carrossel devem permanecer fora da arte no mobile e acessíveis por toque, teclado e ponteiro.
- **RF-4:** Nos previews isolados `workers.dev`, ativar a mesma apresentação da vitrine do ambiente correspondente (Dev ou Beta), para que a validação visual represente a versão que será promovida.
- **RF-5:** A prévia do produto usa a primitiva `ResponsiveDialog` compartilhada, mantendo o painel dentro da viewport móvel dinâmica, respeitando safe areas e oferecendo um botão de fechar visível com alvo tátil mínimo de 44 px. Os controles de compartilhar/copiar permanecem dentro da imagem sem sobrepor o botão de fechar. Como a rota da loja controla a prévia, o diálogo não cria uma segunda entrada de histórico; fechar substitui a rota do produto pela rota da loja, e Voltar fecha a prévia sem reabri-la. A correção da camada aplica-se em Dev, Beta e Produção; o restante do redesign segue restrito ao Beta.
- **RF-6:** A foto da vitrine aceita JPEG, PNG, WebP, HEIC e HEIF, inclusive sequências nativas, quando a assinatura ISO-BMFF e o decoder do navegador confirmarem o conteúdo. MIME vazio é resolvido pelos bytes; MIME declarado incompatível rejeita; a extensão não determina o formato. O pipeline converte o primeiro quadro decodificado para WebP estático, valida a saída e só então permite upload.
- **RF-7:** A foto ausente ou que falha ao carregar exibe um espaço neutro e acessível em todos os consumidores do produto (painel, card público, prévia e sacola). Nenhum consumidor substitui a foto por uma imagem de estoque ou de outro produto. URLs Unsplash persistidas pelo fallback legado são removidas ao ler cache de catálogo e sacola.
- **RF-8:** Em criação/edição com foto, a imagem validada é enviada antes da gravação do documento; a URL já vem na escrita de criação. Falha de conversão/upload não grava o produto. Rejeição confirmada do Firestore limpa somente o novo arquivo; resultado ambíguo mantém o arquivo e informa que a confirmação falhou. A edição preserva a URL anterior se a escrita for rejeitada; saves concorrentes entre abas seguem a última escrita confirmada, com caminhos de Storage únicos e sem apagar automaticamente a foto anterior. Enquanto o salvamento estiver em andamento, Escape, X e Voltar não fecham o diálogo; Voltar mantém o sentinel do modal na pilha até a operação terminar.
- **RF-9:** A análise por IA usa imagem convertida e validada. Falha nessa análise é best-effort e não grava dados nem bloqueia a publicação manual. A publicação em lote aguarda toda análise em voo, para que os campos enviados sejam os mesmos que aparecem na tela. A abertura da prévia põe foco no diálogo sem focar campos de texto nem abrir teclado; fechar restaura o foco ao acionador.
- **RF-10:** No preview desktop, a composição mantém a foto em `object-cover` dentro de diálogo limitado a 85vh, com rolagem independente dos detalhes e CTA no mesmo fundo opaco do modal. A composição e a rolagem mobile permanecem inalteradas.

## Critérios de aceitação

- **CA-1:** Em `loja.luisices.com.br` e `loja.dev.luisices.com.br`, a vitrine permanece inalterada.
- **CA-2:** No Beta (`loja.beta.luisices.com.br` ou `/loja?betaRedesign=1` local), barra de ações, hero, cards e barra mobile da sacola exibem Liquid Glass semântico em modo claro e escuro, sem cores hex novas e com alvos táteis adequados.
- **CA-3:** `npm run typecheck` e testes unitários passam sem regressões.
- **CA-4:** Builds dos previews Dev e Beta ativam `isBetaDashboardRedesignEnabled()` quando `VITE_STOREFRONT_PREVIEW_ENV` está definido para aquele ambiente.
- **CA-5:** Ao abrir a prévia em viewport móvel, a superfície e o X ficam totalmente visíveis e utilizáveis, sem deslocamento pelo scroll da vitrine nem sobreposição entre controles; o X mantém alvo de pelo menos 44 px. Desktop conserva o diálogo centralizado e os fluxos de produto, compartilhamento e sacola permanecem funcionais. O histórico da rota abre e fecha a prévia sem entradas duplicadas nem reabertura ao voltar.
- **CA-6:** Até 767 px, os controles do carrossel não cobrem a arte; indicadores ficam abaixo da imagem com alvos de 44 px e o gesto de deslizar na mídia continua funcional. Arrastar a faixa rolável de indicadores não troca o banner. Se muitos indicadores excederem a largura, só a faixa rola horizontalmente e a página não transborda. Em desktop, setas aparecem por hover/foco de teclado e os indicadores ficam abaixo da arte; carrossel unitário ou com controles desligados não renderiza navegação. Links dos banners continuam acionáveis.
- **CA-7:** O upload reconhece cada brand HEIF (`heic`, `heix`, `heim`, `heis`, `mif1`, `hevc`, `hevx`, `hevm`, `hevs`, `msf1`), exige MIME correspondente quando declarado, aceita MIME vazio por assinatura, ignora extensão e rejeita bytes truncados, decoder indisponível, origem acima de 8 MiB, mais de 40 milhões de pixels ou WebP final acima de 5 MiB. Nenhuma falha anterior ao upload pode criar/alterar documento de produto.
- **CA-8:** Produto sem foto, URL quebrada ou cache legado contendo Unsplash nunca mostra imagem de estoque no painel, card, prévia ou sacola, inclusive com a API offline. O documento de criação já contém a URL WebP; uma falha de edição não substitui a URL antiga. Em resultado Firestore ambíguo, a UI avisa para conferir o produto antes de tentar novamente.
- **CA-9:** E2E exercita foco dentro do preview desktop por clique e teclado, contenção de Tab/Shift+Tab e restauração após fechar. Na rota real, X, Escape, Back e backdrop restauram o foco ao acionador em desktop e mobile; no drawer mobile, abertura não foca campo editável nem invoca teclado.
- **CA-10:** Se uma análise de IA estiver em voo, publicar em lote não inicia gravação. Após a análise concluir, a publicação envia os valores atualizados exibidos na tela; falha da análise permite publicar manualmente os valores existentes.
- **CA-11:** Em viewport desktop, a altura do diálogo não ultrapassa 85vh, a foto mantém `object-fit: cover`, os detalhes rolam dentro da coluna e o fundo do CTA coincide com o fundo opaco do diálogo. No mobile, a imagem mantém `cover` e a rolagem do drawer segue no contêiner existente.
- **CA-12:** Durante o salvamento de produto, Escape, X e Voltar mantêm o diálogo e o sentinel de histórico. Depois de a operação terminar, o fechamento normal pode consumir a entrada sem deixar sentinel órfão.

## Impacto na documentação

- **Guias/specs revisados:** [specs/features/README.md](../README.md), [public-store-checkout](../public-store-checkout/spec.md), [luisices-design-system](../../../.agents/skills/luisices-design-system/SKILL.md).
- **Copiloto (Gemini) e MCP/ChatGPT:** Sem alteração de ferramentas, schemas, permissões ou contratos. O enriquecimento visual do produto usa a mesma imagem normalizada no frontend; a falha do enriquecimento continua não bloqueante.
- **Fluxo de enriquecimento da vitrine:** A trava de publicação durante análise evita persistir um retrato antigo dos campos. Não altera o Copiloto (Gemini), seus contratos ou ferramentas; MCP/ChatGPT não participa deste fluxo e não muda.

## Mapa de interação da prévia

| Ação | Superfície | Fonte de decisão/estado | Efeito |
| --- | --- | --- | --- |
| Abrir/trocar produto | Cards da `PublicCatalog` | `selectedProductPreview` | Uma instância de `CatalogProductPreviewModal` exibe o produto atual. |
| Personalizar | Campo dentro do diálogo | `previewCustomName` controlado pela `PublicCatalog` | Mantém o valor enquanto o produto ou breakpoint muda. |
| Tema do CTA | Botão de sacola no portal | `businessInfo.primaryColor`, `buttonStyle` e `buttonRadius`, calculados por `getButtonVars()` em `PublicCatalog` | O diálogo recebe o mesmo objeto inline `catalogButtonStyle` do wrapper da loja. |
| Fechar | X, Escape ou backdrop | `handleClosePreview` substitui a rota do produto pela rota da loja; `ResponsiveDialog` não registra histórico próprio | Fecha a camada e limpa a seleção sem deixar uma entrada que reabra a prévia. |
| Voltar | Botão/gesto de voltar do navegador | Rota da loja via `popstate`; efeito de sincronização limpa `selectedProductPreview` | Fecha a prévia ao voltar uma vez, sem duplicar o histórico do produto. E2E exercita `/loja`, `/catalogo` e root do subdomínio, incluindo resize desktop/mobile no `PublicCatalog` real. |
| Copiar/compartilhar | Ações sobre a imagem | `product.id` e `product.name` atuais | Copia URL ou abre o link de WhatsApp do item exibido. |
| Adicionar à sacola | CTA do diálogo | Produto e `previewCustomName` atuais | `addToCart` recebe ambos, fecha a prévia e abre a sacola. |
| Layout da foto e superfície de ação | Preview responsivo | Breakpoint compartilhado de 768 px, altura máxima e rolagem da coluna | Desktop usa altura de produção, mantém a foto em cover e rola os detalhes independentemente; CTA compartilha o fundo do diálogo. Mobile mantém sua composição e rolagem atual. |

## Evidências de conclusão

- Correção da prévia: `ResponsiveDialog` mantém rolagem vertical no desktop e mobile; o portal recebe as mesmas variáveis `--btn-*` calculadas pela vitrine; X com alvo tátil de 44 px e rótulo acessível no campo de personalização.

- Histórico do redesign: a implementação visual permanece em [PublicCatalog.tsx](../../../src/app/pages/PublicCatalog.tsx), atrás de `isBetaDashboardRedesignEnabled()`; os resultados abaixo registram a validação desse trabalho anterior.
- Correção do preview: `npx vitest run tests/unit/design-system-lote1.test.tsx tests/unit/design-system-correcao.test.tsx --reporter=verbose` -> **2 arquivos, 16 testes passaram**; os dois testes que falhavam no HEAD original foram reproduzidos antes da correção.
- O E2E da prévia executado em Chromium do sistema no Termux (`PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser)" npm run test:catalog-preview`) passou: **14 testes** para desktop/mobile, conteúdo longo, viewport reduzida/paisagem, mudança de breakpoint, tema, Escape, histórico independente e controlado por `/loja`, `/catalogo` e root, backdrop, cópia (sucesso/erro), compartilhamento e sacola. A matriz usa viewports emulados e verifica bounds/padding; não abre o teclado virtual do sistema nem simula fisicamente os insets de recorte.
- O script `npm run test:catalog-preview` também está disponível no workflow Playwright manual como alvo `catalog-preview`.
- Registro histórico: uma execução anterior de `npm run typecheck` reportou **9 erros de baseline** em `OrderDetailsDialog.tsx`, `EmailComposerModal.tsx`, `ui/calendar.tsx`, `ChatArea.tsx` e `ChatInput.tsx`, também observados no SHA base `316a519d`. A execução local atual foi concluída com sucesso; CI oficial da revisão atual ainda precisa confirmar.
- `npm run test:unit -- --reporter=dot` -> **334 arquivos passaram, 8 falharam; 4.450 testes passaram, 10 falharam, 1 ignorado e 1 erro não tratado**. Os arquivos falhos são `backend-routing`, `security-hardening`, `orders/import-orders-dialog`, `orders/importOrdersExcel`, `orders/xlsxSheetjsCveRegression`, `mcp-tracing`, `alexa/verification` e `functions-startup`; a execução encontrou Firebase API key inválida e APIs/dependências Sentry/startup ausentes ou incompatíveis no `node_modules` disponível. A instalação limpa foi bloqueada pela dependência remota `xlsx`. Nenhuma falha observada nos testes unitários da prévia.
- Histórico de T4: `npm run typecheck` passou na validação daquela etapa. A execução local mais recente desta correção também passou; o resultado antigo com 9 erros de baseline está registrado acima como histórico, não como estado atual.
- `./node_modules/.bin/vitest run tests/unit/beta-host.test.ts tests/unit/beta-dashboard-view.test.tsx --reporter=verbose` -> **2 arquivos, 5 testes passaram** (`5/5`).
- Pendente: validação visual local em `/loja?betaRedesign=1` e posterior publicação/validação em `loja.beta.luisices.com.br`.
- **Validação local do layout de produção:** o novo fail-first falhou porque o conteúdo longo não rolava dentro da coluna no desktop; após reproduzir o fluxo flex e o limite de altura de produção, passou. A regressão verifica máximo de 85vh, detalhes roláveis, `object-fit: cover` e fundo do CTA igual ao diálogo, além do enquadramento mobile. O teste de viewport curto também foi atualizado para validar a rolagem interna e o CTA visível. Verificação final: `npm run typecheck` passou, `npm run test:catalog-preview` passou **31/31** no Chromium do sistema no Termux e `git diff --check` passou.
- **Validação local do Back durante save:** a regressão falhou primeiro porque `StoreProductDialog` deixava o `Dialog` remover a entrada da pilha antes de o callback vetar o fechamento. Após passar `canClose` ao registro do histórico, `npm run typecheck` e os testes focados (`store-product-dialog-save-lock` + `modal-history`) passaram **4/4**; `git diff --check` passou.
- **Validação local anterior da correção de fotos e dos fechamentos:** oito arquivos unitários focados passaram **82/82**; `npm run typecheck` passou; `npm run test:catalog-preview` passou **30/30** no Chromium do sistema, incluindo o novo teste de foco prévia→sacola. O novo caso falhou primeiro e passou após a correção em 390 px e 1280 px. Para esses runs locais, um shim inerte substitui a importação de `xlsx` apenas durante o carregamento da interface; ele não valida Excel. A execução integral da suíte unitária permanece dependente de CI com as dependências oficiais.
- **CI e revisão da PR #470:** no commit `d4123e7d`, Fast Checks run `701` passou em lint de Functions, suíte Vitest completa e build/typecheck; CodeQL run `1175` passou. A revisão Codex no mesmo SHA concluiu sem achados. A revisão rígida independente não encontrou outro bloqueio de código. O smoke test de Safari/iPhone, incluindo HEIC, teclado e insets, foi combinado para depois do deploy em Dev; isso não conta como validado até o autor reportar o resultado.
