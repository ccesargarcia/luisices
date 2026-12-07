import React, { useState, useMemo } from 'react';
import { Quote, OrderStatus, canAccessEmails } from '../../types';
import { formatCurrency } from '../../utils/currency';
import { formatDateTime as formatDateTimeUtil } from '../../utils/date';
import { normalizePhoneForWhatsApp, formatPhoneForDisplay } from '../../utils/whatsapp';
import { getTextColor } from '../../utils/tagColors';
import { useUserSettings } from '../../../hooks/useUserSettings';
import { useFirebaseCustomers } from '../../../hooks/useFirebaseCustomers';
import { useAuth } from '../../../contexts/AuthContext';
import { firebaseQuoteService } from '../../../services/firebaseQuoteService';
import { firebaseOrderService } from '../../../services/firebaseOrderService';
import { firebaseCustomerService } from '../../../services/firebaseCustomerService';
import { firebaseStorageService } from '../../../services/firebaseStorageService';
import { trackEvent } from '../../../services/analyticsService';
import { exportQuotePDF } from '../../utils/exportPdf';
import { generateIllustratedQuoteNote } from '../../utils/quoteIllustratedNote';
import { QuoteIllustratedNoteDialog } from './QuoteIllustratedNoteDialog';
import { SendEmailDialog } from '../emails/SendEmailDialog';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '../ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { Button } from '../ui/button';
import { Alert, AlertDescription } from '../ui/alert';
import {
  Calendar,
  Clock,
  User,
  Phone,
  StickyNote,
  Truck,
  MapPin,
  CreditCard,
  Trash2,
  Copy,
  Download,
  Pencil,
  Send,
  XCircle,
  CheckCircle,
  Loader2,
  Mail,
  Sparkles,
} from 'lucide-react';
import {
  STATUS_LABELS,
  STATUS_VARIANT,
  buildQuoteOrderPricing,
  formatDate,
  buildWhatsAppMessage,
} from './quoteHelpers';
import { toast } from 'sonner';

interface QuoteDetailsDialogProps {
  quote: Quote | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onEdit: (q: Quote) => void;
  onRefresh: () => void;
}

