# Plano de implementação — weekly-calendar-tag-filter

## Abordagem

Usar `Order.tags` já carregado, derivar opções dos pedidos da semana, codificar os valores das tags separadamente do sentinel “Todas as tags”, filtrar em memória e reaproveitar `getTextColor` nos chips dos cartões. Reexecutar a medição de overflow após loading/error e quando o modo mudar; descartar gesto de arraste pendente quando `buttons` não indicar botão esquerdo pressionado. Não alterar backend nem schema.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração |
|---|---|---|
| Agenda | `src/app/pages/WeeklyCalendar.tsx` | Select de tag, combinação com status e chips em modo dia/quadro. |
| Lógica pura | `src/app/utils/orderTagFilters.ts` | Deduplicação, normalização e correspondência de tags. |
| Testes | `tests/unit/order-tag-filters.test.ts` | Cobrir opções e filtragem. |
| Docs | `docs/FUNCIONALIDADES.md` | Registrar filtro e cartões com tags. |

## Contratos e compatibilidade

- API/schema: sem mudanças; leitura dos campos existentes.
- Dados/migração: não aplicável.
- Copiloto e MCP/ChatGPT: sem impacto; fluxo visual da agenda apenas.

## UX, segurança e validação

- Manter tokens semânticos e comportamento touch-friendly no filtro.
- Não mudar autorização ou visibilidade; a lista usa os pedidos que a agenda já recebeu.
- Validar com typecheck, build e teste unitário do utilitário.

## Reversão

Remover seletor, chips e utilitário/testes; nenhum dado precisa ser revertido.
