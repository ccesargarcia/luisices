import React, { useEffect, useState } from 'react';
import {
  buildIllustratedNoteWhatsAppMessage,
  downloadIllustratedQuotePDF,
  downloadIllustratedQuotePNG,
  GeneratedIllustratedNote,
  generateIllustratedQuoteNote,
  IllustratedNoteQuote,
} from '../../utils/quoteIllustratedNote';
import { copyIllustratedNoteToClipboard } from '../../utils/illustratedNoteClipboard';
import { normalizePhoneForWhatsApp, openWhatsApp, openWhatsAppChat } from '../../utils/whatsapp';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { Alert, AlertDescription } from '../ui/alert';
import { Download, FileImage, FileText, Loader2, MessageCircle, Sparkles } from 'lucide-react';
import { toast } from 'sonner';

interface QuoteIllustratedNoteDialogProps {
  quote: IllustratedNoteQuote | null;
  customerPhone?: string;
  businessName?: string;
  whatsappGreeting?: string;
  whatsappSignature?: string;
  pixKey?: string;
  customWhatsAppMessage?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function QuoteIllustratedNoteDialog({
  quote,
  customerPhone,
  businessName,
  pixKey,
  customWhatsAppMessage,
  open,
  onOpenChange,
}: QuoteIllustratedNoteDialogProps) {
  const [note, setNote] = useState<GeneratedIllustratedNote | null>(null);
  const [loading, setLoading] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [sendingWhatsApp, setSendingWhatsApp] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !quote) {
      setNote(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setNote(null);
    setError(null);

    generateIllustratedQuoteNote(quote, businessName)
      .then((generated) => {
        if (!cancelled) {
          setNote(generated);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Não foi possível gerar a nota ilustrada.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, quote, businessName]);

  if (!quote) return null;

  const resolvedPhone = (customerPhone || quote.customerPhone || '').trim();
  const normalizedWhatsAppPhone = resolvedPhone ? normalizePhoneForWhatsApp(resolvedPhone) : '';

  function handleDownloadPng() {
    if (!note) return;
    downloadIllustratedQuotePNG(note);
    toast.success('Nota ilustrada em PNG baixada!');
  }

  async function handleDownloadPdf() {
    if (!note) return;
    setExportingPdf(true);
    try {
      await downloadIllustratedQuotePDF(note);
      toast.success('Nota ilustrada em PDF baixada!');
    } catch {
      toast.error('Erro ao gerar o PDF da nota ilustrada.');
    } finally {
      setExportingPdf(false);
    }
  }

  async function handleDownloadBoth() {
    if (!note) return;
    setExportingPdf(true);
    try {
      downloadIllustratedQuotePNG(note);
      await downloadIllustratedQuotePDF(note);
      toast.success('PNG e PDF da nota ilustrada baixados!');
    } catch {
      toast.error('Erro ao baixar os arquivos da nota ilustrada.');
    } finally {
      setExportingPdf(false);
    }
  }

  async function handleSendWhatsApp() {
    if (!note || !quote) return;
    if (!normalizedWhatsAppPhone) {
      toast.error('Cadastre um telefone válido para o cliente enviar pelo WhatsApp.');
      return;
    }

    setSendingWhatsApp(true);
    try {
      const message = customWhatsAppMessage?.trim()
        ? customWhatsAppMessage
        : buildIllustratedNoteWhatsAppMessage(quote, { pixKey, businessName });
      const pngFile = new File([note.pngBlob], `${note.filenameBase}.png`, { type: 'image/png' });

      if (typeof navigator !== 'undefined' && navigator.canShare?.({ files: [pngFile] })) {
        try {
          await navigator.share({
            files: [pngFile],
            title: `Nota de Orçamento ${quote.quoteNumber}`,
            text: message,
          });
          return;
        } catch (shareErr) {
          if (shareErr instanceof Error && shareErr.name === 'AbortError') {
            return;
          }
          // Se o compartilhamento nativo falhar, segue para o fallback desktop/WhatsApp Web
        }
      }

      // WhatsApp Web manual em mensagem única: copia a nota (imagem) e a
      // mensagem (texto) juntas e abre a conversa SEM texto pré-preenchido.
      // Ctrl+V na conversa cola a nota; Ctrl+V de novo na legenda cola a
      // mensagem — uma mensagem só de imagem com legenda, sem download.
      const copyResult = await copyIllustratedNoteToClipboard(note.pngBlob, message);

      if (copyResult === 'image-and-text') {
        openWhatsAppChat(resolvedPhone);
        toast.success(
          'WhatsApp aberto! Cole a nota com Ctrl+V e, no campo de legenda, cole de novo com Ctrl+V para a mensagem ir junto.',
          { duration: 12000 }
        );
        return;
      }

      if (copyResult === 'image-only') {
        openWhatsAppChat(resolvedPhone);
        toast.warning(
          'WhatsApp aberto com a nota copiada (Ctrl+V para colar). Este navegador não copiou a mensagem junto; escreva a legenda na prévia da imagem antes de enviar.',
          { duration: 12000 }
        );
        return;
      }

      // Fallback honesto: sem cópia, baixa o PNG e abre com o texto
      // pré-preenchido — nesse caso nota e mensagem vão separadas.
      downloadIllustratedQuotePNG(note);
      openWhatsApp(resolvedPhone, message);
      toast.warning(
        'Não foi possível copiar a nota. PNG baixado e WhatsApp aberto com a mensagem: anexe o arquivo baixado na conversa.',
        { duration: 12000 }
      );
    } finally {
      setSendingWhatsApp(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-5 text-primary" />
            Nota de Orçamento Ilustrada
          </DialogTitle>
          <DialogDescription>
            Prévia dinâmica do orçamento {quote.quoteNumber} para {quote.customerName}. Baixe em PNG (ideal para WhatsApp) ou PDF.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted-foreground">
              <Loader2 className="size-8 animate-spin text-primary" />
              <span className="text-sm">Desenhando nota ilustrada...</span>
            </div>
          ) : note ? (
            <div className="max-h-[62vh] overflow-y-auto rounded-xl border border-border bg-muted/30 p-3 flex justify-center">
              <img
                src={note.dataUrl}
                alt={`Nota de Orçamento Ilustrada ${quote.quoteNumber}`}
                className="w-full max-w-[540px] h-auto rounded-lg shadow-sm border border-border/50"
              />
            </div>
          ) : null}

          {note && normalizedWhatsAppPhone ? (
            <p className="text-xs text-muted-foreground">
              No WhatsApp Web, o botão WhatsApp copia a nota e a mensagem juntas e abre a conversa:
              cole a nota com Ctrl+V e, no campo de legenda, cole de novo com Ctrl+V para enviar
              tudo em uma mensagem só.
            </p>
          ) : null}
        </DialogBody>

        <DialogFooter className="flex flex-wrap gap-2 sm:justify-between">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Fechar
          </Button>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={handleDownloadPng}
              disabled={!note || loading || exportingPdf || sendingWhatsApp}
            >
              <FileImage className="size-4 mr-2" />
              Baixar PNG
            </Button>
            <Button
              variant="outline"
              onClick={handleDownloadPdf}
              disabled={!note || loading || exportingPdf || sendingWhatsApp}
            >
              {exportingPdf ? (
                <Loader2 className="size-4 mr-2 animate-spin" />
              ) : (
                <FileText className="size-4 mr-2" />
              )}
              Baixar PDF
            </Button>
            <Button
              onClick={handleDownloadBoth}
              disabled={!note || loading || exportingPdf || sendingWhatsApp}
            >
              {exportingPdf ? (
                <Loader2 className="size-4 mr-2 animate-spin" />
              ) : (
                <Download className="size-4 mr-2" />
              )}
              Baixar PNG + PDF
            </Button>
            <Button
              type="button"
              onClick={handleSendWhatsApp}
              disabled={!note || loading || exportingPdf || sendingWhatsApp || !normalizedWhatsAppPhone}
              title={
                normalizedWhatsAppPhone
                  ? `Enviar nota para ${resolvedPhone} pelo WhatsApp`
                  : 'Cadastre um telefone válido para o cliente para enviar pelo WhatsApp'
              }
              className="bg-green-600 hover:bg-green-700 text-white"
            >
              {sendingWhatsApp ? (
                <Loader2 className="size-4 mr-2 animate-spin" />
              ) : (
                <MessageCircle className="size-4 mr-2" />
              )}
              WhatsApp
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
