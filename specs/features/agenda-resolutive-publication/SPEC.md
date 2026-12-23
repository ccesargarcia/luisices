# SPEC — publicação resolutiva e julgamento de erro em OrdersContext

## Estado da correção

- Achado: P2 do Codex no PR #412, head `abf7a818` — preservar publicação resolutiva quando snapshots atribuídos chegam por último.
- Base: `develop` em `abf7a818`, que inclui a correção da classe anterior do PR #413.
- Mecanismo arbitrado: **α** — `publish()` antes de `judgeResolutiveError()` em `publishAssigned()` e no ramo comum de `handleQueryError()`. A alternativa β está vetada porque quebra as células preservadas do PR #413.
- O arquivo de SPEC de trabalho citado na instrução não estava presente no checkout/ref disponível; esta SPEC registra a invariante e o inventário antes da implementação.

## Invariante INV-PUB

O julgamento de um erro armazenado e a publicação formam um único ato terminal por geração. Depois que o callback atualiza sua flag e seus dados:

1. Se o gate de publicação está aberto e há ao menos um snapshot confirmado pelo servidor nesta geração, tentar `publish()` primeiro; depois reavaliar o erro armazenado. Uma publicação degradada que encerra a tentativa grava `published` e `resolved` como propriedade dessa publicação antes do julgamento estacionário do erro. Se todos os snapshots recebidos foram somente de cache, preservar os dados em estado de fundo e deixar o julgamento do erro resolver sem marcar P.
2. Se o gate de publicação está fechado, `publish()` não publica nem altera marcadores; julgar o erro em seguida. O erro só encerra a tentativa se todos os conjuntos ativos responderam e não existe fallback substituto pendente.
3. `published` só é gravado por uma publicação resolutiva. `judgeResolutiveError()` pode resolver/expor um erro, mas nunca presume que dados foram publicados.
4. `recordPublish()` e `recordResolutiveError()` não contam uma geração duas vezes. Após uma terminalização, callbacks da mesma geração só podem atualizar dados/erro conforme as regras de estado estacionário; callbacks de geração morta não podem ressuscitar erro ou loading.

O estado da guarda, e não a ordem incidental de chegada, decide o resultado: `primary` (dois listeners ou fallback substituto) e `assigned` são conjuntos independentes. Um conjunto em erro degrada a publicação. Com gate aberto e pelo menos uma confirmação do servidor, essa publicação pode ser resolutiva mesmo enquanto o outro conjunto está `substituting`: `recordPublish()` dá precedência ao erro de conjunto e é dono do terminal. Com gate fechado, ou apenas dados de cache, o julgamento isolado continua sujeito à regra de resposta completa e à supressão enquanto o fallback está pendente.

## Inventário de caminhos terminais

