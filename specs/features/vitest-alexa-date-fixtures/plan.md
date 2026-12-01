# Plano — vitest-alexa-date-fixtures

## Abordagem

Seguir o padrão já usado por outros testes Alexa: congelar `Date` para 24/10/2026 no `beforeEach` e restaurar timers reais no `afterEach`. Usar `--reporter=dot` no job rápido e registrar a orientação no runbook de troubleshooting.

## Componentes

| Área | Arquivo | Alteração |
|---|---|---|
| Testes Alexa | `tests/unit/alexa/pricing-modes.test.ts` | Relógio determinístico para fixtures futuras |
| CI | `.github/workflows/pr-checks.yml` | Reporter Vitest com resumo de falhas |
| Operação | `.github/TROUBLESHOOT_TESTS.md` | Documentar padrão e diagnóstico |

## Validação e riscos

- Executar testes focados, suíte unitária e typecheck.
- Risco: congelar `Date` pode interferir em expiração; restringir fake timers a `Date` e restaurá-los após cada teste.
- Reversão: reverter as alterações nos três componentes.
