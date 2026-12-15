// Testes da auditoria read-only de pré-release.
// Rodar com: node --test scripts/audit-pre-release-prod.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseArgs,
  parseAttachmentReference,
  tenantLinkOf,
  runAudit,
} from './audit-pre-release-prod.mjs';

test('parseArgs exige projeto explícito e confirmação, e recusa --apply', () => {
  assert.throws(() => parseArgs([]), /--project/);
  assert.throws(() => parseArgs(['--project=papelaria-dashboard']), /confirm-read-only/);
  assert.throws(
    () => parseArgs(['--project=x', '--confirm-read-only=x', '--apply']),
    /somente leitura/,
  );
  const args = parseArgs(['--project=x', '--confirm-read-only=x']);
  assert.equal(args.project, 'x');
});

test('parseAttachmentReference reconhece CDN, Firebase Storage e caminho puro', () => {
  assert.deepEqual(
    parseAttachmentReference('https://cdn.luisices.com.br/users/owner1/orders/order1/foto.webp?token=abc'),
    { status: 'order-attachment', pathUserId: 'owner1', pathOrderId: 'order1' },
  );
  assert.deepEqual(
    parseAttachmentReference(
      'https://firebasestorage.googleapis.com/v0/b/papelaria-dashboard.appspot.com/o/users%2Fowner1%2Forders%2Forder1%2Ffoto.webp?alt=media&token=abc',
    ),
    { status: 'order-attachment', pathUserId: 'owner1', pathOrderId: 'order1' },
  );
  assert.equal(
    parseAttachmentReference('users/owner1/orders/email_draft/rascunho.pdf').status,
    'email_draft',
  );
  assert.equal(parseAttachmentReference('https://example.com/foto.webp').status, 'unrelated');
  assert.equal(parseAttachmentReference('').status, 'empty');
});

test('tenantLinkOf espelha a precedência das Rules', () => {
  assert.equal(tenantLinkOf({ createdBy: 'a', invitedBy: 'b' }), 'a');
  assert.equal(tenantLinkOf({ invitedBy: 'b' }), 'b');
  assert.equal(tenantLinkOf({ createdBy: '', invitedBy: 'b' }), null);
  assert.equal(tenantLinkOf({}), null);
});

// Fake mínimo do Firestore: apenas leitura, como o script usa.
function fakeDb(collections, subcollections = {}) {
  const makeRef = (path) => ({
    id: path.split('/').pop(),
    listCollections: async () =>
      (subcollections[path] || []).map((sub) => ({
        id: sub.id,
        // listDocuments inclui documentos intermediários inexistentes.
        listDocuments: async () =>
          sub.docs.map((doc) => makeRef(`${path}/${sub.id}/${doc.id}`)),
        get: async () => ({
          docs: sub.docs.map((doc) => ({
            id: doc.id,
            data: () => doc.data || {},
            ref: makeRef(`${path}/${sub.id}/${doc.id}`),
          })),
        }),
      })),
  });
  return {
    collection(name) {
      const docs = Object.entries(collections[name] || {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, data]) => ({ id, data: () => data, ref: makeRef(`${name}/${id}`) }));
      const query = (startAfterId, filters = []) => ({
        orderBy: () => query(startAfterId, filters),
        limit: () => query(startAfterId, filters),
        where: (field, op, value) => query(startAfterId, [...filters, { field, op, value }]),
        startAfter: (cursor) => query(cursor.id, filters),
        get: async () => {
          const page = docs.filter(
            (d) =>
              (!startAfterId || d.id > startAfterId) &&
              filters.every(({ field, op, value }) => op !== '==' || d.data()[field] === value),
          );
          return { empty: page.length === 0, size: page.length, docs: page };
        },
      });
      const base = query(null);
      return {
        ...base,
        // listDocuments inclui pais inexistentes com subcoleções (users/{uid}).
        listDocuments: async () => {
          const ids = new Set(docs.map((d) => d.id));
          for (const path of Object.keys(subcollections)) {
            const parts = path.split('/');
            if (parts[0] === name && parts.length === 2) ids.add(parts[1]);
          }
          return [...ids].sort().map((id) => makeRef(`${name}/${id}`));
        },
      };
    },
  };
}

