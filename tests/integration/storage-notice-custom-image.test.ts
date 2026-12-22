import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeTestEnvironment, assertSucceeds, assertFails, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage';

let env: RulesTestEnvironment;

const HASH_PATH = `users/owner/whatsapp-notices/${'a'.repeat(64)}.webp`;
const REVOKED_PATH = `users/revoked/whatsapp-notices/${'b'.repeat(64)}.webp`;
const BLIND_PATH = `users/blind/whatsapp-notices/${'c'.repeat(64)}.webp`;
const WEBP_BYTES = new TextEncoder().encode('webp-otimizado');

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
    throw new Error('Execute via npm run test:integration para usar os emuladores.');
  }
  env = await initializeTestEnvironment({
    projectId: 'demo-luisices-review',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
});

afterAll(async () => { await env?.cleanup(); });

// env.clearStorage() NÃO serve aqui: na versão atual do
// @firebase/rules-unit-testing ele lista só os itens da RAIZ do bucket
// (ref().listAll() sem recursão nos prefixes), e todos os objetos desta
// suíte vivem sob users/{userId}/... — nada era apagado entre testes.
// Como os testes compartilham o HASH_PATH, o objeto criado pelo primeiro
// teste sobrevivia e todo upload seguinte no mesmo caminho virava
// re-upload sobre objeto existente, avaliado como create — e a regra de
// create exige resource == null, negando até o dono (storage/unauthorized).
// Limpeza recursiva de verdade, com as regras desligadas:
async function clearStorageRecursively() {
  await env.withSecurityRulesDisabled(async (context) => {
    const deleteTree = async (ref: any): Promise<void> => {
      const { items, prefixes } = await ref.listAll();
      await Promise.all([
        ...items.map((item: any) => item.delete()),
        ...prefixes.map((prefix: any) => deleteTree(prefix)),
      ]);
    };
    await deleteTree((context.storage() as any).ref());
  });
}

beforeEach(async () => {
  await env.clearFirestore();
  await clearStorageRecursively();
  await env.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc('userProfiles/owner').set({
      role: 'user',
      active: true,
      permissions: {
        orders: { create: true, edit: true, view: true, delete: true },
      },
    });
    await firestore.doc('userProfiles/employee').set({
      role: 'funcionario',
      active: true,
      createdBy: 'owner',
      permissions: {
        orders: { create: true, edit: true, view: true, delete: true },
      },
    });
    await firestore.doc('userProfiles/stranger').set({
      role: 'user',
      active: true,
      permissions: {
        orders: { create: true, edit: true, view: true, delete: true },
      },
    });
    // Dono com as permissões granulares de escrita de pedidos REVOGADAS:
    // só a leitura (view) continua concedida.
    await firestore.doc('userProfiles/revoked').set({
      role: 'user',
      active: true,
      permissions: {
        orders: { view: true, create: false, edit: false, delete: false },
      },
    });
    // Dono com TODAS as permissões de pedidos revogadas, inclusive view.
    await firestore.doc('userProfiles/blind').set({
      role: 'user',
      active: true,
      permissions: {
        orders: { view: false, create: false, edit: false, delete: false },
      },
    });
  });
});

