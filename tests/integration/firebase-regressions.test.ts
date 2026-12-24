import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, assertSucceeds, RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, Timestamp, serverTimestamp } from 'firebase/firestore';
import { ref, uploadBytes, getMetadata } from 'firebase/storage';
import { assertPermissionDenied } from '../helpers/assertPermissionDenied';
import { DEFAULT_USER_PERMISSIONS } from '../../src/app/types';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { handleUpdateComplexOrder, handleCreateOrder, handleCreateQuote } from '../../functions/orders/index.js';
import { handleSoftDeleteOrder } from '../../functions/orders/softDeleteOrderCore.js';

let adminApp: App;
let adminDb: Firestore;

const client = vi.hoisted(() => ({ db: undefined as any, auth: { currentUser: null as any } }));
vi.mock('../../src/lib/firebase', () => ({
  get db() { return client.db; },
  auth: client.auth,
  functions: {},
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn((_functions, name) => {
    if (name === 'updateComplexOrder') {
      return async (data: any) => {
        const uid = client.auth.currentUser?.uid || 'owner';
        await handleUpdateComplexOrder({
          auth: { uid, token: { auth_time: 1 } },
          data,
        }, adminDb);
        return { data: { success: true } };
      };
    }
    if (name === 'createOrder') {
      return async (data: any) => {
        const uid = client.auth.currentUser?.uid || 'owner';
        const result = await handleCreateOrder({
          auth: { uid, token: { auth_time: 1 } },
          data,
        }, adminDb);
        return { data: result };
      };
    }
    if (name === 'createQuote') {
      return async (data: any) => {
        const uid = client.auth.currentUser?.uid || 'owner';
        const result = await handleCreateQuote({
          auth: { uid, token: { auth_time: 1 } },
          data,
        }, adminDb);
        return { data: result };
      };
    }
    if (name === 'softDeleteOrder') {
      return async (data: any) => {
        const uid = client.auth.currentUser?.uid || 'owner';
        const result = await handleSoftDeleteOrder({
          auth: { uid, token: { auth_time: 1 } },
          data,
        }, adminDb);
        return { data: result };
      };
    }
    return vi.fn().mockResolvedValue({ data: { success: true } });
  }),
}));
import { firebaseSettingsService } from '../../src/services/firebaseSettingsService';
import { getSalesLedgerQuery } from '../../src/services/firebaseLedgerService';
import { firebaseOrderService } from '../../src/services/firebaseOrderService';
import { firebaseQuoteService } from '../../src/services/firebaseQuoteService';
import { firebaseCatalogOrderService } from '../../src/services/firebaseCatalogOrderService';
import { firebasePricingService } from '../../src/services/firebasePricingService';

let env: RulesTestEnvironment;
const profile = (uid: string, role = 'user', active = true) => ({
  uid, role, active, createdBy: uid, permissions: DEFAULT_USER_PERMISSIONS,
  email: `${uid}@example.test`, displayName: uid, createdAt: '2026-01-01',
});
const order = {
  userId: 'owner', customerName: 'Cliente', customerPhone: '11999999999',
  productName: 'Convite', quantity: 1, price: 100, status: 'pending',
  deliveryDate: '2026-12-01', deletedAt: null, createdAt: Timestamp.fromDate(new Date('2026-01-01')),
  assignedTo: 'old-employee', assignedToName: 'Anterior',
};
const dbFor = (uid: string) => env.authenticatedContext(uid, { email_verified: true }).firestore();
function asUser(uid: string) {
  client.db = dbFor(uid);
  client.auth.currentUser = { uid, displayName: uid, email: `${uid}@example.test` };
}
async function seed(path: string, data: any) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(path).set(data);
  });
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
    throw new Error('Execute npm run test:integration para usar apenas emuladores locais.');
  }
  adminApp = initializeApp({ projectId: 'demo-luisices-review' }, `firebase-regressions-${Date.now()}`);
  adminDb = getFirestore(adminApp);
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
});
afterAll(async () => {
  if (adminApp) await deleteApp(adminApp);
  await env?.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await Promise.all([
    seed('userProfiles/admin', profile('admin', 'admin')),
    seed('userProfiles/owner', profile('owner')),
    seed('userProfiles/other', profile('other')),
    seed('userProfiles/old-employee', profile('old-employee', 'funcionario')),
    seed('userProfiles/new-employee', profile('new-employee', 'funcionario')),
  ]);
  asUser('owner');
});

describe('Perfis e desativação', () => {
  it('não permite que UID novo leia perfil antigo mesmo quando o e-mail coincide', async () => {
    await seed('userProfiles/old-admin', {
      ...profile('old-admin', 'admin'),
      email: 'reused@example.test',
    });
    const replacementAccount = env.authenticatedContext('new-account', {
      email: 'reused@example.test',
      email_verified: true,
    }).firestore();

    await assertPermissionDenied(() => getDoc(doc(replacementAccount as any, 'userProfiles/old-admin')));
  });

  it('impede criação direta de perfil, mas permite atualização de dados próprios', async () => {
    const db = dbFor('new-user');
    // Usuário comum não pode criar o próprio perfil diretamente no Firestore
    await assertPermissionDenied(() => setDoc(doc(db as any, 'userProfiles/new-user'), profile('new-user')));
    await assertPermissionDenied(() => setDoc(doc(db as any, 'userProfiles/new-user'), profile('new-user', 'admin')));
    await assertPermissionDenied(() => setDoc(doc(db as any, 'userProfiles/new-user'), {
      ...profile('new-user'), permissions: { ...DEFAULT_USER_PERMISSIONS, emails: true },
    }));

    // Admin também não pode criar perfil diretamente (deve usar Cloud Functions)
    await assertPermissionDenied(() => setDoc(doc(dbFor('admin') as any, 'userProfiles/new-user'), profile('new-user')));

    // Cria o perfil usando a função de seed (bypassa as regras do Firestore)
    await seed('userProfiles/new-user', profile('new-user'));

    // Usuário pode atualizar seu displayName, mas não campos sensíveis
    await assertSucceeds(updateDoc(doc(db as any, 'userProfiles/new-user'), { displayName: 'Novo nome' }));
    await assertPermissionDenied(() => updateDoc(doc(db as any, 'userProfiles/new-user'), { role: 'admin' }));
    await assertPermissionDenied(() => updateDoc(doc(db as any, 'userProfiles/new-user'), { active: false }));
  });

  it('não permite adicionar role privilegiado a um perfil legado sem role', async () => {
    await seed('userProfiles/legacy', { uid: 'legacy', active: true });
    await assertPermissionDenied(() => updateDoc(doc(dbFor('legacy') as any, 'userProfiles/legacy'), { role: 'admin' }));
  });

  it.each(['user', 'admin', 'funcionario'])('bloqueia conta %s desativada mantendo leitura do próprio perfil', async (role) => {
    await seed('userProfiles/blocked', profile('blocked', role, false));
    await seed('orders/blocked-order', { ...order, userId: 'blocked', assignedTo: 'blocked' });
    const db = dbFor('blocked');
    await assertPermissionDenied(() => getDoc(doc(db as any, 'orders/blocked-order')));
    await assertPermissionDenied(() => updateDoc(doc(db as any, 'orders/blocked-order'), { price: 1 }));
    await assertPermissionDenied(() => setDoc(doc(db as any, 'orders/new-order'), { ...order, userId: 'blocked' }));
    await assertSucceeds(getDoc(doc(db as any, 'userProfiles/blocked')));
    await assertPermissionDenied(() => updateDoc(doc(db as any, 'userProfiles/blocked'), { active: true }));
  });

  it('mantém acesso de proprietário e admin legados sem active', async () => {
    const legacy = profile('legacy');
    const { active, ...withoutActive } = legacy;
    await seed('userProfiles/legacy', withoutActive);
    await seed('orders/legacy-order', { ...order, userId: 'legacy' });
    await assertSucceeds(getDoc(doc(dbFor('legacy') as any, 'orders/legacy-order')));
    await seed('userProfiles/legacy', { ...withoutActive, role: 'admin' });
    await assertSucceeds(getDoc(doc(dbFor('legacy') as any, 'orders/legacy-order')));
  });

  it('barreira temporal: rejeita requisições com auth_time anterior ou igual a tokensValidAfterTime, aceita posteriores', async () => {
    const barrier = 1700000050; // segundo 50
    await seed('userProfiles/revoked-user', {
      ...profile('revoked-user'),
      tokensValidAfterTime: barrier,
    });
    await seed('orders/revoked-order', { ...order, userId: 'revoked-user' });

    // 1. Token com auth_time anterior à revogação (segundo 49) -> NEGADO
    const dbAnterior = env.authenticatedContext('revoked-user', { auth_time: 1700000049 }).firestore();
    await assertPermissionDenied(() => getDoc(doc(dbAnterior as any, 'orders/revoked-order')));

    // 2. Token com auth_time no mesmo segundo da revogação (segundo 50) -> NEGADO
    const dbMesmoSegundo = env.authenticatedContext('revoked-user', { auth_time: 1700000050 }).firestore();
    await assertPermissionDenied(() => getDoc(doc(dbMesmoSegundo as any, 'orders/revoked-order')));

    // 3. Token com auth_time estritamente posterior (segundo 51) -> PERMITIDO
    const dbPosterior = env.authenticatedContext('revoked-user', { auth_time: 1700000051 }).firestore();
    await assertSucceeds(getDoc(doc(dbPosterior as any, 'orders/revoked-order')));
  });
});

