# Plano de implementação — firestore-rules-reengineering

## Etapa atual: restringir documentos do usuário

Remover a autorização genérica de `users/{uid}/...` e autorizar somente os documentos Firestore usados diretamente pelo cliente. O inventário separou os caminhos Firestore de Storage e confirmou três caminhos: `settings/profile`, `metadata/quoteCounters` e `metadata/counters`. As demais gravações de contador identificadas usam Functions/Admin SDK, que não são avaliadas pelas Rules.

| Caminho | Acesso cliente planejado | Compatibilidade e motivo |
|---|---|---|
| `users/{uid}/settings/profile` | Dono pode ler, criar e atualizar. Exclusão negada; payload `userId`, quando presente, deve corresponder ao UID do caminho. | O serviço de configurações atualiza esse documento com preferências e personalização; nenhum consumidor cliente de exclusão foi encontrado. |
| `users/{uid}/metadata/quoteCounters` | Dono pode ler. Criar somente `{quoteCount: 1}`; update só pode alterar `quoteCount` por incremento unitário. Sem delete ou list. | A numeração de orçamentos ainda usa transação Firestore cliente; Functions/Admin SDK também escrevem nesse caminho. |
| `users/{uid}/metadata/counters` | Dono pode ler. Criar somente `{orderCounter: 1}`; update só pode alterar `orderCounter` por incremento unitário. Sem delete ou list. | Mantém o fallback cliente de teste; o fluxo de produção de pedidos usa Functions/Admin SDK. |
| Outros documentos e subcoleções | Sem acesso Firestore cliente. | Não foram encontrados consumidores cliente no inventário. Migração e integrações backend usam Admin SDK. Reavaliar se um fluxo legítimo for introduzido. |

## Segurança, integridade e compatibilidade

- Escopo é sempre o UID autenticado e ativo; leitura ou escrita em outro UID é negada.
- Contadores não aceitam salto, decremento, campos adicionais na criação, mutação de outros campos ou exclusão por cliente.
- Preferências mantêm campos legados sem uma allowlist de conteúdo nesta etapa; este trabalho restringe caminhos, operações e identidade do documento.
- As rotinas Admin SDK/Functions não herdam as Rules. Seus testes de validação e autorização backend continuam necessários.
- Não muda schema público, UI, contrato de API, ferramentas do Copiloto/Gemini nem MCP/ChatGPT. Uploads em `users/...` no Firebase Storage não são documentos Firestore e não são alterados por esta etapa.
- Nenhuma migração de dados está prevista. Documentos não inventariados continuam disponíveis para rotinas Admin SDK, mas o cliente não poderá lê-los nem gravá-los.

## Validação e entrega

- Regressões no Firestore Emulator para os três caminhos: operações permitidas, UID cruzado, delete, leitura/listagem e escrita em caminhos não inventariados.
- Typecheck e suites de segurança indicadas pela skill de Firestore; integração completa e logs do Emulator sem `maximum of 1000 expressions` nem erros inesperados de Rules.
- Revisar diff e documentação, abrir PR para `develop`, aguardar checks e review do Codex antes do merge.
- Depois do deploy automático em Dev, validar com dados de teste a criação de orçamento, configurações e numeração; só então marcar a etapa concluída. Produção permanece fora do plano.

## Riscos e reversão

Uma operação cliente ainda não mapeada sob `users/{uid}/...` pode passar a falhar. O inventário de referências e os testes de fluxos autorizados reduzem esse risco; após a PR, erros legítimos em Dev devem ser triados pelo caminho/documento exato, sem restaurar um catch-all amplo.

Reverter a alteração das Rules restaura o comportamento anterior sem migração de dados. A revisão da matriz de `pricingSettings` e arquivos permanece na Etapa 6.
