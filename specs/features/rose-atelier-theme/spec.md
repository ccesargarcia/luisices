# Tema visual Pink Luisices

- **ID:** `rose-atelier-theme`
- **Status:** Concluída localmente
- **Responsável:** Luisices
- **Atualizado em:** 2026-12-04
- **Referências:** `design.md`; `docs/FUNCIONALIDADES.md`; `src/styles/theme.css`; `src/app/utils/themePresets.ts`; handoff Stitch “Especificação de implementação — Tema Pink Luisices”.

## Problema e contexto

O seletor oferece Warm Paper, escuro e três temas escuros customizados, mas não uma alternativa clara com identidade pink visível. O Stitch propôs `rose-atelier` com fundo blush, cartões rosados e ações em rosa profundo.

## Objetivos

- Disponibilizar Pink Luisices como tema claro opcional no seletor de aparência.
- Aplicar tokens e atmosfera somente quando `rose-atelier` estiver ativo.
- Manter Warm Paper, dark, Deep Ocean, Forest Glow, Sunset Amber e system inalterados.

## Fora de escopo

- Alterar a identidade visual padrão ou os tokens globais `:root`.
- Alterar layout, tipografia, espaçamento, API, persistência de pedidos ou vitrine pública.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Usuário autenticado | Selecionar Pink Luisices nas preferências visuais. | O tema muda apresentação, não permissões nem dados. |

## Requisitos funcionais

- **RF-1:** Registrar `rose-atelier` como tema claro customizado.
- **RF-2:** Aplicar os tokens derivados do handoff Stitch exclusivamente em `.rose-atelier` e `[data-theme="rose-atelier"]`; manter a atmosfera restrita ao body sob esses seletores.
- **RF-3:** Classificar o tema como claro no Sonner e restaurá-lo corretamente após sair da vitrine pública.

## Critérios de aceitação

- **CA-1 (RF-1):** O tema aparece no seletor de aparência e no menu compacto sem substituir o tema atual do usuário.
- **CA-2 (RF-2):** Com o tema inativo, os valores `:root` permanecem idênticos; com o tema ativo, fundo blush e primário rosa profundo são visíveis.
- **CA-3 (RF-2, RF-3):** Alternar temas existentes conserva sua aparência; entrar e sair da vitrine remove e restaura `rose-atelier` com `color-scheme: light`.

## Requisitos não funcionais e integridade

- Segurança/privacidade: não aplicável; nenhuma autorização ou dado novo.
- Integridade/idempotência: não aplicável.
- Acessibilidade: manter os contrastes AA verificados no handoff Stitch para textos e botão principal; preservar foco e controles existentes.
- Compatibilidade: nenhum contrato de API, dado persistido ou classe de outro tema é alterado.

## Dados e contratos afetados

- Preferência existente `theme` no armazenamento local/perfil; novo valor opcional `rose-atelier`.
- Sem mudança de schema/backend.

## Impacto na documentação

- Guias/specs revisados: `design.md`, `docs/FUNCIONALIDADES.md`, `.agents/skills/luisices-design-system/SKILL.md`, handoff Stitch.
- Atualizações: `design.md`, `docs/FUNCIONALIDADES.md` e catálogo de specs.
- Copiloto (Gemini): não impactado; nenhum prompt, ferramenta, dado ou interface do Copiloto muda.
- MCP/ChatGPT: não impactado; nenhum schema, escopo ou integração muda.
- Paridade Copiloto/MCP: não aplicável.

## Decisões e dúvidas

- **Confirmado:** manter id existente `light` para Warm Paper; `rose-atelier` é uma opção distinta e clara.
- **Confirmado:** tokens do tema ficam isolados; nenhuma alteração em `:root` ou no seletor `dark`.

## Validação

- `npm run typecheck`, `npm run build` e testes unitários do registry/restauração de temas.
- Inspeção do diff para confirmar ausência de alterações nos valores base e em seletores globais.

## Evidências de conclusão

- `npm run typecheck`, `npm run build` e `npx vitest run tests/unit/theme-presets.test.ts tests/unit/public-catalog-theme.test.ts` passaram.
- Revisão do diff confirmou que os tokens pink são novos e escopados; `:root` e os blocos de outros temas não foram alterados.
