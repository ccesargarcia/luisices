import { describe, expect, it, vi } from 'vitest';

/**
 * Fonte dedicada do selo da conversa aberta (3º achado do Codex no
 * PR #440): a página assina o documento `whatsapp_chats/<phone>` da
 * conversa selecionada, em vez de procurar o item em listas com teto
 * (`limit(100)`), filtro ou ordenação. Estes testes cobrem a fiação do
 * serviço: referência do documento pelo telefone normalizado, snapshot
 * existente → conversa, snapshot ausente → null, erro terminal →
 * onError (a página decide pelo espectador: admin mantém a fonte não
 * resolvida e o selo fechado; parceiro trata como ausente — ver
 * `resolveWhatsAppChatDocStateOnSubscriptionError`) e repasse do
 * unsubscribe.
 */

const { docMock, onSnapshotMock, unsubscribeMock } = vi.hoisted(() => ({
  docMock: vi.fn((...args: unknown[]) => ({ __ref: args })),
  onSnapshotMock: vi.fn(),
  unsubscribeMock: vi.fn(),
}));

vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser: null },
  db: { __db: true },
  functions: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  doc: docMock,
  onSnapshot: onSnapshotMock,
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

vi.mock('../../src/services/backendRoutingService', () => {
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
    executeWithGcpFallback: vi.fn(),
  };
});

import { firebaseWhatsAppService } from '../../src/services/firebaseWhatsAppService';

type SnapshotCallback = (snap: unknown) => void;
type ErrorCallback = (err: unknown) => void;

function captureSubscription() {
  const captured: { next?: SnapshotCallback; error?: ErrorCallback } = {};
  onSnapshotMock.mockImplementation((_ref: unknown, next: SnapshotCallback, error: ErrorCallback) => {
    captured.next = next;
    captured.error = error;
    return unsubscribeMock;
  });
  return captured;
}

function snapOf(exists: boolean, id: string, data?: Record<string, unknown>) {
  return {
    exists: () => exists,
    id,
    data: () => data ?? {},
  };
}

describe('firebaseWhatsAppService.subscribeConversation — fonte dedicada do documento', () => {
  it('assina o documento whatsapp_chats/<telefone normalizado> e devolve o unsubscribe', () => {
    const captured = captureSubscription();
    const onUpdate = vi.fn();
    const unsubscribe = firebaseWhatsAppService.subscribeConversation('(11) 98888-7777', onUpdate);

    expect(docMock).toHaveBeenCalledWith(expect.anything(), 'whatsapp_chats', '5511988887777');
    expect(onSnapshotMock).toHaveBeenCalledTimes(1);
    expect(typeof captured.next).toBe('function');
    expect(unsubscribe).toBe(unsubscribeMock);
  });

  it('snapshot existente entrega a conversa com id e campos do documento', () => {
    const captured = captureSubscription();
    const onUpdate = vi.fn();
    firebaseWhatsAppService.subscribeConversation('5511988887777', onUpdate);

    captured.next!(
      snapOf(true, '5511988887777', { phone: '5511988887777', userId: 'admin-1', unreadCount: 2 })
    );
    expect(onUpdate).toHaveBeenCalledWith({
      id: '5511988887777',
      phone: '5511988887777',
      userId: 'admin-1',
      unreadCount: 2,
    });
  });

  it('snapshot ausente entrega null (conversa sintetizada: decide o cliente)', () => {
    const captured = captureSubscription();
    const onUpdate = vi.fn();
    firebaseWhatsAppService.subscribeConversation('5511988887777', onUpdate);

    captured.next!(snapOf(false, '5511988887777'));
    expect(onUpdate).toHaveBeenCalledWith(null);
  });

  it('documento que surge depois (ensure/1ª mensagem) chega pelo mesmo canal', () => {
    const captured = captureSubscription();
    const onUpdate = vi.fn();
    firebaseWhatsAppService.subscribeConversation('5511988887777', onUpdate);

    captured.next!(snapOf(false, '5511988887777'));
    captured.next!(
      snapOf(true, '5511988887777', { phone: '5511988887777', userId: 'admin-1', unreadCount: 0 })
    );
    expect(onUpdate).toHaveBeenNthCalledWith(1, null);
    expect(onUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: '5511988887777', userId: 'admin-1' })
    );
  });

  it('erro terminal vai para onError, sem entregar documento', () => {
    const captured = captureSubscription();
    const onUpdate = vi.fn();
    const onError = vi.fn();
    firebaseWhatsAppService.subscribeConversation('5511988887777', onUpdate, onError);

    const err = new Error('permission-denied');
    captured.error!(err);
    expect(onError).toHaveBeenCalledWith(err);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('telefone inválido resolve como ausente, sem assinar nada', () => {
    const onUpdate = vi.fn();
    const unsubscribe = firebaseWhatsAppService.subscribeConversation('abc', onUpdate);

    expect(onUpdate).toHaveBeenCalledWith(null);
    expect(onSnapshotMock).not.toHaveBeenCalled();
    expect(typeof unsubscribe).toBe('function');
  });
});
