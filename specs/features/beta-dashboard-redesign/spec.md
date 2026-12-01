# Redesign do Dashboard — Visão do Dia (Somente Beta)

- **ID:** `beta-dashboard-redesign`
- **Status:** Em andamento
- **Responsável:** Equipe Luisices / Antigravity
- **Atualizado em:** `2026-12-01`
- **Referências:**
  - Projeto Google Stitch: `Luisices Redesign` (`projects/5507668555602872362`)
    - Desktop Bento Liquid Glass (`ea4b74cc724046079dadc052a01e3566` — `Luisices — Visão do Ateliê (Bento Liquid Glass)`)
    - Toasts & Notificações Contextuais (`c3bb57443e9042f6b33de57f2b2bd7dd` — `Luisices — Design System de Toasts & Notificações Contextuais`)
    - Desktop baseline (`927a8fb938c5415cb14dddaac9a351a3` — `Ateliê — Visão do dia`)
    - Mobile (`b6a77777036142af975831b161aad5bc` — `Ateliê — Visão do dia (Mobile)`)
  - Código atual: [Dashboard.tsx](../../../src/app/pages/Dashboard.tsx), [DashboardHeaderMetrics.tsx](../../../src/app/components/dashboard/DashboardHeaderMetrics.tsx), [betaHost.ts](../../../src/app/utils/betaHost.ts), [theme.css](../../../src/styles/theme.css), [dashboardCards.ts](../../../src/app/utils/dashboardCards.ts)
  - Design System: [luisices-design-system](../../../.agents/skills/luisices-design-system/SKILL.md), [design.md](../../../design.md)

## Problema e contexto

O Dashboard atual ([Dashboard.tsx](../../../src/app/pages/Dashboard.tsx) e [DashboardHeaderMetrics.tsx](../../../src/app/components/dashboard/DashboardHeaderMetrics.tsx)) exibe primeiro os cards genéricos de métricas financeiras e gráficos, deixando os alertas operacionais (`DeliveryAlerts` e `OverdueOrders`) abaixo dos gráficos. Em dispositivos móveis e na rotina diária do ateliê, a equipe precisa enxergar primeiro as urgências do dia (entregas atrasadas e para hoje), seguidas do resumo financeiro, esteira de produção e análises.

Uma tentativa anterior de redesign exclusivo para Beta (`b4206da`, revertida em `3910c79`) quebrou os grids de KPI e o posicionamento do `Sonner` por usar regras CSS globais com `!important`. O novo desenho aprovado no Google Stitch (`Luisices Redesign`) reorganiza a hierarquia da **Visão do Dia** para Desktop e Mobile com Liquid Glassmorphism discreto e suporte aos 5 temas do sistema.

Por decisão explícita do usuário, todas as alterações visuais desta entrega devem ser ativadas **exclusivamente no ambiente Beta** (`beta.luisices.com.br` / `loja.beta.luisices.com.br`), mantendo Dev e Produção intactos.

## Objetivos

- Implementar a nova hierarquia visual "Visão do Dia" (Desktop e Mobile) inspirada nas duas telas do projeto Stitch `Luisices Redesign`, ativa somente quando `isVercelBetaHost()` for `true`.
- Priorizar **Urgências e entregas** (atrasados + entregas de hoje) no topo do fluxo operacional, com ação direta para abrir/tratar o pedido.
- Consolidar **Resumo financeiro**, **Esteira de produção** (`Pendentes`, `Em produção`, `Concluídos`) e **Análises + Mais vendidos** com layout responsivo sem quebrar em viewports de `360px`–`390px` nem em `1280px+`.
- Respeitar integralmente os tokens semânticos de [theme.css](../../../src/styles/theme.css) (zero cores hexadecimais soltas) e a compatibilidade com os 5 temas (`default`, `dark`, `deep-ocean`, `forest-glow`, `sunset-amber`).
- Preservar todos os fluxos operacionais existentes do Dashboard (busca, filtros, seleção em lote, criação/importação/exportação de pedidos, `visibleCards`, permissões RBAC e toasts `Sonner`).

## Fora de escopo

