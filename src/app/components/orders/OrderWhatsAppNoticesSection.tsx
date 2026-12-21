import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  suggestOrderNoticeSelection,
} from '../../utils/whatsappNotices';
import {
  PreparedWhatsAppImage,
  downloadBlobFile,
  fetchWhatsAppImageFile,
  resolveOrderNoticeSendMessage,
  resolveShareFeedback,
  shareFileOrWhatsApp,
} from '../../utils/whatsappShare';

export interface OrderWhatsAppNoticeTemplates {
  ready?: string;
  pickupReminder?: string;
  paymentReceived?: string;
}

interface OrderWhatsAppNoticesSectionProps {
  order: Order;
  businessName?: string;
  templates?: OrderWhatsAppNoticeTemplates;
  /**
   * Trava de envio (ex.: pedido arquivado): a seção continua visível, mas
   * inerte — seleção, texto e botão de enviar desabilitados, com o motivo
   * exibido. Não confundir com o gate de origem (`shouldShowOrderWhatsAppNotices`),
   * que decide se a seção existe.
   */
  disabled?: boolean;
}

const SELECTION_LABELS: Record<OrderNoticeSelection, string> = {
  'order-ready': ORDER_NOTICE_DEFINITIONS['order-ready'].label,
  'pickup-reminder': ORDER_NOTICE_DEFINITIONS['pickup-reminder'].label,
  'payment-received': ORDER_NOTICE_DEFINITIONS['payment-received'].label,
  custom: 'Personalizado',
};

