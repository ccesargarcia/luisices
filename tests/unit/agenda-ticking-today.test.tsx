// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTickingToday } from '../../src/hooks/useTickingToday';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('useTickingToday — tick de 60s com virada do dia', () => {
  let container: HTMLDivElement;
  let root: Root;
  let renders: string[];

  function Probe() {
    const today = useTickingToday();
    renders.push(today);
    return <span>{today}</span>;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    renders = [];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('(a) atualiza "hoje" quando um tick cruza a meia-noite', () => {
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    act(() => root.render(<Probe />));
    expect(container.textContent).toBe('2026-12-22');

    // 60s depois: 2026-12-23 00:00:30 — o tick precisa enxergar o novo dia.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(container.textContent).toBe('2026-12-23');
  });

  it('(b) ticks dentro do mesmo dia não mudam o valor nem disparam re-render novo', () => {
    vi.setSystemTime(new Date(2026, 11, 22, 10, 0, 0));
    act(() => root.render(<Probe />));
    const rendersAposMontagem = renders.length;

    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });

    expect(container.textContent).toBe('2026-12-22');
    expect(renders.length).toBe(rendersAposMontagem);
    expect(new Set(renders).size).toBe(1);
  });
});