describe('Permissões granulares de pedidos e soft delete (Achado 3)', () => {
  it('impede funcionário com edit=true e delete=false de alterar deletedAt, mas permite edições comuns', async () => {
    await seed('userProfiles/emp-editor-only', {
      ...profile('emp-editor-only', 'funcionario'),
      permissions: {
        ...DEFAULT_USER_PERMISSIONS,
        orders: { view: true, create: false, edit: true, delete: false },
      },
    });
    await seed('orders/assigned-order', {
      ...order,
      userId: 'owner',
      assignedTo: 'emp-editor-only',
      deletedAt: null,
    });

    const empDb = dbFor('emp-editor-only');

    // Edição legítima de campos comuns deve passar
    await assertSucceeds(updateDoc(doc(empDb as any, 'orders/assigned-order'), {
      customerName: 'Cliente Atualizado',
      productName: 'Produto Atualizado',
      version: 2,
    }));

    // Tentativa de alterar deletedAt (soft-delete) SEM permissão de exclusão DEVE FALHAR
    await assertPermissionDenied(() => updateDoc(doc(empDb as any, 'orders/assigned-order'), {
      deletedAt: Timestamp.now(),
    }));

    // Tentativa de alterar userId ou assignedTo DEVE FALHAR
    await assertPermissionDenied(() => updateDoc(doc(empDb as any, 'orders/assigned-order'), {
      userId: 'emp-editor-only',
    }));
    await assertPermissionDenied(() => updateDoc(doc(empDb as any, 'orders/assigned-order'), {
      assignedTo: 'other',
    }));
  });

  it('permite que funcionário com delete=true faça soft delete em pedido atribuído', async () => {
    await seed('userProfiles/emp-with-delete', {
      ...profile('emp-with-delete', 'funcionario'),
      permissions: {
        ...DEFAULT_USER_PERMISSIONS,
        orders: { view: true, create: false, edit: true, delete: true },
      },
    });
    await seed('orders/assigned-order-del', {
      ...order,
      userId: 'owner',
      assignedTo: 'emp-with-delete',
      deletedAt: null,
    });

    const empDb = dbFor('emp-with-delete');
    await assertSucceeds(updateDoc(doc(empDb as any, 'orders/assigned-order-del'), {
      deletedAt: Timestamp.now(),
      version: 2,
    }));
  });
});

describe('Acompanhamento de produção (productionTracking - Achado 4)', () => {
  const trackingData = {
    userId: 'owner',
    recipeId: 'recipe-123',
    productName: 'Convite Luxo',
    plannedQuantity: 50,
    plannedMinutes: 120,
    actualMinutes: 110,
    salePrice: 250,
    createdAt: '2026-01-01',
  };

  it('permite proprietário e admin criarem, lerem, editarem e excluírem acompanhamento de produção', async () => {
    // Owner cria
    await assertSucceeds(setDoc(doc(dbFor('owner') as any, 'productionTracking/track-1'), trackingData));

    // Owner lê
    await assertSucceeds(getDoc(doc(dbFor('owner') as any, 'productionTracking/track-1')));

    // Owner edita
    await assertSucceeds(updateDoc(doc(dbFor('owner') as any, 'productionTracking/track-1'), {
      actualMinutes: 105,
    }));

    // Admin lê e edita
    await assertSucceeds(getDoc(doc(dbFor('admin') as any, 'productionTracking/track-1')));
    await assertSucceeds(updateDoc(doc(dbFor('admin') as any, 'productionTracking/track-1'), {
      notes: 'Verificado pela gerência',
    }));

    // Owner deleta
    await assertSucceeds(deleteDoc(doc(dbFor('owner') as any, 'productionTracking/track-1')));
  });

  it('nega acesso de leitura e escrita para outro usuário sem permissão', async () => {
    await seed('productionTracking/track-private', trackingData);

    const otherDb = dbFor('other');
    await assertPermissionDenied(() => getDoc(doc(otherDb as any, 'productionTracking/track-private')));
    await assertPermissionDenied(() => setDoc(doc(otherDb as any, 'productionTracking/track-other'), {
      ...trackingData,
      userId: 'owner',
    }));
    await assertPermissionDenied(() => updateDoc(doc(otherDb as any, 'productionTracking/track-private'), {
      actualMinutes: 999,
    }));
    await assertPermissionDenied(() => deleteDoc(doc(otherDb as any, 'productionTracking/track-private')));
  });
});

describe('Isolamento financeiro', () => {
  it('impede o cliente de forjar a classificação financeira do ledger', async () => {
    await seed('userProfiles/owner', profile('owner'));
    await seed('orders/financial-disposition', { ...order, deletedAt: null });
    await seed('salesLedger/financial-disposition', {
      userId: 'owner', orderId: 'financial-disposition', amount: 100, paidAmount: 0,
      paymentStatus: 'pending', status: 'pending', isDeletedFromOrders: false,
    });

    await assertPermissionDenied(() => updateDoc(doc(dbFor('owner') as any, 'salesLedger/financial-disposition'), {
      isFinanciallyVoided: true,
    }));
  });

  it('impede assumir ou alterar valores de registros sem pedido correspondente', async () => {
    await seed('salesLedger/sale', { userId: 'owner', assignedTo: 'old-employee', amount: 100 });
    await assertPermissionDenied(() => setDoc(doc(dbFor('other') as any, 'salesLedger/sale'), { userId: 'other', amount: 1 }));
    await assertPermissionDenied(() => updateDoc(doc(dbFor('owner') as any, 'salesLedger/sale'), { amount: 120 }));
    await assertPermissionDenied(() => updateDoc(doc(dbFor('old-employee') as any, 'salesLedger/sale'), { amount: 130 }));
    await assertPermissionDenied(() => updateDoc(doc(dbFor('old-employee') as any, 'salesLedger/sale'), { assignedTo: 'new-employee' }));
  });
});

