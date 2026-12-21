import React, { useEffect, useMemo, useState } from 'react';
import { Order } from '../../types';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Badge } from '../ui/badge';
import { Loader2, MessageCircle, PenLine } from 'lucide-react';
import { toast } from 'sonner';
import {
  ORDER_NOTICE_DEFINITIONS,
  ORDER_NOTICE_KINDS,
  OrderNoticeImageChoice,
  OrderNoticeKind,
  OrderNoticeSelection,
  getOrderNoticePhoneWarning,
  getOrderNoticeSendError,
  interpolateOrderNoticeTemplate,
  resolveOrderNoticeImage,
  resolveOrderNoticeTemplate,
} from '../../utils/whatsappNotices';
import { downloadBlobFile, shareFileOrWhatsApp } from '../../utils/whatsappShare';

export interface OrderWhatsAppNoticeTemplates {
  ready?: string;
  pickupReminder?: string;
  paymentReceived?: string;
}

interface OrderWhatsAppNoticesSectionProps {
  order: Order;
  businessName?: string;
  templates?: OrderWhatsAppNoticeTemplates;
}

const SELECTION_LABELS: Record<OrderNoticeSelection, string> = {
  'order-ready': ORDER_NOTICE_DEFINITIONS['order-ready'].label,
  'pickup-reminder': ORDER_NOTICE_DEFINITIONS['pickup-reminder'].label,
  'payment-received': ORDER_NOTICE_DEFINITIONS['payment-received'].label,
  custom: 'Personalizado',
};