export function OrderWhatsAppNoticesSection({ order, businessName, templates, disabled = false }: OrderWhatsAppNoticesSectionProps) {
  const [selection, setSelection] = useState<OrderNoticeSelection>('order-ready');
  const [drafts, setDrafts] = useState<Partial<Record<OrderNoticeKind, string>>>({});
  const [customText, setCustomText] = useState('');
  const [customImageChoice, setCustomImageChoice] = useState<OrderNoticeImageChoice>('none');
  const [sending, setSending] = useState(false);

  // Ao trocar de pedido, pré-marca o aviso sugerido pelo status do pedido
  // (suggestOrderNoticeSelection) com textos recém-interpolados. A
  // sugestão é calculada UMA vez por pedido exibido (efeito chaveado por
  // order.id): a operadora pode trocar livremente depois, sem a sugestão
  // se impor de novo a cada render. Sem regra aplicável, mantém a seleção
  // inicial de sempre ('order-ready').
  useEffect(() => {
    setSelection(suggestOrderNoticeSelection(order) ?? 'order-ready');
    setDrafts({});
    setCustomText('');
    setCustomImageChoice('none');
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // Pré-carga da arte do aviso selecionado: a imagem é baixada quando a
  // operadora SELECIONA o aviso, não dentro do clique de enviar. Em
  // conexão lenta, buscar a imagem no clique pode estourar a ativação
  // transitória do usuário — o navigator.share rejeitaria com
  // NotAllowedError e o window.open do fallback seria bloqueado.
  const [preparedImage, setPreparedImage] = useState<(PreparedWhatsAppImage & { imagePath: string }) | null>(null);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const preloadPromiseRef = useRef<{ imagePath: string; promise: Promise<PreparedWhatsAppImage | null> } | null>(null);
  const selectedImagePath = selectedImage?.imagePath ?? null;

  useEffect(() => {
    setPreparedImage(null);
    setImageLoadFailed(false);
    preloadPromiseRef.current = null;
    if (!selectedImage) return;

    let cancelled = false;
    const promise = fetchWhatsAppImageFile(selectedImage.imagePath, selectedImage.imageFilename);
    preloadPromiseRef.current = { imagePath: selectedImage.imagePath, promise };
    promise.then((prepared) => {
      if (cancelled) return;
      if (prepared) {
        setPreparedImage({ ...prepared, imagePath: selectedImage.imagePath });
      } else {
        // A arte não carregou: o envio segue só com a mensagem (fallback
        // só-texto), e o feedback do envio avisa que foi sem a arte.
        setImageLoadFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedImagePath]);

  const handleMessageChange = (value: string) => {
    if (selection === 'custom') {
      setCustomText(value);
    } else {
      setDrafts((prev) => ({ ...prev, [selection]: value }));
    }
  };

  async function handleSend() {
    if (disabled) return;
    // A mensagem ENVIADA é interpolada na hora do envio: o rascunho editado
    // dos avisos fixos pode conter variáveis digitadas à mão ({empresa},
    // {data de entrega} etc.) e elas nunca vão literais para o cliente. O
    // texto na caixa de edição continua como a operadora digitou.
    const messageToSend = resolveOrderNoticeSendMessage(currentMessage, order, businessName);
    // Com arte selecionada, o texto é OPCIONAL (dá pra mandar só a
    // imagem); o envio só é bloqueado sem texto E sem imagem.
    const error = getOrderNoticeSendError({
      phone: order.customerPhone,
      message: messageToSend,
      hasImage: !!selectedImage,
    });
    if (error) {
      toast.error(error);
      return;
    }

    setSending(true);
    try {
      // Usa a arte PRÉ-CARREGADA na seleção do aviso (sem fetch dentro do
      // clique, para não perder a ativação transitória do usuário). Se a
      // pré-carga ainda estiver em andamento, aguarda a mesma promessa já
      // em voo; se ela falhou, o envio segue só com a mensagem.
      let file: File | null = null;
      let blob: Blob | null = null;
      let failedToLoadImage = imageLoadFailed;
      if (selectedImage) {
        if (preparedImage && preparedImage.imagePath === selectedImage.imagePath) {
          file = preparedImage.file;
          blob = preparedImage.blob;
          failedToLoadImage = false;
        } else if (preloadPromiseRef.current && preloadPromiseRef.current.imagePath === selectedImage.imagePath) {
          const prepared = await preloadPromiseRef.current.promise;
          if (prepared) {
            file = prepared.file;
            blob = prepared.blob;
            failedToLoadImage = false;
          } else {
            failedToLoadImage = true;
          }
        } else {
          failedToLoadImage = true;
        }
      }

      // Texto vazio + arte que não carregou = nada para enviar: o fallback
      // só-texto exige texto. Erro claro em vez de abrir um WhatsApp vazio.
      if (!messageToSend.trim() && !file) {
        toast.error(
          'A arte do aviso não pôde ser carregada e a mensagem está vazia: nada foi enviado. Verifique a conexão ou escreva uma mensagem.',
        );
        return;
      }

      const result = await shareFileOrWhatsApp({
        phone: order.customerPhone,
        message: messageToSend,
        file,
        title: `Aviso do pedido ${order.orderNumber || ''}`.trim(),
        downloadFile: () => {
          if (blob && selectedImage) downloadBlobFile(blob, selectedImage.imageFilename);
        },
      });

      // Feedback honesto: sucesso só quando o compartilhamento/abertura
      // realmente aconteceu; janela bloqueada vira erro com orientação.
      const feedback = resolveShareFeedback(result, { imageLoadFailed: failedToLoadImage });
      if (feedback) {
        if (feedback.tone === 'success') toast.success(feedback.message);
        else toast.error(feedback.message);
      }
    } catch {
      toast.error('Não foi possível concluir o envio do aviso. Tente novamente.');
    } finally {
      setSending(false);
    }
  }

  // Aviso inline de telefone: ausente OU presente mas inválido.
  const phoneWarning = getOrderNoticePhoneWarning(order.customerPhone);

  return (
    <section aria-label="Avisos de WhatsApp do pedido" className="rounded-2xl border border-glass-border bg-card/70 backdrop-blur-md shadow-sm p-4 space-y-4">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <MessageCircle className="size-4 text-emerald-600" />
          Avisos de WhatsApp
        </h3>
        <p className="text-xs text-muted-foreground">
          Envie um aviso com a arte oficial para {order.customerName || 'o cliente'}. O texto pode ser ajustado antes de enviar.
        </p>
        {disabled && (
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            Pedido arquivado: desarquive pelo menu Mais ações para enviar avisos.
          </p>
        )}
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
              disabled={disabled}
              onClick={() => setSelection(kind)}
              className={`rounded-xl border p-2 text-left transition-all disabled:opacity-60 ${
                active
                  ? 'border-primary bg-primary/10 ring-1 ring-primary/30'
                  : 'border-glass-border bg-card/60 hover:bg-card'
              }`}
            >
              {definition ? (
                <img
                  src={definition.imagePath}
                  alt={`Arte do aviso ${definition.label}`}
                  className="mb-2 h-[120px] w-full rounded-lg object-cover"
                  loading="lazy"
                />
              ) : (
                <span className="mb-2 flex h-[120px] w-full items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <PenLine className="size-6" />
                </span>
              )}
              <span className="block text-xs font-bold text-foreground">{SELECTION_LABELS[kind]}</span>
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
                disabled={disabled}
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
          disabled={disabled}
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
          Variáveis disponíveis: {'{nome}'}, {'{produto}'}, {'{valor}'} e {'{data de entrega}'}.{' '}
          {selectedImage && 'Com a arte selecionada, o texto é opcional: apague tudo para enviar só a imagem. '}
          Os textos padrão dos avisos fixos podem ser editados em Configurações &gt; Template de Mensagens do WhatsApp.
        </p>
      </div>

      {phoneWarning && (
        <p className="text-xs text-destructive">{phoneWarning}</p>
      )}

      <Button
        type="button"
        onClick={handleSend}
        disabled={sending || disabled}
        className="min-h-12 w-full bg-emerald-600 text-white hover:bg-emerald-700 sm:w-auto"
      >
        {sending ? <Loader2 className="size-4 mr-2 animate-spin" /> : <MessageCircle className="size-4 mr-2" />}
        Enviar aviso no WhatsApp
      </Button>
    </section>
  );
}
