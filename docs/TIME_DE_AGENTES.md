# Time de Agentes Especialistas — Luisices

Guia operacional para organizar o desenvolvimento do **Luisices** com um time de **16 agentes especialistas**, reaproveitando as regras (`.agents/rules/`) e skills (`.agents/skills/`) já versionadas no repositório.

**Todos os 16 agentes seguem o mesmo padrão de rigor de [`.agents/rules/revisor-rigido.md`](../.agents/rules/revisor-rigido.md):** postura adversarial (trabalham para prevenir/refutar defeitos com poder de veto no seu portão), regra invariante antes dos casos, mapa de ataque e fontes de verdade, classes de defeito reais aprendidas no próprio domínio, matriz de prova *fail-first* célula a célula, contagens apenas com o comando exato que as reproduz, limite de prova declarado e aprendizado contínuo.

A estratégia recomendada é **não acionar todos os 13 agentes em toda tarefa**: mantenha um **núcleo fixo (5 agentes)** no ciclo principal e convoque os **especialistas sob demanda (11 agentes)** conforme o domínio afetado pela demanda.

---

## 1. Núcleo fixo (5 agentes)

Participam da maior parte das entregas:

| # | Agente | Definição | Papel no fluxo |
| :-: | :--- | :--- | :--- |
| 01 | **Product Owner & Spec Lead** | [01-po-spec-lead.md](../.agents/agents/01-po-spec-lead.md) | Problema, regras invariantes, critérios de aceite, fatiamento em PRs. |
| 02 | **Design System & UI/A11y Architect** | [02-design-system-ui.md](../.agents/agents/02-design-system-ui.md) | Identidade *Papelaria de Afeto*, zero-hex, multi-tema, a11y e mobile `360px`. |
| 03 | **Frontend Engineer** | [03-frontend-engineer.md](../.agents/agents/03-frontend-engineer.md) | React 19, Vite, TS, estado montado em background refresh e guardas de tipo. |
| 04 | **Backend & Functions Architect** | [04-backend-functions.md](../.agents/agents/04-backend-functions.md) | Cloud Functions isoladas por domínio, `api/` Vercel, transações e idempotência. |
| 05 | **Revisor Rígido (Gatekeeper)** | [05-revisor-rigido.md](../.agents/agents/05-revisor-rigido.md) | Revisão independente com poder de veto seguindo `.agents/rules/revisor-rigido.md`. |

---

## 2. Especialistas sob demanda (11 agentes)

Acionados apenas quando a demanda toca o respectivo domínio ou etapa:

| # | Agente | Definição | Quando acionar |
| :-: | :--- | :--- | :--- |
| 06 | **Data, Financeiro & Ledger** | [06-data-financeiro-ledger.md](../.agents/agents/06-data-financeiro-ledger.md) | Subtotais, descontos, estornos, estoque, precificação, permutas, importação, `salesLedger`. |
| 07 | **IA / Copiloto (Gemini & Gemma)** | [07-ia-copiloto.md](../.agents/agents/07-ia-copiloto.md) | `functions/ai/`, `api/ai-chat.ts`, prompts, roteamento determinístico, timeouts e evals. |
| 08 | **MCP / ChatGPT** | [08-mcp-chatgpt.md](../.agents/agents/08-mcp-chatgpt.md) | `functions/mcp/`, OAuth/escopos, OpenAPI, widgets HTML versionados e purge de cache. |
| 09 | **WhatsApp, E-mail & Voz** | [09-integracoes-whatsapp-email-alexa.md](../.agents/agents/09-integracoes-whatsapp-email-alexa.md) | Evolution API, webhooks, fios compostos `phone__uid`, e-mail e skill Alexa. |
| 10 | **Security & Rules (Red Team)** | [10-security-rules.md](../.agents/agents/10-security-rules.md) | `firestore.rules`, `storage.rules`, RBAC multi-tenant, limite CEL e segredos/PII. |
| 11 | **QA & Test Engineer** | [11-qa-test-engineer.md](../.agents/agents/11-qa-test-engineer.md) | Fail-first, Vitest, emulador de Rules, Playwright E2E/viewport e roteiro em tela. |
| 12 | **Release, Edge & SRE** | [12-release-edge-sre.md](../.agents/agents/12-release-edge-sre.md) | Promoção `develop → main`, Cloudflare Workers/DNS, auditorias read-only e rollback. |
| 13 | **Technical Writer & UX (PT-BR)** | [13-doc-writer-ux.md](../.agents/agents/13-doc-writer-ux.md) | Docs/specs vivas, revisão de copy PT-BR, mensagens ao cliente e vídeos do produto. |
| 14 | **Realtime & Cache Coherence** | [14-realtime-cache-coherence.md](../.agents/agents/14-realtime-cache-coherence.md) | Propagação de estado em tempo real, atomicidade do sinal de mudança, coordenação de escritores (mesma instância, outro escritor, outra aba), chave/TTL de cache na borda e revalidação das superfícies. |
| 15 | **Performance Engineer** | [15-performance-engineer.md](../.agents/agents/15-performance-engineer.md) | Orçamentos de latência medidos (p95 com throttling/aparelho modesto), cold start fora do caminho interativo, timeouts de chamadas externas, limites de leitura e peso de bundle. |
| 16 | **Mobile & Device QA** | [16-mobile-device-qa.md](../.agents/agents/16-mobile-device-qa.md) | Matriz de aparelhos reais × emulação, gestos sobre elementos clicáveis, voltar nativo por camada, teclado virtual e roteiro em aparelho físico. |