| Caminho em `OrdersContext` | Evento que pode completar a geração | Gate de `publish()` | Ordem/resultado exigido |
| --- | --- | --- | --- |
| Snapshot operacional ou histórico primário, sem fallback | A última entrega limpa ou confirmação de servidor | Aberto quando os dois listeners primários e `assigned` responderam | `publish()` determina `complete` ou `degraded`; publicação resolutiva marca P/R. Sem erro armazenado, não há julgamento adicional necessário. Se houver erro armazenado e só respostas de cache, `publish()` preserva dados mas reavalia erro, permitindo resolver sem P. |
| Erro comum de listener primário, sem ativar fallback | Erro pode ser a última resposta; o chamador já marca seu listener como carregado | Aberto se os demais listeners/conjuntos responderam | `publish()` antes do julgamento. Se degradado e resolutivo, preserva dados sobreviventes, marca P/R e mantém a mensagem armazenada. |
| Snapshot operacional/histórico de atribuídos | A segunda entrega atribuída pode ser a última resposta | Aberto se os listeners primários já responderam | `publishAssigned()` publica antes do julgamento. Abrange o P2: primário em erro, fallback não ativado, atribuídos por último. P vem da publicação; a mensagem continua visível. |
| Erro comum de listener atribuído | A segunda resposta atribuída pode ser um erro | Aberto se o conjunto primário respondeu; caso contrário fechado | `handleQueryError()` comum tenta `publish()` antes do julgamento. Com gate aberto, P/R vêm da publicação degradada; com gate fechado, o julgamento só termina se todos responderam. |
| `failed-precondition` inicia fallback (erro primário) | Ainda não há resposta do substituto | Bloqueado ou não terminal pelo estado da guarda | Registrar substituição e julgar com fallback pendente; não resolver nem expor prematuramente. O erro que dispara substituição não ocupa o slot primário. |
| `failed-precondition` atribuído inicia fallback | Fallback substitui apenas `primary`; `assigned` continua ativo e em erro | Gate pode permanecer fechado enquanto o substituto aguarda | Manter o erro atribuído armazenado e a supressão da substituição pendente. Não tratar os atribuídos como substituídos. |
| Erro primário absorvido depois de o fallback estar ativo | Pode ocorrer antes/depois da resposta do fallback | Não publica dados do primário substituído | Reavaliar somente; se o fallback ainda estiver pendente, não resolver. Se o fallback já respondeu, o publish do fallback já foi responsável pela publicação possível. |
| Snapshot do fallback | Resposta final do conjunto `primary` substituto | Aberto se `assigned` respondeu e as flags usadas por `publish()` estão carregadas | `publish()` decide completo/degradado. Com fallback limpo, publica completo; com erro atribuído, pode publicar degradado e marcar P/R. |
| Erro do próprio fallback | Resposta final de `primary`, com `fallbackResponded=true` | Pode estar aberto se ambos os listeners primários já estavam carregados antes da substituição; senão fechado por d4 | Tentar publicar antes de julgar. Com gate aberto, publicação degradada marca P/R; com gate fechado, publish é no-op e julgamento preserva o PR #413: resolve se assigned já respondeu, ou armazena e espera. |
| Atribuídos concluem depois de erro do fallback | Última resposta é snapshot ou erro atribuído | Continua bloqueado por d4 | `publishAssigned()` tenta publicar (no-op pelo gate) e julga depois. Como o fallback já respondeu, o erro real encerra; P continua falso. Preserva o PR #413 na ordem erro do fallback antes dos atribuídos. |
| Fallback ativo, ainda pendente, e resposta atribuída chega | Última resposta pode ser sucesso ou erro atribuído | Snapshot com gate fechado: bloqueado; erro atribuído com gate aberto: publicável | Snapshot com gate fechado não terminaliza; o julgamento fica suprimido. Erro atribuído com gate aberto permite publicação degradada terminal (P/R), preservando o erro. Se nada completa, timeout continua dono. |
| Timeout por silêncio | Timer do efeito ou chamada a `forceRefreshOrders()` | Sem publicação resolutiva antes do limite | Timeout terminal, erro de timeout se P/R ainda não existem; uma falha por tentativa. Não reabrir tentativa no mesmo tick de `checkTimeout`. |
| Troca de escopo/substituição por nova geração | Novo efeito supersede a tentativa anterior | Callbacks antigos são rejeitados por `isCurrentGeneration()` | Descartar erro e entregas antigos; nenhum callback atrasado pode alterar P/R/error da geração viva. |

## Matriz de resultado

