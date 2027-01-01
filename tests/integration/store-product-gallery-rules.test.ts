import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, increment, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
});

afterAll(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc('userProfiles/editor').set({
      role: 'funcionario',
      active: true,
      permissions: {
        store: true,
        storeProducts: { view: true, create: true, edit: true, delete: true },
      },
    });
    await firestore.doc('userProfiles/editor-no-delete').set({
      role: 'funcionario', active: true,
      permissions: { storeProducts: { view: true, create: false, edit: true, delete: false } },
    });
    await firestore.doc('userProfiles/admin').set({ role: 'admin', active: true, permissions: {} });
    await firestore.doc('userProfiles/no-permission').set({ role: 'funcionario', active: true, permissions: {} });
    await firestore.doc('userProfiles/edit-only').set({ role: 'funcionario', active: true, permissions: { storeProducts: { edit: true } } });
    await firestore.doc('userProfiles/create-only').set({ role: 'funcionario', active: true, permissions: { storeProducts: { create: true } } });
    await firestore.doc('userProfiles/store-only').set({ role: 'funcionario', active: true, permissions: { store: true } });
    await firestore.doc('userProfiles/inactive').set({ role: 'funcionario', active: false, permissions: { storeProducts: { edit: true } } });
    await firestore.doc('userProfiles/delete-only').set({ role: 'funcionario', active: true, permissions: { storeProducts: { delete: true } } });
    await firestore.doc('storeProducts/legacy').set({
      name: 'Produto antigo',
      price: 12,
      imageUrl: 'https://cdn.example/legacy.webp',
    });
    await firestore.doc('storeProducts/canonical').set({
      name: 'Produto atual',
      price: 12,
      imageUrl: 'https://cdn.example/one.webp',
      images: [{ id: 'one', url: 'https://cdn.example/one.webp', storagePath: null }],
      galleryRevision: 1,
    });
    await firestore.doc('storeProducts/empty-gallery').set({ name: 'Sem foto', price: 12, images: [], galleryRevision: 0 });
    await firestore.doc('storeProducts/full-gallery').set({
      name: 'Seis fotos', price: 12, galleryRevision: 6,
      imageUrl: 'https://cdn.example/asset-0.webp',
      images: Array.from({ length: 6 }, (_, index) => ({
        id: `asset-${index}`,
        url: `https://cdn.example/asset-${index}.webp`,
        storagePath: null,
      })),
    });
    await firestore.doc('storeProducts/create-only-owned').set({
      name: 'Criado por funcionário', price: 10, userId: 'create-only', galleryRevision: 0,
    });
  });
});

const editorDb = () => env.authenticatedContext('editor', { auth_time: 100 }).firestore();
const editorStorage = () => env.authenticatedContext('editor', { auth_time: 100 }).storage();

