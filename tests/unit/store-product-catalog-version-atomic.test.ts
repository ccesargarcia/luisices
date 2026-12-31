import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Fase 1 — Status em tempo real: o incremento de `catalogVersion`
 * (storeSettings/public) precisa acontecer na MESMA operação atômica
 * (writeBatch) da escrita do produto, com incremento atômico do servidor
 * (FieldValue.increment), nunca como escrita separada posterior com
 * erro engolido (o antigo `bumpCatalogVersion()` com `.catch(() => {})`).
 */

type BatchOp = { type: 'set' | 'update'; ref: any; data: any; options?: any };
type RecordedBatch = { ops: BatchOp[]; commit: ReturnType<typeof vi.fn> };

const mocks = vi.hoisted(() => {
  const state = {
    batches: [] as RecordedBatch[],
    commitBehavior: null as null | (() => Promise<void>),
    docCounter: 0,
  };
  return {
    state,
    updateDoc: vi.fn().mockResolvedValue(undefined),
    setDoc: vi.fn().mockResolvedValue(undefined),
    addDoc: vi.fn().mockResolvedValue({ id: 'add-doc-id' }),
    getDoc: vi.fn(),
    // Função pura (não é vi.fn) para sobreviver a clearAllMocks e provar,
    // pelo valor sentinela, que o service usa o incremento atômico do
    // Firestore em vez de ler-e-escrever um número (ex.: Date.now()).
    increment: (n: number) => ({ __incrementSentinel: n }),
    doc: vi.fn((first: any, ...parts: string[]) => {
      if (parts.length === 0) {
        state.docCounter += 1;
        const id = `generated-${state.docCounter}`;
        return { id, path: `${first.path}/${id}` };
      }
      return { id: parts.at(-1), path: parts.join('/') };
    }),
    collection: vi.fn((_db: unknown, name: string) => ({ path: name })),
    writeBatch: vi.fn(() => {
      const ops: BatchOp[] = [];
      const commit = vi.fn(async () => {
        if (state.commitBehavior) await state.commitBehavior();
      });
      const batch: RecordedBatch & {
        set: (ref: any, data: any, options?: any) => void;
        update: (ref: any, data: any) => void;
      } = {
        ops,
        commit,
        set: (ref: any, data: any, options?: any) => { ops.push({ type: 'set', ref, data, options }); },
        update: (ref: any, data: any) => { ops.push({ type: 'update', ref, data }); },
      };
      state.batches.push(batch);
      return batch;
    }),
  };
});

vi.mock('../../src/lib/firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'owner-1' } },
  functions: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  addDoc: mocks.addDoc,
  getDoc: mocks.getDoc,
  deleteDoc: vi.fn(),
  setDoc: mocks.setDoc,
  getDocs: vi.fn(),
  updateDoc: mocks.updateDoc,
  onSnapshot: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  Timestamp: { now: () => 'mock-timestamp' },
  writeBatch: mocks.writeBatch,
  increment: mocks.increment,
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: {
    uploadStoreProductPhoto: vi.fn(),
  },
}));

vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error {},
  executeWithGcpFallback: vi.fn(),
}));

import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

const SETTINGS_OP = {
  type: 'set',
  ref: expect.objectContaining({ path: 'storeSettings/public' }),
  data: { catalogVersion: { __incrementSentinel: 1 } },
  options: { merge: true },
};

function expectSingleAtomicCommit() {
  expect(mocks.state.batches).toHaveLength(1);
  const [batch] = mocks.state.batches;
  expect(batch.commit).toHaveBeenCalledTimes(1);
  // Nenhuma escrita separada fora do batch: nem a do produto, nem a da versão.
  expect(mocks.updateDoc).not.toHaveBeenCalled();
  expect(mocks.setDoc).not.toHaveBeenCalled();
  expect(mocks.addDoc).not.toHaveBeenCalled();
  return batch;
}

