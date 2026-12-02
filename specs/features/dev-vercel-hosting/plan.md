# Plano de implementação — separação Vercel Beta/Dev

## Abordagem

Manter o projeto `luisices` dedicado ao Beta e publicar Dev pelo projeto separado `luisices-dev`. Dev publica automaticamente frontend e Functions a partir de `develop`; Beta recebe somente promoções manuais de SHA. Antes do corte DNS, `api.dev` encaminha rotas para Vercel exclusivamente quando o `Origin` é `https://luisices-dev.vercel.app`; `dev.luisices.com.br` e requests sem `Origin` preservam o fallback GCP. Outras origens continuam sujeitas à allowlist CORS vigente. Firebase Hosting permanece origem ativa até solução do MX e corte validado.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Publicação Vercel Dev | `.github/workflows/deploy-vercel-dev.yml`, `api/`, `vercel.json` | Build/publicação de frontend e Functions com variáveis de ambiente e Firebase Authorized Domains |
| Publicação Vercel Beta | `.github/workflows/deploy-vercel-beta.yml` | Promoção manual de SHA; Beta-only aliases, DNS CNAME e secrets de Functions |
| Publicação Firebase | `.github/workflows/deploy-dev.yml` | Pular somente Hosting quando `vars.DEV_FRONTEND_HOSTING_PROVIDER == 'vercel'` |
| Hosts e roteamento frontend | `src/app/utils/betaHost.ts`, `src/services/backendRoutingService.ts`, `.github/workflows/deploy-vercel-dev.yml` | Reconhecer hosts Dev/Beta, apontar Dev a `api.dev` e permitir escolha Vercel/GCP |
| Canário do Worker Dev | `cloudflare/api-worker/src/index.js`, `cloudflare/api-worker/src/vercelGateway.js`, `cloudflare/api-worker/wrangler.toml` | Permitir proxy Vercel apenas para a origem estável do projeto Dev; deixar o host Firebase Dev no fallback GCP |
| Testes de borda | `tests/unit/cloudflare-workers.test.ts` | Cobrir origem Vercel, host Firebase Dev, origem ausente, MCP no GCP e segredo injetado |
| Documentação | `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md` | Documentar projetos, gatilhos, bloqueio DNS e runbook de rollback para Firebase/GCP |
| Spec | `specs/features/dev-vercel-hosting/` e catálogo | Registrar critérios e status sem alegar corte/deploy |

## Contratos, dados e compatibilidade

- Contratos/API/schema: handlers Vercel reaproveitam núcleos/dispatchers existentes; Cloud Functions e MCP GCP continuam disponíveis como caminho de retorno.
- Dados/migração: somente inclusão aditiva de domínio em Firebase Auth Authorized Domains; sem alteração de documentos de negócio.
- Integrações/ambientes: frontend Firebase e Vercel coexistem até corte. Worker `functions-dev` encaminha apenas requests com `Origin` exato `https://luisices-dev.vercel.app`; `dev.luisices.com.br` e chamadas sem `Origin` continuam no caminho GCP. Outras origens passam pela allowlist CORS vigente. Beta e produção não mudam.
- Limite: projetos Vercel ficam separados, mas esta mudança não cria isolamento de Firestore entre os backends já existentes.

## Segurança e integridade

- Autorização e ownership: Auth continua no Firebase `luisices-dev`; a lista de `Origin` só seleciona o caminho e não concede acesso. Segredo de borda e validações de sessão/permissão continuam obrigatórios.
- Validação/redação/limites: comparar origens HTTPS canônicas por igualdade exata; não aceitar sufixos ou substring. Preservar CORS, limites e segredo atuais. Nenhum DNS é alterado.
- Transações/idempotência/valores: não aplicável.
- Ameaças/casos de abuso: secrets de origem continuam obrigatórios nas Functions; workflow Dev não atualiza projeto Beta nem DNS; Firebase Hosting permanece padrão antes do corte.

## UX e documentação

- UI/acessibilidade/design system: sem mudança visual; somente condição da telemetria no componente raiz, respeitando allowlist de host compilada.
- Documentação/specs existentes revisadas: workflows, `vercel.json`, guia Beta, arquitetura, catálogo e skill de documentação.
- Documentação viva a atualizar: guia de hospedagem/roteamento, arquitetura, índices e esta spec.
- Índices, exemplos, comandos e links a conferir: links relativos adicionados e entrada do catálogo.
- Copiloto (Gemini): chamadas do frontend Vercel podem executar nos mesmos handlers e permissões; prompts, ferramentas, modelos e orçamento não mudam. O frontend Firebase Dev mantém fallback GCP.
- MCP/ChatGPT: somente chamadas com origem Vercel Dev atravessam o canário; clientes MCP externos e requests sem `Origin` continuam no GCP, preservando issuer `api.dev`.
- Compatibilidade/paridade entre Copiloto e MCP: contratos preservados; o canário separa por origem e mantém obrigatório o segredo de borda.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes/validações específicas: `npm run typecheck`, `CI=true ./node_modules/.bin/vitest run tests/unit/cloudflare-workers.test.ts --reporter=verbose`, validação TOML e revisão de diff. `wrangler deploy --dry-run` falha antes do build porque `workerd` não suporta Android arm64; o runner Linux da pipeline deve validar a publicação. A prova funcional remota depende de leitura autenticada pela Vercel.
- Risco e mitigação: testar que só o alias Vercel passa pelo proxy e que `dev.luisices.com.br` sinaliza fallback sem chamada upstream. Rollback rápido: desligar `VERCEL_API_ROUTING_ENABLED` e publicar somente o Worker Dev; não tocar DNS nem Worker Beta.

## Reversão

Rollback do canário: definir `VERCEL_API_ROUTING_ENABLED=false` e publicar somente `functions-dev`; a origem Vercel volta ao fallback GCP e `dev.luisices.com.br` permanece no mesmo caminho. DNS e Worker Beta não são tocados. Rollback integral mantém o procedimento existente para `backendRouting.globalMode=gcp`, Hosting e DNS, se essas partes tiverem sido alteradas.
