# Rollback operacional — submissão do sitemap ao Search Console

Este procedimento se aplica ao deploy de produção da feature `gsc-sitemap-submit`.
Ele desativa os três gatilhos novos sem alterar produtos, pedidos ou configurações
visíveis da loja.

## Escopo publicado

As funções existem somente no projeto `papelaria-dashboard`, região
`us-central1`:

- `queueStoreProductSitemapChange` — gatilho de escrita em `storeProducts`;
- `queueStorePublicationSitemapChange` — gatilho de escrita em
  `storeSettings/public`;
- `flushStorefrontSitemapSubmission` — agendador a cada minuto que verifica a
  fila privada e solicita ao Google a leitura de `https://luisices.com.br/sitemap.xml`.

Dev e Beta não exportam essas funções. A feature não altera o XML servido pelo
Worker nem os cabeçalhos `noindex` desses ambientes.

## Pré-requisitos IAM de produção

No primeiro deploy, o Firebase CLI exigiu os seguintes vínculos no projeto
`papelaria-dashboard` para Pub/Sub/Eventarc/Cloud Run:

- `roles/iam.serviceAccountTokenCreator` para
  `service-789537219751@gcp-sa-pubsub.iam.gserviceaccount.com`;
- `roles/run.invoker` para
  `789537219751-compute@developer.gserviceaccount.com`;
- `roles/eventarc.eventReceiver` para
  `789537219751-compute@developer.gserviceaccount.com`.

O projeto também precisa ter a API `searchconsole.googleapis.com` habilitada.
Ela foi habilitada durante a validação de produção; sem ela, o PUT do sitemap
retornou 403. A identidade runtime é
`789537219751-compute@developer.gserviceaccount.com` e precisa ter permissão
Full na propriedade `sc-domain:luisices.com.br` do Search Console.

Esses vínculos já foram aplicados para viabilizar este deploy. A reversão das
Functions não os remove. Mantenha-os durante o rollback: o service account
padrão também pode servir outras Functions ou integrações do projeto. Só remova
um vínculo depois de confirmar que nenhum recurso ativo depende dele e de
registrar a decisão na revisão de IAM do projeto.
O rollback das Functions também não desabilita a Search Console API. Mantenha-a
habilitada, a menos que uma auditoria confirme que nenhum outro recurso do
projeto a utiliza.

## Sinais para iniciar rollback

Iniciar rollback se o deploy falhar parcialmente, se houver erro persistente de
autorização da identidade runtime no Search Console, se uma submissão ocorrer
com URLs ainda divergentes do sitemap ou se os gatilhos causarem atividade
inesperada no Firestore.

Uma resposta bem-sucedida da API confirma que o sitemap foi enviado ao Search
Console; não confirma indexação imediata das URLs.

## Reversão normal pelo fluxo de produção

1. Na PR de promoção, use **Revert** sobre o merge de release para gerar uma PR
   de reversão contra `main`. Registre nessa PR o SHA do merge revertido e
   vincule a PR de promoção original.
2. Aguarde os checks e a revisão Codex dessa PR de reversão. Ao integrá-la,
   `deploy-production.yml` executa o deploy de Functions a partir do código
   revertido.
3. Como `functions/index.js` faz parte da mudança, o resolvedor atual escolhe
   o escopo `all`. O workflow usa `firebase deploy --only functions
   --non-interactive --force` e, se a cota de concorrência do Cloud Build
   impedir o deploy completo, tenta novamente em chunks por domínio.
4. Confirme que o job `Deploy Firebase Functions (Prod)` terminou com sucesso e
   que as três funções acima não aparecem na lista de Functions do projeto
   `papelaria-dashboard`.
5. Consulte os logs do runtime após o deploy e confirme que não há novas
   mensagens `Fresh production sitemap submitted to Google Search Console.`
   geradas pelos três gatilhos revertidos.

O deploy de código revertido remove as funções que deixaram de ser exportadas.
Documentos já criados em `internalJobs/gscSitemapSubmission/events` não são
apagados pela reversão; eles são registros privados de fila e não alteram o
catálogo ou pedidos. Não remova a coleção manualmente como parte do rollback.

## Contenção emergencial

Se for necessário parar imediatamente os próximos eventos enquanto a PR de
reversão ainda está em revisão, uma pessoa com acesso de deploy de produção pode
remover apenas os três gatilhos abaixo. Depois, ainda deve concluir a PR de
reversão para que o código e o estado remoto voltem a concordar; um deploy
posterior do código não revertido pode recriá-los.

```bash
firebase functions:delete \
  queueStoreProductSitemapChange \
  queueStorePublicationSitemapChange \
  flushStorefrontSitemapSubmission \
  --region us-central1 \
  --project papelaria-dashboard \
  --force
```

Verifique o resultado com:

```bash
firebase functions:list --project papelaria-dashboard
```

Essa contenção remove os gatilhos Firestore e o agendador; não apaga documentos
da fila nem altera o sitemap público.
Ela também não altera os vínculos IAM listados acima.

O Firebase CLI também remove implicitamente, durante `firebase deploy`, funções
que deixaram de existir nos arquivos de origem. A confirmação explícita do
comportamento e dos comandos de exclusão consta na
[documentação oficial de gerenciamento de Functions](https://firebase.google.com/docs/functions/manage-functions).

## Retorno à feature

Só reative a feature depois de corrigir a causa, confirmar que a identidade
runtime tem permissão suficiente na propriedade `sc-domain:luisices.com.br` e
revisar novamente a PR que reintroduz os três exports. O primeiro envio real
deve ser confirmado pelos logs da função e pela propriedade de domínio no Search
Console; não use a simples publicação do código como evidência de submissão.
