import { afterEach, describe, expect, it, vi } from 'vitest';

const { currentUser, fetchMock, callableMock } = vi.hoisted(() => ({
  currentUser: { getIdToken: vi.fn().mockResolvedValue('firebase-user-token') },
  fetchMock: vi.fn(),
  callableMock: vi.fn(),
}));

vi.mock('../../../src/lib/firebase', () => ({
  auth: { currentUser },
  functions: {},
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => callableMock),
}));

vi.mock('../../../src/services/backendRoutingService', () => {
  class VercelInfraError extends Error {
    statusCode?: number;
    constructor(message: string, statusCode?: number) {
      super(message);
      this.name = 'VercelInfraError';
      this.statusCode = statusCode;
    }
  }
  return {
    VercelInfraError,
    executeWithGcpFallback: async (
      _routeKey: string,
      vercelCall: () => Promise<unknown>,
      gcpFallbackCall: () => Promise<unknown>,
    ) => {
      try {
        return await vercelCall();
      } catch (err) {
        if (err instanceof VercelInfraError) {
          return await gcpFallbackCall();
        }
        throw err;
      }
    },
  };
});

import { firebaseAiAgentService } from '../../../src/services/firebaseAiAgentService';

describe('Copiloto WhatsApp gateway routing & GCP fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('envia WhatsApp pelo gateway api.beta/api/communications-admin preservando requestId', async () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br' } });
    fetchMock.mockResolvedValue(Response.json({ success: true, message: 'Enviado' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await firebaseAiAgentService.sendWhatsAppDirectMessage(
      '11999990000',
      'Olá, pedido confirmado!',
      'synthetic_req_id_1234',
    );

    expect(res).toEqual({ success: true, message: 'Enviado' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.beta.luisices.com.br/api/communications-admin',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer firebase-user-token' }),
        body: JSON.stringify({
          action: 'sendWhatsAppDirectMessage',
          phone: '11999990000',
          text: 'Olá, pedido confirmado!',
          requestId: 'synthetic_req_id_1234',
        }),
      }),
    );
    expect(callableMock).not.toHaveBeenCalled();
  });

  it('aciona fallback GCP preservando requestId quando o gateway retorna 502', async () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br' } });
    fetchMock.mockResolvedValue(Response.json({ error: { code: 'internal' } }, { status: 502 }));
    callableMock.mockResolvedValue({ data: { success: true, message: 'Fallback ok' } });
    vi.stubGlobal('fetch', fetchMock);

    const res = await firebaseAiAgentService.sendWhatsAppDirectMessage(
      '11999990000',
      'Olá, pedido confirmado!',
      'synthetic_req_id_5678',
    );

    expect(res).toEqual({ success: true, message: 'Fallback ok' });
    expect(callableMock).toHaveBeenCalledWith({
      phone: '11999990000',
      text: 'Olá, pedido confirmado!',
      requestId: 'synthetic_req_id_5678',
    });
  });

  it('propaga erro de negócio 4xx sem acionar fallback GCP', async () => {
    vi.stubGlobal('window', { location: { hostname: 'beta.luisices.com.br' } });
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'permission-denied', message: 'Sem permissão' } }, { status: 403 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      firebaseAiAgentService.sendWhatsAppDirectMessage('11999990000', 'Teste', 'synthetic_req_id_9012'),
    ).rejects.toMatchObject({ code: 'permission-denied', status: 403 });
    expect(callableMock).not.toHaveBeenCalled();
  });
});
