import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useFirebaseCustomers } from '../../hooks/useFirebaseCustomers';
import { useOrders } from '../../contexts/OrdersContext';
import { firebaseWhatsAppService, WhatsAppStatusResult } from '../../services/firebaseWhatsAppService';
import { WhatsAppMessage, WhatsAppConversation, Customer } from '../types';
import { normalizePhoneForWhatsApp, formatPhoneForDisplay } from '../utils/whatsapp';
import {
  buildWhatsAppConversationList,
  filterWhatsAppConversationsForDisplay,
  isSyntheticWhatsAppConversationId,
} from '../utils/whatsappConversationMerge';
import { resolveWhatsAppActiveCustomer } from '../utils/whatsappActiveCustomer';
import { useWhatsAppMissingChatDocs } from '../hooks/useWhatsAppMissingChatDocs';
import {
  createForeignChatOwnershipMarker,
  resolveWhatsAppBulkDeleteConfirmAction,
  resolveWhatsAppSealFlipCleanup,
  resolveWhatsAppSelectedConversationReadOnly,
  subscribeSelectedWhatsAppChatDoc,
  WhatsAppOwnerFilter,
} from '../utils/whatsappConversationAccess';
import { secureRandomId } from '../utils/random';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { MessageSquare, Plus, RefreshCw, Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '../components/ui/dialog';
import { cn } from '../components/ui/utils';

// Components
import { ChatSidebar } from '../components/whatsapp/ChatSidebar';
import { ChatArea } from '../components/whatsapp/ChatArea';
import { NewChatModal } from '../components/whatsapp/NewChatModal';

export function WhatsAppChat() {
  const { user, isAdmin } = useAuth();
  const { customers, loading: customersLoading } = useFirebaseCustomers();
  const { orders, selectedUserIds, isFilterActive, selectedFilterLabel, clearUserFilter } = useOrders();

  const [conversations, setConversations] = useState<WhatsAppConversation[]>([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [conversationError, setConversationError] = useState<string | null>(null);
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [activeCustomer, setActiveCustomer] = useState<{
    name: string;
    phone: string;
    customerId?: string;
  } | null>(null);

  const partnerScopeKey = [...selectedUserIds].sort().join('|');

  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [messageLimit, setMessageLimit] = useState(10);
  const [optimisticMessages, setOptimisticMessages] = useState<WhatsAppMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'unread' | 'with_orders'>('all');
  const [ownerFilter, setOwnerFilter] = useState<WhatsAppOwnerFilter>('all');

  const [newChatModalOpen, setNewChatModalOpen] = useState(false);

  // Status da Conexão WhatsApp
  const [instanceStatus, setInstanceStatus] = useState<WhatsAppStatusResult | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  // Sincronização e Exclusão de Mensagens
  const [syncingMessages, setSyncingMessages] = useState(false);
  const [messageToDelete, setMessageToDelete] = useState<WhatsAppMessage | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Seleção múltipla
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(new Set());

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const openChatRequestIdRef = useRef(0);

  useEffect(() => () => {
    openChatRequestIdRef.current += 1;
  }, []);

  React.useLayoutEffect(() => {
    openChatRequestIdRef.current += 1;
    if (inputText.trim()) toast.warning('O texto não enviado foi descartado ao trocar de parceiro ou conta.');
    setSelectedPhone(null);
    setSelectedChatId(null);
    setActiveCustomer(null);
    setMessages([]);
    setOptimisticMessages([]);
    setInputText('');
    setSelectedMessageIds(new Set());
    setIsSelectionMode(false);
    setMessageToDelete(null);
    setOwnerFilter('all');
  }, [partnerScopeKey, user?.uid]);

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTo({
        top: messagesContainerRef.current.scrollHeight,
        behavior,
      });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior });
    }
  };

  const checkStatus = async () => {
    setCheckingStatus(true);
    try {
      const res = await firebaseWhatsAppService.getInstanceStatus();
      setInstanceStatus(res);
    } catch {
      // Ignora erro
    } finally {
      setCheckingStatus(false);
    }
  };

  useEffect(() => {
    checkStatus();
  }, []);

  useEffect(() => {
    setLoadingConversations(true);
    setConversationError(null);
    const unsubscribe = firebaseWhatsAppService.subscribeConversations(
      (chats) => {
        setConversations(chats);
        setLoadingConversations(false);
      },
      () => {
        setLoadingConversations(false);
        setConversationError('Não foi possível carregar as conversas.');
      },
      isAdmin
    );
    return () => unsubscribe();
  }, [user?.uid, isAdmin]);

  // Fonte dedicada dos documentos FALTANTES da lista (achado P2 do
  // Codex no PR de release #447): a reconciliação completa
  // (telefones faltantes → assinaturas → mapa tri-estado que o merge
  // consome) vive no hook `useWhatsAppMissingChatDocs` — ver o
  // desenho e a proveniência por papel lá.
  const resolvedChatDocs = useWhatsAppMissingChatDocs({
    conversations,
    customers,
    viewer: { uid: user?.uid, isAdmin },
  });

  // Lista mesclada COMPLETA, construída uma única vez, SEM os filtros de
  // apresentação da sidebar (busca/filterMode/ownerFilter). É ela — e
  // nunca a lista exibida — que alimenta a decisão do selo da conversa
  // aberta: permissão não muda com filtro de apresentação (achado do
  // Codex no PR #440: a sintetizada do próprio admin sumia da lista
  // filtrada e a conversa aberta selava até limpar o filtro).
  const unfilteredMergedConversations = useMemo(
    () =>
      buildWhatsAppConversationList({
        conversations,
        customers,
        orders,
        isAdmin,
        currentUserId: user?.uid,
        isFilterActive,
        resolvedChatDocs,
      }),
    [conversations, customers, orders, isAdmin, user?.uid, isFilterActive, resolvedChatDocs]
  );

  // Lista EXIBIDA na sidebar: derivada da completa aplicando os filtros
  // de apresentação. Só a exibição consome esta lista.
  const mergedConversations = useMemo(
    () =>
      filterWhatsAppConversationsForDisplay(unfilteredMergedConversations, {
        filterMode,
        searchQuery,
        ownerFilter,
        viewer: { uid: user?.uid, isAdmin },
      }),
    [unfilteredMergedConversations, filterMode, searchQuery, ownerFilter, user?.uid, isAdmin]
  );

  // Fase 2: fonte dedicada do documento da conversa selecionada
  // (`whatsapp_chats/<phone>` por ID, assinatura de documento único).
  // A decisão do selo da conversa aberta lê o PRÓPRIO item, nunca uma
  // lista: a assinatura da lista tem `limit(100)` e perde a conversa
  // antiga — empurrada para fora dos 100 mais recentes, ela sumia de
  // todas as fontes e a conversa aberta do próprio dono selava
  // (3º achado do Codex no PR #440). O estado é chaveado pelo telefone:
  // documento de uma conversa nunca alimenta a decisão de outra.
  // `chat: null` = documento resolvido como inexistente (sintetizada);
  // estado ausente/divergente = fonte ainda não resolveu.
  const [selectedChatDocState, setSelectedChatDocState] = useState<{
    phone: string;
    chat: WhatsAppConversation | null | undefined;
    ownershipUnresolvedAfterError?: boolean;
  } | null>(null);

  const selectedChatDocRetryRef = useRef<(() => void) | null>(null);

  const activeChatDocKey =
    selectedChatId && !isSyntheticWhatsAppConversationId(selectedChatId)
      ? selectedChatId
      : selectedPhone;

  useEffect(() => {
    if (!activeChatDocKey) {
      selectedChatDocRetryRef.current = null;
      return;
    }
    const handle = subscribeSelectedWhatsAppChatDoc<WhatsAppConversation>({
      phone: activeChatDocKey,
      viewer: { uid: user?.uid, isAdmin },
      subscribeConversation: firebaseWhatsAppService.subscribeConversation,
      checkChatOwnership: firebaseWhatsAppService.checkChatOwnership,
      createForeignMarker: createForeignChatOwnershipMarker,
      onStateChange: setSelectedChatDocState,
    });
    selectedChatDocRetryRef.current = handle.retry;
    return () => {
      selectedChatDocRetryRef.current = null;
      handle.unsubscribe();
    };
  }, [activeChatDocKey, isAdmin, user?.uid]);

  const selectedChatDoc =
    selectedChatDocState && selectedChatDocState.phone === activeChatDocKey
      ? selectedChatDocState.chat
      : undefined;

  const selectedOwnershipUnresolvedAfterError =
    selectedChatDocState && selectedChatDocState.phone === activeChatDocKey
      ? Boolean(selectedChatDocState.ownershipUnresolvedAfterError)
      : false;

  // Cliente casado pelo telefone da conversa selecionada — a fonte da
  // sintetizada quando o documento não existe. É o PRIMEIRO cliente da
  // base com o telefone, o mesmo cujo dono a lista sintetiza no merge.
  const selectedCustomer = useMemo(
    () =>
      selectedPhone
        ? customers.find((c) => normalizePhoneForWhatsApp(c.phone) === selectedPhone) ?? null
        : null,
    [customers, selectedPhone]
  );

  // Selo da conversa aberta (ver resolveWhatsAppSelectedConversationReadOnly):
  // documento dedicado primeiro, cliente casado quando não há documento,
  // fail closed enquanto nenhuma das duas resolve. Declarado antes do
  // efeito das mensagens, que o usa para não marcar conversa selada
  // como lida.
  const selectedReadOnly = useMemo(
    () =>
      resolveWhatsAppSelectedConversationReadOnly({ uid: user?.uid, isAdmin }, selectedPhone, {
        chatDoc: selectedChatDoc,
        customer: selectedCustomer,
        ownershipUnresolvedAfterError: selectedOwnershipUnresolvedAfterError,
      }),
    [selectedPhone, selectedChatDoc, selectedCustomer, selectedOwnershipUnresolvedAfterError, user?.uid, isAdmin]
  );

  // Fase 2: se o selo liga com a conversa já aberta (erro terminal da
  // fonte dedicada, ou documento de outro dono que nasce no meio da
  // sessão), NENHUM estado residual de escrita sobrevive ao flip de
  // permissão: o modo de seleção sai na hora (seleções feitas antes do
  // selo não ressuscitam se ele desligar depois) e os diálogos de
  // exclusão abertos fecham — a tela selada não exibe a confirmação
  // operável da escrita que o selo nega. Exceção declarada: exclusão
  // EM VOO na virada — o diálogo dela não fecha por baixo da operação
  // (botões desabilitados, e o onOpenChange já recusa o fechamento
  // pelo usuário); quem fecha é o handler ao concluir, e se a
  // conclusão deixar o diálogo aberto (erro), este efeito reexecuta
  // com a flag de voo desligada e fecha — as flags de voo estão nas
  // dependências justamente para isso. A decisão é de
  // resolveWhatsAppSealFlipCleanup.
  useEffect(() => {
    const cleanup = resolveWhatsAppSealFlipCleanup(selectedReadOnly, {
      messageToDeletePending: Boolean(messageToDelete),
      bulkDeleteDialogOpen,
      deletingMessage,
      bulkDeleting,
    });
    if (cleanup.clearSelection) {
      setIsSelectionMode(false);
      setSelectedMessageIds(new Set());
    }
    if (cleanup.closeMessageDeleteDialog) setMessageToDelete(null);
    if (cleanup.closeBulkDeleteDialog) setBulkDeleteDialogOpen(false);
  }, [selectedReadOnly, messageToDelete, bulkDeleteDialogOpen, deletingMessage, bulkDeleting]);

  useEffect(() => {
    if (!selectedPhone) {
      setMessages([]);
      setOptimisticMessages([]);
      setMessageLimit(10); // Reset limit when changing chats
      return;
    }

    setOptimisticMessages([]);
    let active = true;
    const unsubscribe = firebaseWhatsAppService.subscribeMessages(
      selectedPhone, 
      (msgs) => {
        if (!active) return;
        setMessages(msgs);
        if (messageLimit === 10) {
          // Only scroll to bottom on initial load
          setTimeout(() => scrollToBottom('smooth'), 100);
        }
      },
      undefined,
      messageLimit,
      isAdmin,
      activeChatDocKey || undefined
    );

    // Fase 2: conversa selada NÃO é marcada como lida pelo admin — o
    // contador de não-lidas é do dono da conversa e o backend recusaria
    // a escrita (a chamada viraria unhandled rejection a cada abertura).
    if (!selectedReadOnly) {
      firebaseWhatsAppService.markChatAsRead(selectedPhone, activeChatDocKey || undefined);
    }

    return () => { active = false; unsubscribe(); };
  }, [selectedPhone, activeChatDocKey, messageLimit, user?.uid, isAdmin, selectedReadOnly]);

  useEffect(() => {
    if (!selectedPhone) return;

    // O vínculo gravado na conversa manda (ver whatsappActiveCustomer.ts):
    // casar o cliente só por telefone ligava a conversa ao cliente do
    // parceiro errado e o envio morria no 403 do authorizeChat. O
    // documento vem da MESMA fonte dedicada do selo (assinatura do
    // documento por ID, tri-estado em `selectedChatDoc`) — nunca da
    // lista de conversas, cuja assinatura tem `limit(100)`: fora dos
    // 100 mais recentes, o documento sumia da fonte e a resolução caía
    // no match por telefone, revivendo o 403 com telefone duplicado
    // entre donos (follow-up P2-2 do PR #440).
    const resolved = resolveWhatsAppActiveCustomer({
      selectedPhone,
      chatDoc: selectedChatDoc,
      customers,
    });

    setActiveCustomer((prev) => {
      // Enquanto clientes/conversas ainda carregam, não rebaixa uma
      // identidade já definida para esta conversa (ex.: recém-escolhida
      // na lista) à identidade crua do telefone.
      if (
        !resolved.customerId &&
        resolved.name === selectedPhone &&
        prev &&
        prev.phone === selectedPhone
      ) {
        return prev;
      }
      return resolved;
    });
  }, [selectedPhone, customers, selectedChatDoc]);

  const displayedMessages = useMemo(() => {
    if (optimisticMessages.length === 0) return messages;

    const pending = optimisticMessages.filter((opt) => {
      if (opt.status === 'failed') return true;
      return !messages.some(
        (m) =>
          m.sender === 'me' &&
          m.text === opt.text &&
          Math.abs(new Date(m.timestamp).getTime() - new Date(opt.timestamp).getTime()) < 60000
      );
    });

    return [...messages, ...pending].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
  }, [messages, optimisticMessages]);

  const handleRetryFailedMessage = (failedMsg: WhatsAppMessage) => {
    if (selectedReadOnly) {
      toast.info('Somente leitura — conversa de outro parceiro. O reenvio está desabilitado.');
      return;
    }
    setInputText(failedMsg.text);
    setOptimisticMessages((prev) => prev.filter((m) => m.id !== failedMsg.id));
    if (textareaRef.current) {
      textareaRef.current.focus();
    }
    toast.info('Texto restaurado para reenvio.');
  };

  const handleSendMessage = async () => {
    if (selectedReadOnly) {
      toast.info('Somente leitura — conversa de outro parceiro. O envio está desabilitado.');
      return;
    }
    const text = inputText.trim();
    if (!text || !selectedPhone) return;

    const tempId = `opt_${Date.now()}_${secureRandomId()}`;
    const tempMsg: WhatsAppMessage = {
      id: tempId,
      chatId: activeChatDocKey || selectedPhone,
      phone: selectedPhone,
      customerName: activeCustomer?.name,
      customerId: activeCustomer?.customerId,
      sender: 'me',
      text,
      status: 'pending',
      timestamp: new Date().toISOString(),
    };

    setInputText('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }

    setOptimisticMessages((prev) => [...prev, tempMsg]);
    setTimeout(() => scrollToBottom('smooth'), 50);

    setSending(true);
    try {
      await firebaseWhatsAppService.sendMessage(
        selectedPhone,
        text,
        activeCustomer?.name,
        activeCustomer?.customerId,
        activeChatDocKey || undefined
      );
      setTimeout(() => {
        setOptimisticMessages((prev) => prev.filter((m) => m.id !== tempId));
      }, 1000);
      setTimeout(() => scrollToBottom('smooth'), 150);
    } catch (err: any) {
      console.error('[WhatsAppChat] Erro ao enviar mensagem:', err);
      toast.error(err.message || 'Erro ao enviar mensagem para o WhatsApp.');
      setOptimisticMessages((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: 'failed' } : m))
      );
    } finally {
      setSending(false);
    }
  };

  const handleDeleteMessage = async () => {
    if (!messageToDelete || !selectedPhone || deletingMessage) return;
    if (selectedReadOnly) {
      toast.info('Somente leitura — conversa de outro parceiro. Não é possível apagar mensagens.');
      setMessageToDelete(null);
      return;
    }
    setDeletingMessage(true);
    try {
      const res = await firebaseWhatsAppService.deleteMessage(
        selectedPhone,
        messageToDelete.id,
        messageToDelete.evolutionMessageId,
        activeChatDocKey || undefined
      );
      toast.success(res.message || 'Mensagem apagada com sucesso!');
      setMessageToDelete(null);
    } catch (err: any) {
      console.error('[WhatsAppChat] Erro ao apagar mensagem:', err);
      toast.error(err.message || 'Erro ao apagar mensagem.');
    } finally {
      setDeletingMessage(false);
    }
  };

  const handleSyncMessages = async () => {
    if (selectedReadOnly) {
      toast.info('Somente leitura — conversa de outro parceiro. Não é possível sincronizar mensagens.');
      return;
    }
    if (!selectedPhone || syncingMessages) return;
    setSyncingMessages(true);
    try {
      const res = await firebaseWhatsAppService.syncMessages(selectedPhone, activeChatDocKey || undefined);
      if (res.success) {
        toast.success(res.message || `${res.count || 0} mensagem(ns) sincronizada(s)!`);
      } else {
        toast.info(res.message || 'Nenhuma nova mensagem para sincronizar.');
      }
    } catch (err: any) {
      console.error('[WhatsAppChat] Erro ao sincronizar mensagens:', err);
      toast.error(err.message || 'Erro ao sincronizar mensagens com o WhatsApp.');
    } finally {
      setSyncingMessages(false);
    }
  };

  const handleToggleSelectionMode = () => {
    setIsSelectionMode((prev) => {
      if (prev) setSelectedMessageIds(new Set());
      return !prev;
    });
  };

  const handleToggleMessageSelection = (id: string) => {
    setSelectedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedMessageIds.size === displayedMessages.length && displayedMessages.length > 0) {
      setSelectedMessageIds(new Set());
    } else {
      setSelectedMessageIds(new Set(displayedMessages.map((m) => m.id)));
    }
  };

  const handleClearSelection = () => {
    setSelectedMessageIds(new Set());
    setIsSelectionMode(false);
  };

  const handleOpenBulkDelete = () => {
    if (selectedMessageIds.size === 0 || !selectedPhone) return;
    setBulkDeleteDialogOpen(true);
  };

  const handleConfirmBulkDelete = async () => {
    // A ordem das guardas é decisão de resolveWhatsAppBulkDeleteConfirmAction:
    // o ramo do selo vem ANTES do esvaziamento da seleção (senão o
    // confirmar de um diálogo aberto com a seleção zerada — pelo flip
    // do selo ou por qualquer outro caminho — ficava inerte, sem
    // fechar nem avisar), e seleção vazia/sem conversa FECHA o diálogo.
    const confirmAction = resolveWhatsAppBulkDeleteConfirmAction({
      readOnly: selectedReadOnly,
      bulkDeleting,
      selectedCount: selectedMessageIds.size,
      hasPhone: Boolean(selectedPhone),
    });
    if (confirmAction === 'ignore') return;
    if (confirmAction === 'blocked-read-only') {
      toast.info('Somente leitura — conversa de outro parceiro. Não é possível apagar mensagens.');
      setBulkDeleteDialogOpen(false);
      return;
    }
    if (confirmAction === 'close-empty' || !selectedPhone) {
      setBulkDeleteDialogOpen(false);
      return;
    }
    setBulkDeleting(true);

    const messagesToDelete = displayedMessages.filter((m) => selectedMessageIds.has(m.id));

    try {
      const results = await Promise.allSettled(
        messagesToDelete.map((msg) =>
          firebaseWhatsAppService.deleteMessage(
            selectedPhone,
            msg.id,
            msg.evolutionMessageId,
            activeChatDocKey || undefined
          )
        )
      );

      const successCount = results.filter(
        (r) => r.status === 'fulfilled' && (r.value as any)?.success !== false
      ).length;

      if (successCount > 0) {
        toast.success(`${successCount} mensagem(ns) apagada(s) com sucesso!`);
      } else {
        toast.error('Não foi possível apagar as mensagens selecionadas.');
      }
      handleClearSelection();
      setBulkDeleteDialogOpen(false);
    } catch (err: any) {
      console.error('[WhatsAppChat] Erro ao apagar mensagens em lote:', err);
      toast.error(err.message || 'Erro ao apagar mensagens em lote.');
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleSelectChat = (phone: string, name?: string, custId?: string, chatId?: string) => {
    const requestId = ++openChatRequestIdRef.current;
    const clean = normalizePhoneForWhatsApp(phone);
    if (!clean) return;
    // Trocar de conversa encerra o modo de seleção: seleção/diálogo da
    // conversa anterior nunca vazam para a próxima (em especial, para
    // uma conversa selada em somente leitura).
    setIsSelectionMode(false);
    setSelectedMessageIds(new Set());
    setMessageToDelete(null);

    if (isSyntheticWhatsAppConversationId(chatId)) {
      // Linha sintetizada: nunca usar o ID sintético como ID de documento.
      // Resolve pelo telefone + cliente via ensureConversation, que decide
      // o fio real no servidor (<phone> ou <phone>__<uid>).
      const resolvedName = name || formatPhoneForDisplay(clean);
      void firebaseWhatsAppService
        .ensureConversation(clean, resolvedName, custId)
        .then((res) => {
          if (openChatRequestIdRef.current !== requestId) return;
          setSelectedPhone(clean);
          setSelectedChatId(res?.chatId || clean);
          setActiveCustomer({
            name: resolvedName,
            phone: clean,
            customerId: custId,
          });
        })
        .catch((err: any) => {
          if (openChatRequestIdRef.current !== requestId) return;
          toast.error(err?.message || 'Não foi possível iniciar a conversa.');
        });
      return;
    }

    setSelectedPhone(clean);
    setSelectedChatId(chatId || clean);
    if (name) {
      setActiveCustomer({
        name,
        phone: clean,
        customerId: custId,
      });
    }
  };

  const handleNewChatModalOpenChange = (open: boolean) => {
    if (!open) {
      openChatRequestIdRef.current += 1;
    }
    setNewChatModalOpen(open);
  };

  const handleStartNewChatWithCustomer = async (c: Customer) => {
    const clean = normalizePhoneForWhatsApp(c.phone);
    if (!clean) {
      toast.error('Cliente não possui telefone válido.');
      return;
    }
    if (!isAdmin) {
      const requestId = ++openChatRequestIdRef.current;
      try {
        const res = await firebaseWhatsAppService.ensureConversation(clean, c.name, c.id);
        if (openChatRequestIdRef.current !== requestId) return;
        handleSelectChat(clean, c.name, c.id, res?.chatId || clean);
        setNewChatModalOpen(false);
      } catch (err: any) {
        if (openChatRequestIdRef.current !== requestId) return;
        toast.error(err?.message || 'Não foi possível iniciar a conversa.');
      }
      return;
    }
    void firebaseWhatsAppService.ensureConversation(clean, c.name, c.id).catch(() => {});
    handleSelectChat(clean, c.name, c.id, clean);
    setNewChatModalOpen(false);
  };

  const handleStartCustomChat = async (customPhone: string, customName: string) => {
    const clean = normalizePhoneForWhatsApp(customPhone);
    if (!clean || clean.length < 10) {
      toast.error('Por favor, informe um número de telefone com DDD válido.');
      return;
    }
    const name = customName.trim() || formatPhoneForDisplay(clean);
    if (!isAdmin) {
      const requestId = ++openChatRequestIdRef.current;
      try {
        const res = await firebaseWhatsAppService.ensureConversation(clean, name);
        if (openChatRequestIdRef.current !== requestId) return;
        handleSelectChat(clean, name, undefined, res?.chatId || clean);
        setNewChatModalOpen(false);
      } catch (err: any) {
        if (openChatRequestIdRef.current !== requestId) return;
        toast.error(err?.message || 'Não foi possível iniciar a conversa.');
      }
      return;
    }
    void firebaseWhatsAppService.ensureConversation(clean, name).catch(() => {});
    handleSelectChat(clean, name, undefined, clean);
    setNewChatModalOpen(false);
  };

  const handleOpenWhatsAppWeb = () => {
    if (!selectedPhone) return;
    const encoded = encodeURIComponent(inputText);
    const url = `https://wa.me/${selectedPhone}${encoded ? `?text=${encoded}` : ''}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const activeCustomerOrders = useMemo(() => {
    if (!selectedPhone) return [];
    return orders.filter((o) => {
      const oPhone = normalizePhoneForWhatsApp(o.customerPhone);
      return oPhone === selectedPhone || (activeCustomer?.customerId && o.customerId === activeCustomer.customerId);
    });
  }, [orders, selectedPhone, activeCustomer]);

  return (
    <div className="flex flex-col h-full w-full overflow-hidden bg-background min-h-0">
      <div className={`px-3 sm:px-4 py-2 sm:py-2.5 luisices-glass border-b items-center justify-between gap-2 sm:gap-3 shrink-0 min-w-0 ${selectedPhone ? 'hidden md:flex' : 'flex'}`}>
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <div className="p-1.5 sm:p-2 bg-primary/10 text-primary rounded-xl shrink-0">
            <MessageSquare className="size-4 sm:size-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <h1 className="text-sm sm:text-base md:text-lg font-bold text-foreground truncate">
                Central de Atendimento
              </h1>
              <Badge
                variant="outline"
                className={`text-[9px] sm:text-[10px] px-1.5 py-0 gap-1 font-semibold shrink-0 ${
                  instanceStatus?.connected
                    ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-600 border-amber-500/30'
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${
                    instanceStatus?.connected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                  }`}
                />
                <span className="hidden sm:inline">WHATSAPP </span>
                <span>
                  {instanceStatus == null
                    ? 'VERIFICANDO...'
                    : instanceStatus.connected
                      ? 'CONECTADO'
                      : 'DESCONECTADO'}
                </span>
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground hidden sm:block truncate">
              Atendimento ao cliente via WhatsApp, histórico em tempo real e modelos rápidos
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={checkStatus}
            disabled={checkingStatus}
            className="h-8 px-2 sm:px-2.5 text-xs gap-1.5 cursor-pointer"
            title="Verificar status da conexão"
          >
            <RefreshCw className={`size-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
            <span className="hidden md:inline">Verificar Conexão</span>
          </Button>

          <Button
            size="sm"
            onClick={() => setNewChatModalOpen(true)}
            className="h-8 px-2.5 sm:px-3 text-xs bg-primary hover:bg-primary/90 text-primary-foreground font-medium gap-1.5 shadow-xs shrink-0 cursor-pointer"
            title="Iniciar Nova Conversa"
          >
            <Plus className="size-3.5" />
            <span className="hidden sm:inline">Nova Conversa</span>
            <span className="sm:hidden">Nova</span>
          </Button>
        </div>
      </div>

      {/* Indicador de Filtro de Parceiro Ativo para Admin */}
      {isFilterActive && (
        <div className="flex items-center justify-between gap-3 px-3 py-2 sm:px-4 sm:py-2.5 rounded-xl border border-primary/25 bg-primary/5 text-primary text-xs sm:text-sm shadow-xs backdrop-blur-sm shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate">
              Exibindo conversas do parceiro: <strong>{selectedFilterLabel}</strong> ({mergedConversations.length} chats)
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={clearUserFilter}
            className="h-6 text-xs px-2 text-primary hover:bg-primary/10 shrink-0 font-medium"
            title="Limpar filtro e exibir conversas de todos os parceiros"
          >
            Ver todas as conversas
          </Button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <ChatSidebar
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          filterMode={filterMode}
          setFilterMode={setFilterMode}
          loadingConversations={loadingConversations}
          conversationError={conversationError}
          mergedConversations={mergedConversations as any}
          selectedPhone={selectedPhone}
          selectedChatId={selectedChatId}
          onSelectChat={handleSelectChat}
          onNewChat={() => setNewChatModalOpen(true)}
          ownerFilter={isAdmin ? ownerFilter : undefined}
          onOwnerFilterChange={isAdmin ? setOwnerFilter : undefined}
        />

        <div
          className={cn(
            'flex-1 flex flex-col h-full bg-background min-w-0 min-h-0',
            selectedPhone
              ? 'fixed inset-0 z-40 md:static md:inset-auto md:z-auto flex'
              : 'hidden md:flex'
          )}
        >
          <ChatArea
            selectedPhone={selectedPhone}
            activeCustomer={activeCustomer as any}
            activeCustomerOrders={activeCustomerOrders}
            displayedMessages={displayedMessages}
            syncingMessages={syncingMessages}
            inputText={inputText}
            sending={sending}
            onClearSelectedPhone={() => {
              openChatRequestIdRef.current += 1;
              setSelectedPhone(null);
              setSelectedChatId(null);
            }}
            onSyncMessages={handleSyncMessages}
            onOpenWhatsAppWeb={handleOpenWhatsAppWeb}
            onDeleteMessage={setMessageToDelete}
            onRetryMessage={handleRetryFailedMessage}
            onSendMessage={handleSendMessage}
            onSetInputText={setInputText}
            onNewChatOpen={() => setNewChatModalOpen(true)}
            onLoadMore={() => setMessageLimit((prev) => prev + 10)}
            hasMore={displayedMessages.length >= messageLimit}
            messagesContainerRef={messagesContainerRef}
            messagesEndRef={messagesEndRef}
            textareaRef={textareaRef}
            isSelectionMode={isSelectionMode}
            selectedMessageIds={selectedMessageIds}
            onToggleSelectionMode={handleToggleSelectionMode}
            onToggleMessageSelection={handleToggleMessageSelection}
            onSelectAll={handleSelectAll}
            onClearSelection={handleClearSelection}
            onBulkDelete={handleOpenBulkDelete}
            readOnly={selectedReadOnly}
            ownershipUnresolved={selectedOwnershipUnresolvedAfterError}
            onRetryOwnershipCheck={
              selectedOwnershipUnresolvedAfterError
                ? () => selectedChatDocRetryRef.current?.()
                : undefined
            }
          />
        </div>
      </div>

      <NewChatModal
        open={newChatModalOpen}
        onOpenChange={handleNewChatModalOpenChange}
        customers={customers}
        customersLoading={customersLoading}
        onStartCustomerChat={handleStartNewChatWithCustomer}
        onStartCustomChat={handleStartCustomChat}
      />

      <Dialog
        open={Boolean(messageToDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingMessage) setMessageToDelete(null);
        }}
      >
        <DialogContent size="sm" noPadding className="max-h-[90dvh] flex flex-col overflow-hidden">
          <DialogHeader className="px-4 sm:px-6 pt-4 sm:pt-6 pb-3 border-b shrink-0">
            <DialogTitle className="text-base font-bold flex items-center gap-2 text-destructive">
              <Trash2 className="size-4 sm:size-5" />
              <span>Apagar mensagem?</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Esta ação apagará a mensagem para todos no WhatsApp e removerá do histórico do sistema.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="px-4 sm:px-6 py-4 space-y-3">
            {messageToDelete && (
              <div className="p-3 bg-muted/60 border rounded-lg text-xs text-foreground whitespace-pre-wrap max-h-36 overflow-y-auto">
                {messageToDelete.text}
              </div>
            )}
          </DialogBody>

          <DialogFooter className="px-4 sm:px-6 py-3 border-t luisices-glass flex items-center justify-end gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              disabled={deletingMessage}
              onClick={() => setMessageToDelete(null)}
              className="h-8 text-xs cursor-pointer"
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={deletingMessage}
              onClick={handleDeleteMessage}
              className="h-8 text-xs gap-1.5 font-semibold cursor-pointer"
            >
              {deletingMessage ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
              <span>{deletingMessage ? 'Apagando...' : 'Apagar para Todos'}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bulkDeleteDialogOpen}
        onOpenChange={(open) => {
          if (!open && !bulkDeleting) setBulkDeleteDialogOpen(false);
        }}
      >
        <DialogContent size="sm" noPadding className="max-h-[90dvh] flex flex-col overflow-hidden">
          <DialogHeader className="px-4 sm:px-6 pt-4 sm:pt-6 pb-3 border-b shrink-0">
            <DialogTitle className="text-base font-bold flex items-center gap-2 text-destructive">
              <Trash2 className="size-4 sm:size-5" />
              <span>Apagar {selectedMessageIds.size} mensagem(ns)?</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Esta ação tentará apagar as mensagens selecionadas para todos no WhatsApp e remover do sistema. Esta ação não pode ser desfeita.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="px-4 sm:px-6 py-3 border-t luisices-glass flex items-center justify-end gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              disabled={bulkDeleting}
              onClick={() => setBulkDeleteDialogOpen(false)}
              className="h-8 text-xs cursor-pointer"
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={bulkDeleting}
              onClick={handleConfirmBulkDelete}
              className="h-8 text-xs gap-1.5 font-semibold cursor-pointer"
            >
              {bulkDeleting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
              <span>{bulkDeleting ? 'Apagando...' : `Confirmar e Apagar (${selectedMessageIds.size})`}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
export default WhatsAppChat;
