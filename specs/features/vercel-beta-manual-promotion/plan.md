# Plano de implementação — vercel-beta-manual-promotion

## Abordagem

Manter um único workflow `workflow_dispatch` para promover um SHA aprovado de `develop` ao projeto Vercel Beta fixo. Remover operações de infraestrutura que não são necessárias para publicar o build. Usar variáveis Production já configuradas no Vercel, protegidas por confirmação explícita e pelo marcador de ambiente.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| GitHub Actions | `.github/workflows/deploy-vercel-beta.yml` | Validação de branch/SHA, projeto fixo, marcador, readiness MCP read-only e deploy prebuilt |
| Operação de release | `docs/DEPLOYMENT_RELEASE_FLOW.md` | Documentar procedimento, efeitos, limites e avaliação MCP/Copiloto |
| Secrets | `.github/SETUP_SECRETS.md` | Documentar `VERCEL_TOKEN`, configuração Production e revisão de credenciais |
| Índices | `.github/README.md`, `specs/features/README.md` | Incluir workflow e spec no catálogo |

## Contratos, dados e compatibilidade

- Contratos/API/schema: nenhum.
- Dados/migração: nenhuma.
- Integrações/ambientes: lê configuração Production Vercel, consulta gateway MCP Beta e cria deployment Production Vercel; sem escrita em Cloudflare/Firebase Auth ou edição de secrets remotas.

## Segurança e integridade

- Autorização e ownership: GitHub Actions Secret `VERCEL_TOKEN` com acesso ao projeto fixo.
- Validação/redação/limites: SHA completo ancestral do `develop`; marcador Beta; sem logs de variáveis; token via env do processo; resumo não usa substituição de comando para o SHA; `pipefail` propaga erros do CLI.
- Transações/idempotência/valores: concorrência sem cancelamento para não interromper deploy em execução.
- Ameaças/casos de abuso: seleção acidental de projeto ou ambiente mitigada por IDs fixos, confirmação e marcador. A revisão de valores Production continua manual.

## UX e documentação

- UI/acessibilidade/design system: não aplicável.
- Documentação viva atualizada: guia de release, guia de secrets e índice `.github`.
- Índices, exemplos, comandos e links conferidos: fluxo Actions e caminhos dos guias.
- Copiloto (Gemini): sem impacto em prompt, ferramentas, dados, permissões, limites ou interface.
- MCP/ChatGPT: sem mudança de schema, ferramentas, escopos, OAuth ou sessão; readiness check read-only.
- Compatibilidade/paridade entre Copiloto e MCP: não aplicável.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Validações específicas: parser YAML e diff check; inspeção estática das mutações removidas.
- Risco e mitigação: valores Production podem ainda estar ligados a configuração de DEV; documentação exige revisão manual antes da primeira promoção e o marcador bloqueia até ser configurado.

## Reversão

Reverter o commit desta branch/PR remove o workflow e documentação; não requer rollback remoto porque a alteração não executa deploy nem altera configuração externa.
