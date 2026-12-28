// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Customer, Order, WhatsAppConversation } from '../../src/app/types';
import { buildWhatsAppConversationList } from '../../src/app/utils/whatsappConversationMerge';
import { WhatsAppConversationViewer } from '../../src/app/utils/whatsappConversationAccess';

/**
 * Ciclo de vida da fonte dedicada dos documentos FALTANTES
 * (`useWhatsAppMissingChatDocs`) × TROCA DE PAPEL com a superfície
 * montada — follow-up da rodada 1 do P2 do #447.
 *
 * A semântica do erro de assinatura é DEPENDENTE DO PAPEL
 * (`resolveWhatsAppChatDocStateOnSubscriptionError`: admin → não
 * resolvido; parceiro → resolvido-ausente). Uma resolução gravada
 * carrega, portanto, a proveniência do papel que a produziu. O
 * defeito: a reconciliação capturava o papel na criação da
 * assinatura e nunca revisitava — promovido a admin AO VIVO
 * (AuthContext entrega sem desmontar; ProtectedRoute só desmonta
 * em loading/sem perfil), o parceiro deixava para trás os `null`
 * (resolvido-ausente) e as assinaturas mortas (tombstone do erro
 * terminal): nada renascia como admin, e o merge sintetizava a
 * linha com o dono do cliente — conversa de parceiro em "Minhas"
 * sem selo pela sessão inteira, a célula exata do P2 do #447.
 *
 * Correção esperada: ao mudar `isAdmin` ou `uid`, TODAS as
 * assinaturas de documentos faltantes caem e `resolvedChatDocs`
 * limpa; a reconstrução pelo efeito existente recria tudo sob o
 * papel corrente. A fonte irmã (assinatura da conversa aberta,
 * #440) já trata a mesma transição assim: teardown + reassina.
 *
 * Nível de prova: o hook real (a reconciliação extraída da página)
 * com a fronteira `firebaseWhatsAppService` mockada — a página
 * inteira não monta no Vitest (dívida registrada no
 * revisor-rigido.md); o interleaving papel→erro→troca de papel é
 * exercitado de verdade, com o merge real consumindo o mapa
 * resultante na célula decisiva.
 */

const { subscribeConversationMock, checkChatOwnershipMock } = vi.hoisted(() => ({
  subscribeConversationMock: vi.fn(),
  checkChatOwnershipMock: vi.fn(),
}));

vi.mock('../../src/services/firebaseWhatsAppService', () => ({
  firebaseWhatsAppService: {
    subscribeConversation: subscribeConversationMock,
    checkChatOwnership: checkChatOwnershipMock,
  },
}));

import { useWhatsAppMissingChatDocs } from '../../src/app/hooks/useWhatsAppMissingChatDocs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const PHONE = '5511975526876';

interface SubRecord {
  phone: string;
  onChat: (chat: WhatsAppConversation | null) => void;
  onError: (err: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

const subRecords: SubRecord[] = [];

function customerOf(owner: string, id = 'cust-1'): Customer {
  return {
    id,
    name: 'Cliente Compartilhado',
    phone: '(11) 97552-6876',
    createdAt: '2026-12-01T12:00:00.000Z',
    userId: owner,
  } as unknown as Customer;
}

function chatDocOf(owner: string): WhatsAppConversation {
  return {
    id: PHONE,
    phone: PHONE,
    customerName: 'Nome Gravado Na Conversa',
    userId: owner,
    lastMessageText: 'Oi',
    lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
    lastMessageSender: 'customer',
    unreadCount: 1,
  } as WhatsAppConversation;
}

const noOrders = [] as Order[];

let latestResolved: ReadonlyMap<string, WhatsAppConversation | null> = new Map();

interface ProbeProps {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  viewer: WhatsAppConversationViewer;
}

function Probe(props: ProbeProps) {
  latestResolved = useWhatsAppMissingChatDocs(props);
  return null;
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function renderProbe(props: ProbeProps) {
  if (!root) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(<Probe {...props} />);
  });
}

beforeEach(() => {
  subRecords.length = 0;
  latestResolved = new Map();
  subscribeConversationMock.mockReset();
  checkChatOwnershipMock.mockReset();
  checkChatOwnershipMock.mockResolvedValue({ [PHONE]: 'absent' });
  subscribeConversationMock.mockImplementation(
    (
      phone: string,
      onChat: SubRecord['onChat'],
      onError: SubRecord['onError']
    ) => {
      const record: SubRecord = { phone, onChat, onError, unsubscribe: vi.fn() };
      subRecords.push(record);
      return record.unsubscribe;
    }
  );
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = undefined;
  }
  container?.remove();
  container = undefined;
});

