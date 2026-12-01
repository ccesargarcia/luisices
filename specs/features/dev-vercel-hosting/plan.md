# Plano de implementação — separação Vercel Beta/Dev

## Abordagem

Manter o projeto `luisices` dedicado ao Beta e publicar Dev pelo projeto separado `luisices-dev`. Dev publica automaticamente frontend e Functions a partir de `develop`; Beta recebe somente promoções manuais de SHA. `api.dev` encaminha as rotas selecionadas para Vercel quando ativado e preserva o caminho GCP. A transferência do domínio ocorreu sem mutação DNS; Firebase Hosting permanece origem ativa até solução do MX e corte validado.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Publicação Vercel Dev | `.github/workflows/deploy-vercel-dev.yml`, `api/`, `vercel.json` | Build/publicação de frontend e Functions com variáveis de ambiente e Firebase Authorized Domains |
| Publicação Vercel Beta | `.github/workflows/deploy-vercel-beta.yml` | Promoção manual de SHA; Beta-only aliases, DNS CNAME e secrets de Functions |
| Publicação Firebase | `.github/workflows/deploy-dev.yml` | Pular somente Hosting quando `vars.DEV_FRONTEND_HOSTING_PROVIDER == 'vercel'` |
| Hosts e roteamento frontend | `src/app/utils/betaHost.ts`, `src/services/backendRoutingService.ts`, `.github/workflows/deploy-vercel-dev.yml` | Reconhecer hosts Dev/Beta, apontar Dev a `api.dev` e permitir escolha Vercel/GCP |
| Documentação | `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md` | Documentar projetos, gatilhos, bloqueio DNS e runbook de rollback para Firebase/GCP |
| Spec | `specs/features/dev-vercel-hosting/` e catálogo | Registrar critérios e status sem alegar corte/deploy |

## Contratos, dados e compatibilidade

- Contratos/API/schema: handlers Vercel reaproveitam núcleos/dispatchers existentes; Cloud Functions e MCP GCP continuam disponíveis como caminho de retorno.
- Dados/migração: somente inclusão aditiva de domínio em Firebase Auth Authorized Domains; sem alteração de documentos de negócio.
- Integrações/ambientes: frontend Firebase e Vercel coexistem até corte. Worker `functions-dev` pode encaminhar rotas selecionadas para Vercel ou GCP; ambos usam o Firebase Dev existente.
- Limite: projetos Vercel ficam separados, mas esta mudança não cria isolamento de Firestore entre os backends já existentes.

## Segurança e integridade

- Autorização e ownership: Auth continua no Firebase `luisices-dev`; não se abre origem de APIs nem se altera segredo.
- Validação/redação/limites: os steps verificam status HTTP, não imprimem token e provisionam segredo de origem com o nome consumido pelos handlers. Nenhum DNS é alterado pela pipeline.
- Transações/idempotência/valores: não aplicável.
- Ameaças/casos de abuso: secrets de origem continuam obrigatórios nas Functions; workflow Dev não atualiza projeto Beta nem DNS; Firebase Hosting permanece padrão antes do corte.

## UX e documentação

- UI/acessibilidade/design system: sem mudança visual; somente condição da telemetria no componente raiz, respeitando allowlist de host compilada.
- Documentação/specs existentes revisadas: workflows, `vercel.json`, guia Beta, arquitetura, catálogo e skill de documentação.
- Documentação viva a atualizar: guia de hospedagem/roteamento, arquitetura, índices e esta spec.
- Índices, exemplos, comandos e links a conferir: links relativos adicionados e entrada do catálogo.
- Copiloto (Gemini): mesmos handlers e permissões passam a poder executar nas Vercel Functions; prompts, ferramentas, modelos e orçamento mantêm os núcleos existentes; o backend GCP continua selecionável.
- MCP/ChatGPT: rotas Vercel Dev passam a ter paridade com Beta; endpoint/issuer GCP `api.dev` continua disponível como rollback.
- Compatibilidade/paridade entre Copiloto e MCP: contratos preservados; o switch dos Workers separa o tráfego público MCP/OAuth do feature flag frontend.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes/validações específicas: `npm run typecheck`, parser YAML/TOML e revisão de diff. Deploy/roteamento real ainda dependem de PR, pipeline e validação remota.
- Risco e mitigação: o domínio pode continuar apontando ao Firebase após associação na Vercel; não ativar o Hosting Vercel antes de resolver MX e validar DNS, autenticação, SPA e Functions. Para retorno, siga o runbook detalhado em `docs/VERCEL_BETA_ROUTING.md`.

## Reversão

Rollback integral: (1) salvar `backendRouting.globalMode=gcp` em `storeSettings/public`; (2) definir `VERCEL_API_ROUTING_ENABLED=false` e publicar Workers Dev/Beta, devolvendo MCP/OAuth público ao GCP e mantendo issuers Beta/Dev independentes; (3) reativar Firebase Hosting com `DEV_FRONTEND_HOSTING_PROVIDER=firebase`, publicar o SHA desejado e restaurar o CNAME Dev ao alvo Firebase preservando MX; (4) para Beta, confirmar primeiro domínio e certificado no Firebase Hosting, publicar a versão correspondente e só depois restaurar DNS. As Functions, dados, regras e índices GCP permanecem ativos pelas pipelines atuais. Cloudflare pode continuar como DNS/gateway, sem execução de negócio fora do GCP. Manter as associações Vercel facilita reativação e não exige apagar projeto ou dados.