describe('Storage', () => {
  it('mantém galeria e rascunhos privados e imagens de apresentação públicas', async () => {
    await seed('userProfiles/owner', { ...profile('owner'), permissions: { ...DEFAULT_USER_PERMISSIONS, emails: { create: true } } });
    const ownerStorage = env.authenticatedContext('owner').storage();
    await assertSucceeds(uploadBytes(ref(ownerStorage as any, 'users/owner/gallery/art.png'), new Uint8Array([1]), { contentType: 'image/png' }));
    await assertSucceeds(uploadBytes(ref(ownerStorage as any, 'users/owner/logo/logo.png'), new Uint8Array([1]), { contentType: 'image/png' }));
    await assertSucceeds(uploadBytes(ref(ownerStorage as any, 'users/owner/orders/email_draft/file.pdf'), new Uint8Array([1]), { contentType: 'application/pdf' }));
    const publicStorage = env.unauthenticatedContext().storage();
    await assertPermissionDenied(() => getMetadata(ref(publicStorage as any, 'users/owner/gallery/art.png')));
    await assertSucceeds(getMetadata(ref(publicStorage as any, 'users/owner/logo/logo.png')));
    await assertPermissionDenied(() => getMetadata(ref(publicStorage as any, 'users/owner/orders/email_draft/file.pdf')));
    await assertSucceeds(getMetadata(ref(ownerStorage as any, 'users/owner/gallery/art.png')));
    await seed('userProfiles/owner', profile('owner', 'user', false));
    await assertPermissionDenied(() => getMetadata(ref(ownerStorage as any, 'users/owner/gallery/art.png')));
    await assertPermissionDenied(() => uploadBytes(ref(ownerStorage as any, 'users/owner/logo/new.png'), new Uint8Array([1]), { contentType: 'image/png' }));
  });
});

