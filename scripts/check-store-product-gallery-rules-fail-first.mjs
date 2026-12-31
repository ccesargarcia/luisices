import { readFileSync } from 'node:fs';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, updateDoc } from 'firebase/firestore';

const projectId = 'demo-luisices-review';
const source = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const mutant = source.replace(
  /function galleryFieldsUnchanged\(\) \{[\s\S]*?\n      \}/,
  'function galleryFieldsUnchanged() { return true; }',
);
if (mutant === source) throw new Error('Não foi possível aplicar a mutation fail-first em memória.');

const env = await initializeTestEnvironment({
  projectId,
  firestore: { host: '127.0.0.1', port: 8080, rules: mutant },
});

try {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('userProfiles/editor').set({
      role: 'funcionario',
      active: true,
      permissions: { storeProducts: { edit: true } },
    });
    await db.doc('storeProducts/p1').set({
      name: 'Produto',
      price: 10,
      imageUrl: 'https://cdn.luisices.com.br/store/products/one.webp',
      images: [{ id: 'one', url: 'https://cdn.luisices.com.br/store/products/one.webp', storagePath: null }],
      galleryRevision: 1,
    });
  });

  const db = env.authenticatedContext('editor', { auth_time: 100 }).firestore();
  let regressionAssertionDetectedMutation = false;
  try {
    await assertFails(updateDoc(doc(db, 'storeProducts/p1'), { images: [] }));
  } catch (error) {
    if (!String(error?.message || error).includes('Expected request to fail')) throw error;
    regressionAssertionDetectedMutation = true;
  }
  if (!regressionAssertionDetectedMutation) {
    throw new Error('A assertion de bloqueio não detectou a mutation permissiva.');
  }
  console.log('FAIL-FIRST confirmado: a assertion de bloqueio detectou a mutation permissiva em memória.');
} finally {
  await env.cleanup();
}