- Ativação do redesign em Produção (`app.luisices.com.br`) ou Dev (`dev.luisices.com.br`).
- Alteração do shell global ([Layout.tsx](../../../src/app/pages/Layout.tsx), `SidebarNavigation`, `MobileNavigation`, `TopHeader`) nesta etapa — o escopo é focado na página `Dashboard` e seus subcomponentes, preservando a navegação existente.
- Alterações de backend, Cloud Functions, regras do Firestore, contratos de API, schemas MCP ou Copiloto IA.
- Uso de dados mockados do protótipo Stitch: todos os números, pedidos e rankings devem vir dos dados reais de `OrdersContext` e `salesLedger`.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Admin / Operador autenticado no Beta | Visualiza a Visão do Dia redesenhada, filtra pedidos, trata urgências, cria/importa/exporta pedidos conforme RBAC | Respeita `hasPermission` (`orders.create`, `orders.edit`, `orders.delete`, `archivedOrders`) e `visibleCards` |
| Usuário em Dev ou Produção | Continua vendo o Dashboard clássico atual sem alteração | Não recebe classes, estilos globais nem layout exclusivo do Beta |

## Requisitos funcionais

- **RF-1 (Isolamento exclusivo Beta):** O novo layout de Visão do Dia só deve ser renderizado quando `isVercelBetaHost()` retornar `true`. Em qualquer outro host (`dev`, `app`, `localhost` sem override), o Dashboard deve renderizar exatamente o fluxo clássico atual.
- **RF-2 (Cabeçalho de boas-vindas e ações rápidas):** No Beta, exibir saudação contextual (`getGreeting()` + primeiro nome), data atual formatada em `pt-BR`, aviso de filtro de equipe ativo (quando aplicável) e ações principais (`Novo pedido`, `Importar` quando permitido, `Exportar Excel`).
- **RF-3 (Bloco prioritário — Urgências e entregas):** Exibir no topo do conteúdo principal do Beta o resumo de pedidos atrasados e entregas de hoje/próximas (`deliveryAlertDays`), com badges semânticos (crítico/atenção), lista resumida dos itens prioritários com botão de ação direta (`Tratar` / abrir `OrderDetailsDialog`) e atalho para a lista completa de pedidos abaixo. Respeitar `visibleCards` (`overdue` / `delivery`).
- **RF-4 (Resumo financeiro):** Exibir os KPIs financeiros canônicos (`Receita do mês` com `currentMonthStats.revenue` / `ledgerStats`, `Valores a receber` com `stats.totalPending`, `Ticket médio` com `currentMonthStats.avgTicket`, além dos demais cards habilitados em `visibleCards` como `Total de Pedidos`, `Total em Aberto`, `Recebido`) em layout responsivo limpo (1+2 ou 3 colunas sem overflow).
- **RF-5 (Esteira de produção):** Exibir os 3 estágios (`Pendentes`, `Em produção`, `Concluídos`) com contagens reais (`stats.pending`, `stats.inProgress`, `stats.completed`) e, no Desktop, prévia dos principais pedidos ativos em cada estágio com clique direto para detalhes.
- **RF-6 (Análises e Mais vendidos):** Exibir o gráfico semanal (`ordersPerWeek` via `ChartContainer`/Recharts) e o ranking `stats.topProducts` lado a lado no Desktop (`lg:grid-cols-12` / `7+5`) e empilhados no Mobile, respeitando `visibleCards` (`weeklyChart`, `statusChart`, `topProducts`).
- **RF-7 (Preservação da lista operacional de pedidos):** Manter abaixo dos blocos de Visão do Dia toda a barra de busca, filtros de status/pagamento, ações em massa (`DashboardBulkBar`), lista/grid de `OrderCard` e diálogos (`OrderDetailsDialog`, `NewOrderDialog`, `ImportOrdersDialog`).

## Critérios de aceitação

- **CA-1 (RF-1):** Dado acesso via `app.luisices.com.br` ou `dev.luisices.com.br`, quando o Dashboard é carregado, então o DOM e o layout clássico permanecem idênticos ao comportamento anterior, sem CSS global de override.
- **CA-2 (RF-1, RF-2, RF-3):** Dado acesso via `beta.luisices.com.br`, quando o Dashboard carrega em Desktop (`>= 1024px`) ou Mobile (`360px`–`390px`), então o bloco de Urgências e Entregas aparece acima do Resumo Financeiro e sem overflow horizontal.
- **CA-3 (RF-3, RF-4, RF-5, RF-6):** Dado um conjunto real de pedidos e `currentMonthStats`, quando o usuário visualiza o Dashboard no Beta, então todos os valores financeiros, contagens da esteira, gráfico e mais vendidos refletem os dados reais (sem valores estáticos do protótipo Stitch) e respeitam `visibleCards`.
- **CA-4 (Design System & Temas):** Dado qualquer um dos 5 temas (`default`, `dark`, `deep-ocean`, `forest-glow`, `sunset-amber`), quando o usuário alterna o tema no Beta, então todos os cards, textos, bordas e gráficos usam variáveis semânticas de `theme.css` sem cores hexadecimais hardcoded e os toasts `Sonner` permanecem visíveis no topo/canto sem serem deslocados ou sobrepostos.