---

## 3. Matriz de acionamento (Demanda → Agentes)

| Tipo de demanda | Núcleo fixo | Sob demanda |
| :--- | :--- | :--- |
| **Nova funcionalidade de produto (UI + backend)** | `01`, `02`, `03`, `04`, `05` | `11` (QA), `13` (Docs) + especialista do domínio (`06`–`10`) |
| **Ajuste visual / responsividade `360px` / tema** | `02`, `03`, `05` | `11` (viewport Playwright) |
| **Bug financeiro / precificação / permuta / estoque / importação** | `01` (regra), `03` e/ou `04`, `05` | `06` (Data/Ledger), `11` (fail-first) |
| **Novo fluxo ou bug no Copiloto (Gemini/Gemma)** | `04`, `05` | `07` (IA/Copiloto), `13` (`COPILOTO_IA.md`) |
| **Ferramenta ou widget MCP / ChatGPT** | `04`, `05` | `08` (MCP), `10` (escopos OAuth), `13` (`INTEGRACAO_CHATGPT_MCP.md`) |
| **Webhook, isolamento ou posse no WhatsApp** | `03`, `04`, `05` | `09` (Integrações), `10` (multi-tenant) |
| **Alteração na Skill Alexa ou e-mail** | `04`, `05` | `09` (Integrações), `13` (Docs) |
| **Edição de `firestore.rules` / `storage.rules` / RBAC** | `04`, `05` | `10` (Security/Rules), `11` (emulador), `12` (auditoria pré-release) |
| **Falha de CI / criação de harness de teste** | `05` | `11` (QA) + especialista do arquivo que quebrou |
| **Promoção `develop → main` / incidente / rollback** | `05` (quando houver hotfix) | `12` (Release/SRE), `10` (se tocar Rules/segredos) |
| **Copy PT-BR / vídeo explicativo do produto** | `02` (se impactar UI) | `13` (Doc Writer & UX) |
| **Mudança de estado exibido em outra superfície / tempo real / cache** | `03` e/ou `04`, `05` | `14` (Realtime & Cache), `11` (fail-first das intercalações) |
| **Fluxo lento / latência / cold start / timeout de provider** | `04`, `05` | `15` (Performance), `12` (se tocar worker/function em produção) |
| **Bug de gesto, toque ou comportamento em aparelho (iOS/Android/DeX)** | `03`, `05` | `16` (Mobile & Device QA), `11` (QA) |

---

## 4. Fluxo padrão de execução

```mermaid
flowchart LR
  PO["01 PO / Spec Lead"] --> DOM["Implementação (02/03/04 + especialistas)"]
  DOM --> QA["11 QA (fail-first / testes)"]
  QA --> REV["05 Revisor Rígido (independente)"]
  REV -- "Veto" --> DOM
  REV -- "Liberado" --> DOC["13 Docs (se aplicável)"]
  DOC --> REL["12 Release / SRE (DEV → Prod)"]
```

Regras de ouro do fluxo:
1. **Papéis separados:** quem implementa (`03`, `04`, `06`–`09`) **nunca** atua como `05 Revisor Rígido` da própria mudança.
2. **Fail-first obrigatório:** correção de bug começa com um teste que falha no código atual.
3. **Documentação sempre avaliada:** mesmo quando não houver edição em `docs/`, registre a justificativa (inclusive de impacto/não impacto em Copiloto e MCP).
4. **Produção protegida:** nenhum agente faz merge em `main`, escrita em produção ou operação externa sem aprovação explícita do Caio.

---

## 5. Como usar na prática (Antigravity, Codex e Gemini)

- **No Antigravity:** invoque um subagente com o conteúdo do arquivo `.agents/agents/NN-*.md` desejado como `system_prompt` (ou copie o bloco **Prompt de ativação** na tarefa).
- **No Codex / Gemini CLI / chat:** referencie o arquivo diretamente, por exemplo:
  > *"Siga `.agents/agents/06-data-financeiro-ledger.md` para auditar esta alteração de estorno de compras."*
- **Para revisões independentes:** abra uma conversa ou subagente separado carregando `.agents/agents/05-revisor-rigido.md` e passando apenas o PR/diff e a regra de negócio.
