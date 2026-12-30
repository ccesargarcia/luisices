import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const writes: string[] = [];
  const transactionSet = vi.fn((_ref: unknown, _data: unknown) => { writes.push('firestore-set'); });
  let nextAllocatedId = 0;
  return {
    writes,
    collection: vi.fn((_db: unknown, name: string) => ({ path: name })),
    doc: vi.fn((first: any, ...parts: string[]) => parts.length
      ? { id: parts.at(-1), path: parts.join('/') }
      : (() => {
        nextAllocatedId += 1;
        const id = `allocated-product-${nextAllocatedId}`;
        return { id, path: `${first?.path ?? 'collection'}/${id}` };
      })()),
    addDoc: vi.fn(),
    getDoc: vi.fn(),
    deleteDoc: vi.fn(),
    setDoc: vi.fn(async (ref: { path?: string }, _data: unknown) => {
      if (ref?.path?.startsWith('storeProducts/')) writes.push('firestore-set');
    }),
    getDocs: vi.fn(),
    updateDoc: vi.fn(),
    onSnapshot: vi.fn(),
    query: vi.fn(),
    orderBy: vi.fn(),
    Timestamp: { now: () => 'mock-timestamp' },
    writeBatch: vi.fn(),
    runTransaction: vi.fn(),
    transactionSet,
    uploadStoreProductPhoto: vi.fn(async () => {
      writes.push('storage-upload');
      return 'https://cdn.example/store/products/photo-a.webp';
    }),
    deleteImage: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../src/lib/firebase', () => ({ db: {}, auth: { currentUser: { uid: 'owner-1' } }, functions: {} }));
vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  addDoc: mocks.addDoc,
  getDoc: mocks.getDoc,
  deleteDoc: mocks.deleteDoc,
  setDoc: mocks.setDoc,
  getDocs: mocks.getDocs,
  updateDoc: mocks.updateDoc,
  onSnapshot: mocks.onSnapshot,
  query: mocks.query,
  orderBy: mocks.orderBy,
  Timestamp: mocks.Timestamp,
  writeBatch: mocks.writeBatch,
  runTransaction: mocks.runTransaction,
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: {
    uploadStoreProductPhoto: mocks.uploadStoreProductPhoto,
    deleteImage: mocks.deleteImage,
  },
}));
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));
vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error {},
  executeWithGcpFallback: vi.fn(),
}));

import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

const productPayload = { name: 'Produto com foto', price: 39.9, category: 'Papelaria' };