describe('Pedidos e ledger atômicos', () => {
  it('cria permuta com pagamento e faturamento zero sem alterar estatísticas monetárias do cliente', async () => {
    await seed('customers/customer-exchange', {
      userId: 'owner', name: 'Cliente Permuta', phone: '11999999999', totalOrders: 0, totalSpent: 0,
    });

    const created = await firebaseOrderService.createOrder({
      ...order,
      customerId: 'customer-exchange',
      isExchange: true,
      exchangeItems: [{ name: 'Divulgação', quantity: 2, value: 25 }],
      payment: { status: 'paid', totalAmount: 0, paidAmount: 0, remainingAmount: 0, method: null },
    });

    expect(created.payment).toMatchObject({ totalAmount: 0, paidAmount: 0, remainingAmount: 0, status: 'paid' });
    expect(created.exchangeItems).toEqual([{ name: 'Divulgação', quantity: 2, value: 25 }]);
    const sale = await getDoc(doc(client.db, 'salesLedger', created.id));
    expect(sale.data()).toMatchObject({ amount: 0, paidAmount: 0, isExchange: true });
    const customer = await getDoc(doc(client.db, 'customers', 'customer-exchange'));
    expect(customer.data()).toMatchObject({ totalOrders: 0, totalSpent: 0 });
  });

  it('cria pedido normal preservando pagamento e workflow e gravando a venda', async () => {
    const created = await firebaseOrderService.createOrder({
      ...order, status: 'pending', payment: { status: 'partial', totalAmount: 100, paidAmount: 20, remainingAmount: 80 },
    });
    expect(created.orderNumber).toMatch(/^#\d{4}-0001$/);
    expect(created.payment?.paidAmount).toBe(20);
    expect(created.productionWorkflow?.currentStep).toBe('design');
    const sale = await getDoc(doc(client.db, 'salesLedger', created.id));
    expect(sale.data()).toMatchObject({ userId: 'owner', paidAmount: 20, amount: 100 });
  });

  it('soft delete operacional do pedido preserva venda histórica e marca o ledger', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, orders: { ...DEFAULT_USER_PERMISSIONS.orders, delete: true } },
    });
    await seed('orders/delete-with-ledger', { ...order, deletedAt: null });
    await seed('salesLedger/delete-with-ledger', {
      userId: 'owner', orderId: 'delete-with-ledger', customerId: 'customer-1',
      amount: 100, paidAmount: 25, status: 'pending', isDeletedFromOrders: false,
    });

    asUser('owner');
    await firebaseOrderService.deleteOrder('delete-with-ledger');

    const deletedOrder = await getDoc(doc(client.db, 'orders', 'delete-with-ledger'));
    expect(deletedOrder.data()?.deletedAt).toBeTruthy();

    // O serviço atualiza o ledger em seguida; aguarda o efeito observável no Firestore.
    await expect.poll(async () => {
      const ledger = await getDoc(doc(client.db, 'salesLedger', 'delete-with-ledger'));
      return ledger.data()?.isDeletedFromOrders;
    }, { timeout: 5000 }).toBe(true);

    const preservedSale = (await getDoc(doc(client.db, 'salesLedger', 'delete-with-ledger'))).data();
    expect(preservedSale).toMatchObject({ amount: 100, paidAmount: 25, userId: 'owner' });
    expect(preservedSale?.isFinanciallyVoided).toBe(false);
  });

  it('soft delete ajusta estatísticas uma única vez na transação do servidor', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, orders: { ...DEFAULT_USER_PERMISSIONS.orders, delete: true } },
    });
    await seed('customers/customer-delete', {
      userId: 'owner', name: 'Cliente', totalOrders: 2, totalSpent: 150,
    });
    await seed('orders/delete-with-customer', {
      ...order, customerId: 'customer-delete', price: 25.35, version: 3,
    });

    asUser('owner');
    await firebaseOrderService.deleteOrder('delete-with-customer');
    await firebaseOrderService.deleteOrder('delete-with-customer');

    expect((await getDoc(doc(client.db, 'orders', 'delete-with-customer'))).data()).toMatchObject({ version: 4 });
    expect((await getDoc(doc(client.db, 'customers', 'customer-delete'))).data())
      .toMatchObject({ totalOrders: 1, totalSpent: 124.65 });
  });

  it('marca como financeiramente anulado apenas pedido pendente sem pagamento e conserva o ledger', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, orders: { ...DEFAULT_USER_PERMISSIONS.orders, delete: true } },
    });
    await seed('customers/customer-void', {
      userId: 'owner', name: 'Cliente', totalOrders: 1, totalSpent: 100,
    });
    await seed('orders/delete-unpaid', {
      ...order,
      customerId: 'customer-void',
      payment: { status: 'pending', paidAmount: 0, history: null },
    });
    await seed('salesLedger/delete-unpaid', {
      userId: 'owner', orderId: 'delete-unpaid', customerId: 'customer-void',
      amount: 100, paidAmount: 0, paymentStatus: 'pending', status: 'pending', isDeletedFromOrders: false,
    });

    asUser('owner');
    await firebaseOrderService.deleteOrder('delete-unpaid');

    expect((await getDoc(doc(client.db, 'salesLedger', 'delete-unpaid'))).data()).toMatchObject({
      amount: 100,
      isDeletedFromOrders: true,
      isFinanciallyVoided: true,
    });
    expect((await getDoc(doc(client.db, 'customers', 'customer-void'))).data())
      .toMatchObject({ totalOrders: 0, totalSpent: 0 });
  });

  it('persiste decisão negativa e preserva métricas quando pedido e ledger divergem sobre pagamento', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, orders: { ...DEFAULT_USER_PERMISSIONS.orders, delete: true } },
    });
    await seed('customers/customer-partial', {
      userId: 'owner', name: 'Cliente', totalOrders: 1, totalSpent: 100,
    });
    await seed('orders/delete-partial', {
      ...order,
      customerId: 'customer-partial',
      payment: { status: 'pending', paidAmount: 25, history: [{ amount: 25, method: 'pix' }] },
    });
    await seed('salesLedger/delete-partial', {
      userId: 'owner', orderId: 'delete-partial', customerId: 'customer-partial',
      amount: 100, paidAmount: 0, paymentStatus: 'pending', status: 'pending', isDeletedFromOrders: false,
    });

    asUser('owner');
    await firebaseOrderService.deleteOrder('delete-partial');

    expect((await getDoc(doc(client.db, 'salesLedger', 'delete-partial'))).data()).toMatchObject({
      amount: 100,
      paidAmount: 0,
      isDeletedFromOrders: true,
      isFinanciallyVoided: false,
    });
    expect((await getDoc(doc(client.db, 'customers', 'customer-partial'))).data())
      .toMatchObject({ totalOrders: 1, totalSpent: 100 });
  });

  it('soft delete do core recusa usuário sem delete sem alterar pedido ou ledger', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, orders: { ...DEFAULT_USER_PERMISSIONS.orders, delete: false } },
    });
    await seed('orders/delete-denied', { ...order, version: 2 });
    await seed('salesLedger/delete-denied', {
      userId: 'owner', orderId: 'delete-denied', amount: 100, isDeletedFromOrders: false,
    });

    await expect(handleSoftDeleteOrder({
      auth: { uid: 'owner', token: { auth_time: 1 } },
      data: { orderId: 'delete-denied' },
    }, adminDb)).rejects.toMatchObject({ code: 'permission-denied' });

    expect((await adminDb.doc('orders/delete-denied').get()).data()).toMatchObject({ version: 2, deletedAt: null });
    expect((await adminDb.doc('salesLedger/delete-denied').get()).data()?.isDeletedFromOrders).toBe(false);
  });

  it.each([false, true])('reatribui pedido e ledger juntos (coletivo=%s), criando ledger legado ausente', async (bulk) => {
    await seed('orders/one', order);
    await seed('orders/two', order);
    await seed('salesLedger/one', { userId: 'owner', assignedTo: 'old-employee', amount: 150, paidAmount: 50 });
    asUser('admin');
    const employee = { uid: 'new-employee', displayName: 'Novo' };
    if (bulk) await firebaseOrderService.assignOrdersBulk(['one', 'two'], employee);
    else {
      await firebaseOrderService.assignOrder('one', employee);
      await firebaseOrderService.assignOrder('two', employee);
    }
    expect((await getDoc(doc(client.db, 'salesLedger/one'))).data()).toMatchObject({ assignedTo: 'new-employee', amount: 150, paidAmount: 50 });
    expect((await getDoc(doc(client.db, 'salesLedger/two'))).data()).toMatchObject({ assignedTo: 'new-employee', amount: 100 });
    await assertPermissionDenied(() => getDoc(doc(dbFor('old-employee') as any, 'salesLedger/one')));
    await assertSucceeds(getDoc(doc(dbFor('new-employee') as any, 'salesLedger/one')));
    await firebaseOrderService.assignOrdersBulk(['one', 'two'], null);
    await assertPermissionDenied(() => getDoc(doc(dbFor('new-employee') as any, 'salesLedger/one')));
  });

  it('não altera parcialmente um lote quando um pedido não existe', async () => {
    await seed('orders/one', order);
    await seed('salesLedger/one', { userId: 'owner', assignedTo: 'old-employee' });
    asUser('admin');
    await expect(firebaseOrderService.assignOrdersBulk(['one', 'missing'], null)).rejects.toThrow();
    expect((await getDoc(doc(client.db, 'orders/one'))).data()?.assignedTo).toBe('old-employee');
    expect((await getDoc(doc(client.db, 'salesLedger/one'))).data()?.assignedTo).toBe('old-employee');
  });

  it('conversões concorrentes e repetidas retornam um único pedido e uma única venda', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: {
        ...DEFAULT_USER_PERMISSIONS,
        store: true,
        storeProducts: { view: true, create: true, edit: true, delete: false },
      },
    });
    const catalog = {
      id: 'catalog', orderCode: 'LJ-1000', status: 'received' as const, subtotal: 100, totalItems: 1,
      items: [{ productId: 'p', productName: 'Convite', price: 100, quantity: 1, leadTimeDays: 2 }],
      createdAt: '2026-01-01',
    };
    await seed('storeProducts/p', {
      name: 'Convite',
      price: 100,
      unitPrice: 100,
      status: 'active',
    });
    await seed('catalogOrders/catalog', catalog);
    const results = await Promise.all(Array.from({ length: 3 }, () =>
      firebaseCatalogOrderService.convertToProductionOrder(catalog, 'Cliente', '11999999999', '2026-12-01')));
    expect(new Set(results.map(r => r.id)).size).toBe(1);
    // O cliente não pode desfazer o estado nem remover o vínculo gravado pela transação.
    await assertPermissionDenied(() => updateDoc(doc(client.db, 'catalogOrders/catalog'), {
      status: 'received', updatedAt: serverTimestamp(),
    }));
    const again = await firebaseCatalogOrderService.convertToProductionOrder(catalog, 'Cliente', '', '2026-12-01');
    expect(again.id).toBe(results[0].id);
    asUser('admin');
    expect((await getDocs(collection(client.db, 'orders'))).size).toBe(1);
    expect((await getDocs(collection(client.db, 'salesLedger'))).size).toBe(1);
  });

  it('permite somente status operacionais e preserva preço e vínculo de conversão', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, store: true },
    });
    await seed('catalogOrders/status', {
      status: 'received', subtotal: 100, convertedOrderId: null,
      items: [{ productId: 'p', price: 100, quantity: 1 }],
    });
    asUser('owner');

    await assertSucceeds(firebaseCatalogOrderService.updateCatalogOrderStatus('status', 'in_contact'));
    await assertSucceeds(firebaseCatalogOrderService.updateCatalogOrderStatus('status', 'cancelled'));
    await assertPermissionDenied(() => updateDoc(doc(client.db, 'catalogOrders/status'), {
      status: 'received', subtotal: 1, updatedAt: serverTimestamp(),
    }));
    await assertPermissionDenied(() => updateDoc(doc(client.db, 'catalogOrders/status'), {
      status: 'converted', convertedOrderId: 'forged-order', updatedAt: serverTimestamp(),
    }));
    await assertPermissionDenied(() => updateDoc(doc(client.db, 'catalogOrders/status'), {
      status: 'received', unexpected: true, updatedAt: serverTimestamp(),
    }));
  });

  it('separa permissão de exclusão de pedidos da loja e respeita storeProducts.delete', async () => {
    await seed('userProfiles/store-manager', {
      ...profile('store-manager'), permissions: { ...DEFAULT_USER_PERMISSIONS, store: true },
    });
    await seed('userProfiles/delete-manager', {
      ...profile('delete-manager'), permissions: { ...DEFAULT_USER_PERMISSIONS, store: false,
        storeProducts: { view: true, create: false, edit: false, delete: true } },
    });
    await seed('userProfiles/store-viewer', {
      ...profile('store-viewer'), permissions: { ...DEFAULT_USER_PERMISSIONS, store: false,
        storeProducts: { view: true, create: false, edit: false, delete: false } },
    });
    await seed('catalogOrders/manager-delete', { status: 'received' });
    await seed('catalogOrders/granular-delete', { status: 'received' });
    await seed('catalogOrders/denied-delete', { status: 'received' });

    asUser('store-manager');
    await assertSucceeds(deleteDoc(doc(client.db, 'catalogOrders/manager-delete')));
    asUser('delete-manager');
    await assertSucceeds(deleteDoc(doc(client.db, 'catalogOrders/granular-delete')));
    asUser('store-viewer');
    await assertPermissionDenied(() => deleteDoc(doc(client.db, 'catalogOrders/denied-delete')));
  });

  it('nega conversão sem deixar pedido, contador ou venda parcial', async () => {
    await seed('userProfiles/limited', { ...profile('limited', 'funcionario'), permissions: { orders: { view: true } } });
    await seed('catalogOrders/catalog', { status: 'received' });
    asUser('limited');
    await expect(firebaseOrderService.createOrder({ ...order, status: 'pending' }, 'catalog')).rejects.toThrow();
    asUser('admin');
    expect((await getDocs(collection(client.db, 'orders'))).size).toBe(0);
    expect((await getDocs(collection(client.db, 'salesLedger'))).size).toBe(0);
    await env.withSecurityRulesDisabled(async context => {
      expect((await context.firestore().doc('users/limited/metadata/counters').get()).exists).toBe(false);
    });
  });
});


