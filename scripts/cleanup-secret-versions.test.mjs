import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSecretVersionCleanup } from './cleanup-secret-versions.mjs';

function makeVersion(num, state) {
  return {
    name: `projects/123/secrets/ALEXA_IDENTITY_HMAC_KEY/versions/${num}`,
    state,
    createTime: `2026-12-28T00:00:0${num % 10}Z`,
  };
}

test('maior ENABLED igual ao maior número preserva só ela e destrói o resto', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(8, 'DISABLED'),
    makeVersion(10, 'ENABLED'),
    makeVersion(9, 'ENABLED'),
  ]);

  assert.deepEqual(
    plan.preservedVersions.map((v) => v.versionNumber),
    [10],
  );
  assert.deepEqual(
    plan.preservedActiveVersions.map((v) => v.versionNumber),
    [10],
  );
  assert.deepEqual(
    plan.obsoleteVersions.map((v) => v.versionNumber),
    [9, 8],
  );
  assert.equal(plan.latestDivergesFromEnabled, false);
});

test('maior número DISABLED acima da maior ENABLED preserva ambas e sinaliza divergência', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(122, 'ENABLED'),
    makeVersion(124, 'DISABLED'),
    makeVersion(123, 'ENABLED'),
  ]);

  assert.deepEqual(
    plan.preservedVersions.map((v) => v.versionNumber),
    [124, 123],
  );
  assert.deepEqual(
    plan.preservedActiveVersions.map((v) => v.versionNumber),
    [124, 123],
  );
  assert.deepEqual(
    plan.obsoleteVersions.map((v) => v.versionNumber),
    [122],
  );
  assert.equal(plan.latestDivergesFromEnabled, true);
});

test('maior número DESTROYED acima da maior ENABLED preserva ambas no plano e conta só a ativa', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(124, 'DESTROYED'),
    makeVersion(123, 'ENABLED'),
    makeVersion(122, 'DISABLED'),
  ]);

  assert.deepEqual(
    plan.preservedVersions.map((v) => v.versionNumber),
    [124, 123],
  );
  assert.deepEqual(
    plan.preservedActiveVersions.map((v) => v.versionNumber),
    [123],
  );
  assert.deepEqual(
    plan.obsoleteVersions.map((v) => v.versionNumber),
    [122],
  );
  assert.equal(plan.latestDivergesFromEnabled, true);
});

test('todas as versões destruídas não tem nada a preservar nem destruir', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(5, 'DESTROYED'),
    makeVersion(4, 'DESTROYED'),
  ]);

  assert.deepEqual(plan.preservedVersions, []);
  assert.deepEqual(plan.preservedActiveVersions, []);
  assert.deepEqual(plan.obsoleteVersions, []);
  assert.equal(plan.latestDivergesFromEnabled, false);
});

test('apenas versões DISABLED preserva a de maior número', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(4, 'DISABLED'),
    makeVersion(5, 'DISABLED'),
  ]);

  assert.deepEqual(
    plan.preservedVersions.map((v) => v.versionNumber),
    [5],
  );
  assert.deepEqual(
    plan.obsoleteVersions.map((v) => v.versionNumber),
    [4],
  );
  assert.equal(plan.latestDivergesFromEnabled, false);
  assert.equal(plan.fallbackDisabledVersion, null);
});

test('maior número DESTROYED sem nenhuma ENABLED preserva a maior DISABLED recuperável (P1 PR #450)', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(3, 'DESTROYED'),
    makeVersion(2, 'DISABLED'),
    makeVersion(1, 'DISABLED'),
  ]);

  assert.deepEqual(
    plan.preservedVersions.map((v) => v.versionNumber),
    [3, 2],
  );
  assert.deepEqual(
    plan.preservedActiveVersions.map((v) => v.versionNumber),
    [2],
  );
  assert.deepEqual(
    plan.obsoleteVersions.map((v) => v.versionNumber),
    [1],
  );
  assert.equal(plan.fallbackDisabledVersion?.versionNumber, 2);
  assert.equal(plan.latestDivergesFromEnabled, false);
});

test('maior número DESTROYED com ENABLED presente não ativa fallback DISABLED', () => {
  const plan = planSecretVersionCleanup([
    makeVersion(3, 'DESTROYED'),
    makeVersion(2, 'ENABLED'),
    makeVersion(1, 'DISABLED'),
  ]);

  assert.deepEqual(
    plan.preservedVersions.map((v) => v.versionNumber),
    [3, 2],
  );
  assert.deepEqual(
    plan.preservedActiveVersions.map((v) => v.versionNumber),
    [2],
  );
  assert.deepEqual(
    plan.obsoleteVersions.map((v) => v.versionNumber),
    [1],
  );
  assert.equal(plan.fallbackDisabledVersion, null);
  assert.equal(plan.latestDivergesFromEnabled, true);
});
