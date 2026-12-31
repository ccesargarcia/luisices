import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from './ui/dialog';
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogHeader, ResponsiveDialogTitle, ResponsiveDialogDescription, ResponsiveDialogFooter } from './ui/responsive-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from './ui/alert-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Order, OrderItem, OrderStatus, PaymentStatus, PaymentMethod, Tag, ExchangeItem, GalleryItem, UserProfile, Product, canAccessArchivedOrders, canAccessEmails } from '../types';
import { canCreateOrderGalleryItem, canDeleteOrderRecord, canEditOrderRecord } from '../utils/userPermissions';
import { Trash2, Edit, Copy, Download, Archive, ArchiveRestore, Mail, Loader2, Link2, Link2Off, ChevronDown, AlertTriangle, Sparkles, Clock, Hammer, CheckCircle2, Ban, Save } from 'lucide-react';
import { exportOrderPDF } from '../utils/exportPdf';
import { orderToIllustratedNoteQuote } from '../utils/quoteIllustratedNote';
import { derivePaymentStatus } from '../utils/financialMath';
import { QuoteIllustratedNoteDialog } from './quotes/QuoteIllustratedNoteDialog';
import { canArchiveOrder, getArchiveIneligibleReason } from '../utils/orderArchiveGate';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useFirebaseCustomers } from '../../hooks/useFirebaseCustomers';
import { SendEmailDialog } from './emails/SendEmailDialog';
import { Fragment, useState, useMemo, useEffect } from 'react';
import { firebaseOrderService } from '../../services/firebaseOrderService';
import { firebaseUserService } from '../../services/firebaseUserService';
import { firebaseStorageService } from '../../services/firebaseStorageService';
import { firebaseGalleryService } from '../../services/firebaseGalleryService';
import { firebaseProductService } from '../../services/firebaseProductService';
import { orderTrackingService } from '../../services/orderTrackingService';
import { useAuth } from '../../contexts/AuthContext';
import { useOrders } from '../../contexts/OrdersContext';
import { toast } from 'sonner';
import { parseDecimalMoneyInput } from '../utils/parseDecimalMoneyInput';
import { formatDecimalMoneyInput } from '../utils/formatDecimalMoneyInput';
import { normalizeExchangeItemStatusForEdit } from '../utils/exchanges';
import { reconstructOrderProducts } from '../utils/reconstructOrderProducts';
import { secureRandomId } from '../utils/random';
import { formatDate, formatDateShort } from '../utils/date';
import { ORDER_DETAILS_TABS, ORDER_DETAILS_TAB_VALUES, ORDER_INFO_PART_BY_TAB, ORDER_MORE_ACTIONS, ORDER_STATUS_OPTIONS, DEFAULT_ORDER_DETAILS_TAB, getOrderHeaderDeliveryText, getOrderStatusSelectState, isOrderDetailsTabPersistent, type OrderDetailsTabValue } from '../utils/orderDetailsTabs';
import { useTabSwipeNavigation } from '../../hooks/useTabSwipeNavigation';
import { loadPendingOrderOperation, savePendingOrderOperation, clearPendingOrderOperation, isDefinitiveOrderRejection, PendingOrderOperation } from '../../services/pendingOrderOperations';
import { OrderInfoView } from './orders/OrderInfoView';
import { OrderWhatsAppNoticesSection } from './orders/OrderWhatsAppNoticesSection';
import { shouldShowOrderWhatsAppNoticesFailClosed } from '../utils/whatsappNotices';
import { OrderEditForm, ProductItem, OrderEditState } from './orders/OrderEditForm';
import { MAX_ORDER_ITEMS } from '../utils/orderLimits';
import { OrderAttachmentsSection } from './orders/OrderAttachmentsSection';
import { OrderGallerySection } from './orders/OrderGallerySection';
import { Input } from './ui/input';
import { Progress } from './ui/progress';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

interface OrderDetailsDialogProps {
  order: Order | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdateStatus: (orderId: string, status: OrderStatus) => void;
  onDeleteOrder?: (orderId: string) => void;
  onToggleArchive?: (orderId: string, archive: boolean) => void;
  onOrderUpdated?: (order: Order) => void;
  trackingUrl?: string;
  onTrackingLinkChanged?: (orderId: string, url: string | null) => void;
}

const statusColors = {
  pending: 'bg-yellow-100 text-yellow-800 border-yellow-200',
  'in-progress': 'bg-blue-100 text-blue-800 border-blue-200',
  completed: 'bg-green-100 text-green-800 border-green-200',
  cancelled: 'bg-red-100 text-red-800 border-red-200',
};