describe('Histórico completo dos relatórios', () => {
  it('inclui mais de 200 vendas e mantém o isolamento das consultas', async () => {
    await env.withSecurityRulesDisabled(async context => {
      const batch = context.firestore().batch();
      for (let i = 0; i < 205; i++) {
        batch.set(context.firestore().doc(`salesLedger/sale-${i}`), {
          userId: 'owner', assignedTo: 'old-employee', amount: 10, date: '2026-01-01',
        });
      }
      batch.set(context.firestore().doc('salesLedger/other-sale'), {
        userId: 'other', assignedTo: 'new-employee', amount: 20, date: '2026-02-01',
      });
      await batch.commit();
    });
    const own = await getDocs(getSalesLedgerQuery('owner', 'own'));
    expect(own.size).toBe(205);
    expect(own.docs.reduce((sum, sale) => sum + sale.data().amount, 0)).toBe(2050);
    asUser('old-employee');
    expect((await getDocs(getSalesLedgerQuery('old-employee', 'assigned'))).size).toBe(205);
    asUser('admin');
    expect((await getDocs(getSalesLedgerQuery('admin', 'all'))).size).toBe(206);
  });
});


describe('Pausar e retomar vendas', () => {
  it('atualiza as duas configurações e preserva os demais dados', async () => {
    await seed('userProfiles/owner', {
      ...profile('owner'),
      permissions: { ...DEFAULT_USER_PERMISSIONS, settings: true },
    });
    await seed('users/owner/settings/profile', { businessName: 'Ateliê' });
    await seed('storeSettings/public', { catalogStoreName: 'Loja' });
    for (const enabled of [false, true]) {
      await firebaseSettingsService.updateStoreFeatureFlags('owner', { enableOnlineOrders: enabled, enableDarkMode: true });
      expect((await getDoc(doc(client.db, 'users/owner/settings/profile'))).data()).toMatchObject({
        businessName: 'Ateliê', featureFlags: { enableOnlineOrders: enabled, enableDarkMode: true },
      });
      expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).toMatchObject({
        catalogStoreName: 'Loja', featureFlags: { enableOnlineOrders: enabled },
      });
    }
  });

  it('não salva apenas a configuração privada quando a pública é negada', async () => {
    await seed('userProfiles/limited', { ...profile('limited', 'funcionario'), permissions: { store: false, settings: false } });
    await seed('users/limited/settings/profile', { featureFlags: { enableOnlineOrders: true } });
    asUser('limited');
    await assertPermissionDenied(() => firebaseSettingsService.updateStoreFeatureFlags('limited', { enableOnlineOrders: false }));
    expect((await getDoc(doc(client.db, 'users/limited/settings/profile'))).data()?.featureFlags.enableOnlineOrders).toBe(true);
  });

  it('não altera configuração privada se a publicação pública for negada', async () => {
    await seed('userProfiles/limited', {
      ...profile('limited', 'funcionario'),
      permissions: { store: false, settings: false },
    });
    await seed('users/limited/settings/profile', { storePublished: true, storeUnpublishMessage: 'Atendimento normal' });
    await seed('storeSettings/public', { storePublished: true, storeUnpublishMessage: 'Atendimento normal' });
    asUser('limited');

    await assertPermissionDenied(() => firebaseSettingsService.toggleStorePublished('limited', false, 'Pausa'));
    expect((await getDoc(doc(client.db, 'users/limited/settings/profile'))).data()).toMatchObject({
      storePublished: true,
      storeUnpublishMessage: 'Atendimento normal',
    });
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).toMatchObject({
      storePublished: true,
      storeUnpublishMessage: 'Atendimento normal',
    });
  });

  it('reseta configurações privadas e remove personalizações e aliases públicos no mesmo lote', async () => {
    await seed('users/admin/settings/profile', {
      userId: 'admin', storePublished: false, catalogStoreName: 'Nome antigo', catalogLogo: 'logo-antiga',
    });
    await seed('storeSettings/public', {
      storePublished: false, catalogStoreName: 'Nome antigo', businessName: 'Nome antigo',
      catalogLogo: 'logo-antiga', logo: 'logo-antiga', banner: 'banner-antigo',
      featureFlags: { enableOnlineOrders: false },
    });
    asUser('admin');

    await firebaseSettingsService.resetToDefaults('admin');

    expect((await getDoc(doc(client.db, 'users/admin/settings/profile'))).data()).toMatchObject({ userId: 'admin' });
    expect((await getDoc(doc(client.db, 'users/admin/settings/profile'))).data()).not.toHaveProperty('catalogLogo');
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).toMatchObject({ storePublished: true });
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).not.toHaveProperty('catalogStoreName');
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).not.toHaveProperty('businessName');
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).not.toHaveProperty('logo');
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).not.toHaveProperty('banner');
    expect((await getDoc(doc(client.db, 'storeSettings/public'))).data()).not.toHaveProperty('featureFlags');
  });
});

