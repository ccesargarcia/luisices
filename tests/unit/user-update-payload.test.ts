import { afterEach, describe, expect, it, vi } from 'vitest';

const { currentUser, fetchMock, callableMock } = vi.hoisted(() => ({
  currentUser: {
    uid: 'admin-self-uid',
    getIdToken: vi.fn().mockResolvedValue('firebase-user-token'),
  },
  fetchMock: vi.fn(),
  callableMock: vi.fn(),
}));

vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser },
  db: {},
  functions: {},
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => callableMock),
}));

vi.mock('../../src/services/backendRoutingService', () => ({
  VercelInfraError: class VercelInfraError extends Error {},
  executeWithGcpFallback: async (
    _routeKey: string,
    vercelCall: () => Promise<unknown>,
    gcpFallbackCall: () => Promise<unknown>,
  ) => {
    try {
      return await vercelCall();
    } catch {
      return await gcpFallbackCall();
    }
  },
}));

import { buildUserUpdatePayload } from '../../src/app/utils/userUpdatePayload';
import { ADMIN_PERMISSIONS, DEFAULT_USER_PERMISSIONS } from '../../src/app/types';
import { firebaseUserService } from '../../src/services/firebaseUserService';

describe('buildUserUpdatePayload', () => {
  it('omits role and active when editing own profile while keeping displayName and permissions (including mcpScopes)', () => {
    const permissions = {
      ...ADMIN_PERMISSIONS,
      mcpAccess: true,
      mcpScopes: ['orders:read', 'orders:write'],
    };

    const payload = buildUserUpdatePayload({
      targetUid: 'admin-self-uid',
      currentUserUid: 'admin-self-uid',
      displayName: 'César Garcia',
      role: 'admin',
      permissions,
      active: true,
    });

    expect(payload).toEqual({
      displayName: 'César Garcia',
      permissions,
    });
    expect('role' in payload).toBe(false);
    expect('active' in payload).toBe(false);
  });

  it('includes role (and active when provided) when editing another user', () => {
    const permissions = {
      ...DEFAULT_USER_PERMISSIONS,
      mcpAccess: false,
      mcpScopes: [],
    };

    const payload = buildUserUpdatePayload({
      targetUid: 'other-user-uid',
      currentUserUid: 'admin-self-uid',
      displayName: 'Equipe Ateliê',
      role: 'funcionario',
      permissions,
      active: true,
    });

    expect(payload).toEqual({
      displayName: 'Equipe Ateliê',
      role: 'funcionario',
      permissions,
      active: true,
    });
  });
});

describe('firebaseUserService.updateUserProfile self-profile guard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('strips role and active when updating own profile via updateUser', async () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br' } });
    fetchMock.mockResolvedValue(Response.json({ success: true, synced: true, status: 'synced' }));
    vi.stubGlobal('fetch', fetchMock);

    const permissions = {
      ...ADMIN_PERMISSIONS,
      mcpAccess: true,
      mcpScopes: ['orders:read'],
    };

    await firebaseUserService.updateUserProfile('admin-self-uid', {
      displayName: 'César Atualizado',
      role: 'admin',
      active: true,
      permissions,
    });

    const sentPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentPayload).toEqual({
      action: 'updateUser',
      uid: 'admin-self-uid',
      displayName: 'César Atualizado',
      permissions,
    });
    expect('role' in sentPayload).toBe(false);
    expect('active' in sentPayload).toBe(false);
  });

  it('keeps role and active when updating another user via updateUser', async () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br' } });
    fetchMock.mockResolvedValue(Response.json({ success: true, synced: true, status: 'synced' }));
    vi.stubGlobal('fetch', fetchMock);

    await firebaseUserService.updateUserProfile('other-user-uid', {
      displayName: 'Outro Usuário',
      role: 'funcionario',
      active: false,
      permissions: DEFAULT_USER_PERMISSIONS,
    });

    const sentPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentPayload).toEqual({
      action: 'updateUser',
      uid: 'other-user-uid',
      displayName: 'Outro Usuário',
      role: 'funcionario',
      active: false,
      permissions: DEFAULT_USER_PERMISSIONS,
    });
  });
});
