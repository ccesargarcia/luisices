import { openWhatsApp, openWhatsAppChat } from './whatsapp';
import { interpolateOrderNoticeTemplate } from './whatsappNotices';
import { Order } from '../types';

export type ShareFileOrWhatsAppResult =
  | { status: 'shared' }
  | { status: 'cancelled' }
  | { status: 'fallback'; copiedToClipboard: boolean; windowOpened: boolean }
  | { status: 'text-opened'; windowOpened: boolean };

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
 *
 * O TEXTO É OPCIONAL quando há arquivo: com a mensagem vazia (ou só
 * espaços), o compartilhamento nativo vai SÓ com o arquivo (sem o campo
 * `text`) e o fallback abre a conversa SEM o parâmetro de texto — a
 * operadora pode mandar só a arte do aviso.
 */
export async function shareFileOrWhatsApp(
  options: ShareFileOrWhatsAppOptions,
): Promise<ShareFileOrWhatsAppResult> {
  const { phone, message, file, title, downloadFile } = options;
  const hasText = message.trim().length > 0;

  if (file && typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] })) {
    try {
      const shareData: ShareData = { files: [file], title };
      if (hasText) shareData.text = message;
      await navigator.share(shareData);
      return { status: 'shared' };
    } catch (shareErr) {
      if (shareErr instanceof Error && shareErr.name === 'AbortError') {
        return { status: 'cancelled' };
      }
      // Se o compartilhamento nativo falhar, segue para o fallback desktop/WhatsApp Web
    }
  }

  if (!file) {
    const openedWindow = hasText ? openWhatsApp(phone, message) : openWhatsAppChat(phone);
    return { status: 'text-opened', windowOpened: openedWindow != null };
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

  const openedWindow = hasText ? openWhatsApp(phone, message) : openWhatsAppChat(phone);
  return { status: 'fallback', copiedToClipboard, windowOpened: openedWindow != null };
}

/** Imagem de aviso já baixada e pronta para compartilhar/baixar. */
export interface PreparedWhatsAppImage {
  blob: Blob;
  file: File;
}

/**
 * Baixa a arte de um aviso e a deixa PRONTA (blob + File) para o envio.
 *
 * O download acontece FORA do clique de enviar (a seção pré-carrega a arte
 * ao selecionar o aviso): em conexão lenta, buscar a imagem dentro do
 * clique pode estourar a ativação transitória do usuário — aí o
 * `navigator.share` rejeita com NotAllowedError e o `window.open` do
 * fallback é bloqueado como pop-up. Retorna null em qualquer falha; quem
 * chama mantém o fallback só-texto do aviso.
 */
export async function fetchWhatsAppImageFile(
  imagePath: string,
  imageFilename: string,
): Promise<PreparedWhatsAppImage | null> {
  try {
    const response = await fetch(imagePath);
    if (!response.ok) return null;
    const blob = await response.blob();
    const file = new File([blob], imageFilename, { type: blob.type || 'image/jpeg' });
    return { blob, file };
  } catch {
    return null;
  }
}

/**
 * Mensagem EFETIVAMENTE enviada de um aviso: interpola as variáveis
 * ({nome}, {produto}, {valor}, {data de entrega}, {empresa}) sobre o texto
 * editável no momento do envio.
 *
 * O texto na caixa de edição continua exatamente como a operadora digitou;
 * só a mensagem enviada é interpolada. Isso cobre o rascunho editado dos
 * avisos fixos (que pode conter variáveis digitadas à mão) e é idempotente
 * para os textos que já nascem interpolados (aviso personalizado e aviso
 * fixo sem edição), porque variáveis conhecidas já substituídas não
 * reaparecem e variáveis desconhecidas são preservadas.
 */
export function resolveOrderNoticeSendMessage(
  editableMessage: string,
  order: Pick<Order, 'customerName' | 'productName' | 'items' | 'price' | 'deliveryDate'>,
  businessName?: string,
): string {
  return interpolateOrderNoticeTemplate(editableMessage, order, businessName);
}

export interface ShareFeedback {
  tone: 'success' | 'error';
  message: string;
}

/**
 * Feedback HONESTO do envio de um aviso, a partir do resultado real do
 * compartilhamento/abertura:
 * - compartilhamento nativo concluído ou cancelado pela operadora → sem
 *   toast (a própria folha de compartilhamento é o feedback);
 * - WhatsApp aberto de fato → sucesso;
 * - janela bloqueada pelo navegador (pop-up) → erro com orientação, NUNCA
 *   sucesso: nada foi aberto, e fingir o contrário deixaria a operadora
 *   achando que o cliente recebeu o aviso.
 */
export function resolveShareFeedback(
  result: ShareFileOrWhatsAppResult,
  options?: { imageLoadFailed?: boolean },
): ShareFeedback | null {
  if (result.status === 'shared' || result.status === 'cancelled') return null;

  if (result.status === 'text-opened') {
    if (!result.windowOpened) {
      return {
        tone: 'error',
        message:
          'O navegador bloqueou a abertura do WhatsApp. Libere os pop-ups deste site e toque em enviar novamente.',
      };
    }
    return {
      tone: 'success',
      message: options?.imageLoadFailed
        ? 'WhatsApp aberto só com a mensagem: a arte do aviso não pôde ser carregada.'
        : 'WhatsApp aberto com a mensagem do aviso!',
    };
  }

  // fallback desktop (imagem baixada/copiada + abertura do WhatsApp)
  if (!result.windowOpened) {
    return {
      tone: 'error',
      message: result.copiedToClipboard
        ? 'O navegador bloqueou a abertura do WhatsApp. A imagem foi copiada e baixada: abra o WhatsApp e cole na conversa do cliente.'
        : 'O navegador bloqueou a abertura do WhatsApp. A imagem foi baixada: abra o WhatsApp e anexe o arquivo na conversa do cliente.',
    };
  }
  return {
    tone: 'success',
    message: result.copiedToClipboard
      ? 'WhatsApp aberto! Imagem copiada e baixada para colar na conversa.'
      : 'WhatsApp aberto! Imagem baixada para anexar na conversa.',
  };
}
