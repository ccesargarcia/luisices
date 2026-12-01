# Tarefas — mcp-order-origin-notification

- [x] **T1 — RF-1/CA-1/CA-2:** derivar a classe da credencial validada para OAuth ChatGPT, chave API e demais OAuth.
  - Evidência: `functions/mcp/auth.js`, `functions/mcp/oauth.js`, `functions/mcp/endpoint.js`.
- [x] **T2 — RF-2/CA-2:** propagar a origem no contexto MCP e persistir nos documentos de pedido e ledger.
  - Evidência: caminhos REST/OpenAPI e JSON-RPC em `functions/mcp/endpoint.js`; transação em `functions/ai/tools.js`.
- [x] **T3 — RF-3/CA-3/CA-4:** distinguir o texto do popup pelo campo persistido e remover inferência por tags.
  - Evidência: `src/contexts/OrdersContext.tsx` e tipos em `src/app/types.ts`.
- [x] **T4 — Validação:** executar `npm run typecheck` e revisar o diff completo.
  - Evidência: `npm run typecheck` passou; `git diff --check` passou. Suíte de testes não executada.
- [x] **T5 — Revisão documental e impacto de IA:** atualizar guias e registrar os impactos distintos em Copiloto e MCP.
  - Evidência: `docs/INTEGRACAO_CHATGPT_MCP.md`, `docs/FUNCIONALIDADES.md` e esta spec.
- [x] **T6 — Fechamento:** registrar o estado local, deploys pendentes por ambiente e validação visual pendente.
  - Evidência: alteração permanece local em `develop`; sem commit, push, deploy ou validação visual. Beta e Dev precisam publicar o SHA pelos fluxos próprios.