describe('Escopo explícito da coleção users', () => {
  it('preserva a leitura e escrita do settings/profile próprio e impede trocar seu userId', async () => {
    asUser('owner');
    const ownSettings = doc(client.db, 'users/owner/settings/profile');
    await assertSucceeds(setDoc(ownSettings, { userId: 'owner', businessName: 'Ateliê de teste' }));
    expect((await getDoc(ownSettings)).data()).toMatchObject({ userId: 'owner', businessName: 'Ateliê de teste' });
    await assertSucceeds(updateDoc(ownSettings, { featureFlags: { enableOnlineOrders: true } }));
    await assertPermissionDenied(() => updateDoc(ownSettings, { userId: 'other' }));
    await assertPermissionDenied(() => deleteDoc(ownSettings));
    await assertPermissionDenied(() => getDoc(doc(client.db, 'users/other/settings/profile')));
  });

  it('mantém a numeração sequencial de orçamentos pela transação da callable no servidor', async () => {
    asUser('owner');
    const first = await firebaseQuoteService.createQuote({
      customerName: 'Cliente Etapa 5',
      customerPhone: '11999990000',
      items: [{ name: 'Produto de teste', quantity: 1, unitPrice: 25 }],
      totalPrice: 25,
      deliveryDate: '2026-12-30',
    });
    const second = await firebaseQuoteService.createQuote({
      customerName: 'Cliente Etapa 5',
      customerPhone: '11999990000',
      items: [{ name: 'Produto de teste', quantity: 1, unitPrice: 25 }],
      totalPrice: 25,
      deliveryDate: '2026-12-30',
    });
    expect(first.quoteNumber).toBe('ORC-0001');
    expect(second.quoteNumber).toBe('ORC-0002');
    expect((await getDoc(doc(client.db, 'users/owner/metadata/quoteCounters'))).data()?.quoteCount).toBe(2);
  });

  it('limita o contador de pedidos ao próprio documento e a incrementos unitários', async () => {
    asUser('owner');
    const counter = doc(client.db, 'users/owner/metadata/counters');
    await assertSucceeds(setDoc(counter, { orderCounter: 1 }));
    await assertSucceeds(updateDoc(counter, { orderCounter: 2 }));
    await assertPermissionDenied(() => updateDoc(counter, { orderCounter: 4 }));
    await assertPermissionDenied(() => updateDoc(counter, { unexpected: true }));
    await assertPermissionDenied(() => deleteDoc(counter));
    await assertPermissionDenied(() => getDoc(doc(client.db, 'users/other/metadata/counters')));
  });

  it('nega a raiz, documentos não inventariados e subcoleções Firestore sem consumidor cliente', async () => {
    await seed('users/other/settings/profile', { userId: 'other', businessName: 'Outro ateliê' });
    asUser('owner');

    for (const path of [
      'users/owner',
      'users/owner/settings/custom',
      'users/owner/metadata/custom',
      'users/owner/orders/order-1/private/document',
      'users/other/settings/profile',
    ]) {
      await assertPermissionDenied(() => getDoc(doc(client.db, path)));
      await assertPermissionDenied(() => setDoc(doc(client.db, path), { secret: 'no-client-access' }));
    }
    await assertPermissionDenied(() => getDocs(collection(client.db, 'users/owner/metadata')));
  });
});

describe('Privacidade das configurações de precificação', () => {
  it('reserva pricingSettings ao proprietário não funcionário e a admins', async () => {
    const settings = doc(dbFor('owner') as any, 'pricingSettings/owner');
    await assertSucceeds(setDoc(settings, { userId: 'owner', desiredSalary: 3000 }));
    await assertSucceeds(getDoc(settings));
    await assertSucceeds(updateDoc(settings, { desiredSalary: 3500 }));
    await assertPermissionDenied(() => deleteDoc(settings));
    await assertPermissionDenied(() => getDocs(collection(dbFor('owner') as any, 'pricingSettings')));
    await assertPermissionDenied(() => setDoc(doc(dbFor('owner') as any, 'pricingSettings/other'), {
      userId: 'other', desiredSalary: 1,
    }));

    await seed('userProfiles/employee', {
      ...profile('employee', 'funcionario'),
      createdBy: 'owner',
      permissions: { pricing: { view: true, create: true, edit: true, delete: true } },
    });
    const employeeDb = dbFor('employee');
    await assertPermissionDenied(() => getDoc(doc(employeeDb as any, 'pricingSettings/owner')));
    await assertPermissionDenied(() => setDoc(doc(employeeDb as any, 'pricingSettings/owner'), {
      userId: 'owner', desiredSalary: 1,
    }));
    await assertPermissionDenied(() => getDoc(doc(employeeDb as any, 'pricingSettings/employee')));
    await assertPermissionDenied(() => setDoc(doc(employeeDb as any, 'pricingSettings/employee'), {
      userId: 'employee', desiredSalary: 1,
    }));

    const adminDbForTest = dbFor('admin');
    await assertSucceeds(getDoc(doc(adminDbForTest as any, 'pricingSettings/owner')));
    await assertPermissionDenied(() => getDocs(collection(adminDbForTest as any, 'pricingSettings')));
    await assertSucceeds(updateDoc(doc(adminDbForTest as any, 'pricingSettings/owner'), { desiredSalary: 4000 }));
    await assertPermissionDenied(() => deleteDoc(doc(adminDbForTest as any, 'pricingSettings/owner')));
  });
});

