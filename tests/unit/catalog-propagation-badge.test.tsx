// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogPropagationBadge } from '../../src/app/components/store/CatalogPropagationBadge';
import type { PropagationEntry } from '../../src/app/utils/catalogPropagationController';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container.remove();
});

const baseEntry: PropagationEntry = {
  key: 'p1',
  kind: 'single',
  label: 'Caderno',
  status: 'propagating',
  expectedVersion: 101,
  startedAt: 1000,
  elapsedMs: 0,
  retrying: false,
};

describe('CatalogPropagationBadge (Fase 3)', () => {
  it('exibe ícone + texto em todos os estados (nunca só por cor)', async () => {
    const render = async (entry: PropagationEntry, onRetry?: (key: string) => void) => {
      await act(async () => {
        root!.render(<CatalogPropagationBadge entry={entry} onRetry={onRetry} />);
      });
      return container.querySelector('[role="status"]')!;
    };

    // propagating
    let el = await render({ ...baseEntry, status: 'propagating' });
    expect(el.textContent).toContain('propagando…');
    expect(el.querySelector('svg')).not.toBeNull();

    // slow (2s)
    el = await render({ ...baseEntry, status: 'slow', elapsedMs: 2100 });
    expect(el.textContent).toContain('ainda propagando — pode levar até 30s');
    expect(el.querySelector('svg')).not.toBeNull();

    // confirmed
    el = await render({ ...baseEntry, status: 'confirmed', elapsedMs: 1234 });
    expect(el.textContent).toContain('na loja em 1,2s');
    expect(el.querySelector('svg')).not.toBeNull();

    // unconfirmed + ação "verificar de novo"
    const onRetry = vi.fn();
    el = await render({ ...baseEntry, status: 'unconfirmed', elapsedMs: 30000 }, onRetry);
    expect(el.textContent).toContain('não confirmou');
    expect(el.querySelector('svg')).not.toBeNull();
    const retryBtn = el.querySelector('button')!;
    expect(retryBtn.textContent).toContain('verificar de novo');

    await act(async () => {
      retryBtn.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith('p1');
  });

  it('mostra contagem no modo bulk', async () => {
    await act(async () => {
      root!.render(
        <CatalogPropagationBadge
          entry={{
            ...baseEntry,
            key: '__bulk__',
            kind: 'bulk',
            count: 3,
            status: 'confirmed',
            elapsedMs: 900,
          }}
        />,
      );
    });
    expect(container.textContent).toContain('3 produtos · na loja em 0,9s');
  });

  it('(P2 #499) unconfirmed SEM versão conhecida também mostra "verificar de novo"', async () => {
    const onRetry = vi.fn();
    await act(async () => {
      root!.render(
        <CatalogPropagationBadge
          entry={{ ...baseEntry, status: 'unconfirmed', expectedVersion: null, elapsedMs: 30000 }}
          onRetry={onRetry}
        />,
      );
    });
    const el = container.querySelector('[role="status"]')!;
    expect(el.textContent).toContain('não confirmou');
    const retryBtn = el.querySelector('button');
    expect(retryBtn).not.toBeNull();
    expect(retryBtn!.textContent).toContain('verificar de novo');
    await act(async () => {
      retryBtn!.click();
    });
    expect(onRetry).toHaveBeenCalledWith('p1');
  });
});
