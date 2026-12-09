# Datas civis em notificações de pedidos

- **ID:** `order-notification-business-date`
- **Status:** Implementado na branch `fix/order-notification-sao-paulo-date`; revisão e validação remota pendentes.
- **Base:** `main` em `6273c745c2d3d18df31aabe3654bf5f43e6768ad`.
- **Fluxo:** revisar e integrar este patch isolado em `main`; depois sincronizar o mesmo patch com `develop`.
- **Escopo:** avisos de pedidos atrasados, entregas de hoje/amanhã, prazo de entrega em mensagens do pedido e cálculos/validade exibidos nos cards de orçamento.
- **Não altera:** esquema Firestore, valores existentes, timezone de timestamps `createdAt`/`updatedAt`, regras ou contratos de API.

## Causa confirmada

`orders.deliveryDate` é uma data civil no formato `AAAA-MM-DD`, persistida como string. As Rules exigem esse tipo e validam calendário; as telas e serviços também tipam esse campo como string. Firestore não oferece configuração de fuso horário por coleção/campo. Em `NotificationBell`, `new Date('AAAA-MM-DD')` transforma a data em meia-noite UTC; no Brasil isso corresponde à noite do dia anterior e faz uma entrega de hoje aparecer como atrasada.

## Comportamento definido

- Comparar datas civis pelo calendário do negócio em `America/Sao_Paulo`, independentemente do fuso configurado no dispositivo.
- Usar aritmética de dias civis, não duração de 24 horas entre instantes.
- Continuar armazenando `deliveryDate` e `validUntil` como strings sem conversão ou migração de dados.
- Usar formatação de data civil também ao compor mensagem do pedido e exibir validade/prazo em cards relevantes.
- Horários reais como `createdAt`/`updatedAt` continuam sendo instantes Firestore e são exibidos no fuso local.

## Integrações

Copiloto/Gemini e MCP/ChatGPT não são afetados: ferramentas, argumentos, escopos, persistência e respostas não mudam. As rotas de validação que usam `00:00Z` permanecem apenas como validação round-trip da forma da data e não persistem um timestamp.

## Critérios de aceitação

- Uma entrega `2026-12-09` às 23:59 de São Paulo não é atrasada, mesmo que a data UTC já seja `2026-12-09`.
- À meia-noite de São Paulo, a mesma entrega passa a ser “hoje”; a data anterior fica atrasada em um dia.
- Datas inválidas não produzem notificações.
- Testes de regressão e `npm run typecheck` passam.
- A integração em `main` contém somente este patch; em seguida, o patch é sincronizado com `develop`. Não incluir outras mudanças da `develop` na entrega de produção.
