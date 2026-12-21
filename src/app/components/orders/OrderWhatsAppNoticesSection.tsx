import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Order } from '../../types';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Badge } from '../ui/badge';
import { Checkbox } from '../ui/checkbox';
import { Skeleton } from '../ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { ImageOff, Loader2, MessageCircle, PenLine, Upload, X, ZoomIn } from 'lucide-react';
import { toast } from 'sonner';
import {
  ORDER_NOTICE_DEFINITIONS,
  ORDER_NOTICE_KINDS,
  OrderNoticeImageChoice,
  OrderNoticeKind,
  OrderNoticeSelection,
  OrderNoticeUploadedImage,
  getOrderNoticeEffectiveMessage,
  getOrderNoticePhoneWarning,
  getOrderNoticeSendError,
  interpolateOrderNoticeTemplate,
  resolveEffectiveOrderNoticeImage,
  resolveOrderNoticeSendMode,
  resolveOrderNoticeTemplate,
  suggestOrderNoticeSelection,
} from '../../utils/whatsappNotices';
import { firebaseStorageService } from '../../../services/firebaseStorageService';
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

const SELECTION_OPTIONS: OrderNoticeSelection[] = [
  'order-ready',
  'pickup-reminder',
  'payment-received',
  'custom',
];

export function OrderWhatsAppNoticesSection({ order, businessName, templates, disabled = false }: OrderWhatsAppNoticesSectionProps) {
  const [selection, setSelection] = useState<OrderNoticeSelection>('order-ready');
  const [suggestedSelection, setSuggestedSelection] = useState<OrderNoticeKind | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<OrderNoticeKind, string>>>({});
  const [customText, setCustomText] = useState('');
  const [customImageChoice, setCustomImageChoice] = useState<OrderNoticeImageChoice>('none');
  // Imagem personalizada ENVIADA pela operadora (upload otimizado e
  // deduplicado por hash no bucket). Enquanto ela existe, é a arte do
  // Personalizado — escolher uma arte oficial no seletor a substitui
  // (limpa este estado) e enviar outra imagem substitui a anterior.
  const [customUploadedImage, setCustomUploadedImage] = useState<OrderNoticeUploadedImage | null>(null);
  const [customImageUploading, setCustomImageUploading] = useState(false);
  const [customImageError, setCustomImageError] = useState<string | null>(null);
  const customImageInputRef = useRef<HTMLInputElement | null>(null);
  // Pedido dono do upload em voo: se a operadora trocar de pedido com o
  // upload em andamento, o resultado tardio não pode cair no pedido novo.
  const customUploadOrderIdRef = useRef<string | null>(null);
  // Geração da escolha de imagem: trocar a arte no seletor (oficial ou
  // "Sem imagem") com um upload em voo incrementa a geração e invalida o
  // resultado pendente — ao concluir, ele NÃO sobrescreve a escolha mais
  // nova da operadora. Mesmo espírito da guarda de troca de pedido acima.
  const customUploadGenerationRef = useRef(0);
  // Modo de envio: o checkbox "Enviar com o texto" nasce DESMARCADO sempre
  // (padrão = enviar só a arte) e renasce a cada pedido exibido, no mesmo
  // efeito que reseta seleção e rascunhos. Trocar de aviso dentro do mesmo
  // pedido NÃO reseta a escolha.
  const [sendWithTextChoice, setSendWithTextChoice] = useState(false);
  const [sending, setSending] = useState(false);
  // Prévia ampliada da arte (lightbox): a miniatura do slot é cortada
  // (object-cover em altura fixa); clicar nela abre a imagem INTEIRA
  // (object-contain) num diálogo sobre o modal do pedido.
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);

  // Ao trocar de pedido, pré-marca o aviso sugerido pelo status do pedido
  // (suggestOrderNoticeSelection) com textos recém-interpolados. A
  // sugestão é calculada UMA vez por pedido exibido (efeito chaveado por
  // order.id): a operadora pode trocar livremente depois, sem a sugestão
  // se impor de novo a cada render. Sem regra aplicável, mantém a seleção
  // inicial de sempre ('order-ready').
  useEffect(() => {
    const suggestion = suggestOrderNoticeSelection(order);
    setSuggestedSelection(suggestion);
    setSelection(suggestion ?? 'order-ready');
    setSendWithTextChoice(false);
    setDrafts({});
    setCustomText('');
    setCustomImageChoice('none');
    setCustomUploadedImage(null);
    setCustomImageError(null);
    setCustomImageUploading(false);
    setImagePreviewOpen(false);
    customUploadOrderIdRef.current = null;
    customUploadGenerationRef.current += 1;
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

  // Arte vigente por FONTE ÚNICA: no Personalizado, a imagem personalizada
  // enviada (quando há) é a arte; senão, a arte oficial da seleção. Com a
  // imagem enviada, ela conta como arte para TODOS os efeitos da seção —
  // pré-carga, prévia e os modos de envio destravados (hasImage).
  const selectedImage = resolveEffectiveOrderNoticeImage(selection, customImageChoice, customUploadedImage);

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

  // Modo de envio resolvido (escolha da operadora + travas): personalizado
  // sem imagem ou arte que não carregou FORÇAM o envio com texto — ver
  // resolveOrderNoticeSendMode. A microcópia sob o checkbox e o selo ao
  // lado de "Mensagem do aviso" saem daqui, sempre coerentes com o que
  // será enviado de fato.
  const sendMode = resolveOrderNoticeSendMode({
    hasImage: !!selectedImage,
    imageLoadFailed,
    sendWithTextChoice,
  });

  // A microcópia da sugestão aparece só enquanto a seleção atual ainda é
  // a sugerida pelo status; na primeira troca manual, some.
  const isSuggestionActive = suggestedSelection !== null && selection === suggestedSelection;

  // Valor do menu da arte: nos avisos fixos, ele exibe (desabilitado) a
  // própria arte oficial; no Personalizado, reflete a escolha da operadora.
  const imageSelectValue: OrderNoticeImageChoice = selection === 'custom' ? customImageChoice : selection;

  const handleMessageChange = (value: string) => {
    if (selection === 'custom') {
      setCustomText(value);
    } else {
      setDrafts((prev) => ({ ...prev, [selection]: value }));
    }
  };

  // Escolher uma arte oficial no seletor SUBSTITUI a imagem personalizada
  // enviada (fonte única da arte): a personalizada é descartada da seção.
  // A troca também invalida um upload ainda em voo (a geração avança e o
  // botão destrava na hora): o resultado tardio é descartado em vez de
  // sobrescrever esta escolha mais nova.
  const handleCustomImageChoiceChange = (value: string) => {
    customUploadGenerationRef.current += 1;
    setCustomImageUploading(false);
    setCustomImageChoice(value as OrderNoticeImageChoice);
    setCustomUploadedImage(null);
    setCustomImageError(null);
  };

  // Upload da imagem personalizada: validação de assinatura, otimização
  // WebP e deduplicação por hash acontecem no FirebaseStorageService.
  // Qualquer falha (formato, compressão, rede) vira mensagem na seção e
  // não toca no restante do estado.
  async function handleCustomImageUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Limpa o input para permitir reenviar o mesmo arquivo depois.
    event.target.value = '';
    if (!file || disabled) return;

    const uploadOrderId = order.id;
    const uploadGeneration = ++customUploadGenerationRef.current;
    customUploadOrderIdRef.current = uploadOrderId;
    setCustomImageError(null);
    setCustomImageUploading(true);
    // O resultado só vale se NADA mudou desde o início do upload: nem o
    // pedido exibido, nem a escolha de imagem no seletor.
    const isCurrentUpload = () =>
      customUploadOrderIdRef.current === uploadOrderId
      && customUploadGenerationRef.current === uploadGeneration;
    try {
      const result = await firebaseStorageService.uploadNoticeCustomImage(file, order.userId);
      if (!isCurrentUpload()) return;
      // Ao ativar a imagem enviada, a escolha oficial volta para "Sem
      // imagem": se a operadora remover a personalizada depois, a seção
      // volta ao estado sem imagem — a arte oficial antiga NÃO ressurge.
      setCustomImageChoice('none');
      setCustomUploadedImage({ url: result.url, hash: result.hash });
      if (result.deduplicated) {
        toast.success('Essa imagem já estava salva e foi reaproveitada, sem duplicar.');
      }
    } catch (error) {
      if (!isCurrentUpload()) return;
      setCustomImageError(
        error instanceof Error && error.message
          ? error.message
          : 'Não foi possível enviar a imagem. Tente novamente.',
      );
    } finally {
      if (isCurrentUpload()) {
        setCustomImageUploading(false);
      }
    }
  }

  async function handleSend() {
    if (disabled) return;
    // A mensagem ENVIADA é interpolada na hora do envio: o rascunho editado
    // dos avisos fixos pode conter variáveis digitadas à mão ({empresa},
    // {data de entrega} etc.) e elas nunca vão literais para o cliente. O
    // texto na caixa de edição continua como a operadora digitou.
    const interpolatedMessage = resolveOrderNoticeSendMessage(currentMessage, order, businessName);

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

      // Modo de envio EFETIVO resolvido só DEPOIS do resultado da
      // pré-carga: se a arte falhou — inclusive uma falha que só se
      // revelou durante a espera acima, com o clique feito no modo padrão
      // (só a arte) — o modo é travado em "com texto" e quem sai é a
      // mensagem do rascunho, nunca o erro de "mensagem vazia" com texto
      // na caixa. Com o checkbox desmarcado e a arte ok, a mensagem
      // efetiva é VAZIA e o aviso sai só com a arte — o texto continua
      // guardado na caixa, sem apagar.
      const effectiveSendMode = resolveOrderNoticeSendMode({
        hasImage: !!selectedImage,
        imageLoadFailed: failedToLoadImage,
        sendWithTextChoice,
      });
      const messageToSend = getOrderNoticeEffectiveMessage(interpolatedMessage, effectiveSendMode.sendWithText);

      // Validação com a mensagem e o modo EFETIVOS: o envio só é
      // bloqueado sem texto E sem imagem (a arte carregada conta como
      // conteúdo). Texto vazio + arte que não carregou = nada para
      // enviar: erro claro em vez de abrir um WhatsApp vazio.
      const error = getOrderNoticeSendError({
        phone: order.customerPhone,
        message: messageToSend,
        hasImage: !!file,
      });
      if (error) {
        toast.error(error);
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
    <section aria-label="Avisos de WhatsApp do pedido" className="rounded-2xl border border-glass-border bg-card/70 shadow-sm p-4 space-y-4">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <MessageCircle className="size-4 text-emerald-600" />
          Avisos de WhatsApp
        </h3>
        <p className="text-xs text-muted-foreground">
          Envie um aviso com uma arte para {order.customerName || 'o cliente'}. O texto pode ser ajustado antes de enviar.
        </p>
        {disabled && (
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            Pedido arquivado: desarquive pelo menu Mais ações para enviar avisos.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="order-notice-kind" className="text-sm font-medium">Tipo de aviso</Label>
        <Select
          value={selection}
          onValueChange={(value) => setSelection(value as OrderNoticeSelection)}
          disabled={disabled}
        >
          <SelectTrigger id="order-notice-kind" className="min-h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SELECTION_OPTIONS.map((kind) => (
              <SelectItem key={kind} value={kind} className="min-h-11">
                {SELECTION_LABELS[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* Havendo sugestão para o pedido, o parágrafo fica SEMPRE
            montado: só a visibilidade muda quando a operadora troca a
            seleção, para a seção nunca deslocar (zero layout shift).
            Sem sugestão, nada é renderizado — sem espaço vazio. */}
        {suggestedSelection !== null && (
          <p
            className={`text-xs text-muted-foreground ${isSuggestionActive ? '' : 'invisible'}`}
            aria-hidden={!isSuggestionActive}
          >
            Sugerido pelo status do pedido
          </p>
        )}
      </div>

      {/* Slot da arte em altura FIXA: a prévia nunca empurra o restante da
          seção ao trocar de aviso — só o conteúdo do slot muda. A miniatura
          é cortada (object-cover); clicar nela abre a prévia COMPLETA num
          diálogo sobre o modal (pedido do Caio, 2026-12-21: "clicar e ter
          uma prévia para ver a imagem completa"). O clique é um botão de
          verdade que ocupa o slot inteiro (alvo de toque de sobra) e o
          gesto de deslize entre seções não o sequestra: sem arraste, não
          há engate nem supressão de clique no hook do pager. */}
      <div className="h-40 w-full overflow-hidden rounded-xl border border-glass-border">
        {!selectedImage ? (
          <div className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground">
            <PenLine className="size-6" />
          </div>
        ) : imageLoadFailed ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-muted px-3 text-center text-muted-foreground">
            <ImageOff className="size-6" />
            <span className="text-xs">A arte não carregou</span>
          </div>
        ) : preparedImage && preparedImage.imagePath === selectedImage.imagePath ? (
          <button
            type="button"
            onClick={() => setImagePreviewOpen(true)}
            disabled={disabled}
            aria-label={`Ampliar imagem do aviso ${selectedImage.label}`}
            className="relative block h-full w-full cursor-pointer disabled:cursor-default"
          >
            <img
              src={selectedImage.imagePath}
              alt={`Arte do aviso ${selectedImage.label}`}
              className="h-full w-full object-cover"
            />
            <span
              aria-hidden="true"
              className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm"
            >
              <ZoomIn className="size-3.5" />
              Ampliar
            </span>
          </button>
        ) : (
          <Skeleton className="h-full w-full rounded-none" />
        )}
      </div>

      {/* Prévia completa da arte (lightbox): diálogo do Radix SOBRE o
          modal do pedido — a pilha é a mesma da nota ilustrada, que já
          abre daqui de dentro: Esc, clique no fundo e o botão X fecham
          SÓ esta prévia e devolvem o foco ao botão da miniatura, sem
          fechar o modal nem tocar no estado da seção (seleção, texto e
          modo de envio ficam como estavam). A imagem aparece INTEIRA
          (object-contain, sem corte) sobre fundo escuro. */}
      {selectedImage && (
        <Dialog open={imagePreviewOpen} onOpenChange={setImagePreviewOpen}>
          <DialogContent
            size="3xl"
            noPadding
            aria-describedby={undefined}
            className="overflow-hidden border-glass-border bg-black shadow-2xl [&_[data-slot=dialog-close]]:bg-black/60 [&_[data-slot=dialog-close]]:text-white [&_[data-slot=dialog-close]]:opacity-100"
          >
            <DialogTitle className="sr-only">
              Arte do aviso {selectedImage.label}
            </DialogTitle>
            <div className="relative flex items-center justify-center">
              <img
                src={selectedImage.imagePath}
                alt={`Arte do aviso ${selectedImage.label}`}
                className="block max-h-[calc(100dvh-2rem)] w-auto max-w-full object-contain sm:max-h-[90dvh]"
              />
              <span
                aria-hidden="true"
                className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-[11px] font-medium whitespace-nowrap text-white backdrop-blur-sm"
              >
                {selectedImage.label}
              </span>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <div className="space-y-2">
        <Label htmlFor="order-notice-image" className="text-sm font-medium">Imagem do aviso personalizado</Label>
        <Select
          value={imageSelectValue}
          onValueChange={handleCustomImageChoiceChange}
          disabled={disabled || selection !== 'custom'}
        >
          <SelectTrigger id="order-notice-image" className="min-h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['none', ...ORDER_NOTICE_KINDS] as OrderNoticeImageChoice[]).map((choice) => (
              <SelectItem key={choice} value={choice} className="min-h-11">
                {choice === 'none' ? 'Sem imagem' : ORDER_NOTICE_DEFINITIONS[choice].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* Envio de imagem própria: só no Personalizado. A imagem enviada
            vira a arte do aviso (substituindo a arte oficial do menu
            acima); ela é otimizada e guardada uma única vez no bucket,
            identificada pelo hash do conteúdo. */}
        {selection === 'custom' && (
          <div className="space-y-1.5">
            <input
              ref={customImageInputRef}
              id="order-notice-custom-image-file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleCustomImageUpload}
              disabled={disabled || customImageUploading}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => customImageInputRef.current?.click()}
                disabled={disabled || customImageUploading}
              >
                {customImageUploading ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <Upload className="size-4 mr-2" />
                )}
                {customUploadedImage ? 'Trocar imagem' : 'Enviar imagem'}
              </Button>
              {customUploadedImage && (
                <>
                  <span className="text-xs font-medium text-foreground">Imagem personalizada ativa</span>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11"
                    onClick={() => setCustomUploadedImage(null)}
                    disabled={disabled || customImageUploading}
                  >
                    <X className="size-4 mr-1" />
                    Remover
                  </Button>
                </>
              )}
            </div>
            {customUploadedImage && (
              <p className="text-xs text-muted-foreground">
                A imagem enviada substitui a arte oficial escolhida acima. Escolher uma arte no menu a descarta.
              </p>
            )}
            {customImageError && (
              <p className="text-xs text-destructive">{customImageError}</p>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Checkbox
            id="order-notice-send-with-text"
            checked={sendMode.sendWithText}
            disabled={disabled || sendMode.lockReason !== null}
            onCheckedChange={(checked) => setSendWithTextChoice(checked === true)}
          />
          <Label htmlFor="order-notice-send-with-text" className="min-h-11 flex-1 cursor-pointer">
            Enviar com o texto
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">{sendMode.hint}</p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="order-notice-message" className="text-sm font-medium">
            Mensagem do aviso
          </Label>
          <Badge variant="outline" className="text-[11px]">{sendMode.badgeLabel}</Badge>
        </div>
        <Textarea
          id="order-notice-message"
          value={selection === 'custom' ? customText : currentMessage}
          onChange={(event) => handleMessageChange(event.target.value)}
          disabled={disabled || !sendMode.sendWithText}
          rows={6}
          placeholder={
            selection === 'custom'
              ? 'Escreva a mensagem do aviso. Você pode usar {nome}, {produto}, {valor} e {data de entrega}.'
              : undefined
          }
          className={`text-sm ${!sendMode.sendWithText ? 'bg-muted/40' : ''}`}
        />
        {selection === 'custom' && sendMode.sendWithText && customText.trim() && (
          <div className="rounded-xl border border-glass-border bg-muted/40 p-3">
            <p className="mb-1 text-[11px] font-medium text-muted-foreground">Pré-visualização com os dados do pedido</p>
            <p className="whitespace-pre-wrap text-sm text-foreground">{currentMessage}</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Variáveis disponíveis: {'{nome}'}, {'{produto}'}, {'{valor}'} e {'{data de entrega}'}.{' '}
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
