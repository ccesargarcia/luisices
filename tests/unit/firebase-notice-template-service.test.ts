import { describe, it, expect, vi, beforeEach } from 'vitest';
import { firebaseNoticeTemplateService } from '../../src/services/firebaseNoticeTemplateService';
import { savedOrderNoticeTemplateIdForName } from '../../src/app/utils/whatsappNotices';
import { collection, deleteDoc, doc, getDoc, getDocs, runTransaction } from 'firebase/firestore';

/**
 * Firestore falso em memória: um Map caminho → dados, com getDocs/getDoc/
 * deleteDoc/runTransaction operando sobre ele. É o que permite provar a
 * unicidade ATÔMICA do nome (transação sobre o ID determinístico) e a
 * exclusão do modelo com a sua cópia própria de imagem, sem emulador.
 * As implementações vivem no objeto hoisted para o beforeEach
 * reaplicá-las (um teste que sobrescreve getDocs não vaza para o
 * seguinte).
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, Record<string, unknown>>();
  const snapshotOf = (ref: { path: string }) => ({
    exists: () => store.has(ref.path),
    data: () => store.get(ref.path),
  });
  // Fila que SERIALIZA as funções de atualização das transações: no
  // Firestore real, transações que tocam o mesmo documento sofrem
  // contenção e o SDK reexecuta a função — o efeito observável é o de
  // execução serial, que é o que os testes de concorrência assumem.
  let txChain: Promise<unknown> = Promise.resolve();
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
    runTransactionImpl: (_db: unknown, updateFunction: (tx: unknown) => Promise<unknown>) => {
      const run = txChain.then(() => {
        const tx = {
          get: async (ref: { path: string }) => snapshotOf(ref),
          set: (ref: { path: string }, data: Record<string, unknown>) => {
            store.set(ref.path, data);
          },
          delete: (ref: { path: string }) => {
            store.delete(ref.path);
          },
        };
        return updateFunction(tx);
      });
      txChain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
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
  deleteNoticeTemplateImage: vi.fn(),
}));
vi.mock('../../src/services/firebaseStorageService', () => ({
  firebaseStorageService: storageMocks,
}));

/** Bucket falso: caminho → bytes. A exclusão do modelo apaga o objeto
 * dele daqui (via o mock de deleteNoticeTemplateImage) e os testes de
 * corrida escrevem os "uploads" das abas direto no mapa — é o efeito
 * observável do bucket real, como nos testes do revisor interno. */
const bucket = new Map<string, string>();

// A imagem de um modelo é a CÓPIA PRÓPRIA da tentativa que o criou:
// URL + caminho único por tentativa (`natal-<sufixo>`, de "Natal").
const IMAGE_PATH = 'users/user-1/whatsapp-notices/templates/natal-' + 'a'.repeat(32) + '.webp';
const IMAGE = { url: 'https://cdn.example/users/user-1/whatsapp-notices/templates/natal-' + 'a'.repeat(32) + '.webp', path: IMAGE_PATH };
const COLLECTION_PATH = 'users/user-1/whatsappNoticeTemplates';

function storedDoc(partial: Record<string, unknown> = {}) {
  return {
    name: 'Natal',
    text: 'Feliz Natal, {nome}!',
    imageUrl: null,
    imagePath: null,
    createdAt: { toDate: () => new Date('2026-12-01T10:00:00.000Z') },
    ...partial,
  };
}

/** Semeia um documento direto no Map, como se já existisse no Firestore. */
function seed(id: string, data: Record<string, unknown>) {
  store.set(`${COLLECTION_PATH}/${id}`, data);
}

/** O modelo EXIBIDO de um id: o objeto que a lista carregou — é ele
 * que a tela passa à exclusão, como testemunha da versão que a
 * operadora viu e confirmou (nunca uma leitura nova do serviço). */
