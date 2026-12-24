import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
import { initializeApp, deleteApp, initializeRestEmulator } from './helpers/backend-admin';
import { handleCreateQuote, handleUpdateQuote } from '../../functions/orders/index.js';

// Etapa F (SPEC-ALT-B §6.2): integração das callables createQuote/updateQuote.
// F10 (revivência de rejected) NÃO entra nesta rodada: é orquestração do
// serviço/frontend — pendente da etapa de frontend, não falha desta etapa.

let adminApp: App;
let adminDb: Firestore;

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Execute via emulador local do Firestore (npm run test:integration).');
  }
  adminApp = initializeApp({ projectId: 'demo-luisices-review' }, `quote-functions-${Date.now()}`);
  adminDb = initializeRestEmulator(adminApp);
});
afterAll(async () => { if (adminApp) await deleteApp(adminApp); });

let seq = 0;
const uniq = (label: string) => `${label}-${Date.now()}-${seq += 1}`;

async function makeOwner(label = 'owner') {
  const uid = uniq(label);
  await adminDb.doc(`userProfiles/${uid}`).set({
    role: 'user', active: true,
    permissions: { quotes: { create: true, view: true, edit: true, delete: true } },
  });
  return uid;
}
const req = (uid: string | null, data: any, authTime = 100) => (uid
  ? { auth: { uid, token: { auth_time: authTime } }, data }
  : { data });
const makeItems = (count: number, unitPrice = 10) => Array.from({ length: count }, (_, i) => ({
  name: `Item ${i + 1}`, quantity: 1, unitPrice,
}));
const quoteDataFor = (userId: string, items: any[], extra: Record<string, any> = {}) => ({
  userId, customerName: 'Cliente Teste', customerPhone: '11999999999',
  items, status: 'draft', ...extra,
});