export function OrderWhatsAppNoticesSection({ order, businessName, templates }: OrderWhatsAppNoticesSectionProps) {
  const [selection, setSelection] = useState<OrderNoticeSelection>('order-ready');
  const [drafts, setDrafts] = useState<Partial<Record<OrderNoticeKind, string>>>({});
  const [customText, setCustomText] = useState('');
  const [customImageChoice, setCustomImageChoice] = useState<OrderNoticeImageChoice>('none');
  const [sending, setSending] = useState(false);

  // Ao trocar de pedido, volta ao primeiro aviso com textos recém-interpolados.
  useEffect(() => {
    setSelection('order-ready');
    setDrafts({});
    setCustomText('');
    setCustomImageChoice('none');
  }, [order.id]);

  // Template salvo vazio/só espaços = "usar o texto padrão", de forma
  // explícita via resolveOrderNoticeTemplate (nunca aviso em branco).
  const templateFor = (kind: OrderNoticeKind): string => {
    const saved =
      kind === 'order-ready'
        ? templates?.ready
        : kind === 'pickup-reminder'
          ? templates?.pickupReminder
          : templates?.paymentReceived;
    return resolveOrderNoticeTemplate(saved, ORDER_NOTICE_DEFINITIONS[kind].defaultTemplate);
  };

  const currentMessage = useMemo(() => {
    if (selection === 'custom') {
      return interpolateOrderNoticeTemplate(customText, order, businessName);
    }
    const draft = drafts[selection];
    if (draft !== undefined) return draft;
    return interpolateOrderNoticeTemplate(templateFor(selection), order, businessName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, drafts, customText, order, businessName, templates]);

  const selectedImage = resolveOrderNoticeImage(selection, customImageChoice);

  const handleMessageChange = (value: string) => {
    if (selection === 'custom') {
      setCustomText(value);
    } else {
      setDrafts((prev) => ({ ...prev, [selection]: value }));
    }
  };

  async function handleSend() {
    const error = getOrderNoticeSendError({ phone: order.customerPhone, message: currentMessage });
    if (error) {
      toast.error(error);
      return;
    }

    setSending(true);
    try {
      let file: File | null = null;
      let blob: Blob | null = null;
      let imageLoadFailed = false;
      if (selectedImage) {
        try {
          const response = await fetch(selectedImage.imagePath);
          if (!response.ok) throw new Error('image-fetch-failed');
          blob = await response.blob();
          file = new File([blob], selectedImage.imageFilename, { type: blob.type || 'image/jpeg' });
        } catch {
          // Fallback só-texto: se a arte não carregar, o aviso ainda é
          // enviado (somente a mensagem), em vez de bloquear o envio.
          imageLoadFailed = true;
          file = null;
          blob = null;
        }
      }

      const result = await shareFileOrWhatsApp({
        phone: order.customerPhone,
        message: currentMessage,
        file,
        title: `Aviso do pedido ${order.orderNumber || ''}`.trim(),
        downloadFile: () => {
          if (blob && selectedImage) downloadBlobFile(blob, selectedImage.imageFilename);
        },
      });

      if (result.status === 'shared' || result.status === 'cancelled') return;
      if (result.status === 'text-opened') {
        toast.success(
          imageLoadFailed
            ? 'WhatsApp aberto só com a mensagem: a arte do aviso não pôde ser carregada.'
            : 'WhatsApp aberto com a mensagem do aviso!',
        );
      } else if (result.copiedToClipboard) {
        toast.success('WhatsApp aberto! Imagem copiada e baixada para colar na conversa.');
      } else {
        toast.success('WhatsApp aberto! Imagem baixada para anexar na conversa.');
      }
    } catch {
      toast.error('Não foi possível preparar a imagem do aviso. Tente novamente.');
    } finally {
      setSending(false);
    }
  }

  // Aviso inline de telefone: ausente OU presente mas inválido.
  const phoneWarning = getOrderNoticePhoneWarning(order.customerPhone);

  return (
    <section aria-label="Avisos de WhatsApp do pedido" className="rounded-lg border border-glass-border bg-card/70 backdrop-blur-md p-4 space-y-4">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <MessageCircle className="size-4 text-emerald-600" />
          Avisos de WhatsApp
        </h3>
        <p className="text-xs text-muted-foreground">
          Envie um aviso com a arte oficial para {order.customerName || 'o cliente'}. O texto pode ser ajustado antes de enviar.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Tipo de aviso">
        {(ORDER_NOTICE_KINDS as OrderNoticeSelection[]).concat('custom').map((kind) => {
          const isCustom = kind === 'custom';
          const definition = isCustom ? null : ORDER_NOTICE_DEFINITIONS[kind as OrderNoticeKind];
          const active = selection === kind;
          return (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setSelection(kind)}
              className={`rounded-xl border p-2 text-left transition-all ${
                active
                  ? 'border-primary bg-primary/10 ring-1 ring-primary/30'
                  : 'border-glass-border bg-card/60 hover:bg-card'
              }`}
            >
              {definition ? (
                <img
                  src={definition.imagePath}
                  alt={`Arte do aviso ${definition.label}`}
                  className="mb-2 aspect-[3/4] w-full rounded-lg object-cover"
                  loading="lazy"
                />
              ) : (
                <span className="mb-2 flex aspect-[3/4] w-full items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <PenLine className="size-6" />
                </span>
              )}
              <span className="block text-xs font-medium text-foreground">{SELECTION_LABELS[kind]}</span>
            </button>
          );
        })}
      </div>

      {selection === 'custom' && (
        <div className="space-y-2">
          <Label className="text-sm font-medium">Imagem do aviso personalizado</Label>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Imagem do aviso personalizado">
            {(['none', ...ORDER_NOTICE_KINDS] as OrderNoticeImageChoice[]).map((choice) => (
              <Button
                key={choice}
                type="button"
                size="sm"
                variant={customImageChoice === choice ? 'default' : 'outline'}
                className="min-h-9"
                role="radio"
                aria-checked={customImageChoice === choice}
                onClick={() => setCustomImageChoice(choice)}
              >
                {choice === 'none' ? 'Sem imagem' : ORDER_NOTICE_DEFINITIONS[choice].label}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="order-notice-message" className="text-sm font-medium">
            Mensagem do aviso
          </Label>
          {selectedImage ? (
            <Badge variant="outline" className="text-[11px]">Com arte: {selectedImage.label}</Badge>
          ) : (
            <Badge variant="outline" className="text-[11px]">Somente texto</Badge>
          )}
        </div>
        <Textarea
          id="order-notice-message"
          value={selection === 'custom' ? customText : currentMessage}
          onChange={(event) => handleMessageChange(event.target.value)}
          rows={6}
          placeholder={
            selection === 'custom'
              ? 'Escreva a mensagem do aviso. Você pode usar {nome}, {produto}, {valor} e {data de entrega}.'
              : undefined
          }
          className="text-sm"
        />
        {selection === 'custom' && customText.trim() && (
          <div className="rounded-xl border border-glass-border bg-muted/40 p-3">
            <p className="mb-1 text-[11px] font-medium text-muted-foreground">Pré-visualização com os dados do pedido</p>
            <p className="whitespace-pre-wrap text-sm text-foreground">{currentMessage}</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Variáveis disponíveis: {'{nome}'}, {'{produto}'}, {'{valor}'} e {'{data de entrega}'}. Os textos padrão dos avisos fixos podem ser editados em Configurações &gt; Template de Mensagens do WhatsApp.
        </p>
      </div>

      {phoneWarning && (
        <p className="text-xs text-destructive">{phoneWarning}</p>
      )}

      <Button
        type="button"
        onClick={handleSend}
        disabled={sending}
        className="min-h-[44px] w-full bg-emerald-600 text-white hover:bg-emerald-700 sm:w-auto"
      >
        {sending ? <Loader2 className="size-4 mr-2 animate-spin" /> : <MessageCircle className="size-4 mr-2" />}
        Enviar aviso no WhatsApp
      </Button>
    </section>
  );
}
