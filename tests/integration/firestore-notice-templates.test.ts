import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from 'firebase/firestore';

/**
 * Regras da subcoleção de modelos salvos de avisos de WhatsApp
 * (`users/{userId}/whatsappNoticeTemplates`): espelham o modelo de
 * permissões da pasta de imagens dos avisos no Storage (módulo orders) —
 * dono com a permissão granular, admin ou funcionário do tenant com a
 * permissão — e negam update (modelo não é editado no lugar). Desde a
 * correção do Codex no PR #402, o ID do documento é determinístico
 * (derivado do nome, só [a-z0-9_]) e a criação exige esse alfabeto: é a
 * metade das regras da unicidade atômica do nome. A imagem do modelo é
 * a CÓPIA PRÓPRIA dele — o validador amarra o caminho guardado ao dono
 * e ao ID do documento
 * (`users/{userId}/whatsapp-notices/templates/{templateId}-{sufixo}.webp`,
 * sufixo único de 32 hex por tentativa de criação).
 *
 * Execução: `npm run test:integration` (Emulador). Neste ambiente de
 * desenvolvimento não há Java, então a suíte é escrita no padrão das
 * demais e roda no CI/emulador — mesma ressalva dos PRs #397/#401.
 */

let env: RulesTestEnvironment;

const COLLECTION_PATH = 'users/owner/whatsappNoticeTemplates';
const DOC_PATH = `${COLLECTION_PATH}/natal`;
const IMAGE_PATH = 'users/owner/whatsapp-notices/templates/natal-' + 'a'.repeat(32) + '.webp';

const validTemplate = (overrides: Record<string, unknown> = {}) => ({
  name: 'Natal',
  text: 'Feliz Natal, {nome}!',
  imageUrl: null,
  imagePath: null,
  createdAt: new Date(),
  ...overrides,
});

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Execute via npm run test:integration para usar os emuladores.');
  }
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc('userProfiles/owner').set({
      role: 'user',
      active: true,
      permissions: { orders: { create: true, edit: true, view: true, delete: true } },
    });
    await firestore.doc('userProfiles/employee').set({
      role: 'funcionario',
      active: true,
      createdBy: 'owner',
      permissions: { orders: { create: true, edit: true, view: true, delete: true } },
    });
    await firestore.doc('userProfiles/employee-view').set({
      role: 'funcionario',
      active: true,
      createdBy: 'owner',
      permissions: { orders: { view: true } },
    });
    await firestore.doc('userProfiles/stranger').set({
      role: 'user',
      active: true,
      permissions: { orders: { create: true, edit: true, view: true, delete: true } },
    });
    // Dono com as permissões granulares de escrita de pedidos REVOGADAS.
    await firestore.doc('userProfiles/revoked').set({
      role: 'user',
      active: true,
      permissions: { orders: { view: true, create: false, edit: false, delete: false } },
    });
    // Dono com TODAS as permissões de pedidos revogadas, inclusive view.
    await firestore.doc('userProfiles/blind').set({
      role: 'user',
      active: true,
      permissions: { orders: { view: false, create: false, edit: false, delete: false } },
    });
    await firestore.doc('userProfiles/admin').set({
      role: 'admin',
      active: true,
      permissions: {},
    });
  });
});