| Fallback | Conjunto primário | Atribuídos | Quem responde por último | Gate | Desfecho |
| --- | --- | --- | --- | --- | --- |
| Não ativado | Erro armazenado | Snapshot(s) com dados | `assigned` | Aberto | Publicação degradada primeiro; P/R verdadeiros; erro real preservado; dados sobreviventes exibidos. |
| Não ativado | Erro armazenado | Snapshot(s) vazios confirmados pelo servidor | `assigned` | Aberto | Publicação degradada primeiro; P/R verdadeiros; erro real exposto; lista vazia mantém `hasDisplayablePublishedOrders=false`. Entrega atribuída posterior pode exibir dados porque P já veio da publicação. |
| Não ativado | Cache sem confirmação | Erro comum | Listener primário | Gate carregado, mas sem confirmação | Preservar os dados em cache e resolver pelo julgamento; P permanece falso (célula protegida pelo veto do PR #411). |
| Não ativado | Cache sem confirmação | Erro atribuído anterior | Snapshot primário responde por último | Gate carregado, sem confirmação | O ramo de publish somente-cache reavalia o erro; R verdadeiro, P falso, mensagem do listener preservada e sem aguardar timeout. |
| Não ativado | Limpo/responde depois | Erro atribuído armazenado | Primário | Aberto | Publicação degradada primeiro; P/R verdadeiros; erro atribuído preservado. |
| Não ativado | Erro é última resposta | Atribuídos já responderam | Primário | Aberto | Publicação degradada primeiro; P/R verdadeiros; erro primário preservado. |
| Ativado e pendente | Substituição em curso | Snapshot atribuído | `assigned` | Fechado | Publish no-op; tentativa segue em voo aguardando fallback. |
| Ativado e pendente | Substituição em curso | Erro atribuído armazenado | `assigned` | Aberto | Publicação degradada é terminal; P/R verdadeiros e erro preservado, mesmo com fallback ainda pendente. |
| Ativado, fallback falhou | Erro primário selado | Atribuídos já responderam | Fallback | Fechado por d4 | Publish no-op; julgamento terminal de erro; P não muda. |
| Ativado, fallback falhou | Erro primário selado | Atribuídos já responderam e ambos primários tinham carregado | Fallback | Aberto | Publicação degradada terminal antes do julgamento; P/R verdadeiros. |
| Ativado, fallback falhou | Erro primário selado | Atribuídos ainda pendentes | Fallback | Fechado por d4 | Armazenar erro e esperar atribuídos; sem resolução prematura. |
| Ativado, fallback falhou | Erro armazenado | Snapshot(s) atribuídos completam | `assigned` | Fechado por d4 | Tentativa de publish é no-op; julgamento terminal do erro; P permanece falso. |
| Ativado e sucesso | Conjunto primary limpo | Atribuídos limpos | Último conjunto | Aberto | Publish completo, P/R verdadeiros, error limpo e timestamp avançado apenas com confirmação do servidor. |
| Qualquer | Nada completa | Silêncio | Timeout | Fechado | Timeout é terminal e conta uma falha; callbacks tardios não recontam nem convertem timeout em sucesso. |

## Casos que precisam de prova automatizada

1. Reproduzir o achado atual: erro primário comum sem fallback; snapshots primários restantes respondem; atribuído com pedido responde por último. Antes da correção `hasDisplayablePublishedOrders` fica falso; depois deve ser verdadeiro, com pedido e erro real preservados.
2. Erro primário sem fallback, resposta final atribuída vazia, seguida por snapshot atribuído não vazio na mesma geração: P deve vir da publicação vazia inicial; depois os dados sobreviventes se tornam displayable sem apagar o erro.
3. Erro atribuído é a última resposta com o primário já respondido: o caminho comum também precisa publicar degradado antes de julgar.
4. Erro primário comum é a última resposta com atribuídos já respondidos: o caminho comum precisa manter P da publicação degradada.
5. Preservar os dois ordenamentos de erro/snapshot da regressão do PR #413. Esses casos já são verdes no baseline abf7a818; sua finalidade é provar que a correção não reabre o bug anterior, portanto não se deve afirmar que esses casos isolados falharam antes desta correção.
6. Cobrir gate aberto e fechado, fallback pendente, erro próprio do fallback com gate aberto e fechado, erro anterior seguido por snapshot cache-only final, geração morta, timeout sem respostas, contagem única por tentativa e callbacks tardios.

## Limites da mudança

- Não alterar `agendaRefresh.ts`, o contrato de queries, política de fallback, regras de erro do fallback ou UI consumidora.
- Não marcar P a partir do julgamento do erro.
- Não resolver por β (julgamento antes de publicação), pois isso reproduz o P2 atual quando o gate está aberto.
- A sequência é síncrona, sem `await`/yield entre publicação e julgamento. Falha inesperada de uma operação de estado dentro de `publish()` será inspecionada adversarialmente; não presumir atomicidade assíncrona que o código não oferece.
