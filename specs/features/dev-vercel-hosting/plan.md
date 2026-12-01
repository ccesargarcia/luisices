# Plano de implementação — separação Vercel Beta/Dev

## Abordagem

Manter o projeto `luisices` dedicado ao Beta e criar/publicar Dev pelo projeto `luisices-dev`. Dev publica automaticamente de `develop` como saída estática Build Output API, sem funções Beta; Beta recebe somente promoções manuais de SHA. A transferência do domínio ocorre via API Vercel, sem mutação DNS. Firebase Hosting continua como origem ativa até o MX de `dev.luisices.com.br` ter solução e o corte ser validado.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Publicação Vercel Dev | `.github/workflows/deploy-vercel-dev.yml`, `scripts/package-vercel-dev-output.mjs` | Build local Vite, pacote estático isolado, transferência de domínio e Firebase Authorized Domains |
| Publicação Vercel Beta | `.github/workflows/deploy-vercel-beta.yml` | Promoção manual de SHA; Beta-only aliases, DNS CNAME e secrets de Functions |
| Publicação Firebase | `.github/workflows/deploy-dev.yml` | Pular somente Hosting quando `vars.DEV_FRONTEND_HOSTING_PROVIDER == 'vercel'` |
| Host frontend | `src/app/utils/betaHost.ts`, `src/app/App.tsx`, `.github/workflows/deploy-vercel-dev.yml` | Reconhecer Dev somente no build Vercel isolado; manter backend no GCP |
| Documentação | `docs/VERCEL_BETA_ROUTING.md`, `docs/DEPENDENCIAS_E_ARQUITETURA.md`, `docs/README.md` | Documentar projetos, gatilhos de release, bloqueio DNS e reversão |
| Spec | `specs/features/dev-vercel-hosting/` e catálogo | Registrar critérios e status sem alegar corte/deploy |

## Contratos, dados e compatibilidade

- Contratos/API/schema: nenhuma API alterada; Cloud Functions e MCP continuam no GCP.
- Dados/migração: somente inclusão aditiva de domínio em Firebase Auth Authorized Domains; sem alteração de documentos de negócio.
- Integrações/ambientes: frontend Dev Firebase e Vercel coexistem até corte. APIs Dev continuam em GCP/Worker `functions-dev`; o projeto Vercel Dev não publica funções API.
- Limite: projetos Vercel ficam separados, mas esta mudança não cria isolamento de Firestore entre os backends já existentes.

## Segurança e integridade

- Autorização e ownership: Auth continua no Firebase `luisices-dev`; não se abre origem de APIs nem se altera segredo.
- Validação/redação/limites: os steps verificam status HTTP, não imprimem token e não chamam APIs Cloudflare para Dev.
- Transações/idempotência/valores: não aplicável.
- Ameaças/casos de abuso: saída Dev não inclui API/MCP Beta; workflow Dev não tem permissões de Cloudflare e não atualiza projeto/domínios Beta; Firebase Hosting permanece padrão antes do corte DNS.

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
- Testes/validações específicas: `npm run typecheck`, parser YAML, inspeção de Build Output API e resultado de CI/deploy da pipeline Dev.
- Risco e mitigação: o domínio pode continuar apontando ao Firebase após associação na Vercel; não ativar `DEV_FRONTEND_HOSTING_PROVIDER=vercel` antes de resolver MX e validar DNS, autenticação e SPA.

## Reversão

Reverter primeiro a associação de `dev.luisices.com.br` ao projeto Beta e removê-la de `luisices-dev`, se necessário; isso não muda DNS. Manter ou restaurar `DEV_FRONTEND_HOSTING_PROVIDER` para Firebase até o corte confirmado. O Beta permanece na última implantação até nova promoção manual.
