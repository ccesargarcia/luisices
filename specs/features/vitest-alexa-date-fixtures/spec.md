# Estabilidade dos testes de data Alexa e diagnóstico Vitest

- **ID:** `vitest-alexa-date-fixtures`
- **Status:** Concluída
- **Atualizado em:** 2026-12-01
- **Referências:** `.github/workflows/pr-checks.yml`; `.github/TROUBLESHOOT_TESTS.md`; `tests/unit/alexa/pricing-modes.test.ts`

## Contexto e objetivo

O job rápido da PR falhou quando fixtures Alexa com entrega em 20/11/2026 passaram a ser datas passadas. O reporter padrão não mostrou as asserções que falharam no log do CI. Fixar o relógio nos testes afetados e usar reporter que exponha resultados e falhas.

## Requisitos e critérios

- **RF-1:** A suíte de preços Alexa fixa o relógio em uma data anterior às fixtures e restaura timers após cada teste.
- **CA-1:** Os testes de preços e diálogo passam sem depender da data real do runner.
- **RF-2:** O job rápido da PR usa reporter Vitest que identifica falhas no log.
- **CA-2:** Uma falha de teste apresenta a lista de testes/assertivas sem exigir reporter manual.

## Segurança e compatibilidade

Sem mudanças de código de produto, APIs, dados ou permissões. O relógio falso afeta somente o arquivo de teste e só substitui `Date`; timers reais são restaurados após cada cenário.

## Documentação e impacto de IA

- Atualizados: `.github/TROUBLESHOOT_TESTS.md` e catálogo `specs/features/README.md`.
- Copiloto (Gemini): não impactado.
- MCP/ChatGPT: não impactado; não há alteração de ferramentas, schemas ou autenticação.

## Validação

Executar o arquivo de teste Alexa, a suíte unitária e `npm run typecheck`; conferir `git diff --check` e a execução do job na PR. Distinguir execução local com dependências existentes do CI que instala versões do lockfile.

## Evidências

O teste Alexa focalizado passou: 31/31. A suíte local passou: 145 arquivos e 1.535 testes aprovados, 1 ignorado; typecheck passou. A worktree usou Vitest 5.1.1 instalado no workspace, enquanto o lockfile da PR resolve 5.0.1. O CI da PR passou com as dependências do lockfile no commit `b3b3004`; a revisão Codex desse commit terminou sem achados. Nenhum deploy foi executado.
