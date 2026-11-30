# Preparação do frontend Dev na Vercel

- **ID:** `dev-vercel-hosting`
- **Status:** Em andamento
- **Responsável:** Luisices
- **Atualizado em:** 2026-11-30
- **Referências:** `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `.github/workflows/deploy-vercel-dev.yml`, `.github/workflows/deploy-dev.yml`, `vercel.json`

## Problema e contexto

O projeto Vercel já publica em paralelo a aplicação construída com as credenciais Firebase de Dev, e `dev.luisices.com.br` já foi associado ao projeto pela CLI. O DNS segue apontando para a infraestrutura atual. O workflow Vercel associa automaticamente domínios Beta e atualiza os respectivos CNAMEs Cloudflare; adicionar Dev àquele bloco poderia trocar o tráfego sem validação. Além disso, o workflow Firebase continuaria publicando Hosting depois de uma eventual migração.

## Objetivos

- Garantir de forma idempotente a associação de `dev.luisices.com.br` ao projeto Vercel sem alterar DNS.
- Autorizar o host Dev no Firebase Auth pela sincronização já realizada pelo workflow Vercel.
- Manter Firebase Hosting como padrão e permitir que seja desativado por uma variável explícita somente após o corte DNS validado.
- Preservar backend, APIs, MCP/OAuth, Cloudflare Worker Dev e produção nos provedores atuais nesta etapa.

## Fora de escopo

- Alterar registros DNS, publicar ou promover um deployment, ou alterar nameservers.
- Migrar `api.dev.luisices.com.br`, Cloud Functions, MCP/OAuth, Cloudflare Worker, Storage ou dados.
- Alterar o comportamento da aplicação por hostname, rotas ou APIs Vercel.
- Migrar produção ou `loja.dev.luisices.com.br`.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| GitHub Actions (deploy Vercel) | Associar `dev.luisices.com.br` ao projeto Vercel e adicioná-lo aos domínios autorizados no Firebase Auth | Não altera DNS para Dev; usa secrets já existentes; o bloco de DNS continua limitado ao Beta |
| GitHub Actions (deploy Firebase Dev) | Publicar frontend no Firebase quando o provedor configurado não for `vercel`; publicar demais recursos conforme seus jobs | `DEV_FRONTEND_HOSTING_PROVIDER=vercel` pula somente o job de Hosting |
| Operador do domínio | Alterar o CNAME Dev manualmente após validação e aprovação operacional | Esta implementação não realiza essa alteração |

## Requisitos funcionais

- **RF-1:** O workflow Vercel deve garantir a associação de `dev.luisices.com.br` ao projeto detectado, tratando associação já existente como sucesso e falha real como erro do job.
- **RF-2:** A sincronização de domínios autorizados do Firebase Auth deve incluir `dev.luisices.com.br`.
- **RF-3:** O workflow Vercel não deve incluir Dev na lista usada para atualizar DNS Cloudflare dos domínios Beta.
- **RF-4:** O workflow Firebase deve publicar Hosting se `DEV_FRONTEND_HOSTING_PROVIDER` estiver ausente ou não for exatamente `vercel`; com `vercel`, deve pular apenas Hosting, mantendo Functions, regras e índices sujeitos às condições próprias.
- **RF-5:** O frontend Vercel permanece apontado ao Firebase `luisices-dev`; APIs, autenticação MCP e Worker Dev continuam nos destinos atuais até uma spec e rollout específicos.
- **RF-6:** A build Vercel deve reconhecer `dev.luisices.com.br` como host de frontend Vercel para telemetria, sem alterar a elegibilidade do Dev no roteamento backend. Builds Firebase não recebem a allowlist de host Dev.

## Critérios de aceitação

- **CA-1 (RF-1):** O step consulta primeiro o domínio no projeto; se não existir, tenta adicioná-lo. Em conflito, só aceita sucesso quando a consulta confirma associação ao mesmo projeto. Não chama API de DNS.
- **CA-2 (RF-2):** A saída `domains` usada no step de Authorized Domains inclui o host Dev.
- **CA-3 (RF-3):** A lista `customDomains` do step Cloudflare contém somente os hosts Beta existentes.
- **CA-4 (RF-4):** O job `deploy-frontend` é condicionado à variável `DEV_FRONTEND_HOSTING_PROVIDER`; os outros jobs não dependem dela.
- **CA-5 (RF-5):** Não há alteração em DNS, Worker Dev, Functions, rotas MCP, domínio `api.dev` ou produção.
- **CA-6 (RF-6):** `VITE_VERCEL_DEV_HOSTS` é injetada somente pelo workflow Vercel; telemetria usa o host reconhecido, enquanto `resolveEffectiveProvider` continua aceitando apenas Beta para Vercel.

## Requisitos não funcionais e integridade

- Segurança/privacidade: reutilizar somente secrets existentes; erros do step registram status/código, não valores de secrets. Nenhuma credencial é exposta ao cliente.
- Integridade/idempotência: associação de domínio e Authorized Domains são operações repetíveis; o Firebase Auth preserva domínios existentes.
- Acessibilidade/desempenho/observabilidade: sem mudança visual; a telemetria Vercel é montada apenas no host da Vercel identificado pela allowlist de build.
- Compatibilidade de API/dados: nenhum contrato, dado ou endpoint é alterado; Firebase Hosting e Vercel permanecem paralelos até o corte.

## Erros e casos-limite

- Token Vercel inválido ou domínio associado a outra equipe/projeto deve falhar claramente no step de associação.
- Sem a variável de seleção, Firebase Hosting continua ativo.
- Um CNAME ainda apontando ao Firebase significa que o domínio continuará servido pelo Firebase, mesmo com domínio associado à Vercel.
- A ativação de `DEV_FRONTEND_HOSTING_PROVIDER=vercel` antes do corte de DNS pode deixar o frontend sem a publicação esperada; por isso a variável deve ser alterada apenas após validação e mudança DNS manual.

## Dados e contratos afetados

- Nenhuma coleção, campo de negócio, schema MCP ou API é alterado.
- Configuração operacional: GitHub repository variable `DEV_FRONTEND_HOSTING_PROVIDER` (`firebase`/ausente por padrão; `vercel` para selecionar Vercel após o corte).
- Firebase Auth `authorizedDomains` recebe o host Dev sem remover entradas atuais.

## Impacto na documentação

- Guias/specs existentes revisados: `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md`, workflows Firebase e Vercel, `vercel.json`.
- Documentação que precisará ser atualizada: este guia, arquitetura, índice e catálogo de specs foram alinhados à preparação sem DNS.
- Índices, exemplos, comandos ou links afetados: catálogo `specs/features/README.md` e índice `docs/README.md`.
- Impacto no Copiloto (Gemini): não impactado; nenhuma chamada, ferramenta, permissão, orçamento ou dado muda.
- Impacto no MCP/ChatGPT: não impactado nesta etapa; endpoint, issuer OAuth, ferramentas e scopes permanecem no `api.dev` GCP.
- Diferenças de comportamento Copiloto/MCP a preservar ou alterar: preservar os fluxos atuais Dev e Beta até migração de API separada.

## Decisões e dúvidas

- **Confirmado:** o projeto Vercel é publicado pela branch `develop`; a build usa credenciais Firebase de Dev; o domínio Dev já foi associado via CLI; o DNS não foi alterado.
- **Proposto e implementado localmente:** `DEV_FRONTEND_HOSTING_PROVIDER=vercel` será a chave de seleção exclusiva do Hosting após o corte; sem ela Firebase Hosting permanece padrão. `VITE_VERCEL_DEV_HOSTS` distingue a build Vercel da Firebase no host Dev sem mudar o backend selecionado.
- **Em aberto:** validar build/rotas/auth no domínio com DNS apontado à Vercel e decidir se APIs Dev serão migradas para Vercel/Worker em uma etapa posterior.
- **Bloqueio de DNS identificado na auditoria Cloudflare (30/11/2026):** `dev.luisices.com.br` tem CNAME proxied para `luisices-dev.web.app` e MX para `receive-sae1.forge.rmta.net`; o webhook aceita destinatários `@dev.luisices.com.br`. A convivência e o provedor de recebimento devem ser resolvidos antes de substituir o CNAME por Vercel. Nenhum registro foi alterado.

## Validação

- `npm run typecheck` foi executado e terminou sem erros.
- `git diff --check` foi executado e terminou sem erros; workflows revisados estaticamente.
- Não executar deploy, testes automatizados ou alteração DNS nesta etapa.

## Evidências de conclusão

- Implementação local concluída para associação idempotente, inclusão no Firebase Auth, seletor de Hosting e documentação; typecheck e `git diff --check` aprovados.
- Nenhum deployment, operação de DNS, alteração de Worker ou validação remota foi feita nesta etapa.
