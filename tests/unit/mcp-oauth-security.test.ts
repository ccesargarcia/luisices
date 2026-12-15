import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateS256Challenge,
  createManualOAuthClient,
  disableOAuthClient,
  getEffectiveClientScopes,
  getEffectiveUserScopes,
  handleOAuthAuthorize,
  handleOAuthConsentInfo,
  handleOAuthRegister,
  handleOAuthToken,
  isExpiredUnusedManualClient,
  listOAuthClientsForUser,
  resolveOwnerTenantId,
  validateOAuthAccessToken,
} from '../../functions/mcp/oauth.js';
import { buildBearerChallenge, executeScopedToolByName } from '../../functions/mcp/endpoint.js';
import { clearMcpAuthCache, hashApiKey, validateMcpRequest } from '../../functions/mcp/auth.js';
import { COLLECTIONS, MCP_SCOPES } from '../../functions/mcp/constants.js';
import { createHash } from 'node:crypto';

type Stored = Record<string, any>;

class MemoryFirestore {
  records = new Map<string, Stored>();
  tail: Promise<unknown> = Promise.resolve();

  docRef(name: string, id: string) {
    const key = `${name}/${id}`;
    return {
      key,
      id,
      get: async () => this.snapshot(key),
      set: async (data: Stored, options?: Stored) => {
        this.records.set(key, options?.merge ? { ...this.records.get(key), ...data } : { ...data });
      },
      update: async (data: Stored) => {
        const current = this.records.get(key);
        if (!current) throw new Error('missing document');
        this.records.set(key, { ...current, ...data });
      },
    };
  }

  querySnapshot(name: string, filters: Array<[string, unknown]>, limitCount?: number) {
    const docs = [...this.records.entries()]
      .filter(([key, value]) => key.startsWith(`${name}/`) && filters.every(([field, expected]) => value[field] === expected))
      .slice(0, limitCount)
      .map(([key, value]) => ({
        id: key.slice(name.length + 1),
        ref: this.docRef(name, key.slice(name.length + 1)),
        exists: true,
        data: () => ({ ...value }),
      }));
    return { docs, empty: docs.length === 0, size: docs.length };
  }

  collection(name: string) {
    const makeQuery = (filters: Array<[string, unknown]>, limitCount?: number): any => ({
      __query: { name, filters, limitCount },
      where: (field: string, _op: string, value: unknown) => makeQuery([...filters, [field, value]], limitCount),
      limit: (count: number) => makeQuery(filters, count),
      get: async () => this.querySnapshot(name, filters, limitCount),
    });
    return {
      doc: (id: string) => this.docRef(name, id),
      where: (field: string, op: string, value: unknown) => makeQuery([]).where(field, op, value),
      add: async (data: Stored) => {
        const id = `auto-${this.records.size}-${Math.random().toString(16).slice(2)}`;
        this.records.set(`${name}/${id}`, { ...data });
        return this.docRef(name, id);
      },
    };
  }

  batch() {
    const writes: Array<() => void> = [];
    return {
      set: (ref: { key: string }, data: Stored, options?: Stored) => writes.push(() => {
        this.records.set(ref.key, options?.merge ? { ...this.records.get(ref.key), ...data } : { ...data });
      }),
      update: (ref: { key: string }, data: Stored) => writes.push(() => {
        const current = this.records.get(ref.key);
        if (!current) throw new Error('missing document');
        this.records.set(ref.key, { ...current, ...data });
      }),
      commit: async () => { writes.forEach((apply) => apply()); },
    };
  }

  snapshot(key: string) {
    const value = this.records.get(key);
    return { exists: Boolean(value), data: () => value ? { ...value } : undefined };
  }

  async runTransaction<T>(work: (tx: any) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    const writes: Array<() => void> = [];
    const tx = {
      get: async (ref: any) => ref.__query
        ? this.querySnapshot(ref.__query.name, ref.__query.filters, ref.__query.limitCount)
        : this.snapshot(ref.key),
      create: (ref: { key: string }, data: Stored) => writes.push(() => {
        if (this.records.has(ref.key)) throw new Error('document already exists');
        this.records.set(ref.key, { ...data });
      }),
      set: (ref: { key: string }, data: Stored, options?: Stored) => writes.push(() => this.records.set(
        ref.key,
        options?.merge ? { ...this.records.get(ref.key), ...data } : { ...data },
      )),
      update: (ref: { key: string }, data: Stored) => writes.push(() => {
        const current = this.records.get(ref.key);
        if (!current) throw new Error('missing document');
        this.records.set(ref.key, { ...current, ...data });
      }),
    };
    try {
      const result = await work(tx);
      writes.forEach((apply) => apply());
      return result;
    } finally {
      release();
    }
  }
}

function response() {
  const res: any = { statusCode: 200, headers: {}, body: undefined, redirectUrl: undefined };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  res.send = (body: unknown) => { res.body = body; return res; };
  res.redirect = (code: number, url: string) => { res.statusCode = code; res.redirectUrl = url; return res; };
  res.setHeader = (key: string, value: string) => { res.headers[key] = value; return res; };
  return res;
}

const callback = 'https://chatgpt.com/aip/g-mcp/oauth/callback';
const devOrigin = 'https://api.dev.luisices.com.br';
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const employeePermissions = {
  mcpAccess: true,
  orders: { view: true, create: true, edit: true },
  customers: { view: true, create: true, edit: true },
  pricing: { view: true },
  whatsapp: { view: true },
  gallery: { view: true },
  reports: { view: true },
  users: { view: true },
};
const accessToken = (label: string) => `lui_oauth_at_${createHash('sha256').update(label).digest('hex')}`;
const refreshToken = (label: string) => `lui_oauth_rt_${createHash('sha256').update(label).digest('hex')}`;

const baseRequest = (clientId: string, extra = {}) => ({
  response_type: 'code', client_id: clientId, redirect_uri: callback,
  scope: 'orders:read', state: 'opaque-state', code_challenge: calculateS256Challenge(verifier),
  code_challenge_method: 'S256', resource: devOrigin, ...extra,
});

async function register(db: MemoryFirestore, redirectUris = [callback]) {
  const res = response();
  await handleOAuthRegister({ method: 'POST', body: { client_name: 'ChatGPT local test', redirect_uris: redirectUris }, ip: '127.0.0.1' } as any, res, db as any);
  return res;
}

async function registerClientId(db: MemoryFirestore) {
  const result = await register(db);
  expect(result.statusCode).toBe(201);
  expect(result.body.client_id).toMatch(/^client_[a-f0-9]{24}$/);
  return result.body.client_id as string;
}

async function seedValidAccess(db: MemoryFirestore, { userId, clientId, token, scopes, sessionId = `session-${userId}`, session = {}, tokenOrigin = devOrigin }: {
  userId: string; clientId: string; token: string; scopes?: string[]; sessionId?: string; session?: Stored;
  tokenOrigin?: string;
}) {
  await db.collection('oauthClients').doc(clientId).set({ enabled: true });
  await db.collection('oauthAccessTokens').doc(token).set({ accessToken: token, userId, clientId, sessionId, ...(scopes ? { scopes } : {}), iss: tokenOrigin, aud: tokenOrigin, authTime: Math.floor(Date.now() / 1000), expiresAt: Date.now() + 3600000 });
  await db.collection('oauthSessions').doc(sessionId).set({ userId, clientId, iss: devOrigin, aud: devOrigin, expiresAt: Date.now() + 3600000, active: true, revoked: false, ...session });
  await db.collection('userProfiles').doc(userId).set({
    role: 'funcionario', active: true,
    permissions: { ...employeePermissions, mcpScopes: scopes || [] },
  });
}

afterEach(() => vi.unstubAllEnvs());

async function beginAuthorization(db: MemoryFirestore, clientId: string, overrides = {}) {
  const res = response();
  await handleOAuthAuthorize({ method: 'GET', query: baseRequest(clientId, overrides), ip: '127.0.0.1' } as any, res, db as any, undefined as any);
  return res;
}

