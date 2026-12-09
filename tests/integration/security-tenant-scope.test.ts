import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

let env: RulesTestEnvironment;
const dbFor = (uid: string) => env.authenticatedContext(uid).firestore();

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Execute via npm run test:integration para usar apenas o Emulator.');
  }
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => env?.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('userProfiles/owner-a').set({ role: 'admin', active: true, permissions: {} });
    await db.doc('userProfiles/owner-b').set({ role: 'admin', active: true, permissions: {} });
    await db.doc('userProfiles/employee-a').set({
      role: 'funcionario',
      active: true,
      createdBy: 'owner-a',
      permissions: {
        customers: { view: true, create: true, edit: true, delete: true },
        quotes: { view: true, create: true, edit: true, delete: true },
        products: { view: true, create: true, edit: true, delete: true },
        gallery: { view: true, create: true, edit: true, delete: true },
      },
    });
    await db.doc('userProfiles/employee-unlinked').set({
      role: 'funcionario',
      active: true,
      permissions: { customers: { view: true }, quotes: { view: true } },
    });
    await db.doc('customers/customer-a').set({ userId: 'owner-a', name: 'Cliente A' });
    await db.doc('customers/customer-b').set({ userId: 'owner-b', name: 'Cliente B' });
    await db.doc('quotes/quote-a').set({
      userId: 'owner-a', customerName: 'Cliente A', status: 'draft',
      items: [{ name: 'Produto', quantity: 1, unitPrice: 10 }], totalPrice: 10,
    });
    await db.doc('quotes/quote-b').set({
      userId: 'owner-b', customerName: 'Cliente B', status: 'draft',
      items: [{ name: 'Produto', quantity: 1, unitPrice: 10 }], totalPrice: 10,
    });
    await db.doc('products/product-a').set({ userId: 'owner-a', name: 'Produto A', unitPrice: 10 });
    await db.doc('products/product-b').set({ userId: 'owner-b', name: 'Produto B', unitPrice: 10 });
    await db.doc('gallery/gallery-a').set({ userId: 'owner-a', title: 'Arte A' });
    await db.doc('gallery/gallery-b').set({ userId: 'owner-b', title: 'Arte B' });
  });
});

describe('Escopo de tenant das regras Firestore', () => {
  it('permite acesso do funcionário aos dados do criador e nega dados de outro tenant', async () => {
    const db = dbFor('employee-a');
    await assertSucceeds(getDoc(doc(db, 'customers/customer-a')));
    await assertFails(getDoc(doc(db, 'customers/customer-b')));
    await assertSucceeds(getDoc(doc(db, 'quotes/quote-a')));
    await assertFails(getDoc(doc(db, 'quotes/quote-b')));
    await assertSucceeds(updateDoc(doc(db, 'products/product-a'), { unitPrice: 12 }));
    await assertFails(updateDoc(doc(db, 'products/product-b'), { unitPrice: 12 }));
    await assertSucceeds(updateDoc(doc(db, 'gallery/gallery-a'), { title: 'Arte A atualizada' }));
    await assertFails(updateDoc(doc(db, 'gallery/gallery-b'), { title: 'Arte indevida' }));
  });

  it('permite a consulta de orçamentos limitada ao próprio perfil e ao tenant vinculado', async () => {
    const db = dbFor('employee-a');
    const scopedQuery = query(
      collection(db, 'quotes'),
      where('userId', 'in', ['employee-a', 'owner-a']),
      orderBy('customerName'),
    );
    await assertSucceeds(getDocs(scopedQuery));
    await assertFails(getDocs(query(collection(db, 'quotes'), orderBy('customerName'))));
  });

  it('permite ao funcionário consultar galeria própria e do tenant, bloqueando tenant diferente', async () => {
    const db = dbFor('employee-a');
    await assertSucceeds(setDoc(doc(db, 'gallery/gallery-employee-order'), {
      userId: 'owner-a',
      title: 'Anexo vinculado ao pedido',
      imageUrl: 'users/owner-a/orders/order-employee/a.webp',
      orderId: 'order-employee',
      createdAt: new Date(),
    }));

    const authorizedQuery = query(
      collection(db, 'gallery'),
      where('userId', 'in', ['employee-a', 'owner-a']),
      orderBy('createdAt', 'desc'),
    );
    await assertSucceeds(getDocs(authorizedQuery));

    const crossTenantQuery = query(
      collection(db, 'gallery'),
      where('userId', 'in', ['employee-a', 'owner-b']),
      orderBy('createdAt', 'desc'),
    );
    await assertFails(getDocs(crossTenantQuery));
  });

  it('nega acesso cruzado a funcionário sem vínculo de tenant', async () => {
    const db = dbFor('employee-unlinked');
    await assertFails(getDoc(doc(db, 'customers/customer-a')));
    await assertFails(getDoc(doc(db, 'quotes/quote-a')));
  });

  it('preserva userId em atualizações e nega remoção ou criação em tenant alheio', async () => {
    const db = dbFor('employee-a');
    await assertFails(updateDoc(doc(db, 'customers/customer-a'), { userId: deleteField() }));
    await assertFails(updateDoc(doc(db, 'products/product-a'), { userId: deleteField() }));
    await assertFails(updateDoc(doc(db, 'quotes/quote-a'), { userId: deleteField() }));
    await assertFails(updateDoc(doc(db, 'gallery/gallery-a'), { userId: deleteField() }));

    await assertSucceeds(setDoc(doc(db, 'gallery/gallery-new-a'), {
      userId: 'owner-a', title: 'Arte da equipe', imageUrl: 'https://example.invalid/arte.webp',
    }));
    await assertFails(setDoc(doc(db, 'gallery/gallery-new-b'), {
      userId: 'owner-b', title: 'Arte de outro tenant', imageUrl: 'https://example.invalid/arte.webp',
    }));
  });
});
