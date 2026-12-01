# Tarefas — separação Vercel Beta/Dev

- [x] **T1 — Projetos:** criar o projeto Vercel `luisices-dev`, sem deployment inicial; manter `luisices` para Beta.
  - Evidência: Vercel project ID `prj_a1dCjXw70P6ivtIc81ic6QY487wI`; `latestDeployment=null` na criação.
- [x] **T2 — Política de release:** Dev automático em `develop`, Beta somente por promoção manual de commit SHA.
  - Evidência: escolha explícita do usuário “Beta manual”.
- [x] **T3 — Primeiro deploy estático Dev:** criar empacotador Build Output API e novo workflow dirigido a `luisices-dev` (escopo inicial, agora substituído por T9 para Functions).
  - Evidência: script `scripts/package-vercel-dev-output.mjs`; typecheck, parser YAML e empacotamento local passaram.
- [x] **T4 — Separar workflow Beta:** mover pipeline Beta para `deploy-vercel-beta.yml`, retirar domínio Dev e limitar gatilho a `workflow_dispatch` com validação do SHA.
  - Evidência: workflow Beta manual validado pelo parser YAML; os deploys Vercel automáticos por Git permanecem desativados em `vercel.json`.
- [x] **T5 — Transferência do domínio:** remover `dev.luisices.com.br` do projeto Beta e associar ao Dev sem tocar DNS.
  - Evidência: consulta remota de projetos mostrou o domínio ausente de `luisices` e associado/validado em `luisices-dev`; nenhum registro DNS foi alterado.
- [x] **T6 — CI e deploy Dev:** cadastrar `VERCEL_DEV_TOKEN`, executar pipeline e verificar deployment READY/URL.
  - Evidência: workflow [46546614465](https://github.com/ccesargarcia/luisices/actions/runs/46546614465) passou; deployment `dpl_AitQCKgB9T7ScxU3NxcaaJiHQQ92` está `READY` em `https://luisices-bn3l8um79-luisices.vercel.app`.
- [x] **T7 — Separação de projetos e releases:** documentação inicial de deploys Beta/Dev e política Beta manual.
- [ ] **T8 — Fechamento operacional:** manter Firebase Hosting até resolver MX/corte DNS; atualizar evidências depois da pipeline.
- [ ] **T9 — Paridade de Functions Dev:** publicar frontend, `/api`, MCP e OAuth no projeto isolado `luisices-dev`; rotear chamadas via `api.dev`; manter projeto Beta e dados compartilhados.
- [ ] **T10 — Rollback GCP/Firebase:** manter switch global GCP e switches Worker Dev/Beta, documentar e validar retorno de chamadas, MCP/OAuth e Hosting; DNS permanece inalterado nesta entrega.
  - Implementado nesta revisão: fallback Beta ao GCP preserva issuer/resource OAuth `api.beta`, URLs de desafio e base pública de OpenAPI por indicação autenticada da requisição; Workers Beta e Dev descartam esse cabeçalho quando enviado pelo cliente. Documentação detalha a sequência completa de Hosting/Functions/GCP. A validação remota e o corte/retorno DNS continuam pendentes.