describe('Reverificação e Correções Críticas (R1, R2, R3, R11)', () => {
  it('funcionário atribuído adiciona item com link público e corrige vínculos legados ausentes', async () => {
    const employeeId = 'new-employee';
    const orderId = 'assigned-order-with-tracking-link';
    const trackingLinkId = 'tracking-link-for-assigned-order';
    const tags = Array.from({ length: 20 }, (_, index) => ({
      name: `Etiqueta ${String(index + 1).padStart(2, '0')}`,
      color: '#3b82f6',
    }));

    await seed(`userProfiles/${employeeId}`, {
      ...profile(employeeId, 'funcionario'),
      permissions: {
        ...DEFAULT_USER_PERMISSIONS,
        orders: { view: true, create: false, edit: true, delete: false },
      },
    });
    await seed(`orders/${orderId}`, {
      ...order,
      userId: 'owner',
      orderNumber: '#2026-0101',
      assignedTo: employeeId,
      assignedToName: 'Funcionário responsável',
      version: 1,
      quantity: 1,
      price: 100,
      pricingMode: 'unit',
      unitPrice: 100,
      items: [{ name: 'Convite', quantity: 1, unitPrice: 100, price: 100 }],
      tags,
      payment: {
        status: 'partial', method: 'pix', totalAmount: 100,
        paidAmount: 50, remainingAmount: 50,
      },
      publicTrackingHash: 'a'.repeat(64),
      publicTrackingExpiresAt: '2027-10-24T12:00:00.000Z',
      publicTrackingLinkId: trackingLinkId,
    });
    await seed(`orderTrackingLinks/${trackingLinkId}`, {
      orderId,
      orderNumber: '#2026-0101',
      createdByUid: employeeId,
      tokenHash: 'a'.repeat(64),
      tokenCiphertext: 'encrypted-token',
      expiresAt: '2027-10-24T12:00:00.000Z',
      createdAt: '2026-10-24T12:00:00.000Z',
      revokedAt: null,
    });
    await seed(`salesLedger/${orderId}`, {
      id: orderId,
      orderId,
      orderNumber: '#2026-0101',
      // Formato legado sem os dados de propriedade e atribuição do pedido.
      assignedTo: '',
      assignedToName: '',
      customerName: 'Cliente',
      customerPhone: '11999999999',
      productName: 'Convite',
      quantity: 1,
      amount: 100,
      isExchange: false,
      paymentStatus: 'partial',
      paidAmount: 50,
      paymentMethod: 'pix',
      date: '2026-01-01',
      deliveryDate: '2026-12-01',
      status: 'pending',
      isDeletedFromOrders: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    asUser(employeeId);
    await firebaseOrderService.updateOrder(orderId, {
      customerName: 'Cliente',
      customerPhone: '11999999999',
      productName: 'Convite, Envelope',
      quantity: 2,
      price: 150,
      pricingMode: 'items',
      unitPrice: null,
      items: [
        { name: 'Convite', quantity: 1, unitPrice: 100, price: 100 },
        { name: 'Envelope', quantity: 1, unitPrice: 50, price: 50 },
      ],
      tags,
      deliveryDate: '2026-12-01',
      notes: null,
      status: 'pending',
      payment: {
        status: 'partial', method: 'pix', totalAmount: 150,
        paidAmount: 50, remainingAmount: 100,
      },
      isExchange: false,
      exchangeNotes: null,
      exchangeItems: [],
      cardColor: null,
    }, 1);

    const savedOrder = (await getDoc(doc(client.db, 'orders', orderId))).data();
    const savedLedger = (await getDoc(doc(client.db, 'salesLedger', orderId))).data();
    expect(savedOrder?.items).toHaveLength(2);
    expect(savedOrder?.price).toBe(150);
    expect(savedOrder?.publicTrackingLinkId).toBe(trackingLinkId);
    expect(savedLedger).toMatchObject({
      userId: 'owner',
      assignedTo: employeeId,
      assignedToName: 'Funcionário responsável',
      amount: 150,
      quantity: 2,
    });
    await assertPermissionDenied(() => updateDoc(doc(client.db, 'salesLedger', orderId), {
      userId: 'other',
    }));
  });

  it('repara os vínculos ausentes do ledger legado ao atualizar o status do pedido', async () => {
    const employeeId = 'new-employee';
    const orderId = 'assigned-order-with-unlinked-ledger';
    await seed(`orders/${orderId}`, {
      ...order,
      assignedTo: employeeId,
      assignedToName: 'Funcionário responsável',
      version: 1,
    });
    await seed(`salesLedger/${orderId}`, {
      id: orderId,
      orderId,
      orderNumber: '#2026-0102',
      assignedTo: '',
      assignedToName: '',
      amount: 100,
      quantity: 1,
      status: 'pending',
    });

    asUser(employeeId);
    await firebaseOrderService.updateOrderStatus(orderId, 'completed', 1);

    expect((await getDoc(doc(client.db, 'orders', orderId))).data()).toMatchObject({
      status: 'completed',
      version: 2,
    });
    expect((await getDoc(doc(client.db, 'salesLedger', orderId))).data()).toMatchObject({
      userId: 'owner',
      assignedTo: employeeId,
      assignedToName: 'Funcionário responsável',
      status: 'completed',
    });
  });

  it('R1 & R11: updateOrderStatus e updateOrder executam leituras antes de escritas e preservam remainingAmount', async () => {
    asUser('owner');
    const created = await firebaseOrderService.createOrder({
      ...order,
      price: 150,
      status: 'pending',
      payment: { status: 'partial', totalAmount: 150, paidAmount: 50, remainingAmount: 100 },
    });

    // 1. updateOrderStatus com pedido e ledger reais no emulador (sem falhar com read-after-write)
    await firebaseOrderService.updateOrderStatus(created.id, 'in-progress');
    const updatedOrderSnap = await getDoc(doc(client.db, 'orders', created.id));
    expect(updatedOrderSnap.data()?.status).toBe('in-progress');
    const updatedSaleSnap = await getDoc(doc(client.db, 'salesLedger', created.id));
    expect(updatedSaleSnap.data()?.status).toBe('in-progress');

    // 2. updateOrder com patch parcial de notas e método sem passar remainingAmount
    await firebaseOrderService.updateOrder(created.id, {
      payment: {
        method: 'pix',
        notes: 'Pago via PIX',
      } as any,
    });
    const patchedOrderSnap = await getDoc(doc(client.db, 'orders', created.id));
    // remainingAmount não pode ser zerado indevidamente
    expect(patchedOrderSnap.data()?.payment?.remainingAmount).toBe(100);
    expect(patchedOrderSnap.data()?.payment?.method).toBe('pix');
    expect(patchedOrderSnap.data()?.payment?.paidAmount).toBe(50);
  });

  it('R2: proprietário comum (role user) consegue adicionar compra de insumo com checagem de idempotência', async () => {
    asUser('owner');
    // Criar insumo primeiro
    const createdSupply = await firebasePricingService.createSupply({
      name: 'Papel Fotográfico Glossy',
      category: 'papeis',
      unit: 'folha',
      packageQuantity: 50,
      purchasePrice: 35.0,
      unitCost: 0.70,
      currentStock: 10,
      minStock: 5,
      supplier: 'Papelaria Central',
      notes: 'Estoque inicial',
    });

    const supplyId = createdSupply.id;
    expect(supplyId).toBeDefined();

    // Adicionar registro de compra com chave de idempotência (lê purchaseHistory/{id} inexistente)
    const purchase = await firebasePricingService.addPurchaseRecord({
      supplyId,
      supplyName: 'Papel Fotográfico Glossy',
      category: 'papeis',
      unit: 'folha',
      quantity: 50,
      price: 35.0,
      shippingCost: 0,
      totalPrice: 35.0,
      unitCost: 0.70,
      date: '2026-10-01',
      store: 'Papelaria Central',
      notes: 'Lote novo',
      idempotencyKey: 'idemp_purchase_test_123',
    });

    expect(purchase.id).toBe('owner_idemp_purchase_test_123');

    // Verifica que o estoque foi atualizado (10 + 50 = 60)
    const supplies = await firebasePricingService.getSupplies();
    const updatedSupply = supplies.find((s) => s.id === supplyId);
    expect(updatedSupply?.currentStock).toBe(60);
  });

  it('Item 1: usuário autenticado comum e visitante anônimo são bloqueados ao tentar criar catalogOrders diretamente no Firestore', async () => {
    // 1. Visitante anônimo
    const anonDb = env.unauthenticatedContext().firestore();
    await assertPermissionDenied(() => setDoc(doc(anonDb as any, 'catalogOrders/direct-tampered-anon'), {
      orderCode: 'LJ-TAMPERED-1',
      items: [{ productId: 'p', price: 0.01, quantity: 1 }],
      totalItems: 1,
      subtotal: 0.01,
      status: 'received',
    }));

    // 2. Usuário autenticado comum (não admin)
    const userDb = dbFor('owner');
    await assertPermissionDenied(() => setDoc(doc(userDb as any, 'catalogOrders/direct-tampered-auth'), {
      orderCode: 'LJ-TAMPERED-2',
      items: [{ productId: 'p', price: 0.01, quantity: 1 }],
      totalItems: 1,
      subtotal: 0.01,
      status: 'received',
    }));
  });

  it('Item 6: updateProductionStep reconstrói salesLedger ausente quando status é alterado em pedido legado', async () => {
    asUser('owner');
    // Cria pedido sem ledger correspondente no Firestore (simulando dado legado ou inconsistência)
    await seed('orders/legacy-workflow-order', {
      ...order,
      price: 250,
      status: 'pending',
      payment: { status: 'paid', totalAmount: 250, paidAmount: 250 },
    });

    // Executa updateProductionStep
    await firebaseOrderService.updateProductionStep('legacy-workflow-order', 'packaging', true);

    const updatedOrderSnap = await getDoc(doc(client.db, 'orders/legacy-workflow-order'));
    expect(updatedOrderSnap.data()?.status).toBe('in-progress');
    // Verifica incremento de versão
    expect(updatedOrderSnap.data()?.version).toBeGreaterThanOrEqual(2);

    // Verifica se o salesLedger foi reconstruído na mesma transação
    const createdSaleSnap = await getDoc(doc(client.db, 'salesLedger/legacy-workflow-order'));
    expect(createdSaleSnap.exists()).toBe(true);
    expect(createdSaleSnap.data()).toMatchObject({
      orderId: 'legacy-workflow-order',
      amount: 250,
      paidAmount: 250,
      status: 'in-progress',
      userId: 'owner',
    });
  });

  it('Item 7: purchaseHistory com chave fora do escopo do usuário não permite leitura de recurso nulo por terceiros', async () => {
    // other tenta ler chave de idempotência prefixada para o owner que ainda não existe
    const otherDb = dbFor('other');
    await assertPermissionDenied(() => getDoc(doc(otherDb as any, 'purchaseHistory/owner_uncreated_idemp_key')));
    // Mas owner consegue checar a sua própria chave prefixada
    const ownerDb = dbFor('owner');
    await assertSucceeds(getDoc(doc(ownerDb as any, 'purchaseHistory/owner_uncreated_idemp_key')));
  });

  it('Prioridade Alta: salesLedger com ID inexistente não associado a pedido acessível nega leitura', async () => {
    // 1. Probing de ID inexistente aleatório por usuário comum é NEGADO
    const otherDb = dbFor('other');
    await assertPermissionDenied(() => getDoc(doc(otherDb as any, 'salesLedger/random_unassociated_missing_id')));

    // 2. Se o pedido existir e pertencer ao owner, a leitura transacional do salesLedger correspondente (para checagem/criação) é PERMITIDA
    await seed('orders/owner-valid-order', { ...order, userId: 'owner' });
    const ownerDb = dbFor('owner');
    await assertSucceeds(getDoc(doc(ownerDb as any, 'salesLedger/owner-valid-order')));
  });

  it('Permissões da Galeria: exige gallery.edit para atualizar e gallery.delete para excluir', async () => {
    await seed('gallery/item-1', {
      userId: 'owner',
      title: 'Arte Original',
      imageUrl: 'users/owner/gallery/art.webp',
    });
    await seed('userProfiles/editor-staff', {
      role: 'funcionario',
      active: true,
      createdBy: 'owner',
      permissions: {
        ...DEFAULT_USER_PERMISSIONS,
        gallery: { view: true, create: false, edit: true, delete: false },
      },
    });
    await seed('userProfiles/deleter-staff', {
      role: 'funcionario',
      active: true,
      createdBy: 'owner',
      permissions: {
        ...DEFAULT_USER_PERMISSIONS,
        gallery: { view: true, create: false, edit: false, delete: true },
      },
    });

    const editorDb = dbFor('editor-staff');
    const deleterDb = dbFor('deleter-staff');

    // Funcionário com gallery.edit=true e gallery.delete=false pode atualizar, mas não soft-deletar ou excluir
    await assertSucceeds(updateDoc(doc(editorDb as any, 'gallery/item-1'), { title: 'Arte Editada' }));
    await assertPermissionDenied(() => updateDoc(doc(editorDb as any, 'gallery/item-1'), { deletedAt: Timestamp.now() }));
    await assertPermissionDenied(() => deleteDoc(doc(editorDb as any, 'gallery/item-1')));

    // Funcionário com gallery.edit=false e gallery.delete=true não pode atualizar, mas pode soft-deletar e excluir
    await assertPermissionDenied(() => updateDoc(doc(deleterDb as any, 'gallery/item-1'), { title: 'Tentativa Indevida' }));
    await assertSucceeds(updateDoc(doc(deleterDb as any, 'gallery/item-1'), { deletedAt: Timestamp.now() }));
    await assertSucceeds(deleteDoc(doc(deleterDb as any, 'gallery/item-1')));
  });

  it('Permissões de proprietário na Galeria: diferencia edição de metadados e soft-delete conforme gallery.edit e gallery.delete', async () => {
    await seed('gallery/owner-item-1', {
      userId: 'owner-edit-only',
      title: 'Arte Proprietário Edit Only',
    });
    await seed('userProfiles/owner-edit-only', {
      role: 'user',
      active: true,
      permissions: {
        gallery: { view: true, create: true, edit: true, delete: false },
      },
    });

    await seed('gallery/owner-item-2', {
      userId: 'owner-delete-only',
      title: 'Arte Proprietário Delete Only',
    });
    await seed('userProfiles/owner-delete-only', {
      role: 'user',
      active: true,
      permissions: {
        gallery: { view: true, create: true, edit: false, delete: true },
      },
    });

    const editOnlyDb = dbFor('owner-edit-only');
    const deleteOnlyDb = dbFor('owner-delete-only');

    // Proprietário apenas com edit pode atualizar título, mas não soft-deletar
    await assertSucceeds(updateDoc(doc(editOnlyDb as any, 'gallery/owner-item-1'), { title: 'Título Atualizado' }));
    await assertPermissionDenied(() => updateDoc(doc(editOnlyDb as any, 'gallery/owner-item-1'), { deletedAt: Timestamp.now() }));

    // Proprietário apenas com delete não pode atualizar título, mas pode soft-deletar
    await assertPermissionDenied(() => updateDoc(doc(deleteOnlyDb as any, 'gallery/owner-item-2'), { title: 'Título Não Permitido' }));
    await assertSucceeds(updateDoc(doc(deleteOnlyDb as any, 'gallery/owner-item-2'), { deletedAt: Timestamp.now() }));
  });

  it('mantém compatibilidade de edição para perfil proprietário legado sem gallery.edit, mas respeita edit=false explícito', async () => {
    await seed('gallery/legacy-item', { userId: 'legacy-gallery-owner', title: 'Arte Legada' });
    await seed('userProfiles/legacy-gallery-owner', {
      role: 'user', active: true,
      permissions: { gallery: { view: true, create: true, delete: true } },
    });
    await seed('gallery/revoked-edit-item', { userId: 'revoked-gallery-owner', title: 'Arte Protegida' });
    await seed('userProfiles/revoked-gallery-owner', {
      role: 'user', active: true,
      permissions: { gallery: { view: true, create: true, edit: false, delete: true } },
    });

    await assertSucceeds(updateDoc(doc(dbFor('legacy-gallery-owner') as any, 'gallery/legacy-item'), { title: 'Atualizada' }));
    await assertPermissionDenied(() => updateDoc(doc(dbFor('revoked-gallery-owner') as any, 'gallery/revoked-edit-item'), { title: 'Não pode atualizar' }));
  });
});
