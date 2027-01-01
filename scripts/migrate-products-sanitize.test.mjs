import assert from 'node:assert/strict';
import { test } from 'node:test';
import { omitDestinationVersionFields } from './migrate-products-sanitize.mjs';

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
