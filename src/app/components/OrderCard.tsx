import { Order } from '../types';
import { Badge } from './ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';
import { Phone, Calendar, Package, DollarSign, Tag, MessageCircle, Smartphone, Banknote, CreditCard, ArrowLeftRight, Repeat2, Users, Mic, Bot, AlertCircle, AlertTriangle, Link2, Loader2, Copy } from 'lucide-react';
import { getTextColor } from '../utils/tagColors';
import { isOrderCompletedUnpaid } from '../utils/orderArchiveGate';
import { normalizePhoneForWhatsApp, openWhatsAppForOrder } from '../utils/whatsapp';
import { orderToIllustratedNoteQuote } from '../utils/quoteIllustratedNote';
import { QuoteIllustratedNoteDialog } from './quotes/QuoteIllustratedNoteDialog';
import { useUserSettings } from '../../hooks/useUserSettings';
import { useHideFinancialValues } from '../../hooks/useHideFinancialValues';
import { formatDateShort } from '../utils/date';
import { useAuth } from '../../contexts/AuthContext';
import { orderTrackingService } from '../../services/orderTrackingService';
import { toast } from 'sonner';
import { useEffect, useState } from 'react';

function hexToRgba(hex: string, alpha: number) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

interface OrderCardProps {
  order: Order;
  trackingUrl?: string;
  onLoadTrackingUrl?: (orderId: string) => Promise<string | null>;
  onClick?: () => void;
  isSelected?: boolean;
  onToggleSelect?: (orderId: string, selected: boolean) => void;
}

const statusColors = {
  pending: 'bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950/40 dark:text-yellow-200 dark:border-yellow-800/60',
  'in-progress': 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-200 dark:border-blue-800/60',
  completed: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-950/40 dark:text-green-200 dark:border-green-800/60',
  cancelled: 'bg-red-100 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-200 dark:border-red-800/60',
};

