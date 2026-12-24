# Auditoria read-only de pré-release — Luisices `develop → main`

Scripts da seção 1 do checklist de pré-release: conferem, **somente com
leitura**, se os dados de produção (`papelaria-dashboard`) combinam com as
premissas das regras novas da `develop`. Nenhum script escreve em nenhum
ambiente; não existe modo `--apply`.

## Arquivos

- `audit-pre-release-prod.mjs` — auditoria completa em um comando.
- `audit-pre-release-prod.test.mjs` — testes com Firestore fake (sem rede).

## Como rodar

1. Os arquivos já vivem em `scripts/` na raiz do repositório Luisices
   (o `firebase-admin` já é devDependency do projeto). Para rodar pelo
   GitHub Actions, use o workflow manual
   `.github/workflows/audit-pre-release-prod.yml` (Actions →
   "Auditoria pré-release (produção, read-only)" → Run workflow,
   confirmando `papelaria-dashboard`); o relatório fica no artefato da
   execução. Os passos abaixo são a alternativa local.
2. Autentique com uma credencial **somente de leitura** no Firestore de
   produção, por exemplo uma conta de serviço com papel de leitura:
   - `export GOOGLE_APPLICATION_CREDENTIALS=/caminho/para/a-chave.json`, ou
   - `gcloud auth application-default login` com uma conta que só lê.
3. Rode a auditoria e guarde o relatório como evidência do checklist:

```bash
node scripts/audit-pre-release-prod.mjs \
  --project=papelaria-dashboard \
  --confirm-read-only=papelaria-dashboard \
  --out=auditoria-pre-release-prod.json
echo "exit code: $?"
```

Códigos de saída: `0` sem bloqueadores, `2` bloqueadores encontrados,
`1` erro de execução ou de argumentos.

Para validar os scripts antes, sem tocar em nenhum ambiente:

```bash
node --test scripts/audit-pre-release-prod.test.mjs
```

## O que é conferido

| Seção do relatório | Premissa das regras novas |
| --- | --- |
| `profiles` | Funcionário ativo tem vínculo de tenant (`createdBy` tem precedência sobre `invitedBy`, como nas Rules) apontando para perfil existente, ativo e não-funcionário. Também conta funcionários com permissão de pricing, que perdem acesso a `pricingSettings`. |
| `orders` | Todo pedido tem `userId`; `assignedTo` aponta para funcionário ativo; pedido anulado financeiramente não tem recebimento. |
| `salesLedger` | Ledger espelha o pedido: mesmo dono, mesmo `assignedTo`, sem órfãos e sem `userId` faltando. Estima o impacto do soft delete nas métricas (`deletedUnpaidNotVoided`). |
| `attachments` | Anexos de pedidos e itens de galeria usam o prefixo `users/{dono do pedido}/orders/{pedido}/`; referências legadas, órfãs ou não reconhecidas são bloqueadores. `email_draft` é contado à parte e não bloqueia. |
| `pricingSettings` | Documento pertence a dono válido (não funcionário) e o campo `userId`, quando existe, bate com o ID do documento. |
| `userPaths` | Sob `users/{uid}/` só existem `settings/profile`, `metadata/quoteCounters`, `metadata/counters` e documentos diretos em `whatsappNoticeTemplates/*` (sem subcoleções aninhadas). Qualquer outro caminho ou subcoleção aninhada perde acesso do cliente. |
| `catalogOrders` | Convertido tem `convertedOrderId` válido e existente; nenhum pedido vinculado está reaberto em status operacional. |

## Privacidade e segurança

- A saída contém apenas contagens, agregados e IDs de documentos (máximo de
  20 amostras por achado). Sem nomes, e-mails, telefones, URLs ou tokens.
- O projeto precisa ser informado duas vezes (`--project` e
  `--confirm-read-only`) para evitar rodar no ambiente errado por engano.
- `--apply` é recusado explicitamente. As únicas chamadas ao Firestore são
  consultas paginadas e listagem de subcoleções.
- Custo: lê `userProfiles`, `orders`, `salesLedger`, `gallery`,
  `pricingSettings`, `users` (com subcoleções) e `catalogOrders` uma vez
  cada. Rode fora do horário de pico se a base estiver grande.

## Interpretação

`blockers: 0` libera a seção 1 do checklist. Qualquer bloqueador pede
correção do dado ou ajuste de regra **antes** do merge, seguida de nova
execução da auditoria até zerar. Guarde o JSON gerado como evidência na
tabela de assinatura de liberação.
