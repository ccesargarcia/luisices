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

/**
 * Outro lado da trava do item 21 (re-review da PR #505): preservar a
 * versão do destino na cópia não basta. Sem PUBLICAR uma versão nova ao
 * concluir a migração, a borda segue servindo o cache sob o token antigo
 * e as vitrines abertas ignoram a versão que já aplicaram — settings e
 * produtos trocados ficam invisíveis até outra escrita qualquer bumpar.
 *
 * O incremento usa o MESMO contrato dos escritores do catálogo
 * (storeProductGalleryCore e o MCP): base é o valor atual DO DESTINO
 * (inteiro seguro; ausente/inválido = 0) e o próximo é
 * `Math.max(now, existing + 1)` — monotônico, nunca o valor de dev,
 * nunca regressivo. Função pura: quem chama lê o destino no fim da
 * migração e grava o resultado.
 */
export function nextDestinationCatalogVersion(existing, now) {
  const base = Number.isSafeInteger(existing) ? existing : 0;
  return Math.max(now, base + 1);
}

/**
 * A publicação da versão acontece UMA vez, ao fim da migração, e só
 * quando houve gravação real de catálogo (settings e/ou produtos da
 * vitrine). Dry-run não grava nada — logo, não publica nada. A decisão
 * é guiada pelas flags de escrita justamente pra finalização ser
 * protegida: se uma etapa posterior e independente falhar depois das
 * gravações da vitrine, a versão do que já foi commitado ainda é
 * publicada (o erro continua reportado à parte). Função pura de
 * decisão; a escrita em si fica no script principal.
 */
export function shouldPublishCatalogVersion({ isDryRun, wroteSettings, wroteStoreProducts }) {
  return !isDryRun && Boolean(wroteSettings || wroteStoreProducts);
}
