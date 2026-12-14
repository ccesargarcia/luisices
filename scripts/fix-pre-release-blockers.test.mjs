import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFixArgs, findFixableOrders, applyFixes } from './fix-pre-release-blockers.mjs';

test('parseFixArgs exige confirmação explícita para --apply', () => {
  assert.deepEqual(parseFixArgs(['--project=demo']), {
    project: 'demo',
    confirmApply: null,
    apply: false,
  });
  assert.throws(() => parseFixArgs(['--project=demo', '--apply']));
  assert.throws(() =>
    parseFixArgs(['--project=demo', '--apply', '--confirm-apply=outro']),
  );
  assert.equal(
    parseFixArgs(['--project=demo', '--apply', '--confirm-apply=demo']).apply,
    true,
  );
});

function fakeDb(orders, ledger, profiles = { owner1: { role: 'user', active: true } }) {
  const store = { orders: { ...orders }, salesLedger: { ...ledger }, userProfiles: { ...profiles } };
  const docRef = (collection, id) => ({
    get: async () => ({
      exists: id in store[collection],
      data: () => store[collection][id],
    }),
  });
  return {
    store,
    collection(name) {
      return {
        get: async () => ({
          docs: Object.entries(store[name]).map(([id, data]) => ({
            id,
            data: () => data,
          })),
        }),
        doc: (id) => docRef(name, id),
      };
    },
    runTransaction: async (fn) =>
      fn({
        get: async (ref) => ref.get(),
        update: (ref, fields) => {
          // ref é orders/{id}; o fake guarda o id no fechamento via docRef.
          ref.__apply?.(fields);
        },
      }),
  };
}

test('findFixableOrders só aceita dono vindo do ledger', async () => {
  const db = fakeDb(
    {
      ok: { userId: 'owner1' },
      orphan: {},
      hopeless: {},
    },
    {
      ok: { userId: 'owner1' },
      orphan: { userId: 'owner1' },
      hopeless: {},
    },
  );
  const { fixable, skipped } = await findFixableOrders(db);
  assert.deepEqual(fixable, [{ orderId: 'orphan', userId: 'owner1' }]);
  assert.deepEqual(skipped, ['hopeless']);
});

test('applyFixes grava só em pedido ainda sem userId', async () => {
  const orders = { orphan: {}, already: { userId: 'owner2' } };
  const db = {
    collection: (name) => ({
      doc: (id) => ({
        id,
        get: async () => ({ exists: id in orders, data: () => orders[id] }),
      }),
    }),
    runTransaction: async (fn) =>
      fn({
        get: (ref) => ref.get(),
        update: (ref, fields) => Object.assign(orders[ref.id], fields),
      }),
  };
  const applied = await applyFixes(db, [
    { orderId: 'orphan', userId: 'owner1' },
    { orderId: 'already', userId: 'owner1' },
  ]);
  assert.deepEqual(applied, ['orphan']);
  assert.equal(orders.orphan.userId, 'owner1');
  assert.equal(orders.already.userId, 'owner2');
});

test('findFixableOrders rejeita dono sintético e perfil inexistente', async () => {
  const db = fakeDb(
    { synthetic: {}, ghost: {}, employee: {} },
    {
      synthetic: { userId: 'admin' },
      ghost: { userId: 'ninguem' },
      employee: { userId: 'emp1' },
    },
    { emp1: { role: 'funcionario', active: true } },
  );
  const { fixable, skipped, skippedDetail } = await findFixableOrders(db);
  assert.deepEqual(fixable, []);
  assert.deepEqual(skipped, ['synthetic', 'ghost', 'employee']);
  assert.deepEqual(skippedDetail, [
    { orderId: 'synthetic', reason: 'ledger-userId-sintetico' },
    { orderId: 'ghost', reason: 'perfil-do-dono-inexistente' },
    { orderId: 'employee', reason: 'perfil-do-dono-inativo-ou-funcionario' },
  ]);
});
