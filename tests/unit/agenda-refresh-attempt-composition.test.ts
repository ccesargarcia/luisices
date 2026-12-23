import { describe, expect, it, vi } from 'vitest';
import {
  MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES,
  ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS,
  createOrdersRefreshGuard,
  formatLastUpdatedLabel,
  type OrdersRefreshGuard,
} from '../../src/app/utils/agendaRefresh';

/**
 * Testes de COMPOSIÇÃO guarda + fiação: reproduzem, sobre a máquina de
 * tentativa de agendaRefresh, os eventos exatamente como o OrdersContext os
 * emite — subscrição abre tentativa (beginAttempt/supersedeAttempt), erro de
 * listener carimba a geração, publish() só avança o timestamp de frescor
 * quando recordPublish devolve 'complete'.
 */
function createContextWiring() {
  const guard: OrdersRefreshGuard = createOrdersRefreshGuard();
  let lastSnapshotAt: number | null = null;
  let grantedGeneration = 0;
  return {
    guard,
    get lastSnapshotAt() {
      return lastSnapshotAt;
    },
    /**
     * Efeito de subscrição, como o OrdersContext real: ADOTA a tentativa
     * concedida por forceRefreshOrders se ela for a geração atual e estiver
     * em voo (beginAttempt devolve a geração em voo); em qualquer outro
     * caso (montagem inicial, troca de usuário/papel) chama
     * supersedeAttempt. (Correção de modelo da 3ª rodada: a versão anterior
     * usava beginAttempt para tudo, divergindo da fiação real.)
     */
    subscribe(now: number): number {
      if (grantedGeneration === guard.getGeneration() && guard.isInFlight()) {
        const gen = guard.beginAttempt(now);
        grantedGeneration = 0;
        return gen;
      }
      return guard.supersedeAttempt(now);
    },
    /** forceRefreshOrders: true = reassunção concedida (tentativa aberta). */
    request(now: number, manual = false): boolean {
      const allowed = guard.tryRequest(now, { lastSnapshotAt, isVisible: true, manual });
      if (allowed) {
        grantedGeneration = guard.getGeneration();
      }
      return allowed;
    },
    /** publish() do contexto: dados sempre atualizam; o timestamp, só no completo. */
    publish(generation: number, now: number) {
      // INV-2 (PR #411): publish é precedido de entregas — a do servidor
      // (fromCache===false) confirma o conjunto antes do publish.
      guard.recordServerConfirmation(generation, 'primary');
      const outcome = guard.recordPublish(generation);
      if (outcome === 'complete') {
        lastSnapshotAt = now;
      }
      return outcome;
    },
    /** Handler de erro de listener do contexto. */
    listenerError(generation: number): boolean {
      return guard.recordListenerError(generation);
    },
  };
}

const TICK = 60_000;

