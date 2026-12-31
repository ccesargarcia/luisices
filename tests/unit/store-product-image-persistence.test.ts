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
    commitGallery: vi.fn(),
    deleteGallery: vi.fn(),
    httpsCallable: vi.fn(),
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
  increment: (n: number) => ({ __incrementSentinel: n }),
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: {
    uploadStoreProductPhoto: mocks.uploadStoreProductPhoto,
    deleteImage: mocks.deleteImage,
  },
}));
vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));
vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error {},
  executeWithGcpFallback: vi.fn(),
}));

import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

const productPayload = { name: 'Produto com foto', price: 39.9, category: 'Papelaria' };

describe('persistência de foto de produto sem produto sem imagem', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.writes.length = 0;
    mocks.setDoc.mockImplementation(async (ref: { path?: string }) => {
      if (ref?.path?.startsWith('storeProducts/')) mocks.writes.push('firestore-set');
    });
    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        imageUrl: 'https://cdn.example/store/products/old.webp',
        galleryRevision: 4,
        images: [{ id: 'old-photo', url: 'https://cdn.example/store/products/old.webp', storagePath: null }],
      }),
    });
    mocks.commitGallery.mockResolvedValue({ data: { success: true, galleryRevision: 5, catalogVersion: 2 } });
    mocks.deleteGallery.mockResolvedValue({ data: { success: true } });
    mocks.httpsCallable.mockImplementation((_functions: unknown, name: string) => (
      name === 'commitStoreProductGallery' ? mocks.commitGallery : mocks.deleteGallery
    ));
    mocks.uploadStoreProductPhoto.mockImplementation(async () => {
      mocks.writes.push('storage-upload');
      return 'https://cdn.example/store/products/photo-a.webp';
    });
  });

  it('cria o documento antes de enviar a foto para cumprir as Storage Rules de criação', async () => {
    const sequence: string[] = [];
    const create = vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockImplementation(async (_data, id) => {
      sequence.push('create');
      return { ...productPayload, id: id!, imageUrl: null } as any;
    });
    const upload = vi.spyOn(firebaseStoreProductService, 'uploadPhoto').mockImplementation(async (id) => {
      sequence.push(`upload:${id}`);
      return 'https://cdn.example/store/products/photo-a.webp';
    });
    vi.spyOn(firebaseStoreProductService, 'getStoreProduct').mockResolvedValue({
      ...productPayload,
      id: 'allocated-product-1',
      imageUrl: 'https://cdn.example/store/products/photo-a.webp',
    } as any);

    const product = await firebaseStoreProductService.createStoreProductWithPhoto(
      productPayload, new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    );

    expect(sequence).toEqual(['create', 'upload:allocated-product-1']);
    expect(create).toHaveBeenCalledWith(productPayload, 'allocated-product-1');
    expect(upload).toHaveBeenCalledTimes(1);
    expect(product.imageUrl).toBe('https://cdn.example/store/products/photo-a.webp');
  });

  it('preserva o produto e explica como retomar quando o commit da foto falha', async () => {
    const create = vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockResolvedValue({
      ...productPayload, id: 'allocated-product-1', imageUrl: null,
    } as any);
    vi.spyOn(firebaseStoreProductService, 'uploadPhoto').mockRejectedValue(new Error('network lost'));

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(
      productPayload, new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow(/repita a operação com o mesmo rascunho/i);
    expect(create).toHaveBeenCalledTimes(1);
    expect(mocks.deleteImage).not.toHaveBeenCalled();
  });

  it('reusa o mesmo ID de produto quando a mesma operação de criação com foto é repetida', async () => {
    const file = new File(['heic'], 'foto.heic', { type: 'image/heic' });
    const create = vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockImplementation(async (_data, id) => ({
      ...productPayload, id: id!, imageUrl: null,
    } as any));
    const upload = vi.spyOn(firebaseStoreProductService, 'uploadPhoto')
      .mockRejectedValueOnce(new Error('Storage unavailable'))
      .mockResolvedValueOnce('https://cdn.example/store/products/photo-a.webp');

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file)).rejects.toThrow();
    await firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file);

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('não prende o arquivo a um ID inválido antes de validar o draft ID', async () => {
    const file = new File(['heic'], 'foto.heic', { type: 'image/heic' });
    const create = vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockImplementation(async (_data, id) => ({
      ...productPayload, id: id!, imageUrl: null,
    } as any));
    vi.spyOn(firebaseStoreProductService, 'uploadPhoto').mockResolvedValue('https://cdn.example/store/products/photo-a.webp');
    vi.spyOn(firebaseStoreProductService, 'getStoreProduct').mockResolvedValue(null);

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file, 'bad id'))
      .rejects.toThrow('Identificador de rascunho inválido.');
    await firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file, 'valid-draft-id-1234');

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(productPayload, 'valid-draft-id-1234');
  });

  it('reusa o produto e o upload confirmados quando a leitura pós-commit falha', async () => {
    const file = new File(['heic'], 'foto.heic', { type: 'image/heic' });
    const create = vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockImplementation(async (_data, id) => ({
      ...productPayload, id: id!, imageUrl: null,
    } as any));
    const upload = vi.spyOn(firebaseStoreProductService, 'uploadPhoto')
      .mockResolvedValue('https://cdn.example/store/products/photo-a.webp');
    vi.spyOn(firebaseStoreProductService, 'getStoreProduct')
      .mockRejectedValueOnce(new Error('Firestore read unavailable'))
      .mockResolvedValueOnce({
        ...productPayload,
        id: 'allocated-product-1',
        imageUrl: 'https://cdn.example/store/products/photo-a.webp',
      } as any);

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file)).rejects.toThrow(/repita a operação/i);
    await expect(firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file, 'different-product-id-1234'))
      .rejects.toThrow(/já pertence a outro rascunho/i);
    await firebaseStoreProductService.createStoreProductWithPhoto(productPayload, file);

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('apaga só o novo asset quando a edição é rejeitada definitivamente pelo servidor', async () => {
    mocks.commitGallery.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'permission-denied' }));

    await expect(firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing',
      { name: 'Produto atualizado' },
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('permission denied');
    expect(mocks.deleteImage).toHaveBeenCalledWith('https://cdn.example/store/products/photo-a.webp');
  });

  it('não inicia upload quando a criação do produto falha', async () => {
    vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockRejectedValue(new Error('Firestore unavailable'));
    const upload = vi.spyOn(firebaseStoreProductService, 'uploadPhoto');

    await expect(firebaseStoreProductService.createStoreProductWithPhoto(
      productPayload, new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('Firestore unavailable');
    expect(upload).not.toHaveBeenCalled();
  });

  it('preserva o asset enviado quando a edição retorna erro de rede ambíguo', async () => {
    mocks.commitGallery.mockRejectedValueOnce(Object.assign(new Error('network lost'), { code: 'unavailable' }));

    await expect(firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing',
      { name: 'Produto atualizado' },
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow(/não foi possível confirmar/i);
    expect(mocks.deleteImage).not.toHaveBeenCalled();
  });

  it('mantém a falha de gravação quando a limpeza do asset também falha', async () => {
    mocks.commitGallery.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'permission-denied' }));
    mocks.deleteImage.mockRejectedValueOnce(new Error('cleanup failed'));

    await expect(firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing',
      { name: 'Produto atualizado' },
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    )).rejects.toThrow('permission denied');
    expect(mocks.deleteImage).toHaveBeenCalledTimes(1);
  });

  it('atribui IDs independentes a criações concorrentes com foto', async () => {
    const create = vi.spyOn(firebaseStoreProductService, 'createStoreProduct').mockImplementation(async (_data, id) => ({
      ...productPayload, id: id!, imageUrl: null,
    } as any));
    vi.spyOn(firebaseStoreProductService, 'uploadPhoto').mockResolvedValue('https://cdn.example/store/products/photo.webp');
    vi.spyOn(firebaseStoreProductService, 'getStoreProduct').mockImplementation(async (id) => ({
      ...productPayload, id, imageUrl: 'https://cdn.example/store/products/photo.webp',
    } as any));

    await Promise.all([
      firebaseStoreProductService.createStoreProductWithPhoto(productPayload, new File(['1'], '1.heic', { type: 'image/heic' })),
      firebaseStoreProductService.createStoreProductWithPhoto(productPayload, new File(['2'], '2.heic', { type: 'image/heic' })),
    ]);

    const ids = create.mock.calls.map(([, id]) => id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('envia a nova capa e os campos alterados no mesmo commit revisionado da galeria', async () => {
    const url = await firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing', { name: 'Produto atualizado' }, new File(['heic'], 'foto.heic', { type: 'image/heic' }),
    );

    expect(url).toBe('https://cdn.example/store/products/photo-a.webp');
    expect(mocks.commitGallery).toHaveBeenCalledWith(expect.objectContaining({
      productId: 'product-existing',
      expectedGalleryRevision: 4,
      images: expect.arrayContaining([expect.objectContaining({ url })]),
      additionalProductUpdates: expect.objectContaining({ name: 'Produto atualizado' }),
    }));
  });

  it('delete antes do update com foto faz not-found limpar só o novo upload', async () => {
    let releaseUpload!: () => void;
    const uploadBarrier = new Promise<void>((resolve) => { releaseUpload = resolve; });
    mocks.uploadStoreProductPhoto.mockImplementationOnce(async () => {
      await uploadBarrier;
      return 'https://cdn.example/store/products/race.webp';
    });
    mocks.commitGallery.mockRejectedValueOnce(Object.assign(new Error('product missing'), { code: 'not-found' }));

    const update = firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing', { name: 'Atualizado' }, new File(['1'], '1.heic', { type: 'image/heic' }),
    );
    await firebaseStoreProductService.deleteStoreProduct('product-existing');
    releaseUpload();

    await expect(update).rejects.toThrow('product missing');
    expect(mocks.deleteGallery).toHaveBeenCalledTimes(1);
    expect(mocks.deleteImage).toHaveBeenCalledWith('https://cdn.example/store/products/race.webp');
  });

  it('update com foto antes do delete deixa o documento removido sem reescrevê-lo depois', async () => {
    const update = firebaseStoreProductService.updateStoreProductWithPhoto(
      'product-existing', { name: 'Atualizado' }, new File(['1'], '1.heic', { type: 'image/heic' }),
    );
    await update;
    await firebaseStoreProductService.deleteStoreProduct('product-existing');

    expect(mocks.commitGallery).toHaveBeenCalledTimes(1);
    expect(mocks.deleteGallery).toHaveBeenCalledTimes(1);
  });
});
