# Plano de implementação — `beta-dashboard-redesign`

## Abordagem

Extrair/compor uma camada de apresentação exclusiva para o Beta (`BetaDashboardView`) acionada em `Dashboard.tsx` somente quando `isVercelBetaHost()` retornar `true`. Toda a lógica de busca de pedidos, filtros, permissões RBAC, cálculos de `stats` / `ledgerStats` / `currentMonthStats`, estado de diálogos e seleção em lote permanece única e compartilhada em `Dashboard.tsx`.

As duas telas do projeto Google Stitch (`Luisices Redesign` — Desktop `927a8fb938c5415cb14dddaac9a351a3` e Mobile `b6a77777036142af975831b161aad5bc`) serão traduzidas para componentes React + Tailwind usando exclusivamente os tokens semânticos de `src/styles/theme.css` (`bg-background`, `bg-card`, `border-glass-border`, `text-foreground`, `text-muted-foreground`, `text-primary`, `bg-primary`, `text-destructive`, `bg-destructive`, etc.) e os primitivos de `src/app/components/ui/` (`Card`, `Badge`, `Button`, `Skeleton`, `ChartContainer`).

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Detecção de host Beta | [src/app/utils/betaHost.ts](../../../src/app/utils/betaHost.ts) | Reutilizar `isVercelBetaHost()` sem alterar lógica existente |
| Página Dashboard | [src/app/pages/Dashboard.tsx](../../../src/app/pages/Dashboard.tsx) | Passar flag `isBetaHost = isVercelBetaHost()` e delegar a seção de cabeçalho + métricas/visão do dia para `BetaDashboardView` quando `isBetaHost` for `true`, mantendo lista de pedidos, filtros, bulk bar e dialogs intactos |
| Visão do Dia Beta (novo) | `src/app/components/dashboard/BetaDashboardView.tsx` | Novo componente modular com: (1) Hero/saudação + data + ações; (2) Bloco prioritário **Urgências e entregas** (atrasados + hoje); (3) **Resumo financeiro** responsivo; (4) **Esteira de produção** 3 colunas; (5) **Análises (7 dias / semanal) + Mais vendidos** |
| Estilos globais | [src/styles/theme.css](../../../src/styles/theme.css) | Opcionalmente adicionar apenas classe utilitária escopada (ex.: `.beta-cotton-paper` usando `var(--glass-border)`), **sem** `!important`, **sem** overrides de `[data-kpi-grid]` e **sem** tocar em regras de `Sonner`/`Toaster` |
| Testes unitários | `src/app/components/dashboard/__tests__/BetaDashboardView.test.tsx` (novo) | Testar renderização em host Beta vs não-Beta e respeitar `visibleCards` / estados vazios |

## Contratos, dados e compatibilidade

- **Contratos/API/schema:** Sem impacto. Nenhum endpoint, callable ou modelo Firestore alterado.
- **Dados/migração:** Não aplicável. Usa `orders`, `stats`, `ledgerStats`, `currentMonthStats`, `ordersPerWeek`, `statusChartData` e `visibleCards` já existentes.
- **Integrações/ambientes:** Ativo apenas quando `window.location.hostname` for `beta.luisices.com.br` ou `loja.beta.luisices.com.br` (`isVercelBetaHost()`). Dev (`dev.luisices.com.br`) e Produção (`app.luisices.com.br`) permanecem 100% inalterados.

## Segurança e integridade

- **Autorização e ownership:** `Dashboard.tsx` continua aplicando `isAdmin`, `hasPermission`, `canArchive`, `canUnarchive` e `canViewArchived`. O componente Beta apenas reflete as mesmas props e callbacks autorizados.
- **Validação/redação/limites:** Sem novos inputs de usuário ou chamadas de rede.
- **Transações/idempotência/valores:** Valores monetários formatados com `formatCurrency()` a partir dos dados canônicos do ledger/contexto.
- **Ameaças/casos de abuso:** Nenhuma exposição adicional; o gate `isVercelBetaHost()` é estritamente de apresentação visual.

## UX e documentação

- **UI/acessibilidade/design system:**
  - Seguir `.agents/skills/luisices-design-system/SKILL.md`: zero cores hexadecimais hardcoded, `rounded-2xl` / `rounded-xl`, `backdrop-blur-md`, `min-h-[44px]` em botões de ação mobile, `tabular-nums` em métricas e compatibilidade com os 5 temas (`default`, `dark`, `deep-ocean`, `forest-glow`, `sunset-amber`).
  - Preservar `Sonner` `<Toaster position="top-right" />` intacto, evitando sobreposição com barra inferior mobile ou cards.
- **Documentação/specs existentes revisadas:** `specs/README.md`, `specs/features/README.md`, `.agents/skills/luisices-design-system/SKILL.md`.
- **Documentação viva a atualizar:** `specs/features/README.md` (status da spec) e `specs/features/beta-dashboard-redesign/*` ao implementar.
- **Índices, exemplos, comandos e links a conferir:** `specs/features/README.md`.
- **Copiloto (Gemini):** Sem impacto (nenhuma mudança em prompts, ferramentas, dados ou `AiCopilotSheet`).
- **MCP/ChatGPT:** Sem impacto (nenhuma mudança em `functions/mcp/`, schemas ou OAuth).
- **Compatibilidade/paridade entre Copiloto e MCP:** Não aplicável.

## Validação e riscos

- **Typecheck:** `npm run typecheck`
- **Testes/validações específicas:**
  - `npx vitest run src/app/utils/__tests__/beta-host.test.ts`
  - Novos testes unitários de `BetaDashboardView` / gate Beta-only
  - Verificação de ausência de hex solto (`rg "#[0-9a-fA-F]{3,8}" src/app/components/dashboard/BetaDashboardView.tsx`)
  - Validação visual em `beta.luisices.com.br` após promoção manual do Beta (`deploy-vercel-beta.yml`)
- **Risco e mitigação:**
  - *Risco:* Repetir quebra de responsividade ou de posicionamento do `Sonner` vista em `b4206da`.
  - *Mitigação:* Não adicionar CSS global com `!important` em `theme.css`; usar classes utilitárias Tailwind responsivas padrão (`grid-cols-1`, `sm:grid-cols-2`, `lg:grid-cols-3`, `lg:grid-cols-12`) encapsuladas no componente Beta.
  - *Risco:* Vazamento visual para Dev ou Produção.
  - *Mitigação:* Renderização condicional estrita via `isVercelBetaHost()` e zero alteração estrutural no ramo padrão.

## Reversão

Basta remover o ramo condicional `isVercelBetaHost()` em `Dashboard.tsx` (ou reverter o commit) para restaurar instantaneamente o layout clássico no Beta sem impacto em dados ou APIs.
