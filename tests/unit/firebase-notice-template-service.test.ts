import { describe, it, expect, vi, beforeEach } from 'vitest';
import { firebaseNoticeTemplateService } from '../../src/services/firebaseNoticeTemplateService';
import { savedOrderNoticeTemplateIdForName } from '../../src/app/utils/whatsappNotices';
import { collection, deleteDoc, doc, getDoc, getDocs, runTransaction } from 'firebase/firestore';

/**
 * Firestore falso em memória: um Map caminho → dados, com getDocs/getDoc/
 * deleteDoc/runTransaction operando sobre ele. É o que permite provar a
 * unicidade ATÔMICA do nome (transação sobre o ID determinístico) e a
 * guarda de referência da imagem na exclusão, sem emulador. As
 * implementações vivem no objeto hoisted para o beforeEach reaplicá-las
 * (um teste que sobrescreve getDocs não vaza para o seguinte).
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, Record<string, unknown>>();
  const snapshotOf = (ref: { path: string }) => ({
    exists: () => store.has(ref.path),
    data: () => store.get(ref.path),
  });
  return {
    store,
    getDocsImpl: async (ref: { path: string }) => ({
      docs: [...store.entries()]
        .filter(([path]) => path.startsWith(`${ref.path}/`))
        .map(([path, data]) => ({ id: path.slice(ref.path.length + 1), data: () => data })),
    }),
    getDocImpl: async (ref: { path: string }) => snapshotOf(ref),
    deleteDocImpl: async (ref: { path: string }) => {
      store.delete(ref.path);
    },
    runTransactionImpl: async (_db: unknown, updateFunction: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        get: async (ref: { path: string }) => snapshotOf(ref),
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          store.set(ref.path, data);
        },
      };
      return updateFunction(tx);
    },
  };
});
const store = fake.store;

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  getDocs: vi.fn(fake.getDocsImpl),
  getDoc: vi.fn(fake.getDocImpl),
  deleteDoc: vi.fn(fake.deleteDocImpl),
  runTransaction: vi.fn(fake.runTransactionImpl),
  serverTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
}));

vi.mock('../../src/lib/firebase', () => ({
  db: {},
}));

const storageMocks = vi.hoisted(() => ({
  deleteNoticeCustomImage: vi.fn(),
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: storageMocks,
}));

const HASH = 'a'.repeat(64);
const IMAGE = { url: 'https://cdn.example/users/user-1/whatsapp-notices/arte.webp', hash: HASH };
const COLLECTION_PATH = 'users/user-1/whatsappNoticeTemplates';

function storedDoc(partial: Record<string, unknown> = {}) {
  return {
    name: 'Natal',
    text: 'Feliz Natal, {nome}!',
    imageUrl: null,
    imageHash: null,
    createdAt: { toDate: () => new Date('2026-12-01T10:00:00.000Z') },
    ...partial,
  };
}

/** Semeia um documento direto no Map, como se já existisse no Firestore. */
function seed(id: string, data: Record<string, unknown>) {
  store.set(`${COLLECTION_PATH}/${id}`, data);
}

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  // Reaplica as implementações do Firestore falso (clearAllMocks e os
  // overrides pontuais dos testes não podem vazar entre os casos).
  (getDocs as any).mockImplementation(fake.getDocsImpl);
  (getDoc as any).mockImplementation(fake.getDocImpl);
  (deleteDoc as any).mockImplementation(fake.deleteDocImpl);
  (runTransaction as any).mockImplementation(fake.runTransactionImpl);
  storageMocks.deleteNoticeCustomImage.mockResolvedValue(undefined);
});