describe('useWhatsAppMissingChatDocs — proveniência por papel das resoluções', () => {
  it('promoção parceiro → admin AO VIVO: o null do papel antigo não sobrevive, a assinatura renasce e o merge volta ao fail-safe', async () => {
    // Sessão como PARCEIRO (uid user-1): o documento faltante é
    // assinado e a assinatura morre em erro terminal
    // (permission-denied — as regras negam a leitura ao parceiro).
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(1);
    expect(subRecords[0].phone).toBe(PHONE);

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
      await Promise.resolve();
      await Promise.resolve();
    });
    // Semântica de parceiro (com callable confirmando absent): resolvido-ausente.
    expect(latestResolved.get(PHONE)).toBeNull();

    // PROMOÇÃO AO VIVO: o AuthContext entrega isAdmin=true sem
    // desmontar a tela, e a base passa a ser a do admin (o cliente
    // do telefone agora é do próprio user-1).
    await renderProbe({
      conversations: [],
      customers: [customerOf('user-1')],
      viewer: { uid: 'user-1', isAdmin: true },
    });

    // A assinatura morta renasce sob o papel corrente…
    expect(subscribeConversationMock).toHaveBeenCalledTimes(2);
    expect(subRecords[1].phone).toBe(PHONE);
    // …e o null gravado como parceiro NÃO sobrevive: o telefone
    // volta a NÃO resolvido até a nova assinatura responder.
    expect(latestResolved.has(PHONE)).toBe(false);

    // A célula exata do P2: com o mapa pós-troca, o merge NÃO
    // sintetiza a linha com o dono do cliente do admin — fail-safe
    // (sem dono presumido, selada, fora de "Minhas").
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('user-1')],
      orders: noOrders,
      isAdmin: true,
      currentUserId: 'user-1',
      isFilterActive: false,
      resolvedChatDocs: latestResolved,
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId ?? null).toBeNull();
    expect(item!.readOnly).toBe(true);

    // Sob o papel de admin, erro terminal da nova assinatura NÃO
    // vira ausente (a regra do P2-1 do #440, agora na fonte nova).
    await act(async () => {
      subRecords[1].onError(new Error('permission-denied'));
    });
    expect(latestResolved.has(PHONE)).toBe(false);

    // E quando o documento real chega pela assinatura renascida, a
    // linha nasce do DOCUMENTO (dono de parceiro), selada.
    await act(async () => {
      subRecords[1].onChat(chatDocOf('partner-a'));
    });
    expect(latestResolved.get(PHONE)?.userId).toBe('partner-a');
  });

  it('troca de uid (outra conta, mesmo papel): teardown da assinatura viva, reassina e limpa a resolução', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    await act(async () => {
      subRecords[0].onChat(chatDocOf('partner-a'));
    });
    expect(latestResolved.get(PHONE)?.userId).toBe('partner-a');

    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-2', isAdmin: false },
    });

    // A assinatura da conta anterior cai (unsubscribe real — ela
    // estava viva) e uma nova nasce para a conta corrente.
    expect(subRecords[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribeConversationMock).toHaveBeenCalledTimes(2);
    // A resolução da conta anterior não governa a nova sessão.
    expect(latestResolved.has(PHONE)).toBe(false);
  });

  it('SEM troca de papel: re-render não derruba assinatura nem perde a resolução', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    expect(latestResolved.get(PHONE)).toBeNull();

    // Novo render com o MESMO papel (objetos novos, mesmos valores):
    // a reconciliação é idempotente — nada renasce, nada se perde.
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(1);
    expect(subRecords[0].unsubscribe).not.toHaveBeenCalled();
    expect(latestResolved.get(PHONE)).toBeNull();
  });

  it('callback enfileirado da assinatura derrubada na troca de papel não escreve nem pisa na assinatura nova', async () => {
    // Assinatura VIVA como parceiro; a troca de uid a derruba e uma
    // nova nasce. Um callback já enfileirado da assinatura morta
    // (snapshot ou erro chegando depois do teardown) carrega a
    // semântica do papel antigo: não pode gravar resolução nem
    // substituir o registro da assinatura nova por um tombstone.
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-2', isAdmin: false },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(2);

    // Callbacks velhos, disparados depois da troca: ignorados.
    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
      subRecords[0].onChat(chatDocOf('partner-a'));
    });
    expect(latestResolved.has(PHONE)).toBe(false);

    // A assinatura nova segue íntegra e é a que resolve.
    await act(async () => {
      subRecords[1].onChat(chatDocOf('partner-a'));
    });
    expect(latestResolved.get(PHONE)?.userId).toBe('partner-a');

    // E o registro dela não virou tombstone: a desmontagem a
    // derruba de verdade.
    await act(async () => {
      root!.unmount();
    });
    root = undefined;
    expect(subRecords[1].unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('desmontar a tela derruba as assinaturas vivas dos documentos faltantes', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: true },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      root!.unmount();
    });
    root = undefined;
    expect(subRecords[0].unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('useWhatsAppMissingChatDocs — snapshot seguido de erro terminal (P2 do #448)', () => {
  it('admin: snapshot ausente → erro terminal apaga a resolução velha e o merge volta ao fail-safe', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('user-1')],
      viewer: { uid: 'user-1', isAdmin: true },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(1);

    // Snapshot ausente (ex.: cache local) antes da negação do servidor.
    await act(async () => {
      subRecords[0].onChat(null);
    });
    expect(latestResolved.has(PHONE)).toBe(true);
    expect(latestResolved.get(PHONE)).toBeNull();

    // Erro terminal do admin: a resolução anterior NÃO pode sobreviver.
    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    expect(latestResolved.has(PHONE)).toBe(false);

    // Merge volta ao fail-safe (sem dono presumido, selada, fora de "Minhas").
    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('user-1')],
      orders: noOrders,
      isAdmin: true,
      currentUserId: 'user-1',
      isFilterActive: false,
      resolvedChatDocs: latestResolved,
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId ?? null).toBeNull();
    expect(item!.readOnly).toBe(true);

    // Tombstone mantém a assinatura encerrada sem loop no mesmo papel.
    await renderProbe({
      conversations: [],
      customers: [customerOf('user-1')],
      viewer: { uid: 'user-1', isAdmin: true },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(1);
    expect(latestResolved.has(PHONE)).toBe(false);

    // Troca de papel invalida o tombstone e reassina sob o novo papel.
    await renderProbe({
      conversations: [],
      customers: [customerOf('user-1')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(2);
    expect(latestResolved.has(PHONE)).toBe(false);
  });

  it('admin: snapshot com documento existente → erro terminal apaga a resolução velha e falha fechado', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('user-1')],
      viewer: { uid: 'user-1', isAdmin: true },
    });

    await act(async () => {
      subRecords[0].onChat(chatDocOf('user-1'));
    });
    expect(latestResolved.get(PHONE)?.userId).toBe('user-1');

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    expect(latestResolved.has(PHONE)).toBe(false);

    const list = buildWhatsAppConversationList({
      conversations: [],
      customers: [customerOf('user-1')],
      orders: noOrders,
      isAdmin: true,
      currentUserId: 'user-1',
      isFilterActive: false,
      resolvedChatDocs: latestResolved,
    });
    const item = list.find((c) => c.phone === PHONE);
    expect(item).toBeDefined();
    expect(item!.userId ?? null).toBeNull();
    expect(item!.readOnly).toBe(true);
  });

  it('parceiro: snapshot ausente → erro terminal permanece resolvido-ausente (null)', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onChat(null);
    });
    expect(latestResolved.get(PHONE)).toBeNull();

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    expect(latestResolved.has(PHONE)).toBe(true);
    expect(latestResolved.get(PHONE)).toBeNull();

    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });
    expect(subscribeConversationMock).toHaveBeenCalledTimes(1);
    expect(latestResolved.get(PHONE)).toBeNull();
  });

  it('parceiro: snapshot com documento existente → erro terminal converte para resolvido-ausente (null)', async () => {
    await renderProbe({
      conversations: [],
      customers: [customerOf('partner-a')],
      viewer: { uid: 'user-1', isAdmin: false },
    });

    await act(async () => {
      subRecords[0].onChat(chatDocOf('partner-a'));
    });
    expect(latestResolved.get(PHONE)?.userId).toBe('partner-a');

    await act(async () => {
      subRecords[0].onError(new Error('permission-denied'));
    });
    expect(latestResolved.has(PHONE)).toBe(true);
    expect(latestResolved.get(PHONE)).toBeNull();
  });
});