const statusLabels = {
  pending: 'Pendente',
  'in-progress': 'Em Produção',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

export function OrderCard({ order, trackingUrl, onLoadTrackingUrl, onClick, isSelected = false, onToggleSelect }: OrderCardProps) {
  const { settings } = useUserSettings();
  const [illustratedNoteOpen, setIllustratedNoteOpen] = useState(false);
  const { maskCurrency } = useHideFinancialValues();
  const { user, isAdmin, hasPermission } = useAuth();
  const [creatingTrackingLink, setCreatingTrackingLink] = useState(false);
  const [loadingTrackingUrl, setLoadingTrackingUrl] = useState(false);
  const [generatedTrackingUrl, setGeneratedTrackingUrl] = useState('');
  const trackingLinkActive = Boolean(order.hasPublicTracking || trackingUrl || generatedTrackingUrl);
  const compact = settings?.compactCards ?? false;
  const isShared = order.userId && order.userId !== user?.uid;
  const canShareTracking = isAdmin || (
    hasPermission(p => p.orders?.view ?? false)
    && (order.userId === user?.uid || order.assignedTo === user?.uid)
  );
  const currentTrackingUrl = generatedTrackingUrl || trackingUrl || '';
  const completedUnpaid = isOrderCompletedUnpaid(order);
  const unpaidWarningLabel = order.payment?.status === 'partial' ? 'Pgto parcial' : 'Não pago';

  useEffect(() => {
    if (!order.hasPublicTracking) setGeneratedTrackingUrl('');
  }, [order.id, order.hasPublicTracking]);

  useEffect(() => {
    if (trackingUrl) setGeneratedTrackingUrl(trackingUrl);
  }, [trackingUrl]);

  const handleSelectToggle = (event: React.MouseEvent | React.KeyboardEvent) => {
    event.stopPropagation();
    onToggleSelect?.(order.id, !isSelected);
  };
  const getPaymentIcon = (method?: string) => {
    switch (method) {
      case 'pix': return <Smartphone className="size-3.5" />;
      case 'cash': return <Banknote className="size-3.5" />;
      case 'credit': return <CreditCard className="size-3.5" />;
      case 'debit': return <CreditCard className="size-3.5" />;
      case 'transfer': return <ArrowLeftRight className="size-3.5" />;
      default: return null;
    }
  };

  const getPaymentLabel = (method?: string) => {
    switch (method) {
      case 'pix': return 'Pix';
      case 'cash': return 'Dinheiro';
      case 'credit': return 'Crédito';
      case 'debit': return 'Débito';
      case 'transfer': return 'Transferência';
      default: return null;
    }
  };

  const createTrackingLink = async (expirationDays: 7 | 30 | 90 | null) => {
    if (creatingTrackingLink) return;
    setCreatingTrackingLink(true);
    const toastId = toast.loading('Gerando link seguro de acompanhamento...');
    try {
      const result = await orderTrackingService.createLink(order.id, expirationDays);
      const base = import.meta.env.BASE_URL || '/';
      const url = new URL(`${base.replace(/\/$/, '')}/acompanhar/${result.token}`, window.location.origin).toString();
      setGeneratedTrackingUrl(url);
      try {
        await navigator.clipboard.writeText(url);
        toast.success('Link criado e copiado para compartilhar com o cliente.', { id: toastId });
      } catch {
        toast.info('Link criado. Consulte “Links de Acompanhamento” para copiá-lo.', { id: toastId });
      }
    } catch (error) {
      console.error('Erro ao gerar link de acompanhamento pelo card:', error);
      const code = (error as { code?: string })?.code;
      toast.error(code === 'functions/already-exists' || code === 'already-exists'
        ? 'Este pedido já tem um link ativo. Revogue o link atual antes de criar outro.'
        : 'Não foi possível gerar o link de acompanhamento.', { id: toastId });
    } finally {
      setCreatingTrackingLink(false);
    }
  };

  const copyTrackingUrl = async () => {
    let url = currentTrackingUrl;
    if (!url && order.hasPublicTracking) {
      setLoadingTrackingUrl(true);
      try {
        if (onLoadTrackingUrl) {
          url = await onLoadTrackingUrl(order.id) || '';
        } else {
          const link = await orderTrackingService.getLinkForOrder(order.id);
          if (link?.token && !link.revokedAt && (!link.expiresAt || Date.parse(link.expiresAt) > Date.now())) {
            const base = import.meta.env.BASE_URL || '/';
            url = new URL(`${base.replace(/\/$/, '')}/acompanhar/${link.token}`, window.location.origin).toString();
          }
        }
        if (url) setGeneratedTrackingUrl(url);
      } catch (error) {
        console.warn('Não foi possível recuperar o link de acompanhamento do pedido:', error);
      } finally {
        setLoadingTrackingUrl(false);
      }
    }
    if (!url) {
      toast.error('Não foi possível recuperar o link ativo deste pedido.');
      return;
    }
    void navigator.clipboard.writeText(url)
      .then(() => toast.success('Link copiado.'))
      .catch(() => toast.error('Não foi possível copiar o link.'));
  };

  const trackingControl = canShareTracking && !order.isArchived && ['pending', 'in-progress'].includes(order.status) ? (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {trackingLinkActive ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={creatingTrackingLink || loadingTrackingUrl}
          title={currentTrackingUrl ? 'Copiar o link de acompanhamento já criado' : 'Buscar e copiar o link de acompanhamento'}
          onClick={event => {
            event.stopPropagation();
            void copyTrackingUrl();
          }}
          className="h-7 gap-1 px-2 text-[11px]"
        >
          {creatingTrackingLink || loadingTrackingUrl ? <Loader2 className="size-3.5 animate-spin" /> : <Copy className="size-3.5" />}
          Copiar link gerado
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={creatingTrackingLink}
              onClick={event => event.stopPropagation()}
              className="h-7 gap-1 px-2 text-[11px]"
            >
              {creatingTrackingLink ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
              Compartilhar link
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onClick={event => event.stopPropagation()}>
            <DropdownMenuItem onSelect={() => void createTrackingLink(7)}>Compartilhar por 7 dias</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void createTrackingLink(30)}>Compartilhar por 30 dias</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void createTrackingLink(90)}>Compartilhar por 90 dias</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void createTrackingLink(null)}>Compartilhar sem expiração</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  ) : null;

  return (
    <>
    <Card
      data-testid="order-card"
      className="glass-panel cursor-pointer overflow-hidden relative transition-all hover:-translate-y-0.5 hover:border-primary/40"
      onClick={onClick}
      style={order.cardColor ? {
        backgroundColor: hexToRgba(order.cardColor, 0.18),
        borderColor: order.cardColor,
        borderWidth: 1.5,
      } : undefined}
    >
      {onToggleSelect && (
        <div className="absolute left-3 top-3 z-10">
          <Checkbox
            checked={isSelected}
            onCheckedChange={(checked) => onToggleSelect(order.id, Boolean(checked))}
            onClick={(event) => event.stopPropagation()}
            aria-label={`Selecionar pedido ${order.customerName}`}
            className="bg-background border-2 shadow-sm"
          />
        </div>
      )}
      {compact ? (
        /* ── COMPACT ─────────────────────────────────────── */
        <div className="px-3 py-2 space-y-1">
          {/* Row 1: name + status */}
          <div className="flex items-center justify-between gap-2 pl-8">
            <span className="font-semibold text-sm truncate flex-1">{order.customerName}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              {isShared && (
                <Badge variant="outline" className="text-[10px] py-0 px-1.5 leading-4 bg-blue-50 text-blue-700 border-blue-200 gap-0.5">
                  <Users className="size-2.5" />
                  Compartilhado
                </Badge>
              )}
              {order.isExchange && <Repeat2 className="size-3 text-purple-600" />}
              {order.source === 'alexa' && (
                <Badge variant="outline" className="text-[10px] py-0 px-1.5 leading-4 bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800 gap-0.5">
                  <Mic className="size-2.5" />
                  Alexa
                </Badge>
              )}
              {(order.source === 'chatgpt-mcp' || order.source === 'chatgpt') && (
                <Badge variant="outline" className="text-[10px] py-0 px-1.5 leading-4 bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 gap-0.5">
                  <Bot className="size-2.5" />
                  ChatGPT
                </Badge>
              )}
              {order.requiresFinancialApproval && (
                <Badge variant="outline" className="text-[10px] py-0 px-1.5 leading-4 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 gap-0.5">
                  <AlertCircle className="size-2.5" />
                  Sinal
                </Badge>
              )}
              <Badge className={`text-[10px] py-0 px-1.5 leading-4 ${statusColors[order.status]}`}>
                {statusLabels[order.status]}
              </Badge>
              {completedUnpaid && (
                <Badge
                  data-testid="order-completed-unpaid-warning"
                  variant="outline"
                  title="Pedido concluído, mas o pagamento ainda não foi quitado"
                  className="text-[10px] py-0 px-1.5 leading-4 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700 gap-0.5"
                >
                  <AlertTriangle className="size-2.5" />
                  {unpaidWarningLabel}
                </Badge>
              )}
            </div>
          </div>
          {/* Row 2: product + price */}
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-1 min-w-0">
              <Package className="size-3 shrink-0" />
              <span className="truncate">{order.productName}</span>
            </div>
            <span className="font-medium text-foreground shrink-0">{maskCurrency(order.price)}</span>
          </div>
          {/* Row 3: date + remaining */}
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-1">
              <Calendar className="size-3 shrink-0" />
              <span>{formatDateShort(order.deliveryDate)}</span>
            </div>
            {order.payment && order.payment.remainingAmount > 0 && order.payment.paidAmount > 0 && (
              <span className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-amber-700 dark:border-amber-300/25 dark:bg-amber-300/10 dark:text-amber-200">
                Resta {maskCurrency(order.payment.remainingAmount)}
              </span>
            )}
          </div>
          {/* Tags (compact) */}
          {order.tags && order.tags.length > 0 && (
            <div className="flex flex-wrap gap-0.5 pt-0.5">
              {order.tags.map((tag, i) => (
                <span
                  key={i}
                  className="px-1.5 py-0 rounded-full text-[10px] font-medium leading-4"
                  style={{ backgroundColor: tag.color, color: getTextColor(tag.color) }}
                >
                  {tag.name}
                </span>
              ))}
            </div>
          )}
          {trackingControl}
        </div>
      ) : (
        /* ── COMFORTABLE ─────────────────────────────────── */
        <>
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-2 pl-8">
              <div className="min-w-0 flex-1">
                <CardTitle className="text-base sm:text-lg leading-snug break-words">{order.customerName}</CardTitle>
                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                  {isShared && (
                    <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 gap-1 py-0 text-xs">
                      <Users className="size-3" /> Compartilhado
                    </Badge>
                  )}
                  {order.isExchange && (
                    <Badge className="bg-purple-100 text-purple-800 border-purple-300 border gap-1 py-0 text-xs">
                      <Repeat2 className="size-3" /> Permuta
                    </Badge>
                  )}
                  {order.source === 'alexa' && (
                    <Badge variant="outline" className="bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800 gap-1 py-0 text-xs">
                      <Mic className="size-3" /> Alexa
                    </Badge>
                  )}
                  {(order.source === 'chatgpt-mcp' || order.source === 'chatgpt') && (
                    <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 gap-1 py-0 text-xs">
                      <Bot className="size-3" /> ChatGPT
                    </Badge>
                  )}
                  {order.requiresFinancialApproval && (
                    <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 gap-1 py-0 text-xs">
                      <AlertCircle className="size-3" /> Aguardando Sinal
                    </Badge>
                  )}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <Badge className={`text-xs ${statusColors[order.status]}`}>
                  {statusLabels[order.status]}
                </Badge>
                {completedUnpaid && (
                  <Badge
                    data-testid="order-completed-unpaid-warning"
                    variant="outline"
                    title="Pedido concluído, mas o pagamento ainda não foi quitado"
                    className="text-[11px] py-0 px-1.5 bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700 gap-1"
                  >
                    <AlertTriangle className="size-3" />
                    {unpaidWarningLabel}
                  </Badge>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex items-center gap-2 text-sm min-w-0">
              <Package className="size-4 text-muted-foreground shrink-0" />
              <span className="truncate min-w-0">{order.productName}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Phone className="size-4 text-muted-foreground shrink-0" />
                <span className="truncate">{order.customerPhone}</span>
              </div>
              {/* O botão também é a porta da Nota Ilustrada (ação
                  configurada), que NÃO precisa de telefone: com a ação
                  illustrated_note ele renderiza mesmo sem telefone — mas
                  só para NÃO-permuta, pois o ramo da Nota exclui permuta
                  no onClick (sem telefone, o clique seria no-op). */}
              {((settings?.whatsappOrderAction === 'illustrated_note' && !order.isExchange)
                || normalizePhoneForWhatsApp(order.customerPhone)) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 text-green-600 hover:text-green-700 hover:bg-green-50 shrink-0 px-2"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (settings?.whatsappOrderAction === 'illustrated_note' && !order.isExchange) {
                      setIllustratedNoteOpen(true);
                    } else {
                      openWhatsAppForOrder(order, settings?.whatsappOrderTemplate, settings?.businessName);
                    }
                  }}
                >
                  <MessageCircle className="size-4" />
                  <span className="hidden sm:inline">WhatsApp</span>
                </Button>
              ) : null}
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Calendar className="size-4 text-muted-foreground" />
              <span>Entrega: {formatDateShort(order.deliveryDate)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium min-w-0">
                <DollarSign className="size-4 text-muted-foreground shrink-0" />
                <span className="truncate">{maskCurrency(order.price)} ({order.quantity} un.)</span>
              </div>
              {order.payment && order.payment.paidAmount > 0 && order.payment.remainingAmount > 0 && (
                <div className="flex shrink-0 items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:border-amber-300/25 dark:bg-amber-300/10 dark:text-amber-200">
                  <DollarSign className="size-3" />
                  <span>Resta: {maskCurrency(order.payment.remainingAmount)}</span>
                </div>
              )}
            </div>
            {order.tags && order.tags.length > 0 && (
              <div className="flex items-start gap-2 pt-2">
                <Tag className="size-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div className="flex flex-wrap gap-1">
                  {order.tags.map((tag, index) => (
                    <Badge
                      key={index}
                      className="text-xs border-0"
                      style={{
                        backgroundColor: tag.color,
                        color: getTextColor(tag.color)
                      }}
                    >
                      {tag.name}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {trackingControl}
            {order.payment && order.payment.method && (
              <div className="flex items-center gap-2 pt-2 text-xs text-muted-foreground">
                {getPaymentIcon(order.payment.method)}
                <span>{getPaymentLabel(order.payment.method)}</span>
              </div>
            )}
          </CardContent>
        </>
      )}
    </Card>
    {illustratedNoteOpen && (
      <QuoteIllustratedNoteDialog
        quote={orderToIllustratedNoteQuote(order)}
        customerPhone={order.customerPhone}
        businessName={settings?.businessName}
        pixKey={settings?.pixKey}
        open={illustratedNoteOpen}
        onOpenChange={setIllustratedNoteOpen}
      />
    )}
    </>
  );
}