describe('Fase 1 — catalogVersion atômico com a escrita do produto', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.batches = [];
    mocks.state.commitBehavior = null;
    mocks.state.docCounter = 0;
    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.setDoc.mockResolvedValue(undefined);
  });

  it('updateStoreProduct: update do produto + incremento da versão no mesmo batch', async () => {
    await firebaseStoreProductService.updateStoreProduct('prod-1', { name: '  Nome novo  ' });

    const batch = expectSingleAtomicCommit();
    expect(batch.ops).toHaveLength(2);
    expect(batch.ops).toContainEqual({
      type: 'update',
      ref: expect.objectContaining({ path: 'storeProducts/prod-1' }),
      data: expect.objectContaining({ name: 'Nome novo', updatedAt: 'mock-timestamp' }),
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);
  });

  it('updateStoreProduct: sem mudança real (só updatedAt) não escreve nada nem sobe a versão', async () => {
    await firebaseStoreProductService.updateStoreProduct('prod-1', {});

    expect(mocks.state.batches).toHaveLength(0);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.setDoc).not.toHaveBeenCalled();
  });

  it('toggleStoreProductActive: update + incremento no mesmo batch, nos dois sentidos', async () => {
    await firebaseStoreProductService.toggleStoreProductActive('prod-1', true);
    let batch = expectSingleAtomicCommit();
    expect(batch.ops).toContainEqual({
      type: 'update',
      ref: expect.objectContaining({ path: 'storeProducts/prod-1' }),
      data: expect.objectContaining({ active: true, status: 'active' }),
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);

    mocks.state.batches = [];
    vi.clearAllMocks();

    await firebaseStoreProductService.toggleStoreProductActive('prod-1', false);
    batch = expectSingleAtomicCommit();
    expect(batch.ops).toContainEqual({
      type: 'update',
      ref: expect.objectContaining({ path: 'storeProducts/prod-1' }),
      data: expect.objectContaining({ active: false, status: 'hidden' }),
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);
  });

  it('bulkUpdateStatus: um chunk = um batch com os updates e o incremento juntos', async () => {
    await firebaseStoreProductService.bulkUpdateStatus(['prod-1', 'prod-2'], 'paused');

    const batch = expectSingleAtomicCommit();
    const productOps = batch.ops.filter((op) => op.ref.path.startsWith('storeProducts/'));
    expect(productOps).toHaveLength(2);
    expect(productOps).toContainEqual({
      type: 'update',
      ref: expect.objectContaining({ path: 'storeProducts/prod-1' }),
      data: expect.objectContaining({ status: 'paused', active: true }),
    });
    expect(batch.ops.filter((op) => op.ref.path === 'storeSettings/public')).toHaveLength(1);
    expect(batch.ops).toContainEqual(SETTINGS_OP);
  });

  it('bulkUpdateStatus: múltiplos chunks — NENHUM chunk commita escrita de produto sem o incremento no mesmo batch', async () => {
    const ids = Array.from({ length: 401 }, (_, i) => `prod-${i + 1}`);
    await firebaseStoreProductService.bulkUpdateStatus(ids, 'active');

    expect(mocks.state.batches).toHaveLength(2);
    for (const batch of mocks.state.batches) {
      expect(batch.commit).toHaveBeenCalledTimes(1);
      expect(batch.ops.some((op) => op.ref.path.startsWith('storeProducts/'))).toBe(true);
      expect(batch.ops).toContainEqual(SETTINGS_OP);
    }
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.setDoc).not.toHaveBeenCalled();
  });

  it('bulkUpdateStatus/bulkToggleActive: lista vazia não cria batch nem sobe a versão', async () => {
    await firebaseStoreProductService.bulkUpdateStatus([], 'active');
    await firebaseStoreProductService.bulkToggleActive([], true);

    expect(mocks.state.batches).toHaveLength(0);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.setDoc).not.toHaveBeenCalled();
  });

  it('bulkToggleActive: updates + incremento no mesmo batch', async () => {
    await firebaseStoreProductService.bulkToggleActive(['prod-1', 'prod-2'], false);

    const batch = expectSingleAtomicCommit();
    const productOps = batch.ops.filter((op) => op.ref.path.startsWith('storeProducts/'));
    expect(productOps).toHaveLength(2);
    expect(productOps).toContainEqual({
      type: 'update',
      ref: expect.objectContaining({ path: 'storeProducts/prod-2' }),
      data: expect.objectContaining({ active: false, status: 'hidden' }),
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);
  });

  it('createStoreProduct (sem id estável): set do produto + incremento no mesmo batch, sem addDoc separado', async () => {
    const created = await firebaseStoreProductService.createStoreProduct({ name: 'Caderno', price: 12 });

    const batch = expectSingleAtomicCommit();
    expect(batch.ops).toHaveLength(2);
    expect(batch.ops).toContainEqual({
      type: 'set',
      ref: expect.objectContaining({ path: 'storeProducts/generated-1' }),
      data: expect.objectContaining({ name: 'Caderno', price: 12, status: 'active' }),
      options: undefined,
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);
    expect(created.id).toBe('generated-1');
  });

  it('createStoreProduct (id estável, doc novo): set do produto + incremento no mesmo batch', async () => {
    mocks.getDoc.mockResolvedValue({ exists: () => false });

    const created = await firebaseStoreProductService.createStoreProduct(
      { name: 'Caderno', price: 12 },
      'draft-product-0001',
    );

    const batch = expectSingleAtomicCommit();
    expect(batch.ops).toContainEqual({
      type: 'set',
      ref: expect.objectContaining({ path: 'storeProducts/draft-product-0001' }),
      data: expect.objectContaining({ name: 'Caderno' }),
      options: undefined,
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);
    expect(created.id).toBe('draft-product-0001');
  });

  it('createStoreProduct (rascunho já criado sem campos de galeria): a recuperação sobe a versão num commit próprio e visível', async () => {
    const existing = {
      name: 'Caderno', price: 12, category: 'Geral', description: '', imageUrl: null,
      leadTimeDays: 5, badge: null, isCustomizable: true, active: true, status: 'active',
      order: 0, internalProductId: null, userId: 'owner-1',
    };
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => existing });

    const created = await firebaseStoreProductService.createStoreProduct(
      { name: 'Caderno', price: 12 },
      'draft-product-0002',
    );

    const batch = expectSingleAtomicCommit();
    // Nenhuma reescrita do produto: só o incremento da versão, sozinho no batch.
    expect(batch.ops).toHaveLength(1);
    expect(batch.ops).toContainEqual(SETTINGS_OP);
    expect(created.id).toBe('draft-product-0002');
  });

  it('createStoreProduct (rascunho já criado COM campos de galeria): nenhuma escrita e nenhum incremento', async () => {
    const existing = {
      name: 'Caderno', price: 12, category: 'Geral', description: '', imageUrl: null,
      images: [], galleryRevision: 1,
      leadTimeDays: 5, badge: null, isCustomizable: true, active: true, status: 'active',
      order: 0, internalProductId: null, userId: 'owner-1',
    };
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => existing });

    await firebaseStoreProductService.createStoreProduct(
      { name: 'Caderno', price: 12 },
      'draft-product-0003',
    );

    expect(mocks.state.batches).toHaveLength(0);
    expect(mocks.setDoc).not.toHaveBeenCalled();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('falha no commit: a escrita rejeita e NADA pousa separado (nem produto, nem versão)', async () => {
    mocks.state.commitBehavior = () => Promise.reject(new Error('commit exploded'));

    await expect(
      firebaseStoreProductService.updateStoreProduct('prod-1', { name: 'X' }),
    ).rejects.toThrow('commit exploded');
    await expect(
      firebaseStoreProductService.toggleStoreProductActive('prod-1', true),
    ).rejects.toThrow('commit exploded');
    await expect(
      firebaseStoreProductService.createStoreProduct({ name: 'Y', price: 1 }),
    ).rejects.toThrow('commit exploded');

    expect(mocks.state.batches).toHaveLength(3);
    for (const batch of mocks.state.batches) expect(batch.commit).toHaveBeenCalledTimes(1);
    // Sem o batch, nenhuma escrita avulsa aconteceu: a versão não subiu
    // sozinha e nenhum produto foi gravado sem a versão.
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.setDoc).not.toHaveBeenCalled();
    expect(mocks.addDoc).not.toHaveBeenCalled();
  });

  it('concorrência: dois salvamentos simultâneos geram dois incrementos atômicos (sem ler-e-escrever)', async () => {
    await Promise.all([
      firebaseStoreProductService.toggleStoreProductActive('prod-1', true),
      firebaseStoreProductService.toggleStoreProductActive('prod-2', false),
    ]);

    expect(mocks.state.batches).toHaveLength(2);
    const versionOps = mocks.state.batches.flatMap((b) => b.ops.filter((op) => op.ref.path === 'storeSettings/public'));
    expect(versionOps).toHaveLength(2);
    // Cada versão escrita é o sentinela de incremento atômico — nunca um
    // número calculado pelo cliente (Date.now()/leitura prévia).
    for (const op of versionOps) {
      expect(op.data).toEqual({ catalogVersion: { __incrementSentinel: 1 } });
    }
    // Nenhuma leitura do doc de settings para compor o novo valor.
    expect(mocks.getDoc).not.toHaveBeenCalled();
  });
});