test('runAudit aprova base coerente e reprova divergências plantadas', async () => {
  const clean = fakeDb(
    {
      userProfiles: {
        owner1: { role: 'user', active: true },
        emp1: { role: 'funcionario', active: true, createdBy: 'owner1' },
      },
      orders: {
        order1: {
          userId: 'owner1',
          assignedTo: 'emp1',
          attachments: [{ url: 'https://cdn.luisices.com.br/users/owner1/orders/order1/f.webp' }],
        },
      },
      salesLedger: {
        order1: { userId: 'owner1', assignedTo: 'emp1', paidAmount: 10, amount: 10 },
      },
      gallery: {},
      pricingSettings: { owner1: { userId: 'owner1' } },
      users: { owner1: {} },
      catalogOrders: {
        cat1: { status: 'converted', convertedOrderId: 'order1' },
        cat2: { status: 'received' },
      },
    },
    {
      'users/owner1': [
        { id: 'settings', docs: [{ id: 'profile' }] },
        { id: 'metadata', docs: [{ id: 'quoteCounters' }, { id: 'counters' }] },
      ],
    },
  );
  const okReport = await runAudit(clean, 'demo');
  assert.equal(okReport.blockers, 0, JSON.stringify(okReport, null, 2));
  assert.equal(okReport.verdict, 'SEM BLOQUEADORES');

  const dirty = fakeDb({
    userProfiles: {
      owner1: { role: 'user', active: true },
      emp1: { role: 'funcionario', active: true }, // sem vínculo
    },
    orders: {
      order1: {
        userId: 'owner1',
        assignedTo: 'emp1',
        attachments: [{ url: 'https://cdn.luisices.com.br/users/emp1/orders/order1/f.webp' }],
      },
      // Sem userId; dono recuperável pelo ledger e pelo prefixo do anexo.
      order2: {
        assignedTo: 'owner1',
        attachments: [{ url: 'https://cdn.luisices.com.br/users/owner1/orders/order2/f.webp' }],
      },
      // Autoatribuição do dono: não é bloqueador.
      order3: { userId: 'owner1', assignedTo: 'owner1' },
    },
    salesLedger: {
      order1: { userId: 'owner1', assignedTo: null, paidAmount: 0, amount: 10 },
      order2: { userId: 'owner1', assignedTo: 'owner1', paidAmount: 0, amount: 7 },
      order3: { userId: 'owner1', assignedTo: 'owner1', paidAmount: 0, amount: 3 },
      ghost: { userId: 'owner1', paidAmount: 0, amount: 5 },
    },
    gallery: {},
    pricingSettings: { emp1: { userId: 'emp1' } },
    users: { owner1: {} },
    catalogOrders: { cat1: { status: 'converted' } },
  }, {
    'users/owner1': [{ id: 'settings', docs: [{ id: 'profile' }, { id: 'segredo' }] }],
    // Pai users/ghost não existe como documento; só tem subcoleção.
    'users/ghost': [{ id: 'metadata', docs: [{ id: 'quoteCounters' }, { id: 'outro' }] }],
  });
  const badReport = await runAudit(dirty, 'demo');
  assert.ok(badReport.blockers >= 6, JSON.stringify(badReport, null, 2));
  assert.equal(badReport.profiles.employeesMissingTenantLink.count, 1);
  assert.equal(badReport.attachments.legacyPrefixMismatch.count, 1);
  assert.equal(badReport.salesLedger.assignmentMismatch.count, 1);
  assert.equal(badReport.salesLedger.missingOrder.count, 1);
  assert.equal(badReport.pricingSettings.ownerIsEmployee.count, 1);
  assert.equal(badReport.userPaths.unexpectedPaths.count, 2);
  assert.equal(badReport.userPaths.usersScanned, 2);
  assert.equal(badReport.catalogOrders.convertedWithoutOrderId.count, 1);
  assert.deepEqual(badReport.orders.missingUserIdDetail, [
    {
      orderId: 'order2',
      assignedToPresent: true,
      attachmentOwnerCount: 1,
      ledgerExists: true,
      ledgerHasUserId: true,
      ledgerUserIdIsSynthetic: false,
      ledgerOwnerProfileExists: true,
      ledgerOwnerRole: 'user',
      ledgerUserIdMatchesAttachmentOwner: true,
    },
  ]);
  assert.deepEqual(badReport.orders.assignedToNotActiveEmployeeDetail, [
    { orderId: 'order2', assigneeRole: 'user', assigneeActive: true, assigneeIsOwner: false },
  ]);
});

test('runAudit tolera attachments malformado e sinaliza dono sintético do ledger', async () => {
  const db = fakeDb({
    userProfiles: { owner1: { role: 'user', active: true } },
    orders: {
      // attachments não-array não pode derrubar a auditoria inteira.
      orphan: { attachments: { url: 'x' } },
    },
    salesLedger: {
      // 'admin' é o placeholder de sync-sales-ledger.mjs, não um dono real.
      orphan: { userId: 'admin', paidAmount: 0, amount: 1 },
    },
    gallery: {},
    pricingSettings: {},
    users: {},
    catalogOrders: {},
  });
  const report = await runAudit(db, 'demo');
  assert.equal(report.orders.missingUserId.count, 1);
  assert.deepEqual(report.orders.missingUserIdDetail, [
    {
      orderId: 'orphan',
      assignedToPresent: false,
      attachmentOwnerCount: 0,
      ledgerExists: true,
      ledgerHasUserId: true,
      ledgerUserIdIsSynthetic: true,
      ledgerOwnerProfileExists: false,
      ledgerOwnerRole: null,
      ledgerUserIdMatchesAttachmentOwner: false,
    },
  ]);
});
