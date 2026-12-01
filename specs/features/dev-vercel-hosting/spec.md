# Paridade de Functions Vercel e rollback Firebase para Dev/Beta

- **ID:** `dev-vercel-hosting`
- **Status:** Em andamento
- **Responsável:** Luisices
- **Atualizado em:** 2026-11-30
- **Referências:** `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `.github/workflows/deploy-vercel-dev.yml`, `.github/workflows/deploy-vercel-beta.yml`, `.github/workflows/deploy-dev.yml`, `vercel.json`

## Problema e contexto

Antes desta mudança, Beta e Dev usavam o mesmo projeto Vercel `luisices`; cada deploy em `develop` podia substituir a publicação Beta. O projeto separado `luisices-dev` foi criado para isolar deploys. O domínio `dev.luisices.com.br` será transferido entre projetos Vercel sem alterar registros DNS. O DNS atual ainda mantém Dev no Firebase Hosting e possui um MX para recebimento de e-mails.

## Objetivos

- Manter projetos Vercel distintos: `luisices` para Beta e `luisices-dev` para Dev.
- Publicar Dev automaticamente a partir de `develop`, com frontend e Functions no projeto separado `luisices-dev`.
- Manter Dev e Beta separados como projetos/deploys Vercel, com paridade das rotas Functions selecionadas.
- Permitir retorno operacional ao GCP/Firebase pelo controle global de backend e pelos gateways Cloudflare.
- Exigir promoção manual de um SHA completo de `develop` para atualizar Beta.
- Transferir `dev.luisices.com.br` ao projeto Dev sem alterar Cloudflare DNS; manter Firebase Hosting por padrão até um corte validado.
- Manter os backends Vercel e GCP usando o mesmo projeto/dados Firebase Dev, sem duplicar ou migrar dados.

## Fora de escopo

- Alterar registros DNS, nameservers ou o MX de e-mail.
- Migrar dados, Storage, Cloud Functions ou o MCP/OAuth público Dev para outra base.
- Alterar o hostname/DNS público antes de validação e aprovação.
- Migrar produção ou `loja.dev.luisices.com.br`.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| GitHub Actions (deploy Vercel Dev) | Publicar frontend e `/api` em `luisices-dev` com token exclusivo; provisionar variáveis seguras; autorizar host no Firebase Auth | Não altera DNS nem modifica o projeto Beta; não publica Cloudflare nem Firebase Functions |
| GitHub Actions (promoção Vercel Beta) | Promover manualmente um SHA de `develop` em `luisices` | Exige dispatch manual e SHA válido no histórico de `develop`; não é disparado pelo deploy Dev |
| GitHub Actions (deploy Firebase Dev) | Publicar frontend no Firebase quando o provedor configurado não for `vercel`; publicar demais recursos conforme seus jobs | `DEV_FRONTEND_HOSTING_PROVIDER=vercel` pula somente o job de Hosting |
| Operador do domínio | Alterar o CNAME Dev manualmente após validação e aprovação operacional | Esta implementação não realiza essa alteração |

## Requisitos funcionais

- **RF-1:** Deploys Dev devem usar explicitamente `luisices-dev`, sem associar aliases Beta nem chamar APIs Cloudflare.
- **RF-2:** O projeto Dev publica as mesmas rotas `/api` selecionadas e o MCP/OAuth Vercel previstos para Beta, sem compartilhar deploy/aliases entre projetos.
- **RF-3:** `dev.luisices.com.br` deve estar associado somente a `luisices-dev`; `luisices-dev.vercel.app` serve como origem de validação sem corte DNS; a pipeline não altera DNS.
- **RF-4:** O workflow Beta só pode publicar por dispatch manual com SHA completo e ancestral de `develop`; deploy Dev não deve dispará-lo.
- **RF-5:** O Firebase Auth deve autorizar domínio Dev e URL Vercel Dev sem remover domínios existentes.
- **RF-6:** O workflow Firebase mantém Hosting por padrão e, com `DEV_FRONTEND_HOSTING_PROVIDER=vercel`, pula somente esse job.
- **RF-7:** A allowlist de telemetria Dev só entra na build `luisices-dev`; as chamadas Vercel passam pelo gateway `api.dev` e mantêm fallback para GCP.
- **RF-8:** `globalMode=gcp` retorna todas as rotas do frontend Dev/Beta ao Firebase Functions; `VERCEL_API_ROUTING_ENABLED=false` nos Workers Dev/Beta interrompe o proxy Vercel e restaura MCP público ao GCP. O rollback Beta preserva o issuer/resource OAuth `https://api.beta.luisices.com.br` por contexto autenticado da requisição, sem compartilhar estado global com Dev.
- **RF-9:** O domínio Dev pode voltar ao Firebase Hosting restaurando o CNAME previamente registrado, sem modificar MX; deploy Firebase Hosting pode ser reativado por `DEV_FRONTEND_HOSTING_PROVIDER=firebase`.
- **RF-10:** Antes do corte DNS, o Worker `functions-dev` só encaminha rotas Vercel quando o cabeçalho `Origin` é exatamente `https://luisices-dev.vercel.app`; chamadas de `https://dev.luisices.com.br` e sem `Origin` não chegam à Vercel e conservam o fallback GCP. Origens fora da allowlist CORS continuam negadas. DNS e Worker Beta permanecem inalterados.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** A pipeline vincula o projeto Vercel Dev, sincroniza variáveis necessárias e constrói/publica frontend, Functions e rotas MCP/OAuth do repositório.
- **CA-2 (RF-3):** A associação Vercel foi confirmada somente em `luisices-dev`; `api.dev` pode usar a origem estável `luisices-dev.vercel.app`; o workflow não muda DNS.
- **CA-3 (RF-4):** O workflow Beta só possui `workflow_dispatch` e valida SHA completo, checkout correspondente e ancestralidade em `develop`.
- **CA-4 (RF-5):** Firebase Auth recebe domínios novos por união com os atuais, sem apagar entradas.
- **CA-5 (RF-6):** Firebase Hosting continua ativo por padrão; a variável condiciona somente esse job.
- **CA-6 (RF-7/RF-8):** `VITE_VERCEL_DEV_HOSTS` só entra na build Dev; fallback GCP permanece disponível no cliente e nos Workers.
- **CA-7 (RF-8/RF-9):** Runbook documenta rollback imediato do tráfego, restauração do frontend Firebase e limitações/gates de domínio, sem exigir remoção de dados ou recursos.
- **CA-8 (RF-10):** Com o canário ativo, a origem exata `https://luisices-dev.vercel.app` chega às Vercel Functions; `https://dev.luisices.com.br` recebe o sinal recuperável de fallback sem chamada upstream Vercel; requisições API sem `Origin` e tráfego MCP externo continuam no caminho GCP; origens fora da allowlist CORS são negadas.

