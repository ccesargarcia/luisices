# Plano de implementação — custom-order-whatsapp-message

## Abordagem

Adicionar um campo opcional às configurações existentes da conta e usá-lo apenas na geração de mensagem iniciada a partir dos componentes de pedido. Um modelo padrão preserva a experiência atual; placeholders documentados permitem reorganizar o corpo inteiro sem alterar APIs.

## Componentes existentes

| Área | Arquivos/módulos atuais | Alteração proposta |
|---|---|---|
| Configurações | `src/app/pages/Settings.tsx`, `src/app/components/settings/WhatsAppTemplateSection.tsx`, `src/services/firebaseSettingsService.ts` | Editar, pré-visualizar e persistir `whatsappOrderTemplate` |
| Mensagem de pedido | `src/app/utils/whatsapp.ts` | Renderizar placeholders e blocos opcionais |
| Botões do painel | `src/app/components/OrderCard.tsx`, `src/app/components/OrderTable.tsx`, `src/app/pages/Dashboard.tsx`, `src/app/pages/ArchivedOrders.tsx` | Informar o modelo e nome do negócio ao gerador sem adicionar contexto de autenticação ao componente de tabela |
| Regressão | `tests/unit/whatsapp-utils.test.ts` | Cobrir modelo customizado, fallback e placeholder desconhecido |

## Contratos, dados e compatibilidade

- Contratos/API/schema: sem alterações de API; campo aditivo e opcional em configurações.
- Dados/migração: sem migração; configurações existentes usam o padrão.
- Integrações/ambientes: WhatsApp continua abrindo para revisão/envio manual.

## Segurança e integridade

- Autorização e ownership: usa a mesma configuração já carregada pelo usuário autenticado.
- Validação/redação/limites: sem interpolação HTML ou execução; chaves limitadas ao mapa de placeholders.
- Transações/idempotência/valores: geração apenas de texto, sem side effects no pedido.
- Ameaças/casos de abuso: não aplicável além do texto livre configurado pelo próprio usuário.

## UX e documentação

- UI/acessibilidade/design system: textarea rotulado, controles existentes, tokens semânticos e amostra preenchida.
- Documentação revisada/atualizada: guia de funcionalidades e esta spec.
- Índices e links: sem novo índice global.
- Copiloto (Gemini): não impactado; ferramenta de geração IA não é alterada.
- MCP/ChatGPT: não impactado; schemas e escopos permanecem iguais.
- Compatibilidade Copiloto/MCP: ambos permanecem independentes do botão manual do painel.

## Validação e riscos

- Typecheck: `npm run typecheck`.
- Testes: `npx vitest run tests/unit/whatsapp-utils.test.ts`.
- Risco: um modelo customizado pode omitir informação; prévia, campos inseríveis e modelo padrão reduzem esse risco. Um placeholder desconhecido permanece literal para poder ser corrigido.

## Reversão

Remover a leitura do campo e restaurar `generateOrderMessage` ao modelo constante; dados persistidos permanecem inertes e não exigem migração reversa.
