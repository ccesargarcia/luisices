#!/usr/bin/env node
/**
 * Read-only audit for legacy exchange orders whose `exchangeItems` lack an explicit `status`
 * ('promised' | 'received'). Never writes to Firestore.
 *
 * Usage:
 *   node scripts/audit-legacy-exchanges.mjs [--limit=N] [--json]
 *
 * Requires FIREBASE_ADMIN_EMAIL and FIREBASE_ADMIN_PASSWORD in .env.local
 * (or FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST for local emulator).
 */

import { deleteApp, initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, connectAuthEmulator, signOut } from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  documentId,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  startAfter,
  terminate,
  where,
} from 'firebase/firestore';
import { config } from 'dotenv';

config({ path: '.env.local', quiet: true });

const SETTLED_MARKER_REGEX = /\[Compensada\]/i;

const firebaseConfig = {
  apiKey: process.env.VITE_FIREBASE_API_KEY,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.VITE_FIREBASE_APP_ID,
};

function getLimit(args) {
  const value = args.find((arg) => arg.startsWith('--limit='))?.slice('--limit='.length);
  if (value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error('Use --limit=N com um inteiro maior que zero.');
  }
  return parsed;
}

function getItemValueCents(item) {
  const qty = Number(item?.quantity);
  const unit = Number(item?.value);
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unit) || unit < 0) return 0;
  return Math.round(qty * unit * 100);
}

function formatBRL(value) {
  return `R$ ${Number(value || 0).toFixed(2).replace('.', ',')}`;
}

export function classifyExchangeOrderForAudit(id, data) {
  const items = Array.isArray(data?.exchangeItems) ? data.exchangeItems : [];
  const legacyItems = items.filter((item) => item?.status !== 'promised' && item?.status !== 'received');
  const promisedItems = items.filter((item) => item?.status === 'promised');
  const receivedItems = items.filter((item) => item?.status === 'received');
  const legacySum = legacyItems.reduce((acc, item) => acc + getItemValueCents(item), 0) / 100;
  const promisedSum = promisedItems.reduce((acc, item) => acc + getItemValueCents(item), 0) / 100;
  const receivedSum = receivedItems.reduce((acc, item) => acc + getItemValueCents(item), 0) / 100;
  const delivered = Number.isFinite(Number(data?.price)) ? Number(data.price) : 0;
  const hasSettledMarker = Boolean(data?.exchangeNotes && SETTLED_MARKER_REGEX.test(String(data.exchangeNotes)));

  return {
    id,
    orderNumber: data?.orderNumber ?? id,
    customerName: data?.customerName ?? '—',
    delivered,
    totalItems: items.length,
    legacyCount: legacyItems.length,
    legacySum,
    promisedCount: promisedItems.length,
    promisedSum,
    receivedCount: receivedItems.length,
    receivedSum,
    hasSettledMarker,
    createdAt: data?.createdAt?.toDate ? data.createdAt.toDate().toISOString() : (data?.createdAt ?? null),
    deliveryDate: data?.deliveryDate ?? null,
    needsReview: legacyItems.length > 0,
  };
}

async function authenticateAdmin(db, auth) {
  const email = process.env.FIREBASE_ADMIN_EMAIL;
  const password = process.env.FIREBASE_ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error('Configure FIREBASE_ADMIN_EMAIL e FIREBASE_ADMIN_PASSWORD em .env.local.');
  }

  const credential = await signInWithEmailAndPassword(auth, email, password);
  const profile = await getDoc(doc(db, 'userProfiles', credential.user.uid));
  if (!profile.exists() || profile.data().role !== 'admin' || profile.data().active === false) {
    throw new Error('A conta autenticada precisa ter um perfil de administrador ativo.');
  }
}

async function scanExchangeOrders(db, maxDocs) {
  const ordersRef = collection(db, 'orders');
  const pageSize = 500;
  let lastDoc = null;
  const results = [];

  while (true) {
    const remaining = maxDocs === null ? pageSize : Math.min(pageSize, maxDocs - results.length);
    if (remaining <= 0) break;

    const constraints = [
      where('isExchange', '==', true),
      orderBy(documentId()),
      limit(remaining),
    ];
    if (lastDoc) constraints.splice(2, 0, startAfter(lastDoc));

    const snap = await getDocs(query(ordersRef, ...constraints));
    if (snap.empty) break;

    for (const d of snap.docs) {
      results.push(classifyExchangeOrderForAudit(d.id, d.data()));
    }

    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < remaining) break;
  }

  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const maxDocs = getLimit(args);
  const jsonOutput = args.includes('--json');

  const app = initializeApp(firebaseConfig);
  const db = getFirestore(app);
  const auth = getAuth(app);

  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    connectFirestoreEmulator(db, host, Number(port));
  }
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  }

  try {
    await authenticateAdmin(db, auth);
    const all = await scanExchangeOrders(db, maxDocs);
    const legacy = all.filter((item) => item.needsReview);

    if (jsonOutput) {
      console.log(JSON.stringify({
        projectId: firebaseConfig.projectId,
        mode: 'read-only',
        totalExchanges: all.length,
        legacyExchangesCount: legacy.length,
        legacyExchanges: legacy,
      }, null, 2));
      return;
    }

    console.log(`Projeto: ${firebaseConfig.projectId} (modo somente leitura)`);
    console.log(`Permutas avaliadas: ${all.length}`);
    console.log(`Permutas com itens legados sem 'status': ${legacy.length}`);

    if (legacy.length === 0) {
      console.log('Nenhum pedido de permuta legado pendente de revisão.');
      return;
    }

    console.log('');
    for (const row of legacy) {
      const marker = row.hasSettledMarker ? ' [Compensada]' : '';
      console.log(
        `- #${row.orderNumber} (${row.id}) | Parceiro: ${row.customerName} | Entregue: ${formatBRL(row.delivered)} | ` +
        `Sem status: ${row.legacyCount} item(ns) (${formatBRL(row.legacySum)}) | ` +
        `Recebidos: ${row.receivedCount} (${formatBRL(row.receivedSum)}) | ` +
        `Data: ${row.deliveryDate || row.createdAt || '—'}${marker}`,
      );
    }
    console.log('');
    console.log('Ação recomendada antes de produção: revisar cada pedido acima e confirmar manualmente os itens já recebidos na tela de Permutas.');
  } finally {
    await signOut(auth).catch(() => {});
    await terminate(db).catch(() => {});
    await deleteApp(app).catch(() => {});
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('Erro na auditoria de permutas legadas:', err?.message || err);
    process.exit(1);
  });
}
