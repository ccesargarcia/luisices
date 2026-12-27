// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatSidebar } from '../../src/app/components/whatsapp/ChatSidebar';
import { ChatArea } from '../../src/app/components/whatsapp/ChatArea';
import { NewChatModal } from '../../src/app/components/whatsapp/NewChatModal';
import { Customer } from '../../src/app/types';

/**
 * Regressão do bloqueio 4: campos textuais persistidos no Firestore podem
 * vir como número/objeto onde o tipo espera string. Métodos de string sem
 * guarda (`slice`, `toLowerCase`, `includes`) quebravam os componentes da
 * superfície WhatsApp na renderização/busca.
 */

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(node);
  });
  return container;
}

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

async function typeInInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    'value',
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('componentes WhatsApp com nome persistido não-string (bloqueio 4)', () => {
  it('ChatSidebar renderiza fallback WA com customerName numérico', async () => {
    const el = await render(
      <ChatSidebar
        searchQuery=""
        setSearchQuery={() => {}}
        filterMode="all"
        setFilterMode={() => {}}
        loadingConversations={false}
        conversationError={null}
        mergedConversations={[
          {
            id: '5511999998888',
            phone: '5511999998888',
            customerName: 42 as unknown as string,
            lastMessageText: 'Oi',
            lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
            lastMessageSender: 'customer',
            unreadCount: 0,
          },
        ]}
        selectedPhone={null}
        onSelectChat={() => {}}
        onNewChat={() => {}}
      />,
    );
    expect(el.textContent).toContain('WA');
  });

  it('ChatArea renderiza fallback WA com activeCustomer.name numérico', async () => {
    const el = await render(
      <ChatArea
        selectedPhone="5511999998888"
        activeCustomer={{ name: 42 as unknown as string, phone: '5511999998888' }}
        activeCustomerOrders={[]}
        displayedMessages={[]}
        syncingMessages={false}
        inputText=""
        sending={false}
        onClearSelectedPhone={() => {}}
        onSyncMessages={() => {}}
        onOpenWhatsAppWeb={() => {}}
        onDeleteMessage={() => {}}
        onRetryMessage={() => {}}
        onSendMessage={() => {}}
        onSetInputText={() => {}}
        onNewChatOpen={() => {}}
        messagesEndRef={{ current: null }}
        textareaRef={{ current: null }}
        isSelectionMode={false}
        selectedMessageIds={new Set()}
        onToggleSelectionMode={() => {}}
        onToggleMessageSelection={() => {}}
        onSelectAll={() => {}}
        onClearSelection={() => {}}
        onBulkDelete={() => {}}
      />,
    );
    expect(el.textContent).toContain('WA');
  });

  it('NewChatModal renderiza fallback CL e a busca não quebra com nome/e-mail/telefone não-string', async () => {
    const customers = [
      {
        id: 'cust-num',
        name: 42 as unknown as string,
        phone: 11999998888 as unknown as string,
        email: { endereco: 'a@b.com' } as unknown as string,
      },
      {
        id: 'cust-ok',
        name: 'Mariana Silva',
        phone: '(11) 97777-6666',
        email: 'mariana@example.com',
      },
    ] as unknown as Customer[];

    await render(
      <NewChatModal
        open
        onOpenChange={() => {}}
        customers={customers}
        customersLoading={false}
        onStartCustomerChat={() => {}}
        onStartCustomChat={() => {}}
      />,
    );
    // O Dialog (Radix) renderiza em portal no document.body.
    // Lista com nome numérico: fallback do avatar, sem lançar.
    expect(document.body.textContent).toContain('CL');
    expect(document.body.textContent).toContain('Mariana Silva');

    // Busca exercita o filtro (toLowerCase/includes) sobre os campos
    // não-string: não pode lançar e deve achar a cliente válida.
    const input = document.querySelector(
      'input[placeholder*="Pesquisar"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    await typeInInput(input, 'mariana');
    expect(document.body.textContent).toContain('Mariana Silva');

    // Busca sem resultado também não quebra com os campos não-string.
    await typeInInput(input, 'zzz-sem-resultado');
    expect(document.body.textContent).toContain('Nenhum cliente cadastrado');
  });
});
