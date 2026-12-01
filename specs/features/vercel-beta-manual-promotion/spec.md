# Promoção manual do Beta na Vercel

- **ID:** `vercel-beta-manual-promotion`
- **Status:** Em andamento (sincronização da implementação para `develop`)
- **Responsável:** Não definido
- **Atualizado em:** 2026-11-30
- **Referências:** PR #195; `.github/workflows/deploy-vercel-beta.yml`; `docs/DEPLOYMENT_RELEASE_FLOW.md`; `.github/SETUP_SECRETS.md`

## Problema e contexto

O Beta precisa de deploy separado do fluxo automático de Dev para validar a migração da hospedagem; a separação não inclui o backend Firebase nesta etapa. A primeira versão do workflow combinava o deploy com alterações de DNS/domínios, sincronização de secrets e edição de domínios autorizados do Firebase Auth, ampliando o efeito de uma promoção manual.

## Objetivos

- Publicar manualmente no projeto Vercel Beta um SHA aprovado e pertencente ao histórico atual de `develop`.
- Limitar os efeitos externos ao deployment Production do projeto Beta já configurado.
- Bloquear a publicação até o ambiente Production conter um marcador Beta revisado pelo operador.

## Fora de escopo

- Alterar DNS, associação de domínios, configuração de branch Vercel, secrets/variáveis remotas, Firebase Auth, Workers, Functions ou `main`.
- Segregar totalmente o backend nesta etapa: o Beta compartilha intencionalmente Firebase Dev para validar a migração do hosting.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Operador autorizado do GitHub Actions | Selecionar `develop`, SHA e confirmar ambiente Beta para iniciar promoção | Não promove SHA fora de `develop`; o workflow não escreve em DNS, Firebase Auth ou secrets |

## Requisitos funcionais

- **RF-1:** O workflow é iniciado somente por `workflow_dispatch`, exige branch `develop`, SHA completo ancestral do `develop` atual e checkout exatamente desse SHA.
- **RF-2:** O destino é o projeto Vercel Beta fixo, sem descoberta ambígua nem mudança da branch de produção.
- **RF-3:** A promoção só continua quando o operador confirma a configuração e a variável Production `LUISICES_DEPLOYMENT_ENV=beta` existe.
- **RF-4:** O gateway MCP Beta é consultado como pré-condição; nenhum Worker ou configuração MCP é alterado.
- **RF-5:** O job não sincroniza variáveis ou secrets, DNS/domínios nem Firebase Auth; publica o build prebuilt em Production.
- **RF-6:** O resumo final registra projeto, deployment e SHA com texto literal, sem avaliar conteúdo do SHA como shell.
- **RF-7:** Uma falha no CLI de deploy propaga código diferente de zero e não é apresentada como sucesso.

## Critérios de aceitação

- **CA-1 (RF-1):** SHA inválido, branch diferente ou SHA fora do histórico atual falha antes do deploy.
- **CA-2 (RF-2):** `.vercel/project.json` identifica o projeto/time fixos do Beta e o workflow não contém descoberta ou mutação de projeto/domínio.
- **CA-3 (RF-3):** Sem confirmação ou marcador Beta, o workflow falha antes de compilar/publicar e não exibe valores de variáveis.
- **CA-4 (RF-4):** Gateway indisponível bloqueia o deploy; a consulta é somente HTTP de leitura.
- **CA-5 (RF-5):** O diff e o workflow confirmam ausência de escrita em Cloudflare, Firebase Auth e variáveis Vercel; nenhum deploy em `main` é acionado.
- **CA-6 (RF-6):** O resumo imprime o SHA como valor literal e sem crases que possam disparar substituição de comando.
- **CA-7 (RF-7):** Comando Vercel de deploy não zero causa falha do step mesmo que `tail` e `tr` terminem com zero.

## Requisitos não funcionais e integridade

- Segurança/privacidade: token Vercel permanece em secret do GitHub e é fornecido ao CLI por variável de ambiente; logs não imprimem valores de configuração.
- Integridade/idempotência: concorrência não cancela publicação já iniciada; cada promoção usa um SHA imutável.
- Compatibilidade: sem mudanças de APIs, dados, Rules ou contratos de backend.

## Erros e casos-limite

- Secret Vercel ausente, marcador incorreto/ausente, commit inválido e gateway MCP indisponível bloqueiam o deploy.
- O marcador é uma trava operacional e não comprova que cada credencial/URL Production esteja correta; revisão manual permanece pré-requisito.

## Dados e contratos afetados

Nenhuma coleção, schema, API pública ou contrato de dados é alterado. O destino é a configuração Production preexistente do projeto Vercel.

## Impacto na documentação

- Guias/specs revisados: fluxo de release, guia de secrets, catálogo GitHub Actions, documentação do Vercel CLI.
- Documentação atualizada: `docs/DEPLOYMENT_RELEASE_FLOW.md`, `.github/SETUP_SECRETS.md`, `.github/README.md` e catálogo de specs.
- Impacto no Copiloto (Gemini): não impactado; workflow de hospedagem não altera prompt, ferramenta, dado, autorização ou interface do Copiloto.
- Impacto no MCP/ChatGPT: contrato/schema/ferramentas não impactados; o gateway MCP é apenas verificado como dependência disponível antes de publicar o frontend.
- Diferenças de comportamento Copiloto/MCP: não aplicável.

## Decisões e dúvidas

- **Confirmado:** Dev e Beta seguem deploys separados; Beta é promoção manual de um SHA de `develop`.
- **Confirmado:** o fluxo não deve alterar `main` nem realizar mutações auxiliares de DNS, Firebase Auth ou variáveis remotas.
- **Confirmado em 01/12/2026:** `LUISICES_DEPLOYMENT_ENV=beta` está configurada em Production e as credenciais marcadas como legíveis foram reclassificadas como Secret. O deploy ainda não foi executado.
- **Confirmado:** o compartilhamento do backend Firebase Dev é intencional para esta validação da migração Vercel.

## Validação

- Parser YAML, `git diff --check` e `npm run typecheck`.
- Inspeção estática dos efeitos externos no workflow; sem executar deploy.

## Evidências de conclusão

Parser YAML e `git diff --check` passaram na worktree da PR; `npm run typecheck` passou no workspace principal. Configuração do marcador/revisão de variáveis Production e deploy não foram executados; são pré-requisitos operacionais da primeira promoção.