const statusLabels = {
  pending: 'Pendente',
  'in-progress': 'Em Produção',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

const statusIcons = {
  pending: Clock,
  'in-progress': Hammer,
  completed: CheckCircle2,
  cancelled: Ban,
};

export interface BuildDraftEditOrderForNoteParams {
  order: Order | null;
  editProducts: ProductItem[];
  editPricingChanged: boolean;
  totalPrice: number;
  editData: Pick<OrderEditState, 'customerName' | 'customerPhone' | 'status' | 'deliveryDate' | 'isExchange' | 'notes'> &
    Partial<Pick<OrderEditState, 'paymentStatus' | 'paymentMethod' | 'paidAmount'>>;
  matchedCustomerId?: string;
}

export function buildDraftEditOrderForNote({
  order,
  editProducts,
  editPricingChanged,
  totalPrice,
  editData,
  matchedCustomerId,
}: BuildDraftEditOrderForNoteParams): Partial<Order> {
  const validItems: OrderItem[] = editProducts
    .filter((p) => p.name.trim())
    .map((p) => {
      const qty = Math.max(1, parseInt(p.quantity, 10) || 1);
      const unit = p.isGift ? 0 : (parseDecimalMoneyInput(String(p.unitPrice || '')) ?? 0);
      return {
        name: p.name.trim(),
        quantity: qty,
        unitPrice: unit,
        isGift: Boolean(p.isGift),
      };
    });

  const totalQty = validItems.reduce((sum, item) => sum + item.quantity, 0) || 1;
  const hasOrderItems = Boolean(order?.items && order.items.length > 0);
  const sameItemCountAsOrder = hasOrderItems && validItems.length === order!.items!.length;
  const itemCountChangedInOrderItems = hasOrderItems && validItems.length !== order!.items!.length;
  const useOriginalPricing = !editPricingChanged && Boolean(order) && !itemCountChangedInOrderItems;

  const validItemsTotal = Number(
    validItems
      .reduce((sum, item) => sum + (item.isGift ? 0 : item.quantity * item.unitPrice), 0)
      .toFixed(2)
  );
  const resolvedPrice = itemCountChangedInOrderItems && !editPricingChanged
    ? validItemsTotal
    : (Number.isFinite(totalPrice) ? totalPrice : (order?.price ?? 0));

  const resolvedItems: OrderItem[] | null | undefined = useOriginalPricing
    ? (sameItemCountAsOrder
        ? order!.items!.map((item, index) => ({
            ...item,
            name: validItems[index].name,
          }))
        : order!.items)
    : validItems;

  const finalPrice = useOriginalPricing ? order!.price : resolvedPrice;
  // Pagamento selecionado na edição (ou o salvo, quando o chamador não o
  // informa): a nota precisa refletir parcial/quitado e o valor em aberto.
  const draftPaidAmount = editData.paidAmount !== undefined
    ? (parseDecimalMoneyInput(String(editData.paidAmount || '0')) ?? 0)
    : (order?.payment?.paidAmount ?? 0);

  return {
    id: order?.id,
    orderNumber: order?.orderNumber?.trim() || 'PEDIDO',
    userId: order?.userId,
    customerId: order?.customerId || matchedCustomerId,
    customerName: editData.customerName.trim() || order?.customerName || 'Cliente',
    customerPhone: editData.customerPhone.trim() || order?.customerPhone || '',
    productName: validItems.map((i) => i.name).join(', ') || order?.productName || 'Itens do pedido',
    quantity: useOriginalPricing ? order!.quantity : totalQty,
    price: finalPrice,
    items: resolvedItems,
    status: editData.status,
    deliveryDate: editData.deliveryDate,
    isExchange: editData.isExchange,
    payment: {
      // Status derivado do valor pago x total atual (como no salvamento):
      // editar um pedido pago aumentando o preço reabre o saldo em aberto.
      status: derivePaymentStatus(finalPrice, draftPaidAmount),
      method: editData.paymentMethod ?? order?.payment?.method ?? null,
      totalAmount: finalPrice,
      paidAmount: draftPaidAmount,
      remainingAmount: Math.max(0, Math.round((finalPrice - draftPaidAmount) * 100) / 100),
      paymentDate: order?.payment?.paymentDate ?? null,
      notes: order?.payment?.notes ?? null,
      history: order?.payment?.history ?? null,
    },
    notes: editData.notes.trim() || undefined,
    createdAt: order?.createdAt,
  };
}

export interface EditPricingState {
  validProducts: ProductItem[];
  editPricingChanged: boolean;
  totalPrice: number;
}

export function computeEditPricingState({
  order,
  editProducts,
  editProductsBaseline,
}: {
  order: Pick<Order, 'price' | 'items'> | null | undefined;
  editProducts: ProductItem[];
  editProductsBaseline: ProductItem[];
}): EditPricingState {
  const validProducts = editProducts.filter((p) => p.name.trim());
  const baselineValidCount = editProductsBaseline.filter((p) => p.name.trim()).length;
  const orderItemsCount = order?.items?.length ?? 0;

  const structuralItemsChanged =
    editProducts.length !== editProductsBaseline.length ||
    validProducts.length !== baselineValidCount ||
    (orderItemsCount > 0 && validProducts.length !== orderItemsCount);

  const editPricingChanged =
    structuralItemsChanged ||
    editProducts.some((product, index) => {
      const baseline = editProductsBaseline[index];
      // O unitPrice de uma linha brinde é ignorado: brinde não entra no total
      // (a soma abaixo já o exclui) e renomeá-lo — digitando ou pelo catálogo —
      // é edição descritiva, não pode descartar o total autoritativo do pedido.
      // A virada de brinde em si continua detectada pela comparação de isGift.
      const unitPriceChanged =
        !product.isGift && !baseline?.isGift && product.unitPrice !== baseline?.unitPrice;
      return (
        product.quantity !== baseline?.quantity ||
        unitPriceChanged ||
        Boolean(product.isGift) !== Boolean(baseline?.isGift)
      );
    });

  if (!editPricingChanged && order) {
    return {
      validProducts,
      editPricingChanged: false,
      totalPrice: order.price,
    };
  }

  const totalPrice = Number(
    validProducts
      .reduce((sum, p) => {
        if (p.isGift) return sum;
        const qty = parseFloat(p.quantity) || 0;
        const unit = parseDecimalMoneyInput(String(p.unitPrice || ''));
        if (unit === null) return Number.NaN;
        return sum + qty * unit;
      }, 0)
      .toFixed(2)
  );

  return {
    validProducts,
    editPricingChanged: true,
    totalPrice,
  };
}

/**
 * Carrega o catálogo de produtos para a edição de um pedido, com guarda de
 * corrida no mesmo padrão da flag `active` usada neste arquivo: a função de
 * cancelamento retornada faz respostas tardias (pedido anterior, edição já
 * encerrada) serem ignoradas em vez de sobrescrever o catálogo atual.
 */
export function loadOrderEditCatalogProducts(
  userId: string,
  callbacks: {
    onLoad: (products: Product[]) => void;
    onError?: (error: unknown) => void;
  }
): () => void {
  let active = true;
  firebaseProductService
    .getProducts(userId)
    .then((products) => {
      if (active) callbacks.onLoad(products);
    })
    .catch((error) => {
      if (active) callbacks.onError?.(error);
    });
  return () => {
    active = false;
  };
}

export function OrderDetailsDialog({ order, open, onOpenChange, onUpdateStatus, onDeleteOrder, onToggleArchive, onOrderUpdated, trackingUrl, onTrackingLinkChanged }: OrderDetailsDialogProps) {
  const { user, userProfile, isAdmin, hasPermission } = useAuth();
  const { settings } = useUserSettings();
  const { teamMembers, convertedCatalogOrderIds, convertedCatalogOrderIdsState } = useOrders();
  const { customers } = useFirebaseCustomers();

  const canArchive = isAdmin || canAccessArchivedOrders(userProfile?.permissions, 'create');
  const canUnarchive = isAdmin || canAccessArchivedOrders(userProfile?.permissions, 'edit');
  const canEditOrder = canEditOrderRecord(userProfile?.role, userProfile?.permissions, order, user?.uid);
  const canDeleteOrder = canDeleteOrderRecord(userProfile?.role, userProfile?.permissions, order, user?.uid);
  const statusSelectState = getOrderStatusSelectState(canEditOrder, order?.isArchived);
  const canShareTracking = Boolean(order && !order.isArchived && ['pending', 'in-progress'].includes(order.status)
    && (isAdmin || (hasPermission(p => p.orders?.view ?? false)
      && (order.userId === user?.uid || order.assignedTo === user?.uid))));
  const [isEditing, setIsEditing] = useState(false);
  const [activeTab, setActiveTab] = useState<OrderDetailsTabValue>(DEFAULT_ORDER_DETAILS_TAB);
  // Deslize horizontal entre as seções da visualização (pager por
  // toque): o gesto passa pelo mesmo `activeTab` da faixa de abas —
  // clicar e arrastar nunca divergem. Só a área dos painéis é região
  // do gesto (a faixa fica fora, com o clique puro do Radix); o modo
  // edição não tem abas e não usa o hook. Ver `useTabSwipeNavigation`.
  const tabSwipe = useTabSwipeNavigation({
    values: ORDER_DETAILS_TAB_VALUES,
    value: activeTab,
    onValueChange: (nextTab) => setActiveTab(nextTab),
  });
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editOperationId, setEditOperationId] = useState<string | null>(null);
  const [hasPendingEdit, setHasPendingEdit] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [illustratedNoteOpen, setIllustratedNoteOpen] = useState(false);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
  const [attachmentUploadProgress, setAttachmentUploadProgress] = useState(0);
  const [localAttachments, setLocalAttachments] = useState<import('../types').OrderAttachment[]>([]);
  const [customerGallery, setCustomerGallery] = useState<GalleryItem[]>([]);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [employees, setEmployees] = useState<UserProfile[]>([]);
  const [assigning, setAssigning] = useState(false);
  const [creatingTrackingLink, setCreatingTrackingLink] = useState(false);
  const [revokingTrackingLink, setRevokingTrackingLink] = useState(false);
  const [trackingDialogOpen, setTrackingDialogOpen] = useState(false);
  const [trackingExpiration, setTrackingExpiration] = useState('90');
  const [trackingLinkActive, setTrackingLinkActive] = useState(Boolean(order?.hasPublicTracking));
  const [generatedTrackingUrl, setGeneratedTrackingUrl] = useState('');
  const [generatedTrackingExpiresAt, setGeneratedTrackingExpiresAt] = useState<string | null | undefined>(undefined);

  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [editProducts, setEditProducts] = useState<ProductItem[]>([{ name: '', quantity: '1', unitPrice: '' }]);
  const [editProductsBaseline, setEditProductsBaseline] = useState<ProductItem[]>([]);
  const [editTags, setEditTags] = useState<Tag[]>([]);
  const [editExchangeItems, setEditExchangeItems] = useState<
    Array<ProductItem & { exchangeStatus?: 'promised' | 'received'; receivedAt?: string | null }>
  >([{ name: '', quantity: '1', unitPrice: '', exchangeStatus: 'promised' }]);
  const [editData, setEditData] = useState<OrderEditState>({
    customerName: '',
    customerPhone: '',
    deliveryDate: '',
    notes: '',
    status: 'pending',
    paymentStatus: 'pending',
    paymentMethod: undefined,
    paidAmount: '',
    isExchange: false,
    exchangeNotes: '',
    cardColor: '',
  });

  // Pedidos antigos guardam somente o total. Os preços unitários reconstruídos
  // são arredondados para centavos; enquanto o usuário não altera preço,
  // quantidade, brinde ou a estrutura dos itens válidos, mantemos o total histórico exato.
  const { editPricingChanged, totalPrice } = useMemo(
    () => computeEditPricingState({ order, editProducts, editProductsBaseline }),
    [order, editProducts, editProductsBaseline]
  );

  // Catálogo de produtos para o seletor de itens na edição (mesma fonte da criação).
  // Limpa o catálogo ao iniciar cada carga para nunca mostrar o do pedido
  // anterior, ignora respostas obsoletas (cleanup) e não preserva o catálogo
  // anterior em caso de erro.
  useEffect(() => {
    if (!isEditing || !order) return;
    setCatalogProducts([]);
    return loadOrderEditCatalogProducts(order.userId, {
      onLoad: setCatalogProducts,
      onError: (error) => {
        console.error('Erro ao carregar o catálogo de produtos para a edição do pedido:', error);
        setCatalogProducts([]);
      },
    });
  }, [isEditing, order?.id, order?.userId]);

  const matchedCustomer = useMemo(() => {
    if (!order) return null;
    return customers.find(
      (c) =>
        (order.customerId && c.id === order.customerId) ||
        (c.name && order.customerName && c.name.toLowerCase() === order.customerName.toLowerCase())
    ) || null;
  }, [order, customers]);

  const customerEmail = matchedCustomer?.email || '';

  const draftEditOrderForNote = useMemo<Partial<Order>>(() => buildDraftEditOrderForNote({
    order,
    editProducts,
    editPricingChanged,
    totalPrice,
    editData,
    matchedCustomerId: matchedCustomer?.id,
  }), [editProducts, editPricingChanged, totalPrice, order, matchedCustomer?.id, editData]);

  const canPreviewEditIllustratedNote = useMemo(() => {
    if (editData.isExchange) return false;
    const hasName = Boolean(editData.customerName.trim());
    const hasProduct = editProducts.some((p) => p.name.trim().length > 0);
    return hasName && hasProduct && Number.isFinite(totalPrice);
  }, [editData.isExchange, editData.customerName, editProducts, totalPrice]);

  const orderEmailBody = useMemo(() => {
    if (!order) return '';
    const firstName = (order.customerName || 'Cliente').split(' ')[0];
    const itemsText = order.productName
      ? `- ${order.productName} (Qtd: ${order.quantity})`
      : '- Itens personalizados sob encomenda';
    const deliveryText = order.deliveryDate
      ? formatDateShort(order.deliveryDate)
      : 'A combinar';
    const totalText = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(order.price || 0);

    return `Olá, ${firstName}!

Segue a atualização sobre o seu Pedido ${order.orderNumber || '#' + order.id}:

📦 Resumo do Pedido:
${itemsText}
- Valor Total: ${totalText}
- Data Prevista de Entrega: ${deliveryText}
- Status Atual: ${statusLabels[order.status] || order.status}

Qualquer dúvida ou ajuste, estamos à total disposição por aqui ou via WhatsApp.

Com carinho,
Equipe ${settings?.businessName || 'Luisices'}`;
  }, [order, settings?.businessName]);

  const formatCurrencyEdit = (v: number) =>
    new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);

  const currentTrackingExpiresAt = generatedTrackingExpiresAt !== undefined
    ? generatedTrackingExpiresAt
    : order?.publicTrackingExpiresAt;
  const trackingExpiryLabel = currentTrackingExpiresAt === null
    ? 'Este link não expira.'
    : typeof currentTrackingExpiresAt === 'string' && Number.isFinite(Date.parse(currentTrackingExpiresAt))
      ? `Validade até ${new Intl.DateTimeFormat('pt-BR').format(new Date(currentTrackingExpiresAt))}.`
      : 'A validade deste link não está disponível.';

  const handleCreateTrackingLink = async () => {
    if (!order || creatingTrackingLink) return;
    setCreatingTrackingLink(true);
    const toastId = toast.loading('Gerando link seguro de acompanhamento...');
    try {
      const expirationDays = trackingExpiration === 'never' ? null : Number(trackingExpiration) as 7 | 30 | 90;
      const link = await orderTrackingService.createLink(order.id, expirationDays);
      const token = link.token;
      setGeneratedTrackingExpiresAt(link.expiresAt);
      const base = import.meta.env.BASE_URL || '/';
      const url = new URL(`${base.replace(/\/$/, '')}/acompanhar/${token}`, window.location.origin).toString();
      setGeneratedTrackingUrl(url);
      onTrackingLinkChanged?.(order.id, url);
      setTrackingLinkActive(true);
      try {
        await navigator.clipboard.writeText(url);
        toast.success('Link copiado. Envie para o cliente acompanhar o pedido.', { id: toastId });
      } catch {
        toast.info('Link criado. Copie o endereço exibido abaixo.', { id: toastId });
      }
    } catch (error) {
      console.error('Erro ao gerar link de acompanhamento:', error);
      const code = (error as { code?: string })?.code;
      toast.error(code === 'functions/already-exists' || code === 'already-exists'
        ? 'Este pedido já tem um link ativo. Revogue-o antes de criar outro.'
        : 'Não foi possível gerar o link de acompanhamento.', { id: toastId });
    } finally {
      setCreatingTrackingLink(false);
    }
  };

  const handleRevokeTrackingLink = async () => {
    if (!order || revokingTrackingLink) return;
    setRevokingTrackingLink(true);
    try {
      await orderTrackingService.revokeLink(order.id);
      setTrackingLinkActive(false);
      setGeneratedTrackingUrl('');
      setGeneratedTrackingExpiresAt(undefined);
      onTrackingLinkChanged?.(order.id, null);
      toast.success('Link de acompanhamento desativado.');
    } catch (error) {
      console.error('Erro ao desativar link de acompanhamento:', error);
      toast.error('Não foi possível desativar o link.');
    } finally {
      setRevokingTrackingLink(false);
    }
  };

  // Resetar estado de edição sempre que o pedido aberto mudar
  useEffect(() => {
    setIsEditing(false);
    setActiveTab(DEFAULT_ORDER_DETAILS_TAB);
    setDeleteDialogOpen(false);
    setEditOperationId(null);
    setHasPendingEdit(Boolean(user && order && loadPendingOrderOperation(user.uid, `edit:${order.id}`)));
    setGeneratedTrackingUrl('');
    setGeneratedTrackingExpiresAt(undefined);
  }, [order?.id, user?.uid]);

  useEffect(() => {
    setTrackingLinkActive(Boolean(order?.hasPublicTracking));
  }, [order?.id, order?.hasPublicTracking]);

  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [singleCreatorName, setSingleCreatorName] = useState<string | null>(null);

  useEffect(() => {
    if (!open || (userProfile?.role !== 'admin' && userProfile?.role !== 'funcionario')) return;
    firebaseUserService.listUsers()
      .then(users => {
        setAllUsers(users);
        setEmployees(users.filter(candidate => candidate.role === 'funcionario' && candidate.active));
      })
      .catch(() => {
        setAllUsers([]);
        setEmployees([]);
      });
  }, [open, userProfile?.role]);

  // Fallback dedicado para buscar o criador direto caso o pedido ainda não tenha o nome resolvido
  useEffect(() => {
    if (!open || !order?.userId) {
      setSingleCreatorName(null);
      return;
    }

    if (order.createdByName && order.createdByName !== 'Usuário proprietário') {
      setSingleCreatorName(order.createdByName);
      return;
    }

    if (order.userId === user?.uid) {
      setSingleCreatorName(user.displayName || user.email || 'Você');
      return;
    }

    const inTeam = teamMembers?.find(m => m.uid === order.userId);
    if (inTeam?.displayName) {
      setSingleCreatorName(inTeam.displayName);
      return;
    }

    const inAll = allUsers.find(u => u.uid === order.userId);
    if (inAll?.displayName || inAll?.email) {
      setSingleCreatorName(inAll.displayName || inAll.email || null);
      return;
    }

    let active = true;
    firebaseUserService.getUserProfile(order.userId)
      .then(profile => {
        if (active && profile) {
          setSingleCreatorName(profile.displayName || profile.email || null);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [open, order?.id, order?.userId, order?.createdByName, user, teamMembers, allUsers]);

  const displayCreatedByName = useMemo(() => {
    if (singleCreatorName && singleCreatorName !== 'Usuário proprietário') {
      return singleCreatorName;
    }
    if (order?.createdByName && order.createdByName !== 'Usuário proprietário') {
      return order.createdByName;
    }
    if (order?.userId) {
      if (order.userId === user?.uid) {
        return user.displayName || user.email || 'Você';
      }
      const inTeam = teamMembers?.find(m => m.uid === order.userId);
      if (inTeam?.displayName) {
        return inTeam.displayName;
      }
      const found = allUsers.find(u => u.uid === order.userId);
      if (found?.displayName || found?.email) {
        return found.displayName || found.email;
      }
    }
    return (order?.createdByName && order.createdByName !== 'Usuário proprietário')
      ? order.createdByName
      : undefined;
  }, [order?.createdByName, order?.userId, user, allUsers, singleCreatorName, teamMembers]);

  const effectiveOrder = useMemo(() => {
    if (!order) return null;
    return {
      ...order,
      createdByName: displayCreatedByName,
    };
  }, [order, displayCreatedByName]);

  // Sincronizar anexos quando o pedido mudar (ex: listener Firestore)
  useEffect(() => {
    setLocalAttachments(order?.attachments ?? []);
  }, [order?.id, order?.attachments]);

  // Carregar artes do cliente quando o pedido mudar
  useEffect(() => {
    if (!order || !user) { setCustomerGallery([]); return; }
    const cid = order.customerId;
    const cname = order.customerName;
    if (!cid && !cname) { setCustomerGallery([]); return; }
    setGalleryLoading(true);
    firebaseGalleryService.getItems(user.uid, isAdmin, order.userId).then(items => {
      setCustomerGallery(items.filter(g =>
        (cid && g.customerId === cid) || (!cid && g.customerName === cname)
      ));
    }).catch(() => {}).finally(() => setGalleryLoading(false));
  }, [order?.id, order?.userId, order?.customerId, order?.customerName, user, isAdmin]);

  if (!order) return null;

  const resetEditData = () => {
    const parsedProducts: ProductItem[] = reconstructOrderProducts(
      order.productName,
      order.quantity,
      order.price,
      order.unitPrice,
      order.items,
    );
    setEditProducts(parsedProducts.length > 0 ? parsedProducts : [{ name: '', quantity: '1', unitPrice: '' }]);
    setEditProductsBaseline(parsedProducts);
    setEditTags(order.tags ? [...order.tags] : []);
    setEditExchangeItems(
      order.exchangeItems && order.exchangeItems.length > 0
        ? order.exchangeItems.map(i => ({
            name: i.name,
            quantity: String(i.quantity),
            unitPrice: i.value != null ? String(i.value) : '',
            exchangeStatus: normalizeExchangeItemStatusForEdit(i.status),
            receivedAt: i.receivedAt ?? null,
          }))
        : [{ name: '', quantity: '1', unitPrice: '', exchangeStatus: 'promised' }]
    );
    setEditData({
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      deliveryDate: order.deliveryDate,
      notes: order.notes || '',
      status: order.status,
      paymentStatus: order.payment?.status || 'pending',
      paymentMethod: order.payment?.method || undefined,
      paidAmount: order.payment?.paidAmount != null
        ? formatDecimalMoneyInput(order.payment.paidAmount)
        : '',
      isExchange: order.isExchange || false,
      exchangeNotes: order.exchangeNotes || '',
      cardColor: order.cardColor || '',
    });
  };

  const handleEditClick = () => {
    resetEditData();
    const pending = user && loadPendingOrderOperation(user.uid, `edit:${order.id}`);
    setHasPendingEdit(Boolean(pending));
    setEditOperationId(pending ? pending.id : secureRandomId(20));
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditOperationId(null);
    resetEditData();
  };

  const confirmEdit = async (operation: PendingOrderOperation<{ updates: Partial<Order>; expectedVersion: number }>) => {
    await firebaseOrderService.updateOrder(order.id, operation.payload.updates, operation.payload.expectedVersion, operation.id);
    // A replay may confirm an old version; show the actual current order instead
    // of synthesizing version + 1 or overwriting a later concurrent edit locally.
    const saved = await firebaseOrderService.getOrderByIdFromServer(order.id);
    onOrderUpdated?.(saved);
    if (user) clearPendingOrderOperation(user.uid, `edit:${order.id}`);
    setHasPendingEdit(false);
    setEditOperationId(null);
    setIsEditing(false);
  };

  const handleAssign = async (value: string) => {
    if (!order || userProfile?.role !== 'admin') return;
    const employee = employees.find(candidate => candidate.uid === value) || null;
    setAssigning(true);
    try {
      await firebaseOrderService.assignOrder(order.id, employee);
      toast.success(employee ? `Pedido atribuído a ${employee.displayName}` : 'Atribuição removida');
    } catch (error) {
      console.error('Erro ao atribuir pedido:', error);
      toast.error('Não foi possível atualizar o responsável');
    } finally {
      setAssigning(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!user || isSaving) return;
    const pending = loadPendingOrderOperation<{ updates: Partial<Order>; expectedVersion: number }>(user.uid, `edit:${order.id}`);
    setIsSaving(true);
    try {
      if (pending) {
        await confirmEdit(pending);
        return;
      }
      const validProducts = editProducts.filter(p => p.name.trim());
      if (validProducts.length === 0) {
        toast.error('Informe pelo menos um produto para o pedido.');
        return;
      }
      if (validProducts.length > MAX_ORDER_ITEMS) {
        toast.error(`O pedido não pode ter mais de ${MAX_ORDER_ITEMS} produtos.`);
        return;
      }
      const hasGiftItem = validProducts.some(p => Boolean(p.isGift));
      const hasChargedItem = validProducts.some(
        p => !p.isGift && (parseDecimalMoneyInput(p.unitPrice) ?? 0) > 0
      );
      if (!editData.isExchange && hasGiftItem && !hasChargedItem) {
        toast.error('Pedidos com brinde devem ter pelo menos um item cobrado.');
        return;
      }
      const productQuantities = validProducts.map(p => Number(p.quantity));
      if (productQuantities.some(quantity => !Number.isInteger(quantity) || quantity < 1 || quantity > 10000)) {
        toast.error('A quantidade de cada produto deve ser um número inteiro entre 1 e 10.000.');
        return;
      }
      const totalQuantity = productQuantities.reduce((sum, quantity) => sum + quantity, 0);
      if (totalQuantity > 10000) {
        toast.error('A quantidade total do pedido não pode ultrapassar 10.000 itens.');
        return;
      }

      const parsedPaidAmount = parseDecimalMoneyInput(String(editData.paidAmount || '0'));
      if (parsedPaidAmount === null) {
        toast.error('Informe um valor pago válido, com até duas casas decimais.');
        return;
      }
      if (!Number.isFinite(totalPrice)) {
        toast.error('Revise os preços dos produtos. Use vírgula ou ponto e até duas casas decimais.');
        return;
      }
      const paidAmt = parsedPaidAmount;
      const price = totalPrice > 0 ? totalPrice : order.price;
      if (price > 1000000) {
        toast.error('O valor total do pedido não pode ultrapassar R$ 1.000.000,00.');
        return;
      }
      if (paidAmt > price) {
        toast.error('O valor pago não pode ser maior que o total do pedido.');
        return;
      }
      const remainingAmount = price - paidAmt;

      const productName = validProducts
        .map(p => {
          const giftSuffix = p.isGift ? ' (Brinde)' : '';
          const qtySuffix = parseInt(p.quantity, 10) > 1 ? ` (${p.quantity}x)` : '';
          return `${p.name.trim()}${giftSuffix}${qtySuffix}`;
        })
        .join(', ');

      const allHaveExplicitUnitPrice = validProducts.length > 0 && validProducts.every(p => {
        if (p.isGift) return true;
        return p.unitPrice.trim() !== '' && parseDecimalMoneyInput(p.unitPrice) !== null;
      });

      let updatedItems: OrderItem[] | null = null;
      let singleUnitPrice: number | null = null;
      let pricingMode = order.pricingMode || 'total';

      if (!editPricingChanged && order.items && order.items.length > 0
        && validProducts.length === order.items.length) {
        // Keep authoritative line subtotals (including quote discounts) when only
        // descriptive fields such as product names are edited.
        updatedItems = order.items.map((item, index) => ({
          ...item,
          name: validProducts[index].name.trim(),
        }));
        singleUnitPrice = typeof order.unitPrice === 'number' ? order.unitPrice : null;
        pricingMode = order.pricingMode || (order.items.length === 1 ? 'unit' : 'items');
      } else if (allHaveExplicitUnitPrice) {
        updatedItems = validProducts.map(p => {
          const qty = Math.max(1, parseInt(p.quantity, 10) || 1);
          if (p.isGift) {
            return {
              name: p.name.trim(),
              quantity: qty,
              unitPrice: 0,
              price: 0,
              isGift: true,
            };
          }
          const unitPrice = parseDecimalMoneyInput(p.unitPrice)!;
          return {
            name: p.name.trim(),
            quantity: qty,
            unitPrice,
            price: Number((qty * unitPrice).toFixed(2)),
          };
        });
        singleUnitPrice = updatedItems.length === 1 ? updatedItems[0].unitPrice : null;
        pricingMode = updatedItems.length === 1 ? 'unit' : 'items';
      } else if (validProducts.length === 1) {
        const singleQty = totalQuantity || 1;
        const average = price / singleQty;
        const averageInCents = Math.round(average * 100);
        const inferredPrice = Math.abs(average * 100 - averageInCents) < 1e-8
          ? averageInCents / 100
          : null;
        const resolvedUnit = typeof order.unitPrice === 'number' ? order.unitPrice : inferredPrice;
        if (resolvedUnit !== null) {
          updatedItems = [{
            name: validProducts[0].name.trim(),
            quantity: singleQty,
            unitPrice: resolvedUnit,
            price,
          }];
          singleUnitPrice = resolvedUnit;
          pricingMode = 'unit';
        } else {
          updatedItems = null;
          singleUnitPrice = null;
          pricingMode = 'total';
        }
      } else {
        // Pedido com múltiplos itens onde os preços unitários não foram informados (ex: pedido legado).
        // NUNCA inventar média (price / totalQuantity). Manter items nulo para não falsear dados.
        updatedItems = null;
        singleUnitPrice = null;
        pricingMode = 'total';
      }

      // Preservar histórico e metadados de pagamentos anteriores com status e saldo consistentes
      const existingPayment = order.payment;
      const resolvedPaymentStatus: PaymentStatus = price === 0
        ? (editData.paymentStatus === 'pending' ? 'pending' : 'paid')
        : (paidAmt >= price ? 'paid' : (paidAmt > 0 ? 'partial' : 'pending'));

      const effectivePaidAmount = Math.min(paidAmt, price);
      const isFirstPaymentRegistration = (existingPayment?.paidAmount || 0) === 0 && effectivePaidAmount > 0;
      const resolvedPaymentDate = effectivePaidAmount === 0
        ? null
        : (existingPayment?.paymentDate || (isFirstPaymentRegistration ? new Date().toISOString() : null));

      const paymentData: any = editData.isExchange ? {
        status: 'paid',
        method: null,
        totalAmount: 0,
        paidAmount: 0,
        remainingAmount: 0,
        paymentDate: null,
        notes: null,
        history: null,
      } : {
        status: resolvedPaymentStatus,
        method: editData.paymentMethod || existingPayment?.method || null,
        totalAmount: price,
        paidAmount: effectivePaidAmount,
        remainingAmount: Math.round(Math.max(0, price - effectivePaidAmount) * 100) / 100,
        paymentDate: resolvedPaymentDate,
        notes: existingPayment?.notes || null,
        history: existingPayment?.history && existingPayment.history.length > 0 ? existingPayment.history : undefined,
      };

      const updates: Partial<Omit<Order, 'id' | 'userId' | 'createdAt' | 'orderNumber'>> = {
          customerName: editData.customerName,
          customerPhone: editData.customerPhone,
          productName,
          quantity: totalQuantity,
          price,
          items: updatedItems,
          unitPrice: singleUnitPrice,
          pricingMode,
          deliveryDate: editData.deliveryDate,
          notes: editData.notes?.trim() ? editData.notes.trim() : null,
          status: editData.status,
          tags: editTags.length > 0 ? editTags : null,
          payment: paymentData,
          isExchange: Boolean(editData.isExchange),
          exchangeNotes: editData.isExchange && editData.exchangeNotes?.trim() ? editData.exchangeNotes.trim() : null,
          cardColor: editData.cardColor || null,
          exchangeItems: editData.isExchange
            ? editExchangeItems
                .filter(i => i.name.trim())
                .map(i => {
                  const value = i.unitPrice ? parseDecimalMoneyInput(i.unitPrice) : null;
                  return {
                    name: i.name.trim(),
                    quantity: parseInt(i.quantity) || 1,
                    value: value ?? undefined,
                    ...(i.exchangeStatus ? { status: i.exchangeStatus } : {}),
                    ...(i.receivedAt ? { receivedAt: i.receivedAt } : {}),
                  } as ExchangeItem;
                })
            : [],
        };
      const opId = editOperationId || secureRandomId(20);
      if (!editOperationId) setEditOperationId(opId);
      const operation = savePendingOrderOperation(user.uid, `edit:${order.id}`, {
        updates, expectedVersion: order.version || 1,
      }, opId);
      await confirmEdit(operation);
    } catch (error: any) {
      if ((!pending && isDefinitiveOrderRejection(error)) || error?.details?.operationState === 'not-applied') {
        clearPendingOrderOperation(user.uid, `edit:${order.id}`);
        setHasPendingEdit(false);
        setEditOperationId(null);
        if (error?.details?.operationState === 'not-applied') {
          setIsEditing(false);
          try { onOrderUpdated?.(await firebaseOrderService.getOrderByIdFromServer(order.id)); } catch { /* The user can refresh later. */ }
        }
      } else {
        setHasPendingEdit(true);
      }
      console.error('Erro ao atualizar pedido:', error);
      toast.error(error.message || 'Erro ao atualizar pedido');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDuplicate = async () => {
    if (!order || !user || isDuplicating) return;
    const scope = `duplicate:${order.id}`;
    const operation = loadPendingOrderOperation(user.uid, scope)
      || savePendingOrderOperation(user.uid, scope, { sourceId: order.id });
    setIsDuplicating(true);
    try {
      await firebaseOrderService.duplicateOrder(order.id, operation.id);
      clearPendingOrderOperation(user.uid, scope);
      onOpenChange(false);
    } catch (error) {
      console.error('Erro ao duplicar pedido:', error);
      toast.error('Erro ao duplicar pedido');
    } finally {
      setIsDuplicating(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!order) return;
    if (!order.isArchived && !canArchiveOrder(order)) {
      toast.error(getArchiveIneligibleReason(order) || 'Só é possível arquivar pedidos concluídos e pagos.');
      return;
    }
    setIsArchiving(true);
    try {
      if (order.isArchived) {
        await firebaseOrderService.unarchiveOrder(order.id);
        toast.success('Pedido desarquivado com sucesso!');
        onToggleArchive?.(order.id, false);
      } else {
        await firebaseOrderService.archiveOrder(order.id);
        toast.success('Pedido arquivado com sucesso!');
        onToggleArchive?.(order.id, true);
      }
    } catch (error) {
      console.error('Erro ao alterar arquivamento:', error);
      toast.error('Não foi possível alterar o arquivamento do pedido');
    } finally {
      setIsArchiving(false);
    }
  };

  const handleUploadAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !order || !user) return;
    const ownerUid = order.userId || user.uid;
    setIsUploadingAttachment(true);
    setAttachmentUploadProgress(0);
    const previewUrl = URL.createObjectURL(file);
    const optimistic: import('../types').OrderAttachment = {
      url: previewUrl,
      thumbnail: previewUrl,
      name: file.name,
      isPdf: file.type === 'application/pdf',
    };
    setLocalAttachments(prev => [...prev, optimistic]);
    try {
      const attachment = await firebaseStorageService.uploadOrderAttachment(
        file,
        ownerUid,
        order.id,
        setAttachmentUploadProgress,
      );
      await firebaseOrderService.addAttachment(order.id, attachment);
      setLocalAttachments(prev => prev.map(a => a.url === previewUrl ? attachment : a));
      URL.revokeObjectURL(previewUrl);
      if (!attachment.isPdf && (order.customerId || order.customerName)
        && canCreateOrderGalleryItem(userProfile, user.uid, ownerUid)) {
        try {
          const galleryItem = await firebaseGalleryService.createItem(ownerUid, {
            title: file.name.replace(/\.[^.]+$/, ''),
            imageUrl: attachment.url,
            customerId: order.customerId,
            customerName: order.customerName,
            orderId: order.id,
          });
          setCustomerGallery(prev => [galleryItem, ...prev]);
        } catch (galleryErr) {
          console.error('Erro ao vincular à galeria:', galleryErr);
          toast.error('Anexo salvo, mas não foi possível vincular à galeria');
        }
      }
    } catch (error: any) {
      setLocalAttachments(prev => prev.filter(a => a.url !== previewUrl));
      URL.revokeObjectURL(previewUrl);
      toast.error(error.message || 'Erro ao enviar arquivo');
    } finally {
      setIsUploadingAttachment(false);
      setAttachmentUploadProgress(0);
      e.target.value = '';
    }
  };

  const handleRemoveAttachment = async (url: string) => {
    if (!order) return;
    setLocalAttachments(prev => prev.filter(a => a.url !== url));
    try {
      await firebaseOrderService.removeAttachment(order.id, url);
    } catch (error) {
      console.error('Erro ao remover anexo:', error);
      setLocalAttachments(order.attachments ?? []);
    }
  };

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} repositionInputs={false}>
      {/*
        Rolagem do modal (correção de 2026-12-21): no mobile NÃO usamos a
        composição `scrollable={false}` (cabeçalho/rodapé fora do fluxo e um
        rolador `overflow-y-auto` aninhado por área — DialogBody na edição e
        cada TabsContent na visualização). Dentro da gaveta do vaul
        (`will-change: transform` + transição permanente de transform), esses
        roladores aninhados falhavam de pintura no Chrome Android durante a
        rolagem: regiões inteiras do formulário ficavam pretas e elementos
        apareciam deslocados até a rolagem parar (relato em vídeo do Caio).
        O DOM sempre esteve correto (teste de renderização da composição
        prova painel ativo montado e visível); a falha é de
        pintura/composição do navegador nessa estrutura. Por isso o mobile
        usa o fluxo padrão do ResponsiveDialog: UM único contêiner rolável
        com cabeçalho e rodapé `sticky` (visíveis sem roladores aninhados).
        No desktop (Dialog do Radix, sem vaul) a composição não muda: o
        `scrollable` é ignorado e só o conteúdo da aba rola.

        Superfície (2026-12-21): no mobile este diálogo é TELA CHEIA
        (`fullScreenOnMobile`) — ocupa 100% da viewport, sem recorte
        arredondado no topo, sem painel atrás e sem a alça da folha
        parcial. Ver e editar um pedido é trabalho longo; a folha que
        sobe e encolhe a área útil atrapalhava (print do Caio). A
        variante é opt-in do ResponsiveDialog e só este diálogo a usa;
        no desktop nada muda. A superfície cheia respeita as áreas
        seguras do aparelho nos quatro lados (`env(safe-area-inset-*)`
        no padding da própria superfície): cabeçalho abaixo do
        notch/barra de status, rodapé acima do indicador de início e
        conteúdo sem corte lateral em paisagem — genérico, sem detecção
        de aparelho, e `0` (nada muda) em aparelho sem recorte.

        Teclado (2026-12-21, vídeo do Caio): ao editar e fechar o
        teclado, a folha ficava presa em ~55% da altura e não voltava.
        Causa raiz: o `repositionInputs` do vaul (padrão ligado) escuta
        o `visualViewport` e escreve `height`/`bottom` inline na
        gaveta; como o app usa `interactive-widget=resizes-content`, o
        layout viewport encolhe junto com o teclado e a altura
        capturada pelo handler no primeiro evento — no meio da
        animação de abertura — é a parcial, que passa a sobrescrever o
        `h-dvh` para sempre. Por isso a raiz recebe
        `repositionInputs={false}`: quem acomoda o teclado aqui é o
        próprio layout (dvh + resizes-content), em CSS puro, e ao
        fechar o teclado a superfície volta sozinha à tela cheia.
        Provado com renderização real (Playwright): antes, altura
        inline fixada em 473px (390×844) / 437px (360×780) após o
        ciclo do teclado; depois, nenhum estilo inline e altura ==
        viewport em todas as etapas.

        Gesto (2026-12-21): a variante de tela cheia traz no topo a
        faixa de arraste do ResponsiveDialog (pill discreta, como a
        barra superior do Copiloto), FORA do contêiner rolável — de lá
        o Caio puxa o modal para baixo para fechar, com o conteúdo em
        qualquer posição de rolagem; o fechamento usa o mesmo canal
        (`onOpenChange`) do botão Voltar e do Cancelar, sem desvio.
      */}
      <ResponsiveDialogContent size="2xl" noPadding fullScreenOnMobile className="flex flex-col overflow-hidden">
        <ResponsiveDialogHeader className="sticky top-0 z-20 bg-background p-4 pb-3 sm:p-6 sm:pb-3 lg:p-7 lg:pb-3 border-b border-border">
          <div className="flex flex-col gap-2">
            <ResponsiveDialogTitle className="text-base sm:text-lg">
              {isEditing ? 'Editar Pedido' : `Detalhes do Pedido ${order.orderNumber || '#' + order.id}`}
            </ResponsiveDialogTitle>
            {!isEditing && (
              <p className="text-sm text-muted-foreground truncate">
                {order.customerName} · Entrega: {getOrderHeaderDeliveryText(order.deliveryDate, formatDate)}
              </p>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {!isEditing && (
                <>
{(() => {
                    const StatusIcon = statusIcons[order.status];
                    return statusSelectState.editable ? (
                      <Select
                        value={order.status}
                        onValueChange={(value: OrderStatus) => onUpdateStatus(order.id, value)}
                      >
                        <SelectTrigger
                          className={`h-11 w-auto shrink-0 gap-2 rounded-full px-3 font-medium ${statusColors[order.status]}`}
                          aria-label="Atualizar status do pedido"
                        >
                          <StatusIcon className="size-4" />
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ORDER_STATUS_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Badge className={`shrink-0 gap-1.5 px-3 py-1.5 ${statusColors[order.status]}`}>
                        <StatusIcon className="size-4" />
                        {statusLabels[order.status]}
                      </Badge>
                    );
                  })()}
                  {canEditOrder && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleEditClick}
                      disabled={Boolean(order.isArchived)}
                      title={order.isArchived ? 'Desarquive o pedido para editar' : undefined}
                      className="min-h-11 shrink-0 gap-2 sm:min-h-9"
                    >
                      <Edit className="size-4" />
                      Editar
                    </Button>
                  )}
                </>
              )}
              {isEditing && (
                <>
                  {/*
                    Ações principais da edição TAMBÉM no topo (pedido do
                    Caio, 2026-12-21): quem edita um pedido longo não
                    deveria precisar rolar até o fim do formulário para
                    salvar ou excluir. Os botões executam os MESMOS
                    handlers e refletem o MESMO estado (`isSaving`,
                    `hasPendingEdit`) dos do rodapé do formulário — os
                    dois lugares nunca divergem. A barra do rodapé
                    continua existindo, intocada.
                  */}
                  <Button
                    size="sm"
                    onClick={handleSaveEdit}
                    disabled={isSaving}
                    className="min-h-11 shrink-0 gap-2 sm:min-h-9"
                  >
                    {isSaving ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Save className="size-4" />
                    )}
                    {isSaving
                      ? hasPendingEdit
                        ? 'Confirmando...'
                        : 'Salvando...'
                      : hasPendingEdit
                        ? 'Confirmar'
                        : 'Salvar'}
                  </Button>
                  {onDeleteOrder && canDeleteOrder && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDeleteDialogOpen(true)}
                      disabled={isSaving}
                      className="min-h-11 shrink-0 gap-2 text-destructive hover:text-destructive sm:min-h-9"
                    >
                      <Trash2 className="size-4" />
                      Excluir
                    </Button>
                  )}
                </>
              )}
              {order.isArchived && (
                <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-700 flex items-center gap-1 font-medium">
                  <Archive className="size-3" />
                  Arquivado
                </Badge>
              )}
            </div>
            {!isEditing && statusSelectState.hint && (
              <p className="text-xs text-muted-foreground">{statusSelectState.hint}</p>
            )}
          </div>
          <ResponsiveDialogDescription className="sr-only">
            {isEditing ? 'Formulário para edição dos dados do pedido' : 'Informações detalhadas do pedido'}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        {isEditing ? (
          /* Modo de Edição */
          <DialogBody className="p-4 sm:p-6" scrollbarClassName="order-details-scrollbar">
            {hasPendingEdit ? (
              <div className="space-y-4">
                <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-sm text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="size-4 text-amber-600 flex-shrink-0" />
                    <span>A tentativa anterior de salvar este pedido ainda está pendente de confirmação. Clique em Confirmar para validar o resultado.</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={handleSaveEdit} disabled={isSaving}>
                    {isSaving && <Loader2 className="size-4 mr-2 animate-spin" />}
                    {isSaving ? 'Confirmando...' : 'Confirmar edição pendente'}
                  </Button>
                  <Button variant="outline" onClick={handleCancelEdit} disabled={isSaving}>Fechar edição</Button>
                </div>
              </div>
            ) : (
            <OrderEditForm
              editData={editData}
              onEditDataChange={setEditData}
              editProducts={editProducts}
              onEditProductsChange={setEditProducts}
              editExchangeItems={editExchangeItems}
              onEditExchangeItemsChange={setEditExchangeItems}
              editTags={editTags}
              onEditTagsChange={setEditTags}
              totalPrice={totalPrice}
              originalPrice={order.price}
              formatCurrency={formatCurrencyEdit}
              onCancel={handleCancelEdit}
              onSave={handleSaveEdit}
              isSaving={isSaving}
              catalogProducts={catalogProducts}
              onPreviewIllustratedNote={() => setIllustratedNoteOpen(true)}
              canPreviewIllustratedNote={canPreviewEditIllustratedNote}
            />
            )}
          </DialogBody>
        ) : (
          /* Modo de Visualização — Direção A: corpo em 4 abas. No desktop só
             a aba rola; no mobile o modal inteiro rola num fluxo único com
             cabeçalho/rodapé sticky (ver a nota de rolagem acima). */
          <>
            <Tabs
              value={activeTab}
              onValueChange={(value) => setActiveTab(value as OrderDetailsTabValue)}
              className="flex min-h-0 flex-1 flex-col gap-0"
            >
              {/*
                Navegação das seções (forma final, decisão do Caio de
                2026-12-21): UMA faixa de abas, sempre visível, sem rolagem
                em nenhum tamanho. A faixa rolável na horizontal foi
                aposentada (no celular era preciso varrê-la de lado para
                alcançar as seções — relato em vídeo dele) e o menu
                suspenso que a substituiu por um dia também saiu: ele
                preferiu o menu sempre à vista. A faixa ocupa a largura
                total e cada aba fica com exatamente ¼ dela; abaixo de
                `lg`, os rótulos são os compactos de `ORDER_DETAILS_TABS`
                (`shortLabel`); em `lg`+ valem os rótulos completos. A
                troca de rótulo é só por CSS (`lg:hidden` ×
                `hidden lg:inline`), sem hook de viewport, e o único
                estado é o `activeTab` controlado do Tabs, dirigido só
                pela faixa.
                Rótulo inteiro, numa linha só (decisão do Caio de
                2026-12-21, sobre print do dev): ele rejeitou a quebra da
                palavra em 2 linhas que o P2 do Codex no PR #396 tinha
                motivado (`[overflow-wrap:anywhere]`). A regra agora é
                `whitespace-nowrap` em todo tamanho e a palavra cabe na
                célula por redução da tipografia no estreito: fonte de
                10px, tracking apertado e padding mínimo abaixo de `lg`
                (provado com renderização real em 360px e 390px — a
                11px o rótulo mais longo, "Comunicação", passava 4px da
                célula de ¼ em 360px; a 10px cabe inteiro, com folga).
                O `min-w-0` nos gatilhos continua valendo (achado P2 do
                #396): sem ele, o `flex-1` respeita a largura mínima
                intrínseca (palavra + padding) e a soma das 4 abas passa
                da faixa em ~360px.
                No DESKTOP a mesma regra morde do outro lado (fotos do
                Caio no dev, 2026-12-21 ~18:00): o diálogo é limitado a
                `max-w-2xl` (672px) em qualquer viewport, então a célula
                de ¼ da faixa mede ~151px — e o rótulo completo mais
                longo, "Comunicação e Arquivos", a 14px (`lg:text-sm`)
                mede 164px na Manrope real: vazava ~6px para cada lado
                da pílula ativa (a palavra começava antes da pílula e
                terminava depois dela, com cara de cortada) e encostava
                na borda direita da faixa. Medido com renderização real
                (Playwright, 1440×900 e 1920×1080, com e sem a variante
                beta): a CAIXA do diálogo está sempre centrada (delta 0)
                — o defeito era só o rótulo maior que a célula. Por isso
                em `lg` a faixa usa 12px (`lg:text-xs`) com tracking
                apertado: o rótulo mais longo cai para ~139px e volta a
                caber INTEIRO dentro da célula, com ~12px de folga;
                13px foi medido antes e ainda vazava (152,9px > 151px).
                O padding de `lg` (`lg:px-3`) fica como estava.
              */}
              <div className="shrink-0 px-4 pt-3 sm:px-6 lg:px-7">
                <TabsList className="h-11 w-full" aria-label="Seções dos detalhes do pedido">
                  {ORDER_DETAILS_TABS.map((tab) => (
                    <TabsTrigger key={tab.value} value={tab.value} className="min-h-11 min-w-0 flex-1 px-1 text-[10px] tracking-tight whitespace-nowrap text-center lg:px-3 lg:text-xs lg:tracking-tight">
                      <span className="lg:hidden">{tab.shortLabel}</span>
                      <span className="hidden lg:inline">{tab.label}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>

              {/*
                Região do deslize entre seções (pager por toque): envolve SÓ
                os painéis — a faixa de abas fica fora, com o clique puro do
                Radix. `touch-pan-y` aqui e nos painéis entrega a rolagem
                vertical ao navegador e reserva a horizontal para o gesto;
                o painel ativo acompanha o dedo via `useTabSwipeNavigation`,
                que troca a seção pelo mesmo `setActiveTab` da faixa.
              */}
              <div
                ref={tabSwipe.regionRef}
                {...tabSwipe.handlers}
                data-slot="order-details-swipe-region"
                className="flex min-h-0 flex-1 flex-col touch-pan-y"
              >
                <TabsContent value="resumo" forceMount={isOrderDetailsTabPersistent('resumo') ? true : undefined} className="mt-0 min-h-0 space-y-6 overflow-y-auto p-4 sm:p-6 lg:p-7 order-details-scrollbar touch-pan-y data-[state=inactive]:hidden">
                  {order.isArchived && (
                    <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-500/10 p-3 text-sm text-amber-800 dark:border-amber-700 dark:text-amber-300">
                      <Archive className="mt-0.5 size-4 shrink-0" />
                      <span>
                        Pedido arquivado{order.archivedAt ? ` em ${formatDate(order.archivedAt)}` : ''}. O status é
                        somente leitura; para editar ou enviar avisos, desarquive pelo menu Mais ações.
                      </span>
                    </div>
                  )}
                  <OrderInfoView
                    order={effectiveOrder || order}
                    customer={matchedCustomer}
                    onOrderUpdated={onOrderUpdated}
                    part={ORDER_INFO_PART_BY_TAB.resumo}
                  />
                </TabsContent>

                <TabsContent value="producao-entrega" forceMount={isOrderDetailsTabPersistent('producao-entrega') ? true : undefined} className="mt-0 min-h-0 space-y-6 overflow-y-auto p-4 sm:p-6 lg:p-7 order-details-scrollbar touch-pan-y data-[state=inactive]:hidden">
                  <div className="rounded-2xl border border-glass-border bg-card/70 shadow-sm p-4 space-y-2">
                    <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Responsável pela execução</label>
                    {userProfile?.role === 'admin' ? (
                      <Select
                        value={order.assignedTo || '__none__'}
                        onValueChange={value => handleAssign(value === '__none__' ? '' : value)}
                        disabled={assigning}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Sem responsável" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">Sem responsável</SelectItem>
                          {employees.map(employee => (
                            <SelectItem key={employee.uid} value={employee.uid}>{employee.displayName}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <p className="text-sm text-muted-foreground">{order.assignedToName || 'Sem responsável atribuído'}</p>
                    )}
                  </div>

                  {/* Artes do Cliente */}
                  <OrderGallerySection
                    customerName={order.customerName}
                    customerId={order.customerId}
                    orderId={order.id}
                    userId={user?.uid}
                    gallery={customerGallery}
                    loading={galleryLoading}
                    canCreate={hasPermission(p => p.gallery?.create ?? false)}
                    onGalleryUpdated={setCustomerGallery}
                  />

                  {/* Logística / SuperFrete */}
                  <OrderInfoView
                    order={effectiveOrder || order}
                    customer={matchedCustomer}
                    onOrderUpdated={onOrderUpdated}
                    part={ORDER_INFO_PART_BY_TAB['producao-entrega']}
                  />
                </TabsContent>

                <TabsContent value="pagamentos" forceMount={isOrderDetailsTabPersistent('pagamentos') ? true : undefined} className="mt-0 min-h-0 space-y-6 overflow-y-auto p-4 sm:p-6 lg:p-7 order-details-scrollbar touch-pan-y data-[state=inactive]:hidden">
                  <OrderInfoView
                    order={effectiveOrder || order}
                    customer={matchedCustomer}
                    onOrderUpdated={onOrderUpdated}
                    part={ORDER_INFO_PART_BY_TAB.pagamentos}
                  />
                </TabsContent>

                {/* forceMount nesta aba (ORDER_DETAILS_PERSISTENT_TABS): os rascunhos
                    da seção de Avisos de WhatsApp vivem em estado local dela e não
                    podem se perder ao trocar de aba e voltar. */}
                <TabsContent value="comunicacao-arquivos" forceMount={isOrderDetailsTabPersistent('comunicacao-arquivos') ? true : undefined} className="mt-0 min-h-0 space-y-6 overflow-y-auto p-4 sm:p-6 lg:p-7 order-details-scrollbar touch-pan-y data-[state=inactive]:hidden">
                  {shouldShowOrderWhatsAppNoticesFailClosed(order, convertedCatalogOrderIdsState, convertedCatalogOrderIds) && (
                    <OrderWhatsAppNoticesSection
                      order={effectiveOrder || order}
                      disabled={Boolean(order.isArchived)}
                      businessName={settings?.businessName}
                      templates={{
                        ready: settings?.whatsappNoticeReadyTemplate,
                        pickupReminder: settings?.whatsappNoticePickupTemplate,
                        paymentReceived: settings?.whatsappNoticePaymentTemplate,
                      }}
                    />
                  )}

                  {/* Anexos: upload/remoção são escrita do pedido, então a seção
                      trava em pedido arquivado (mesma diretiva dos avisos/e-mail). */}
                  <OrderAttachmentsSection
                    attachments={localAttachments}
                    canEdit={canEditOrder && !order.isArchived}
                    isUploading={isUploadingAttachment}
                    uploadProgress={attachmentUploadProgress}
                    onUploadAttachment={handleUploadAttachment}
                    onRemoveAttachment={handleRemoveAttachment}
                  />
                </TabsContent>
              </div>
            </Tabs>

            <ResponsiveDialogFooter className="sticky bottom-0 z-20 bg-background border-t border-border p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-6 lg:p-7 flex flex-row items-center justify-between gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" className="min-h-12 shrink-0 gap-2" aria-label="Mais ações do pedido">
                    Mais ações
                    <ChevronDown className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-60">
                  {ORDER_MORE_ACTIONS.map((action) => {
                    switch (action.id) {
                      case 'pdf':
                        return (
                          <DropdownMenuItem key={action.id} onSelect={() => exportOrderPDF(effectiveOrder || order, settings?.businessName)}>
                            <Download className="size-4" /> {action.label}
                          </DropdownMenuItem>
                        );
                      case 'illustrated-note':
                        return (effectiveOrder || order).isExchange ? null : (
                          <DropdownMenuItem key={action.id} onSelect={() => setIllustratedNoteOpen(true)}>
                            <Sparkles className="size-4 text-primary" /> {action.label}
                          </DropdownMenuItem>
                        );
                      case 'email':
                        // Trava de arquivado mantida de propósito: envio é escrita/
                        // comunicação do pedido, mesma diretiva dos avisos de WhatsApp.
                        return hasPermission(p => canAccessEmails(p, 'create')) ? (
                          <DropdownMenuItem key={action.id} disabled={Boolean(order.isArchived)} onSelect={() => setEmailDialogOpen(true)}>
                            <Mail className="size-4" /> {action.label}
                          </DropdownMenuItem>
                        ) : null;
                      case 'tracking-link':
                        return canShareTracking ? (
                          <DropdownMenuItem key={action.id} onSelect={() => setTrackingDialogOpen(true)}>
                            <Link2 className="size-4" /> {trackingLinkActive ? 'Gerenciar link' : action.label}
                          </DropdownMenuItem>
                        ) : null;
                      case 'duplicate':
                        return hasPermission(p => p.orders?.create ?? false) ? (
                          <DropdownMenuItem key={action.id} disabled={isDuplicating} onSelect={handleDuplicate}>
                            <Copy className="size-4" /> {isDuplicating ? 'Duplicando...' : action.label}
                          </DropdownMenuItem>
                        ) : null;
                      case 'archive': {
                        if (!((order.isArchived && canUnarchive) || (!order.isArchived && canArchive))) return null;
                        // Motivo de inelegibilidade VISÍVEL no menu (sem depender de
                        // hover/tooltip): item desabilitado + linha com o porquê.
                        const archiveIneligibleReason = order.isArchived ? null : getArchiveIneligibleReason(order);
                        return (
                          <Fragment key={action.id}>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              disabled={isArchiving || Boolean(archiveIneligibleReason)}
                              onSelect={handleToggleArchive}
                            >
                              {order.isArchived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                              {isArchiving ? 'Atualizando...' : order.isArchived ? 'Desarquivar pedido' : action.label}
                            </DropdownMenuItem>
                            {archiveIneligibleReason && (
                              <p className="px-2 py-1.5 text-xs text-muted-foreground">{archiveIneligibleReason}</p>
                            )}
                          </Fragment>
                        );
                      }
                      case 'delete':
                        return onDeleteOrder && canDeleteOrder ? (
                          <Fragment key={action.id}>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onSelect={() => setDeleteDialogOpen(true)}
                            >
                              <Trash2 className="size-4" /> {action.label}
                            </DropdownMenuItem>
                          </Fragment>
                        ) : null;
                      default:
                        return null;
                    }
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
              <Button variant="outline" className="min-h-12" onClick={() => onOpenChange(false)}>
                Fechar
              </Button>
            </ResponsiveDialogFooter>
          </>
        )}

        {/*
          Confirmação de exclusão FORA do ramo de visualização: o botão
          Excluir do cabeçalho da edição (e o item Excluir do menu Mais
          ações, na visualização) abrem o MESMO diálogo. Antes ele vivia
          dentro do ramo de visualização e não existia montado durante a
          edição.
        */}
        <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Excluir pedido?</AlertDialogTitle>
              <AlertDialogDescription>
                Esta ação não pode ser desfeita. O pedido{' '}
                <strong>{order.orderNumber || '#' + order.id}</strong> será
                removido permanentemente.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => onDeleteOrder?.(order.id)}
              >
                Excluir
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </ResponsiveDialogContent>

      {order && (
        <SendEmailDialog
          open={emailDialogOpen}
          onOpenChange={setEmailDialogOpen}
          contextTitle={`Pedido ${order.orderNumber || '#' + order.id}`}
          contextSubtitle={`Enviar atualização para ${order.customerName}`}
          defaultRecipient={customerEmail}
          defaultSubject={`Atualização do seu Pedido ${order.orderNumber || '#' + order.id} - ${settings?.businessName || 'Luisices'}`}
          defaultBody={orderEmailBody}
        />
      )}

      <Dialog open={trackingDialogOpen} onOpenChange={setTrackingDialogOpen}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Acompanhamento do cliente</DialogTitle>
            <DialogDescription>
              Compartilhe uma página com o status e a previsão do pedido. Dados pessoais e valores não aparecem nela.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {trackingLinkActive ? (
              <div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm">
                <p className="font-medium text-foreground">Há um link ativo para este pedido.</p>
                <p className="mt-1 text-muted-foreground">{trackingExpiryLabel}</p>
                <p className="mt-1 text-muted-foreground">Para criar outro link, primeiro revogue este. O pedido mantém somente um link ativo por vez.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Escolha por quanto tempo o link ficará disponível. A validade é verificada pelo servidor.</p>
                <label className="text-sm font-medium" htmlFor="tracking-expiration">Validade do link</label>
                <Select value={trackingExpiration} onValueChange={setTrackingExpiration}>
                  <SelectTrigger id="tracking-expiration"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7">7 dias</SelectItem>
                    <SelectItem value="30">30 dias</SelectItem>
                    <SelectItem value="90">90 dias</SelectItem>
                    <SelectItem value="never">Sem expiração</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Depois de revogar um link, você poderá criar outro.</p>
              </div>
            )}

            {(generatedTrackingUrl || trackingUrl) && (
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="generated-tracking-url">Link criado</label>
                <Input id="generated-tracking-url" readOnly value={generatedTrackingUrl || trackingUrl} onFocus={event => event.currentTarget.select()} />
              </div>
            )}
          </div>
          <DialogFooter className="flex-col-reverse sm:flex-row sm:justify-between">
            {trackingLinkActive ? (
              <div className="flex flex-wrap gap-2">
                {(generatedTrackingUrl || trackingUrl) && <Button variant="outline" onClick={() => void navigator.clipboard.writeText(generatedTrackingUrl || trackingUrl || '').then(() => toast.success('Link copiado.')).catch(() => toast.error('Não foi possível copiar o link.'))} className="gap-2"><Copy className="size-4" />Copiar link</Button>}
                <Button variant="destructive" onClick={handleRevokeTrackingLink} disabled={revokingTrackingLink} className="gap-2">
                  {revokingTrackingLink ? <Loader2 className="size-4 animate-spin" /> : <Link2Off className="size-4" />}
                  Desativar link
                </Button>
              </div>
            ) : (
              <Button onClick={handleCreateTrackingLink} disabled={creatingTrackingLink} className="gap-2">
                {creatingTrackingLink ? <Loader2 className="size-4 animate-spin" /> : <Copy className="size-4" />}
                {creatingTrackingLink ? 'Criando…' : 'Criar e copiar link'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <QuoteIllustratedNoteDialog
        quote={orderToIllustratedNoteQuote(isEditing ? draftEditOrderForNote : (effectiveOrder || order))}
        customerPhone={(isEditing ? draftEditOrderForNote.customerPhone : (effectiveOrder || order).customerPhone) || ''}
        businessName={settings?.businessName}
        pixKey={settings?.pixKey}
        open={illustratedNoteOpen}
        onOpenChange={setIllustratedNoteOpen}
      />
    </ResponsiveDialog>
  );
}
