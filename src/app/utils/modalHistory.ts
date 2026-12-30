/**
 * Gerenciador de histórico do navegador/celular para Modais, Dialogs, Alert-Dialogs e Sheets.
 *
 * Permite que o botão físico ou gesto de 'Voltar' do celular (Android/iOS)
 * feche o modal atualmente aberto, em vez de descarregar a página atual
 * ou retornar para a tela anterior (ex: login).
 */

import * as React from 'react';

interface ModalEntry {
  id: string;
  originUrl: string;
  close: () => void;
  canClose?: () => boolean;
}

const modalStack: ModalEntry[] = [];
let pendingProgrammaticPops = 0;
let isPopstateDispatching = false;
let popTimeout: ReturnType<typeof setTimeout> | null = null;

function requestHistoryBack() {
  pendingProgrammaticPops++;
  if (popTimeout) clearTimeout(popTimeout);
  popTimeout = setTimeout(() => {
    pendingProgrammaticPops = 0;
    popTimeout = null;
  }, 500);

  try {
    window.history.back();
  } catch (err) {
    pendingProgrammaticPops = Math.max(0, pendingProgrammaticPops - 1);
    console.warn('Erro ao restaurar histórico após fechar modal:', err);
  }
}

function isOrphanedModalState(state: unknown) {
  if (!state || typeof state !== 'object' || !('__modalId' in state)) return false;
  const modalId = (state as { __modalId?: unknown }).__modalId;
  return typeof modalId === 'string' && !modalStack.some((entry) => entry.id === modalId);
}

function consumeOrphanedModalState(state: unknown) {
  if (isOrphanedModalState(state)) requestHistoryBack();
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    // Se o popstate veio de um history.back() disparado programaticamente por nós, ignore
    if (pendingProgrammaticPops > 0) {
      pendingProgrammaticPops--;
      if (popTimeout) {
        clearTimeout(popTimeout);
        popTimeout = null;
      }
      // Se todos os modais fecharam no mesmo ciclo, pode haver um sentinel antigo
      // abaixo do sentinel removido. Consuma-o para não exigir outro Back vazio.
      consumeOrphanedModalState(event.state);
      return;
    }

    // Fecha o modal do topo da pilha se houver algum aberto
    const topModal = modalStack[modalStack.length - 1];
    if (topModal) {
      let mayClose = true;
      try {
        mayClose = topModal.canClose?.() !== false;
      } catch {
        mayClose = false;
      }

      if (!mayClose) {
        // O usuário voltou enquanto a operação do modal ainda está protegida.
        // Recria o sentinel na mesma URL e mantém a entrada no topo da pilha.
        try {
          const state = window.history.state;
          const currentState = state && typeof state === 'object' ? state : {};
          window.history.pushState({ ...currentState, __modalId: topModal.id }, '', window.location.href);
        } catch (err) {
          console.warn('Não foi possível manter o modal no histórico durante uma operação:', err);
        }
        return;
      }

      modalStack.pop();
      isPopstateDispatching = true;
      try {
        topModal.close();
      } finally {
        isPopstateDispatching = false;
      }
      return;
    }

    consumeOrphanedModalState(event.state);
  });
}

/**
 * Registra a abertura de um modal na pilha.
 * Insere um estado no histórico para interceptar o botão voltar do celular.
 */
export function registerModal(id: string, close: () => void, canClose?: () => boolean): () => void {
  if (typeof window === 'undefined') return () => {};

  const originUrl = window.location.pathname + window.location.search;

  try {
    const currentState = window.history.state || {};
    window.history.pushState({ ...currentState, __modalId: id }, '', window.location.href);
  } catch (err) {
    console.warn('Não foi possível registrar estado no histórico para o modal:', err);
  }

  modalStack.push({ id, originUrl, close, canClose });

  return () => {
    const index = modalStack.findIndex((m) => m.id === id);
    if (index !== -1) {
      const entry = modalStack[index];
      modalStack.splice(index, 1);

      // Se foi fechado programaticamente (usuário clicou em X, Salvar, Cancelar, etc.)
      // e ainda estamos na mesma URL onde o modal foi aberto, removemos a entrada do histórico
      if (!isPopstateDispatching) {
        const currentUrl = window.location.pathname + window.location.search;
        const currentState = window.history.state;
        const ownsCurrentSentinel = Boolean(
          currentState && typeof currentState === 'object' && currentState.__modalId === entry.id,
        );
        if (currentUrl === entry.originUrl && ownsCurrentSentinel) {
          requestHistoryBack();
        }
      }
    }
  };
}

/**
 * Hook do React para sincronizar o estado aberto de um modal com o histórico do navegador.
 */
export function useModalHistory(isOpen: boolean, onClose?: () => void, canClose?: () => boolean) {
  const id = React.useId();
  const onCloseRef = React.useRef(onClose);
  const canCloseRef = React.useRef(canClose);
  onCloseRef.current = onClose;
  canCloseRef.current = canClose;

  React.useEffect(() => {
    if (!isOpen) return;

    return registerModal(id, () => {
      onCloseRef.current?.();
    }, () => canCloseRef.current?.() !== false);
  }, [isOpen, id]);
}