describe('Correção #499 P1 — perfil só-criação e a checagem de existência do rascunho', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.batches = [];
    mocks.state.commitBehavior = null;
  });

  it('createStoreProduct: getDoc negado (permission-denied) NÃO trava a criação — a tentativa de criar decide', async () => {
    // Perfil só-create: a regra de leitura exige resource (dono), então o
    // getDoc de existência é negado tanto pra doc inexistente quanto pra
    // produto alheio. A criação prossegue: set em doc novo é create
    // (permitido); set sobre produto alheio é update (negado pelas Rules).
    mocks.getDoc.mockRejectedValue(Object.assign(
      new Error('Missing or insufficient permissions.'),
      { code: 'permission-denied' },
    ));

    const created = await firebaseStoreProductService.createStoreProduct(
      { name: 'Caderno', price: 12 },
      'draft-product-0003',
    );

    const batch = expectSingleAtomicCommit();
    expect(batch.ops).toContainEqual({
      type: 'set',
      ref: expect.objectContaining({ path: 'storeProducts/draft-product-0003' }),
      data: expect.objectContaining({ name: 'Caderno' }),
      options: undefined,
    });
    expect(batch.ops).toContainEqual(SETTINGS_OP);
    expect(created.id).toBe('draft-product-0003');
  });

  it('createStoreProduct: erro de leitura que NÃO é permission-denied propaga e nada é escrito', async () => {
    mocks.getDoc.mockRejectedValue(Object.assign(
      new Error('backend unavailable'),
      { code: 'unavailable' },
    ));

    await expect(firebaseStoreProductService.createStoreProduct(
      { name: 'Caderno', price: 12 },
      'draft-product-0004',
    )).rejects.toThrow('backend unavailable');
    expect(mocks.state.batches).toHaveLength(0);
  });

  it('getStoreProductDraft: leitura negada devolve null (rascunho não recuperável) em vez de travar o fluxo', async () => {
    mocks.getDoc.mockRejectedValue(Object.assign(
      new Error('Missing or insufficient permissions.'),
      { code: 'permission-denied' },
    ));

    await expect(firebaseStoreProductService.getStoreProductDraft('draft-product-0005'))
      .resolves.toBeNull();
  });
});
