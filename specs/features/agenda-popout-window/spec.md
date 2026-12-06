# Spec — Agenda em Nova Janela e Ocultação de Valores (`agenda-popout-window`)

## Problema
No dia a dia do ateliê, é útil deixar a Agenda Semanal aberta em uma segunda janela/monitor ou tablet de bancada enquanto a janela principal permanece livre para cadastros e atendimentos. Além disso, em ambientes visíveis para equipe ou clientes, valores financeiros (`R$`) exibidos nos cartões devem poder ser ocultados rapidamente.

## Escopo
- Adicionar rota protegida dedicada `/agenda/janela` fora do `<Layout />` (sem barra lateral), mantendo `ProtectedRoute`, `PermissionRoute` (`orders.view`) e aplicação de tema do usuário (`applyColorTheme`).
- Adicionar botão **Nova janela** na [Agenda Semanal](../../../src/app/pages/WeeklyCalendar.tsx), abrindo `/agenda/janela` via `window.open` com os parâmetros atuais (`view`, `horizon`) e fallback para navegação na aba atual caso bloqueado.
- Criar o hook compartilhado [useHideFinancialValues.ts](../../../src/hooks/useHideFinancialValues.ts) persistido em `localStorage` e sincronizado em tempo real entre janelas/abas (`storage` + `CustomEvent`).
- Adicionar botão **Ocultar valores / Mostrar valores** na Agenda Semanal (normal e destacada) e aplicar a máscara `R$ •••••` em todos os cartões/listas que exibem valores monetários de pedidos ([WeeklyCalendar.tsx](../../../src/app/pages/WeeklyCalendar.tsx), [OrderCard.tsx](../../../src/app/components/OrderCard.tsx), [OrderTable.tsx](../../../src/app/components/OrderTable.tsx)).

## Critérios de Aceitação
- **CA-1:** A rota `/agenda/janela` renderiza `WeeklyCalendar` em modo `standalone` sem sidebar, respeitando autenticação, permissão `orders.view` e tema visual configurado.
- **CA-2:** O botão **Nova janela** preserva `view` e `horizon` na URL ao abrir `/agenda/janela`; no modo `standalone`, é exibido botão para retornar ao painel (`/agenda`).
- **CA-3:** Ao ativar **Ocultar valores**, os valores monetários (`R$ ...`) são mascarados para `R$ •••••` no resumo da agenda e nos cartões de pedidos (`WeeklyCalendar`, `OrderCard`, `OrderTable`), sincronizando automaticamente entre a janela principal e a janela destacada.
- **CA-4:** Nenhum contrato de backend, regra de segurança ou IA (Copiloto/MCP) é alterado.

## Impacto em IA
- **Copiloto (Gemini) e MCP/ChatGPT:** sem impacto; alteração estritamente de interface e roteamento local no frontend.
