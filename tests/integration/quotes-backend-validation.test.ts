import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

// Etapa R (SPEC-ALT-B §6.1): depois da Alternativa B, a matemática de quotes
// NÃO vive mais nas Rules. Create direto é negado pela condição (`if false`),
// update direto só aceita o conjunto de status, read/delete inalterados.
// A distinção negação-por-condição × estouro CEL é por monotonicidade: o
// caminho permitido (R3/R3b) avalia canUpdateOwnedQuote + o mesmo diff sobre
// o MESMO documento de 20 itens; se houvesse estouro/erro de avaliação no
// documento, R3 falharia junto. R3 verde + R1/R2 vermelhos provam a negação
// pela condição (procedimento de SPEC-RULES §3.4).

let env: RulesTestEnvironment;
const dbFor = (uid = 'owner') => env.authenticatedContext(uid).firestore();

const items = (count: number) => Array.from({ length: count }, (_, i) => ({
  name: `Item ${i + 1}`, quantity: 1, unitPrice: 10,
}));
const quote20 = {
  userId: 'owner', customerName: 'Cliente Teste', customerPhone: '11999999999',
  status: 'draft', items: items(20), discount: null, discountType: null, totalPrice: 200,
};

async function seed(path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(path).set(data);
  });
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Execute via npm run test:integration.');
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review', firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed('userProfiles/owner', {
    role: 'user', active: true,
    permissions: { quotes: { create: true, view: true, edit: true, delete: true } },
  });
  await seed('userProfiles/admin', { role: 'admin', active: true, permissions: {} });
  await seed('userProfiles/employee', {
    role: 'funcionario', active: true, createdBy: 'owner',
    permissions: { quotes: { view: true, edit: true, delete: true } },
  });
  await seed('userProfiles/nodelete', {
    role: 'user', active: true,
    permissions: { quotes: { create: true, view: true, edit: true } },
  });
  await seed('quotes/q20', quote20);
});

describe('Etapa R — Rules de quotes pós Alternativa B', () => {
  it('R1: create direto de quote válido (1 e 20 itens) é negado pela condição', async () => {
    await assertFails(setDoc(doc(dbFor(), 'quotes/direct-1'), { ...quote20, items: items(1), totalPrice: 10 }));
    await assertFails(setDoc(doc(dbFor(), 'quotes/direct-20'), quote20));
  });

  it('R2: update direto tocando campo financeiro ou da whitelist é negado', async () => {
    await assertFails(updateDoc(doc(dbFor(), 'quotes/q20'), { items: items(2) }));
    await assertFails(updateDoc(doc(dbFor(), 'quotes/q20'), { totalPrice: 190 }));
    await assertFails(updateDoc(doc(dbFor(), 'quotes/q20'), { discount: 5, discountType: 'fixed' }));
    await assertFails(updateDoc(doc(dbFor(), 'quotes/q20'), { notes: 'nota qualquer' }));
    await assertFails(updateDoc(doc(dbFor(), 'quotes/q20'), { customerName: 'Outro Nome' }));
  });

  it('R3: update direto de status sobre quote de 20 itens é permitido (barato)', async () => {
    await assertSucceeds(updateDoc(doc(dbFor(), 'quotes/q20'), {
      status: 'sent', sentAt: new Date(), updatedAt: new Date(),
    }));
    await assertSucceeds(updateDoc(doc(dbFor(), 'quotes/q20'), {
      status: 'expired', expiredAt: new Date(), updatedAt: new Date(),
    }));
    await assertSucceeds(updateDoc(doc(dbFor(), 'quotes/q20'), {
      status: 'rejected', rejectedAt: new Date(), updatedAt: new Date(),
    }));
  });

  it('R3b: update do MESMO status com timestamps novos é permitido (sem hasAny)', async () => {
    await seed('quotes/qsent', { ...quote20, status: 'sent' });
    // status não muda de valor: affectedKeys = {sentAt, updatedAt}
    await assertSucceeds(updateDoc(doc(dbFor(), 'quotes/qsent'), {
      status: 'sent', sentAt: new Date(), updatedAt: new Date(),
    }));
  });

  it('R4: leitura inalterada — dono, admin e funcionário do tenant leem; outro tenant não', async () => {
    await assertSucceeds(getDoc(doc(dbFor('owner'), 'quotes/q20')));
    await assertSucceeds(getDoc(doc(dbFor('admin'), 'quotes/q20')));
    await assertSucceeds(getDoc(doc(dbFor('employee'), 'quotes/q20')));
    await assertFails(getDoc(doc(dbFor('nodelete'), 'quotes/q20')));
  });

  it('R4: delete inalterado — com quotes:delete sucede, sem a permissão falha', async () => {
    await assertSucceeds(deleteDoc(doc(dbFor('owner'), 'quotes/q20')));
    await seed('quotes/qnodelete', { ...quote20, userId: 'nodelete' });
    await assertFails(deleteDoc(doc(dbFor('nodelete'), 'quotes/qnodelete')));
  });

  it('R5: legado sem items e sem version — read, status e delete funcionam', async () => {
    await seed('quotes/legacy', { userId: 'owner', customerName: 'Cliente legado', totalPrice: 100, status: 'draft' });
    await assertSucceeds(getDoc(doc(dbFor(), 'quotes/legacy')));
    await assertSucceeds(updateDoc(doc(dbFor(), 'quotes/legacy'), {
      status: 'sent', sentAt: new Date(), updatedAt: new Date(),
    }));
    await assertSucceeds(deleteDoc(doc(dbFor(), 'quotes/legacy')));
  });
});
