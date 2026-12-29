import { describe, expect, it, vi } from 'vitest';
import {
  createForeignChatOwnershipMarker,
  resolveWhatsAppSelectedConversationReadOnly,
  subscribeSelectedWhatsAppChatDoc,
  WhatsAppChatOwnershipStatus,
} from '../../src/app/utils/whatsappConversationAccess';
import { WhatsAppConversation } from '../../src/app/types';

/**
 * Correção 3 (P2C do Codex no PR #453): reiniciar a assinatura do
 * documento da conversa aberta UMA única vez quando `checkChatOwnership`
 * resolve `own` após erro terminal (`permission-denied`).
 */

const PHONE = '5511975526876';
const partnerA = { uid: 'partner-a', isAdmin: false };
const admin = { uid: 'admin-1', isAdmin: true };
const ownCustomer = { userId: 'partner-a' };

interface SubRecord {
  phone: string;
  onChat: (chat: WhatsAppConversation | null) => void;
  onError: (err: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

function ownDoc(text = 'Primeira mensagem'): WhatsAppConversation {
  return {
    id: PHONE,
    phone: PHONE,
    customerName: 'Cliente Novo',
    customerId: 'cust-a',
    userId: 'partner-a',
    lastMessageText: text,
    lastMessageTimestamp: '2026-12-28T20:00:00.000Z',
    lastMessageSender: 'customer',
    unreadCount: 0,
  };
}

function setupHarness(
  viewer = partnerA,
  checkImpl: (phones: string[]) => Promise<Record<string, WhatsAppChatOwnershipStatus>> = async () => ({
    [PHONE]: 'own',
  })
) {
  const subs: SubRecord[] = [];
  const subscribeConversation = vi.fn(
    (
      phone: string,
      onChat: (chat: WhatsAppConversation | null) => void,
      onError: (err: unknown) => void
    ) => {
      const rec: SubRecord = { phone, onChat, onError, unsubscribe: vi.fn() };
      subs.push(rec);
      return rec.unsubscribe;
    }
  );
  const checkChatOwnership = vi.fn(checkImpl);
  let state: {
    phone: string;
    chat: WhatsAppConversation | null | undefined;
    ownershipUnresolvedAfterError?: boolean;
  } | null = null;

  const handle = subscribeSelectedWhatsAppChatDoc<WhatsAppConversation>({
    phone: PHONE,
    viewer,
    subscribeConversation,
    checkChatOwnership,
    createForeignMarker: createForeignChatOwnershipMarker,
    onStateChange: (next) => {
      state = next;
    },
  });

  const isReadOnly = () =>
    resolveWhatsAppSelectedConversationReadOnly(viewer, PHONE, {
      chatDoc: state && state.phone === PHONE ? state.chat : undefined,
      customer: ownCustomer,
      ownershipUnresolvedAfterError:
        state && state.phone === PHONE ? Boolean(state.ownershipUnresolvedAfterError) : false,
    });

  return {
    subs,
    subscribeConversation,
    checkChatOwnership,
    getState: () => state,
    isReadOnly,
    cleanup: handle.unsubscribe,
    retry: handle.retry,
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('subscribeSelectedWhatsAppChatDoc — reinício único em `own` (P2C Codex)', () => {
  it('corrida da conversa nova: erro → callable own → reinicia 1x → snapshot próprio libera composer', async () => {
    const h = setupHarness();
    expect(h.subs).toHaveLength(1);

    h.subs[0].onError(new Error('permission-denied'));
    // Enquanto o callable não resolve: selo ativo (fail-closed).
    expect(h.isReadOnly()).toBe(true);

    await flush();
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(1);
    // Listener morto foi desinscrito e uma nova assinatura foi aberta.
    expect(h.subs[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.subs).toHaveLength(2);
    // Ainda selado até o snapshot chegar.
    expect(h.isReadOnly()).toBe(true);

    // Snapshot fresco entrega o documento próprio: selo cai e composer libera.
    const doc = ownDoc();
    h.subs[1].onChat(doc);
    expect(h.getState()?.chat).toBe(doc);
    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(false);
    expect(h.isReadOnly()).toBe(false);
  });

  it('anti-loop: após reinício, segundo erro + segundo own NÃO reinicia novamente e mantém selado', async () => {
    const h = setupHarness();
    expect(h.subs).toHaveLength(1);

    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(h.subs).toHaveLength(2);
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(1);

    // Segundo erro na assinatura reiniciada + segundo `own`: trava anti-loop.
    h.subs[1].onError(new Error('permission-denied'));
    await flush();
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(2);
    expect(h.subs).toHaveLength(2);
    expect(h.subs[1].unsubscribe).not.toHaveBeenCalled();
    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(true);
    expect(h.isReadOnly()).toBe(true);
  });

  it('troca de seleção no meio: resposta own atrasada não reinicia nem altera estado', async () => {
    let resolveOwn!: (val: Record<string, WhatsAppChatOwnershipStatus>) => void;
    const h = setupHarness(
      partnerA,
      () =>
        new Promise((resolve) => {
          resolveOwn = resolve;
        })
    );

    h.subs[0].onError(new Error('permission-denied'));
    const stateBeforeCleanup = h.getState();

    // Troca de seleção / desmontagem antes do callable responder.
    h.cleanup();
    expect(h.subs[0].unsubscribe).toHaveBeenCalledTimes(1);

    resolveOwn({ [PHONE]: 'own' });
    await flush();

    // Nenhum reinício e nenhuma mutação após cleanup.
    expect(h.subs).toHaveLength(1);
    expect(h.getState()).toBe(stateBeforeCleanup);
  });

  it('absent e other: sem reinício (absent libera, other sela)', async () => {
    const absent = setupHarness(partnerA, async () => ({ [PHONE]: 'absent' }));
    absent.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(absent.subs).toHaveLength(1);
    expect(absent.getState()?.chat).toBeNull();
    expect(absent.getState()?.ownershipUnresolvedAfterError).toBe(false);
    expect(absent.isReadOnly()).toBe(false);

    const other = setupHarness(partnerA, async () => ({ [PHONE]: 'other' }));
    other.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(other.subs).toHaveLength(1);
    expect(other.getState()?.chat?.userId).toBeTruthy();
    expect(other.getState()?.ownershipUnresolvedAfterError).toBe(false);
    expect(other.isReadOnly()).toBe(true);
  });

  it('callable rejeitado: sem reinício e permanece selado (fail-closed)', async () => {
    const h = setupHarness(partnerA, async () => {
      throw new Error('network-error');
    });
    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(h.subs).toHaveLength(1);
    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(true);
    expect(h.isReadOnly()).toBe(true);
  });

  it('admin: erro não chama callable, sem reinício e permanece selado', async () => {
    const h = setupHarness(admin);
    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(h.checkChatOwnership).not.toHaveBeenCalled();
    expect(h.subs).toHaveLength(1);
    expect(h.getState()).toBeNull();
    expect(h.isReadOnly()).toBe(true);
  });

  it('P1 release #454: rejeição do callable fica terminal selada até retry; retry com own + snapshot libera composer', async () => {
    const h = setupHarness(partnerA);
    h.checkChatOwnership
      .mockRejectedValueOnce(new Error('transient-error'))
      .mockResolvedValueOnce({ [PHONE]: 'own' });

    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    // Terminal selado enquanto não há retry manual.
    expect(h.isReadOnly()).toBe(true);
    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(true);
    expect(h.subs).toHaveLength(1);

    // Nada muda sozinho.
    await flush();
    expect(h.subs).toHaveLength(1);
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(1);

    // Usuário aciona retry: listener morto é substituído por nova assinatura.
    h.retry();
    expect(h.subs[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.subs).toHaveLength(2);

    // Novo erro + callable responde own -> novo ciclo permite 1 reinício.
    h.subs[1].onError(new Error('permission-denied'));
    await flush();
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(2);
    expect(h.subs).toHaveLength(3);
    expect(h.isReadOnly()).toBe(true);

    // Snapshot do documento próprio chega: selo cai e composer libera.
    const doc = ownDoc('Recuperada após retry');
    h.subs[2].onChat(doc);
    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(false);
    expect(h.getState()?.chat).toBe(doc);
    expect(h.isReadOnly()).toBe(false);
  });

  it('P1 release #454: retry com callable other confirma bloqueio e encerra estado não resolvido (sem retry)', async () => {
    const h = setupHarness(partnerA);
    h.checkChatOwnership
      .mockRejectedValueOnce(new Error('transient-error'))
      .mockResolvedValueOnce({ [PHONE]: 'other' });

    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(true);

    h.retry();
    expect(h.subs).toHaveLength(2);
    h.subs[1].onError(new Error('permission-denied'));
    await flush();

    expect(h.getState()?.ownershipUnresolvedAfterError).toBe(false);
    expect(h.getState()?.chat?.userId).toBeTruthy();
    expect(h.isReadOnly()).toBe(true);
  });

  it('P1 release #454: retry após cleanup/troca de seleção é no-op e não toca a seleção nova', async () => {
    const h = setupHarness(partnerA, async () => {
      throw new Error('transient-error');
    });
    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    const stateBeforeCleanup = h.getState();

    h.cleanup();
    h.retry();
    await flush();

    expect(h.subs).toHaveLength(1);
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(1);
    expect(h.getState()).toBe(stateBeforeCleanup);
  });

  it('P1 release #454: retries repetidos com rejeição repetida abrem ciclos explícitos sem laço automático', async () => {
    const h = setupHarness(partnerA, async () => {
      throw new Error('transient-error');
    });

    h.subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(h.subs).toHaveLength(1);
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(1);

    h.retry();
    expect(h.subs).toHaveLength(2);
    h.subs[1].onError(new Error('permission-denied'));
    await flush();
    expect(h.subs).toHaveLength(2);
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(2);
    expect(h.isReadOnly()).toBe(true);

    h.retry();
    expect(h.subs).toHaveLength(3);
    h.subs[2].onError(new Error('permission-denied'));
    await flush();
    expect(h.subs).toHaveLength(3);
    expect(h.checkChatOwnership).toHaveBeenCalledTimes(3);
    expect(h.isReadOnly()).toBe(true);
  });

  it('P2 rodada 6: fio composto próprio resolve own, reinicia listener 1x e libera edição sem retry manual', async () => {
    const COMPOSITE_ID = `${PHONE}__partner-a`;
    const subs: SubRecord[] = [];
    const subscribeConversation = vi.fn(
      (
        docId: string,
        onChat: (chat: WhatsAppConversation | null) => void,
        onError: (err: unknown) => void
      ) => {
        const rec: SubRecord = { phone: docId, onChat, onError, unsubscribe: vi.fn() };
        subs.push(rec);
        return rec.unsubscribe;
      }
    );
    const checkChatOwnership = vi.fn(async (phones: string[]) => ({
      [phones[0]]: 'own' as WhatsAppChatOwnershipStatus,
    }));
    let state: {
      phone: string;
      chat: WhatsAppConversation | null | undefined;
      ownershipUnresolvedAfterError?: boolean;
    } | null = null;

    const handle = subscribeSelectedWhatsAppChatDoc<WhatsAppConversation>({
      phone: COMPOSITE_ID,
      viewer: partnerA,
      subscribeConversation,
      checkChatOwnership,
      createForeignMarker: createForeignChatOwnershipMarker,
      onStateChange: (next) => {
        state = next;
      },
    });

    const isReadOnly = () =>
      resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
        chatDoc: state && state.phone === COMPOSITE_ID ? state.chat : undefined,
        customer: ownCustomer,
        ownershipUnresolvedAfterError:
          state && state.phone === COMPOSITE_ID ? Boolean(state.ownershipUnresolvedAfterError) : false,
      });

    subs[0].onError(new Error('permission-denied'));
    expect(isReadOnly()).toBe(true);

    await flush();
    expect(checkChatOwnership).toHaveBeenCalledWith([COMPOSITE_ID]);
    expect(subs[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(subs).toHaveLength(2);
    expect(subs[1].phone).toBe(COMPOSITE_ID);

    const compositeDoc: WhatsAppConversation = {
      ...ownDoc('Conversa avulsa composta'),
      id: COMPOSITE_ID,
    };
    subs[1].onChat(compositeDoc);
    expect(state?.ownershipUnresolvedAfterError).toBe(false);
    expect(state?.chat).toBe(compositeDoc);
    expect(isReadOnly()).toBe(false);

    handle.unsubscribe();
  });

  it('P2 rodada 6: retry manual (#455) funciona sobre fio composto próprio após erro transiente', async () => {
    const COMPOSITE_ID = `${PHONE}__partner-a`;
    const subs: SubRecord[] = [];
    const subscribeConversation = vi.fn(
      (
        docId: string,
        onChat: (chat: WhatsAppConversation | null) => void,
        onError: (err: unknown) => void
      ) => {
        const rec: SubRecord = { phone: docId, onChat, onError, unsubscribe: vi.fn() };
        subs.push(rec);
        return rec.unsubscribe;
      }
    );
    const checkChatOwnership = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient-error'))
      .mockResolvedValueOnce({ [COMPOSITE_ID]: 'own' });
    let state: {
      phone: string;
      chat: WhatsAppConversation | null | undefined;
      ownershipUnresolvedAfterError?: boolean;
    } | null = null;

    const handle = subscribeSelectedWhatsAppChatDoc<WhatsAppConversation>({
      phone: COMPOSITE_ID,
      viewer: partnerA,
      subscribeConversation,
      checkChatOwnership,
      createForeignMarker: createForeignChatOwnershipMarker,
      onStateChange: (next) => {
        state = next;
      },
    });

    const isReadOnly = () =>
      resolveWhatsAppSelectedConversationReadOnly(partnerA, PHONE, {
        chatDoc: state && state.phone === COMPOSITE_ID ? state.chat : undefined,
        customer: ownCustomer,
        ownershipUnresolvedAfterError:
          state && state.phone === COMPOSITE_ID ? Boolean(state.ownershipUnresolvedAfterError) : false,
      });

    subs[0].onError(new Error('permission-denied'));
    await flush();
    expect(isReadOnly()).toBe(true);
    expect(state?.ownershipUnresolvedAfterError).toBe(true);

    handle.retry();
    expect(subs).toHaveLength(2);
    subs[1].onError(new Error('permission-denied'));
    await flush();
    expect(checkChatOwnership).toHaveBeenCalledTimes(2);
    expect(checkChatOwnership).toHaveBeenLastCalledWith([COMPOSITE_ID]);
    expect(subs).toHaveLength(3);

    const compositeDoc: WhatsAppConversation = {
      ...ownDoc('Composto recuperado no retry'),
      id: COMPOSITE_ID,
    };
    subs[2].onChat(compositeDoc);
    expect(state?.ownershipUnresolvedAfterError).toBe(false);
    expect(isReadOnly()).toBe(false);

    handle.unsubscribe();
  });
});
