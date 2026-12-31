import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  increment,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc('userProfiles/admin').set({ role: 'admin', active: true, permissions: {} });
    await firestore.doc('userProfiles/store-manager').set({
      role: 'funcionario', active: true, permissions: { store: true },
    });
    await firestore.doc('userProfiles/settings-manager').set({
      role: 'funcionario', active: true, permissions: { settings: true },
    });
    await firestore.doc('userProfiles/create-only').set({
      role: 'funcionario', active: true, permissions: { storeProducts: { create: true } },
    });
    await firestore.doc('userProfiles/edit-only').set({
      role: 'funcionario', active: true, permissions: { storeProducts: { edit: true } },
    });
    await firestore.doc('userProfiles/delete-only').set({
      role: 'funcionario', active: true, permissions: { storeProducts: { delete: true } },
    });
    await firestore.doc('userProfiles/view-only').set({
      role: 'funcionario', active: true, permissions: { storeProducts: { view: true } },
    });
    await firestore.doc('userProfiles/no-permission').set({
      role: 'funcionario', active: true, permissions: {},
    });
    await firestore.doc('userProfiles/inactive-edit').set({
      role: 'funcionario', active: false, permissions: { storeProducts: { edit: true } },
    });
    await firestore.doc('storeProducts/existing').set({
      name: 'Produto existente', price: 12, status: 'active', active: true,
    });
    await firestore.doc('storeSettings/public').set({
      catalogVersion: 41,
      storeName: 'Luisices',
      catalogTitle: 'Loja',
    });
  });
});

const dbFor = (uid: string) => env.authenticatedContext(uid, { auth_time: 100 }).firestore();

function versionIncrementBatch(db: ReturnType<typeof dbFor>) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'storeSettings', 'public'), { catalogVersion: increment(1) }, { merge: true });
  return batch;
}

