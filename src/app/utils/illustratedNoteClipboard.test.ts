import { describe, expect, it, vi } from 'vitest';
import {
  ClipboardItemLike,
  copyIllustratedNoteToClipboard,
} from './illustratedNoteClipboard';

class FakeClipboardItem implements ClipboardItemLike {
  readonly types: readonly string[];
  constructor(readonly items: Record<string, Blob>) {
    this.types = Object.keys(items);
  }
}

const pngBlob = new Blob(['png'], { type: 'image/png' });

describe('copyIllustratedNoteToClipboard', () => {
  it('copia imagem e texto juntos no mesmo ClipboardItem', async () => {
    const write = vi.fn(async (_items: ClipboardItemLike[]) => undefined);

    const result = await copyIllustratedNoteToClipboard(pngBlob, 'Olá! Segue a notinha.', {
      clipboard: { write },
      clipboardItemCtor: FakeClipboardItem,
    });

    expect(result).toBe('image-and-text');
    expect(write).toHaveBeenCalledTimes(1);
    const [item] = write.mock.calls[0][0] as FakeClipboardItem[];
    expect(item.types).toEqual(expect.arrayContaining(['image/png', 'text/plain']));
    expect(item.items['image/png']).toBe(pngBlob);
    await expect(item.items['text/plain'].text()).resolves.toBe('Olá! Segue a notinha.');
  });

  it('cai para só imagem quando o navegador recusa o item multi-tipo', async () => {
    const write = vi.fn()
      .mockRejectedValueOnce(new Error('multi-type not supported'))
      .mockResolvedValueOnce(undefined);

    const result = await copyIllustratedNoteToClipboard(pngBlob, 'mensagem', {
      clipboard: { write },
      clipboardItemCtor: FakeClipboardItem,
    });

    expect(result).toBe('image-only');
    expect(write).toHaveBeenCalledTimes(2);
    const [item] = write.mock.calls[1][0] as FakeClipboardItem[];
    expect(item.types).toEqual(['image/png']);
  });

  it('retorna failed quando nenhuma cópia funciona ou a API não existe', async () => {
    const write = vi.fn(async () => {
      throw new Error('denied');
    });

    await expect(copyIllustratedNoteToClipboard(pngBlob, 'mensagem', {
      clipboard: { write },
      clipboardItemCtor: FakeClipboardItem,
    })).resolves.toBe('failed');

    await expect(copyIllustratedNoteToClipboard(pngBlob, 'mensagem', {
      clipboard: null,
      clipboardItemCtor: FakeClipboardItem,
    })).resolves.toBe('failed');

    await expect(copyIllustratedNoteToClipboard(pngBlob, 'mensagem', {
      clipboard: { write },
      clipboardItemCtor: null,
    })).resolves.toBe('failed');
  });
});
