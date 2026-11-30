# Plano de implementação — dev-vercel-hosting

## Abordagem

Tratar o Dev como uma preparação em paralelo. O workflow Vercel associa o domínio de frontend e inclui o host na allowlist Firebase Auth, sem usar APIs Cloudflare para o DNS Dev. O workflow Firebase mantém Hosting como comportamento padrão, com seleção explícita por variável de repositório para o momento posterior ao corte DNS. Backend e domínio `api.dev` ficam intocados nesta primeira etapa.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Publicação Vercel | `.github/workflows/deploy-vercel-dev.yml` | Associar `dev.luisices.com.br`; incluir host em Authorized Domains; manter `customDomains` Cloudflare apenas Beta |
| Publicação Firebase | `.github/workflows/deploy-dev.yml` | Pular somente o job de Hosting quando `vars.DEV_FRONTEND_HOSTING_PROVIDER == 'vercel'` |
| Host frontend | `src/app/utils/betaHost.ts`, `src/app/App.tsx`, `.github/workflows/deploy-vercel-dev.yml` | Reconhecer Dev para telemetria somente na build Vercel; manter elegibilidade backend restrita ao Beta |
| Documentação | `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md` | Documentar estágios, limites e reversão |
| Spec | `specs/features/dev-vercel-hosting/` e catálogo | Registrar critérios e status sem alegar corte/deploy |

## Contratos, dados e compatibilidade

- Contratos/API/schema: nenhuma API alterada; Cloud Functions e MCP continuam no GCP.
- Dados/migração: somente inclusão aditiva do host Dev em Firebase Auth Authorized Domains; sem alteração de documentos de negócio.
- Integrações/ambientes: frontend Dev Vercel e Firebase coexistem. `api.dev` permanece no Worker `functions-dev` e Cloud Functions `luisices-dev`.

## Segurança e integridade

- Autorização e ownership: Auth continua no Firebase `luisices-dev`; não se abre origem de APIs nem se altera segredo.
- Validação/redação/limites: o step de domínio valida resposta HTTP; não imprime token; DNS Dev não é chamado.
- Transações/idempotência/valores: não aplicável.
- Ameaças/casos de abuso: impedir corte prematuro ao manter Firebase Hosting ativo por padrão e excluir Dev do update automático DNS Beta.

## UX e documentação

- UI/acessibilidade/design system: sem mudança visual; somente condição da telemetria no componente raiz, respeitando allowlist de host compilada.
- Documentação/specs existentes revisadas: workflows, `vercel.json`, guia Beta, arquitetura, catálogo e skill de documentação.
- Documentação viva a atualizar: guia de hospedagem/roteamento, arquitetura, índices e esta spec.
- Índices, exemplos, comandos e links a conferir: links relativos adicionados e entrada do catálogo.
- Copiloto (Gemini): sem impacto; sem alteração da UI ou endpoint.
- MCP/ChatGPT: sem impacto; endpoint Dev e OAuth continuam em GCP.
- Compatibilidade/paridade entre Copiloto e MCP: preservada sem mudanças.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes/validações específicas: revisão de diffs/workflow e `git diff --check`; nenhum deploy, teste automatizado ou alteração DNS.
- Risco e mitigação: se desligar Firebase Hosting antes do corte, o endereço pode continuar apontando ao Firebase sem novas builds; variável só deve ser ativada depois de validar DNS e acesso pelo domínio.

## Reversão

Remover/reverter a associação Vercel se necessário, retirar `dev.luisices.com.br` da lista de Authorized Domains somente se não houver consumidor ativo, e restaurar/remover a variável `DEV_FRONTEND_HOSTING_PROVIDER` para que Firebase Hosting volte a publicar. A entrada DNS permanece operação manual separada.