## Requisitos não funcionais e integridade

- Segurança/privacidade: reutilizar somente secrets existentes; erros do step registram status/código, não valores de secrets. Nenhuma credencial é exposta ao cliente.
- O `Origin` delimita o canário operacional, mas não autentica a chamada; as Functions continuam exigindo segredo de borda e autenticação/autorização próprias.
- Integridade/idempotência: associação de domínio e Authorized Domains são operações repetíveis; o Firebase Auth preserva domínios existentes.
- Acessibilidade/desempenho/observabilidade: sem mudança visual; Dev publica rotas Functions equivalentes às selecionadas no Beta; telemetria usa a allowlist da build Dev.
- Compatibilidade de API/dados: contratos e dados permanecem no mesmo projeto Firebase Dev. Proteção por segredo de origem é mantida nas Functions Vercel.

## Erros e casos-limite

- `VERCEL_DEV_TOKEN` precisa ter acesso ao projeto `luisices-dev`; a pipeline falha antes do build se o secret estiver ausente.
- Sem a variável de seleção, Firebase Hosting continua ativo.
- Um CNAME ainda apontando ao Firebase significa que o domínio continuará servido pelo Firebase, mesmo com domínio associado à Vercel.
- A associação de domínio entre projetos Vercel não isola os dados Firebase usados pelos backends atuais.
- A ativação de `DEV_FRONTEND_HOSTING_PROVIDER=vercel` antes do corte de DNS pode deixar o frontend sem a publicação esperada; por isso a variável deve ser alterada apenas após validação e mudança DNS manual.

## Dados e contratos afetados

- Nenhuma coleção, campo de negócio ou schema MCP é alterado; chamadas passam a ter o gateway Vercel como opção adicional com fallback GCP.
- Configuração do canário: `VERCEL_API_ROUTING_ENABLED=true` junto de `VERCEL_API_ROUTING_ORIGINS=https://luisices-dev.vercel.app`; o domínio Firebase Dev não entra na lista.
- Configuração operacional: Vercel project IDs `luisices` e `luisices-dev`; `DEV_FRONTEND_HOSTING_PROVIDER` permanece `firebase`/ausente por padrão e só seleciona Vercel após o corte; a URL Vercel estável pode ser usada em pré-validação.
- Firebase Auth `authorizedDomains` recebe o host Dev sem remover entradas atuais.

