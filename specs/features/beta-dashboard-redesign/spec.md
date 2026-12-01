# Redesign responsivo do dashboard no Beta

- **ID:** `beta-dashboard-redesign`
- **Status:** Em andamento
- **Responsável:** Luisices
- **Atualizado em:** `2026-12-01`
- **Referências:** `src/app/pages/Dashboard.tsx`, `src/app/components/dashboard/DashboardHeaderMetrics.tsx`, `src/app/components/ui/sonner.tsx`, `src/app/utils/betaHost.ts`, `src/styles/theme.css`, `docs/VERCEL_BETA_ROUTING.md`

## Problema e contexto

O dashboard atual oferece métricas, alertas de entrega/atraso e operação de pedidos. A proposta visual reorganiza a hierarquia para apresentar alertas antes das métricas e melhora a composição em telas estreitas. A interface deve permanecer exclusiva do ambiente Beta e ser reversível sem mexer nos dados ou contratos.

## Objetivos

- Aplicar a nova hierarquia visual somente nos hosts Beta autorizados.
- Melhorar a adaptação dos cartões de métricas, alertas e toasts em telas móveis.
- Preservar fluxos, dados, permissões e preferências existentes.
- Oferecer rollback visual por uma constante central e rollback de release pelo SHA Beta.

## Fora de escopo

- Publicar ou promover uma versão na Vercel.
- Mudar APIs, Firebase, modelos de dados, regras de acesso ou integrações.
- Alterar os demais módulos ou a navegação global.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Usuário autenticado com acesso ao dashboard | Consultar métricas/alertas e operar pedidos conforme permissões existentes | O visual não concede permissões adicionais |

## Requisitos funcionais

- **RF-1:** O redesign só é ativado em `beta.luisices.com.br` e `loja.beta.luisices.com.br`, com `BETA_DASHBOARD_REDESIGN_ENABLED` ligado.
- **RF-2:** O Beta apresenta alertas de atraso/entrega antes das métricas sem duplicar conteúdo e respeitando a configuração `visibleCards`.
- **RF-3:** O layout de métricas usa duas colunas em telas estreitas e amplia progressivamente em telas maiores, sem alargar a página.
- **RF-4:** Os toasts do redesign usam tokens do tema e respeitam a safe area; demais hosts mantêm os estilos atuais.
- **RF-5:** Desligar `BETA_DASHBOARD_REDESIGN_ENABLED` restaura o dashboard e os toasts clássicos no próximo build.

## Critérios de aceitação

- **CA-1 (RF-1):** O gate depende de allowlist exata do hostname; Dev, produção, localhost e builds Firebase não recebem a classe de redesign.
- **CA-2 (RF-2):** Alertas habilitados aparecem uma vez antes do bloco de métricas no Beta; preferências e ações continuam operando pelos componentes existentes.
- **CA-3 (RF-3):** A grade de KPIs não cria rolagem horizontal na viewport móvel e mantém todas as métricas habilitadas.
- **CA-4 (RF-4):** Toasts Beta cabem na viewport e usam tokens compatíveis com os temas existentes.
- **CA-5 (RF-5):** O valor `false` no gate desativa classe, priorização e toast redesenhado.

## Requisitos não funcionais e integridade

- Segurança/privacidade: gate visual não substitui autenticação ou autorização existentes.
- Integridade/idempotência: sem alteração de gravações ou fluxos transacionais.
- Acessibilidade/desempenho/observabilidade: manter componentes e alvos de interação existentes; CSS adicional fica escopado.
- Compatibilidade de API/dados: nenhuma mudança.

## Erros e casos-limite

- Se não houver alertas habilitados ou pedidos correspondentes, o espaço de alertas não deve inventar conteúdo.
- Se a preferência do usuário ocultar um bloco, o redesign não deve fazê-lo reaparecer.
- Host desconhecido ou sem `window` deve receber o visual clássico.

## Dados e contratos afetados

- Nenhuma coleção, campo, API, evento ou permissão.

## Impacto na documentação

- Guias/specs existentes revisados: `docs/FUNCIONALIDADES.md`, `docs/VERCEL_BETA_ROUTING.md`, `design.md` e `specs/features/README.md`.
- Documentação atualizada: registrar o escopo Beta, gate, rollback e orientações responsivas/toasts.
- Impacto no Copiloto (Gemini): não impactado; a interface de chat, prompts, ferramentas, dados e permissões não mudam.
- Impacto no MCP/ChatGPT: não impactado; schemas, ferramentas, escopos, OAuth, sessão e idempotência não mudam.
- Diferenças de comportamento Copiloto/MCP: nenhuma mudança.

## Decisões e dúvidas

- **Confirmado:** hosts Beta são allowlist exata em `betaHost.ts`; Dev usa allowlist separada.
- **Confirmado:** gate desligado desativa as classes e a mudança de hierarquia visual.
- **Em aberto:** validação visual autenticada e promoção Beta permanecem pendentes.

## Validação

- `npm run typecheck`: concluído com código de saída 0.
- `git diff --check`: concluído sem apontamentos.
- Revisão do gate, escopo CSS e documentação concluída; não há deploy nesta etapa.
- Inspeção visual autenticada no Beta: pendente.

## Evidências de conclusão

- Código e documentação implementados localmente; typecheck e diff check passaram. A versão publicada do Beta e sua inspeção visual permanecem pendentes.