async function displayedTemplate(id: string) {
  const list = await firebaseNoticeTemplateService.listTemplates('user-1');
  const found = list.find((t) => t.id === id);
  if (!found) throw new Error(`modelo ${id} não está na lista exibida`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  bucket.clear();
  // Reaplica as implementações do Firestore falso (clearAllMocks e os
  // overrides pontuais dos testes não podem vazar entre os casos).
  (getDocs as any).mockImplementation(fake.getDocsImpl);
  (getDoc as any).mockImplementation(fake.getDocImpl);
  (deleteDoc as any).mockImplementation(fake.deleteDocImpl);
  (runTransaction as any).mockImplementation(fake.runTransactionImpl);
  storageMocks.deleteNoticeTemplateImage.mockImplementation(async (path: string) => {
    bucket.delete(path);
  });
});

describe('firebaseNoticeTemplateService — modelos salvos de avisos', () => {
  it('lista os modelos da subcoleção do dono, mapeados e em ordem de criação', async () => {
    seed('tpl-2', storedDoc({ name: 'Dia das Mães', createdAt: { toDate: () => new Date('2026-12-02T10:00:00.000Z') } }));
    seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imagePath: IMAGE.path }));

    const list = await firebaseNoticeTemplateService.listTemplates('user-1');

    expect(collection).toHaveBeenCalledWith({}, 'users', 'user-1', 'whatsappNoticeTemplates');
    expect(list.map((t) => t.id)).toEqual(['tpl-1', 'tpl-2']);
    expect(list[0]).toEqual({
      id: 'tpl-1',
      name: 'Natal',
      text: 'Feliz Natal, {nome}!',
      image: { url: IMAGE.url, path: IMAGE.path },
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
      imagePath: null,
      createdAt: 'SERVER_TIMESTAMP',
    });
  });

  it('cria modelo só com imagem (texto vazio) e grava URL + caminho da cópia própria', async () => {
    await firebaseNoticeTemplateService.createTemplate('user-1', {
      name: 'Aniversário',
      text: '',
      image: {
        url: 'https://cdn.example/users/user-1/whatsapp-notices/templates/anivers_c3_a1rio-' + 'b'.repeat(32) + '.webp',
        path: 'users/user-1/whatsapp-notices/templates/anivers_c3_a1rio-' + 'b'.repeat(32) + '.webp',
      },
    });

    const data = store.get(`${COLLECTION_PATH}/${savedOrderNoticeTemplateIdForName('Aniversário')}`);
    expect(data?.imageUrl).toBe('https://cdn.example/users/user-1/whatsapp-notices/templates/anivers_c3_a1rio-' + 'b'.repeat(32) + '.webp');
    expect(data?.imagePath).toBe('users/user-1/whatsapp-notices/templates/anivers_c3_a1rio-' + 'b'.repeat(32) + '.webp');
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

  it('REGRESSÃO (revisor interno #402): criar o mesmo nome visual em NFD depois do NFC é rejeitado como duplicado', async () => {
    // "Páscoa" em NFC (á = U+00E1, Windows/Android) e em NFD (a +
    // U+0301, macOS/iOS): sem a normalização NFC na identidade do nome,
    // os dois gerariam IDs diferentes e o segundo salvamento criaria um
    // modelo visualmente idêntico ao primeiro.
    await firebaseNoticeTemplateService.createTemplate('user-1', { name: 'P\u00e1scoa', text: 'Um', image: null });
    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Pa\u0301scoa', text: 'Dois', image: null }),
    ).rejects.toThrow('Já existe um modelo chamado');
    expect(store.size).toBe(1);
  });

  it('REGRESSÃO (revisor interno #402): corrida criar×criar do mesmo nome — uma criação vence, a outra recebe o duplicado, e o objeto DO CAMINHO DA VENCEDORA existe ao fim', async () => {
    // Porte do teste do revisor interno, no desenho de caminho único
    // por tentativa: as duas abas sobem a cópia ANTES da transação (a
    // ordem do componente), cada uma para o SEU caminho — nenhuma
    // escrita toca o objeto da outra.
    const imageA = IMAGE;
    const imageB = {
      url: 'https://cdn.example/users/user-1/whatsapp-notices/templates/natal-' + 'e'.repeat(32) + '.webp',
      path: 'users/user-1/whatsapp-notices/templates/natal-' + 'e'.repeat(32) + '.webp',
    };
    bucket.set(imageA.path, 'BYTES-ABA-A');
    bucket.set(imageB.path, 'BYTES-ABA-B');

    const results = await Promise.allSettled([
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: 'A', image: imageA }),
      firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: 'B', image: imageB }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(Error);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toMatch(/Já existe um modelo chamado/);
    // O modelo vencedor aponta para o caminho DELE — e o objeto existe.
    // (O objeto da tentativa rejeitada é apagado pelo componente em
    // melhor esforço; essa limpeza é provada na suíte da seção.)
    const winnerPath = store.get(`${COLLECTION_PATH}/natal`)?.imagePath as string;
    expect([imageA.path, imageB.path]).toContain(winnerPath);
    expect(bucket.has(winnerPath)).toBe(true);
  });

  it('REGRESSÃO (revisor interno #402): salvar por cima de modelo EXISTENTE é rejeitado e o objeto do modelo continua existindo', async () => {
    // Porte do teste do revisor interno (variante da lista
    // desatualizada): o modelo e o objeto dele já existem; a aba que
    // não o viu sobe a cópia da tentativa dela — para o caminho DELA,
    // sem tocar o objeto do modelo — e a criação é rejeitada como
    // duplicado.
    seed('natal', storedDoc({ imageUrl: IMAGE.url, imagePath: IMAGE.path }));
    bucket.set(IMAGE_PATH, 'BYTES-DO-MODELO');
    const attemptPath = 'users/user-1/whatsapp-notices/templates/natal-' + 'f'.repeat(32) + '.webp';
    bucket.set(attemptPath, 'BYTES-DA-TENTATIVA');

    await expect(
      firebaseNoticeTemplateService.createTemplate('user-1', {
        name: 'Natal',
        text: 'outro',
        image: { url: `https://cdn.example/${attemptPath}`, path: attemptPath },
      }),
    ).rejects.toThrow(/Já existe um modelo chamado/);

    // O documento original está intacto e o objeto dele também — a
    // tentativa rejeitada não escreveu nada no caminho do modelo.
    expect(store.get(`${COLLECTION_PATH}/natal`)?.text).toBe('Feliz Natal, {nome}!');
    expect(bucket.get(IMAGE_PATH)).toBe('BYTES-DO-MODELO');
  });

  it('REGRESSÃO (Codex #402): exclusão ANTIGA pausada entre apagar o documento e apagar o objeto × recriação completa do mesmo nome — ao terminar, o objeto do modelo NOVO está intacto no caminho dele', async () => {
    // A exclusão do modelo anterior apaga o documento e PAUSA antes de
    // apagar o objeto (a remoção no Storage fica pendente). Nesse meio,
    // outra aba recria o modelo com o mesmo nome: sobe a cópia para o
    // caminho único DA TENTATIVA dela e a transação grava o documento
    // novo. Quando a exclusão antiga finalmente apaga o objeto, ela
    // mira o caminho guardado no documento DELA — o objeto do modelo
    // novo, em outro caminho, nem é tocado. No desenho anterior
    // (caminho determinístico por nome), os dois caminhos eram o mesmo
    // e o modelo novo nascia quebrado.
    seed('natal', storedDoc({ imageUrl: IMAGE.url, imagePath: IMAGE.path }));
    bucket.set(IMAGE_PATH, 'BYTES-DO-MODELO-ANTIGO');

    let releaseObjectDelete!: () => void;
    const objectDeleteGate = new Promise<void>((resolve) => {
      releaseObjectDelete = resolve;
    });
    storageMocks.deleteNoticeTemplateImage.mockImplementation(async (path: string) => {
      await objectDeleteGate;
      bucket.delete(path);
    });

    const displayed = await displayedTemplate('natal');
    const deletion = firebaseNoticeTemplateService.deleteTemplate('user-1', displayed);
    // A pausa é DEPOIS de o documento sumir: a recriação já pode gravar.
    await vi.waitFor(() => {
      expect(store.has(`${COLLECTION_PATH}/natal`)).toBe(false);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(IMAGE_PATH);
    });

    const newPath = 'users/user-1/whatsapp-notices/templates/natal-' + '9'.repeat(32) + '.webp';
    bucket.set(newPath, 'BYTES-DO-MODELO-NOVO');
    const created = await firebaseNoticeTemplateService.createTemplate('user-1', {
      name: 'Natal',
      text: 'Modelo recriado',
      image: { url: `https://cdn.example/${newPath}`, path: newPath },
    });
    expect(created.image?.path).toBe(newPath);

    releaseObjectDelete();
    await deletion;

    expect(bucket.has(IMAGE_PATH)).toBe(false);
    expect(bucket.get(newPath)).toBe('BYTES-DO-MODELO-NOVO');
    expect(store.get(`${COLLECTION_PATH}/natal`)?.imagePath).toBe(newPath);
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

  describe('exclusão apaga o documento e a CÓPIA PRÓPRIA da imagem (desenho simplificado, 2026-12-21)', () => {
    it('exclui o modelo pelo caminho exato da subcoleção do dono', async () => {
      seed('tpl-1', storedDoc({}));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', await displayedTemplate('tpl-1'));

      expect(doc).toHaveBeenCalledWith({}, 'users', 'user-1', 'whatsappNoticeTemplates', 'tpl-1');
      // A escrita da exclusão é a transação condicionada à versão —
      // não um deleteDoc solto (ver a regressão ABA abaixo).
      expect(runTransaction).toHaveBeenCalled();
      expect(store.size).toBe(0);
    });

    it('(a) modelo COM imagem: o objeto da cópia dele é apagado do bucket, pelo caminho guardado', async () => {
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imagePath: IMAGE.path }));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', await displayedTemplate('tpl-1'));

      expect(store.size).toBe(0);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(IMAGE_PATH);
    });

    it('(b) modelo SEM imagem não tenta apagar nada do bucket', async () => {
      seed('tpl-1', storedDoc({}));

      await firebaseNoticeTemplateService.deleteTemplate('user-1', await displayedTemplate('tpl-1'));

      expect(store.size).toBe(0);
      expect(storageMocks.deleteNoticeTemplateImage).not.toHaveBeenCalled();
    });

    it('falha ao apagar o objeto NÃO desfaz a exclusão: o modelo some e o erro fica só no log', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      storageMocks.deleteNoticeTemplateImage.mockRejectedValue(new Error('storage indisponível'));
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imagePath: IMAGE.path }));

      await expect(
        firebaseNoticeTemplateService.deleteTemplate('user-1', await displayedTemplate('tpl-1')),
      ).resolves.toBeUndefined();

      expect(store.size).toBe(0);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it('excluir um modelo que JÁ NÃO EXISTE resolve sem fazer nada (duas abas, clique duplicado)', async () => {
      await expect(
        firebaseNoticeTemplateService.deleteTemplate('user-1', {
          id: 'tpl-fantasma',
          name: 'Fantasma',
          text: 'Texto do modelo exibido',
          image: null,
          createdAt: null,
        }),
      ).resolves.toBeUndefined();

      expect(runTransaction).not.toHaveBeenCalled();
      expect(storageMocks.deleteNoticeTemplateImage).not.toHaveBeenCalled();
    });

    it('REGRESSÃO (desenho simplificado): dois modelos criados da MESMA imagem-fonte têm cópias distintas — excluir um apaga SÓ o objeto dele e o outro fica intacto', async () => {
      // Os dois modelos nasceram da mesma imagem escolhida pela
      // operadora, mas cada salvamento subiu a SUA cópia para o SEU
      // caminho. No desenho anterior (objeto compartilhado por hash),
      // apagar a imagem de um exigia provar que o outro não a usava;
      // aqui, a exclusão de um não consulta nem toca o outro.
      const pascoaPath = 'users/user-1/whatsapp-notices/templates/p_c3_a1scoa-' + 'c'.repeat(32) + '.webp';
      await firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: '', image: IMAGE });
      await firebaseNoticeTemplateService.createTemplate('user-1', {
        name: 'Páscoa',
        text: '',
        image: { url: 'https://cdn.example/users/user-1/whatsapp-notices/templates/p_c3_a1scoa-' + 'c'.repeat(32) + '.webp', path: pascoaPath },
      });

      await firebaseNoticeTemplateService.deleteTemplate(
        'user-1',
        await displayedTemplate(savedOrderNoticeTemplateIdForName('Natal')),
      );

      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(IMAGE_PATH);
      expect(storageMocks.deleteNoticeTemplateImage).not.toHaveBeenCalledWith(pascoaPath);
      const survivor = await firebaseNoticeTemplateService.listTemplates('user-1');
      expect(survivor).toHaveLength(1);
      expect(survivor[0].name).toBe('Páscoa');
      expect(survivor[0].image).toEqual({
        url: 'https://cdn.example/users/user-1/whatsapp-notices/templates/p_c3_a1scoa-' + 'c'.repeat(32) + '.webp',
        path: pascoaPath,
      });
    });

    it('REGRESSÃO (desenho simplificado): salvar DEPOIS que outro modelo foi excluído funciona normalmente', async () => {
      await firebaseNoticeTemplateService.createTemplate('user-1', { name: 'Natal', text: '', image: IMAGE });
      await firebaseNoticeTemplateService.deleteTemplate(
        'user-1',
        await displayedTemplate(savedOrderNoticeTemplateIdForName('Natal')),
      );
      expect(store.size).toBe(0);

      const created = await firebaseNoticeTemplateService.createTemplate('user-1', {
        name: 'Ano Novo',
        text: '',
        image: {
          url: 'https://cdn.example/users/user-1/whatsapp-notices/templates/ano_20novo-' + 'd'.repeat(32) + '.webp',
          path: 'users/user-1/whatsapp-notices/templates/ano_20novo-' + 'd'.repeat(32) + '.webp',
        },
      });

      expect(store.get(`${COLLECTION_PATH}/${created.id}`)?.imagePath)
        .toBe('users/user-1/whatsapp-notices/templates/ano_20novo-' + 'd'.repeat(32) + '.webp');
      const list = await firebaseNoticeTemplateService.listTemplates('user-1');
      expect(list.map((t) => t.name)).toEqual(['Ano Novo']);
    });

    it('REGRESSÃO (Codex #404): a testemunha é a versão EXIBIDA — confirmar a exclusão da v1 NÃO apaga a v2 recriada por outra aba (nem a imagem dela); sobre a versão atual, apaga documento + objeto', async () => {
      // A aba A carregou a lista com o "Natal" v1 e a operadora está
      // vendo ESSA versão — é ela que a confirmação de exclusão
      // mostra e que a aba A passa ao serviço. A aba B, no meio-tempo,
      // exclui a v1 por completo (documento + objeto) e RECRIA o
      // modelo com o mesmo nome: mesmo ID determinístico, documento
      // v2 — outro texto, outro carimbo e a cópia própria em OUTRO
      // caminho. Só então a operadora confirma na aba A.
      //
      // No desenho anterior, o serviço fazia a própria leitura na
      // hora da exclusão e construía a testemunha da versão ATUAL —
      // a v2 —, então a transação apagava a v2 e a imagem dela: a
      // condição só cobria recriações POSTERIORES àquela leitura.
      // Com a testemunha nascendo da versão EXIBIDA, a transação
      // compara a v2 com a v1 exibida, descarta em silêncio e não
      // toca objeto nenhum.
      seed('natal', storedDoc({
        imageUrl: IMAGE.url,
        imagePath: IMAGE.path,
        text: 'Texto da v1',
        createdAt: { toDate: () => new Date('2026-12-01T10:00:00.000Z') },
      }));
      bucket.set(IMAGE_PATH, 'BYTES-DA-V1');
      // O objeto EXIBIDO na aba A: o que a lista carregou da v1.
      const displayedV1 = await displayedTemplate('natal');
      expect(displayedV1.text).toBe('Texto da v1');

      // Aba B: exclusão legítima e completa da v1 (a versão exibida
      // dela é a mesma v1) e recriação sob o mesmo ID.
      await firebaseNoticeTemplateService.deleteTemplate('user-1', displayedV1);
      expect(store.has(`${COLLECTION_PATH}/natal`)).toBe(false);
      expect(bucket.has(IMAGE_PATH)).toBe(false);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(IMAGE_PATH);

      const newPath = 'users/user-1/whatsapp-notices/templates/natal-' + '7'.repeat(32) + '.webp';
      bucket.set(newPath, 'BYTES-DA-V2');
      await firebaseNoticeTemplateService.createTemplate('user-1', {
        name: 'Natal',
        text: 'Texto da v2',
        image: { url: `https://cdn.example/${newPath}`, path: newPath },
      });
      expect(store.get(`${COLLECTION_PATH}/natal`)?.imagePath).toBe(newPath);
      storageMocks.deleteNoticeTemplateImage.mockClear();

      // Aba A: a operadora confirma a exclusão DO QUE ESTÁ VENDO (a
      // v1) — a chamada carrega a testemunha da v1 exibida.
      await expect(
        firebaseNoticeTemplateService.deleteTemplate('user-1', displayedV1),
      ).resolves.toBeUndefined();

      // A v2 e a imagem dela sobrevivem intactas; a exclusão
      // descartada não apagou objeto nenhum.
      expect(store.get(`${COLLECTION_PATH}/natal`)?.imagePath).toBe(newPath);
      expect(store.get(`${COLLECTION_PATH}/natal`)?.text).toBe('Texto da v2');
      expect(bucket.get(newPath)).toBe('BYTES-DA-V2');
      expect(storageMocks.deleteNoticeTemplateImage).not.toHaveBeenCalled();

      // Caminho feliz sobre a versão ATUAL: exibir a v2 e confirmar
      // apaga o documento dela e o objeto dela.
      const displayedV2 = await displayedTemplate('natal');
      await firebaseNoticeTemplateService.deleteTemplate('user-1', displayedV2);
      expect(store.has(`${COLLECTION_PATH}/natal`)).toBe(false);
      expect(bucket.has(newPath)).toBe(false);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(newPath);
    });

    it('duas exclusões SIMULTÂNEAS do mesmo modelo: as duas resolvem, documento e objeto somem, e o objeto é apagado UMA vez só', async () => {
      seed('tpl-1', storedDoc({ imageUrl: IMAGE.url, imagePath: IMAGE.path }));
      bucket.set(IMAGE_PATH, 'BYTES');
      const displayed = await displayedTemplate('tpl-1');

      await expect(
        Promise.all([
          firebaseNoticeTemplateService.deleteTemplate('user-1', displayed),
          firebaseNoticeTemplateService.deleteTemplate('user-1', displayed),
        ]),
      ).resolves.toEqual([undefined, undefined]);

      // Uma das transações apagou a versão observada; a outra re-leu,
      // não achou (ou achou a mesma versão já condenada) e não repetiu
      // a remoção do objeto.
      expect(store.size).toBe(0);
      expect(bucket.has(IMAGE_PATH)).toBe(false);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledTimes(1);
      expect(storageMocks.deleteNoticeTemplateImage).toHaveBeenCalledWith(IMAGE_PATH);
    });
  });
});