## Impacto na documentação

- Guias/specs existentes revisados: `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md`, workflows Firebase e Vercel, `vercel.json`.
- Documentação atualizada para a separação: este guia, arquitetura, índices e catálogo de specs.
- Índices, exemplos, comandos ou links afetados: catálogo `specs/features/README.md` e índice `docs/README.md`.
- Impacto no MCP/ChatGPT: a superfície Vercel Dev passa a compartilhar paridade de handlers MCP/OAuth com Beta; no rollback GCP, `api.dev` e `api.beta` conservam issuers independentes, incluindo validação de tokens e redirect de consentimento Beta.
- Impacto no Copiloto (Gemini): a migração geral permite as mesmas ações e permissões nas Vercel Functions, com modelos, prompts, ferramentas e orçamento nos módulos compartilhados. Esta correção específica de rollback só altera o contexto MCP/OAuth; não muda execução, prompt, ferramentas ou orçamento do Copiloto.
- Impacto específico do canário: o Copiloto e a interface administrativa abertos no host Vercel podem usar as Functions Vercel; o host Firebase Dev e clientes MCP externos fora da origem exata continuam no GCP. Prompts, schemas, permissões, dados e contratos não mudam.

## Decisões e dúvidas

- **Confirmado:** projeto `luisices-dev` criado sem deploy inicial; Beta permanece no projeto `luisices`; `dev.luisices.com.br` está associado ao projeto Dev; o usuário escolheu promoção manual do Beta.
- **Confirmado pelo usuário:** validar as Functions somente pelo host `luisices-dev.vercel.app`, sem impactar `dev.luisices.com.br`.
- **Implementação proposta:** Dev publica frontend e Functions automaticamente de `develop`; Beta só atualiza por dispatch manual de SHA completo presente em `develop`.
- **Pré-condição para Beta manual:** incorporar `deploy-vercel-beta.yml` à branch padrão `main`; GitHub não habilita `workflow_dispatch` enquanto a definição estiver apenas em `develop`.
- **Em aberto:** validar o host após corte DNS e confirmar vínculo Firebase Hosting de todos os domínios Beta/Dev para rollback completo. A alteração de DNS permanece fora desta implementação.
- **Bloqueio de DNS identificado na auditoria Cloudflare (30/11/2026):** `dev.luisices.com.br` tem CNAME proxied para `luisices-dev.web.app` e MX para `receive-sae1.forge.rmta.net`; o webhook aceita destinatários `@dev.luisices.com.br`. A convivência e o provedor de recebimento devem ser resolvidos antes de substituir o CNAME por Vercel. Nenhum registro foi alterado.

## Validação

- `npm run typecheck` foi executado sem erros.
- Para o canário por origem: `npm run typecheck` e os 21 testes de `tests/unit/cloudflare-workers.test.ts` passaram; `cloudflare/api-worker/wrangler.toml` parseou com `tomllib`. `wrangler deploy --dry-run` não executa neste Termux: `workerd` informa plataforma Android arm64 não suportada. O deploy remoto deve validar a configuração em runner Linux.
- Evidências históricas do primeiro deploy estático permanecem registradas abaixo; esta alteração posterior substitui o pacote estático pela publicação de Functions e ainda precisa de pipeline própria para validação remota.
- A primeira execução revelou que `VERCEL_TOKEN` não tinha acesso ao projeto novo. O domínio foi associado via integração Vercel e confirmado em `luisices-dev`; a pipeline passou a usar o secret independente `VERCEL_DEV_TOKEN`.
- Após o cadastro do secret, a execução [46546614465](https://github.com/ccesargarcia/luisices/actions/runs/46546614465) concluiu em sucesso; deployment `dpl_AitQCKgB9T7ScxU3NxcaaJiHQQ92` ficou `READY` em `https://luisices-bn3l8um79-luisices.vercel.app`.
- `git diff --check` passou. Nenhum registro DNS foi alterado; o domínio personalizado ainda não serve a Vercel enquanto o CNAME permanecer apontando para Firebase Hosting.
- DNS não deve ser alterado nesta etapa; o MX permanece até solução de e-mail.

## Evidências de conclusão

- Projeto `luisices-dev` criado no time Vercel e domínio estável `luisices-dev.vercel.app` disponível para pré-validação sem corte DNS.
- A spec permanece “Em andamento” até validar build, workflow e domínio; o corte DNS é uma etapa posterior.
