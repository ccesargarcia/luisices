import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  nextDestinationCatalogVersion,
  omitDestinationVersionFields,
  shouldPublishCatalogVersion,
} from './migrate-products-sanitize.mjs';

// Núcleo A — item 21 (trava): a cópia dev→prod NÃO pode regredir
// catalogVersion (storeSettings/public) nem galleryRevision (produtos)
// no destino. Os dois campos são EXCLUÍDOS do payload copiado; o destino
// mantém os valores que já tem (merge sem os campos = sem regressão).
test('remove catalogVersion e galleryRevision preservando todo o resto', () => {
  const input = {
    name: 'Caneca',
    catalogVersion: 123,
    galleryRevision: 4,
    images: [{ id: 'a', url: 'https://cdn.example/a.webp' }],
    price: 10,
  };
  const out = omitDestinationVersionFields(input);
  assert.equal('catalogVersion' in out, false);
  assert.equal('galleryRevision' in out, false);
  assert.equal(out.name, 'Caneca');
  assert.equal(out.price, 10);
  assert.deepEqual(out.images, input.images);
});

test('não muta o objeto de origem', () => {
  const input = { catalogVersion: 5, galleryRevision: 1, name: 'X' };
  omitDestinationVersionFields(input);
  assert.equal(input.catalogVersion, 5);
  assert.equal(input.galleryRevision, 1);
});

test('payload sem os campos volta equivalente; nulo/indefinido passa intacto', () => {
  assert.deepEqual(omitDestinationVersionFields({ name: 'Y' }), { name: 'Y' });
  assert.equal(omitDestinationVersionFields(null), null);
  assert.equal(omitDestinationVersionFields(undefined), undefined);
});

// Item 21, outro lado da trava (re-review da PR #505): preservar a versão
// do destino na cópia não basta — sem PUBLICAR uma versão nova ao fim da
// migração, a borda segue na mesma chave de cache e as vitrines abertas
// ignoram o token já aplicado, mostrando o conteúdo antigo
// indefinidamente. O incremento é calculado do valor atual DO DESTINO,
// com a mesma fórmula dos escritores do core/MCP:
//   existing = inteiro seguro ? valor : 0; next = max(now, existing + 1).
test('versão publicada deriva do destino (500), nunca do relógio de dev', () => {
  const now = 1_700_000_000_000;
  // Dev com versão MENOR que a do destino: a final passa de 500 pelo relógio.
  const devMenor = omitDestinationVersionFields({ catalogVersion: 5 });
  assert.equal('catalogVersion' in devMenor, false);
  assert.equal(nextDestinationCatalogVersion(500, now), now);
  // Dev com versão MAIOR que a do destino: a final NÃO é a do dev —
  // segue derivada só do destino (500) e do relógio.
  const devMaior = omitDestinationVersionFields({ catalogVersion: now + 999_999 });
  assert.equal('catalogVersion' in devMaior, false);
  const published = nextDestinationCatalogVersion(500, now);
  assert.equal(published, now);
  assert.notEqual(published, now + 999_999);
  assert.ok(published > 500);
});

test('relógio atrás da versão do destino: publica existing + 1, nunca regride', () => {
  assert.equal(nextDestinationCatalogVersion(500, 300), 501);
  assert.equal(nextDestinationCatalogVersion(500, 500), 501);
  assert.equal(nextDestinationCatalogVersion(500, 501), 501);
});

test('destino sem versão válida nasce como nos escritores (base 0)', () => {
  const now = 1_700_000_000_000;
  assert.equal(nextDestinationCatalogVersion(undefined, now), now);
  assert.equal(nextDestinationCatalogVersion(null, now), now);
  assert.equal(nextDestinationCatalogVersion('500', now), now);
  assert.equal(nextDestinationCatalogVersion(500.5, now), now);
});

// A publicação acontece UMA vez, ao fim, só quando a migração GRAVOU
// catálogo de verdade (settings e/ou produtos da vitrine). Dry-run não
// grava nada e não publica; migração sem escrita de catálogo, idem.
test('só publica versão quando gravou settings e/ou produtos, e nunca em dry-run', () => {
  assert.equal(shouldPublishCatalogVersion({ isDryRun: false, wroteSettings: true, wroteStoreProducts: true }), true);
  assert.equal(shouldPublishCatalogVersion({ isDryRun: false, wroteSettings: true, wroteStoreProducts: false }), true);
  assert.equal(shouldPublishCatalogVersion({ isDryRun: false, wroteSettings: false, wroteStoreProducts: true }), true);
  assert.equal(shouldPublishCatalogVersion({ isDryRun: true, wroteSettings: true, wroteStoreProducts: true }), false);
  assert.equal(shouldPublishCatalogVersion({ isDryRun: false, wroteSettings: false, wroteStoreProducts: false }), false);
});