export function QuoteDetailsDialog({
  quote,
  open,
  onOpenChange,
  onEdit,
  onRefresh,
}: QuoteDetailsDialogProps) {
  const { settings } = useUserSettings();
  const { customers } = useFirebaseCustomers();
  const { isAdmin, hasPermission, user } = useAuth();
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [marking, setMarking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [illustratedNoteOpen, setIllustratedNoteOpen] = useState(false);

  const customerEmail = useMemo(() => {
    if (!quote) return '';
    if (quote.customerEmail) return quote.customerEmail;
    const tenantCustomers = quote.userId
      ? customers.filter((c) => c.userId === quote.userId)
      : customers;
    if (quote.customerId) {
      return tenantCustomers.find((c) => c.id === quote.customerId)?.email || '';
    }
    const normalizedName = quote.customerName?.trim().toLowerCase();
    if (!normalizedName) return '';
    const matches = tenantCustomers.filter((c) => c.name?.trim().toLowerCase() === normalizedName);
    return matches.length === 1 ? (matches[0].email || '') : '';
  }, [quote, customers]);

  const customerPhone = useMemo(() => {
    if (!quote) return '';
    if (quote.customerPhone?.trim()) return quote.customerPhone.trim();
    const tenantCustomers = quote.userId
      ? customers.filter((c) => c.userId === quote.userId)
      : customers;
    if (quote.customerId) {
      return tenantCustomers.find((c) => c.id === quote.customerId)?.phone?.trim() || '';
    }
    const normalizedName = quote.customerName?.trim().toLowerCase();
    if (!normalizedName) return '';
    const matches = tenantCustomers.filter((c) => c.name?.trim().toLowerCase() === normalizedName);
    return matches.length === 1 ? (matches[0].phone?.trim() || '') : '';
  }, [quote, customers]);

  const quoteEmailBody = useMemo(() => {
    if (!quote) return '';
    const firstName = (quote.customerName || 'Cliente').split(' ')[0];
    const itemsSummary = quote.items
      .map((item) => `- ${item.name} (${item.quantity}x) — ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(item.quantity * item.unitPrice)}`)
      .join('\n');
    const totalFormatted = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(quote.totalPrice);
    const validUntilFormatted = quote.validUntil ? new Date(quote.validUntil).toLocaleDateString('pt-BR') : '15 dias';

    return `Olá, ${firstName}!

Agradecemos o seu contato! Segue a proposta detalhada para o seu orçamento ${quote.quoteNumber}:

📋 Itens do Orçamento:
${itemsSummary}

💰 Valor Total: ${totalFormatted}
${quote.paymentCondition ? `💳 Condições de Pagamento: ${quote.paymentCondition}` : ''}
📅 Validade desta Proposta: ${validUntilFormatted}

Ficamos à total disposição para esclarecer qualquer dúvida ou ajustar os itens do projeto.

Atenciosamente,
Equipe ${settings?.businessName || 'Luisices'}`;
  }, [quote, settings?.businessName]);

  function handleExportPdf() {
    if (!quote) return;
    setExportingPdf(true);
    try {
      exportQuotePDF(quote, settings?.businessName);
    } finally {
      setExportingPdf(false);
    }
  }

  if (!quote) return null;

  const canEditQuotePermission = isAdmin || hasPermission((p) => p.quotes?.edit ?? false);
  const canCreateOrderPermission = isAdmin || hasPermission((p) => p.orders?.create ?? false);
  const canApprove = (quote.status === 'draft' || quote.status === 'sent') && canEditQuotePermission && canCreateOrderPermission;
  const canReject = (quote.status === 'draft' || quote.status === 'sent') && canEditQuotePermission;
  const canMarkSent = quote.status === 'draft' && canEditQuotePermission;
  const canEdit = quote.status !== 'approved';

  async function handleApprove() {
    if (!quote) return;
    setApproving(true);
    try {
      let finalCustomerId = quote.customerId;

      // Se o orçamento não tinha customerId atrelado, buscar ou criar cliente antes de gerar o pedido
      const trimmedPhone = (quote.customerPhone || '').trim();
      const trimmedName = (quote.customerName || '').trim();
      if (!finalCustomerId && trimmedPhone) {
        try {
          const authUser = firebaseCustomerService;
          // Como createOrder precisa de user context no backend/firebaseOrderService,
          // tentamos localizar pelo telefone ou criar cliente para contabilização correta de compras
          const existing = await firebaseCustomerService.findCustomerByPhoneOrDigits(
            '',
            trimmedPhone
          ).catch(() => null);
          if (existing?.id) {
            finalCustomerId = existing.id;
          }
        } catch (findErr) {
          console.warn('[QuoteDetailsDialog] Erro não-bloqueante ao associar cliente:', findErr);
        }
      }

      // Build order productName from items
      const productName = quote.items
        .map((i) => (i.quantity > 1 ? `${i.name} (${i.quantity}x)` : i.name))
        .join(', ');
      const totalQty = quote.items.reduce((s, i) => s + i.quantity, 0);

      const orderPricing = buildQuoteOrderPricing(quote.items, quote.totalPrice);

      const order = await firebaseOrderService.createOrder(
        {
          customerName: trimmedName,
          customerPhone: trimmedPhone,
          customerId: finalCustomerId || undefined,
          productName,
          quantity: totalQty,
          price: quote.totalPrice,
          items: orderPricing.items,
          pricingMode: orderPricing.pricingMode,
          unitPrice: orderPricing.unitPrice,
          status: 'pending' as OrderStatus,
          deliveryDate: quote.deliveryDate,
          notes: [
            `Gerado do orçamento ${quote.quoteNumber}`,
            ...(quote.notes ? [quote.notes] : []),
          ].join('\n'),
          tags: quote.tags,
          cardColor: quote.cardColor,
          isExchange: quote.isExchange,
          exchangeNotes: quote.exchangeNotes,
        },
        undefined,
        quote.id
      );

      toast.success(`Pedido ${order.orderNumber} criado com sucesso!`);

      // Anexar automaticamente a Nota de Orçamento Ilustrada (PNG) ao pedido aprovado (não-bloqueante)
      try {
        const note = await generateIllustratedQuoteNote(quote, settings?.businessName);
        const noteFile = new File([note.pngBlob], `${note.filenameBase}.png`, { type: 'image/png' });
        const ownerUid = quote.userId || user?.uid || '';
        if (ownerUid) {
          const attachment = await firebaseStorageService.uploadOrderAttachment(noteFile, ownerUid, order.id);
          await firebaseOrderService.addAttachment(order.id, attachment);
        }
      } catch (attachErr) {
        console.warn('[QuoteDetailsDialog] Não foi possível anexar a Nota Ilustrada ao pedido aprovado:', attachErr);
        toast.warning('Pedido criado, mas não foi possível anexar a Nota Ilustrada automaticamente.');
      }

      onRefresh();
    } catch (e) {
      const error = e as { code?: string; details?: { reason?: string }; message?: string };
      if (error.details?.reason === 'quote-changed' || error.message?.includes('O orçamento mudou desde que foi aberto')) {
        toast.error('O orçamento foi alterado. Atualize os dados e revise a proposta antes de aprovar novamente.');
        onRefresh();
      } else {
        toast.error(e instanceof Error ? e.message : 'Erro ao aprovar orçamento');
      }
    } finally {
      setApproving(false);
    }
  }

  async function handleReject() {
    if (!quote) return;
    setRejecting(true);
    try {
      await firebaseQuoteService.updateStatus(quote.id, 'rejected');
      toast.success('Orçamento rejeitado');
      onRefresh();
    } catch (e) {
      toast.error('Erro ao rejeitar orçamento');
    } finally {
      setRejecting(false);
    }
  }

  async function handleDelete() {
    if (!quote) return;
    setDeleting(true);
    try {
      await firebaseQuoteService.deleteQuote(quote.id);
      toast.success('Orçamento excluído');
      onRefresh();
      onOpenChange(false);
    } catch (e) {
      toast.error('Erro ao excluir orçamento');
    } finally {
      setDeleting(false);
      setConfirmDeleteOpen(false);
    }
  }

  async function handleDuplicate() {
    if (!quote) return;
    setDuplicating(true);
    try {
      const payload: Partial<Quote> = {
        customerName: quote.customerName,
        customerPhone: quote.customerPhone,
        customerId: quote.customerId,
        items: quote.items,
        totalPrice: quote.totalPrice,
        discount: quote.discount,
        discountType: quote.discountType,
        paymentCondition: quote.paymentCondition,
        deliveryType: quote.deliveryType,
        deliveryAddress: quote.deliveryAddress,
        deliveryDate: quote.deliveryDate,
        validUntil: quote.validUntil,
        notes: quote.notes,
        tags: quote.tags,
        cardColor: quote.cardColor,
        status: 'draft',
      };
      await firebaseQuoteService.createQuote(payload);
      trackEvent('quote_duplicated', {
        original_quote_id: quote.id,
        total_value: quote.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0),
      });
      toast.success('Orçamento duplicado como rascunho');
      onOpenChange(false);
    } catch (e) {
      toast.error('Erro ao duplicar orçamento');
    } finally {
      setDuplicating(false);
    }
  }

  async function handleMarkSent() {
    if (!quote) return;
    setMarking(true);
    try {
      await firebaseQuoteService.updateStatus(quote.id, 'sent');
      toast.success('Orçamento marcado como enviado');
    } catch (e) {
      toast.error('Erro ao atualizar status');
    } finally {
      setMarking(false);
    }
  }

  return (
    <>
      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir orçamento?</AlertDialogTitle>
            <AlertDialogDescription>
              Esta ação não pode ser desfeita. O orçamento será removido permanentemente.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
              Excluir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="2xl" noPadding className="max-h-[90dvh] flex flex-col overflow-hidden">
          <DialogHeader className="p-4 sm:p-6 pb-3 border-b border-border">
            <div className="flex items-center gap-3">
              <DialogTitle>{quote.quoteNumber}</DialogTitle>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                  STATUS_VARIANT[quote.status]
                }`}
              >
                {STATUS_LABELS[quote.status]}
              </span>
            </div>
            <DialogDescription className="sr-only">Visualização detalhada do orçamento</DialogDescription>
          </DialogHeader>

          <DialogBody className="p-4 sm:p-6 space-y-5">
            {/* Cliente */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-2 text-sm">
                <User className="size-4 text-muted-foreground flex-shrink-0" />
                <span className="font-medium">{quote.customerName}</span>
              </div>
              <div className="flex items-center gap-2 text-sm">
                <Phone className="size-4 text-muted-foreground flex-shrink-0" />
                <a
                  href={`https://wa.me/${normalizePhoneForWhatsApp(quote.customerPhone)}?text=${encodeURIComponent(
                    buildWhatsAppMessage(quote, settings ?? undefined)
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-green-600 hover:underline"
                >
                  {formatPhoneForDisplay(quote.customerPhone)}
                </a>
              </div>
            </div>

            {/* Itens */}
            <div className="rounded-md border overflow-x-auto">
              <div className="min-w-[340px]">
                <div className="grid grid-cols-[1fr_64px_100px_100px] gap-2 px-3 py-2 bg-muted text-xs font-medium text-muted-foreground">
                  <span>Produto / Serviço</span>
                  <span className="text-center">Qtd</span>
                  <span className="text-right">Preço unit.</span>
                  <span className="text-right">Subtotal</span>
                </div>
                {quote.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-[1fr_64px_100px_100px] gap-2 items-center px-3 py-2 border-t text-sm"
                  >
                    <span>{item.name}</span>
                    <span className="text-center">{item.quantity}</span>
                    <span className="text-right">{formatCurrency(item.unitPrice)}</span>
                    <span className="text-right font-medium">
                      {formatCurrency(item.quantity * item.unitPrice)}
                    </span>
                  </div>
                ))}
                <div className="grid grid-cols-[1fr_64px_100px_100px] gap-2 items-center px-3 py-2 bg-muted border-t">
                  <span className="col-span-3 text-sm font-semibold text-right">Total</span>
                  <span className="text-sm font-bold text-right">
                    {formatCurrency(quote.totalPrice)}
                  </span>
                </div>
              </div>
            </div>

            {/* Datas / custo / desconto / pagamento / entrega */}
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="flex items-center gap-2">
                <Calendar className="size-4 text-muted-foreground" />
                <span className="text-muted-foreground">Entrega:</span>
                <span className="font-medium">{formatDate(quote.deliveryDate)}</span>
              </div>
              {quote.validUntil && (
                <div className="flex items-center gap-2">
                  <Clock className="size-4 text-muted-foreground" />
                  <span className="text-muted-foreground">Válido até:</span>
                  <span className="font-medium">{formatDate(quote.validUntil)}</span>
                </div>
              )}
              {quote.discount != null && (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">Desconto:</span>
                  <span className="font-medium text-green-700 dark:text-green-400">
                    {quote.discountType === 'percent'
                      ? `${quote.discount}%`
                      : formatCurrency(quote.discount)}
                  </span>
                </div>
              )}
              {quote.paymentCondition && (
                <div className="flex items-center gap-2 col-span-2">
                  <CreditCard className="size-4 text-muted-foreground flex-shrink-0" />
                  <span className="text-muted-foreground">Pagamento:</span>
                  <span className="font-medium">{quote.paymentCondition}</span>
                </div>
              )}
              {quote.deliveryType && (
                <div className="flex items-center gap-2 col-span-2">
                  {quote.deliveryType === 'delivery' ? (
                    <Truck className="size-4 text-muted-foreground flex-shrink-0" />
                  ) : (
                    <MapPin className="size-4 text-muted-foreground flex-shrink-0" />
                  )}
                  <span className="text-muted-foreground">Entrega:</span>
                  <span className="font-medium">
                    {quote.deliveryType === 'pickup'
                      ? 'Retirada na loja'
                      : `Entrega${quote.deliveryAddress ? ` — ${quote.deliveryAddress}` : ''}`}
                  </span>
                </div>
              )}
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Criado em:</span>
                <span className="font-medium">{formatDateTimeUtil(quote.createdAt)}</span>
              </div>
              {quote.sentAt && (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">Enviado em:</span>
                  <span className="font-medium">{formatDateTimeUtil(quote.sentAt)}</span>
                </div>
              )}
              {quote.approvedAt && (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground text-green-700 dark:text-green-400">
                    Aprovado em:
                  </span>
                  <span className="font-medium text-green-700 dark:text-green-400">
                    {formatDateTimeUtil(quote.approvedAt)}
                  </span>
                </div>
              )}
              {quote.rejectedAt && (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground text-red-600">Rejeitado em:</span>
                  <span className="font-medium text-red-600">
                    {formatDateTimeUtil(quote.rejectedAt)}
                  </span>
                </div>
              )}
              {quote.expiredAt && (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground text-orange-600">Expirado em:</span>
                  <span className="font-medium text-orange-600">
                    {formatDateTimeUtil(quote.expiredAt)}
                  </span>
                </div>
              )}
            </div>

            {/* Notas */}
            {quote.notes && (
              <div className="flex gap-2 text-sm bg-muted/50 rounded-md p-3">
                <StickyNote className="size-4 text-muted-foreground flex-shrink-0 mt-0.5" />
                <p className="text-muted-foreground whitespace-pre-wrap">{quote.notes}</p>
              </div>
            )}

            {/* Tags */}
            {quote.tags && quote.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {quote.tags.map((tag, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium"
                    style={{ backgroundColor: tag.color, color: getTextColor(tag.color) }}
                  >
                    {tag.name}
                  </span>
                ))}
              </div>
            )}

            {/* Pedido gerado */}
            {quote.status === 'approved' && quote.orderNumber && (
              <Alert className="border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-800">
                <CheckCircle className="size-4 text-green-600" />
                <AlertDescription className="text-green-800 dark:text-green-300">
                  Pedido <strong>{quote.orderNumber}</strong> gerado a partir deste orçamento.
                </AlertDescription>
              </Alert>
            )}
          </DialogBody>

          <DialogFooter className="p-4 sm:p-6 pt-3 border-t border-border flex-wrap gap-2">
            {hasPermission((p) => p.quotes?.delete ?? false) && (
              <Button
                variant="outline"
                className="text-destructive border-destructive hover:bg-destructive hover:text-destructive-foreground mr-auto"
                onClick={() => setConfirmDeleteOpen(true)}
                disabled={deleting}
              >
                <Trash2 className="size-4 mr-2" />
                Excluir
              </Button>
            )}
            {hasPermission((p) => p.quotes?.create ?? false) && (
              <Button variant="outline" onClick={handleDuplicate} disabled={duplicating}>
                {duplicating ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <Copy className="size-4 mr-2" />
                )}
                Duplicar
              </Button>
            )}
            <Button variant="outline" onClick={() => setIllustratedNoteOpen(true)}>
              <Sparkles className="size-4 mr-2 text-primary" />
              Nota Ilustrada
            </Button>
            <Button variant="outline" onClick={handleExportPdf} disabled={exportingPdf}>
              <Download className="size-4 mr-2" />
              {exportingPdf ? 'Gerando...' : 'PDF Simples'}
            </Button>
            {hasPermission((p) => canAccessEmails(p, 'create')) && (
              <Button
                variant="outline"
                onClick={() => setEmailDialogOpen(true)}
                title="Enviar orçamento por e-mail"
              >
                <Mail className="size-4 mr-2 text-primary" />
                E-mail
              </Button>
            )}
            {canEdit && canEditQuotePermission && (
              <Button
                variant="outline"
                onClick={() => {
                  onOpenChange(false);
                  onEdit(quote);
                }}
              >
                <Pencil className="size-4 mr-2" /> Editar
              </Button>
            )}
            {canMarkSent && (
              <Button variant="outline" onClick={handleMarkSent} disabled={marking}>
                {marking ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <Send className="size-4 mr-2" />
                )}
                Marcar como Enviado
              </Button>
            )}
            {canReject && (
              <Button
                variant="outline"
                className="text-destructive border-destructive hover:bg-destructive hover:text-destructive-foreground"
                onClick={handleReject}
                disabled={rejecting}
              >
                {rejecting ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <XCircle className="size-4 mr-2" />
                )}
                Rejeitar
              </Button>
            )}
            {canApprove && (
              <Button
                className="bg-green-600 hover:bg-green-700 text-white"
                onClick={handleApprove}
                disabled={approving}
              >
                {approving ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <CheckCircle className="size-4 mr-2" />
                )}
                Aprovar e Gerar Pedido
              </Button>
            )}
            {!canApprove && !canReject && !(canEdit && canEditQuotePermission) && (
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Fechar
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {quote && (
        <QuoteIllustratedNoteDialog
          quote={quote}
          customerPhone={customerPhone}
          businessName={settings?.businessName}
          whatsappGreeting={settings?.whatsappGreeting}
          whatsappSignature={settings?.whatsappSignature}
          pixKey={settings?.pixKey}
          open={illustratedNoteOpen}
          onOpenChange={setIllustratedNoteOpen}
        />
      )}

      {quote && (
        <SendEmailDialog
          open={emailDialogOpen}
          onOpenChange={setEmailDialogOpen}
          contextTitle={`Orçamento ${quote.quoteNumber}`}
          contextSubtitle={`Enviar proposta para ${quote.customerName}`}
          defaultRecipient={customerEmail}
          defaultSubject={`Orçamento ${quote.quoteNumber} - ${settings?.businessName || 'Luisices Papelaria Personalizada'}`}
          defaultBody={quoteEmailBody}
          onSuccess={() => {
            if (quote.status === 'draft') {
              firebaseQuoteService.updateStatus(quote.id, 'sent').catch(() => {});
            }
          }}
        />
      )}
    </>
  );
}
