import { describe, expect, it } from 'vitest';
import {
  MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES,
  ORDERS_REFRESH_COALESCE_MS,
  ORDERS_STALE_THRESHOLD_MS,
  createOrdersRefreshGuard,
  formatLastUpdatedLabel,
  nextTodayStr,
  shouldRequestOrdersRefresh,
  toLocalDateStr,
} from '../../src/app/utils/agendaRefresh';

describe('agendaRefresh — "hoje" que só muda na virada do dia', () => {
  it('formata a data local como YYYY-MM-DD com zero-padding', () => {
    expect(toLocalDateStr(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(toLocalDateStr(new Date(2026, 11, 25, 0, 1))).toBe('2026-12-25');
  });

  it('(a) muda de valor quando o relógio cruza a meia-noite', () => {
    const antes = toLocalDateStr(new Date(2026, 11, 22, 23, 59, 30));
    expect(nextTodayStr(antes, new Date(2026, 11, 23, 0, 0, 30))).toBe('2026-12-23');
  });

  it('(b) mantém o mesmo valor em ticks dentro do mesmo dia', () => {
    const hoje = toLocalDateStr(new Date(2026, 11, 22, 8, 0, 0));
    expect(nextTodayStr(hoje, new Date(2026, 11, 22, 8, 1, 0))).toBe(hoje);
    expect(nextTodayStr(hoje, new Date(2026, 11, 22, 23, 59, 59))).toBe(hoje);
  });
});

describe('agendaRefresh — decisão de staleness', () => {
  const base = {
    lastSnapshotAt: 1_000_000,
    isVisible: true,
    consecutiveFailures: 0,
    lastRefreshAt: null as number | null,
  };

  it('(c) dispara quando o último snapshot tem mais de 120s e a aba está visível', () => {
    expect(
      shouldRequestOrdersRefresh({ ...base, now: base.lastSnapshotAt + ORDERS_STALE_THRESHOLD_MS + 1 }),
    ).toBe(true);
  });

  it('(c) não dispara quando o snapshot é recente (<= 120s)', () => {
    expect(
      shouldRequestOrdersRefresh({ ...base, now: base.lastSnapshotAt + ORDERS_STALE_THRESHOLD_MS }),
    ).toBe(false);
    expect(
      shouldRequestOrdersRefresh({ ...base, now: base.lastSnapshotAt + 30_000 }),
    ).toBe(false);
  });

  it('(c) não dispara com a aba oculta, mesmo com snapshot velho', () => {
    expect(
      shouldRequestOrdersRefresh({
        ...base,
        now: base.lastSnapshotAt + 10 * 60_000,
        isVisible: false,
      }),
    ).toBe(false);
  });

  it('(c) considera "nunca houve snapshot" como velho (stale)', () => {
    expect(
      shouldRequestOrdersRefresh({ ...base, lastSnapshotAt: null, now: 5_000_000 }),
    ).toBe(true);
  });

  it('botão manual ignora o threshold de 120s e a visibilidade, mas não a coalescência', () => {
    expect(
      shouldRequestOrdersRefresh({ ...base, now: base.lastSnapshotAt + 1_000, manual: true }),
    ).toBe(true);
    expect(
      shouldRequestOrdersRefresh({
        ...base,
        now: base.lastSnapshotAt + 1_000,
        isVisible: false,
        manual: true,
      }),
    ).toBe(true);
    expect(
      shouldRequestOrdersRefresh({
        ...base,
        now: base.lastSnapshotAt + 1_000,
        manual: true,
        lastRefreshAt: base.lastSnapshotAt + 500,
      }),
    ).toBe(false);
  });
});

describe('agendaRefresh — guarda de reassunção (coalescência + falhas)', () => {
  it('(d) coalesce visibilitychange + focus + online simultâneos em UMA reassunção', () => {
    const guard = createOrdersRefreshGuard();
    const now = 10_000_000;
    const opts = { lastSnapshotAt: now - 10 * 60_000, isVisible: true };

    expect(guard.tryRequest(now, opts)).toBe(true);
    // Os outros dois gatilhos chegam no mesmo instante / logo depois: ignorados.
    expect(guard.tryRequest(now, opts)).toBe(false);
    expect(guard.tryRequest(now + 1_000, opts)).toBe(false);
    expect(guard.getLastRefreshAt()).toBe(now);
    // ATUALIZADO na rodada da máquina de tentativa: expirada a coalescência,
    // a tentativa em voo AINDA bloqueia — a anti-duplicação principal não é
    // mais a janela de 5s, e sim a tentativa não resolvida.
    expect(guard.tryRequest(now + ORDERS_REFRESH_COALESCE_MS + 1, opts)).toBe(false);
    // Resolvida a tentativa (publish completo), um novo gatilho volta a valer.
    // INV-2 (PR #411): 'complete' exige confirmação de servidor da geração.
    guard.recordServerConfirmation();
    expect(guard.recordPublish()).toBe('complete');
    expect(guard.tryRequest(now + ORDERS_REFRESH_COALESCE_MS + 1, opts)).toBe(true);
  });

  it('(f) para de tentar automaticamente após 3 falhas consecutivas; sucesso zera o contador', () => {
    const guard = createOrdersRefreshGuard();
    const opts = { lastSnapshotAt: 0, isVisible: true };
    let now = 1_000_000;

    // ATUALIZADO na rodada 4 (contabilidade por conjunto): recordFailure()
    // sozinho só marca o conjunto em erro — a tentativa resolve (e a falha
    // conta) no publish degradado que a fiação emite em seguida, quando os
    // demais listeners entregam. O ciclo abaixo inclui esse publish.
    for (let i = 0; i < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES; i += 1) {
      expect(guard.tryRequest(now, opts)).toBe(true);
      guard.recordFailure();
      expect(guard.recordPublish()).toBe('degraded');
      now += ORDERS_REFRESH_COALESCE_MS + 1_000;
    }

    expect(guard.getConsecutiveFailures()).toBe(MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES);
    // Gatilho automático bloqueado pela guarda de erro…
    expect(guard.tryRequest(now, opts)).toBe(false);
    // …mas o botão manual continua disponível.
    expect(guard.tryRequest(now, { ...opts, manual: true })).toBe(true);

    // Sucesso zera o contador e os gatilhos automáticos voltam.
    // INV-2: sucesso = publish completo, que exige confirmação de servidor.
    guard.recordServerConfirmation();
    guard.recordSuccess();
    expect(guard.getConsecutiveFailures()).toBe(0);
    now += ORDERS_REFRESH_COALESCE_MS + 1_000;
    expect(guard.tryRequest(now, opts)).toBe(true);
  });

  it('(f) sucesso no meio da sequência impede o bloqueio (falhas precisam ser consecutivas)', () => {
    const guard = createOrdersRefreshGuard();
    const opts = { lastSnapshotAt: 0, isVisible: true };
    let now = 2_000_000;

    guard.tryRequest(now, opts);
    guard.recordFailure();
    // ATUALIZADO na rodada 4: o publish degradado resolve a tentativa do 1º
    // erro ANTES da próxima reassunção (erro sozinho não resolve).
    expect(guard.recordPublish()).toBe('degraded');
    now += ORDERS_REFRESH_COALESCE_MS + 1_000;
    guard.tryRequest(now, opts);
    guard.recordFailure();
    // recordSuccess() logo após um erro da MESMA geração é publish DEGRADADO
    // (veto B) e não zera. O sucesso que zera é o publish COMPLETO de uma
    // tentativa nova, sem erro.
    expect(guard.recordSuccess()).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(2);
    now += ORDERS_REFRESH_COALESCE_MS + 1_000;
    expect(guard.tryRequest(now, opts)).toBe(true);
    guard.recordServerConfirmation();
    expect(guard.recordSuccess()).toBe('complete');
    expect(guard.getConsecutiveFailures()).toBe(0);
  });
});

describe('agendaRefresh — indicador "Atualizado às HH:MM"', () => {
  it('(e) formata em pt-BR com zero-padding a partir do timestamp do snapshot', () => {
    const ts = new Date(2026, 11, 22, 9, 5, 42).getTime();
    expect(formatLastUpdatedLabel(ts)).toBe('Atualizado às 09:05');
    const ts2 = new Date(2026, 11, 22, 23, 59, 0).getTime();
    expect(formatLastUpdatedLabel(ts2)).toBe('Atualizado às 23:59');
    const ts3 = new Date(2026, 11, 22, 0, 0, 0).getTime();
    expect(formatLastUpdatedLabel(ts3)).toBe('Atualizado às 00:00');
  });

  it('(e) sem snapshot algum, mostra o estado honesto "Atualizando…"', () => {
    expect(formatLastUpdatedLabel(null)).toBe('Atualizando…');
  });
});
