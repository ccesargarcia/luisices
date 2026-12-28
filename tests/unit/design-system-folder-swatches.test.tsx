// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { FOLDER_COLORS, DEFAULT_FOLDER_COLOR } from '../../src/app/components/gallery/FolderCard';

vi.mock('../../src/services/firebaseGalleryService', () => ({
  firebaseGalleryService: {
    uploadImage: vi.fn(),
  },
}));

vi.mock('../../src/services/firebaseGalleryImageService', () => ({
  extractGalleryStoragePath: (p: string) => p,
}));

vi.mock('../../src/app/components/gallery/GalleryImage', () => ({
  GalleryImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ''} />,
}));

vi.mock('../../src/app/components/TagInput', () => ({
  TagInput: () => <div data-testid="tag-input" />,
}));

import { EditFolderDialog } from '../../src/app/components/gallery/EditFolderDialog';
import { NewFolderDialog } from '../../src/app/components/gallery/NewFolderDialog';

describe('Swatches de cor das pastas (44px / size-11)', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
  });

  async function mount(node: React.ReactNode) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(node);
    });
  }

  it('EditFolderDialog renderiza todos os swatches com size-11 (44px) e sem size-8', async () => {
    await mount(
      <EditFolderDialog
        open={true}
        onClose={() => {}}
        folderName="Teste"
        currentColor={DEFAULT_FOLDER_COLOR}
        folderItems={[]}
        userId="u1"
        onSaved={() => {}}
      />,
    );

    const buttons = FOLDER_COLORS.map((fc) =>
      document.body.querySelector<HTMLButtonElement>(`button[aria-label="${fc.label}"]`),
    );
    expect(buttons).toHaveLength(FOLDER_COLORS.length);
    for (const btn of buttons) {
      expect(btn).not.toBeNull();
      expect(btn!.className).toContain('size-11');
      expect(btn!.className).not.toContain('size-8');
    }

    const selected = document.body.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    );
    expect(selected).not.toBeNull();
  });

  it('NewFolderDialog renderiza todos os swatches com size-11 (44px) e sem size-8', async () => {
    await mount(
      <NewFolderDialog
        open={true}
        onClose={() => {}}
        customers={[]}
        existingFolderIds={[]}
        onSaved={() => {}}
      />,
    );

    const buttons = FOLDER_COLORS.map((fc) =>
      document.body.querySelector<HTMLButtonElement>(`button[aria-label="${fc.label}"]`),
    );
    expect(buttons).toHaveLength(FOLDER_COLORS.length);
    for (const btn of buttons) {
      expect(btn).not.toBeNull();
      expect(btn!.className).toContain('size-11');
      expect(btn!.className).not.toContain('size-8');
    }

    const selected = document.body.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    );
    expect(selected).not.toBeNull();
  });
});