describe('Firestore Rules — store product gallery direct writes', () => {
  it('blocks direct gallery/cover changes and canonical creation while preserving unrelated and legacy writes', async () => {
    const db = editorDb();
    await assertSucceeds(updateDoc(doc(db, 'storeProducts/canonical'), { name: 'Renomeado' }));
    await assertFails(updateDoc(doc(db, 'storeProducts/canonical'), {
      images: [{ id: 'two', url: 'https://cdn.example/two.webp', storagePath: null }],
    }));
    await assertFails(updateDoc(doc(db, 'storeProducts/canonical'), {
      imageUrl: 'https://cdn.example/forged.webp',
    }));
    await assertFails(updateDoc(doc(db, 'storeProducts/canonical'), { galleryRevision: 2 }));
    await assertFails(updateDoc(doc(db, 'storeProducts/canonical'), { images: deleteField() }));
    await assertFails(updateDoc(doc(db, 'storeProducts/canonical'), { imageUrl: deleteField() }));
    await assertFails(updateDoc(doc(db, 'storeProducts/canonical'), { galleryRevision: deleteField() }));
    await assertFails(setDoc(doc(db, 'storeProducts/new-canonical'), {
      name: 'Novo', price: 10, imageUrl: 'https://cdn.example/a.webp',
      images: [{ id: 'a', url: 'https://cdn.example/a.webp', storagePath: null }],
      galleryRevision: 1,
    }));
    await assertSucceeds(updateDoc(doc(db, 'storeProducts/legacy'), {
      imageUrl: 'https://cdn.example/legacy-updated.webp',
    }));
    await assertSucceeds(updateDoc(doc(db, 'storeProducts/empty-gallery'), { name: 'Sem foto editado' }));
    await assertSucceeds(updateDoc(doc(db, 'storeProducts/full-gallery'), { name: 'Seis fotos editado' }));
  });

  it('blocks all direct product deletes even for an editor with delete permission', async () => {
    await assertFails(deleteDoc(doc(editorDb(), 'storeProducts/canonical')));
    await assertFails(deleteDoc(doc(editorDb(), 'storeProducts/legacy')));
    const noDeleteDb = env.authenticatedContext('editor-no-delete', { auth_time: 100 }).firestore();
    await assertSucceeds(updateDoc(doc(noDeleteDb, 'storeProducts/canonical'), { name: 'Pode editar dados' }));
    await assertFails(deleteDoc(doc(noDeleteDb, 'storeProducts/canonical')));
  });

  it('covers anonymous, admin, edit-only, delete-only and no-permission direct Firestore behavior', async () => {
    await assertFails(updateDoc(doc(env.unauthenticatedContext().firestore(), 'storeProducts/canonical'), { name: 'Anon' }));
    await assertFails(updateDoc(doc(env.authenticatedContext('admin', { auth_time: 100 }).firestore(), 'storeProducts/canonical'), {
      images: [{ id: 'forged', url: 'https://cdn.example/forged.webp', storagePath: null }],
    }));
    const editOnly = env.authenticatedContext('editor-no-delete', { auth_time: 100 }).firestore();
    await assertSucceeds(updateDoc(doc(editOnly, 'storeProducts/canonical'), { name: 'Editável' }));
    await assertSucceeds(getDocs(collection(editOnly, 'storeProducts')));
    await assertFails(updateDoc(doc(editOnly, 'storeProducts/canonical'), { galleryRevision: 2 }));
    const deleteOnly = env.authenticatedContext('delete-only', { auth_time: 100 }).firestore();
    await assertFails(updateDoc(doc(deleteOnly, 'storeProducts/canonical'), { imageUrl: 'https://cdn.example/forged.webp' }));
    await assertFails(deleteDoc(doc(deleteOnly, 'storeProducts/canonical')));
    const noPermission = env.authenticatedContext('no-permission', { auth_time: 100 }).firestore();
    await assertFails(updateDoc(doc(noPermission, 'storeProducts/legacy'), { name: 'Sem permissão' }));
    await assertSucceeds(setDoc(doc(editorDb(), 'storeProducts/new-legacy'), { name: 'Novo legado', price: 10, imageUrl: 'https://cdn.example/one.webp' }));
    await assertFails(setDoc(doc(noPermission, 'storeProducts/no-create'), { name: 'Negado', price: 10 }));
  });

  it('lets create-only staff read only their own created product so the initial gallery can finish', async () => {
    const createOnly = env.authenticatedContext('create-only', { auth_time: 100 }).firestore();
    await assertSucceeds(setDoc(doc(createOnly, 'storeProducts/owned-draft'), {
      name: 'Rascunho próprio', price: 10, userId: 'create-only',
    }));
    await assertSucceeds(getDoc(doc(createOnly, 'storeProducts/owned-draft')));
    await assertFails(getDoc(doc(createOnly, 'storeProducts/canonical')));
    await assertFails(getDocs(collection(createOnly, 'storeProducts')));
  });
});

