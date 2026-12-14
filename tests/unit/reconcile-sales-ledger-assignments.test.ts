import { describe, expect, it, vi } from 'vitest';
import { reconcileSalesLedgerAssignments } from '../../scripts/reconcile-sales-ledger-assignments.mjs';

function makeDb() {
  const ledgerData = new Map<string, Record<string, unknown>>([
    ['sale-mismatch', { id: 'sale-mismatch', orderId: 'sale-mismatch', userId: 'owner', assignedTo: 'wrong-employee', assignedToName: 'Wrong' }],
    ['sale-missing-user', { id: 'sale-missing-user', orderId: 'sale-missing-user', assignedTo: null, assignedToName: null }],
    ['sale-owner-mismatch', { id: 'sale-owner-mismatch', orderId: 'sale-owner-mismatch', userId: 'other-owner', assignedTo: 'employee', assignedToName: 'Employee' }],
    ['sale-orphan', { id: 'sale-orphan', orderId: 'sale-orphan', userId: 'owner', assignedTo: 'employee' }],
  ]);
  const orderData = new Map<string, Record<string, unknown>>([
    ['sale-mismatch', { userId: 'owner', assignedTo: 'employee', assignedToName: 'Employee' }],
    ['sale-missing-user', { userId: 'owner', assignedTo: null, assignedToName: null }],
    ['sale-owner-mismatch', { userId: 'owner', assignedTo: null, assignedToName: null }],
  ]);
  const refs = [...ledgerData.keys()].map((id) => ({ id, path: `salesLedger/${id}` }));
  const writes: Array<{ id: string; fields: Record<string, unknown> }> = [];
  const pageQuery: any = {
    get: async () => ({ empty: false, size: refs.length, docs: refs.map((ref) => ({
      id: ref.id,
      ref,
      data: () => ledgerData.get(ref.id),
    })) }),
  };
  const emptyPageQuery = { limit: vi.fn(() => ({ get: async () => ({ empty: true, size: 0, docs: [] }) })) };
  const query = {
    limit: vi.fn(() => pageQuery),
    startAfter: vi.fn(() => emptyPageQuery),
  };
  const collection = { orderBy: vi.fn(() => query) };
  let beforeTransaction: (() => void) | undefined;
  const db: any = {
    collection: vi.fn(() => collection),
    doc: vi.fn((path: string) => ({ id: path.split('/').at(-1), path })),
    getAll: vi.fn(async (...orderRefs: Array<{ id: string }>) => orderRefs.map((ref) => {
      const data = orderData.get(ref.id);
      return { exists: Boolean(data), data: () => data };
    })),
    runTransaction: vi.fn(async (callback: (transaction: any) => unknown) => {
      beforeTransaction?.();
      beforeTransaction = undefined;
      return callback({
        get: async (ref: { id: string; path: string }) => {
          const source = ref.path.startsWith('salesLedger/') ? ledgerData : orderData;
          const data = source.get(ref.id);
          return { id: ref.id, ref, exists: Boolean(data), data: () => data };
        },
        update: (ref: { id: string }, fields: Record<string, unknown>) => writes.push({ id: ref.id, fields }),
      });
    }),
    setBeforeTransaction: (callback: () => void) => { beforeTransaction = callback; },
  };
  return { db, writes, ledgerData, orderData };
}

describe('reconciliador de atribuições do salesLedger', () => {
  it('faz dry-run e deixa órfãos e divergências de proprietário sem escrita', async () => {
    const { db, writes } = makeDb();
    const counts = await reconcileSalesLedgerAssignments({ db, log: () => undefined });

    expect(counts).toMatchObject({
      ledgerDocuments: 4,
      missingOrder: 1,
      ownerMismatch: 1,
      assignmentMismatch: 1,
      userIdMissing: 1,
      repairable: 2,
      updated: 0,
    });
    expect(writes).toEqual([]);
  });

  it('aplica apenas os espelhos seguros, preenchendo userId ausente do pedido canônico', async () => {
    const { db, writes } = makeDb();
    const counts = await reconcileSalesLedgerAssignments({ db, apply: true, log: () => undefined });

    expect(counts.updated).toBe(2);
    expect(writes).toEqual([
      {
        id: 'sale-mismatch',
        fields: { userId: 'owner', assignedTo: 'employee', assignedToName: 'Employee' },
      },
      {
        id: 'sale-missing-user',
        fields: { userId: 'owner', assignedTo: null, assignedToName: null },
      },
    ]);
  });

  it('releia pedido e ledger na transação e não restaura assignment obsoleto', async () => {
    const { db, writes, orderData, ledgerData } = makeDb();
    db.setBeforeTransaction(() => {
      orderData.set('sale-mismatch', { userId: 'owner', assignedTo: 'new-employee', assignedToName: 'Nova pessoa' });
      ledgerData.set('sale-mismatch', {
        id: 'sale-mismatch', orderId: 'sale-mismatch', userId: 'owner',
        assignedTo: 'new-employee', assignedToName: 'Nova pessoa',
      });
    });

    const counts = await reconcileSalesLedgerAssignments({ db, apply: true, log: () => undefined });

    expect(counts.updated).toBe(1);
    expect(writes).not.toContainEqual(expect.objectContaining({ id: 'sale-mismatch' }));
  });
});
