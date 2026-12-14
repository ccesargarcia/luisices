# Plano de implementação — firestore-rules-reengineering

## Etapa 6: `pricingSettings` e Storage multi-tenant

### `pricingSettings`

`pricingSettings/{uid}` contém salário desejado, despesas mensais, jornada e margens. O usuário decidiu que somente o proprietário do documento e admins podem ler ou gravar esses dados. Funcionários não recebem acesso via `pricing.view` ou `pricing.edit`; exclusão do cliente permanece negada porque não há consumidor inventariado.

| Operação | Proprietário ativo não funcionário no UID do documento | Admin | Funcionário, inclusive vinculado e com permissão `pricing.*` |
|---|---:|---:|---:|
| `get` | Permitir | Permitir | Negar |
| `list` | Negar (não há caller) | Negar (não há caller) | Negar |
| `create` / `update` | Permitir com `data.userId` ausente ou igual ao UID do caminho | Permitir mantendo `data.userId` coerente com o caminho | Negar |
| `delete` | Negar | Negar | Negar |

`Pricing` usa `targetUid` para carregar configurações, mas `saveStudioSettings` antes escrevia sempre no UID autenticado. O serviço e o componente devem aceitar o UID alvo para que admin consiga salvar a configuração selecionada; a Rules restringe qualquer UID arbitrário a admin. Funcionários não veem a aba de custos privados e continuam usando os valores padrão locais no cálculo quando a configuração não é legível.

### Arquivos no Firebase Storage

O Storage mantém prefixos e políticas distintas. Leitura de ativos públicos continua pública por compatibilidade com URLs CDN; o serviço de fotos de clientes persiste um path Storage e exige autenticação. Para funcionários, qualquer exceção de acesso ao prefixo do dono depende tanto do vínculo `createdBy`/`invitedBy` quanto da ação do módulo.

| Prefixo | Leitura | Criar | Substituir conteúdo | Excluir |
|---|---|---|---|---|
| `users/{uid}/avatar`, `logo`, `tracking-logo`, `banner`, `catalog-*` | Pública, conforme contrato atual de imagem de perfil/vitrine | Dono do UID ou admin | Dono ou admin, somente arquivo existente; tracking logo mantém allowlist MIME | Dono ou admin |
| `users/{uid}/products` | Pública | Dono/admin; funcionário do tenant com `products.create` | Upload de conteúdo para objeto existente negado; `products.edit` cobre metadados | Dono/admin; funcionário do tenant com `products.delete` |
| `users/{uid}/customers` | Dono/admin; funcionário do tenant com `customers.view` | Dono/admin; funcionário do tenant com `customers.create` | Upload de conteúdo para objeto existente negado; `customers.edit` cobre metadados | Dono/admin; funcionário do tenant com `customers.delete` |
| `users/{uid}/gallery` | Privada: dono com `gallery.view`, admin ou funcionário vinculado com `gallery.view` | Ação correspondente `gallery.create` | Upload de conteúdo para objeto existente negado; `gallery.edit` cobre metadados | Ação `gallery.delete` |
| `store/products` | Pública | Admin ou permissão de loja `create`, com metadata do remetente | Admin ou permissão `edit` e metadata do remetente original | Admin ou permissão `delete` e metadata do remetente original |
| `store/catalog-*` | Pública | Admin ou permissão `settings.create`, com metadata do remetente | Admin ou permissão `settings.edit` e metadata do remetente original | Admin ou permissão `settings.delete` e metadata do remetente original |
| `users/{uid}/orders/{id}` e `email_draft` | Mantém as regras da Etapa 2 e de e-mail | Mantém autorização pelo pedido ou pelo dono/admin de `email_draft` | Mantém autorização atual; anexos de pedido não alteram política nesta etapa | Mantém autorização atual |
| `emails/**`, `public/**` | E-mails por permissão; estáticos públicos | Backend/admin conforme regra existente | Negado, salvo operações já server-side | `emails.delete` ou admin, conforme regra existente |

Novos uploads de arquivos de usuário exigem `create` e não substituem o conteúdo de objetos existentes; `edit` permite alterações de metadados. Funcionários só cruzam para um UID cujo profile os vincula via `createdBy` ou, se ausente, `invitedBy`. Admin mantém o acesso administrativo existente.

## Segurança, contratos e riscos

- Admin SDK/Functions não herdam Firestore Rules ou Storage Rules. Escritas backend permanecem sujeitas aos testes de validação e autorização do servidor.
- Não muda schemas ou formatos de API/tools do Copiloto/Gemini e MCP/ChatGPT. A estimativa de funcionários passa a usar os padrões explícitos do produto e não consulta salário/custos privados; owner/admin continuam usando configurações persistidas. A tela de custos privados fica indisponível a funcionários.
- Os ativos públicos e URLs CDN mantêm o contrato atual; download bearer não se torna autenticado por sessão ao alterar Storage Rules.
- Fotos de cliente/produto podem ser criadas ou excluídas pelo funcionário vinculado somente com a ação de módulo correspondente; `edit` altera metadados, e o upload para objeto existente continua negado. Prefixo de outro tenant permanece negado.
- Sem migração de arquivos. A execução local anterior da suíte Storage falhou ao buscar profiles ausentes no Storage Emulator (`storage.rules:7`); validar os casos novos em execução isolada e CI e registrar esse limite se persistir.

## Validação e entrega

- Firestore Emulator: owner, admin, funcionário com `pricing.view/edit`, funcionário em UID não vinculado, criação, leitura, update, delete e UID embutido incoerente.
- Storage Emulator: proprietário/admin, funcionário vinculado e não vinculado; ações `view/create/edit/delete`; arquivos novos versus existentes; prefixo correto e prefixo de outro tenant; MIME e tamanho permanecem válidos.
- Typecheck, suites de segurança exigidas e integração. Investigar toda negação inesperada e checar logs para `maximum of 1000 expressions`.
- Atualizar `spec.md`/`tasks.md`, revisar os callsites do app, abrir PR e aguardar checks e review do Codex.
- Concluído: PR #333 integrada em `develop` (`fcd7d2aa`) e deploy Dev finalizado em 09/12/2026. O usuário confirmou em 10/12/2026 que a validação manual da Etapa 6 funcionou, exceto o subpasso de tentar o upload na conta de outro ateliê, que foi pulado. A negação cross-tenant continua coberta pelos testes do Emulator (354 aprovados, 6 ignorados); não foi confirmada manualmente. Produção fora do plano.

## Reversão

Reverter a PR restaura as permissões anteriores, sem migração de dados. Se o Storage Emulator ou a UI revelar um fluxo legítimo ausente, adicionar a exceção específica por tenant/ação e cobri-la; não restaurar autorização genérica por pasta ou UID.
