#!/usr/bin/env node
/**
 * Correção pontual dos bloqueadores da auditoria pré-release.
 *
 * Escopo único e estreito: pedidos sem `userId` cujo `salesLedger`
 * correspondente tem um `userId` que é um perfil real e ativo em
 * `userProfiles` (não funcionário). Nesse caso, grava `orders/{id}.userId`
 * com o valor do ledger, em transação, só se o campo continuar ausente.
 * O placeholder sintético `'admin'` (fallback de
 * `scripts/sync-sales-ledger.mjs` quando o pedido não tinha dono) nunca é
 * aceito: ele não prova quem é o dono.
 *
 * - Sem `--apply`: dry-run, só lista os IDs que seriam corrigidos.
 * - Com `--apply`: exige `--confirm-apply=<projeto>` igual a `--project`.
 * - Não toca em `assignedTo`, ledger, anexos nem em nenhum outro campo.
 * - Saída: somente IDs e contagens, sem dados de clientes.
 */

// Valores que scripts de sincronização gravam no lugar de um dono real.
export const SYNTHETIC_OWNER_IDS = new Set(['admin']);

export function parseFixArgs(argv) {
  const args = { project: null, confirmApply: null, apply: false };
  for (const arg of argv) {
    if (arg.startsWith('--project=')) args.project = arg.slice('--project='.length);
    else if (arg.startsWith('--confirm-apply=')) {
      args.confirmApply = arg.slice('--confirm-apply='.length);
    } else if (arg === '--apply') args.apply = true;
    else throw new Error(`Argumento desconhecido: ${arg}`);
  }
  if (!args.project) throw new Error('Informe --project=<projeto>.');
  if (args.apply && args.confirmApply !== args.project) {
    throw new Error(
      `--apply exige --confirm-apply=${args.project} (confirmação explícita do projeto).`,
    );
  }
  return args;
}

export async function findFixableOrders(db) {
  const fixable = [];
  const skipped = [];
  const skippedDetail = [];
  const skip = (orderId, reason) => {
    skipped.push(orderId);
    skippedDetail.push({ orderId, reason });
  };
  const ordersSnap = await db.collection('orders').get();
  for (const doc of ordersSnap.docs) {
    const data = doc.data();
    if (typeof data.userId === 'string' && data.userId) continue;
    const ledgerSnap = await db.collection('salesLedger').doc(doc.id).get();
    const ledgerUserId = ledgerSnap.exists ? ledgerSnap.data()?.userId : null;
    if (typeof ledgerUserId !== 'string' || !ledgerUserId) {
      skip(doc.id, 'ledger-sem-userId');
      continue;
    }
    if (SYNTHETIC_OWNER_IDS.has(ledgerUserId)) {
      // Placeholder de sincronização, não um dono recuperável.
      skip(doc.id, 'ledger-userId-sintetico');
      continue;
    }
    const profileSnap = await db.collection('userProfiles').doc(ledgerUserId).get();
    if (!profileSnap.exists) {
      skip(doc.id, 'perfil-do-dono-inexistente');
      continue;
    }
    const profile = profileSnap.data() || {};
    if (profile.active === false || profile.role === 'funcionario') {
      skip(doc.id, 'perfil-do-dono-inativo-ou-funcionario');
      continue;
    }
    fixable.push({ orderId: doc.id, userId: ledgerUserId });
  }
  return { fixable, skipped, skippedDetail };
}

export async function applyFixes(db, fixable) {
  const applied = [];
  for (const { orderId, userId } of fixable) {
    const ref = db.collection('orders').doc(orderId);
    const didApply = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const current = snap.data()?.userId;
      if (typeof current === 'string' && current) return false; // já corrigido
      tx.update(ref, { userId });
      return true;
    });
    if (didApply) applied.push(orderId);
  }
  return applied;
}

async function main() {
  const args = parseFixArgs(process.argv.slice(2));
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp(
    { credential: applicationDefault(), projectId: args.project },
    `pre-release-fix-${args.project}`,
  );
  try {
    const db = getFirestore(app);
    const { fixable, skipped, skippedDetail } = await findFixableOrders(db);
    const report = {
      projectId: args.project,
      mode: args.apply ? 'apply' : 'dry-run',
      fixableOrderIds: fixable.map((f) => f.orderId),
      skippedOrderIds: skipped,
      skippedDetail,
      appliedOrderIds: [],
    };
    if (args.apply) {
      report.appliedOrderIds = await applyFixes(db, fixable);
    }
    console.log(JSON.stringify(report, null, 2));
    // Bloqueador restante (sem fonte segura do dono) = exit 2.
    process.exitCode = skipped.length > 0 ? 2 : 0;
  } finally {
    await app.delete();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
