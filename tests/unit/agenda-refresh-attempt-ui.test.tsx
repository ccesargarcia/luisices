// @vitest-environment jsdom
// Cenários de regressão dos VETOS C e D do revisor independente (rodada de
// correção da rede de segurança da Agenda), absorvidos para a suíte
// definitiva.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgendaFreshnessIndicator } from '../../src/app/components/agenda/AgendaFreshnessIndicator';
import { useTickingToday } from '../../src/hooks/useTickingToday';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('REVISOR — célula 5: teto de 4s do indicador vs refresh lento', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('sem snapshot novo, o botão NÃO deveria aceitar 2º clique enquanto o 1º refresh não terminou', () => {
    const onRefresh = vi.fn();
    const ts = new Date(2026, 11, 22, 14, 7, 0).getTime();
    act(() => root.render(<AgendaFreshnessIndicator lastSnapshotAt={ts} onRefresh={onRefresh} />));
    const button = container.querySelector('button[aria-label="Atualizar agenda agora"]') as HTMLButtonElement;

    act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);

    // Refresh lento: NENHUM snapshot novo chega. Só o teto de 4s passa.
    act(() => { vi.advanceTimersByTime(4_001); });
    // Mecanismo do defeito: o teto de 4s reabilita o botão no meio do refresh;
    // a coalescência da guarda (5s desde lastRefreshAt) expira 1s depois e o
    // clique manual ignora staleness — 2ª reassunção com a 1ª ainda em voo.
    act(() => { vi.advanceTimersByTime(1_000); });
    act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('REVISOR — célula 1: useTickingToday ao voltar à aba após a meia-noite', () => {
  let container: HTMLDivElement;
  let root: Root;

  function Probe() {
    const today = useTickingToday();
    return <span>{today}</span>;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('visibilitychange para visible (sem o tick estrangulado disparar) deveria recomputar "hoje"', () => {
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    act(() => root.render(<Probe />));
    expect(container.textContent).toBe('2026-12-22');

    // Aba oculta por horas: timers estrangulados NÃO disparam (não avançamos
    // os timers). O relógio anda para o dia seguinte e a aba volta visível.
    vi.setSystemTime(new Date(2026, 11, 23, 7, 0, 0));
    act(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });

    // Mecanismo: o hook só escuta setInterval — nenhum listener de
    // visibilitychange/focus recomputa todayStr na volta à aba.
    expect(container.textContent).toBe('2026-12-23');
  });
});

describe('AgendaFreshnessIndicator — modo controlado (refreshInFlight do contexto)', () => {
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

  it('botão segue o estado real da tentativa: disabled em voo, liberado ao resolver', () => {
    const onRefresh = vi.fn();
    const ts = new Date(2026, 11, 22, 14, 7, 0).getTime();
    act(() => root.render(<AgendaFreshnessIndicator lastSnapshotAt={ts} onRefresh={onRefresh} refreshInFlight />));
    const button = container.querySelector('button[aria-label="Atualizar agenda agora"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onRefresh).toHaveBeenCalledTimes(0);

    act(() => root.render(<AgendaFreshnessIndicator lastSnapshotAt={ts} onRefresh={onRefresh} refreshInFlight={false} />));
    expect(button.disabled).toBe(false);
    act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
