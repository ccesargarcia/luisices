/**
 * Sanitização dos payloads da migração dev→prod (Núcleo A, item 21).
 *
 * A cópia NUNCA pode regredir os contadores de versão do destino:
 * `catalogVersion` (storeSettings/public) e `galleryRevision`
 * (storeProducts) são monotônicos em produção — o relógio de dev é
 * outro. Excluir os dois campos do payload (a escrita usa merge) faz o
 * destino manter os valores que já tem, em vez de voltar no tempo e
 * deixar a vitrine/borda lendo uma versão "nova" com conteúdo velho.
 *
 * Função pura, sem efeitos: devolve uma cópia rasa sem os dois campos.
 */
export function omitDestinationVersionFields(data) {
  if (!data || typeof data !== 'object') return data;
  const { catalogVersion: _catalogVersion, galleryRevision: _galleryRevision, ...rest } = data;
  return rest;
}
