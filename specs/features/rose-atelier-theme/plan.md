# Plano de implementação — rose-atelier-theme

## Abordagem

Adicionar o identificador `rose-atelier` à lista permitida e ao registry existente. Declarar os tokens e o fundo atmosférico somente em seletores do tema; manter a variante Tailwind `dark` e os valores globais intocados.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração |
|---|---|---|
| Tokens | `src/styles/theme.css` | Novo bloco isolado e fundo sob `html.rose-atelier body`/`[data-theme="rose-atelier"] body`. |
| Seleção | `src/app/utils/themePresets.ts`, `src/app/components/settings/ThemeSelector.tsx`, `src/app/components/common/ThemeToggle.tsx`, `src/app/App.tsx` | Registrar/exibir o tema e permitir seleção. |
| Compatibilidade | `src/services/firebaseSettingsService.ts`, `src/app/components/ui/sonner.tsx`, `src/app/pages/PublicCatalog.tsx` | Permitir id, classificar toaster como claro e limpar/restaurar o tema na vitrine. |
| Testes | `tests/unit/public-catalog-theme.test.ts`, `tests/unit/theme-presets.test.ts` | Cobrir registry, remoção e restauração clara. |

## Contratos, dados e compatibilidade

- Contratos/API: sem mudanças.
- Dados/migração: sem migração; nova opção de preferência visual.
- Integrações/ambientes: sem deploy ou alteração remota nesta tarefa.

## Segurança e integridade

- Sem mudanças em permissões, autorização, transações ou dados de cliente.
- Tokens novos ficam exclusivamente em seletores `rose-atelier`; não editar `:root` nem seletores de outros temas.

## UX e documentação

- UI/acessibilidade/design system: usar cores do handoff Stitch; contrastes AA; manter Manrope, medidas e componentes existentes.
- Docs: atualizar `design.md`, `docs/FUNCIONALIDADES.md` e catálogo de specs.
- Copiloto e MCP/ChatGPT: sem impacto, pois não usam essa preferência visual em seus contratos.

## Validação e riscos

- Typecheck/build e testes focados de tema.
- Risco baixo: isolamento CSS e testes de restauração previnem vazamento para a vitrine e outros temas.

## Reversão

Remover a entrada `rose-atelier`, os seletores isolados e seus testes; as definições dos demais temas permanecem intactas.
