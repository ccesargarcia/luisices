import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveFunctionsCustomDomain } from '../../src/app/utils/betaHost';
import {
  DEFAULT_BACKEND_ROUTING,
  executeWithGcpFallback,
  saveBackendRoutingConfig,
  shouldUseVercelForRoute,
} from '../../src/services/backendRoutingService';
import { orderTrackingService } from '../../src/services/orderTrackingService';

const { httpsCallableMock, fetchMock } = vi.hoisted(() => ({
  httpsCallableMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(() => ({})),
  connectFunctionsEmulator: vi.fn(),
  httpsCallable: (...args: unknown[]) => httpsCallableMock(...args),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(() => ({})),
  setDoc: vi.fn().mockResolvedValue(undefined),
  onSnapshot: vi.fn(() => () => {}),
  runTransaction: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser: { uid: 'u-beta', getIdToken: vi.fn().mockResolvedValue('id-token') } },
  db: {},
  functions: {},
}));

describe('Beta + GCP routing functional scenario', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      location: { hostname: 'beta.luisices.com.br', search: '' },
      localStorage: {
        getItem: vi.fn(() => null),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('fetch', fetchMock);
    httpsCallableMock.mockReset();
    fetchMock.mockReset();
  });

  afterEach(async () => {
    await saveBackendRoutingConfig({ ...DEFAULT_BACKEND_ROUTING }, 'test-reset');
    vi.unstubAllGlobals();
  });

  it('routes Beta Firebase callables through api.dev.luisices.com.br instead of api.beta or direct cloudfunctions.net', () => {
    expect(resolveFunctionsCustomDomain('https://api.beta.luisices.com.br', true)).toBe(
      'https://api.dev.luisices.com.br',
    );
    expect(resolveFunctionsCustomDomain(undefined, true)).toBe(
      'https://api.dev.luisices.com.br',
    );
    expect(resolveFunctionsCustomDomain('https://api.dev.luisices.com.br', false)).toBe(
      'https://api.dev.luisices.com.br',
    );
    expect(resolveFunctionsCustomDomain(undefined, false)).toBeUndefined();
  });

  it('routes orderTrackingService.createLink and listLinks to GCP callables when Beta is switched to GCP', async () => {
    await saveBackendRoutingConfig(
      {
        ...DEFAULT_BACKEND_ROUTING,
        globalMode: 'gcp',
      },
      'u-beta',
    );

    expect(shouldUseVercelForRoute('orderTrackingAdmin')).toBe(false);

    const createCallable = vi.fn().mockResolvedValue({
      data: { token: 'tok_abc', expiresAt: null, linkId: 'link-1' },
    });
    const listCallable = vi.fn().mockResolvedValue({
      data: { links: [{ id: 'link-1', orderId: 'ord-1' }], nextCursor: null },
    });

    httpsCallableMock.mockImplementation((_fn: unknown, name: string) => {
      if (name === 'createOrderTrackingLink') return createCallable;
      if (name === 'listOrderTrackingLinks') return listCallable;
      throw new Error(`Unexpected callable: ${name}`);
    });

    const created = await orderTrackingService.createLink('ord-1', 30);
    expect(created).toEqual({ token: 'tok_abc', expiresAt: null, linkId: 'link-1' });
    expect(createCallable).toHaveBeenCalledWith({ orderId: 'ord-1', expirationDays: 30 });

    const listed = await orderTrackingService.listLinks(null);
    expect(listed.links).toHaveLength(1);
    expect(listCallable).toHaveBeenCalledWith({ cursor: null, pageSize: 50 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('routes public tracking status and order creation to GCP when globalMode is gcp, and falls back to GCP on Vercel 503', async () => {
    await saveBackendRoutingConfig(
      {
        ...DEFAULT_BACKEND_ROUTING,
        globalMode: 'gcp',
      },
      'u-beta',
    );

    const getPublicCallable = vi.fn().mockResolvedValue({
      data: {
        orderNumber: '2500',
        status: 'in-progress',
        productName: 'Caderno Artesanal',
        quantity: 1,
        deliveryDate: '2026-12-10',
        updatedAt: '2026-12-01T12:00:00.000Z',
        shippingStatus: '',
        shippingTrackingNumber: '',
      },
    });
    httpsCallableMock.mockReturnValue(getPublicCallable);

    const tracking = await orderTrackingService.getPublicStatus('tok_abc_123');
    expect(tracking.orderNumber).toBe('2500');
    expect(fetchMock).not.toHaveBeenCalled();

    const gcpCreateOrder = vi.fn().mockResolvedValue({ id: 'ord-gcp-1', orderNumber: '2501' });
    const orderInGcpMode = await executeWithGcpFallback(
      'orderTrackingAdmin',
      async () => {
        throw new Error('Should not call Vercel in GCP mode');
      },
      gcpCreateOrder,
      'createOrder',
    );
    expect(orderInGcpMode).toEqual({ id: 'ord-gcp-1', orderNumber: '2501' });

    await saveBackendRoutingConfig(
      {
        ...DEFAULT_BACKEND_ROUTING,
        globalMode: 'vercel',
        autoFallbackToGcp: true,
      },
      'u-beta',
    );
    const orderAfterFallback = await executeWithGcpFallback(
      'orderTrackingAdmin',
      async () => {
        const err = new Error('Vercel indisponível');
        Object.assign(err, { status: 503 });
        throw err;
      },
      gcpCreateOrder,
      'createOrder',
    );
    expect(orderAfterFallback).toEqual({ id: 'ord-gcp-1', orderNumber: '2501' });
    expect(gcpCreateOrder).toHaveBeenCalledTimes(2);
  });
});
