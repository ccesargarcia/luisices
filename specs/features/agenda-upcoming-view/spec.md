# Spec — Visão "Próximos" na Agenda Semanal (`agenda-upcoming-view`)

## Problema
A [Agenda Semanal](../../../src/app/pages/WeeklyCalendar.tsx) exibe apenas 1 semana fixa (segunda a domingo) nos modos **Semana** e **Apenas o dia**. No fim da semana (quinta/sexta-feira), não é possível visualizar entregas do início da semana seguinte sem trocar de período manualmente.

## Escopo
- Adicionar o modo **Próximos** ao seletor de visualização (`Semana | Apenas o dia | Próximos`), preservando os modos existentes (`adaptive`, `board`, `day`).
- No modo **Próximos**, exibir entregas futuras dentro de um horizonte selecionável (**14 dias** ou **30 dias** a partir de hoje), agrupadas por dia somente para dias com pedidos (sem dias vazios).
- Dividir a linha do tempo com marcadores de seção (`Esta semana`, `Próxima semana`, `Mais adiante`), destacando `Hoje` e `Amanhã`.
- Exibir um chip resumo clicável (`Próx. semana: X entregas`) no cabeçalho quando houver entregas na próxima semana, permitindo abrir rapidamente a visão **Próximos** ou navegar até ela.
- Exibir um botão de atalho com ícone do WhatsApp nos cartões da agenda (nos modos `Semana`, `Apenas o dia` e `Próximos`) quando `order.customerPhone` estiver preenchido, usando o template configurado do usuário (`openWhatsAppForOrder`).
- Aplicar os filtros existentes (equipe, status e tags) considerando todas as tags presentes no horizonte visível quando o modo **Próximos** estiver ativo.

## Critérios de Aceitação
- **CA-1:** O seletor de visualização exibe `Semana`, `Apenas o dia` e `Próximos`; ao selecionar `Próximos`, é exibido o seletor de horizonte `14 dias | 30 dias`.
- **CA-2:** O agrupamento por dia no modo `Próximos` inclui apenas pedidos não arquivados com `deliveryDate` entre `todayStr` e `todayStr + (horizonDays - 1)`, ordenados cronologicamente e omitindo dias sem entregas.
- **CA-3:** Cada grupo diário recebe a seção correta (`Esta semana` até domingo da semana corrente, `Próxima semana` da segunda ao domingo seguintes, e `Mais adiante` após isso no horizonte de 30 dias).
- **CA-4:** Os filtros de status e tags filtram os cards exibidos no modo `Próximos`, e o dropdown de tags lista as tags únicas do horizonte visível.
- **CA-5:** Nenhum contrato de backend, regra de segurança ou IA (Copiloto/MCP) é alterado.

## Impacto em IA
- **Copiloto (Gemini) e MCP/ChatGPT:** sem impacto; mudança estritamente visual/frontend sobre os pedidos já carregados por `useFirebaseOrders`.