describe('Granular scope edge cases', () => {
  it.each([null, 'orders:read', {}, ['unknown:scope'], ['orders:read', 7]].map((configured) => ({ configured })))('blocks present invalid configuration: %j', ({ configured }) => {
    expect(getEffectiveUserScopes(['orders:create'], { role: 'funcionario', permissions: { mcpScopes: configured } })).toEqual([]);
    expect(getEffectiveUserScopes(['orders:create'], { role: 'funcionario', mcpScopes: configured })).toEqual([]);
  });

  it('never falls back to legacy scopes when primary configuration is present but invalid', () => {
    expect(getEffectiveUserScopes(['orders:create'], {
      role: 'admin', permissions: { mcpScopes: null }, mcpScopes: ['orders:create'],
    })).toEqual([]);
    expect(getEffectiveUserScopes(['orders:create'], { role: 'funcionario', permissions: { orders: { create: true } } })).toEqual(['orders:create']);
  });

  it.each([{ scopes: ['*'] }, { scopes: '*' }])('supports legacy static wildcard without granting administrative scopes to employees: %j', async ({ scopes }) => {
    clearMcpAuthCache();
    const db = new MemoryFirestore();
    const rawKey = 'lui_dev_wildcard_employee_test';
    await db.collection(COLLECTIONS.SETTINGS).doc(COLLECTIONS.SETTINGS_DOC_MCP).set({ enabled: true });
    await db.collection(COLLECTIONS.USERS).doc('wildcard-user').set({ role: 'funcionario', active: true, permissions: employeePermissions });
    await db.collection(COLLECTIONS.KEYS).doc(hashApiKey(rawKey)).set({
      keyId: 'wildcard-employee', userId: 'wildcard-user', enabled: true,
      ...(Array.isArray(scopes) ? { scopes } : { scope: scopes }),
    });
    const result = await validateMcpRequest({ headers: { authorization: `Bearer ${rawKey}` } } as any, db as any);
    expect(result.success).toBe(true);
    expect(result.keyData.scopes).toContain('orders:read');
    expect(result.keyData.scopes).not.toContain('financial:read');
    expect(result.keyData.scopes).not.toContain('team:read');
    expect(result.keyData.scopes).not.toContain('*');
  });

  it('restricts a wildcard key immediately as an admin profile changes, and blocks an empty list', async () => {
    clearMcpAuthCache();
    const db = new MemoryFirestore();
    const rawKey = 'lui_dev_wildcard_restriction_test';
    await db.collection(COLLECTIONS.SETTINGS).doc(COLLECTIONS.SETTINGS_DOC_MCP).set({ enabled: true });
    await db.collection(COLLECTIONS.KEYS).doc(hashApiKey(rawKey)).set({ keyId: 'wildcard-admin', userId: 'wildcard-admin-user', enabled: true, scopes: ['*'] });
    const profileRef = db.collection(COLLECTIONS.USERS).doc('wildcard-admin-user');
    await profileRef.set({ role: 'admin', active: true, permissions: { mcpAccess: true, mcpScopes: ['orders:read'] } });
    const request = { headers: { authorization: `Bearer ${rawKey}` } };
    const allowed = await validateMcpRequest(request as any, db as any);
    expect(allowed.success).toBe(true);
    expect(allowed.keyData.scopes).toEqual(['orders:read']);
    const executor = { executeCreateOrder: vi.fn() };
    await expect(executeScopedToolByName(executor as any, 'create_order', {}, allowed.scope, allowed.keyData.scopes)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(executor.executeCreateOrder).not.toHaveBeenCalled();
    await profileRef.update({ permissions: { mcpAccess: true, mcpScopes: [] } });
    const denied = await validateMcpRequest(request as any, db as any);
    expect(denied).toMatchObject({ success: false, status: 403, code: 'SCOPE_PERMISSION_DENIED' });
  });

  it('does not consume the authorization code or issue tokens when permissions disappear before exchange', async () => {
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    await db.collection(COLLECTIONS.USERS).doc('removed-before-exchange').set({
      role: 'funcionario', active: true, permissions: { ...employeePermissions, mcpScopes: [] },
    });
    const code = `lui_code_${'d'.repeat(48)}`;
    await db.collection('oauthAuthCodes').doc(code).set({
      clientId, redirectUri: callback, resource: devOrigin, userId: 'removed-before-exchange', authTime: Math.floor(Date.now() / 1000),
      scope: 'orders:create', codeChallenge: calculateS256Challenge(verifier), codeChallengeMethod: 'S256',
      issuer: devOrigin, used: false, expiresAt: Date.now() + 300000,
    });
    const denied = response();
    await handleOAuthToken({ method: 'POST', body: {
      grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback, code_verifier: verifier, resource: devOrigin,
    }, ip: 'synthetic-exchange' } as any, denied, db as any);
    expect(denied.statusCode).toBe(400);
    expect(denied.body.error).toBe('invalid_scope');
    expect(db.records.get(`oauthAuthCodes/${code}`).used).toBe(false);
    for (const collection of ['oauthAccessTokens', 'oauthRefreshTokens', 'oauthSessions']) {
      expect([...db.records.keys()].filter((key) => key.startsWith(`${collection}/`))).toHaveLength(0);
    }
  });
});

describe('OAuth authorization and client binding', () => {
  it('advertises protected-resource metadata in 401 challenges and omits invalid_token for missing credentials', () => {
    const missingCredentials = buildBearerChallenge(false, 'https://api.dev.luisices.com.br');
    expect(missingCredentials).toContain('resource_metadata="https://api.dev.luisices.com.br/.well-known/oauth-protected-resource"');
    expect(missingCredentials).not.toContain('invalid_token');
    expect(buildBearerChallenge(true, 'https://api.dev.luisices.com.br')).toContain('error="invalid_token"');
  });

  it('rejects missing/revoked Firebase proof and ignores client supplied identity without issuing a code', async () => {
    const db = new MemoryFirestore();
    const client = await register(db);
    expect(client.statusCode).toBe(201);
    expect(client.body.token_endpoint_auth_method).toBe('none');
    expect(client.body).not.toHaveProperty('client_secret');
    const clientId = client.body.client_id;
    const started = await beginAuthorization(db, clientId);
    const requestId = new URL(started.redirectUrl).searchParams.get('request_id')!;
    const noProof = response();
    await handleOAuthAuthorize({ method: 'POST', body: { request_id: requestId, uid: 'victim', email: 'known@example.test', password: 'wrong-password' }, headers: {}, ip: '127.0.0.1' } as any, noProof, db as any, (() => ({ verifyIdToken: async () => { throw new Error('expired/revoked'); } })) as any);
    expect(noProof.statusCode).toBe(401);
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthAuthCodes/'))).toHaveLength(0);

    const invalidProof = response();
    await handleOAuthAuthorize({ method: 'POST', body: { request_id: requestId, uid: 'victim', email: 'known@example.test' }, headers: { authorization: 'Bearer invalid-id-token' }, ip: '127.0.0.1' } as any, invalidProof, db as any, (() => ({ verifyIdToken: async () => { throw new Error('invalid'); } })) as any);
    expect(invalidProof.statusCode).toBe(401);
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthAuthCodes/'))).toHaveLength(0);
  });

  it.each([
    { uid: 'disabled-user', profile: { active: false, permissions: { mcpAccess: true } } },
    { uid: 'mcp-denied-user', profile: { active: true, permissions: { mcpAccess: false } } },
  ])('rejects an authenticated inactive or MCP-disabled profile without issuing a code: $uid', async ({ uid, profile }) => {
    const db = new MemoryFirestore();
    const client = await register(db);
    const started = await beginAuthorization(db, client.body.client_id);
    const requestId = new URL(started.redirectUrl).searchParams.get('request_id')!;
    await db.collection('userProfiles').doc(uid).set({ email: `${uid}@example.test`, role: 'funcionario', ...profile });
    const denied = response();
    await handleOAuthAuthorize({ method: 'POST', body: { request_id: requestId }, headers: { authorization: 'Bearer valid-id-token' }, ip: '127.0.0.1' } as any, denied, db as any, (() => ({ verifyIdToken: async () => ({ uid, email: `${uid}@example.test`, auth_time: Math.floor(Date.now() / 1000) }) })) as any);
    expect(denied.statusCode).toBe(403);
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthAuthCodes/'))).toHaveLength(0);
  });

  it('validates exact registered callbacks and rejects unknown clients and insecure registration callbacks', async () => {
    const db = new MemoryFirestore();
    const badRegistration = await register(db, ['http://attacker.example/callback']);
    expect(badRegistration.statusCode).toBe(400);
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthClients/'))).toHaveLength(0);
    const client = await register(db);
    const legacyInternal = await beginAuthorization(db, 'chatgpt-mcp');
    expect(legacyInternal.statusCode).toBe(303);
    const rejectedLegacyCallback = await beginAuthorization(db, 'chatgpt-mcp', { redirect_uri: 'https://attacker.example/callback' });
    expect(rejectedLegacyCallback.statusCode).toBe(400);
    const unknown = await beginAuthorization(db, 'unregistered-client');
    expect(unknown.statusCode).toBe(400);
    const prefixCallback = await beginAuthorization(db, client.body.client_id, { redirect_uri: `${callback}.attacker.invalid` });
    expect(prefixCallback.statusCode).toBe(400);
    const insecure = await beginAuthorization(db, client.body.client_id, { redirect_uri: 'http://chatgpt.com/aip/g-mcp/oauth/callback' });
    expect(insecure.statusCode).toBe(400);
    const unknownScope = await beginAuthorization(db, client.body.client_id, { scope: 'orders:read admin:all' });
    expect(unknownScope.statusCode).toBe(400);
  });

  it('issues authorization only to the verified UID and trades a code once under concurrent requests', async () => {
    const db = new MemoryFirestore();
    const client = await register(db);
    const clientId = client.body.client_id;
    const started = await beginAuthorization(db, clientId, { scope: 'orders:read orders:draft', resource: devOrigin });
    const requestId = new URL(started.redirectUrl).searchParams.get('request_id')!;
    await db.collection('userProfiles').doc('verified-user').set({ email: 'verified@example.test', role: 'funcionario', active: true, permissions: { ...employeePermissions, mcpScopes: ['orders:read', 'orders:draft'] } });
    const authorized = response();
    await handleOAuthAuthorize({ method: 'POST', body: { request_id: requestId, client_id: 'attacker-client', redirect_uri: 'https://evil.invalid', scope: 'orders:create', uid: 'other-user', email: 'other@example.test' }, headers: { authorization: 'Bearer firebase-id-token' }, ip: '127.0.0.1' } as any, authorized, db as any, (() => ({ verifyIdToken: async () => ({ uid: 'verified-user', email: 'verified@example.test', auth_time: Math.floor(Date.now() / 1000) }) })) as any);
    expect(authorized.statusCode).toBe(200);
    const code = new URL(authorized.body.redirect_uri).searchParams.get('code')!;
    expect(db.records.get(`oauthAuthCodes/${code}`)).toMatchObject({ userId: 'verified-user', clientId, redirectUri: callback, resource: devOrigin, scope: 'orders:read orders:draft' });

    const codeDoc = db.records.get(`oauthAuthCodes/${code}`)!;
    const wrongResource = response();
    await handleOAuthToken({ method: 'POST', body: { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback, code_verifier: verifier, resource: `${devOrigin}/other` }, ip: '127.0.0.2' } as any, wrongResource, db as any);
    expect(wrongResource.statusCode).toBe(400);
    const exchange = () => {
      const res = response();
      return handleOAuthToken({ method: 'POST', body: { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback, code_verifier: verifier, resource: devOrigin }, ip: '127.0.0.2' } as any, res, db as any).then(() => res);
    };
    const results = await Promise.all([exchange(), exchange()]);
    expect(results.filter((item) => item.statusCode === 200)).toHaveLength(1);
    expect(results.filter((item) => item.statusCode !== 200)).toHaveLength(1);
    expect(db.records.get(`oauthAuthCodes/${code}`)?.used).toBe(true);
    expect(codeDoc.userId).toBe('verified-user');
  });

  it('does not issue a code granting administrative scopes to an ordinary user', async () => {
    const db = new MemoryFirestore();
    const client = await register(db);
    const started = await beginAuthorization(db, client.body.client_id, { scope: 'financial:read' });
    const requestId = new URL(started.redirectUrl).searchParams.get('request_id')!;
    await db.collection('userProfiles').doc('ordinary-user').set({ role: 'funcionario', active: true, permissions: { mcpAccess: true } });
    const denied = response();
    await handleOAuthAuthorize({ method: 'POST', body: { request_id: requestId }, headers: { authorization: 'Bearer valid-id-token' }, ip: '127.0.0.1' } as any, denied, db as any, (() => ({ verifyIdToken: async () => ({ uid: 'ordinary-user', auth_time: Math.floor(Date.now() / 1000) }) })) as any);
    expect(denied.statusCode).toBe(403);
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthAuthCodes/'))).toHaveLength(0);
  });

  it('rejects callback/client substitutions and keeps refresh tokens bound to their original client and scopes', async () => {
    const db = new MemoryFirestore();
    const a = await register(db);
    const b = await register(db, ['https://example.test/callback']);
    await db.collection('userProfiles').doc('user-a').set({ email: 'a@example.test', role: 'funcionario', active: true, permissions: { ...employeePermissions, mcpScopes: ['orders:read'] } });
    const code = `lui_code_${'e'.repeat(48)}`;
    await db.collection('oauthAuthCodes').doc(code).set({ code, clientId: a.body.client_id, redirectUri: callback, resource: devOrigin, userId: 'user-a', authTime: Math.floor(Date.now() / 1000), scope: 'orders:read', codeChallenge: calculateS256Challenge(verifier), codeChallengeMethod: 'S256', issuer: 'https://api.dev.luisices.com.br', used: false, expiresAt: Date.now() + 300000 });
    for (const payload of [
      { client_id: b.body.client_id, redirect_uri: callback },
      { client_id: a.body.client_id, redirect_uri: 'https://chatgpt.com/aip/g-mcp/oauth/callback.evil' },
    ]) {
      const denied = response();
      await handleOAuthToken({ method: 'POST', body: { grant_type: 'authorization_code', code, code_verifier: verifier, resource: devOrigin, ...payload }, ip: '127.0.0.3' } as any, denied, db as any);
      expect(denied.statusCode).toBe(400);
    }
    const exchanged = response();
    await handleOAuthToken({ method: 'POST', body: { grant_type: 'authorization_code', code, client_id: a.body.client_id, redirect_uri: callback, code_verifier: verifier, resource: devOrigin }, ip: '127.0.0.3' } as any, exchanged, db as any);
    expect(exchanged.statusCode).toBe(200);
    expect(exchanged.body.scope).toBe('orders:read');
    const wrongRefreshClient = response();
    await handleOAuthToken({ method: 'POST', body: { grant_type: 'refresh_token', refresh_token: exchanged.body.refresh_token, client_id: b.body.client_id, resource: devOrigin }, ip: '127.0.0.3' } as any, wrongRefreshClient, db as any);
    expect(wrongRefreshClient.statusCode).toBe(400);
    const refreshed = response();
    await handleOAuthToken({ method: 'POST', body: { grant_type: 'refresh_token', refresh_token: exchanged.body.refresh_token, client_id: a.body.client_id, resource: devOrigin }, ip: '127.0.0.3' } as any, refreshed, db as any);
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body.scope).toBe('orders:read');
    expect(refreshed.body.refresh_token).not.toBe(exchanged.body.refresh_token);
  });

  it('does not expand read, draft, or absent scopes and never calls a write executor without orders:create', async () => {
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    const fixtures = [
      { uid: 'reader', scopes: ['orders:read'] },
      { uid: 'drafter', scopes: ['orders:draft'] },
      { uid: 'legacy-no-scope', scopes: undefined },
    ];
    const validResults = [];
    for (const fixture of fixtures) {
      const token = accessToken(fixture.uid);
      await seedValidAccess(db, { userId: fixture.uid, clientId, token, scopes: fixture.scopes });
      const result = await validateOAuthAccessToken(token, db as any);
      expect(result.success).toBe(true);
      if (result.success) validResults.push(result);
    }
    expect(validResults.map((result: any) => result.keyData.scopes)).toEqual([['orders:read'], ['orders:draft'], []]);
    const executor = { executeCreateOrder: vi.fn() } as any;
    for (const valid of validResults as any[]) await expect(executeScopedToolByName(executor, 'create_order', {}, { uid: valid.keyData.userId }, valid.keyData.scopes)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(executor.executeCreateOrder).not.toHaveBeenCalled();
  });

  it('applies a Firestore shared hourly limit to OAuth calls per user', async () => {
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    const tokenA = accessToken('rate-test-a');
    const tokenB = accessToken('rate-test-b');
    const refreshTokenValue = refreshToken('rate-test');
    await seedValidAccess(db, { userId: 'rate-user', clientId, token: tokenA, scopes: ['orders:read'], sessionId: 'rate-session-a' });
    await seedValidAccess(db, { userId: 'rate-user', clientId, token: tokenB, scopes: ['orders:read'], sessionId: 'rate-session-b' });
    await db.collection('oauthSessions').doc('rate-session-a').update({ accessToken: tokenA, refreshToken: refreshTokenValue });
    await db.collection('oauthRefreshTokens').doc(refreshTokenValue).set({ refreshToken: refreshTokenValue, accessToken: tokenA, sessionId: 'rate-session-a', clientId, userId: 'rate-user', resource: devOrigin, authTime: Math.floor(Date.now() / 1000), scope: 'orders:read', scopes: ['orders:read'], iss: devOrigin, aud: devOrigin, expiresAt: Date.now() + 3600000, revoked: false });
    let last: any;
    for (let i = 0; i < 120; i += 1) last = await validateOAuthAccessToken(i % 2 ? tokenA : tokenB, db as any);
    expect(last.success).toBe(true);
    const refreshed = response();
    await handleOAuthToken({ method: 'POST', body: { grant_type: 'refresh_token', refresh_token: refreshTokenValue, client_id: clientId, resource: devOrigin }, ip: '127.0.0.4' } as any, refreshed, db as any);
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body.access_token).not.toBe(tokenA);
    const afterRenewal = await validateOAuthAccessToken(refreshed.body.access_token, db as any);
    expect(afterRenewal).toMatchObject({ success: false, status: 429, code: 'RATE_LIMIT_EXCEEDED' });
  });

  it.each([
    ['development', 'https://api.dev.luisices.com.br'],
    ['production', 'https://api.luisices.com.br'],
  ])('accepts matching token and session environments for %s', async (project, origin) => {
    vi.stubEnv('GCLOUD_PROJECT', project === 'production' ? 'papelaria-dashboard' : 'luisices-dev');
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    const token = accessToken(project);
    await seedValidAccess(db, { userId: project, clientId, token, scopes: ['orders:read'], tokenOrigin: origin, session: { iss: origin, aud: origin } });
    const result = await validateOAuthAccessToken(token, db as any);
    expect(result.success).toBe(true);
  });

  it.each([
    ['issuer from another environment', { iss: 'https://api.luisices.com.br' }, 'INVALID_SESSION_ISSUER'],
    ['audience from another environment', { aud: 'https://api.luisices.com.br' }, 'INVALID_SESSION_AUDIENCE'],
    ['missing issuer', { iss: undefined }, 'INVALID_SESSION_ISSUER'],
    ['missing audience', { aud: undefined }, 'INVALID_SESSION_AUDIENCE'],
    ['revoked session', { revoked: true }, 'SESSION_REVOKED'],
    ['expired session', { expiresAt: Date.now() - 1 }, 'SESSION_REVOKED'],
    ['different user', { userId: 'other-user' }, 'SESSION_REVOKED'],
    ['different client', { clientId: 'client_000000000000000000000000' }, 'SESSION_REVOKED'],
  ])('rejects a session with %s', async (_label, override, code) => {
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    const token = accessToken('session-environment');
    await seedValidAccess(db, { userId: 'session-user', clientId, token, scopes: ['orders:read'], session: override as Stored });
    const result = await validateOAuthAccessToken(token, db as any);
    expect(result).toMatchObject({ success: false, status: 401, code });
  });
});