describe('Correção #499 P1 — perfil só-criação × checagem de existência (stableDraftId)', () => {
  const createOnlyDb = () => env.authenticatedContext('create-only', { auth_time: 100 }).firestore();

  it('(a) cria produto NOVO com draft id estável no mesmo batch do incremento de catalogVersion', async () => {
    const db = createOnlyDb();
    // Contrato que o cliente tolera: pra este perfil, a LEITURA de um
    // documento inexistente é negada (a regra de leitura exige resource) —
    // é por isso que o createStoreProduct trata permission-denied da
    // checagem de existência como "a tentativa de criação decide".
    await assertFails(getDoc(doc(db, 'storeProducts/draft-novo-499')));

    const batch = writeBatch(db);
    batch.set(doc(db, 'storeProducts/draft-novo-499'), {
      name: 'Produto do rascunho', price: 10, userId: 'create-only',
    });
    batch.set(doc(db, 'storeSettings/public'), { catalogVersion: increment(1) }, { merge: true });
    await assertSucceeds(batch.commit());

    // Depois de criado, o PRÓPRIO produto é legível pelo perfil (idempotência).
    await assertSucceeds(getDoc(doc(db, 'storeProducts/draft-novo-499')));
  });

  it('(b) o mesmo perfil continua SEM ler produto existente de outro usuário', async () => {
    const db = createOnlyDb();
    await assertSucceeds(setDoc(doc(editorDb(), 'storeProducts/produto-do-editor'), {
      name: 'Do editor', price: 10, userId: 'editor',
    }));
    await assertFails(getDoc(doc(db, 'storeProducts/produto-do-editor')));
  });

  it('(c) colisão de draft id com produto alheio falha sem vazar nem sobrescrever', async () => {
    const db = createOnlyDb();
    await assertSucceeds(setDoc(doc(editorDb(), 'storeProducts/draft-colidido'), {
      name: 'Original do editor', price: 10, userId: 'editor',
    }));
    // A tentativa de criação sobre o id colidido é um UPDATE disfarçado:
    // negada pelas Rules — e o documento original permanece intacto.
    await assertFails(setDoc(doc(db, 'storeProducts/draft-colidido'), {
      name: 'Invasor', price: 1, userId: 'create-only',
    }));
    const after = await getDoc(doc(editorDb(), 'storeProducts/draft-colidido'));
    expect(after.data()?.name).toBe('Original do editor');
    expect(after.data()?.userId).toBe('editor');
  });

  it('(d) perfis que leem (view/edit/store) seguem lendo qualquer produto — a idempotência por leitura continua de pé', async () => {
    const editProfile = env.authenticatedContext('editor-no-delete', { auth_time: 100 }).firestore();
    await assertSucceeds(getDoc(doc(editProfile, 'storeProducts/create-only-owned')));
    await assertSucceeds(getDoc(doc(editProfile, 'storeProducts/canonical')));
    await assertSucceeds(getDoc(doc(editorDb(), 'storeProducts/create-only-owned')));
    const storeOnly = env.authenticatedContext('store-only', { auth_time: 100 }).firestore();
    await assertSucceeds(getDoc(doc(storeOnly, 'storeProducts/create-only-owned')));
  });
});

describe('Correção do veto — create de cliente amarra userId ao próprio uid (âncora de dono não forjável)', () => {
  const createOnlyDb = () => env.authenticatedContext('create-only', { auth_time: 100 }).firestore();

  it('(e) create com userId de OUTRO usuário é NEGADO e o documento não nasce', async () => {
    const db = createOnlyDb();
    await assertFails(setDoc(doc(db, 'storeProducts/forjado'), {
      name: 'Plantado', price: 10, userId: 'editor',
    }));
    const after = await getDoc(doc(editorDb(), 'storeProducts/forjado'));
    expect(after.exists()).toBe(false);
  });

  it('(f) create com o PRÓPRIO userId segue permitido (create-only e editor)', async () => {
    const db = createOnlyDb();
    await assertSucceeds(setDoc(doc(db, 'storeProducts/proprio-create-only'), {
      name: 'Próprio', price: 10, userId: 'create-only',
    }));
    await assertSucceeds(setDoc(doc(editorDb(), 'storeProducts/proprio-editor'), {
      name: 'Próprio do editor', price: 10, userId: 'editor',
    }));
  });

  it('(g) célula combinada: create SEM userId (forma tolerada) NÃO dá leitura nem recuperação pelo ramo create+dono do item 3', async () => {
    const db = createOnlyDb();
    // A forma escolhida tolera o campo AUSENTE (payloads legítimos sem
    // userId existem — ex.: o create legado do editor nesta suíte), mas
    // doc sem dono não casa com a âncora `userId == uid` de nenhuma perna:
    // nem a leitura do perfil create, nem o update de recuperação.
    await assertSucceeds(setDoc(doc(db, 'storeProducts/sem-dono'), {
      name: 'Sem dono', price: 10,
    }));
    await assertFails(getDoc(doc(db, 'storeProducts/sem-dono')));
    await assertFails(updateDoc(doc(db, 'storeProducts/sem-dono'), { name: 'Recuperado' }));
  });
});

