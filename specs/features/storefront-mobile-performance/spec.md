# Desempenho e experiência da loja pública

- **ID:** `storefront-mobile-performance`
- **Status:** H1–H3 mergeadas em `develop`; PR #509 mergeada e workflows de publicação Dev passaram em `0893475`; T8 (padrão 3:1 e persistência de legenda/link) implementada localmente; H8 (propagação e aplicação da nova ordem dos banners) implementada e validada localmente com typecheck, 71 testes unitários focados e 41 testes Playwright; Codex P2 corrigido, re-review e checks do novo HEAD pendentes; sem deploy
- **Atualizado em:** 2027-01-01
- **Referências:** [BannerCarousel](../../../src/app/components/catalog/BannerCarousel.tsx), [PublicCatalog](../../../src/app/pages/PublicCatalog.tsx), [PageSpeed Insights mobile](https://pagespeed.web.dev/analysis/https-loja-luisices-com-br/kmf0ql5q497x47lfpnrs1t?hl=pt_BR&form_factor=mobile)

## Contexto e decisão

A medição PSI mobile mais recente de Dev (2027-01-01) aponta performance 80, LCP 4,8 s, FCP 1,1 s, TBT 0 ms e CLS 0,051. O primeiro banner é o elemento LCP; a requisição não é descoberta no HTML inicial e acumula cerca de 2,2 s de atraso. A auditoria estima 353 KiB de economia nas imagens e 202 KiB de JavaScript não usado. SEO 69 reflete `x-robots-tag: noindex, nofollow, noarchive`, esperado em Dev. [Relatório PSI mobile de Dev](https://pagespeed.web.dev/analysis/https-loja-dev-luisices-com-br/h1ng1wcn9rrhondbfb8rni?form_factor=mobile).

Decisão visual aprovada: conservar a arte integral, sem recorte, e usar variante proporcional menor em telas estreitas. A loja pública usa uma moldura estável 3:1 em todos os slides, para evitar mudança de altura durante load e autoplay. A imagem nítida permanece em `object-contain`; uma camada da mesma imagem preenche as sobras em `object-cover`, com blur sutil e recorte no frame. Assim, não aparecem faixas do fundo da página e a arte não é cortada. A prévia do editor mantém sua moldura explícita sem a camada de preenchimento. Banners antigos continuam usando `imageUrl`; nenhum fallback genérico substitui arte ausente ou quebrada.

## Histórias

### H1 — Entregar banners responsivos sem cortar a arte

Como visitante da loja em celular, quero receber uma imagem adequada à largura do aparelho e ver toda a arte, para a página abrir mais rápido sem perder conteúdo visual.

Critérios verificáveis:

1. Novos banners geram e persistem `mobileImageUrl` proporcional com dimensão máxima de 800 px, além do original existente.
2. Viewports de até 639 px selecionam `mobileImageUrl`; banners legados sem esse campo continuam usando `imageUrl`.
3. A imagem completa permanece visível em desktop e mobile (`object-fit: contain`), sem mudança no conteúdo da arte; diferenças de proporção são preenchidas com uma cópia suave da mesma imagem atrás.
4. Remover banner agenda a exclusão das duas URLs quando ambas existirem; a limpeza continua tolerando falha de Storage.
5. Teste de viewport prova seleção por breakpoint, ausência de corte, compatibilidade legada e preenchimento ligado ao mesmo asset sem transferência duplicada.
6. Durante upload, não é possível abrir outro seletor, alterar/remover/reordenar banners nem salvar uma lista desatualizada; as operações ficam serializadas.
7. A moldura permanece 3:1 ao carregar e alternar slides; os grupos de fundo/imagem nítida fazem fade juntos e a prévia do editor conserva a proporção definida pelo chamador. O título de banner único permanece acima da imagem.

### H7 — Padronizar proporção e persistir legenda/link do banner

Como administradora da loja, quero que os banners sigam a proporção 3:1 e que legenda/link permaneçam salvos, para não publicar faixas inesperadas nem perder os textos ao recarregar a configuração.

Critérios verificáveis:

1. A interface de configuração e miniaturas indicam 3:1 (1600 × 533 px recomendado), alinhadas à moldura pública 3:1.
2. Upload fora da proporção 3:1 é recusado antes de qualquer gravação no Storage, com mensagem clara. O sistema não corta, estica nem adapta a arte silenciosamente.
3. Arquivos próximos de 3:1, incluindo 1600 × 533, são aceitos; a variante mobile mantém a mesma proporção.
4. Campos de legenda e link têm rótulos acessíveis e uma ação explícita de salvar junto ao banner. O salvamento grava o conjunto de banners nos documentos privado e público; erro de gravação não mostra sucesso nem atualiza cache como se tivesse persistido.
5. Depois de salvar e recarregar o estado a partir da fonte persistida, os campos e o título exibido no carrossel continuam iguais.
6. Salvar legenda/link não descarta alterações locais ainda não salvas de autoplay e intervalo; o salvamento geral passa a liberar a hidratação de valores persistidos.
7. Nenhum fluxo de IA (Copiloto/Gemini ou MCP/ChatGPT) é afetado; são metadados visuais da loja pública, sem mudança de schema de ferramenta ou contrato de API.
8. Salvar ordem, conteúdo ou configuração de banners incrementa `catalogVersion` atomicamente com os dados públicos, para vitrines abertas atualizarem a lista pelo listener existente. Configurações privadas não incrementam a versão.
9. A requisição inicial é compartilhada somente enquanto estiver em voo; reabrir a rota após a resposta concluída busca um snapshot novo.

### H2 — Reduzir trabalho do Firebase na rota pública sem perder atualização do catálogo

Como visitante, quero abrir a loja sem baixar serviços administrativos desnecessários, mantendo mudanças de catálogo dentro dos tetos de propagação já especificados em `catalog-status-realtime`.

Critérios verificáveis: inventário de import graph e waterfall identifica cada SDK; a separação reduz bytes/execução no caminho público; listener de versão, cache, invalidadores e tetos de propagação permanecem cobertos por testes; falha de rede mantém o comportamento público definido.

Implementação local em revisão: `firebaseApp.ts` passou a compartilhar configuração/app sem puxar os demais serviços; `firebasePublicCatalog.ts` possui a instância de Firestore usada pela rota e pelo bootstrap completo; os chunks Firebase agora são separados por serviço. O contrato do listener e fallback permanece igual.

Correções do review Codex da PR #507: o fallback local considera a flag do Emulator ativa somente para o valor textual `'true'`; no reset das configurações, as URLs original e mobile de cada banner são coletadas para limpeza do Storage. A regressão da flag foi reproduzida antes da correção; ambos os casos têm testes unitários. A revisão externa permanece pendente.

### H3 — Impedir carga de gráficos na loja

Como visitante da loja, não quero baixar módulos de relatórios; a tela de relatórios continua carregando e funcionando quando acessada. Confirmar initiator/build e provar que o chunk não aparece na navegação pública.

O build identificou o initiator indireto em `clsx`: `cn()` da UI era compartilhado com Recharts, então Rollup colocava `clsx` dentro do chunk de charts. Um chunk `vendor-classnames` próprio remove essa ligação.

### H4 — Resultado da auditoria local

Busca no source e no build atual não encontrou `G-5ZNMHWYTD3` nem loader GTM; a captura Playwright da build local não fez requisições de script de terceiros. Sentry só é importado depois de `requestIdleCallback` (timeout de 5 s) ou do evento `load`, e `initSentry()` retorna sem DSN. A folha CSS global mede 378,267 bytes, 45,806 bytes em gzip. Nenhuma mudança CSS/GTM/Sentry foi justificada pelo código ou pelo waterfall local; configurações externas do domínio publicado não foram auditadas.

### H5 — Resultado da reprodução local

Na build local atual, durante 12 s e usando a API pública, o Playwright observou zero respostas HTTP ≥400, zero requests falhadas e zero warnings/errors no console. O 404 do logo e os Listen timeouts do relatório PSI não foram reproduzidos nessa versão. Nenhum fallback ou retry foi alterado sem reproduzir a causa.

### H4 — Auditar GTM, Sentry e CSS de bloqueio

Como visitante, quero menos JavaScript de terceiros e CSS no caminho crítico. Encontrar a origem de `G-5ZNMHWYTD3`, validar consentimento e eventos, avaliar adiamento de Sentry e extrair apenas CSS crítico se a medição justificar, preservando telemetria e estilos.

### H5 — Resolver falhas reais de assets e Firestore

Como visitante, quero que o logo carregue e que a loja permaneça utilizável durante latência do Firestore. Reproduzir o 404 de `catalog-logo` e os Listen timeouts com URL/build e horário; corrigir apenas a causa confirmada, cobrindo ausência real da imagem e recuperação do listener.

### H6 — Demonstrar ganho sem regressão

Como responsável pelo produto, quero comparação reproduzível antes/depois no mesmo perfil móvel, build e condições, com métricas LCP, TBT, TTI, transferência, chunks e inspeção visual; checkout, navegação, busca, filtros, banners e atualização do catálogo permanecem funcionais.

## Limites e invariantes

- Não fazer deploy, publicar ou promover ambientes nesta rodada.
- Não mudar sem evidência os tetos/regras de propagação de `catalog-status-realtime`.
- Não fazer redesign, recortar banners, trocar URLs de origem antigas em lote nem remover o banner original.
- Medições Lighthouse anteriores são referência, não prova de que erros de console persistem no build atual.
- Registrar impacto em Copiloto (Gemini) e MCP/ChatGPT: nenhuma mudança de contrato de ferramentas planejada; verificar novamente se H2 alterar APIs compartilhadas.

## Impacto estimado de billing do H8

O incremento de `catalogVersion` entra na mesma gravação de `storeSettings/public` que já persiste as alterações de banner, sem novo documento nem uma segunda gravação. Para cada salvamento, uma vitrine conectada recebe uma leitura do listener Firestore; o refresh chama também a API de borda, que lê `storeSettings/public` para formar a chave versionada do cache. Estimativa conservadora: cerca de 2 leituras adicionais de documento por sessão conectada ao salvar; um cache frio por localização de borda pode ainda consultar os documentos de produto uma vez. Exemplo, fora de cota gratuita e assumindo preço Standard de USD 0,03 por 100 mil leituras: 1.000 sessões ativas representam aproximadamente 2.000 leituras (USD 0,0006), antes das consultas frias de produtos. A cota gratuita atual é 50 mil leituras/dia, mas região, moeda, edição do Firestore e uso real do projeto não foram confirmados no ambiente; não há export de Billing consultado. Portanto é estimativa unitária, não previsão de fatura. Referências: [preços do Firestore](https://cloud.google.com/firestore/pricing) e [cobrança de listeners](https://firebase.google.com/docs/firestore/pricing).

## Evidência da H1 (local)

- Fail-first de viewport, antes da correção: `PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser 2>/dev/null || command -v chromium)" npm run test:catalog-preview -- --grep "BannerCarousel escolhe variante mobile"` executou 1 teste e falhou porque o `currentSrc` era a arte desktop. O mesmo cenário passou após a mudança.
- O primeiro ajuste de borda removeu o gradiente mas ainda deixava letterbox. Em Dev, Chromium Android em 390 px mediu moldura 358×111,875 (3,2:1) para a imagem 1600×533 (3,002:1), deixando cerca de 11 px sem imagem em cada lado. Em 1280 px, a moldura estava em 4,5:1 para a mesma arte 3,002:1. O carrossel contém ainda uma arte 1600×400 (4:1); variar a altura por slide introduziria saltos recorrentes durante autoplay.
- A regressão visual cobre proporções 3:1 e 4:1 em 390/640/1280 px, moldura estável antes/depois do load, autoplay com frame invariável, camadas agrupadas durante fade, fonte da camada de preenchimento igual à arte principal e uma única transferência, além da prévia fixa do editor.
- Fail-first do T7: a nova regressão foi copiada para snapshot de `origin/develop` e `env NODE_OPTIONS=--require=/tmp/luisices-playwright-termux-selective-platform.cjs PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/data/data/com.termux/files/usr/bin/chromium-browser npm run test:catalog-preview -- --grep "moldura 3:1 estável"` falhou porque a versão base não renderizava `banner-backdrop`; na correção, o mesmo teste passou 1/1.
- `npm run typecheck` — passou.
- `npm run test:unit -- tests/unit/design-system-correcao.test.tsx --reporter=dot` — 11/11.
- `env NODE_OPTIONS=--require=/tmp/luisices-playwright-termux-selective-platform.cjs PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/data/data/com.termux/files/usr/bin/chromium-browser npm run test:catalog-preview` — 40/40.
- Re-review independente rígida — aprovada sem achados. Cobertura em Chromium/viewport emulado; sem aparelho físico iPhone/Safari e sem PSI após publicação.
- Fail-first do Worker, antes do preload condicional: `npx vitest run tests/unit/cloudflare-frontend-worker.test.ts -t "pré-carrega cada variante do banner" --reporter=verbose` executou e falhou nos dois preloads condicionais esperados; passou após a correção.
- `npm run typecheck` — passou.
- `npx vitest run tests/unit/catalog-banner-assets.test.ts tests/unit/async-operation-lock.test.ts tests/unit/store-product-image-validation.test.ts tests/unit/cdn-and-image-optimizer.test.ts tests/unit/cloudflare-frontend-worker.test.ts --reporter=dot` — 88/88 testes passaram, incluindo dois uploads concorrentes com o relógio fixo, remoção original+mobile, legado e deduplicação.
- `PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser 2>/dev/null || command -v chromium)" npm run test:catalog-preview` — 36/36 testes passaram; Chromium do sistema no Termux.
- QA e revisão rígida independentes aprovaram H1 após a correção de colisão em uploads concorrentes. Viewports são emulados, sem validação em aparelho físico. Não houve deploy nem comparação PSI pós-deploy.

## Evidência local de H2/H3 (aprovadas)

- Baseline da build anterior: `vendor-firebase` 1,175.50 kB / 281.84 kB gzip e `vendor-charts` 434.60 kB / 116.32 kB gzip; uma captura Playwright real da build local em `/loja` solicitou ambos.
- Após a divisão por serviço e o chunk `vendor-classnames`, `npm run build` passou. A captura Playwright da build local em `/loja` não solicitou `vendor-charts` nem chunks de Auth, Storage, RTDB, Functions, Analytics ou Performance. Requisições Firebase ficaram em Firestore/core/webchannel/app, cerca de 190.96 kB gzip pelo tamanho medido dos arquivos locais.
- `npx vitest run tests/unit/public-catalog-api.test.ts tests/unit/public-catalog-refresh-controller.test.ts tests/unit/catalog-propagation-controller.test.ts tests/unit/firebase-public-catalog-products.test.ts --reporter=dot` — 53/53 antes das novas regressões de cache. Após a correção de lifecycle, `npx vitest run tests/unit/firebase-public-catalog-products.test.ts tests/unit/public-catalog-api.test.ts --reporter=dot` passou 15/15; as novas células provam a tentativa de purga na instância pública e que o fallback espera a purga antes de chamar Firestore.
- `PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser 2>/dev/null || command -v chromium)" npm run test:catalog-preview -- --grep "não importa serviços Firebase administrativos"` — 1/1 em Vite dev.
- A revisão rígida identificou que `clearIndexedDbPersistence(db).catch(...)` também podia lançar sincronamente após inicialização, quebrando a importação lazy. A primeira correção capturou esse throw, mas a re-review encontrou que a purga ficava atrasada no módulo completo e podia não limpar o IndexedDB legado no caminho público.
- A purga foi movida para `firebasePublicCatalog.ts`, iniciada junto da instância leve antes de qualquer leitura; os acessos públicos ao Firestore aguardam `legacyFirestoreCacheCleanup`. A importação lazy também conserva captura síncrona e assíncrona. O teste `checkout importa o serviço tardio e registra o pedido depois de usar Firestore público` passou 1/1 e cobre sacola, callable e confirmação após uso do Firestore público.
- `PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser 2>/dev/null || command -v chromium)" npm run test:storefront-bundle` — build + 4/4 Playwright contra `vite preview`, cobrindo API, payload legado, fallback callable e Reports (incluindo solicitação sob demanda de charts).
- Após a purga antecipada, a suíte viewport completa passou 38/38, incluindo o fluxo de checkout carregado sob demanda.
- QA e revisão rígida independente aprovaram H2/H3 após fechar os achados de lifecycle e purga antecipada.
- Nenhum listener, cache, invalidator ou teto de frescor foi removido ou alterado; não houve medição PSI de um ambiente publicado nem deploy.