describe('agendaRefresh — composição guarda + fiação (máquina de tentativa)', () => {
  it('cenário silencioso: listener nunca entrega nem erra => teto de 3 falhas e ≤3 reassunções em 10 min', () => {
    const w = createContextWiring();
    const t0 = 1_000_000;
    w.subscribe(t0); // subscrição inicial abre a tentativa
    let reassumptions = 0;
    for (let t = t0 + TICK; t <= t0 + 10 * TICK; t += TICK) {
      if (w.request(t)) {
        reassumptions += 1;
        w.subscribe(t); // efeito remonta e adota a tentativa concedida
      }
    }
    expect(reassumptions).toBeLessThanOrEqual(3);
    expect(w.guard.getConsecutiveFailures()).toBe(MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES);
    // Automático parado de vez: nem muito depois volta sem sucesso/manual.
    expect(w.request(t0 + 60 * TICK)).toBe(false);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('cenário misto: 1 listener com permission-denied permanente + demais entregando => teto anda, timestamp NÃO avança, indicador não afirma frescor', () => {
    const w = createContextWiring();
    const t0 = 2_000_000;
    let gen = w.subscribe(t0);
    let now = t0;
    for (let cycle = 0; cycle < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES; cycle += 1) {
      // Listener operacional erra; o de histórico entrega e chama publish().
      expect(w.listenerError(gen)).toBe(true);
      expect(w.publish(gen, now)).toBe('degraded');
      expect(w.lastSnapshotAt).toBeNull(); // frescor honesto: não avançou
      now += TICK;
      if (cycle < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES - 1) {
        expect(w.request(now)).toBe(true);
        gen = w.subscribe(now);
      }
    }
    expect(w.guard.getConsecutiveFailures()).toBe(MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES);
    expect(w.request(now + TICK)).toBe(false); // automático parou
    expect(formatLastUpdatedLabel(w.lastSnapshotAt)).toBe('Atualizando…');
  });

  it('cenário todos-erram: vários listeners errando na mesma geração contam UMA falha por tentativa — resolvida pelo timeout, não pelo erro (rodada 4)', () => {
    // REESCRITO na rodada 4 (contabilidade por conjunto): erro de listener
    // sozinho NÃO resolve mais a tentativa — só marca o conjunto. Quando
    // TODOS os listeners erram, nenhum snapshot chama publish(), então quem
    // resolve a tentativa é o timeout de 30s, contando exatamente 1 falha.
    const w = createContextWiring();
    const t0 = 3_000_000;
    let gen = w.subscribe(t0);
    let now = t0;
    for (let cycle = 0; cycle < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES; cycle += 1) {
      expect(w.listenerError(gen)).toBe(true);
      expect(w.listenerError(gen)).toBe(false); // 2º/3º listener: mesmo conjunto, já em erro
      expect(w.listenerError(gen)).toBe(false);
      // Erros marcaram o conjunto, mas a tentativa segue em voo e nada contou.
      expect(w.guard.getConsecutiveFailures()).toBe(cycle);
      expect(w.guard.isInFlight()).toBe(true);
      expect(w.guard.checkTimeout(now + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS)).toBe(true);
      expect(w.guard.getConsecutiveFailures()).toBe(cycle + 1);
      now += TICK;
      if (cycle < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES - 1) {
        expect(w.request(now)).toBe(true);
        gen = w.subscribe(now);
      }
    }
    expect(w.request(now + TICK)).toBe(false);
  });

  it('manual durante tentativa em voo é ignorado (não abre 2ª reassunção)', () => {
    const w = createContextWiring();
    const t0 = 4_000_000;
    w.subscribe(t0);
    const genBefore = w.guard.getGeneration();
    expect(w.request(t0 + 10_000, true)).toBe(false);
    expect(w.request(t0 + 10_000)).toBe(false);
    expect(w.guard.getGeneration()).toBe(genBefore);
    expect(w.guard.isInFlight()).toBe(true);
  });

  it('manual após o teto funciona e sucesso completo dele reabilita os gatilhos automáticos', () => {
    const w = createContextWiring();
    const t0 = 5_000_000;
    let gen = w.subscribe(t0);
    let now = t0;
    // Três timeouts seguidos levam ao teto.
    for (let i = 0; i < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES; i += 1) {
      now += TICK;
      expect(w.request(now)).toBe(false); // este tick resolve o timeout como falha
      if (i < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES - 1) {
        now += TICK;
        expect(w.request(now)).toBe(true);
        gen = w.subscribe(now);
      }
    }
    expect(w.guard.getConsecutiveFailures()).toBe(MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES);
    expect(w.request(now + TICK)).toBe(false); // automático bloqueado
    // Manual continua disponível (sem tentativa em voo)…
    now += TICK;
    expect(w.request(now, true)).toBe(true);
    gen = w.subscribe(now);
    // …e o sucesso completo dele zera o contador e reabilita o automático.
    expect(w.publish(gen, now)).toBe('complete');
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.lastSnapshotAt).toBe(now);
    expect(w.request(now + 121_000)).toBe(true);
  });

  it('timeout da tentativa com fake timers: 30s sem publish completo resolve como falha', () => {
    vi.useFakeTimers();
    try {
      const guard = createOrdersRefreshGuard();
      vi.setSystemTime(6_000_000);
      const gen = guard.beginAttempt(Date.now());
      expect(guard.isInFlight()).toBe(true);
      vi.advanceTimersByTime(ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS - 1);
      expect(guard.checkTimeout(Date.now())).toBe(false);
      expect(guard.isInFlight()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(guard.checkTimeout(Date.now())).toBe(true);
      expect(guard.isInFlight()).toBe(false);
      expect(guard.getConsecutiveFailures()).toBe(1);
      // Publish tardio da geração que estourou NÃO vira sucesso:
      // a geração já está marcada em erro → degradado, sem zerar o contador.
      expect(guard.recordPublish(gen)).toBe('degraded');
      expect(guard.getConsecutiveFailures()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('evento tardio de geração morta é descartado e não resolve a tentativa da geração nova', () => {
    const guard = createOrdersRefreshGuard();
    const t0 = 7_000_000;
    const deadGen = guard.beginAttempt(t0);
    const liveGen = guard.supersedeAttempt(t0 + 1_000);
    expect(liveGen).toBe(deadGen + 1);

    expect(guard.recordListenerError(deadGen)).toBe(false);
    expect(guard.recordPublish(deadGen)).toBe('ignored');
    expect(guard.getConsecutiveFailures()).toBe(0);
    expect(guard.isInFlight()).toBe(true); // tentativa nova intacta

    guard.recordServerConfirmation(liveGen, 'primary');
    expect(guard.recordPublish(liveGen)).toBe('complete');
    expect(guard.isInFlight()).toBe(false);
  });

  it('publish completo avança o timestamp e o rótulo; o degradado, não', () => {
    const w = createContextWiring();
    const t0 = new Date(2026, 11, 22, 14, 7, 0).getTime();
    const genOk = w.subscribe(t0);
    expect(w.publish(genOk, t0)).toBe('complete');
    expect(formatLastUpdatedLabel(w.lastSnapshotAt)).toBe('Atualizado às 14:07');

    const t1 = t0 + 121_000;
    expect(w.request(t1)).toBe(true);
    const genDegraded = w.subscribe(t1);
    w.listenerError(genDegraded);
    expect(w.publish(genDegraded, t1)).toBe('degraded');
    expect(w.lastSnapshotAt).toBe(t0); // continua a hora do último COMPLETO
    expect(formatLastUpdatedLabel(w.lastSnapshotAt)).toBe('Atualizado às 14:07');
  });
});