## Requisitos não funcionais e integridade

- **Segurança/privacidade:** Nenhuma alteração em regras do Firestore, tokens ou permissões RBAC; ações respeitam `isAdmin` e `hasPermission`.
- **Integridade/idempotência:** Cálculos financeiros continuam usando exclusivamente `currentMonthStats`, `ledgerStats` e `stats` já computados em `Dashboard.tsx`.
- **Acessibilidade/desempenho/observabilidade:** Alvos de toque mínimos (`min-h-[44px]`) no mobile para ações interativas, contraste adequado em todos os 5 temas e sem CSS `!important` que quebre grids ou `Sonner`.
- **Compatibilidade de API/dados:** Zero alteração em contratos de API, Firestore ou `localStorage`.

## Erros e casos-limite

- **Sem pedidos ou `ledgerLoading`:** Exibir `Skeleton` nos valores mensais durante carregamento e estados vazios claros quando não houver atrasos, entregas de hoje ou `topProducts`.
- **Preferências de usuário (`visibleCards`):** Se o usuário ocultou algum card em Configurações, o bloco correspondente no Beta também deve respeitar `visibleCards`.
- **Viewports estreitos (`360px`):** Números monetários com `tabular-nums` e `min-w-0` para evitar quebra ou overflow horizontal.

## Dados e contratos afetados

- Nenhum schema Firestore, Cloud Function ou endpoint HTTP afetado. Apenas camada de apresentação em `src/app/pages/Dashboard.tsx` e novo componente isolado de apresentação Beta.

## Impacto na documentação

- **Guias/specs existentes revisados:** [specs/README.md](../../README.md), [specs/features/README.md](../README.md), [luisices-design-system](../../../.agents/skills/luisices-design-system/SKILL.md).
- **Documentação que precisará ser atualizada:** [specs/features/README.md](../README.md) (catálogo da spec) e registro de evidências ao concluir a implementação.
- **Índices, exemplos, comandos ou links afetados:** apenas a entrada desta spec em `specs/features/README.md`.
- **Impacto no Copiloto (Gemini):** Não impactado — nenhuma alteração em prompts, ferramentas MCP internas do Copiloto, permissões, dados ou na `AiCopilotSheet`.
- **Impacto no MCP/ChatGPT:** Não impactado — nenhuma alteração em `functions/mcp/`, schemas OpenAPI, escopos OAuth, tenant ou idempotência.
- **Diferenças de comportamento Copiloto/MCP a preservar ou alterar:** Não aplicável (mudança puramente de UI do Dashboard no frontend Beta).

## Decisões e dúvidas

- **Confirmado:** Alteração restrita ao Beta via `isVercelBetaHost()` ([betaHost.ts](../../../src/app/utils/betaHost.ts)).
- **Confirmado:** Proibido usar `!important` em CSS global para grids KPI ou regras que afetem `.toaster` / `Sonner` (lição do rollback `3910c79`).
- **Proposto:** Isolar a nova apresentação em um componente dedicado (ex.: `src/app/components/dashboard/BetaDashboardView.tsx`) recebendo props já computadas de `Dashboard.tsx`, mantendo toda a lógica de dados, filtros e dialogs em `Dashboard.tsx`.
- **Em aberto:** Nenhuma dúvida bloqueante para iniciar a implementação após aprovação do plano.

## Validação

- `npm run typecheck`
- `npm test -- src/app/utils/__tests__/beta-host.test.ts` (e suíte unitária pertinente)
- Inspeção de tokens CSS (garantir ausência de cores hexadecimais soltas nos novos arquivos)
- Validação visual autenticada em `beta.luisices.com.br` (Desktop e Mobile, múltiplos temas e toasts Sonner) após publicação em Beta.

## Evidências de conclusão

- Implementação local concluída (`BetaDashboardView.tsx`, `betaHost.ts`, `Dashboard.tsx`, `sonner.tsx`, `SidebarNavigation.tsx`, `TopHeader.tsx`, `MobileNavigation.tsx`), sem commit/deploy.
- `rg -n "#[0-9a-fA-F]{3,8}" ...` -> `NO_RAW_HEX_FOUND`.
- `npm run typecheck` -> exit code `0`.
- `./node_modules/.bin/vitest run tests/unit/beta-host.test.ts tests/unit/beta-dashboard-view.test.tsx --reporter=verbose` -> **2 arquivos, 5 testes passaram** (`5/5`).
- Pendente: validação visual local pelo usuário (`?betaRedesign=1`) e posterior publicação/validação no Beta.