describe('firebaseNoticeTemplateService — modelos salvos de avisos', () => {
  it('lista os modelos da subcoleção do dono, mapeados e em ordem de criação', async () => {
    seed('tpl-2', storedDoc({ name: 'Dia das Mães', createdAt: { toDate: () => new Date('2026-12-02T10:00:00.000Z') } }));
    seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }));

    const list = await firebaseNoticeTemplateService.listTemplates('user-1');

    expect(collection).toHaveBeenCalledWith({}, 'users', 'user-1', 'whatsappNoticeTemplates');
    expect(list.map((t) => t.id)).toEqual(['tpl-1', 'tpl-2']);
    expect(list[0]).toEqual({
      id: 'tpl-1',
      name: 'Natal',
      text: 'Feliz Natal, {nome}!',
      image: { url: IMAGE.url, hash: IMAGE.hash },
      createdAt: '2026-12-01T10:00:00.000Z',
    });
    expect(list[1].image).toBeNull();
  });

  it('sem userId, a lista é vazia e o Firestore nem é consultado (degradação)', async () => {
    await expect(firebaseNoticeTemplateService.listTemplates('')).resolves.toEqual([]);
    expect(getDocs).not.toHaveBeenCalled();
  });

  it('cria o modelo com nome normalizado, campos do documento e carimbo do servidor — sob o ID determinístico do nome', async () => {
    const created = await firebaseNoticeTemplateService.createTemplate('user-1', {
      name: '  Volta   às aulas ',
      text: 'Olá, {nome}!',
      image: null,
    });

    const expectedId = savedOrderNoticeTemplateIdForName('Volta às aulas');
    expect(created).toEqual({
      id: expectedId,
      name: 'Volta às aulas',
      text: 'Olá, {nome}!',
      image: null,
      createdAt: null,
    });
    expect(runTransaction).toHaveBeenCalledTimes(1);
    expect(store.get(`${COLLECTION_PATH}/${expectedId}`)).toEqual({
      name: 'Volta às aulas',
      text: 'Olá, {nome}!',
      imageUrl: null,
      imageHash: null,
      createdAt: 'SERVER_TIMESTAMP',
    });
  });

  it('cria modelo só com imagem (texto vazio) e grava URL + hash', async () => {
    await firebaseNoticeTemplateService.createTemplate('user-1', {
      name: 'Aniversário',
      text: '',
      image: IMAGE,
    });

    const data = store.get(`${COLLECTION_PATH}/${savedOrderNoticeTemplateIdForName('Aniversário')}`);
    expect(data?.imageUrl).toBe(IMAGE.url);
    expect(data?.imageHash).toBe(HASH);
    expect(data?.text).toBe('');
  });

  it('nome duplicado (sem distinguir caixa) é rejeitado contra a lista atual e NADA é gravado', async () => {
    seed('tpl-1', storedDoc({}));

    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'natal', text: 'Outro', image: null }),
    ).rejects.toThrow('Já existe um modelo chamado "Natal". Escolha outro nome.');
    expect(runTransaction).not.toHaveBeenCalled();
    expect(store.size).toBe(1);
  });

  it('REGRESSÃO (Codex #402): a segunda criação do mesmo nome falha MESMO com a lista desatualizada — a transação sobre o ID determinístico é a guarda', async () => {
    // Simula a corrida: a lista lida pela segunda criação está VAZIA
    // (a primeira criação ainda não aparecia nela), então a checagem
    // contra a lista NÃO segura — quem segura é a transação.
    await firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: 'Um', image: null });
    (getDocs as any).mockResolvedValue({ docs: [] });

    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'NATAL', text: 'Dois', image: null }),
    ).rejects.toThrow('Já existe um modelo chamado "Natal". Escolha outro nome.');

    // Um único documento, e é o da primeira criação.
    expect(store.size).toBe(1);
    expect(store.get(`${COLLECTION_PATH}/natal`)?.text).toBe('Um');
  });

  it('REGRESSÃO (Codex #402): duas criações SIMULTÂNEAS do mesmo nome — uma vence, a outra recebe o erro de duplicado', async () => {
    const results = await Promise.allSettled([
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: 'Um', image: null }),
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'natal', text: 'Dois', image: null }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(Error);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toContain('Já existe um modelo chamado');
    expect(store.size).toBe(1);
  });

  it('validações: nome vazio, texto vazio sem imagem e nome gigante são rejeitados sem gravar', async () => {
    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: ' ', text: 'Oi', image: null }),
    ).rejects.toThrow('Dê um nome ao modelo para salvá-lo.');
    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: ' ', image: null }),
    ).rejects.toThrow('Escreva o texto do aviso ou envie uma imagem para salvar o modelo.');
    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'a'.repeat(61), text: 'Oi', image: null }),
    ).rejects.toThrow('no máximo 60 caracteres');
    expect(runTransaction).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('exclui o modelo pelo caminho exato da subcoleção do dono', async () => {
    seed('tpl-1', storedDoc({}));

    await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1');

    expect(doc).toHaveBeenCalledWith({}, 'users', 'user-1', 'whatsappNoticeTemplates', 'tpl-1');
    expect(deleteDoc).toHaveBeenCalledTimes(1);
    expect(store.size).toBe(0);
  });

  describe('exclusão apaga a imagem do bucket, com guarda de referência (decisão do Caio, 2026-12-21)', () => {
    it('(a) modelo com imagem EXCLUSIVA: o objeto do hash é apagado do bucket', async () => {
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1');

      expect(store.size).toBe(0);
      expect(storageMocks.deleteNoticeCustomImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeCustomImage).toHaveBeenCalledWith('user-1', HASH);
    });

    it('(b) dois modelos com o MESMO hash: excluir um MANTÉM o objeto (o outro ainda o usa)', async () => {
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }));
      seed('tpl-2', storedDoc({ name: 'Dia das Mães', imageUrl: IMAGE.url, imageHash: IMAGE.hash }));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1');

      expect(store.size).toBe(1);
      expect(storageMocks.deleteNoticeCustomImage).not.toHaveBeenCalled();
    });

    it('(c) excluir o SEGUNDO modelo (última referência ao hash) apaga o objeto', async () => {
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }));
      seed('tpl-2', storedDoc({ name: 'Dia das Mães', imageUrl: IMAGE.url, imageHash: IMAGE.hash }));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1');
      expect(storageMocks.deleteNoticeCustomImage).not.toHaveBeenCalled();
      await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-2');

      expect(store.size).toBe(0);
      expect(storageMocks.deleteNoticeCustomImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeCustomImage).toHaveBeenCalledWith('user-1', HASH);
    });

    it('(d) modelo SEM imagem não tenta apagar nada do bucket', async () => {
      seed('tpl-1', storedDoc({}));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1');

      expect(store.size).toBe(0);
      expect(storageMocks.deleteNoticeCustomImage).not.toHaveBeenCalled();
    });

    it('falha ao apagar o objeto NÃO desfaz a exclusão: o modelo some e o erro fica só no log', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      storageMocks.deleteNoticeCustomImage.mockRejectedValue(new Error('storage indisponível'));
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }));

      await expect(firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1')).resolves.toBeUndefined();

      expect(store.size).toBe(0);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it('sem conseguir listar os restantes, a guarda falha para o lado seguro: objeto mantido, modelo excluído', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }));
      (getDocs as any).mockRejectedValue(new Error('firestore indisponível'));

      await expect(firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1')).resolves.toBeUndefined();

      expect(store.size).toBe(0);
      expect(getDoc).toHaveBeenCalled();
      expect(storageMocks.deleteNoticeCustomImage).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});
