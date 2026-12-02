import { afterEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/users-admin';
import {
  dispatchUsersAction,
  PUBLIC_USER_ACTIONS,
  AUTH_ONLY_USER_ACTIONS,
} from '../../api/_usersActionDispatcher';
import { assertActiveSessionFromBearer } from '../../api/_firebaseAdmin';

const originalOriginSecret = process.env.BETA_VERCEL_ORIGIN_SECRET;

function createResponse() {
  const state: { statusCode?: number; body?: unknown; headers: Record<string, string> } = { headers: {} };
  const response = {
    setHeader(name: string, value: string) {
      state.headers[name] = value;
    },
    status(statusCode: number) {
      state.statusCode = statusCode;
      return {
        json(body: unknown) { state.body = body; },
        send(body: string) { state.body = body; },
      };
    },
  };
  return { state, response };
}

describe('Vercel Users admin API edge-origin gate & dispatcher', () => {
  afterEach(() => {
    if (originalOriginSecret === undefined) delete process.env.BETA_VERCEL_ORIGIN_SECRET;
    else process.env.BETA_VERCEL_ORIGIN_SECRET = originalOriginSecret;
  });

  it('rejects direct POST calls before initializing Firebase Admin when the secret is missing', async () => {
    delete process.env.BETA_VERCEL_ORIGIN_SECRET;
    const { state, response } = createResponse();

    await handler({ method: 'POST', headers: {}, body: { action: 'createUser' } }, response);

    expect(state.statusCode).toBe(403);
    expect(state.body).toMatchObject({ error: { code: 'permission-denied' } });
    expect(state.headers['Cache-Control']).toBe('no-store');
  });

  it('rejects direct OPTIONS requests before handling preflight', async () => {
    process.env.BETA_VERCEL_ORIGIN_SECRET = 'configured-origin-secret';
    const { state, response } = createResponse();

    await handler({ method: 'OPTIONS', headers: {} }, response);

    expect(state.statusCode).toBe(403);
    expect(state.body).toMatchObject({ error: { code: 'permission-denied' } });
  });

  it('checks method after a valid edge secret without initializing Firebase Admin', async () => {
    process.env.BETA_VERCEL_ORIGIN_SECRET = 'configured-origin-secret';
    const { state, response } = createResponse();

    await handler({
      method: 'GET',
      headers: { 'x-beta-edge-secret': 'configured-origin-secret' },
    }, response);

    expect(state.statusCode).toBe(405);
    expect(state.body).toBe('Method Not Allowed');
  });

  it('marks only invitation validation/completion and password reset as optional-auth public actions', () => {
    expect([...PUBLIC_USER_ACTIONS].sort()).toEqual([
      'completeUserInvitation',
      'sendPasswordResetEmail',
      'validateUserInvitation',
    ]);
  });

  it('marks only sendVerificationEmail as auth-only onboarding action allowing missing profile', () => {
    expect([...AUTH_ONLY_USER_ACTIONS].sort()).toEqual(['sendVerificationEmail']);
  });

  it.each([
    'validateUserInvitation',
    'completeUserInvitation',
    'sendPasswordResetEmail',
    'sendAdminPasswordReset',
    'createUserInvitation',
    'sendVerificationEmail',
    'getUserAccountMetadata',
    'recordUserPasswordChange',
    'deleteUser',
    'createUser',
    'updateUser',
    'registerDeviceSession',
    'revokeAllSessions',
    'revokeDeviceSession',
    'repairUserClaims',
  ])('dispatches %s cleanly', async (action) => {
    const fn = vi.fn().mockResolvedValue({ success: true });
    const req = { auth: { uid: 'user-1' }, data: {} };
    await expect(dispatchUsersAction(action, req, { [action]: fn })).resolves.toEqual({ success: true });
    expect(fn).toHaveBeenCalledWith(req);
  });

  it.each(['unknown', 'constructor', '__proto__'])('rejects invalid or inherited action %s', async (action) => {
    await expect(dispatchUsersAction(action, {}, {})).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('assertActiveSessionFromBearer (invite registration & revocation guards)', () => {
  function createMockSessionDeps({
    verifyResult,
    verifyError,
    profileSnap,
  }: {
    verifyResult?: { uid: string; auth_time?: number };
    verifyError?: Error;
    profileSnap?: { exists: boolean; data: () => Record<string, unknown> };
  }) {
    const verifyIdToken = verifyError
      ? vi.fn().mockRejectedValue(verifyError)
      : vi.fn().mockResolvedValue(verifyResult ?? { uid: 'uid-1', auth_time: 2000 });
    const get = vi.fn().mockResolvedValue(profileSnap ?? { exists: false, data: () => ({}) });
    const doc = vi.fn().mockReturnValue({ get });
    const collection = vi.fn().mockReturnValue({ doc });
    return {
      auth: { verifyIdToken } as any,
      firestore: { collection } as any,
      verifyIdToken,
      collection,
      doc,
    };
  }

  it('rejects missing Bearer token with 401 unauthenticated even when allowMissingProfile is true', async () => {
    const { auth, firestore } = createMockSessionDeps({});
    await expect(
      assertActiveSessionFromBearer(auth, firestore, undefined, { allowMissingProfile: true }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'unauthenticated' });
  });

  it('rejects invalid or revoked ID token with 401 unauthenticated even when allowMissingProfile is true', async () => {
    const { auth, firestore, verifyIdToken } = createMockSessionDeps({
      verifyError: new Error('token revoked'),
    });
    await expect(
      assertActiveSessionFromBearer(auth, firestore, 'Bearer bad-token', { allowMissingProfile: true }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'unauthenticated' });
    expect(verifyIdToken).toHaveBeenCalledWith('bad-token', true);
  });

  it('allows newly registered user without userProfiles document when allowMissingProfile is true', async () => {
    const token = { uid: 'invited-uid', email: 'novo@luisices.com.br', auth_time: 2000 };
    const { auth, firestore, verifyIdToken } = createMockSessionDeps({
      verifyResult: token,
      profileSnap: { exists: false, data: () => ({}) },
    });

    await expect(
      assertActiveSessionFromBearer(auth, firestore, 'Bearer fresh-token', { allowMissingProfile: true }),
    ).resolves.toEqual({ uid: 'invited-uid', token, profile: undefined });
    expect(verifyIdToken).toHaveBeenCalledWith('fresh-token', true);
  });

  it('rejects missing userProfiles document with 403 permission-denied in default mode', async () => {
    const { auth, firestore } = createMockSessionDeps({
      profileSnap: { exists: false, data: () => ({}) },
    });
    await expect(
      assertActiveSessionFromBearer(auth, firestore, 'Bearer valid-token'),
    ).rejects.toMatchObject({ statusCode: 403, code: 'permission-denied' });
  });

  it('rejects existing inactive profile (active: false) with 403 even when allowMissingProfile is true', async () => {
    const { auth, firestore } = createMockSessionDeps({
      profileSnap: { exists: true, data: () => ({ active: false }) },
    });
    await expect(
      assertActiveSessionFromBearer(auth, firestore, 'Bearer valid-token', { allowMissingProfile: true }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'permission-denied' });
  });

  it('rejects revoked session by tokensValidAfterTime with 401 even when allowMissingProfile is true', async () => {
    const { auth, firestore } = createMockSessionDeps({
      verifyResult: { uid: 'uid-1', auth_time: 1000 },
      profileSnap: { exists: true, data: () => ({ active: true, tokensValidAfterTime: 1500 }) },
    });
    await expect(
      assertActiveSessionFromBearer(auth, firestore, 'Bearer valid-token', { allowMissingProfile: true }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'unauthenticated' });
  });
});
