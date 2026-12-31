import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { doc, updateDoc } from 'firebase/firestore';

const projectId = 'demo-luisices-review';
const env = await initializeTestEnvironment({
  projectId,
  firestore: {
    host: '127.0.0.1',
    port: 8080,
    rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
  },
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
  await assertFails(updateDoc(doc(db, 'storeProducts/p1'), { images: [] }));

  const response = await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${projectId}:ruleCoverage`);
  if (!response.ok) throw new Error(`ruleCoverage retornou HTTP ${response.status}`);
  const { report } = await response.json();
  if (!Array.isArray(report)) throw new Error('O relatório do Emulator não contém a árvore de expressões.');

  let evaluatedExpressionNodes = 0;
  const visit = (node) => {
    if (Array.isArray(node.values)) {
      evaluatedExpressionNodes += node.values.reduce((sum, value) => sum + value.count, 0);
    }
    for (const child of node.children || []) visit(child);
  };
  report.forEach(visit);
  console.log(JSON.stringify({
    operation: 'update autenticado de storeProducts.images, negado por Rules',
    evaluatedExpressionNodes,
    documentedLimit: 1000,
    withinLimit: evaluatedExpressionNodes < 1000,
  }, null, 2));
  if (evaluatedExpressionNodes >= 1000) throw new Error('A operação excedeu o teto de avaliações CEL.');
} finally {
  await env.cleanup();
}
