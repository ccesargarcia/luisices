import { openWhatsApp } from './whatsapp';

export type ShareFileOrWhatsAppResult =
  | { status: 'shared' }
  | { status: 'cancelled' }
  | { status: 'fallback'; copiedToClipboard: boolean }
  | { status: 'text-opened' };

export interface ShareFileOrWhatsAppOptions {
  /** Telefone bruto do cliente (será normalizado por openWhatsApp no fallback). */
  phone: string;
  /** Texto que acompanha o arquivo ou a mensagem de texto. */
  message: string;
  /** Arquivo a compartilhar (imagem). Quando ausente, envia somente texto. */
  file?: File | null;
  /** Título usado pelo compartilhamento nativo. */
  title?: string;
  /** Baixa o arquivo no fallback desktop (ex.: PNG gerado em memória). */
  downloadFile?: () => void;
}

/** Dispara o download de um Blob como arquivo no navegador. */
export function downloadBlobFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Mecanismo de envio usado pelos avisos de WhatsApp do pedido.
 * (A Nota Ilustrada NÃO usa este helper: ela mantém o mecanismo de
 * compartilhamento próprio dela, sem relação com este arquivo.)
 * 1. Se houver arquivo e `navigator.canShare({ files })`, usa o
 *    compartilhamento nativo com arquivo + texto.
 * 2. Fallback desktop: baixa o arquivo, tenta copiar a imagem para a área de
 *    transferência e abre o WhatsApp com o texto pré-preenchido.
 * 3. Sem arquivo: abre o WhatsApp somente com o texto.
 */
export async function shareFileOrWhatsApp(
  options: ShareFileOrWhatsAppOptions,
): Promise<ShareFileOrWhatsAppResult> {
  const { phone, message, file, title, downloadFile } = options;

  if (file && typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, text: message });
      return { status: 'shared' };
    } catch (shareErr) {
      if (shareErr instanceof Error && shareErr.name === 'AbortError') {
        return { status: 'cancelled' };
      }
      // Se o compartilhamento nativo falhar, segue para o fallback desktop/WhatsApp Web
    }
  }

  if (!file) {
    openWhatsApp(phone, message);
    return { status: 'text-opened' };
  }

  downloadFile?.();

  let copiedToClipboard = false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({ [file.type]: file })]);
      copiedToClipboard = true;
    } catch {
      // Segue com o arquivo já baixado caso a área de transferência não aceite a imagem
    }
  }

  openWhatsApp(phone, message);
  return { status: 'fallback', copiedToClipboard };
}