describe('Etapa F — callables createQuote/updateQuote', () => {
  it.each([1, 10, 11, 19, 20])('F1: create válido com %i itens grava documento completo', async (count) => {
    const uid = await makeOwner();
    const result: any = await handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(count)) }), adminDb);
    expect(result.success).toBe(true);
    expect(result.quote.quoteNumber).toBe('ORC-0001');
    expect(result.quote.version).toBe(1);
    expect(result.quote.items).toHaveLength(count);
    expect(result.quote.totalPrice).toBe(count * 10);
    const persisted = (await adminDb.doc(`quotes/${result.quoteId}`).get()).data();
    // createdAt/updatedAt: documento guarda Timestamp, resposta traz ISO —
    // a igualdade integral compara o restante e as datas pelo instante.
    const { createdAt: persistedCreatedAt, updatedAt: persistedUpdatedAt, ...persistedRest } = persisted!;
    const { createdAt: resultCreatedAt, updatedAt: resultUpdatedAt, ...resultRest } = result.quote;
    expect(persistedRest).toEqual(resultRest);
    expect(persistedCreatedAt?.toDate?.().toISOString()).toBe(resultCreatedAt);
    expect(persistedUpdatedAt?.toDate?.().toISOString()).toBe(resultUpdatedAt);
    expect((await adminDb.doc(`users/${uid}/metadata/quoteCounters`).get()).data()?.quoteCount).toBe(1);
  });

  it('F1b: datas persistem como Timestamp (ordenação por createdAt) e a resposta segue em ISO', async () => {
    const uid = await makeOwner();
    // Legado no formato antigo (frontend): createdAt como Timestamp antigo.
    const legacyRef = adminDb.collection('quotes').doc();
    await legacyRef.set({ userId: uid, createdAt: new Date('2020-01-01T00:00:00.000Z') });

    const result: any = await handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(3)) }), adminDb);
    // Resposta da callable mantém o contrato do frontend: strings ISO.
    expect(typeof result.quote.createdAt).toBe('string');
    expect(result.quote.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(typeof result.quote.updatedAt).toBe('string');
    // Documento gravado: Timestamp do Firestore, no mesmo instante da resposta.
    const persisted = (await adminDb.doc(`quotes/${result.quoteId}`).get()).data();
    expect(typeof persisted?.createdAt?.toDate).toBe('function');
    expect(persisted?.createdAt?.toDate?.().toISOString()).toBe(result.quote.createdAt);
    expect(typeof persisted?.updatedAt?.toDate).toBe('function');
    expect(persisted?.updatedAt?.toDate?.().toISOString()).toBe(result.quote.updatedAt);
    // Regressão do achado: orderBy('createdAt','desc') ordena pelo instante,
    // não pelo tipo — o orçamento novo (mais recente) vem antes do legado.
    const ordered = await adminDb.collection('quotes')
      .where('userId', '==', uid).orderBy('createdAt', 'desc').get();
    expect(ordered.docs.map((d) => d.id)).toEqual([result.quoteId, legacyRef.id]);

    // updateQuote também persiste updatedAt como Timestamp.
    const updated: any = await handleUpdateQuote(req(uid, {
      quoteId: result.quoteId, expectedVersion: 1, updates: { notes: 'ajuste de regressão' },
    }), adminDb);
    expect(updated.version).toBe(2);
    const afterUpdate = (await adminDb.doc(`quotes/${result.quoteId}`).get()).data();
    expect(typeof afterUpdate?.updatedAt?.toDate).toBe('function');
    expect(afterUpdate!.updatedAt.toDate().getTime())
      .toBeGreaterThanOrEqual(persisted!.createdAt.toDate().getTime());
  });

  it.each([11, 20])('F1: update financeiro válido em quote de %i itens sobe version', async (count) => {
    const uid = await makeOwner();
    const created: any = await handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(count)) }), adminDb);
    const updated: any = await handleUpdateQuote(req(uid, {
      quoteId: created.quoteId, expectedVersion: 1,
      updates: { items: makeItems(count, 20) },
    }), adminDb);
    expect(updated).toEqual({ success: true, quoteId: created.quoteId, version: 2 });
    const doc = (await adminDb.doc(`quotes/${created.quoteId}`).get()).data();
    expect(doc?.totalPrice).toBe(count * 20);
    expect(doc?.version).toBe(2);
  });

  it('F2: create e update com 21 itens são rejeitados', async () => {
    const uid = await makeOwner();
    await expect(handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(21)) }), adminDb))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    const created: any = await handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(2)) }), adminDb);
    await expect(handleUpdateQuote(req(uid, {
      quoteId: created.quoteId, expectedVersion: 1, updates: { items: makeItems(21) },
    }), adminDb)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  const defects: Array<[string, (item: any) => any]> = [
    ['nome em branco', (i) => ({ ...i, name: '   ' })],
    ['nome com 301 chars', (i) => ({ ...i, name: 'A'.repeat(301) })],
    ['quantity 0', (i) => ({ ...i, quantity: 0 })],
    ['quantity 1.5', (i) => ({ ...i, quantity: 1.5 })],
    ['unitPrice com fração de centavo', (i) => ({ ...i, unitPrice: 10.001 })],
  ];
  it.each([0, 10, 19])('F3: item inválido na posição %i de 20 é rejeitado (todos os defeitos)', async (pos) => {
    const uid = await makeOwner();
    for (const [, apply] of defects) {
      const items = makeItems(20);
      items[pos] = apply(items[pos]);
      await expect(handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, items) }), adminDb))
        .rejects.toMatchObject({ code: 'invalid-argument' });
    }
  });

  it('F4: desconto nos limites', async () => {
    const uid = await makeOwner();
    const base = (extra: Record<string, any>) => quoteDataFor(uid, makeItems(2, 50), extra); // subtotal 100
    const okPercent0: any = await handleCreateQuote(req(uid, { quoteData: base({ discount: 0, discountType: 'percent' }) }), adminDb);
    expect(okPercent0.quote.totalPrice).toBe(100);
    const okPercent100: any = await handleCreateQuote(req(uid, { quoteData: base({ discount: 100, discountType: 'percent' }) }), adminDb);
    expect(okPercent100.quote.totalPrice).toBe(0);
    await expect(handleCreateQuote(req(uid, { quoteData: base({ discount: 100.01, discountType: 'percent' }) }), adminDb))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    const okFixedFull: any = await handleCreateQuote(req(uid, { quoteData: base({ discount: 100, discountType: 'fixed' }) }), adminDb);
    expect(okFixedFull.quote.totalPrice).toBe(0);
    await expect(handleCreateQuote(req(uid, { quoteData: base({ discount: 100.01, discountType: 'fixed' }) }), adminDb))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(handleCreateQuote(req(uid, { quoteData: base({ discount: 0.001, discountType: 'fixed' }) }), adminDb))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(handleCreateQuote(req(uid, { quoteData: base({ totalPrice: 99.99 }) }), adminDb))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    const omitted: any = await handleCreateQuote(req(uid, { quoteData: base({}) }), adminDb);
    expect(omitted.quote.totalPrice).toBe(100);
  });

  it('F5: update valida o documento RESULTANTE, não só o diff', async () => {
    const uid = await makeOwner();
    const qid = uniq('seeded-invalid');
    await adminDb.doc(`quotes/${qid}`).set({
      userId: uid, customerName: 'Legado', status: 'draft', version: 1,
      items: [{ name: 'Quebrado', quantity: 0, unitPrice: 10 }], totalPrice: 0,
    });
    await expect(handleUpdateQuote(req(uid, {
      quoteId: qid, expectedVersion: 1, updates: { discount: 5, discountType: 'fixed' },
    }), adminDb)).rejects.toMatchObject({ code: 'invalid-argument' });
    const ok: any = await handleUpdateQuote(req(uid, {
      quoteId: qid, expectedVersion: 1, updates: { notes: 'só nota' },
    }), adminDb);
    expect(ok.version).toBe(2);
  });

  it('F6: concorrência por expectedVersion e legado sem version (=1)', async () => {
    const uid = await makeOwner();
    const created: any = await handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(1)) }), adminDb);
    await handleUpdateQuote(req(uid, { quoteId: created.quoteId, expectedVersion: 1, updates: { notes: 'primeira' } }), adminDb);
    await expect(handleUpdateQuote(req(uid, { quoteId: created.quoteId, expectedVersion: 1, updates: { notes: 'segunda' } }), adminDb))
      .rejects.toMatchObject({ code: 'failed-precondition' });

    const legacyId = uniq('legacy');
    await adminDb.doc(`quotes/${legacyId}`).set({
      userId: uid, customerName: 'Legado', status: 'draft', items: makeItems(1), totalPrice: 10,
    });
    await expect(handleUpdateQuote(req(uid, { quoteId: legacyId, expectedVersion: 2, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    const ok: any = await handleUpdateQuote(req(uid, { quoteId: legacyId, expectedVersion: 1, updates: { notes: 'x' } }), adminDb);
    expect(ok.version).toBe(2);
    expect((await adminDb.doc(`quotes/${legacyId}`).get()).data()?.version).toBe(2);
  });

  it('F7: matriz de autorização (create e update)', async () => {
    const owner = await makeOwner('f7-owner');
    const admin = uniq('f7-admin');
    await adminDb.doc(`userProfiles/${admin}`).set({ role: 'admin', active: true, permissions: {} });
    const employee = uniq('f7-employee');
    await adminDb.doc(`userProfiles/${employee}`).set({
      role: 'funcionario', active: true, createdBy: owner,
      permissions: { quotes: { create: true, edit: true } },
    });
    const employeeNoPerm = uniq('f7-employee-noperm');
    await adminDb.doc(`userProfiles/${employeeNoPerm}`).set({
      role: 'funcionario', active: true, createdBy: owner, permissions: {},
    });
    const other = await makeOwner('f7-other');
    const inactive = uniq('f7-inactive');
    await adminDb.doc(`userProfiles/${inactive}`).set({
      role: 'user', active: false, permissions: { quotes: { create: true, edit: true } },
    });
    const ghost = uniq('f7-ghost'); // sem perfil

    // create: dono ✓, admin ✓ (para si), funcionário do tenant com permissão ✓ (para o dono)
    const byOwner: any = await handleCreateQuote(req(owner, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb);
    expect(byOwner.success).toBe(true);
    await expect(handleCreateQuote(req(admin, { quoteData: quoteDataFor(admin, makeItems(1)) }), adminDb)).resolves.toMatchObject({ success: true });
    await expect(handleCreateQuote(req(employee, { quoteData: quoteDataFor(employee, makeItems(1)) }), adminDb))
      .resolves.toMatchObject({ success: true }); // funcionário com quotes:create cria para si (userId == uid)
    await expect(handleCreateQuote(req(employee, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' }); // create exige userId == uid (canCreateOwnedDocument)
    // create negado: sem permissão, outro tenant como alvo, inativo, sem perfil, sem auth
    await expect(handleCreateQuote(req(employeeNoPerm, { quoteData: quoteDataFor(employeeNoPerm, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleCreateQuote(req(other, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleCreateQuote(req(inactive, { quoteData: quoteDataFor(inactive, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleCreateQuote(req(ghost, { quoteData: quoteDataFor(ghost, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleCreateQuote(req(null, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'unauthenticated' });

    // update: dono ✓, admin ✓, funcionário do tenant com quotes:edit ✓
    const qid = byOwner.quoteId;
    await expect(handleUpdateQuote(req(owner, { quoteId: qid, expectedVersion: 1, updates: { notes: 'dono' } }), adminDb))
      .resolves.toMatchObject({ version: 2 });
    await expect(handleUpdateQuote(req(employee, { quoteId: qid, expectedVersion: 2, updates: { notes: 'func' } }), adminDb))
      .resolves.toMatchObject({ version: 3 });
    await expect(handleUpdateQuote(req(admin, { quoteId: qid, expectedVersion: 3, updates: { notes: 'admin' } }), adminDb))
      .resolves.toMatchObject({ version: 4 });
    // update negado: funcionário sem permissão, dono de outro tenant, inativo (dono de outro quote), sem auth
    await expect(handleUpdateQuote(req(employeeNoPerm, { quoteId: qid, expectedVersion: 4, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleUpdateQuote(req(other, { quoteId: qid, expectedVersion: 4, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleUpdateQuote(req(null, { quoteId: qid, expectedVersion: 4, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'unauthenticated' });
    const inactiveQuote = uniq('f7-inactive-quote');
    await adminDb.doc(`quotes/${inactiveQuote}`).set({
      userId: inactive, customerName: 'X', status: 'draft', version: 1, items: makeItems(1), totalPrice: 10,
    });
    await expect(handleUpdateQuote(req(inactive, { quoteId: inactiveQuote, expectedVersion: 1, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(handleUpdateQuote(req(ghost, { quoteId: qid, expectedVersion: 4, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('F7b: sessão revogada (tokensValidAfterTime) no update → unauthenticated (paridade D4)', async () => {
    const uid = uniq('f7b-revoked');
    await adminDb.doc(`userProfiles/${uid}`).set({
      role: 'user', active: true, tokensValidAfterTime: 5000,
      permissions: { quotes: { create: true, edit: true } },
    });
    const qid = uniq('f7b-quote');
    await adminDb.doc(`quotes/${qid}`).set({
      userId: uid, customerName: 'X', status: 'draft', version: 1, items: makeItems(1), totalPrice: 10,
    });
    await expect(handleUpdateQuote(req(uid, { quoteId: qid, expectedVersion: 1, updates: { notes: 'x' } }, 100), adminDb))
      .rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handleUpdateQuote(req(uid, { quoteId: qid, expectedVersion: 1, updates: { notes: 'x' } }, 6000), adminDb))
      .resolves.toMatchObject({ version: 2 });
  });

  it('F8: preservação de campos fora da whitelist (formato MCP)', async () => {
    const uid = await makeOwner();
    const qid = uniq('f8-mcp');
    const seeded = {
      userId: uid, customerName: 'MCP', status: 'draft', version: 3,
      items: makeItems(2), totalPrice: 20, discount: null, discountType: null,
      subtotal: 20, productName: 'Produto MCP', depositPercentage: 50, paymentMethod: 'pix', discountAmount: 0,
    };
    await adminDb.doc(`quotes/${qid}`).set(seeded);
    await handleUpdateQuote(req(uid, { quoteId: qid, expectedVersion: 3, updates: { notes: 'nova nota' } }), adminDb);
    let doc = (await adminDb.doc(`quotes/${qid}`).get()).data();
    expect(doc).toMatchObject({
      subtotal: 20, productName: 'Produto MCP', depositPercentage: 50, paymentMethod: 'pix', discountAmount: 0, notes: 'nova nota',
    });
    await handleUpdateQuote(req(uid, { quoteId: qid, expectedVersion: 4, updates: { items: makeItems(3) } }), adminDb);
    doc = (await adminDb.doc(`quotes/${qid}`).get()).data();
    expect(doc?.totalPrice).toBe(30);
    expect(doc).toMatchObject({ subtotal: 20, productName: 'Produto MCP', depositPercentage: 50 });
  });

  it('F9: editabilidade — update em quote approved é recusado', async () => {
    const uid = await makeOwner();
    const qid = uniq('f9-approved');
    await adminDb.doc(`quotes/${qid}`).set({
      userId: uid, customerName: 'Aprovado', status: 'approved', version: 1, items: makeItems(1), totalPrice: 10,
    });
    await expect(handleUpdateQuote(req(uid, { quoteId: qid, expectedVersion: 1, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    // callable direta sobre rejected também recusa (revivência é do serviço, etapa frontend)
    const rid = uniq('f9-rejected');
    await adminDb.doc(`quotes/${rid}`).set({
      userId: uid, customerName: 'Rejeitado', status: 'rejected', version: 1, items: makeItems(1), totalPrice: 10,
    });
    await expect(handleUpdateQuote(req(uid, { quoteId: rid, expectedVersion: 1, updates: { notes: 'x' } }), adminDb))
      .rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('F9: idempotência de create — replay, hash divergente e outro dono', async () => {
    const uid = await makeOwner('f9-owner');
    const key = uniq('f9-key');
    const data = { quoteData: quoteDataFor(uid, makeItems(2)), idempotencyKey: key };
    const first: any = await handleCreateQuote(req(uid, data), adminDb);
    expect(first.quoteId).toBe(key);
    expect(first.quote).toMatchObject({ payloadHash: expect.any(String), creationHashVersion: 2, idempotencyKey: key });

    const replay: any = await handleCreateQuote(req(uid, data), adminDb);
    expect(replay.quoteId).toBe(key);
    expect(replay.quote).toEqual(first.quote);
    expect((await adminDb.doc(`users/${uid}/metadata/quoteCounters`).get()).data()?.quoteCount).toBe(1);
    const persisted = (await adminDb.doc(`quotes/${key}`).get()).data();
    // Documento guarda Timestamp; a resposta (first.quote) traz ISO — a
    // igualdade compara o restante e as datas pelo instante.
    const { createdAt: pCreatedAt, updatedAt: pUpdatedAt, ...persistedRest } = persisted!;
    const { createdAt: fCreatedAt, updatedAt: fUpdatedAt, ...firstRest } = first.quote;
    expect(persistedRest).toEqual(firstRest);
    expect(pCreatedAt?.toDate?.().toISOString()).toBe(fCreatedAt);
    expect(pUpdatedAt?.toDate?.().toISOString()).toBe(fUpdatedAt);

    await expect(handleCreateQuote(req(uid, {
      quoteData: quoteDataFor(uid, makeItems(3)), idempotencyKey: key,
    }), adminDb)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect((await adminDb.doc(`users/${uid}/metadata/quoteCounters`).get()).data()?.quoteCount).toBe(1);

    // Subcaso errata F9: mesma chave, OUTRO DONO → permission-denied, sem
    // sobrescrita e sem incremento do contador do outro dono.
    const other = await makeOwner('f9-other');
    await expect(handleCreateQuote(req(other, {
      quoteData: quoteDataFor(other, makeItems(2)), idempotencyKey: key,
    }), adminDb)).rejects.toMatchObject({ code: 'permission-denied' });
    const afterOther = (await adminDb.doc(`quotes/${key}`).get()).data();
    const { createdAt: _aCreatedAt, updatedAt: _aUpdatedAt, ...afterOtherRest } = afterOther!;
    expect(afterOtherRest).toEqual(firstRest);
    expect(_aCreatedAt?.toDate?.().toISOString()).toBe(fCreatedAt);
    expect((await adminDb.doc(`users/${other}/metadata/quoteCounters`).get()).exists).toBe(false);
  });
});

// Regressão da rodada de correção do veto da Etapa 1 — contraexemplos do
// revisor independente (B1/B2/B3) incorporados como casos nomeados.
describe('Regressão B1/B2/B3 — contraexemplos do revisor', () => {
  it.each([
    ["I6: createdBy '' presente", ''],
    ['I6b: createdBy null presente', null],
  ])('B1/%s + invitedBy=dono → update negado (semântica de presença de chave das Rules)', async (_label, createdBy) => {
    const owner = await makeOwner('b1-owner');
    const emp = uniq('b1-emp');
    await adminDb.doc(`userProfiles/${emp}`).set({
      role: 'funcionario', active: true, createdBy, invitedBy: owner,
      permissions: { quotes: { create: true, edit: true } },
    });
    const created: any = await handleCreateQuote(req(owner, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb);
    await expect(handleUpdateQuote(req(emp, {
      quoteId: created.quoteId, expectedVersion: 1, updates: { notes: 'furo?' },
    }), adminDb)).rejects.toMatchObject({ code: 'permission-denied' });
    const doc = (await adminDb.doc(`quotes/${created.quoteId}`).get()).data();
    expect(doc?.notes ?? null).toBeNull();
    expect(doc?.version).toBe(1);
  });

  it('B1/I6-create: funcionário com createdBy \'\' + invitedBy=dono criando PARA o dono → permission-denied (create exige userId == uid, §2.4.3)', async () => {
    const owner = await makeOwner('b1c-owner');
    const emp = uniq('b1c-emp');
    await adminDb.doc(`userProfiles/${emp}`).set({
      role: 'funcionario', active: true, createdBy: '', invitedBy: owner,
      permissions: { quotes: { create: true, edit: true } },
    });
    await expect(handleCreateQuote(req(emp, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('B2/tags-create: tags como strings são aceitas e gravadas normalizadas (normalizeQuoteTags, §2.2)', async () => {
    const uid = await makeOwner('b2-tags');
    const r: any = await handleCreateQuote(req(uid, {
      quoteData: quoteDataFor(uid, makeItems(1), { tags: ['Urgente'] }),
    }), adminDb);
    expect(r.quote.tags).toEqual([{ name: 'Urgente', color: expect.any(String) }]);
    const persisted = (await adminDb.doc(`quotes/${r.quoteId}`).get()).data();
    expect(persisted?.tags).toEqual(r.quote.tags);
  });

  it('B2/tags-create: tag-objeto sem cor e nome com espaços → trim + cor padrão', async () => {
    const uid = await makeOwner('b2-tags2');
    const r: any = await handleCreateQuote(req(uid, {
      quoteData: quoteDataFor(uid, makeItems(1), { tags: [{ name: '  Urgente  ' }] }),
    }), adminDb);
    expect(r.quote.tags).toEqual([{ name: 'Urgente', color: expect.any(String) }]);
    const persisted = (await adminDb.doc(`quotes/${r.quoteId}`).get()).data();
    expect(persisted?.tags).toEqual([{ name: 'Urgente', color: expect.any(String) }]);
  });

  it('B2/tags-update: strings e objeto com espaços normalizam no update (create e update paritários)', async () => {
    const uid = await makeOwner('b2-tags-upd');
    const created: any = await handleCreateQuote(req(uid, { quoteData: quoteDataFor(uid, makeItems(1)) }), adminDb);
    const upd1: any = await handleUpdateQuote(req(uid, {
      quoteId: created.quoteId, expectedVersion: 1, updates: { tags: ['Urgente'] },
    }), adminDb);
    expect(upd1.version).toBe(2);
    let doc = (await adminDb.doc(`quotes/${created.quoteId}`).get()).data();
    expect(doc?.tags).toEqual([{ name: 'Urgente', color: expect.any(String) }]);
    const upd2: any = await handleUpdateQuote(req(uid, {
      quoteId: created.quoteId, expectedVersion: 2, updates: { tags: [{ name: '  Urgente  ' }] },
    }), adminDb);
    expect(upd2.version).toBe(3);
    doc = (await adminDb.doc(`quotes/${created.quoteId}`).get()).data();
    expect(doc?.tags).toEqual([{ name: 'Urgente', color: expect.any(String) }]);
  });

  it('B3/precedência-create: perfil inexistente + 21 itens → permission-denied (nunca invalid-argument)', async () => {
    const ghost = uniq('b3-ghost');
    await expect(handleCreateQuote(req(ghost, { quoteData: quoteDataFor(ghost, makeItems(21)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('B3/precedência-create: perfil inexistente + payload válido → permission-denied (nunca invalid-argument)', async () => {
    const ghost = uniq('b3-ghost-valid');
    await expect(handleCreateQuote(req(ghost, { quoteData: quoteDataFor(ghost, makeItems(1)) }), adminDb))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('D3: quote draft vinculado (orderId/convertedOrderId) → update recusa failed-precondition e documento fica deep-equal ao semeado', async () => {
    const uid = await makeOwner('d3-owner');
    const qid = uniq('d3-linked');
    const seeded = {
      userId: uid, customerName: 'Vinculado', status: 'draft', version: 1,
      items: makeItems(2), totalPrice: 20,
      orderId: uniq('d3-order'), convertedOrderId: uniq('d3-converted'),
    };
    await adminDb.doc(`quotes/${qid}`).set(seeded);
    await expect(handleUpdateQuote(req(uid, {
      quoteId: qid, expectedVersion: 1, updates: { notes: 'não pode' },
    }), adminDb)).rejects.toMatchObject({ code: 'failed-precondition' });
    const persisted = (await adminDb.doc(`quotes/${qid}`).get()).data();
    expect(persisted).toEqual(seeded);
  });

  it('B3/precedência-update: perfil inexistente + 21 itens → permission-denied (nunca invalid-argument)', async () => {
    const owner = await makeOwner('b3-owner');
    const created: any = await handleCreateQuote(req(owner, { quoteData: quoteDataFor(owner, makeItems(1)) }), adminDb);
    const ghost = uniq('b3-ghost-upd');
    await expect(handleUpdateQuote(req(ghost, {
      quoteId: created.quoteId, expectedVersion: 1, updates: { items: makeItems(21) },
    }), adminDb)).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
