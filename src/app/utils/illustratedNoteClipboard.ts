/**
 * Cópia da Nota Ilustrada para o fluxo manual do WhatsApp Web.
 *
 * A área de transferência recebe a imagem PNG e o texto da mensagem no mesmo
 * `ClipboardItem`: no WhatsApp Web, o primeiro Ctrl+V na conversa cola a nota
 * (abrindo a prévia) e o segundo Ctrl+V no campo de legenda cola a mensagem,
 * resultando em uma única mensagem de imagem com legenda.
 */

export type IllustratedNoteCopyResult = 'image-and-text' | 'image-only' | 'failed';

export interface ClipboardItemLike {
  readonly types: readonly string[];
}

export interface ClipboardWriterLike {
  write(items: ClipboardItemLike[]): Promise<void>;
}

export type ClipboardItemConstructorLike = new (
  items: Record<string, Blob>
) => ClipboardItemLike;

export interface IllustratedNoteClipboardDeps {
  clipboard?: ClipboardWriterLike | null;
  clipboardItemCtor?: ClipboardItemConstructorLike | null;
}

function defaultDeps(): Required<IllustratedNoteClipboardDeps> {
  const clipboard = typeof navigator !== 'undefined' && typeof navigator.clipboard?.write === 'function'
    ? (navigator.clipboard as ClipboardWriterLike)
    : null;
  const clipboardItemCtor = typeof ClipboardItem !== 'undefined'
    ? (ClipboardItem as unknown as ClipboardItemConstructorLike)
    : null;
  return { clipboard, clipboardItemCtor };
}

/**
 * Tenta copiar imagem + texto juntos; se o navegador recusar o item
 * multi-tipo, tenta só a imagem; se também falhar, retorna `failed` para o
 * chamador aplicar o fallback honesto (download do PNG).
 */
export async function copyIllustratedNoteToClipboard(
  pngBlob: Blob,
  message: string,
  deps: IllustratedNoteClipboardDeps = {}
): Promise<IllustratedNoteCopyResult> {
  const defaults = defaultDeps();
  const clipboard = deps.clipboard !== undefined ? deps.clipboard : defaults.clipboard;
  const ClipboardItemCtor = deps.clipboardItemCtor !== undefined
    ? deps.clipboardItemCtor
    : defaults.clipboardItemCtor;

  if (!clipboard || !ClipboardItemCtor) return 'failed';

  try {
    await clipboard.write([
      new ClipboardItemCtor({
        'image/png': pngBlob,
        'text/plain': new Blob([message], { type: 'text/plain' }),
      }),
    ]);
    return 'image-and-text';
  } catch {
    // Segue para a tentativa só com a imagem.
  }

  try {
    await clipboard.write([new ClipboardItemCtor({ 'image/png': pngBlob })]);
    return 'image-only';
  } catch {
    return 'failed';
  }
}