describe('Storage Rules — product gallery objects', () => {
  it('allows public reads and valid immutable uploads, then denies client update and delete', async () => {
    const path = 'store/products/store_product_product-1_asset-0123456789abcdef0123456789abcdef.webp';
    const objectRef = ref(editorStorage(), path);
    await assertSucceeds(uploadBytes(objectRef, new Uint8Array([1, 2, 3]), {
      contentType: 'image/webp',
      customMetadata: {
        userId: 'editor',
        productId: 'product-1',
        assetId: '0123456789abcdef0123456789abcdef',
      },
    }));
    await assertSucceeds(getBytes(ref(env.unauthenticatedContext().storage(), path)));
    await assertFails(uploadBytes(objectRef, new Uint8Array([4, 5, 6]), {
      contentType: 'image/webp',
      customMetadata: {
        userId: 'editor',
        productId: 'product-1',
        assetId: '0123456789abcdef0123456789abcdef',
      },
    }));
    await assertFails(deleteObject(objectRef));
  });

  it('rejects new uploads whose canonical path and metadata disagree', async () => {
    await assertFails(uploadBytes(ref(editorStorage(),
      'store/products/store_product_product-1_asset-0123456789abcdef0123456789abcdef.webp'),
    new Uint8Array([1, 2, 3]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'editor', productId: 'other-product', assetId: '0123456789abcdef0123456789abcdef' },
    }));
  });

  it('requires active store permission for upload while admin can upload its own immutable asset', async () => {
    const path = 'store/products/store_product_product-1_asset-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp';
    const metadata = {
      contentType: 'image/webp',
      customMetadata: { userId: 'no-permission', productId: 'product-1', assetId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    };
    await assertFails(uploadBytes(ref(env.authenticatedContext('no-permission', { auth_time: 100 }).storage(), path), new Uint8Array([1]), metadata));
    await assertSucceeds(uploadBytes(ref(env.authenticatedContext('admin', { auth_time: 100 }).storage(), path), new Uint8Array([1]), {
      ...metadata,
      customMetadata: { ...metadata.customMetadata, userId: 'admin' },
    }));
  });

  it('allows store:true and edit permission while denying create-only and unrelated users', async () => {
    const storeOnlyPath = 'store/products/store_product_product-1_asset-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.webp';
    await assertSucceeds(uploadBytes(ref(env.authenticatedContext('store-only', { auth_time: 100 }).storage(), storeOnlyPath), new Uint8Array([1]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'store-only', productId: 'product-1', assetId: 'b'.repeat(32) },
    }));
    const editOnlyPath = 'store/products/store_product_product-1_asset-cccccccccccccccccccccccccccccccc.webp';
    await assertSucceeds(uploadBytes(ref(env.authenticatedContext('edit-only', { auth_time: 100 }).storage(), editOnlyPath), new Uint8Array([1]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'edit-only', productId: 'product-1', assetId: 'c'.repeat(32) },
    }));
    const createOnlyPath = 'store/products/store_product_product-1_asset-ffffffffffffffffffffffffffffffff.webp';
    await assertFails(uploadBytes(ref(env.authenticatedContext('create-only', { auth_time: 100 }).storage(), createOnlyPath), new Uint8Array([1]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'create-only', productId: 'product-1', assetId: 'f'.repeat(32) },
    }));
    const ownedCreatePath = 'store/products/store_product_create-only-owned_asset-11111111111111111111111111111111.webp';
    await assertSucceeds(uploadBytes(ref(env.authenticatedContext('create-only', { auth_time: 100 }).storage(), ownedCreatePath), new Uint8Array([1]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'create-only', productId: 'create-only-owned', assetId: '1'.repeat(32) },
    }));
    const inactivePath = 'store/products/store_product_product-1_asset-dddddddddddddddddddddddddddddddd.webp';
    await assertFails(uploadBytes(ref(env.authenticatedContext('inactive', { auth_time: 100 }).storage(), inactivePath), new Uint8Array([1]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'inactive', productId: 'product-1', assetId: 'd'.repeat(32) },
    }));
    const anonymousPath = 'store/products/store_product_product-1_asset-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.webp';
    await assertFails(uploadBytes(ref(env.unauthenticatedContext().storage(), anonymousPath), new Uint8Array([1]), {
      contentType: 'image/webp',
      customMetadata: { userId: 'anonymous', productId: 'product-1', assetId: 'e'.repeat(32) },
    }));
  });
});
