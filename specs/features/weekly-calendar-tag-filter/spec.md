# Filtro de tags na agenda semanal

- **ID:** `weekly-calendar-tag-filter`
- **Status:** Correção responsiva implementada e validada localmente; E2E autenticado e publicação pendentes
- **Responsável:** Luisices
- **Atualizado em:** 2026-12-04
- **Referências:** `docs/FUNCIONALIDADES.md`; `src/app/pages/WeeklyCalendar.tsx`; `src/app/types.ts`; `src/app/utils/orderTagFilters.ts`.

## Problema e contexto

A agenda semanal permite filtrar status, mas não localizar pedidos pela tag já cadastrada em `Order.tags` nem identificar suas tags nos cartões.

## Objetivos

- Filtrar pedidos da semana por uma tag existente, combinando com o filtro de status.
- Exibir as tags nos cartões do modo de dia e do quadro semanal.

## Fora de escopo

- Alterar cadastro, cores, persistência ou modelo de tags.
- Modificar pedidos ou contratos de API.

## Requisitos funcionais

- **RF-1:** listar tags distintas usadas nos pedidos visíveis da semana atual.
- **RF-2:** filtrar os pedidos em ambos os modos da agenda pela tag selecionada, combinando-a ao status.
- **RF-3:** mostrar tags nos cartões; limitar a quantidade exibida em cartões estreitos e indicar as restantes.
- **RF-4:** manter a navegação horizontal do quadro semanal acessível por toque e permitir arraste com o mouse, sem transformar arraste em clique no pedido.
- **RF-5:** recalcular overflow quando os pedidos terminarem de carregar ou falharem, mesmo que o modo de visualização não mude.
- **RF-6:** manter cada tag selecionável, inclusive uma tag cujo nome normalizado seja `all`.
- **RF-7:** descartar gestos de arraste pendentes quando o botão esquerdo do mouse não estiver pressionado.
- **RF-8:** manter o filtro de tags visível quando a semana não tiver tags, desativado e com mensagem explicativa.
- **RF-9:** manter largura mínima legível dos cartões em viewports desktop intermediários; usar grade de sete dias somente em telas largas.
- **RF-10:** permitir alternar entre semana inteira e apenas um dia em desktop, tablet e celular.

## Critérios de aceitação

- **CA-1 (RF-1):** sem tags nos pedidos da semana, o seletor não aparece; tags com diferenças de caixa/espaço são deduplicadas.
- **CA-2 (RF-2):** selecionar uma tag mostra apenas pedidos que a contenham; “Todas as tags” restaura o resultado e o status continua combinável.
- **CA-3 (RF-3):** tags e cores já registradas aparecem nos dois modos, com indicador `+N` quando excederem o limite visual.
- **CA-4 (RF-4):** no overflow, o cursor vira mão aberta/fechada e o arraste move o quadro; um arraste não abre o pedido.
- **CA-5 (RF-5):** quando o quadro é renderizado após o estado de carregamento, o observador mede o overflow sem exigir troca de modo.
- **CA-6 (RF-6):** `Todas as tags` e uma tag chamada `all` têm valores distintos; selecionar a tag `all` filtra somente pedidos que a contenham.
- **CA-7 (RF-7):** após soltar o mouse fora do quadro antes de começar o arraste, mover o cursor sobre o quadro não altera sua rolagem.
- **CA-8 (RF-8):** o seletor com nome acessível permanece visível sem tags e informa “Sem tags nesta semana”.
- **CA-9 (RF-9):** em viewport desktop de 1365 px, cartões mantêm ao menos 280 px e o quadro permite rolagem horizontal; em telas a partir de 1920 px continua em grade.
- **CA-10 (RF-10):** no desktop, os controles de visualização permitem alternar para o cartão do dia e voltar ao quadro semanal.

## Requisitos não funcionais e integridade

- Acessibilidade: seletor com nome acessível e estilos semânticos; cores vêm dos dados existentes.
- Compatibilidade/API: sem mudanças de dados, API, permissões ou armazenamento.

## Impacto na documentação

- Revisados: `docs/FUNCIONALIDADES.md`, `src/app/pages/WeeklyCalendar.tsx`, `src/app/types.ts`.
- Atualizar: guia de funcionalidades e catálogo de specs.
- Copiloto (Gemini) e MCP/ChatGPT: não impactados; não usam a interface nem o filtro local da agenda.

## Validação

- `npm run typecheck`, `npm run build` e `npx vitest run --reporter=verbose tests/unit/order-tag-filters.test.ts` passaram.
- Chromium do Termux via `playwright-core` mediu o CSS compilado: viewport 1365 px, cartão 320 px e overflow horizontal; viewport 2048 px, grade sem overflow e cartão 242 px.
- O E2E autenticado da agenda está pendente: este ambiente não tem `TEST_USER_EMAIL` nem `TEST_USER_PASSWORD`; o teste foi atualizado para rodar no CI.

## Evidências de conclusão

- Typecheck, build e teste unitário de normalização/deduplicação/filtro passaram; a responsividade do CSS compilado foi medida no Chromium. Interação React autenticada permanece sem validação E2E local.
