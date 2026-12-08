# Tarefas

- [x] Validar schemas e alinhar clientes e pagamentos.
- [x] Alinhar insumos e precificação.
- [x] Implementar catálogo interno, loja e pedidos públicos com RBAC e transações.
- [x] Sincronizar escopos, schemas, OAuth e UI; avaliar widgets.
- [x] Atualizar documentação MCP e revisar impacto no Copiloto.
- [x] Executar typecheck, lint, suíte unitária e revisar o diff antes do commit e PR.
- [x] Reaplicar o visual mobile aprovado aos widgets de criação/edição de pedido.
- [x] Adicionar widgets de orçamento e pagamento usando escopos existentes e confirmação no servidor.
- [x] Preservar o ID do documento do orçamento nas edições, restaurar os dados ao retornar da prévia e versionar o URI do widget como v4.
- [x] Preservar objetos e cores de tags em edições de orçamento; manter o ID do pedido no fluxo de pagamento e versionar os widgets de orçamento/pagamento como v5/v4 após review.
- [x] Aceitar strings e objetos `{ name, color }` na validação MCP de tags de `update_quote`; cobrir a chamada real `tools/call` com tags existentes.
- [x] Atualizar referências de ferramentas/recursos na documentação e manter as expectativas existentes do catálogo MCP sincronizadas.
- [x] Validar sintaxe JavaScript dos módulos de widget e executar `npm run typecheck`.
- [x] Alinhar os widgets às diretrizes atuais do ChatGPT Apps: tema do host, modos inline/tela cheia e versão dos URIs para atualização do cache.
- [x] Exibir `query_orders_view` em cartões responsivos de leitura, com o escopo `orders:read` existente e fallback textual/estruturado.
- [x] Forçar altura mínima dos campos e botões dos widgets para manter legibilidade no CSS do host; versionar os URIs visuais.
- [x] Publicar em Dev; workflows Firebase Functions, Vercel, Worker de preview e purge de cache MCP concluíram.
- [ ] Revisar no ChatGPT mobile os formulários e a lista de pedidos, incluindo tema, dimensões, confirmação, truncamento, status e visibilidade financeira por escopo.
