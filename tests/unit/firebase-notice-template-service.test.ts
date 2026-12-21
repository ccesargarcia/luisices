import { describe, it, expect, vi, beforeEach } from 'vitest';
import { firebaseNoticeTemplateService } from '../../src/services/firebaseNoticeTemplateService';
import { addDoc, collection, deleteDoc, doc, getDocs } from 'firebase/firestore';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  addDoc: vi.fn(),
  getDocs: vi.fn(),
  deleteDoc: vi.fn().mockResolvedValue(undefined),
  serverTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
}));

vi.mock('../../src/lib/firebase', () => ({
  db: {},
}));

const HASH = 'a'.repeat(64);
const IMAGE = { url: 'https://cdn.example/users/user-1/whatsapp-notices/arte.webp', hash: HASH };

function snapshotOf(docs: Array<{ id: string; data: Record<string, unknown> }>) {
  return {
    docs: docs.map((d) => ({ id: d.id, data: () => d.data })),
  };
}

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

beforeEach(() => {
  vi.clearAllMocks();
  (deleteDoc as any).mockResolvedValue(undefined);
  (getDocs as any).mockResolvedValue(snapshotOf([]));
});

describe('firebaseNoticeTemplateService — modelos salvos de avisos', () => {
  it('lista os modelos da subcoleção do dono, mapeados e em ordem de criação', async () => {
    (getDocs as any).mockResolvedValue(snapshotOf([
      { id: 'tpl-2', data: storedDoc({ name: 'Dia das Mães', createdAt: { toDate: () => new Date('2026-12-02T10:00:00.000Z') } }) },
      { id: 'tpl-1', data: storedDoc({ imageUrl: IMAGE.url, imageHash: IMAGE.hash }) },
    ]));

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

  it('cria o modelo com nome normalizado, campos do documento e carimbo do servidor', async () => {
    (addDoc as any).mockResolvedValue({ id: 'tpl-novo' });

    const created = await firebaseNoticeTemplateService.createTemplate('user-1', {
      name: '  Volta   às aulas ',
      text: 'Olá, {nome}!',
      image: null,
    });

    expect(created).toEqual({
      id: 'tpl-novo',
      name: 'Volta às aulas',
      text: 'Olá, {nome}!',
      image: null,
      createdAt: null,
    });
    expect(addDoc).toHaveBeenCalledTimes(1);
    const [, data] = (addDoc as any).mock.calls[0];
    expect(data).toEqual({
      name: 'Volta às aulas',
      text: 'Olá, {nome}!',
      imageUrl: null,
      imageHash: null,
      createdAt: 'SERVER_TIMESTAMP',
    });
  });

  it('cria modelo só com imagem (texto vazio) e grava URL + hash', async () => {
    (addDoc as any).mockResolvedValue({ id: 'tpl-img' });

    await firebaseNoticeTemplateService.createTemplate('user-1', {
      name: 'Aniversário',
      text: '',
      image: IMAGE,
    });

    const [, data] = (addDoc as any).mock.calls[0];
    expect(data.imageUrl).toBe(IMAGE.url);
    expect(data.imageHash).toBe(HASH);
    expect(data.text).toBe('');
  });

  it('nome duplicado (sem distinguir caixa) é rejeitado contra a lista atual e NADA é gravado', async () => {
    (getDocs as any).mockResolvedValue(snapshotOf([{ id: 'tpl-1', data: storedDoc({}) }]));

    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'natal', text: 'Outro', image: null }),
    ).rejects.toThrow('Já existe um modelo chamado "Natal". Escolha outro nome.');
    expect(addDoc).not.toHaveBeenCalled();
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
    expect(addDoc).not.toHaveBeenCalled();
  });

  it('exclui o modelo pelo caminho exato da subcoleção do dono', async () => {
    await firebaseNoticeTemplateService.deleteTemplate('user-1', 'tpl-1');

    expect(doc).toHaveBeenCalledWith({}, 'users', 'user-1', 'whatsappNoticeTemplates', 'tpl-1');
    expect(deleteDoc).toHaveBeenCalledTimes(1);
  });
});
