# Mensagem de WhatsApp do pedido personalizável

- **ID:** `custom-order-whatsapp-message`
- **Status:** Concluída localmente
- **Responsável:** Não definido
- **Atualizado em:** 2026-12-04
- **Referências:** `src/app/utils/whatsapp.ts`, `src/app/components/settings/WhatsAppTemplateSection.tsx`

## Problema e contexto

O botão de WhatsApp nos cards e na tabela do pedido abre uma mensagem montada integralmente por código. O usuário já consegue personalizar saudação e assinatura usadas em orçamentos, mas esses campos não alteram a mensagem do pedido.

## Objetivos

- Permitir que cada usuário edite o corpo completo da mensagem aberta a partir do pedido.
- Disponibilizar campos dinâmicos para dados do pedido e pré-visualização.
- Preservar o modelo atual como padrão e manter intactos os fluxos de checkout, API e orçamentos.

## Fora de escopo

- Personalizar lembretes de pagamento, mensagens de checkout da lojinha ou mensagens geradas pelo Copiloto/MCP.
- Envio automático de mensagens. O WhatsApp continua sendo aberto para revisão e envio manual.

## Atores e permissões

| Ator | Ações permitidas | Restrições/negações |
|---|---|---|
| Usuário autenticado com acesso às Configurações | Editar e salvar modelo nas configurações da conta | O sistema não envia a mensagem; dados variáveis provêm do pedido selecionado |

## Requisitos funcionais

- **RF-1:** A configuração permite editar o corpo completo da mensagem do pedido.
- **RF-2:** O modelo substitui campos suportados: `{empresa}`, `{nome}`, `{produto}`, `{quantidade}`, `{valor}`, `{entrega}`, `{status}`, `{pagamento}`, `{producao}` e `{observacoes}`.
- **RF-3:** Campos opcionais sem dados são removidos sem deixar marcadores literais.
- **RF-4:** A pré-visualização mostra um exemplo preenchido e a configuração salva é usada pelos botões de WhatsApp no card e na tabela.
- **RF-5:** Campo desconhecido permanece visível para permitir correção do modelo.

## Critérios de aceitação

- **CA-1 (RF-1, RF-2):** Alterar a ordem e o texto do modelo muda o texto aberto no WhatsApp com os dados correspondentes do pedido.
- **CA-2 (RF-3):** Sem pagamento, workflow ou observação, os slots opcionais não aparecem como `{campo}`.
- **CA-3 (RF-4):** A mensagem padrão mantém o conteúdo funcional anterior e continua abrindo o mesmo telefone do pedido.
- **CA-4 (RF-5):** Placeholders não reconhecidos continuam no texto, sem falha na geração.

## Requisitos não funcionais e integridade

- Segurança/privacidade: não adicionar transmissão ou armazenamento externo; usar o documento de configurações da conta já existente.
- Integridade/idempotência: não aplicável, pois pedido e API não são alterados.
- Acessibilidade/desempenho/observabilidade: controles existentes e textarea rotulado; sem dependências novas.
- Compatibilidade de API/dados: campo opcional no documento existente; mensagens salvas sem esse campo usam o modelo padrão.

## Erros e casos-limite

- Modelo vazio usa o texto padrão.
- Campos desconhecidos são preservados no texto para correção manual.
- Campos opcionais sem valor são substituídos por vazio.

## Dados e contratos afetados

- Novo campo opcional `whatsappOrderTemplate` em `users/{uid}/settings/profile`; sem alteração em APIs ou estruturas de pedido.

## Impacto na documentação

- Guias/specs revisados: `docs/FUNCIONALIDADES.md`, `.agents/skills/luisices-documentation/SKILL.md`, `specs/README.md` e código ativo.
- Documentação atualizada: `docs/FUNCIONALIDADES.md` e esta spec.
- Índices, exemplos, comandos ou links afetados: nenhum índice global exige nova entrada.
- Impacto no Copiloto (Gemini): não impactado; este recurso atua apenas no botão manual do pedido e não altera prompts, ferramentas ou permissões.
- Impacto no MCP/ChatGPT: não impactado; nenhum schema, ferramenta ou escopo MCP muda.
- Diferenças de comportamento Copiloto/MCP: preservadas; ambos continuam fora deste escopo.

## Decisões e dúvidas

- **Confirmado:** escopo é a mensagem aberta pelo botão no pedido do painel.
- **Proposto e implementado:** modelo completo por conta com campos dinâmicos e conteúdo padrão equivalente ao texto anterior.
- **Em aberto:** nenhum.

## Validação

- `npm run typecheck`
- `npx vitest run tests/unit/whatsapp-utils.test.ts`

## Evidências de conclusão

- `npm run typecheck`: aprovado.
- `npx vitest run tests/unit/whatsapp-utils.test.ts --reporter=verbose`: 16 testes aprovados.
- `npm run build`: aprovado; Vite exibiu avisos de placeholders `__VITE_PUBLIC_ASSET__` não resolvidos, mantidos para resolução em runtime.
- Não houve deploy.