describe('Firestore: modelos salvos de avisos (users/{userId}/whatsappNoticeTemplates)', () => {
  it('o dono cria um modelo válido, lista, lê e exclui', async () => {
    const db = env.authenticatedContext('owner').firestore();

    await assertSucceeds(setDoc(doc(db as any, DOC_PATH), validTemplate()));
    const list = await assertSucceeds(getDocs(collection(db as any, COLLECTION_PATH)));
    expect(list.size).toBe(1);
    await assertSucceeds(getDoc(doc(db as any, DOC_PATH)));
    await assertSucceeds(deleteDoc(doc(db as any, DOC_PATH)));
  });

  it('o dono cria modelo só com imagem (texto vazio) quando há URL + o caminho da cópia própria dele', async () => {
    const db = env.authenticatedContext('owner').firestore();

    await assertSucceeds(setDoc(doc(db as any, DOC_PATH), validTemplate({
      text: '',
      imageUrl: 'https://cdn.example/users/owner/whatsapp-notices/templates/natal-' + 'a'.repeat(32) + '.webp',
      imagePath: IMAGE_PATH,
    })));
  });

  it('funcionário do tenant com permissão de pedidos cria, lista e exclui na subcoleção do dono', async () => {
    const db = env.authenticatedContext('employee').firestore();

    await assertSucceeds(setDoc(doc(db as any, DOC_PATH), validTemplate()));
    const list = await assertSucceeds(getDocs(collection(db as any, COLLECTION_PATH)));
    expect(list.size).toBe(1);
    await assertSucceeds(deleteDoc(doc(db as any, DOC_PATH)));
  });

  it('funcionário só com view lê a lista, mas NÃO cria nem exclui', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(DOC_PATH).set(validTemplate());
    });
    const db = env.authenticatedContext('employee-view').firestore();

    await assertSucceeds(getDocs(collection(db as any, COLLECTION_PATH)));
    await assertFails(setDoc(doc(db as any, `${COLLECTION_PATH}/tpl_2`), validTemplate()));
    await assertFails(deleteDoc(doc(db as any, DOC_PATH)));
  });

  it('admin acessa a subcoleção de qualquer tenant', async () => {
    const db = env.authenticatedContext('admin').firestore();

    await assertSucceeds(setDoc(doc(db as any, DOC_PATH), validTemplate()));
    await assertSucceeds(getDocs(collection(db as any, COLLECTION_PATH)));
    await assertSucceeds(deleteDoc(doc(db as any, DOC_PATH)));
  });

  it('bloqueia outro usuário (outro tenant) e anônimo em leitura e escrita', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(DOC_PATH).set(validTemplate());
    });

    const strangerDb = env.authenticatedContext('stranger').firestore();
    await assertFails(getDocs(collection(strangerDb as any, COLLECTION_PATH)));
    await assertFails(getDoc(doc(strangerDb as any, DOC_PATH)));
    await assertFails(setDoc(doc(strangerDb as any, `${COLLECTION_PATH}/tpl_2`), validTemplate()));
    await assertFails(deleteDoc(doc(strangerDb as any, DOC_PATH)));

    const anonDb = env.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(anonDb as any, COLLECTION_PATH)));
    await assertFails(setDoc(doc(anonDb as any, `${COLLECTION_PATH}/tpl_2`), validTemplate()));
  });

  it('dono com create/delete revogados lê (view mantida), mas NÃO cria nem exclui', async () => {
    // A subcoleção do perfil "revoked" é a dele mesmo: users/revoked/...
    const revokedPath = 'users/revoked/whatsappNoticeTemplates';
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(`${revokedPath}/tpl_1`).set(validTemplate());
    });
    const db = env.authenticatedContext('revoked').firestore();

    await assertSucceeds(getDocs(collection(db as any, revokedPath)));
    await assertFails(setDoc(doc(db as any, `${revokedPath}/tpl_2`), validTemplate()));
    await assertFails(deleteDoc(doc(db as any, `${revokedPath}/tpl_1`)));
  });

  it('dono com view revogado NÃO lê nem lista a própria subcoleção', async () => {
    const blindPath = 'users/blind/whatsappNoticeTemplates';
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(`${blindPath}/tpl_1`).set(validTemplate());
    });
    const db = env.authenticatedContext('blind').firestore();

    await assertFails(getDocs(collection(db as any, blindPath)));
    await assertFails(getDoc(doc(db as any, `${blindPath}/tpl_1`)));
    await assertFails(setDoc(doc(db as any, `${blindPath}/tpl_2`), validTemplate()));
  });

  it('update é NEGADO até para o dono (modelo não é editado no lugar)', async () => {
    const db = env.authenticatedContext('owner').firestore();
    await assertSucceeds(setDoc(doc(db as any, DOC_PATH), validTemplate()));

    await assertFails(updateDoc(doc(db as any, DOC_PATH), { name: 'Natal 2' }));
    await assertFails(setDoc(doc(db as any, DOC_PATH), validTemplate({ name: 'Natal 2' })));
  });

  it('criação com ID fora do alfabeto determinístico é NEGADA, mesmo com documento válido e permissão', async () => {
    const db = env.authenticatedContext('owner').firestore();

    // ID aleatório estilo addDoc (com maiúsculas) ou com separadores fora
    // do esquema: nenhum caminho pode gravar modelo fora do ID derivado
    // do nome, ou a unicidade atômica perde o sentido.
    await assertFails(setDoc(doc(db as any, `${COLLECTION_PATH}/AbC123xYzAleatorio`), validTemplate()));
    await assertFails(setDoc(doc(db as any, `${COLLECTION_PATH}/tpl-99`), validTemplate()));
  });

  it('a SEGUNDA criação com o mesmo ID determinístico falha: setDoc sobre documento existente é update, e update é negado', async () => {
    const db = env.authenticatedContext('owner').firestore();

    await assertSucceeds(setDoc(doc(db as any, DOC_PATH), validTemplate()));
    // É a garantia das regras por trás da transação do serviço: duas
    // criações simultâneas do mesmo nome miram este mesmo documento e a
    // segunda NÃO sobrescreve a primeira.
    await assertFails(setDoc(doc(db as any, DOC_PATH), validTemplate({ text: 'Outro texto' })));
    const kept = await assertSucceeds(getDoc(doc(db as any, DOC_PATH)));
    expect(kept.data()?.text).toBe('Feliz Natal, {nome}!');
  });

  it('rejeita documentos inválidos na criação', async () => {
    const db = env.authenticatedContext('owner').firestore();
    const create = (data: Record<string, unknown>) =>
      setDoc(doc(db as any, `${COLLECTION_PATH}/tpl_invalido`), data);

    // Nome vazio ou gigante.
    await assertFails(create(validTemplate({ name: '' })));
    await assertFails(create(validTemplate({ name: 'a'.repeat(61) })));
    // Texto vazio sem imagem (a arte oficial do menu não entra no modelo).
    await assertFails(create(validTemplate({ text: '' })));
    // Caminho da imagem FORA do padrão da cópia da própria tentativa:
    // o objeto compartilhado do upload avulso (endereçado por hash), o
    // caminho determinístico antigo (sem o sufixo único) e a cópia de
    // OUTRO modelo são negados — o documento só pode apontar para um
    // objeto no padrão dele, com o sufixo da tentativa.
    await assertFails(create(validTemplate({
      text: '',
      imageUrl: 'https://cdn.example/arte.webp',
      imagePath: `users/owner/whatsapp-notices/${'a'.repeat(64)}.webp`,
    })));
    await assertFails(create(validTemplate({
      text: '',
      imageUrl: 'https://cdn.example/arte.webp',
      imagePath: 'users/owner/whatsapp-notices/templates/natal.webp',
    })));
    await assertFails(create(validTemplate({
      text: '',
      imageUrl: 'https://cdn.example/arte.webp',
      imagePath: 'users/owner/whatsapp-notices/templates/pascoa-' + 'b'.repeat(32) + '.webp',
    })));
    // imageUrl e imagePath formam um PAR (aperto do revisor interno no
    // PR #402, C27): um sem o outro é modelo quebrado — o cliente monta
    // a imagem só com os dois — e o validador nega os dois órfãos.
    await assertFails(create(validTemplate({
      text: '',
      imageUrl: 'https://cdn.example/arte.webp',
      imagePath: null,
    })));
    await assertFails(create(validTemplate({
      text: '',
      imageUrl: null,
      imagePath: IMAGE_PATH,
    })));
    // Campo fora do contrato e campo obrigatório ausente.
    await assertFails(create(validTemplate({ extra: true })));
    const { createdAt: _omit, ...semCarimbo } = validTemplate();
    await assertFails(create(semCarimbo));
  });
});