describe('persistência de foto de produto sem produto sem imagem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.writes.length = 0;
    mocks.setDoc.mockImplementation(async (ref: { path?: string }) => {
      if (ref?.path?.startsWith('storeProducts/')) mocks.writes.push('firestore-set');
    });
    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.uploadStoreProductPhoto.mockImplementation(async () => {
      mocks.writes.push('storage-upload');
      return 'https://cdn.example/store/products/photo-a.webp';
    });
  });

  it('envia a imagem antes de criar o documento e grava a URL na mesma escrita', async () => {
    const product = await firebaseStoreProductService.createStoreProductWithPhoto(productPayload, new File(['heic'], 'foto.heic', { type: 'image/heic' }));

    expect(mocks.writes).toEqual(['storage-upload', 'firestore-set']);
    expect(mocks.setDoc).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.stringMatching(/^allocated-product-/) }),
      expect.objectContaining({ imageUrl: 'https://cdn.example/store/products/photo-a.webp' }),
    );
    expect(product.imageUrl).toBe('https://cdn.example/store/products/photo-a.webp');
  });

  it('preserva o asset se o resultado do write é incerto', async () => {
    mocks.setDoc.mockRejectedValueOnce(Object.assign(new Error('network lost'), { code: 'unavailable' }));

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(
      productPayload,
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow(/não foi possível confirmar/i);
    expect(mocks.deleteImage).not.toHaveBeenCalled();
  });

  it('apaga só o novo asset quando a edição é rejeitada definitivamente pelo servidor', async () => {
    mocks.updateDoc.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'permission-denied' }));

    await expect(firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing',
      { name: 'Produto atualizado' },
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('permission denied');
    expect(mocks.deleteImage).toHaveBeenCalledWith('https://cdn.example/store/products/photo-a.webp');
  });

  it('não grava no Firestore quando o upload falha', async () => {
    mocks.uploadStoreProductPhoto.mockRejectedValueOnce(new Error('Storage unavailable'));

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(
      productPayload,
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('Storage unavailable');
    expect(mocks.setDoc).not.toHaveBeenCalled();
    expect(mocks.addDoc).not.toHaveBeenCalled();
  });

  it('remove o asset após rejeição definitiva da criação', async () => {
    mocks.setDoc.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'permission-denied' }));

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(
      productPayload,
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('permission denied');
    expect(mocks.deleteImage).toHaveBeenCalledWith('https://cdn.example/store/products/photo-a.webp');
  });

  it('preserva o asset enviado quando a edição retorna erro de rede ambíguo', async () => {
    mocks.updateDoc.mockRejectedValueOnce(Object.assign(new Error('network lost'), { code: 'unavailable' }));

    await expect(firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing',
      { name: 'Produto atualizado' },
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow(/não foi possível confirmar/i);
    expect(mocks.deleteImage).not.toHaveBeenCalled();
  });

  it('mantém a falha de gravação quando a limpeza do asset também falha', async () => {
    mocks.updateDoc.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'permission-denied' }));
    mocks.deleteImage.mockRejectedValueOnce(new Error('cleanup failed'));

    await expect(firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing',
      { name: 'Produto atualizado' },
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('permission denied');
    expect(mocks.deleteImage).toHaveBeenCalledTimes(1);
  });

  it.each([['primeira', 'segunda'], ['segunda', 'primeira']] as const)(
    'mantém IDs independentes em criações que concluem com %s antes de %s', async (firstCommit, secondCommit) => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstBarrier = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondBarrier = new Promise<void>((resolve) => { releaseSecond = resolve; });
    mocks.uploadStoreProductPhoto
      .mockImplementationOnce(async () => { await firstBarrier; return 'https://cdn.example/store/products/first.webp'; })
      .mockImplementationOnce(async () => { await secondBarrier; return 'https://cdn.example/store/products/second.webp'; });

    const first = firebaseStoreProductService.createStoreProductWithPhoto(productPayload, new File(['1'], '1.heic', { type: 'image/heic' }));
    const second = firebaseStoreProductService.createStoreProductWithPhoto(productPayload, new File(['2'], '2.heic', { type: 'image/heic' }));
    const operations = { primeira: { release: releaseFirst, promise: first }, segunda: { release: releaseSecond, promise: second } };
    operations[firstCommit].release();
    await operations[firstCommit].promise;
    operations[secondCommit].release();
    await operations[secondCommit].promise;

    const writes = mocks.setDoc.mock.calls.filter(([ref]) => String((ref as { path?: string }).path).startsWith('storeProducts/'));
    expect(writes).toHaveLength(2);
    expect(new Set(writes.map(([ref]) => (ref as { id: string }).id)).size).toBe(2);
  });

  it.each([['primeira', 'segunda'], ['segunda', 'primeira']] as const)(
    'duas edições confirmadas na ordem %s → %s deixam a última URL ativa', async (firstCommit, secondCommit) => {
    let committed: Record<string, unknown> = { imageUrl: 'https://cdn.example/store/products/old.webp' };
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    mocks.updateDoc.mockImplementation((_ref: unknown, changes: Record<string, unknown>) => new Promise<void>((resolve) => {
      const commit = () => {
        committed = { ...committed, ...changes };
        resolve();
      };
      if (changes.name === 'Primeira') releaseFirst = commit;
      if (changes.name === 'Segunda') releaseSecond = commit;
    }));
    mocks.uploadStoreProductPhoto
      .mockResolvedValueOnce('https://cdn.example/store/products/edit-first.webp')
      .mockResolvedValueOnce('https://cdn.example/store/products/edit-second.webp');

    const first = firebaseStoreProductService.updateStoreProductWithPhoto('product-existing', { name: 'Primeira' }, new File(['1'], '1.heic', { type: 'image/heic' }));
    const second = firebaseStoreProductService.updateStoreProductWithPhoto('product-existing', { name: 'Segunda' }, new File(['2'], '2.heic', { type: 'image/heic' }));
    await vi.waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const operations = { primeira: { release: releaseFirst, promise: first }, segunda: { release: releaseSecond, promise: second } };
    operations[firstCommit].release();
    await operations[firstCommit].promise;
    operations[secondCommit].release();
    await operations[secondCommit].promise;

    const lastName = secondCommit === 'primeira' ? 'Primeira' : 'Segunda';
    const lastUrl = secondCommit === 'primeira' ? 'https://cdn.example/store/products/edit-first.webp' : 'https://cdn.example/store/products/edit-second.webp';
    expect(committed).toMatchObject({ name: lastName, imageUrl: lastUrl });
    expect(mocks.deleteImage).not.toHaveBeenCalled();
  });

  it('delete antes do update com foto faz not-found limpar só o novo upload', async () => {
    let releaseUpload!: () => void;
    const uploadBarrier = new Promise<void>((resolve) => { releaseUpload = resolve; });
    mocks.uploadStoreProductPhoto.mockImplementationOnce(async () => {
      await uploadBarrier;
      return 'https://cdn.example/store/products/race.webp';
    });
    mocks.updateDoc.mockRejectedValueOnce(Object.assign(new Error('product missing'), { code: 'not-found' }));

    const update = firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing', { name: 'Atualizado' }, new File(['1'], '1.heic', { type: 'image/heic' }),
    );
    await firebaseStoreProductService.deleteStoreProduct('product-existing');
    releaseUpload();

    await expect(update).rejects.toThrow('product missing');
    expect(mocks.deleteDoc).toHaveBeenCalledTimes(1);
    expect(mocks.deleteImage).toHaveBeenCalledWith('https://cdn.example/store/products/race.webp');
  });

  it('update com foto antes do delete deixa o documento removido sem reescrevê-lo depois', async () => {
    const update = firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing', { name: 'Atualizado' }, new File(['1'], '1.heic', { type: 'image/heic' }),
    );
    await update;
    await firebaseStoreProductService.deleteStoreProduct('product-existing');

    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(mocks.deleteDoc).toHaveBeenCalledTimes(1);
  });
});