describe('Firestore Rules — catalogVersion atômico × perfis granulares (PR #489 P1)', () => {
  it('batch da Fase 1 (produto + versão no mesmo commit) passa para create-only e edit-only', async () => {
    // createStoreProduct: set do produto + incremento no mesmo batch.
    const createDb = dbFor('create-only');
    const createBatch = writeBatch(createDb);
    createBatch.set(doc(createDb, 'storeProducts/novo-granular'), { name: 'Novo', price: 10 });
    createBatch.set(doc(createDb, 'storeSettings', 'public'), { catalogVersion: increment(1) }, { merge: true });
    await assertSucceeds(createBatch.commit());

    // updateStoreProduct/toggle/bulk: update do produto + incremento no mesmo batch.
    const editDb = dbFor('edit-only');
    const editBatch = writeBatch(editDb);
    editBatch.update(doc(editDb, 'storeProducts/existing'), { status: 'hidden', active: false });
    editBatch.set(doc(editDb, 'storeSettings', 'public'), { catalogVersion: increment(1) }, { merge: true });
    await assertSucceeds(editBatch.commit());

    // Recuperação de rascunho: batch contendo SÓ o incremento.
    await assertSucceeds(versionIncrementBatch(dbFor('create-only')).commit());
  });

  it('batch da Fase 1 segue passando para admin e store:true (controle)', async () => {
    const adminDb = dbFor('admin');
    const adminBatch = writeBatch(adminDb);
    adminBatch.set(doc(adminDb, 'storeProducts/novo-admin'), { name: 'Admin', price: 5 });
    adminBatch.set(doc(adminDb, 'storeSettings', 'public'), { catalogVersion: increment(1) }, { merge: true });
    await assertSucceeds(adminBatch.commit());

    const storeDb = dbFor('store-manager');
    const storeBatch = writeBatch(storeDb);
    storeBatch.update(doc(storeDb, 'storeProducts/existing'), { status: 'paused', active: true });
    storeBatch.set(doc(storeDb, 'storeSettings', 'public'), { catalogVersion: increment(1) }, { merge: true });
    await assertSucceeds(storeBatch.commit());
  });

  it('incremento isolado da versão é permitido à união granular (create/edit/delete) e sobe exatamente +1', async () => {
    await assertSucceeds(updateDoc(doc(dbFor('edit-only'), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }));
    const snap = await getDoc(doc(dbFor('admin'), 'storeSettings', 'public'));
    expect(snap.data()?.catalogVersion).toBe(42);
    expect(snap.data()?.catalogTitle).toBe('Loja');

    await assertSucceeds(setDoc(doc(dbFor('delete-only'), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }, { merge: true }));
    await assertSucceeds(setDoc(doc(dbFor('create-only'), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }, { merge: true }));
  });

  it('granular NÃO escreve nenhum outro campo de settings, nem junto com a versão', async () => {
    const db = dbFor('edit-only');
    await assertFails(updateDoc(doc(db, 'storeSettings', 'public'), { catalogTitle: 'Forjado' }));
    await assertFails(updateDoc(doc(db, 'storeSettings', 'public'), {
      catalogVersion: increment(1), catalogTitle: 'Forjado',
    }));
    await assertFails(updateDoc(doc(db, 'storeSettings', 'public'), { storeName: 'Forjado' }));
    await assertFails(deleteDoc(doc(db, 'storeSettings', 'public')));
  });

  it('granular NÃO forja o valor da versão: salto arbitrário, regressão e deleteField são negados', async () => {
    const db = dbFor('edit-only');
    await assertFails(updateDoc(doc(db, 'storeSettings', 'public'), { catalogVersion: 9999 }));
    await assertFails(updateDoc(doc(db, 'storeSettings', 'public'), { catalogVersion: 40 }));
    await assertFails(updateDoc(doc(db, 'storeSettings', 'public'), { catalogVersion: deleteField() }));
  });

  it('quem não escreve produto NÃO ganha a versão: view-only, sem permissão, inativo e anônimo negados', async () => {
    await assertFails(updateDoc(doc(dbFor('view-only'), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }));
    await assertFails(updateDoc(doc(dbFor('no-permission'), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }));
    await assertFails(updateDoc(doc(dbFor('inactive-edit'), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }));
    await assertFails(updateDoc(doc(env.unauthenticatedContext().firestore(), 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }));
  });

  it('a exceção granular vale SÓ para o documento public: outros docs de storeSettings seguem negados', async () => {
    const db = dbFor('edit-only');
    await assertFails(updateDoc(doc(db, 'storeSettings', 'backendRoutingTelemetry'), {
      catalogVersion: increment(1),
    }));
    await assertFails(setDoc(doc(db, 'storeSettings', 'outro-doc'), {
      catalogVersion: increment(1),
    }, { merge: true }));
  });

  it('doc public inexistente: granular cria SOMENTE com catalogVersion=1; campo extra é negado', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc('storeSettings/public').delete();
    });
    const db = dbFor('create-only');
    await assertSucceeds(setDoc(doc(db, 'storeSettings', 'public'), {
      catalogVersion: increment(1),
    }, { merge: true }));
    const snap = await getDoc(doc(dbFor('admin'), 'storeSettings', 'public'));
    expect(snap.data()).toEqual({ catalogVersion: 1 });

    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc('storeSettings/public').delete();
    });
    await assertFails(setDoc(doc(db, 'storeSettings', 'public'), {
      catalogVersion: 1, catalogTitle: 'Forjado',
    }));
  });

  it('caminho amplo preservado: admin e settings:true escrevem qualquer campo como antes', async () => {
    await assertSucceeds(updateDoc(doc(dbFor('admin'), 'storeSettings', 'public'), {
      catalogTitle: 'Novo título', catalogVersion: 100,
    }));
    await assertSucceeds(updateDoc(doc(dbFor('settings-manager'), 'storeSettings', 'public'), {
      catalogTitle: 'Título settings',
    }));
    await assertSucceeds(updateDoc(doc(dbFor('store-manager'), 'storeSettings', 'public'), {
      catalogTitle: 'Título store',
    }));
  });

  it('paridade no produto permanece: create-only não edita produto; edit-only não cria produto', async () => {
    await assertFails(updateDoc(doc(dbFor('create-only'), 'storeProducts/existing'), { name: 'X' }));
    await assertFails(setDoc(doc(dbFor('edit-only'), 'storeProducts/outro'), { name: 'X', price: 1 }));
  });
});
