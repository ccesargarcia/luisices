import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectLatestSecretVersion } from './sync-secrets-safe.mjs';

const SECRET_PATH = 'projects/luisices-dev/secrets/GEMINI_API_KEY';
const HEADERS = { Authorization: 'Bearer fake-token', Accept: 'application/json' };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function encode(value) {
  return Buffer.from(value, 'utf-8').toString('base64');
}

test('ENABLED com valor igual retorna skip sem consultar metadata', async () => {
  const calls = [];
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-igual',
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonResponse({ payload: { data: encode('segredo-igual') } });
    },
  });

  assert.deepEqual(res, { action: 'skip' });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/versions\/latest:access$/);
});

test('ENABLED com valor diferente retorna add (changed)', async () => {
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async () => jsonResponse({ payload: { data: encode('segredo-antigo') } }),
  });

  assert.deepEqual(res, { action: 'add', reason: 'changed' });
});

test('DESTROYED (400 no :access + GET versions/latest DESTROYED) retorna add para auto-cura', async () => {
  const calls = [];
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith('/versions/latest:access')) {
        return jsonResponse({ error: { code: 400, status: 'FAILED_PRECONDITION' } }, 400);
      }
      if (url.endsWith('/versions/latest')) {
        return jsonResponse({ name: `${SECRET_PATH}/versions/173`, state: 'DESTROYED' });
      }
      throw new Error(`URL inesperada: ${url}`);
    },
  });

  assert.deepEqual(res, {
    action: 'add',
    reason: 'latest-unavailable',
    state: 'DESTROYED',
    versionName: '173',
  });
  assert.equal(calls.length, 2);
});

test('DISABLED (400 no :access + GET versions/latest DISABLED) retorna add para auto-cura', async () => {
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async (url) => {
      if (url.endsWith('/versions/latest:access')) {
        return jsonResponse({ error: { code: 400, status: 'FAILED_PRECONDITION' } }, 400);
      }
      if (url.endsWith('/versions/latest')) {
        return jsonResponse({ name: `${SECRET_PATH}/versions/124`, state: 'DISABLED' });
      }
      throw new Error(`URL inesperada: ${url}`);
    },
  });

  assert.deepEqual(res, {
    action: 'add',
    reason: 'latest-unavailable',
    state: 'DISABLED',
    versionName: '124',
  });
});

test('403 no :access continua falhando sem mascarar erro de permissão', async () => {
  const calls = [];
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonResponse({ error: { code: 403, status: 'PERMISSION_DENIED' } }, 403);
    },
  });

  assert.equal(res.action, 'fail');
  assert.equal(res.status, 403);
  assert.equal(calls.length, 1);
});

test('500 no :access continua falhando', async () => {
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async () => new Response('Internal error', { status: 500 }),
  });

  assert.equal(res.action, 'fail');
  assert.equal(res.status, 500);
});

test('400 no :access com metadata ENABLED continua falhando', async () => {
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async (url) => {
      if (url.endsWith('/versions/latest:access')) {
        return new Response('Bad request', { status: 400 });
      }
      return jsonResponse({ name: `${SECRET_PATH}/versions/10`, state: 'ENABLED' });
    },
  });

  assert.equal(res.action, 'fail');
  assert.equal(res.status, 400);
});

test('404 no :access retorna add (missing)', async () => {
  const res = await inspectLatestSecretVersion({
    secretPath: SECRET_PATH,
    headers: HEADERS,
    trimmedValue: 'segredo-novo',
    fetchImpl: async () => new Response('Not found', { status: 404 }),
  });

  assert.deepEqual(res, { action: 'add', reason: 'missing' });
});