describe('OAuth dynamic client registration metadata (RFC 7591)', () => {
  const registerWith = async (db: MemoryFirestore, body: Stored) => {
    const res = response();
    await handleOAuthRegister({ method: 'POST', body, ip: '127.0.0.1' } as any, res, db as any);
    return res;
  };

  it('accepts standard metadata from a generic MCP client and echoes the normalized scope', async () => {
    const db = new MemoryFirestore();
    const result = await registerWith(db, {
      client_name: 'Generic MCP Client',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'orders:read  orders:read customers:read',
      client_uri: 'https://example.com',
      logo_uri: 'https://example.com/logo.png',
      contacts: ['dev@example.com'],
      tos_uri: 'https://example.com/terms',
      policy_uri: 'https://example.com/privacy',
      software_id: 'generic-mcp-client',
      software_version: '1.2.3',
      application_type: 'web',
    });
    expect(result.statusCode).toBe(201);
    expect(result.body.client_id).toMatch(/^client_[a-f0-9]{24}$/);
    expect(result.body.scope).toBe('orders:read customers:read');
    const stored = db.records.get(`oauthClients/${result.body.client_id}`);
    expect(stored?.scope).toBe('orders:read customers:read');
    // Informative metadata is validated but not persisted.
    expect(stored).not.toHaveProperty('client_uri');
    expect(stored).not.toHaveProperty('contacts');
  });

  it('atribui todos os escopos suportados quando o registro omite scope', async () => {
    const db = new MemoryFirestore();
    const result = await registerWith(db, {
      client_name: 'Muse',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    const allScopes = Object.values(MCP_SCOPES).map((scope: any) => scope.id).join(' ');
    expect(result.statusCode).toBe(201);
    expect(result.body.scope).toBe(allScopes);
    expect(db.records.get(`oauthClients/${result.body.client_id}`)?.scope).toBe(allScopes);
  });

  it('rejects a scope outside the allowed set', async () => {
    const db = new MemoryFirestore();
    const result = await registerWith(db, {
      client_name: 'Generic MCP Client',
      redirect_uris: [callback],
      scope: 'orders:read unknown:scope',
    });
    expect(result.statusCode).toBe(400);
    expect(result.body.error).toBe('invalid_client_metadata');
  });

  it('rejects a non-HTTPS client_uri', async () => {
    const db = new MemoryFirestore();
    const result = await registerWith(db, {
      client_name: 'Generic MCP Client',
      redirect_uris: [callback],
      client_uri: 'http://example.com/mcp-client',
    });
    expect(result.statusCode).toBe(400);
    expect(result.body.error).toBe('invalid_client_metadata');
  });

  it('keeps rejecting unknown metadata fields', async () => {
    const db = new MemoryFirestore();
    const result = await registerWith(db, {
      client_name: 'Generic MCP Client',
      redirect_uris: [callback],
      unexpected_field: 'value',
    });
    expect(result.statusCode).toBe(400);
    expect(result.body.error).toBe('invalid_client_metadata');
  });
});

describe('Autosserviço de integrações OAuth (clientes manuais)', () => {
  const adminProfile = { role: 'admin', active: true, email: 'admin@example.test', permissions: { mcpAccess: true, mcpScopes: ['orders:read', 'orders:create', 'customers:read', 'financial:read'] } };
  const userProfile = { role: 'user', active: true, email: 'user@example.test', permissions: { ...employeePermissions, mcpScopes: ['orders:read', 'orders:create', 'customers:read'] } };
  const employeeProfile = { role: 'funcionario', active: true, createdBy: 'owner-1', email: 'emp@example.test', permissions: { ...employeePermissions, mcpScopes: ['orders:read'] } };
  const manualInput = { clientName: 'Muse', redirectUri: 'https://agent.meta.ai/api/hatch/oauth/callback', scopes: ['orders:read'] };

  async function consent(db: MemoryFirestore, clientId: string, uid: string, profile: Stored, scope = 'orders:read') {
    await db.collection('userProfiles').doc(uid).set(profile);
    const started = await beginAuthorization(db, clientId, { scope });
    if (started.statusCode !== 303) return started;
    const requestId = new URL(started.redirectUrl).searchParams.get('request_id')!;
    const res = response();
    await handleOAuthAuthorize(
      { method: 'POST', body: { request_id: requestId }, headers: { authorization: 'Bearer proof' }, ip: '127.0.0.1' } as any,
      res,
      db as any,
      (() => ({ verifyIdToken: async () => ({ uid, email: profile.email, auth_time: Math.floor(Date.now() / 1000) }) })) as any,
    );
    return res;
  }

  it('cria cliente manual vinculado ao usuário com expiração de 30 dias e auditoria', async () => {
    const db = new MemoryFirestore();
    const before = Date.now();
    const client = await createManualOAuthClient(db as any, { uid: 'admin-1', profile: adminProfile, ...manualInput });
    expect(client.clientId).toMatch(/^client_[a-f0-9]{24}$/);
    expect(client).toMatchObject({ clientName: 'Muse', origin: 'manual', enabled: true, scopes: ['orders:read'], state: 'active' });
    expect(client.expiresAt).toBeGreaterThanOrEqual(before + 30 * 24 * 3600 * 1000);
    const stored = db.records.get(`oauthClients/${client.clientId}`)!;
    expect(stored).toMatchObject({
      ownerUserId: 'admin-1', ownerTenantId: 'admin-1', createdBy: 'admin-1',
      origin: 'manual', scope: 'orders:read', enabled: true,
    });
    expect(stored).not.toHaveProperty('lastAuthorizedAt');
    const audit = [...db.records.entries()].filter(([key]) => key.startsWith('mcpAuditLogs/')).map(([, value]) => value);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ event: 'oauth_client_create', callerUid: 'admin-1', clientId: client.clientId, scopes: ['orders:read'] });
    expect(JSON.stringify(audit[0])).not.toContain('lui_oauth');
  });

  it('resolve tenant do funcionário pelo createdBy/invitedBy e dos demais pelo próprio uid', () => {
    expect(resolveOwnerTenantId('emp-1', employeeProfile)).toBe('owner-1');
    expect(resolveOwnerTenantId('emp-2', { role: 'funcionario', invitedBy: 'owner-2' })).toBe('owner-2');
    expect(resolveOwnerTenantId('emp-3', { role: 'funcionario' })).toBe('emp-3');
    expect(resolveOwnerTenantId('user-1', userProfile)).toBe('user-1');
    expect(resolveOwnerTenantId('admin-1', adminProfile)).toBe('admin-1');
  });

  it('funcionário gera cliente somente dentro do permissionamento', async () => {
    const db = new MemoryFirestore();
    const client = await createManualOAuthClient(db as any, { uid: 'emp-1', profile: employeeProfile, ...manualInput });
    expect(db.records.get(`oauthClients/${client.clientId}`)).toMatchObject({ ownerUserId: 'emp-1', ownerTenantId: 'owner-1' });
    await expect(createManualOAuthClient(db as any, {
      uid: 'emp-1', profile: employeeProfile, ...manualInput, scopes: ['orders:create'],
    })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it.each([
    ['sem autenticação', { uid: undefined, profile: userProfile }, 'unauthenticated'],
    ['perfil inativo', { uid: 'u1', profile: { ...userProfile, active: false } }, 'permission-denied'],
    ['perfil pausado', { uid: 'u1', profile: { ...userProfile, status: 'paused' } }, 'permission-denied'],
    ['mcpAccess false', { uid: 'u1', profile: { ...userProfile, permissions: { ...userProfile.permissions, mcpAccess: false } } }, 'permission-denied'],
    ['admin com mcpAccess false', { uid: 'a1', profile: { ...adminProfile, permissions: { ...adminProfile.permissions, mcpAccess: false } } }, 'permission-denied'],
  ])('recusa criação: %s', async (_label, input, code) => {
    const db = new MemoryFirestore();
    await expect(createManualOAuthClient(db as any, { ...input, ...manualInput } as any)).rejects.toMatchObject({ code });
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthClients/'))).toHaveLength(0);
  });

  it('recusa escopo fora do perfil sem reduzir silenciosamente (CA-3)', async () => {
    const db = new MemoryFirestore();
    await expect(createManualOAuthClient(db as any, {
      uid: 'user-1', profile: userProfile, ...manualInput, scopes: ['orders:read', 'financial:read'],
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect([...db.records.keys()].filter((key) => key.startsWith('oauthClients/'))).toHaveLength(0);
  });

  it.each([
    'http://attacker.example/callback',
    'https://example.test/callback#fragmento',
    'https://user:pass@example.test/callback',
    'não-é-url',
  ])('recusa redirect inválido: %s', async (redirectUri) => {
    const db = new MemoryFirestore();
    await expect(createManualOAuthClient(db as any, {
      uid: 'user-1', profile: userProfile, ...manualInput, redirectUri,
    })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('aceita redirect loopback com porta e recusa nome/escopos inválidos', async () => {
    const db = new MemoryFirestore();
    const client = await createManualOAuthClient(db as any, {
      uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: 'http://localhost:8765/callback',
    });
    expect(client.redirectUris).toEqual(['http://localhost:8765/callback']);
    for (const patch of [
      { clientName: 'x'.repeat(121) },
      { clientName: '   ' },
      { scopes: [] },
      { scopes: ['orders:read', 'orders:read'] },
      { scopes: ['unknown:scope'] },
    ]) {
      await expect(createManualOAuthClient(db as any, {
        uid: 'user-1', profile: userProfile, ...manualInput, ...patch,
      })).rejects.toMatchObject({ code: 'invalid-argument' });
    }
  });

  it('aplica teto de 5 manuais ativos; desativar ou expirar libera vaga', async () => {
    const db = new MemoryFirestore();
    const created = [];
    for (let i = 0; i < 5; i += 1) {
      created.push(await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput, clientName: `Ferramenta ${i}` }));
    }
    await expect(createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput }))
      .rejects.toMatchObject({ code: 'resource-exhausted' });
    await disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId: created[0].clientId });
    await expect(createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput })).resolves.toBeTruthy();

    const expiredDb = new MemoryFirestore();
    for (let i = 0; i < 5; i += 1) {
      await expiredDb.collection('oauthClients').doc(`client_${String(i).padStart(24, '0')}`).set({
        clientId: `client_${String(i).padStart(24, '0')}`, ownerUserId: 'user-1', origin: 'manual',
        enabled: true, expiresAt: Date.now() - 1000, scope: 'orders:read', redirectUris: [callback],
      });
    }
    await expect(createManualOAuthClient(expiredDb as any, { uid: 'user-1', profile: userProfile, ...manualInput })).resolves.toBeTruthy();
  });

  it('aplica rate limit de 10 criações por hora por usuário', async () => {
    const db = new MemoryFirestore();
    for (let i = 0; i < 10; i += 1) {
      const client = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput });
      await disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId: client.clientId });
    }
    await expect(createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput }))
      .rejects.toMatchObject({ code: 'resource-exhausted', message: expect.stringContaining('Limite de criação') });
  });

  it('lista somente clientes do usuário, com origem e estado', async () => {
    const db = new MemoryFirestore();
    const mine = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput });
    await createManualOAuthClient(db as any, { uid: 'user-2', profile: userProfile, ...manualInput });
    await db.collection('oauthClients').doc('client_aaaaaaaaaaaaaaaaaaaaaaaa').set({
      clientId: 'client_aaaaaaaaaaaaaaaaaaaaaaaa', clientName: 'Dinâmico legado', ownerUserId: 'user-1',
      enabled: true, expiresAt: 0, redirectUris: [callback], createdAt: new Date().toISOString(),
    });
    await db.collection('oauthClients').doc('client_bbbbbbbbbbbbbbbbbbbbbbbb').set({
      clientId: 'client_bbbbbbbbbbbbbbbbbbbbbbbb', clientName: 'Expirado', ownerUserId: 'user-1', origin: 'manual',
      enabled: true, expiresAt: Date.now() - 1000, scope: 'orders:read', redirectUris: [callback],
    });
    const clients = await listOAuthClientsForUser(db as any, { uid: 'user-1', profile: userProfile });
    expect(clients.map((client) => client.clientId)).toContain(mine.clientId);
    expect(clients).toHaveLength(3);
    expect(clients.find((client) => client.clientName === 'Dinâmico legado')).toMatchObject({ origin: 'dynamic', state: 'active', scopes: [] });
    expect(clients.find((client) => client.clientName === 'Expirado')).toMatchObject({ origin: 'manual', state: 'expired' });
  });

  it('vincula cliente dinâmico no primeiro consentimento sem sobrescrever dono (RF-16)', async () => {
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    expect(db.records.get(`oauthClients/${clientId}`)).toMatchObject({ origin: 'dynamic', expiresAt: 0 });
    expect(db.records.get(`oauthClients/${clientId}`)).not.toHaveProperty('ownerUserId');

    const first = await consent(db, clientId, 'emp-1', employeeProfile);
    expect(first.statusCode).toBe(200);
    expect(db.records.get(`oauthClients/${clientId}`)).toMatchObject({
      ownerUserId: 'emp-1', ownerTenantId: 'owner-1', origin: 'dynamic',
    });
    expect(db.records.get(`oauthClients/${clientId}`)?.lastAuthorizedAt).toBeTruthy();

    const second = await consent(db, clientId, 'user-2', userProfile);
    expect(second.statusCode).toBe(200);
    expect(db.records.get(`oauthClients/${clientId}`)?.ownerUserId).toBe('emp-1');
    expect(await listOAuthClientsForUser(db as any, { uid: 'user-2', profile: userProfile })).toHaveLength(0);
    const mine = await listOAuthClientsForUser(db as any, { uid: 'emp-1', profile: employeeProfile });
    expect(mine.map((client) => client.clientId)).toEqual([clientId]);
  });

  it('teto de escopos do cliente vale no consentimento e no consent-info (RF-15)', async () => {
    const db = new MemoryFirestore();
    const client = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: callback });
    await db.collection('userProfiles').doc('user-1').set(userProfile);
    const started = await beginAuthorization(db, client.clientId, { scope: 'orders:read orders:create' });
    const requestId = new URL(started.redirectUrl).searchParams.get('request_id')!;
    const info = response();
    await handleOAuthConsentInfo(
      { query: { request_id: requestId }, headers: { authorization: 'Bearer proof' } } as any,
      info,
      db as any,
      (() => ({ verifyIdToken: async () => ({ uid: 'user-1', auth_time: Math.floor(Date.now() / 1000) }) })) as any,
    );
    expect(info.body.scopes).toEqual(['orders:read']);

    const authorized = await consent(db, client.clientId, 'user-1', userProfile, 'orders:read orders:create');
    expect(authorized.statusCode).toBe(200);
    const code = new URL(authorized.body.redirect_uri).searchParams.get('code')!;
    expect(db.records.get(`oauthAuthCodes/${code}`)?.scope).toBe('orders:read');
    // Primeiro uso limpa a expiração do manual.
    expect(db.records.get(`oauthClients/${client.clientId}`)).toMatchObject({ expiresAt: 0 });
    expect(db.records.get(`oauthClients/${client.clientId}`)?.lastAuthorizedAt).toBeTruthy();
  });

  it('authorize sem scope usa o teto registrado; dinâmico sem scope pede todos e o perfil limita', async () => {
    const db = new MemoryFirestore();
    // Dinâmico registrado sem scope: teto = todos os suportados.
    const dynamicId = await registerClientId(db);
    await db.collection('userProfiles').doc('user-1').set(userProfile);
    const startedDynamic = await beginAuthorization(db, dynamicId, { scope: undefined });
    expect(startedDynamic.statusCode).toBe(303);
    const dynamicRequestId = new URL(startedDynamic.redirectUrl).searchParams.get('request_id')!;
    const allScopes = Object.values(MCP_SCOPES).map((scope: any) => scope.id).join(' ');
    expect(db.records.get(`oauthAuthorizationRequests/${dynamicRequestId}`)?.scope).toBe(allScopes);
    const info = response();
    await handleOAuthConsentInfo(
      { query: { request_id: dynamicRequestId }, headers: { authorization: 'Bearer <redacted>' } } as any,
      info,
      db as any,
      (() => ({ verifyIdToken: async () => ({ uid: 'user-1', auth_time: Math.floor(Date.now() / 1000) }) })) as any,
    );
    // Efetivo continua limitado ao perfil, mesmo com teto completo.
    expect(info.body.scopes).toEqual(['orders:read', 'orders:create', 'customers:read']);

    // Manual somente leitura: authorize sem scope não expande além do teto.
    const manual = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: callback });
    const startedManual = await beginAuthorization(db, manual.clientId, { scope: undefined });
    expect(startedManual.statusCode).toBe(303);
    const manualRequestId = new URL(startedManual.redirectUrl).searchParams.get('request_id')!;
    expect(db.records.get(`oauthAuthorizationRequests/${manualRequestId}`)?.scope).toBe('orders:read');

    // Dinâmico legado sem scope gravado: sem teto, pede todos os suportados.
    const legacyId = `client_${'b'.repeat(24)}`;
    await db.collection('oauthClients').doc(legacyId).set({
      clientId: legacyId, clientName: 'Dinâmico legado', origin: 'dynamic', enabled: true,
      redirectUris: [callback], grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none', expiresAt: 0,
    });
    const startedLegacy = await beginAuthorization(db, legacyId, { scope: undefined });
    expect(startedLegacy.statusCode).toBe(303);
    const legacyRequestId = new URL(startedLegacy.redirectUrl).searchParams.get('request_id')!;
    expect(db.records.get(`oauthAuthorizationRequests/${legacyRequestId}`)?.scope).toBe(allScopes);

    // Scope explícito mínimo continua mínimo: nunca expandido.
    const startedExplicit = await beginAuthorization(db, dynamicId, { scope: 'orders:read' });
    const explicitRequestId = new URL(startedExplicit.redirectUrl).searchParams.get('request_id')!;
    expect(db.records.get(`oauthAuthorizationRequests/${explicitRequestId}`)?.scope).toBe('orders:read');
  });

  it('teto de escopos vale na emissão do token e recusa interseção vazia (RF-15)', async () => {
    const db = new MemoryFirestore();
    const client = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: callback });
    await db.collection('userProfiles').doc('user-1').set(userProfile);
    const code = `lui_code_${'a'.repeat(48)}`;
    await db.collection('oauthAuthCodes').doc(code).set({
      code, clientId: client.clientId, redirectUri: callback, resource: devOrigin, userId: 'user-1',
      authTime: Math.floor(Date.now() / 1000), scope: 'orders:read orders:create',
      codeChallenge: calculateS256Challenge(verifier), codeChallengeMethod: 'S256',
      issuer: devOrigin, used: false, expiresAt: Date.now() + 300000,
    });
    const exchanged = response();
    await handleOAuthToken({ method: 'POST', body: {
      grant_type: 'authorization_code', code, client_id: client.clientId, redirect_uri: callback,
      code_verifier: verifier, resource: devOrigin,
    }, ip: '127.0.0.9' } as any, exchanged, db as any);
    expect(exchanged.statusCode).toBe(200);
    expect(exchanged.body.scope).toBe('orders:read');

    const emptyCode = `lui_code_${'b'.repeat(48)}`;
    await db.collection('oauthAuthCodes').doc(emptyCode).set({
      code: emptyCode, clientId: client.clientId, redirectUri: callback, resource: devOrigin, userId: 'user-1',
      authTime: Math.floor(Date.now() / 1000), scope: 'customers:read',
      codeChallenge: calculateS256Challenge(verifier), codeChallengeMethod: 'S256',
      issuer: devOrigin, used: false, expiresAt: Date.now() + 300000,
    });
    const denied = response();
    await handleOAuthToken({ method: 'POST', body: {
      grant_type: 'authorization_code', code: emptyCode, client_id: client.clientId, redirect_uri: callback,
      code_verifier: verifier, resource: devOrigin,
    }, ip: '127.0.0.9' } as any, denied, db as any);
    expect(denied.statusCode).toBe(400);
    expect(denied.body.error).toBe('invalid_scope');
  });

  it('teto de escopos vale no refresh; legado sem scope não tem teto (RF-15)', async () => {
    expect(getEffectiveClientScopes(['orders:read', 'orders:create'], { enabled: true }, userProfile))
      .toEqual(['orders:read', 'orders:create']);
    expect(getEffectiveClientScopes(['orders:read', 'orders:create'], { scope: 'orders:read' }, userProfile))
      .toEqual(['orders:read']);

    const db = new MemoryFirestore();
    const client = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: callback });
    await db.collection('userProfiles').doc('user-1').set(userProfile);
    const oldRefresh = refreshToken('ceiling-refresh');
    const sessionId = 'sess_ceiling_refresh_1';
    await db.collection('oauthSessions').doc(sessionId).set({
      sessionId, userId: 'user-1', clientId: client.clientId, iss: devOrigin, aud: devOrigin,
      active: true, revoked: false, expiresAt: Date.now() + 3600000,
      refreshTokenHash: createHash('sha256').update(oldRefresh).digest('hex'),
    });
    await db.collection('oauthRefreshTokens').doc(createHash('sha256').update(oldRefresh).digest('hex')).set({
      sessionId, userId: 'user-1', clientId: client.clientId, resource: devOrigin, iss: devOrigin, aud: devOrigin,
      authTime: Math.floor(Date.now() / 1000), scope: 'orders:read orders:create',
      expiresAt: Date.now() + 3600000, revoked: false,
    });
    const refreshed = response();
    await handleOAuthToken({ method: 'POST', body: {
      grant_type: 'refresh_token', refresh_token: oldRefresh, client_id: client.clientId, resource: devOrigin,
    }, ip: '127.0.0.10' } as any, refreshed, db as any);
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body.scope).toBe('orders:read');
  });

  it('manual nunca usado expirado não autoriza nem troca código; usado e dinâmico não expiram (CA-7)', async () => {
    const db = new MemoryFirestore();
    const expired = await createManualOAuthClient(db as any, {
      uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: callback,
      now: Date.now() - 31 * 24 * 3600 * 1000,
    });
    expect(isExpiredUnusedManualClient(db.records.get(`oauthClients/${expired.clientId}`))).toBe(true);
    const started = await beginAuthorization(db, expired.clientId);
    expect(started.statusCode).toBe(400);
    expect(started.body.error).toBe('invalid_client');

    await db.collection('userProfiles').doc('user-1').set(userProfile);
    const code = `lui_code_${'c'.repeat(48)}`;
    await db.collection('oauthAuthCodes').doc(code).set({
      code, clientId: expired.clientId, redirectUri: callback, resource: devOrigin, userId: 'user-1',
      authTime: Math.floor(Date.now() / 1000), scope: 'orders:read',
      codeChallenge: calculateS256Challenge(verifier), codeChallengeMethod: 'S256',
      issuer: devOrigin, used: false, expiresAt: Date.now() + 300000,
    });
    const denied = response();
    await handleOAuthToken({ method: 'POST', body: {
      grant_type: 'authorization_code', code, client_id: expired.clientId, redirect_uri: callback,
      code_verifier: verifier, resource: devOrigin,
    }, ip: '127.0.0.11' } as any, denied, db as any);
    expect(denied.statusCode).toBe(400);
    expect(denied.body.error).toBe('invalid_client');

    // Manual já usado não expira mesmo com expiresAt vencido residual.
    expect(isExpiredUnusedManualClient({ origin: 'manual', expiresAt: Date.now() - 1, lastAuthorizedAt: Date.now() - 1000 })).toBe(false);
    // Dinâmico com expiresAt qualquer (legado) não expira por esta regra.
    const dynamicId = await registerClientId(db);
    await db.collection('oauthClients').doc(dynamicId).update({ expiresAt: Date.now() - 1000 });
    const dynamicStarted = await beginAuthorization(db, dynamicId);
    expect(dynamicStarted.statusCode).toBe(303);
  });

  it('desativar é só do dono, revoga tokens/sessões/códigos, é idempotente e irreversível (CA-5)', async () => {
    const db = new MemoryFirestore();
    const client = await createManualOAuthClient(db as any, { uid: 'user-1', profile: userProfile, ...manualInput, redirectUri: callback });
    await db.collection('userProfiles').doc('user-1').set(userProfile);
    const token = accessToken('disable-client');
    const refresh = refreshToken('disable-client');
    const sessionId = 'sess_disable_client_1';
    await db.collection('oauthAccessTokens').doc(createHash('sha256').update(token).digest('hex')).set({
      userId: 'user-1', clientId: client.clientId, sessionId, scopes: ['orders:read'],
      iss: devOrigin, aud: devOrigin, authTime: Math.floor(Date.now() / 1000), expiresAt: Date.now() + 3600000,
    });
    await db.collection('oauthRefreshTokens').doc(createHash('sha256').update(refresh).digest('hex')).set({
      userId: 'user-1', clientId: client.clientId, sessionId, resource: devOrigin, iss: devOrigin, aud: devOrigin,
      authTime: Math.floor(Date.now() / 1000), scope: 'orders:read', expiresAt: Date.now() + 3600000, revoked: false,
    });
    await db.collection('oauthSessions').doc(sessionId).set({
      sessionId, userId: 'user-1', clientId: client.clientId, iss: devOrigin, aud: devOrigin,
      active: true, revoked: false, expiresAt: Date.now() + 3600000,
      accessTokenHash: createHash('sha256').update(token).digest('hex'),
      refreshTokenHash: createHash('sha256').update(refresh).digest('hex'),
    });
    const code = `lui_code_${'d'.repeat(48)}`;
    await db.collection('oauthAuthCodes').doc(code).set({ clientId: client.clientId, userId: 'user-1', used: false });

    await expect(disableOAuthClient(db as any, { uid: 'user-2', profile: userProfile, clientId: client.clientId }))
      .rejects.toMatchObject({ code: 'not-found' });
    await expect(disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId: 'client_000000000000000000000000' }))
      .rejects.toMatchObject({ code: 'not-found' });
    await expect(disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId: 'chatgpt-mcp' }))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    expect(db.records.get(`oauthClients/${client.clientId}`)?.enabled).toBe(true);

    await expect(disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId: client.clientId }))
      .resolves.toEqual({ clientId: client.clientId });
    expect(db.records.get(`oauthClients/${client.clientId}`)).toMatchObject({ enabled: false, disabledBy: 'user-1' });
    expect(db.records.get(`oauthAccessTokens/${createHash('sha256').update(token).digest('hex')}`)?.revoked).toBe(true);
    expect(db.records.get(`oauthRefreshTokens/${createHash('sha256').update(refresh).digest('hex')}`)?.revoked).toBe(true);
    expect(db.records.get(`oauthAuthCodes/${code}`)).toMatchObject({ used: true, revoked: true });
    expect(db.records.get(`oauthSessions/${sessionId}`)).toMatchObject({ active: false, revoked: true });

    const validation = await validateOAuthAccessToken(token, db as any);
    expect(validation.success).toBe(false);
    const started = await beginAuthorization(db, client.clientId);
    expect(started.statusCode).toBe(400);
    const refreshed = response();
    await handleOAuthToken({ method: 'POST', body: {
      grant_type: 'refresh_token', refresh_token: refresh, client_id: client.clientId, resource: devOrigin,
    }, ip: '127.0.0.12' } as any, refreshed, db as any);
    expect(refreshed.statusCode).toBe(400);

    // Idempotente e sem caminho de reativação.
    await expect(disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId: client.clientId }))
      .resolves.toEqual({ clientId: client.clientId });
    expect(db.records.get(`oauthClients/${client.clientId}`)?.enabled).toBe(false);
    const clients = await listOAuthClientsForUser(db as any, { uid: 'user-1', profile: userProfile });
    expect(clients[0]).toMatchObject({ state: 'disabled', enabled: false });
    const audit = [...db.records.entries()].filter(([key]) => key.startsWith('mcpAuditLogs/')).map(([, value]) => value);
    expect(audit.map((entry) => entry.event)).toEqual(['oauth_client_create', 'oauth_client_disable']);
  });

  it('desativar dinâmico vinculado revoga como manual', async () => {
    const db = new MemoryFirestore();
    const clientId = await registerClientId(db);
    const authorized = await consent(db, clientId, 'user-1', userProfile);
    expect(authorized.statusCode).toBe(200);
    await disableOAuthClient(db as any, { uid: 'user-1', profile: userProfile, clientId });
    expect(db.records.get(`oauthClients/${clientId}`)?.enabled).toBe(false);
    const started = await beginAuthorization(db, clientId);
    expect(started.statusCode).toBe(400);
  });
});

