// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatSidebar } from '../../src/app/components/whatsapp/ChatSidebar';
import { ChatArea } from '../../src/app/components/whatsapp/ChatArea';
import { MessageBubble } from '../../src/app/components/whatsapp/MessageBubble';

/**
 * Fase 2 — selo de somente-leitura na UI: label textual "Somente leitura"
 * na lista e no cabeçalho, composer substituído por texto explicativo,
 * filtro de dono visível só para admin (props presentes) e retry selado.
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

const sidebarChat = {
  id: '5511999998888',
  phone: '5511999998888',
  customerName: 'Teste 1',
  lastMessageText: 'Oi',
  lastMessageTimestamp: '2026-12-10T10:00:00.000Z',
  lastMessageSender: 'customer' as const,
  unreadCount: 0,
};

function sidebarProps(extra: Record<string, unknown> = {}) {
  return {
    searchQuery: '',
    setSearchQuery: () => {},
    filterMode: 'all' as const,
    setFilterMode: () => {},
    loadingConversations: false,
    conversationError: null,
    mergedConversations: [sidebarChat],
    selectedPhone: null,
    onSelectChat: () => {},
    onNewChat: () => {},
    ...extra,
  };
}

function areaProps(extra: Record<string, unknown> = {}) {
  return {
    selectedPhone: '5511999998888',
    activeCustomer: { name: 'Teste 1', phone: '5511999998888' },
    activeCustomerOrders: [],
    displayedMessages: [],
    syncingMessages: false,
    inputText: '',
    sending: false,
    onClearSelectedPhone: () => {},
    onSyncMessages: () => {},
    onOpenWhatsAppWeb: () => {},
    onDeleteMessage: () => {},
    onRetryMessage: () => {},
    onSendMessage: () => {},
    onSetInputText: () => {},
    onNewChatOpen: () => {},
    messagesEndRef: { current: null },
    textareaRef: { current: null },
    isSelectionMode: false,
    selectedMessageIds: new Set<string>(),
    onToggleSelectionMode: () => {},
    onToggleMessageSelection: () => {},
    onSelectAll: () => {},
    onClearSelection: () => {},
    onBulkDelete: () => {},
    ...extra,
  };
}

describe('Selo de somente-leitura — UI', () => {
  it('lista mostra a label "Somente leitura" em conversa selada e não mostra nas demais', async () => {
    const sealed = await render(<ChatSidebar {...sidebarProps({ mergedConversations: [{ ...sidebarChat, readOnly: true }] })} />);
    expect(sealed.textContent).toContain('Somente leitura');

    const open = await render(<ChatSidebar {...sidebarProps()} />);
    expect(open.textContent).not.toContain('Somente leitura');
  });

  it('filtro de dono aparece só quando o callback é passado (admin) e dispara a troca', async () => {
    const onOwnerFilterChange = vi.fn();
    const el = await render(
      <ChatSidebar {...sidebarProps({ ownerFilter: 'all', onOwnerFilterChange })} />
    );
    expect(el.textContent).toContain('Minhas');
    expect(el.textContent).toContain('De parceiros');

    const btn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('De parceiros'));
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onOwnerFilterChange).toHaveBeenCalledWith('partners');

    const noFilter = await render(<ChatSidebar {...sidebarProps()} />);
    expect(noFilter.textContent).not.toContain('De parceiros');
  });

  it('conversa selada: cabeçalho com label, sem campo de texto/envio e com texto explicativo', async () => {
    const el = await render(<ChatArea {...areaProps({ readOnly: true })} />);
    expect(el.textContent).toContain('Somente leitura');
    expect(el.textContent).toContain('conversa de outro parceiro');
    expect(el.querySelector('textarea')).toBeNull();
    const sendBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Enviar');
    expect(sendBtn).toBeUndefined();
    // Modelos rápidos desabilitados
    const templateBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Pronto'));
    if (templateBtn) expect((templateBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('conversa própria: composer ativo e sem label', async () => {
    const el = await render(<ChatArea {...areaProps()} />);
    expect(el.textContent).not.toContain('Somente leitura');
    expect(el.querySelector('textarea')).not.toBeNull();
  });

  it('retry de mensagem falhada fica selado: nenhum botão acionável de reenvio', async () => {
    const onRetryMessage = vi.fn();
    const failed = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'me' as const,
      text: 'Olá',
      status: 'failed' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    const el = await render(
      <ChatArea {...areaProps({ readOnly: true, displayedMessages: [failed], onRetryMessage })} />
    );
    // Asserção explícita de AUSÊNCIA: no selo, "Falha" é texto (span), nunca botão.
    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Falha'));
    expect(retryBtn).toBeUndefined();
    expect(onRetryMessage).not.toHaveBeenCalled();
  });

  it('controle do retry: conversa própria com mensagem falhada TEM botão de reenvio acionável', async () => {
    const onRetryMessage = vi.fn();
    const failed = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'me' as const,
      text: 'Olá',
      status: 'failed' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    const el = await render(
      <ChatArea {...areaProps({ displayedMessages: [failed], onRetryMessage })} />
    );
    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Falha'));
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      retryBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onRetryMessage).toHaveBeenCalledTimes(1);
  });

  it('conversa selada com seleção prévia: barra de lote com "Apagar" NÃO renderiza', async () => {
    const msg = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'customer' as const,
      text: 'Oi',
      status: 'delivered' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    const el = await render(
      <ChatArea
        {...areaProps({
          readOnly: true,
          isSelectionMode: true,
          selectedMessageIds: new Set(['m1']),
          displayedMessages: [msg],
        })}
      />
    );
    const bulkBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Apagar'));
    expect(bulkBtn).toBeUndefined();
    expect(el.textContent).not.toContain('selecionada(s)');
  });

  it('controle da barra de lote: conversa própria em modo seleção MOSTRA "Apagar (1)"', async () => {
    const msg = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'customer' as const,
      text: 'Oi',
      status: 'delivered' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    const el = await render(
      <ChatArea
        {...areaProps({
          isSelectionMode: true,
          selectedMessageIds: new Set(['m1']),
          displayedMessages: [msg],
        })}
      />
    );
    const bulkBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Apagar (1)'));
    expect(bulkBtn).toBeTruthy();
    expect((bulkBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it('flip do selo com seleção ativa (estado residual): checkbox some e clique na bolha não alterna', async () => {
    const onToggleMessageSelection = vi.fn();
    const msg = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'customer' as const,
      text: 'Oi',
      status: 'delivered' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    // Root próprio: a célula é a TROCA de props no meio da sessão (o selo
    // liga com a conversa aberta e a página ainda segura isSelectionMode).
    const flipContainer = document.createElement('div');
    document.body.appendChild(flipContainer);
    const flipRoot = createRoot(flipContainer);
    const bubbleText = () =>
      Array.from(flipContainer.querySelectorAll('div')).find((d) => d.textContent === 'Oi');
    try {
      // Controle anti-vacuidade: sem selo, em modo seleção, o checkbox
      // existe e o clique na bolha alterna a seleção.
      await act(async () => {
        flipRoot.render(
          <ChatArea
            {...areaProps({
              isSelectionMode: true,
              selectedMessageIds: new Set(['m1']),
              displayedMessages: [msg],
              onToggleMessageSelection,
            })}
          />
        );
      });
      expect(flipContainer.querySelector('[role="checkbox"]')).not.toBeNull();
      await act(async () => {
        bubbleText()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(onToggleMessageSelection).toHaveBeenCalledWith('m1');
      onToggleMessageSelection.mockClear();

      // Flip: readOnly liga e as props de seleção chegam RESIDUAIS
      // (isSelectionMode ainda true) — nenhum render pode mostrar
      // checkbox operável em conversa selada.
      await act(async () => {
        flipRoot.render(
          <ChatArea
            {...areaProps({
              readOnly: true,
              isSelectionMode: true,
              selectedMessageIds: new Set(['m1']),
              displayedMessages: [msg],
              onToggleMessageSelection,
            })}
          />
        );
      });
      expect(flipContainer.querySelector('[role="checkbox"]')).toBeNull();
      await act(async () => {
        bubbleText()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(onToggleMessageSelection).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        flipRoot.unmount();
      });
      flipContainer.remove();
    }
  });

  it('bolha selada: item "Selecionar várias" ausente no dropdown e no menu de contexto', async () => {
    const msg = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'customer' as const,
      text: 'Olá',
      status: 'delivered' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    const el = await render(
      <MessageBubble msg={msg as any} isMe={false} onDelete={() => {}} onRetry={() => {}} readOnly />
    );

    // Texto agregado dos menus Radix abertos (portais fora do container).
    const openMenusText = () =>
      Array.from(document.querySelectorAll('[role="menu"]'))
        .map((m) => m.textContent || '')
        .join(' ');

    // Dropdown (botão de 3 pontos)
    const trigger = Array.from(el.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label')?.includes('Opções da mensagem')
    );
    expect(trigger).toBeTruthy();
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // Menu aberto de verdade (controle anti-vacuidade) e item selado ausente
    expect(openMenusText()).toContain('Copiar texto');
    expect(openMenusText()).not.toContain('Selecionar várias');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    // Menu de contexto (botão direito sobre a bolha)
    const textDiv = Array.from(el.querySelectorAll('div')).find((d) => d.textContent === 'Olá');
    expect(textDiv).toBeTruthy();
    await act(async () => {
      textDiv!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
    });
    expect(openMenusText()).toContain('Copiar texto');
    expect(openMenusText()).not.toContain('Selecionar várias');
  });

  it('controle dos menus: bolha própria MOSTRA "Selecionar várias" no dropdown', async () => {
    const msg = {
      id: 'm1',
      chatId: '5511999998888',
      phone: '5511999998888',
      sender: 'customer' as const,
      text: 'Olá',
      status: 'delivered' as const,
      timestamp: '2026-12-10T10:00:00.000Z',
    };
    const el = await render(
      <MessageBubble msg={msg as any} isMe={false} onDelete={() => {}} onRetry={() => {}} />
    );
    const trigger = Array.from(el.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label')?.includes('Opções da mensagem')
    );
    expect(trigger).toBeTruthy();
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const menusText = Array.from(document.querySelectorAll('[role="menu"]'))
      .map((m) => m.textContent || '')
      .join(' ');
    expect(menusText).toContain('Selecionar várias');
  });

  it('posse não verificada (P1 release #454): cópia honesta com botão "Tentar novamente" e sem afirmar que é de outro parceiro', async () => {
    const onRetryOwnershipCheck = vi.fn();
    const el = await render(
      <ChatArea
        {...areaProps({
          readOnly: true,
          ownershipUnresolved: true,
          onRetryOwnershipCheck,
        })}
      />
    );
    expect(el.textContent).toContain('Não foi possível verificar esta conversa');
    expect(el.textContent).toContain('Posse não verificada');
    expect(el.textContent).not.toContain('Somente leitura — conversa de outro parceiro');
    expect(el.querySelector('textarea')).toBeNull();

    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tentar novamente')
    );
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      retryBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onRetryOwnershipCheck).toHaveBeenCalledTimes(1);
  });

  it('selo confirmado (other/admin): mantém texto "Somente leitura — conversa de outro parceiro" sem botão de retry', async () => {
    const el = await render(<ChatArea {...areaProps({ readOnly: true, ownershipUnresolved: false })} />);
    expect(el.textContent).toContain('conversa de outro parceiro');
    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tentar novamente')
    );
    expect(retryBtn).toBeUndefined();
  });
});