describe('Storage: imagens personalizadas dos avisos de WhatsApp (users/{userId}/whatsapp-notices)', () => {
  it('o dono sobe o WebP otimizado nomeado pelo hash e lê de volta', async () => {
    const ownerStorage = env.authenticatedContext('owner').storage();

    await assertSucceeds(uploadBytes(
      ref(ownerStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
    await assertSucceeds(getBytes(ref(ownerStorage as any, HASH_PATH)));
  });

  it('funcionário do tenant com permissão de pedidos também sobe e lê', async () => {
    const employeeStorage = env.authenticatedContext('employee').storage();

    await assertSucceeds(uploadBytes(
      ref(employeeStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
    await assertSucceeds(getBytes(ref(employeeStorage as any, HASH_PATH)));
  });

  it('bloqueia conteúdo que não é WebP (a pasta só guarda o arquivo otimizado)', async () => {
    const ownerStorage = env.authenticatedContext('owner').storage();

    await assertFails(uploadBytes(
      ref(ownerStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/png' },
    ));
    await assertFails(uploadBytes(
      ref(ownerStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/jpeg' },
    ));
  });

  it('bloqueia arquivo acima de 5MB', async () => {
    const ownerStorage = env.authenticatedContext('owner').storage();
    const oversized = new Uint8Array(5 * 1024 * 1024 + 1);

    await assertFails(uploadBytes(
      ref(ownerStorage as any, HASH_PATH),
      oversized,
      { contentType: 'image/webp' },
    ));
  });

  it('bloqueia escrita e leitura de outro usuário e de anônimo', async () => {
    const ownerStorage = env.authenticatedContext('owner').storage();
    await assertSucceeds(uploadBytes(
      ref(ownerStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));

    const strangerStorage = env.authenticatedContext('stranger').storage();
    await assertFails(uploadBytes(
      ref(strangerStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
    await assertFails(getBytes(ref(strangerStorage as any, HASH_PATH)));

    const anonStorage = env.unauthenticatedContext().storage();
    await assertFails(uploadBytes(
      ref(anonStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
    await assertFails(getBytes(ref(anonStorage as any, HASH_PATH)));
  });

  it('REGRESSÃO (Codex #397): dono com create de pedidos revogado NÃO sobe a imagem na própria pasta', async () => {
    // Antes da correção, o ramo do dono era request.auth.uid == userId e
    // ignorava a revogação granular — o upload passava mesmo sem create.
    const revokedStorage = env.authenticatedContext('revoked').storage();

    await assertFails(uploadBytes(
      ref(revokedStorage as any, REVOKED_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
  });

  it('REGRESSÃO (Codex #397): dono com edit/delete revogados lê (view mantida), mas não atualiza nem apaga', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const adminStorage = context.storage();
      await uploadBytes(ref(adminStorage as any, REVOKED_PATH), WEBP_BYTES, { contentType: 'image/webp' });
    });

    const revokedStorage = env.authenticatedContext('revoked').storage();
    await assertSucceeds(getBytes(ref(revokedStorage as any, REVOKED_PATH)));
    await assertFails(uploadBytes(
      ref(revokedStorage as any, REVOKED_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
    await assertFails(deleteObject(ref(revokedStorage as any, REVOKED_PATH)));
  });

  it('REGRESSÃO (Codex #397): dono com view de pedidos revogado NÃO lê a imagem da própria pasta', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const adminStorage = context.storage();
      await uploadBytes(ref(adminStorage as any, BLIND_PATH), WEBP_BYTES, { contentType: 'image/webp' });
    });

    const blindStorage = env.authenticatedContext('blind').storage();
    await assertFails(getBytes(ref(blindStorage as any, BLIND_PATH)));
    await assertFails(uploadBytes(
      ref(blindStorage as any, BLIND_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));
  });

  it('a leitura NÃO é pública (diferente das pastas de vitrine da regra genérica)', async () => {
    const ownerStorage = env.authenticatedContext('owner').storage();
    await assertSucceeds(uploadBytes(
      ref(ownerStorage as any, HASH_PATH),
      WEBP_BYTES,
      { contentType: 'image/webp' },
    ));

    // Sem o bloco dedicado, a pasta cairia fora da allowlist da regra
    // genérica; com ele, a leitura continua restrita ao tenant.
    const otherTenantStorage = env.authenticatedContext('stranger').storage();
    await assertFails(getBytes(ref(otherTenantStorage as any, HASH_PATH)));
    expect(HASH_PATH).toMatch(/^users\/owner\/whatsapp-notices\/[a-f0-9]{64}\.webp$/);
  });
});