describe('Renovação OAuth: graça de 90s, replay do predecessor (7d), reuso e scope (refresh_token)', () => {
  const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
  const baseTime = new Date('2026-12-14T20:00:00.000Z').getTime();
  let infoSpy: any;
  let warnSpy: any;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(baseTime);
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const loggedEntries = () => [...infoSpy.mock.calls, ...warnSpy.mock.calls]
    .map((call) => String(call[0]))
    .filter((line) => line.includes('"oauth_refresh"'))
    .map((line) => JSON.parse(line));

  async function seedGrant(db: MemoryFirestore, {
    clientId = `client_${'1'.repeat(24)}`,
    clientScope,
    granted = ['orders:read', 'orders:create'],
    profileScopes = granted,
    label = 'grant',
    userId = 'refresh-user',
    sessionId = `sess_${label.replace(/[^A-Za-z0-9_-]/g, '_')}`,
    expiresAt = baseTime + 10 * 24 * 3600 * 1000,
  }: {
    clientId?: string; clientScope?: string; granted?: string[]; profileScopes?: string[];
    label?: string; userId?: string; sessionId?: string; expiresAt?: number;
  } = {}) {
    const access = accessToken(`${label}-access`);
    const refresh = refreshToken(`${label}-refresh`);
    await db.collection('oauthClients').doc(clientId).set({
      clientId, enabled: true, tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'], redirectUris: [callback],
      ...(clientScope ? { scope: clientScope, origin: 'manual' } : {}),
    });
    await db.collection(COLLECTIONS.USERS).doc(userId).set({
      role: 'funcionario', active: true, email: `${userId}@example.test`,
      permissions: { ...employeePermissions, mcpScopes: profileScopes },
    });
    await db.collection('oauthSessions').doc(sessionId).set({
      sessionId, userId, clientId, resource: devOrigin, iss: devOrigin, aud: devOrigin,
      active: true, revoked: false, expiresAt, generation: 0,
      accessTokenHash: hashOf(access), refreshTokenHash: hashOf(refresh),
      scope: granted.join(' '), scopes: granted,
    });
    await db.collection('oauthAccessTokens').doc(hashOf(access)).set({
      accessTokenHash: hashOf(access), refreshTokenHash: hashOf(refresh), sessionId, clientId,
      resource: devOrigin, userId, authTime: Math.floor(baseTime / 1000),
      scope: granted.join(' '), scopes: granted, iss: devOrigin, aud: devOrigin,
      expiresAt: baseTime + 3600 * 1000, generation: 0,
    });
    await db.collection('oauthRefreshTokens').doc(hashOf(refresh)).set({
      refreshTokenHash: hashOf(refresh), accessTokenHash: hashOf(access), sessionId, clientId,
      resource: devOrigin, userId, authTime: Math.floor(baseTime / 1000),
      scope: granted.join(' '), scopes: granted, iss: devOrigin, aud: devOrigin,
      expiresAt, revoked: false, generation: 0,
    });
    return { access, refresh, clientId, userId, sessionId, expiresAt };
  }

  async function refreshCall(db: MemoryFirestore, body: Stored, headers: Stored = {}) {
    const res = response();
    await handleOAuthToken(
      { method: 'POST', body: { grant_type: 'refresh_token', resource: devOrigin, ...body }, headers, ip: '127.0.1.1' } as any,
      res,
      db as any,
    );
    return res;
  }

  const countDocs = (db: MemoryFirestore, collection: string) =>
    [...db.records.keys()].filter((key) => key.startsWith(`${collection}/`)).length;

  it('refresh normal rotaciona, grava anterior+graça e preserva expiração absoluta', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.body.access_token).not.toBe(grant.access);
    expect(rotated.body.refresh_token).not.toBe(grant.refresh);
    expect(rotated.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'orders:read orders:create' });

    const session = db.records.get(`oauthSessions/${grant.sessionId}`)!;
    expect(session).toMatchObject({
      generation: 1,
      previousRefreshTokenHash: hashOf(grant.refresh),
      previousAccessTokenHash: hashOf(grant.access),
      graceUntil: baseTime + 90 * 1000,
      previousRefreshReplayUntil: baseTime + 7 * 24 * 3600 * 1000,
      accessTokenHash: hashOf(rotated.body.access_token),
      refreshTokenHash: hashOf(rotated.body.refresh_token),
      expiresAt: grant.expiresAt,
    });
    expect(db.records.get(`oauthRefreshTokens/${hashOf(grant.refresh)}`))
      .toMatchObject({ revoked: true, replacedAt: baseTime, replacedByGeneration: 1 });
    // Teto absoluto de 30 dias da concessão: sem janela deslizante.
    expect(db.records.get(`oauthRefreshTokens/${hashOf(rotated.body.refresh_token)}`)?.expiresAt).toBe(grant.expiresAt);
    expect(loggedEntries()).toContainEqual(expect.objectContaining({ outcome: 'rotated', reason: 'refresh_rotated' }));
  });

  it('reuso do anterior dentro de 90s devolve o mesmo par, sem cunhar novo nem estender a janela', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.statusCode).toBe(200);
    const accessDocs = countDocs(db, 'oauthAccessTokens');
    const refreshDocs = countDocs(db, 'oauthRefreshTokens');

    vi.setSystemTime(baseTime + 89 * 1000);
    const replay = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.access_token).toBe(rotated.body.access_token);
    expect(replay.body.refresh_token).toBe(rotated.body.refresh_token);
    expect(replay.body.expires_in).toBe(3600 - 89);
    expect(countDocs(db, 'oauthAccessTokens')).toBe(accessDocs);
    expect(countDocs(db, 'oauthRefreshTokens')).toBe(refreshDocs);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`))
      .toMatchObject({ generation: 1, graceUntil: baseTime + 90 * 1000, revoked: false });
    expect(loggedEntries()).toContainEqual(expect.objectContaining({ outcome: 'grace_replay', reason: 'refresh_grace_replay' }));

    // Replay não estende janela nenhuma; aos 91s o predecessor ainda
    // replaya (janela longa de 7d), só o access anterior expira aos 90s.
    vi.setSystemTime(baseTime + 91 * 1000);
    const late = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(late.statusCode).toBe(200);
    expect(late.body.refresh_token).toBe(rotated.body.refresh_token);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`))
      .toMatchObject({ revoked: false, graceUntil: baseTime + 90 * 1000, previousRefreshReplayUntil: baseTime + 7 * 24 * 3600 * 1000 });
  });

  it('predecessor reapresentado 6h depois (padrão do surrogate) devolve o par vigente, prorroga o access e não revoga', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.statusCode).toBe(200);
    vi.setSystemTime(baseTime + 6 * 3600 * 1000);
    const replay = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.access_token).toBe(rotated.body.access_token);
    expect(replay.body.refresh_token).toBe(rotated.body.refresh_token);
    expect(replay.body.expires_in).toBe(3600);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`))
      .toMatchObject({ generation: 1, revoked: false, active: true });
    expect((await validateOAuthAccessToken(rotated.body.access_token, db as any)).success).toBe(true);
    const audit = [...db.records.entries()]
      .filter(([key]) => key.startsWith('mcpAuditLogs/')).map(([, value]) => value);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ event: 'oauth_refresh_predecessor_replay', success: true, generation: 1 });
    expect(loggedEntries()).toContainEqual(
      expect.objectContaining({ outcome: 'grace_replay', reason: 'refresh_predecessor_replay_late' }),
    );
    const next = await refreshCall(db, { refresh_token: rotated.body.refresh_token, client_id: grant.clientId });
    expect(next.statusCode).toBe(200);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.generation).toBe(2);
  });

  it('predecessor após a janela de 7 dias revoga sessão/família, registra evento e o par vigente para de validar', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.statusCode).toBe(200);
    expect((await validateOAuthAccessToken(rotated.body.access_token, db as any)).success).toBe(true);

    vi.setSystemTime(baseTime + 7 * 24 * 3600 * 1000 + 1000);
    const reuse = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.body.error).toBe('invalid_grant');
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)).toMatchObject({
      active: false, revoked: true, revocationReason: 'refresh_token_reuse', graceDerivationNonce: null,
    });
    expect(db.records.get(`oauthAccessTokens/${hashOf(rotated.body.access_token)}`)?.revoked).toBe(true);
    expect(db.records.get(`oauthRefreshTokens/${hashOf(rotated.body.refresh_token)}`)?.revoked).toBe(true);

    const audit = [...db.records.entries()]
      .filter(([key]) => key.startsWith('mcpAuditLogs/')).map(([, value]) => value);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      event: 'oauth_refresh_reuse_detected', clientId: grant.clientId, sessionId: grant.sessionId, success: false,
    });
    expect(JSON.stringify(audit[0])).not.toContain(grant.refresh);
    expect(JSON.stringify(audit[0])).not.toContain(rotated.body.refresh_token);
    expect(loggedEntries()).toContainEqual(expect.objectContaining({ outcome: 'reuse_detected', reason: 'refresh_token_reuse' }));

    expect((await validateOAuthAccessToken(rotated.body.access_token, db as any)).success).toBe(false);
    const currentRefresh = await refreshCall(db, { refresh_token: rotated.body.refresh_token, client_id: grant.clientId });
    expect(currentRefresh.statusCode).toBe(400);
    expect(db.records.get(`userProfiles/${grant.userId}`)?.mcpSessionActive).toBe(false);
  });

  it('access anterior válido dentro da graça (estreitado ao par vigente) e inválido fora', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:read',
    });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.body.scope).toBe('orders:read');

    vi.setSystemTime(baseTime + 60 * 1000);
    const previous = await validateOAuthAccessToken(grant.access, db as any);
    expect(previous.success).toBe(true);
    if (previous.success) expect(previous.keyData.scopes).toEqual(['orders:read']);

    vi.setSystemTime(baseTime + 91 * 1000);
    const expiredGrace = await validateOAuthAccessToken(grant.access, db as any);
    expect(expiredGrace).toMatchObject({ success: false, status: 401, code: 'SESSION_REVOKED' });
    expect((await validateOAuthAccessToken(rotated.body.access_token, db as any)).success).toBe(true);
  });

  it('duas renovações concorrentes com o mesmo refresh terminam com o mesmo par válido', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const [first, second] = await Promise.all([
      refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId }),
      refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId }),
    ]);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.body.access_token).toBe(first.body.access_token);
    expect(second.body.refresh_token).toBe(first.body.refresh_token);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)).toMatchObject({ generation: 1, revoked: false });
    expect(countDocs(db, 'oauthRefreshTokens')).toBe(2);
    expect((await validateOAuthAccessToken(first.body.access_token, db as any)).success).toBe(true);
  });

  it('scope no refresh só estreita: igual, menor, expansão e inválido', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);

    const expansion = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:read customers:read',
    });
    expect(expansion.statusCode).toBe(400);
    expect(expansion.body.error).toBe('invalid_scope');
    const invalid = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:read unknown:scope',
    });
    expect(invalid.body.error).toBe('invalid_scope');
    const malformed = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: ['orders:read'],
    });
    expect(malformed.body.error).toBe('invalid_scope');
    // Recusas não rotacionam nem revogam.
    expect(db.records.get(`oauthSessions/${grant.sessionId}`))
      .toMatchObject({ generation: 0, revoked: false, refreshTokenHash: hashOf(grant.refresh) });

    const narrowed = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:read',
    });
    expect(narrowed.statusCode).toBe(200);
    expect(narrowed.body.scope).toBe('orders:read');

    // Estreitamento é permanente: o novo refresh não reexpande.
    const reexpand = await refreshCall(db, {
      refresh_token: narrowed.body.refresh_token, client_id: grant.clientId, scope: 'orders:create',
    });
    expect(reexpand.statusCode).toBe(400);
    expect(reexpand.body.error).toBe('invalid_scope');
    const stillValid = await refreshCall(db, {
      refresh_token: narrowed.body.refresh_token, client_id: grant.clientId, scope: 'orders:read',
    });
    expect(stillValid.statusCode).toBe(200);
    expect(stillValid.body.scope).toBe('orders:read');
    expect(loggedEntries()).toContainEqual(expect.objectContaining({ outcome: 'rejected', reason: 'scope_expansion' }));
    expect(loggedEntries()).toContainEqual(expect.objectContaining({ outcome: 'rejected', reason: 'scope_invalid' }));
  });

  it('scope no replay de graça estreita monotonicamente e nunca expande além do par emitido', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.body.scope).toBe('orders:read orders:create');

    const narrowedReplay = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:read',
    });
    expect(narrowedReplay.statusCode).toBe(200);
    expect(narrowedReplay.body.access_token).toBe(rotated.body.access_token);
    expect(narrowedReplay.body.refresh_token).toBe(rotated.body.refresh_token);
    expect(narrowedReplay.body.scope).toBe('orders:read');
    expect(db.records.get(`oauthRefreshTokens/${hashOf(rotated.body.refresh_token)}`)?.scope).toBe('orders:read');

    const plainReplay = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(plainReplay.statusCode).toBe(200);
    expect(plainReplay.body.scope).toBe('orders:read');
    const expandingReplay = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:create',
    });
    expect(expandingReplay.statusCode).toBe(400);
    expect(expandingReplay.body.error).toBe('invalid_scope');
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.revoked).toBe(false);
  });

  it('parâmetro desconhecido inofensivo não quebra; client_secret e Basic continuam recusados', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);

    const withSecret = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, client_secret: 'segredo-qualquer',
    });
    expect(withSecret.statusCode).toBe(401);
    expect(withSecret.body.error).toBe('invalid_client');
    const withBasic = await refreshCall(
      db,
      { refresh_token: grant.refresh, client_id: grant.clientId },
      { authorization: 'Basic Y2xpZW50OnNlY3JldA==' },
    );
    expect(withBasic.statusCode).toBe(401);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.generation).toBe(0);

    const rotated = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId,
      prompt: 'none', ui_locales: 'pt-BR', custom_param: 'valor',
    });
    expect(rotated.statusCode).toBe(200);
    const rotatedLog = loggedEntries().find((entry) => entry.outcome === 'rotated');
    expect(rotatedLog?.unknownParams).toEqual(expect.arrayContaining(['prompt', 'ui_locales', 'custom_param']));
    expect(JSON.stringify(loggedEntries())).not.toContain('segredo-qualquer');
  });

  it('vínculos são revalidados no replay: cliente errado e perfil desativado falham sem revogar', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const otherClientId = `client_${'2'.repeat(24)}`;
    await db.collection('oauthClients').doc(otherClientId).set({
      clientId: otherClientId, enabled: true, tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'], redirectUris: [callback],
    });
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.statusCode).toBe(200);

    const wrongClient = await refreshCall(db, { refresh_token: grant.refresh, client_id: otherClientId });
    expect(wrongClient.statusCode).toBe(400);
    expect(wrongClient.body.error).toBe('invalid_grant');
    const wrongResource = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, resource: `${devOrigin}/outro`,
    });
    expect(wrongResource.statusCode).toBe(400);

    await db.collection(COLLECTIONS.USERS).doc(grant.userId).update({ active: false });
    const inactiveProfile = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(inactiveProfile.statusCode).toBe(400);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.revoked).toBe(false);
    expect(loggedEntries()).toContainEqual(expect.objectContaining({ outcome: 'rejected', reason: 'client_mismatch' }));
    expect(loggedEntries()).toContainEqual(
      expect.objectContaining({ outcome: 'rejected', reason: 'profile_inactive_or_mcp_denied' }),
    );

    await db.collection(COLLECTIONS.USERS).doc(grant.userId).update({ active: true });
    const replay = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.refresh_token).toBe(rotated.body.refresh_token);
  });

  it('teto manual (RF-15) vale na rotação e no replay de graça', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db, { clientScope: 'orders:read' });
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.body.scope).toBe('orders:read');

    const expandingReplay = await refreshCall(db, {
      refresh_token: grant.refresh, client_id: grant.clientId, scope: 'orders:create',
    });
    expect(expandingReplay.statusCode).toBe(400);
    expect(expandingReplay.body.error).toBe('invalid_scope');
    const replay = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.scope).toBe('orders:read');
    expect(replay.body.refresh_token).toBe(rotated.body.refresh_token);

    // Teto reduzido durante a graça é revalidado: interseção vazia não emite par.
    await db.collection('oauthClients').doc(grant.clientId).update({ scope: 'customers:read' });
    const ceilingReplay = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(ceilingReplay.statusCode).toBe(400);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.revoked).toBe(false);
  });

  it('legado em claro (sessão e documentos indexados pelo token) rotaciona e replaya na graça', async () => {
    const db = new MemoryFirestore();
    const clientId = `client_${'3'.repeat(24)}`;
    const sessionId = 'sess_legado_refresh';
    const access = accessToken('legacy-access');
    const refresh = refreshToken('legacy-refresh');
    await db.collection('oauthClients').doc(clientId).set({
      clientId, enabled: true, tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'], redirectUris: [callback],
    });
    await db.collection(COLLECTIONS.USERS).doc('legacy-user').set({
      role: 'funcionario', active: true,
      permissions: { ...employeePermissions, mcpScopes: ['orders:read'] },
    });
    await db.collection('oauthSessions').doc(sessionId).set({
      sessionId, userId: 'legacy-user', clientId, iss: devOrigin, aud: devOrigin,
      active: true, revoked: false, expiresAt: baseTime + 3600 * 1000,
      accessToken: access, refreshToken: refresh,
    });
    await db.collection('oauthAccessTokens').doc(access).set({
      accessToken: access, sessionId, clientId, userId: 'legacy-user',
      authTime: Math.floor(baseTime / 1000), scope: 'orders:read', scopes: ['orders:read'],
      iss: devOrigin, aud: devOrigin, expiresAt: baseTime + 3600 * 1000,
    });
    await db.collection('oauthRefreshTokens').doc(refresh).set({
      refreshToken: refresh, accessToken: access, sessionId, clientId, userId: 'legacy-user',
      resource: devOrigin, authTime: Math.floor(baseTime / 1000), scope: 'orders:read',
      scopes: ['orders:read'], iss: devOrigin, aud: devOrigin,
      expiresAt: baseTime + 3600 * 1000, revoked: false,
    });

    const rotated = await refreshCall(db, { refresh_token: refresh, client_id: clientId });
    expect(rotated.statusCode).toBe(200);
    const session = db.records.get(`oauthSessions/${sessionId}`)!;
    expect(session).toMatchObject({
      generation: 1, previousRefreshTokenHash: hashOf(refresh), previousAccessTokenHash: hashOf(access),
      accessToken: null, refreshToken: null,
    });
    expect((await validateOAuthAccessToken(access, db as any)).success).toBe(true);
    const replay = await refreshCall(db, { refresh_token: refresh, client_id: clientId });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.access_token).toBe(rotated.body.access_token);
    expect(replay.body.refresh_token).toBe(rotated.body.refresh_token);
  });

  it('substituído que não é o imediatamente anterior: dentro de 90s recusa sem revogar, fora revoga', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const first = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    const second = await refreshCall(db, { refresh_token: first.body.refresh_token, client_id: grant.clientId });
    expect(second.statusCode).toBe(200);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.generation).toBe(2);

    const grandparent = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(grandparent.statusCode).toBe(400);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`)?.revoked).toBe(false);
    expect((await validateOAuthAccessToken(second.body.access_token, db as any)).success).toBe(true);
    expect(loggedEntries()).toContainEqual(
      expect.objectContaining({ outcome: 'rejected', reason: 'superseded_within_grace_not_previous' }),
    );

    vi.setSystemTime(baseTime + 91 * 1000);
    const lateGrandparent = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    expect(lateGrandparent.statusCode).toBe(400);
    expect(db.records.get(`oauthSessions/${grant.sessionId}`))
      .toMatchObject({ revoked: true, revocationReason: 'refresh_token_reuse' });
  });

  it('logs estruturados de todos os desfechos não contêm token em claro nem nonce', async () => {
    const db = new MemoryFirestore();
    const grant = await seedGrant(db);
    const rotated = await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    const nonce = db.records.get(`oauthSessions/${grant.sessionId}`)?.graceDerivationNonce;
    expect(nonce).toMatch(/^[a-f0-9]{64}$/);
    await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });
    await refreshCall(db, {
      refresh_token: rotated.body.refresh_token, client_id: grant.clientId, scope: 'customers:read',
    });
    vi.setSystemTime(baseTime + 7 * 24 * 3600 * 1000 + 1000);
    await refreshCall(db, { refresh_token: grant.refresh, client_id: grant.clientId });

    const entries = loggedEntries();
    expect(entries.map((entry) => entry.outcome)).toEqual(
      expect.arrayContaining(['rotated', 'grace_replay', 'rejected', 'reuse_detected']),
    );
    const serialized = JSON.stringify(entries);
    for (const secret of [grant.access, grant.refresh, rotated.body.access_token, rotated.body.refresh_token]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain('graceDerivationNonce');
    expect(serialized).not.toContain(nonce);
    for (const entry of entries) {
      expect(entry.refreshTokenHashPrefix).toMatch(/^[a-f0-9]{12}$/);
      expect(entry.reason).toBeTruthy();
    }
  });
});
