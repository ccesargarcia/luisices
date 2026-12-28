# Luisices — contexto para Gemini / Antigravity

A constituição operacional deste repositório é o `AGENTS.md` da raiz, e as regras sempre ativas ficam em `.agents/rules/`. Importe os dois arquivos centrais:

@./AGENTS.md
@./.agents/rules/revisor-rigido.md

Regra que vale mesmo sem importação: nenhum PR avança sem o protocolo de revisão rígida de `.agents/rules/revisor-rigido.md` (revisor independente com veto, testes fail-first, re-review como varredura completa).
