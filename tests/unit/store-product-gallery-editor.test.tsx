// @vitest-environment jsdom
import React, { useState, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('../../src/app/components/ui/button', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
}));

import { StoreProductGalleryEditor, type StoreProductGalleryDraftImage } from '../../src/app/components/store/StoreProductGalleryEditor';
import { toast } from 'sonner';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

function GalleryHarness() {
  const [images, setImages] = useState<StoreProductGalleryDraftImage[]>([]);
  return <StoreProductGalleryEditor images={images} onChange={setImages} />;
}

function chooseFiles(files: File[]) {
  const input = container!.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
}

beforeEach(() => {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
    revokeObjectURL: vi.fn(),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<GalleryHarness />));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('StoreProductGalleryEditor', () => {
  it('adiciona imagens, permite reordenar a capa e remover sem gesto de arrastar', () => {
    chooseFiles([
      new File(['one'], 'one.webp', { type: 'image/webp' }),
      new File(['two'], 'two.webp', { type: 'image/webp' }),
    ]);
    expect(container!.textContent).toContain('2 de 6');
    expect(container!.textContent).toContain('Capa');

    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Mover foto 2 para antes e definir como capa"]')!.click());
    const captions = Array.from(container!.querySelectorAll('ol img')).map((image) => image.getAttribute('alt'));
    expect(captions).toEqual(['Capa do produto, posição 1', 'Foto do produto, posição 2']);

    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Remover foto 1 e usar a próxima como capa"]')!.click());
    expect(container!.textContent).toContain('1 de 6');
    expect(container!.querySelector('img')?.getAttribute('src')).toBe('blob:one.webp');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:two.webp');
  });

  it('limita a seleção a seis fotos e rejeita formato não aceito', () => {
    chooseFiles([
      new File(['gif'], 'anim.gif', { type: 'image/gif' }),
      ...Array.from({ length: 7 }, (_, index) => new File([String(index)], `${index}.webp`, { type: 'image/webp' })),
    ]);
    expect(container!.textContent).toContain('6 de 6');
    expect(container!.querySelectorAll('ol li')).toHaveLength(6);
    expect(toast.error).toHaveBeenCalledWith('Cada produto pode ter até seis fotos.');
    expect(toast.error).toHaveBeenCalledWith('anim.gif: use uma imagem JPG, PNG, WebP, HEIC ou HEIF.');
  });

  it('aceita HEIC e HEIF do iPhone inclusive quando o navegador não informa MIME', () => {
    chooseFiles([
      new File(['heic'], 'foto.heic', { type: 'image/heic' }),
      new File(['heif'], 'foto-sem-mime.heif', { type: '' }),
    ]);

    expect(container!.textContent).toContain('2 de 6');
    expect(toast.error).not.toHaveBeenCalled();
    expect(container!.querySelector<HTMLInputElement>('input[type="file"]')?.accept).toContain('.heic');
  });
});
