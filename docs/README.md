# 📚 Documentação do Ecossistema Luisices

Este diretório consolida a documentação técnica oficial, arquitetura viva e especificações do sistema **Luisices (Papelaria de Afeto & Gestão de Ateliê)**.

---

## 🏛️ Guias Oficiais & Arquitetura Viva

| Processo | Foco & Quando Consultar |
| :--- | :--- |
| **[Spec-Driven Development](../specs/README.md)** | Processo de especificação, constituição, modelos e workflows compatíveis com Antigravity. |
| **[Time de Agentes Especialistas](TIME_DE_AGENTES.md)** | Organização dos 16 agentes especialistas (5 do núcleo fixo + 11 sob demanda), matriz por demanda e definições em `.agents/agents/`. |

### Guias do sistema

| Documento | Foco & Quando Consultar |
| :--- | :--- |
| **[Changelog](../CHANGELOG.md)** | Histórico de entregas, correções e mudanças de segurança. |
| **[Changelog e releases](CHANGELOG_E_RELEASES.md)** | Como registrar mudanças, escolher versões e criar tags e Releases após validar uma entrega. |
| **[Design System](../design.md)** | Diretrizes estéticas de *Papelaria de Afeto*, tokens de cores, componentes compartilhados, acessibilidade e revisão visual mobile. |
| **[Funcionalidades](FUNCIONALIDADES.md)** | Catálogo completo de módulos funcionais (pedidos, clientes, vitrine pública, e-mails corporativos, WhatsApp, financeiro e estoque). |
| **[Dependências & Arquitetura](DEPENDENCIAS_E_ARQUITETURA.md)** | Visão estrutural de serviços, entrypoints frontend/backend, modelo de dados multi-tenant e pipelines de deploy. |
| **[Operação e recuperação](OPERACAO_E_RECUPERACAO.md)** | Auditoria de pedidos, validação E2E, diagnóstico de falhas e recuperação de deploy ou dados. |
| **[Recuperação HTTPS do GitHub Pages](GITHUB_PAGES_CERT_RECOVERY.md)** | Runbook para renovação do certificado de `luisices.com.br` e `www` atrás da Cloudflare. |
| **[Monitoramento TLS do GitHub Pages](GITHUB_PAGES_ORIGIN_TLS_MONITORING.md)** | Verificação diária do certificado de origem do GitHub Pages e integração com monitor Push do Uptime Kuma. |
| **[Segurança de pedidos e limite CEL](SEGURANCA_LIMITE_CEL_PEDIDOS.md)** | Limite de avaliações do Firestore, separação entre gravação direta e Function, autorização e testes de regressão para pedidos e orçamentos com 1–20 itens. |
| **[Modelagem de ameaças](MODELAGEM_AMEACAS_SEGURANCA.md)** | Ativos, atores, limites de confiança, controles observados, ameaças STRIDE, riscos residuais e prioridades de mitigação. |
| **[Autorização de escrita financeira](../specs/features/security-financial-write-authorization/spec.md)** | Prova local, escopo das novas regras, soft delete transacional, critérios de aceitação e limites de publicação. |
| **[Métricas de pedidos removidos](../specs/features/soft-delete-financial-metrics/spec.md)** | Classificação de soft deletes não pagos, métricas e validação Dev/Beta. |
| **[Idempotência e recuperação de pedidos](IDEMPOTENCIA_PEDIDOS.md)** | Chaves de operação, recibos transacionais, retomada após timeout e limites da recuperação no navegador. |
| **[Copiloto de IA](COPILOTO_IA.md)** | Especificação do subsistema de inteligência artificial (Google Gemini), ferramentas (Function Calling), orçamentos de token e system prompt. |
| **[Integração ChatGPT & MCP](INTEGRACAO_CHATGPT_MCP.md)** | Manual da API do Plugin ChatGPT e servidor MCP (OpenAPI 3.0.3, OAuth 2.1, 45 ferramentas, escopos, widgets e idempotência); inclui o estado da migração Beta pelo gateway e mantém os contratos distintos das nove ferramentas do Copiloto Gemini. |
| **[Especificação Alexa](ESPECIFICACAO_ALEXA_ANTIGRAVITY.md)** | Especificação técnica e arquitetura de integração da Skill da Alexa. |
| **[Backend Cloud Functions](../functions/README.md)** | Organização de micro-serviços, triggers, webhooks e tarefas agendadas no Firebase Gen2 / Cloud Run. |
| **[Fluxo coordenado de deploy](DEPLOYMENT_RELEASE_FLOW.md)** | Integração em `develop`, release em `main`, execução seletiva e proteção para PRs Beta-only. |
| **[Desempenho das Functions](DESEMPENHO_FUNCTIONS.md)** | Carregamento por domínio, preferência REST, escala para zero, medição e validação de cold start. |
| **[Vercel Beta e Dev](VERCEL_BETA_ROUTING.md)** | Projetos e deploys Vercel isolados, promoção manual do Beta, Functions em Dev/Beta, roteamento e runbook de rollback para Firebase/GCP. |
| **[Pendências de migração Vercel](MIGRACAO_VERCEL_PENDENCIAS.md)** | Inventário do que já está na Vercel, pendências recomendadas para Dev/Beta e Produção, e serviços que permanecem no GCP. |

---

## 🔒 Diretrizes de Governança & Segurança

- **Segregação de Dados:** Nunca inclua credenciais, segredos de produção, tokens de API, e-mails reais de clientes ou faturas de faturamento (IDs de contas de billing GCP) na documentação versionada.
- **Documentação Viva:** Ao alterar fluxos de dados, regras de negócio ou permissões de segurança, atualize diretamente o guia do módulo correspondente (`FUNCIONALIDADES.md` ou `DEPENDENCIAS_E_ARQUITETURA.md`).
- **Relatórios Temporários:** Relatórios pontuais de depuração, evidências efêmeras de testes e rascunhos de investigação devem ser mantidos em diretórios de trabalho locais (scratchpad) ou descartados após a entrega.
