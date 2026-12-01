# Plano de implementação — beta-dashboard-redesign

## Abordagem

Adicionar gate visual único que exige allowlist exata de host Beta e uma constante de rollback. Reutilizar alertas e métricas existentes, alterando apenas a ordem de apresentação no modo Beta. Aplicar estilos semânticos e responsivos apenas a classes Beta.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Gate | `src/app/utils/betaHost.ts` | Função `isBetaDashboardRedesignEnabled()` e constante de rollback |
| Dashboard | `src/app/pages/Dashboard.tsx`, `DashboardHeaderMetrics.tsx` | Classe escopada e alertas priorizados no Beta |
| Toasts/tema | `src/app/components/ui/sonner.tsx`, `src/styles/theme.css` | Classe condicional e regras de tokens/safe area |
| Documentação | `docs/FUNCIONALIDADES.md`, `docs/VERCEL_BETA_ROUTING.md`, `design.md` | Registrar escopo e rollback |

## Contratos, dados e compatibilidade

- Contratos/API/schema: sem mudanças.
- Dados/migração: sem mudanças; reversão não exige migração.
- Integrações/ambientes: frontend local; a publicação Beta exige promoção manual separada.

## Segurança e integridade

- Autorização e ownership: continuam nas camadas existentes, sem depender do gate visual.
- Validação/redação/limites: sem mudanças.
- Transações/idempotência/valores: não aplicável; nenhuma gravação alterada.
- Ameaças/casos de abuso: host não autorizado recebe o dashboard clássico.

## UX e documentação

- UI/design system: usar tokens existentes, manter temas e limitar os estilos a Beta.
- Documentação: atualizar guia de funcionalidades, roteamento Vercel Beta, constituição visual e índice/spec.
- Copiloto (Gemini): sem impacto, pois nenhuma ferramenta, permissão ou fluxo de IA muda.
- MCP/ChatGPT: sem impacto, pois nenhum schema, escopo, OAuth ou API muda.
- Compatibilidade Copiloto/MCP: sem diferenças introduzidas.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Validação específica: inspeção de gate/classes e links documentais; inspeção visual autenticada pendente.
- Risco e mitigação: erro de escopo CSS pode alterar outros hosts; gate exato e classes exclusivas restringem a superfície.

## Reversão

Definir `BETA_DASHBOARD_REDESIGN_ENABLED` como `false` e reconstruir para recuperar o visual clássico. Uma versão já publicada pode ser revertida pelo procedimento de promoção de SHA descrito no guia Beta.
