# Separação dos projetos Vercel Beta e Dev

- **ID:** `dev-vercel-hosting`
- **Status:** Em andamento
- **Responsável:** Luisices
- **Atualizado em:** 2026-11-30
- **Referências:** `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `.github/workflows/deploy-vercel-dev.yml`, `.github/workflows/deploy-vercel-beta.yml`, `.github/workflows/deploy-dev.yml`, `vercel.json`

## Problema e contexto

Antes desta mudança, Beta e Dev usavam o mesmo projeto Vercel `luisices`; cada deploy em `develop` podia substituir a publicação Beta. O projeto separado `luisices-dev` foi criado para isolar deploys. O domínio `dev.luisices.com.br` será transferido entre projetos Vercel sem alterar registros DNS. O DNS atual ainda mantém Dev no Firebase Hosting e possui um MX para recebimento de e-mails.

## Objetivos

- Manter projetos Vercel distintos: `luisices` para Beta e `luisices-dev` para Dev.
- Publicar Dev automaticamente a partir de `develop`, somente como frontend estático, com aliases e rollback próprios.
- Exigir promoção manual de um SHA completo de `develop` para atualizar Beta.
- Transferir `dev.luisices.com.br` ao projeto Dev sem alterar Cloudflare DNS; manter Firebase Hosting por padrão até um corte validado.
- Preservar backend, APIs, MCP/OAuth e Workers nos provedores atuais nesta etapa.

## Fora de escopo

- Alterar registros DNS, nameservers ou o MX de e-mail.
- Migrar `api.dev.luisices.com.br`, Cloud Functions, MCP/OAuth, Cloudflare Worker, Storage ou dados.
- Alterar o comportamento da aplicação por hostname, rotas ou APIs Vercel.
- Migrar produção ou `loja.dev.luisices.com.br`.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| GitHub Actions (deploy Vercel Dev) | Publicar estáticos em `luisices-dev` com token exclusivo do projeto; autorizar host no Firebase Auth | Não publica `/api`; não altera domínios nem DNS nem modifica o projeto Beta |
| GitHub Actions (promoção Vercel Beta) | Promover manualmente um SHA de `develop` em `luisices` | Exige dispatch manual e SHA válido no histórico de `develop`; não é disparado pelo deploy Dev |
| GitHub Actions (deploy Firebase Dev) | Publicar frontend no Firebase quando o provedor configurado não for `vercel`; publicar demais recursos conforme seus jobs | `DEV_FRONTEND_HOSTING_PROVIDER=vercel` pula somente o job de Hosting |
| Operador do domínio | Alterar o CNAME Dev manualmente após validação e aprovação operacional | Esta implementação não realiza essa alteração |

## Requisitos funcionais

- **RF-1:** Deploys Dev devem usar explicitamente `luisices-dev`, sem associar aliases Beta nem chamar APIs Cloudflare.
- **RF-2:** A saída Dev deve conter somente arquivos estáticos e nenhum handler de `/api`, MCP ou OAuth.
- **RF-3:** `dev.luisices.com.br` deve estar associado somente a `luisices-dev`; a pipeline Dev não gerencia associações de domínio nem DNS.
- **RF-4:** O workflow Beta só pode publicar por dispatch manual com SHA completo e ancestral de `develop`; deploy Dev não deve dispará-lo.
- **RF-5:** O Firebase Auth deve autorizar domínio Dev e URL Vercel Dev sem remover domínios existentes.
- **RF-6:** O workflow Firebase mantém Hosting por padrão e, com `DEV_FRONTEND_HOSTING_PROVIDER=vercel`, pula somente esse job.
- **RF-7:** A allowlist de telemetria Dev só entra na build `luisices-dev`; o backend Dev continua no GCP.

## Critérios de aceitação

- **CA-1 (RF-1/RF-2):** `package-vercel-dev-output.mjs` gera Build Output API estático com fallback SPA; rotas `/api`, `/mcp`, `/oauth`, `/tools` e `/.well-known` retornam 404.
- **CA-2 (RF-3):** A associação Vercel foi confirmada somente em `luisices-dev`; o workflow não chama a API de domínios nem Cloudflare.
- **CA-3 (RF-4):** O workflow Beta só possui `workflow_dispatch` e valida SHA completo, checkout correspondente e ancestralidade em `develop`.
- **CA-4 (RF-5):** Firebase Auth recebe domínios novos por união com os atuais, sem apagar entradas.
- **CA-5 (RF-6):** Firebase Hosting continua ativo por padrão; a variável condiciona somente esse job.
- **CA-6 (RF-7):** `VITE_VERCEL_DEV_HOSTS` só entra na build Dev; o roteamento do backend permanece restrito ao comportamento existente.

## Requisitos não funcionais e integridade

- Segurança/privacidade: reutilizar somente secrets existentes; erros do step registram status/código, não valores de secrets. Nenhuma credencial é exposta ao cliente.
- Integridade/idempotência: associação de domínio e Authorized Domains são operações repetíveis; o Firebase Auth preserva domínios existentes.
- Acessibilidade/desempenho/observabilidade: sem mudança visual; Dev envia somente arquivos estáticos e não replica as Functions Beta; telemetria usa a allowlist da build Dev.
- Compatibilidade de API/dados: nenhum contrato ou dado é alterado. A separação de projetos Vercel não separa os dados Firebase usados pelos backends existentes.

## Erros e casos-limite

- `VERCEL_DEV_TOKEN` precisa ter acesso ao projeto `luisices-dev`; a pipeline falha antes do build se o secret estiver ausente.
- Sem a variável de seleção, Firebase Hosting continua ativo.
- Um CNAME ainda apontando ao Firebase significa que o domínio continuará servido pelo Firebase, mesmo com domínio associado à Vercel.
- A associação de domínio entre projetos Vercel não isola os dados Firebase usados pelos backends atuais.
- A ativação de `DEV_FRONTEND_HOSTING_PROVIDER=vercel` antes do corte de DNS pode deixar o frontend sem a publicação esperada; por isso a variável deve ser alterada apenas após validação e mudança DNS manual.

## Dados e contratos afetados

- Nenhuma coleção, campo de negócio, schema MCP ou API é alterado.
- Configuração operacional: Vercel project IDs `luisices` e `luisices-dev`; `DEV_FRONTEND_HOSTING_PROVIDER` permanece `firebase`/ausente por padrão e só seleciona Vercel após o corte.
- Firebase Auth `authorizedDomains` recebe o host Dev sem remover entradas atuais.

## Impacto na documentação

- Guias/specs existentes revisados: `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md`, workflows Firebase e Vercel, `vercel.json`.
- Documentação atualizada para a separação: este guia, arquitetura, índices e catálogo de specs.
- Índices, exemplos, comandos ou links afetados: catálogo `specs/features/README.md` e índice `docs/README.md`.
- Impacto no Copiloto (Gemini): não impactado; nenhuma chamada, ferramenta, permissão, orçamento ou dado muda.
- Impacto no MCP/ChatGPT: não impactado nesta etapa; endpoint, issuer OAuth, ferramentas e scopes permanecem no `api.dev` GCP.
- Diferenças de comportamento Copiloto/MCP a preservar ou alterar: preservar os fluxos atuais Dev e Beta até migração de API separada.

## Decisões e dúvidas

- **Confirmado:** projeto `luisices-dev` criado sem deploy inicial; Beta permanece no projeto `luisices`; `dev.luisices.com.br` está associado ao projeto Dev; o usuário escolheu promoção manual do Beta.
- **Implementação proposta:** Dev publica estáticos automaticamente de `develop`; Beta só atualiza por dispatch manual de SHA completo presente em `develop`.
- **Pré-condição para Beta manual:** incorporar `deploy-vercel-beta.yml` à branch padrão `main`; GitHub não habilita `workflow_dispatch` enquanto a definição estiver apenas em `develop`.
- **Em aberto:** validar o host após corte DNS; a separação do backend/dados segue fora desta alteração.
- **Bloqueio de DNS identificado na auditoria Cloudflare (30/11/2026):** `dev.luisices.com.br` tem CNAME proxied para `luisices-dev.web.app` e MX para `receive-sae1.forge.rmta.net`; o webhook aceita destinatários `@dev.luisices.com.br`. A convivência e o provedor de recebimento devem ser resolvidos antes de substituir o CNAME por Vercel. Nenhum registro foi alterado.

## Validação

- `npm run typecheck` foi executado sem erros.
- Os workflows Dev, Beta e Firebase foram analisados por parser YAML; todos passaram.
- `npm run build` e o empacotador `.vercel-dev-output` foram executados; a build exibiu seis avisos de placeholders de assets não resolvidos, que permanecem para resolução em runtime.
- A primeira execução revelou que `VERCEL_TOKEN` não tinha acesso ao projeto novo. O domínio foi associado via integração Vercel e confirmado em `luisices-dev`; a pipeline passou a usar o secret independente `VERCEL_DEV_TOKEN`.
- Após o cadastro do secret, a execução [46546614465](https://github.com/ccesargarcia/luisices/actions/runs/46546614465) concluiu em sucesso; deployment `dpl_AitQCKgB9T7ScxU3NxcaaJiHQQ92` ficou `READY` em `https://luisices-bn3l8um79-luisices.vercel.app`.
- `git diff --check` passou. Nenhum registro DNS foi alterado; o domínio personalizado ainda não serve a Vercel enquanto o CNAME permanecer apontando para Firebase Hosting.
- DNS não deve ser alterado nesta etapa; o MX permanece até solução de e-mail.

## Evidências de conclusão

- Projeto `luisices-dev` criado no time Vercel, sem publicação inicial.
- A spec permanece “Em andamento” até validar build, workflow e domínio; o corte DNS é uma etapa posterior.
