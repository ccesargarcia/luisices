# Tarefas — security-financial-write-authorization

- [x] **T1 — Provar o cenário:** reproduzir com dados sintéticos no Firestore Emulator escrita direta de ledger e agregados sem autorização.
- [x] **T2 — Mapear caminhos legítimos:** localizar soft delete, atualizações do ledger, backfill, estatísticas e rotas GCP/Vercel.
- [x] **T3 — Implementar core transacional:** validar sessão, tenant e permissão; sincronizar soft delete, ledger e totais do cliente atomicamente.
- [x] **T4 — Ajustar Rules:** restringir leitura/escrita de ledger, resumos mensais e agregados de clientes.
- [x] **T5 — Cobrir regressões:** adicionar testes de idempotência do delete e ataques diretos às Rules.
- [x] **T6 — Validar localmente:** `npm run typecheck`, suíte unitária (217 arquivos, 2051 aprovados, 1 ignorado), teste do dispatcher (8/8), `npm run test:integration` (exit code 0), lint de 118 arquivos de Functions e `git diff --check` passaram. A suíte focada de Rules/core passou 126 casos após incluir teste positivo do proprietário autorizado. O log do Emulator registra esgotamento do limite CEL em algumas tentativas negativas de atualização do ledger; elas foram recusadas, mas o motivo específico da recusa não fica comprovado por essas avaliações.
- [x] **T7 — PR e revisão:** PR [#323](https://github.com/ccesargarcia/luisices/pull/323) aberta para `develop`; CodeQL e PR Fast Checks passaram, e o review automático do Codex concluiu sem apontamentos no commit `167fd98`. Sem merge ou deploy nesta etapa.
