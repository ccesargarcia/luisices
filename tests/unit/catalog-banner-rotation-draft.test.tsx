// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { useCatalogBannerRotationDraft } from '../../src/app/hooks/useCatalogBannerRotationDraft';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let draft: ReturnType<typeof useCatalogBannerRotationDraft>;

function Harness() {
  draft = useCatalogBannerRotationDraft();
  return null;
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
});

describe('rascunho da rotação dos banners', () => {
  it('mantém autoplay e intervalo locais durante a hidratação causada por salvar legenda', async () => {
    const container = document.createElement('div');
    root = createRoot(container);
    await act(async () => root!.render(<Harness />));

    await act(async () => draft.hydrate({ interval: 7, autoPlay: false }));
    expect(draft.interval).toBe(7);
    expect(draft.autoPlay).toBe(false);

    await act(async () => {
      draft.updateInterval(10);
      draft.updateAutoPlay(true);
    });
    await act(async () => draft.hydrate({ interval: 7, autoPlay: false }));

    expect(draft.interval).toBe(10);
    expect(draft.autoPlay).toBe(true);
  });

  it('retoma a hidratação do servidor depois que o salvamento geral confirma o rascunho', async () => {
    const container = document.createElement('div');
    root = createRoot(container);
    await act(async () => root!.render(<Harness />));

    await act(async () => {
      draft.updateInterval(10);
      draft.updateAutoPlay(false);
    });
    await act(async () => draft.hydrate({ interval: 10, autoPlay: false }));
    await act(async () => draft.markPersisted());
    await act(async () => draft.hydrate({ interval: 3, autoPlay: true }));

    expect(draft.interval).toBe(3);
    expect(draft.autoPlay).toBe(true);
  });
});
