// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgendaFreshnessIndicator } from '../../src/app/components/agenda/AgendaFreshnessIndicator';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('AgendaFreshnessIndicator — indicador + botão de atualizar da Agenda', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('(g) renderiza "Atualizando…" quando ainda não houve snapshot', () => {
    act(() => root.render(<AgendaFreshnessIndicator lastSnapshotAt={null} onRefresh={vi.fn()} />));
    expect(container.textContent).toContain('Atualizando…');
  });

  it('(g) renderiza "Atualizado às HH:MM" a partir do timestamp do último snapshot', () => {
    const ts = new Date(2026, 11, 22, 14, 7, 0).getTime();
    act(() => root.render(<AgendaFreshnessIndicator lastSnapshotAt={ts} onRefresh={vi.fn()} />));
    expect(container.textContent).toContain('Atualizado às 14:07');
  });

  it('(g) clique no botão chama o force-refresh uma única vez (anti clique duplo)', () => {
    const onRefresh = vi.fn();
    const ts = new Date(2026, 11, 22, 14, 7, 0).getTime();
    act(() => root.render(<AgendaFreshnessIndicator lastSnapshotAt={ts} onRefresh={onRefresh} />));

    const button = container.querySelector('button[aria-label="Atualizar agenda agora"]');
    expect(button).not.toBeNull();

    act(() => {
      button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // Botão entra em estado "em andamento" (disabled) — segundo clique não passa.
    expect((button as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
