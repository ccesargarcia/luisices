# Filtro de tags na agenda semanal

- **ID:** `weekly-calendar-tag-filter`
- **Status:** Correções Codex validadas localmente; publicação pendente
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

## Critérios de aceitação

- **CA-1 (RF-1):** sem tags nos pedidos da semana, o seletor não aparece; tags com diferenças de caixa/espaço são deduplicadas.
- **CA-2 (RF-2):** selecionar uma tag mostra apenas pedidos que a contenham; “Todas as tags” restaura o resultado e o status continua combinável.
- **CA-3 (RF-3):** tags e cores já registradas aparecem nos dois modos, com indicador `+N` quando excederem o limite visual.
- **CA-4 (RF-4):** no overflow, o cursor vira mão aberta/fechada e o arraste move o quadro; um arraste não abre o pedido.
- **CA-5 (RF-5):** quando o quadro é renderizado após o estado de carregamento, o observador mede o overflow sem exigir troca de modo.
- **CA-6 (RF-6):** `Todas as tags` e uma tag chamada `all` têm valores distintos; selecionar a tag `all` filtra somente pedidos que a contenham.
- **CA-7 (RF-7):** após soltar o mouse fora do quadro antes de começar o arraste, mover o cursor sobre o quadro não altera sua rolagem.

## Requisitos não funcionais e integridade

- Acessibilidade: seletor com nome acessível e estilos semânticos; cores vêm dos dados existentes.
- Compatibilidade/API: sem mudanças de dados, API, permissões ou armazenamento.

## Impacto na documentação

- Revisados: `docs/FUNCIONALIDADES.md`, `src/app/pages/WeeklyCalendar.tsx`, `src/app/types.ts`.
- Atualizar: guia de funcionalidades e catálogo de specs.
- Copiloto (Gemini) e MCP/ChatGPT: não impactados; não usam a interface nem o filtro local da agenda.

## Validação

- `npm run typecheck`, `npm run build` e teste unitário do filtro/deduplicação.
- Playwright E2E foi tentado, mas o runner instalado encerrou antes dos testes com `Unsupported platform: android`; não há resultado E2E.

## Evidências de conclusão

- Typecheck, build e teste unitário de normalização/deduplicação/filtro passaram; arraste com mouse permanece sem validação browser E2E neste ambiente.
