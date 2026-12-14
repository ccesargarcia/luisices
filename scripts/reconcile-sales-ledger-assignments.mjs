#!/usr/bin/env node
/**
 * Audita ou reconcilia salesLedger.assignedTo com orders/{id}.assignedTo.
 * A execução padrão é somente leitura. Aplicar exige projeto explícito e confirmação.
 */
import { initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

function readArg(name) {
  const prefix = `--${name}=`;
  const args = process.argv.slice(2);
  const inline = args.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function hasFlag(name) {
  return process.argv.slice(2).includes(`--${name}`);
}

function normalizedAssignment(order) {
  const assignedTo = typeof order.assignedTo === 'string' && order.assignedTo.trim()
    ? order.assignedTo.trim()
    : null;
  const assignedToName = assignedTo && typeof order.assignedToName === 'string' && order.assignedToName.trim()
    ? order.assignedToName.trim()
    : null;
  return { assignedTo, assignedToName };
}

function differs(a, b) {
  return (a ?? null) !== (b ?? null);
}

export async function reconcileSalesLedgerAssignments({ db, apply = false, pageSize = 250, log = console.log }) {
  const counts = {
    ledgerDocuments: 0,
    missingOrder: 0,
    invalidOrderOwner: 0,
    ownerMismatch: 0,
    identityMismatch: 0,
    assignmentMismatch: 0,
    userIdMissing: 0,
    repairable: 0,
    updated: 0,
  };
  let cursor;

  do {
    let query = db.collection('salesLedger').orderBy(FieldPath.documentId());
    if (cursor) query = query.startAfter(cursor);
    const page = await query.limit(pageSize).get();
    if (page.empty) break;

    const orderRefs = page.docs.map((sale) => db.doc(`orders/${sale.id}`));
    counts.ledgerDocuments += page.size;
    const pageCounts = apply
      ? await db.runTransaction(async (transaction) => {
        // Re-read both sides in one transaction. If assignment changes after these
        // reads, Firestore retries instead of writing a stale employee mirror.
        const sales = await Promise.all(page.docs.map((sale) => transaction.get(sale.ref)));
        const orders = await Promise.all(orderRefs.map((ref) => transaction.get(ref)));
        const delta = {
          missingOrder: 0, invalidOrderOwner: 0, ownerMismatch: 0, identityMismatch: 0,
          assignmentMismatch: 0, userIdMissing: 0, repairable: 0, updated: 0,
        };

        for (let index = 0; index < sales.length; index += 1) {
          const saleSnap = sales[index];
          const orderSnap = orders[index];
          if (!saleSnap.exists) continue;
          if (!orderSnap.exists) {
            delta.missingOrder += 1;
            continue;
          }

          const sale = saleSnap.data() || {};
          const order = orderSnap.data() || {};
          if (typeof order.userId !== 'string' || !order.userId) {
            delta.invalidOrderOwner += 1;
            continue;
          }
          if (typeof sale.userId === 'string' && sale.userId && sale.userId !== order.userId) {
            delta.ownerMismatch += 1;
            continue;
          }
          if ((sale.id != null && sale.id !== saleSnap.id)
            || (sale.orderId != null && sale.orderId !== saleSnap.id)) {
            delta.identityMismatch += 1;
            continue;
          }

          const canonical = normalizedAssignment(order);
          const assignmentDiffers = differs(sale.assignedTo, canonical.assignedTo)
            || differs(sale.assignedToName, canonical.assignedToName);
          const userIdMissing = typeof sale.userId !== 'string' || !sale.userId;
          if (assignmentDiffers) delta.assignmentMismatch += 1;
          if (userIdMissing) delta.userIdMissing += 1;
          if (!assignmentDiffers && !userIdMissing) continue;

          delta.repairable += 1;
          transaction.update(saleSnap.ref, {
            userId: order.userId,
            assignedTo: canonical.assignedTo,
            assignedToName: canonical.assignedToName,
          });
          delta.updated += 1;
        }
        return delta;
      })
      : await auditSnapshotPage(db, page.docs, orderRefs);

    for (const key of Object.keys(pageCounts)) counts[key] += pageCounts[key];
    cursor = page.docs[page.docs.length - 1].id;
    log(JSON.stringify({ pageThrough: cursor, pageSize: page.size, repairs: pageCounts.repairable }));
  } while (true);

  return counts;
}

async function auditSnapshotPage(db, saleDocs, orderRefs) {
  const sales = saleDocs;
  const orders = await db.getAll(...orderRefs);
  const delta = {
    missingOrder: 0, invalidOrderOwner: 0, ownerMismatch: 0, identityMismatch: 0,
    assignmentMismatch: 0, userIdMissing: 0, repairable: 0, updated: 0,
  };

  for (let index = 0; index < sales.length; index += 1) {
    const saleSnap = sales[index];
    const orderSnap = orders[index];
    if (!orderSnap.exists) {
      delta.missingOrder += 1;
      continue;
    }

    const sale = saleSnap.data() || {};
    const order = orderSnap.data() || {};
    if (typeof order.userId !== 'string' || !order.userId) {
      delta.invalidOrderOwner += 1;
      continue;
    }
    if (typeof sale.userId === 'string' && sale.userId && sale.userId !== order.userId) {
      delta.ownerMismatch += 1;
      continue;
    }
    if ((sale.id != null && sale.id !== saleSnap.id)
      || (sale.orderId != null && sale.orderId !== saleSnap.id)) {
      delta.identityMismatch += 1;
      continue;
    }

    const canonical = normalizedAssignment(order);
    const assignmentDiffers = differs(sale.assignedTo, canonical.assignedTo)
      || differs(sale.assignedToName, canonical.assignedToName);
    const userIdMissing = typeof sale.userId !== 'string' || !sale.userId;
    if (assignmentDiffers) delta.assignmentMismatch += 1;
    if (userIdMissing) delta.userIdMissing += 1;
    if (assignmentDiffers || userIdMissing) delta.repairable += 1;
  }
  return delta;
}

async function main() {
  const projectId = readArg('project');
  const apply = hasFlag('apply');
  if (!projectId) throw new Error('Informe explicitamente --project <project-id>.');
  if (apply && readArg('confirm-project') !== projectId) {
    throw new Error('Para aplicar, informe também --confirm-project com o mesmo project-id.');
  }
  if (apply && /(^|[-_])(prod|production)([-_]|$)/i.test(projectId)) {
    throw new Error('Este reconciliador bloqueia projetos com identificador de produção.');
  }

  const app = initializeApp({ projectId }, `ledger-assignment-reconcile-${projectId}`);
  const db = getFirestore(app);
  const counts = await reconcileSalesLedgerAssignments({ db, apply });
  console.log(JSON.stringify({ projectId, mode: apply ? 'apply' : 'dry-run', ...counts }, null, 2));
  await app.delete();
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/'))) {
  main().catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}
