import { describe, expect, it } from 'vitest';
import {
  MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES,
  ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS,
  createOrdersRefreshGuard,
  type OrdersRefreshGuard,
} from '../../src/app/utils/agendaRefresh';

/**
 * Rodada 4 — CONTABILIDADE POR CONJUNTO (correção dos vetos N1/N1b/N2 da
 * 3ª rodada de revisão interna, que refutou o perdão escalar por
 * recordSubstitution da rodada 3).
 *
 * Regra (especificação no topo de agendaRefresh.ts):
 *  - Conjuntos por geração: primary (primários OU o fallback que os
 *    substitui) e assigned (só com listeners de atribuídos).
 *  - Publish 'complete' ⇔ todos os conjuntos ativos limpos; qualquer
 *    conjunto em erro ⇒ 'degraded'. Erro de listener SOZINHO não resolve a
 *    tentativa nem conta falha: a tentativa resolve só em publish
 *    (complete ⇒ sucesso/zera; degraded ⇒ falha/+1) ou no timeout de 30s.
 *  - Substituição é transição do conjunto primary: erro FP de primário que
 *    ativa o fallback move primary → 'substituting' (não é falha); entrega
 *    do fallback ⇒ limpo; erro do fallback ⇒ primary em erro (selado).
 *    Após a substituição, eventos dos primários substituídos NÃO movem o
 *    estado do conjunto — só o fallback move.
 *  - Atribuídos NUNCA são substituídos: erro de assigned marca assigned em
 *    erro, mesmo quando o FP dele é quem ativa o fallback (N1b).
 *
 * A fiação modelada aqui espelha o OrdersContext real pós-rodada 4:
 *  - handleQueryError: FP que ativa o fallback chama recordSubstitution
 *    (e recordListenerError 'assigned' quando a fonte é atribuído) —
 *    NUNCA recordListenerError de primário para o erro disparador;
 *  - erro de primário com o fallback já ativo é ABSORVIDO (a guarda ignora
 *    eventos 'primary' pós-substituição);
 *  - o handler de erro do PRÓPRIO fallback chama
 *    recordListenerError(gen, 'fallback') direto;
 *  - o snapshot do fallback chama recordDelivery(gen, 'fallback') antes
 *    de publish().
 */
function createFallbackWiring(hasAssigned = false) {
  const guard: OrdersRefreshGuard = createOrdersRefreshGuard();
  let lastSnapshotAt: number | null = null;
  let grantedGeneration = 0;
  let fallbackActive = false;
  return {
    guard,
    get lastSnapshotAt() {
      return lastSnapshotAt;
    },
    get fallbackActive() {
      return fallbackActive;
    },
    /** Efeito de subscrição real: adota a concedida em voo; senão supersede. */
    subscribe(now: number): number {
      // Nova montagem = novo conjunto de listeners: o fallback anterior morreu.
      fallbackActive = false;
      if (grantedGeneration === guard.getGeneration() && guard.isInFlight()) {
        const gen = guard.beginAttempt(now, { hasAssigned });
        grantedGeneration = 0;
        return gen;
      }
      return guard.supersedeAttempt(now, { hasAssigned });
    },
    /** forceRefreshOrders real: guarda concede → reloadToken remonta o efeito. */
    request(now: number, manual = false): boolean {
      const allowed = guard.tryRequest(now, { lastSnapshotAt, isVisible: true, manual, hasAssigned });
      if (allowed) {
        grantedGeneration = guard.getGeneration();
      }
      return allowed;
    },
    /** publish() do contexto: timestamp só avança no 'complete'. */
    publish(generation: number, now: number) {
      // INV-2 (PR #411): as entregas que precedem o publish incluem a do
      // servidor (fromCache===false), que confirma os conjuntos ativos.
      guard.recordServerConfirmation(generation, fallbackActive ? 'fallback' : 'primary');
      if (hasAssigned) guard.recordServerConfirmation(generation, 'assigned');
      const outcome = guard.recordPublish(generation);
      if (outcome === 'complete') {
        lastSnapshotAt = now;
      }
      return outcome;
    },
    /**
     * handleQueryError real (rodada 4): FP que ativa o fallback registra a
     * substituição (primário NÃO é marcado em erro); primário com fallback
     * ativo é absorvido; qualquer outro erro marca o conjunto da fonte.
     */
    queryError(
      generation: number,
      code: string,
      source: 'primary' | 'assigned' = 'primary',
    ): 'fallback-activated' | 'absorbed-by-substitution' | 'failure' {
      const willActivateFallback = code === 'failed-precondition' && !fallbackActive;
      if (willActivateFallback) {
        if (source === 'assigned') {
          guard.recordListenerError(generation, 'assigned');
        }
        fallbackActive = true;
        guard.recordSubstitution(generation);
        return 'fallback-activated';
      }
      if (source === 'primary' && fallbackActive) {
        guard.recordListenerError(generation, 'primary'); // ignorado pela guarda
        return 'absorbed-by-substitution';
      }
      guard.recordListenerError(generation, source);
      return 'failure';
    },
    /** Handler de erro do próprio listener de fallback: marca o conjunto primary. */
    fallbackError(generation: number): boolean {
      return guard.recordListenerError(generation, 'fallback');
    },
    /** Snapshot do fallback: entrega do substituto + publish(). */
    fallbackSnapshot(generation: number, now: number) {
      // Entrega do substituto vinda do servidor: confirma o primary (INV-2).
      guard.recordDelivery(generation, 'fallback', { fromCache: false });
      return this.publish(generation, now);
    },
  };
}

const TICK = 60_000;

describe('agendaRefresh — rodada 4: substituição como transição do conjunto primary (V1 preservado)', () => {
  it('sequência exata do veto V1: FP nos primários → fallback assina → snapshot do fallback → publish complete, timestamp avança, contador NÃO anda', () => {
    const w = createFallbackWiring();
    const t0 = 1_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition')).toBe('fallback-activated');
    expect(w.fallbackActive).toBe(true);
    // A tentativa NÃO resolveu: continua em voo, aguardando o substituto.
    expect(w.guard.isInFlight()).toBe(true);
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.guard.isSubstitutionPending(gen)).toBe(true);

    expect(w.fallbackSnapshot(gen, t0 + 2_000)).toBe('complete');
    expect(w.lastSnapshotAt).toBe(t0 + 2_000);
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.guard.isInFlight()).toBe(false);
    expect(w.guard.isSubstitutionPending(gen)).toBe(false);
  });

  it('os DOIS primários erram FP (o 2º já com o fallback ativo): ambos absorvidos, nenhum envenena', () => {
    const w = createFallbackWiring();
    const t0 = 2_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('absorbed-by-substitution');
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.guard.isInFlight()).toBe(true);

    expect(w.fallbackSnapshot(gen, t0 + 3_000)).toBe('complete');
    expect(w.lastSnapshotAt).toBe(t0 + 3_000);
    expect(w.guard.getConsecutiveFailures()).toBe(0);
  });

  it('fallback também erra ⇒ a falha conta UMA vez, na resolução (publish degradado), sem dupla contagem', () => {
    const w = createFallbackWiring();
    const t0 = 3_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition')).toBe('fallback-activated');
    expect(w.fallbackError(gen)).toBe(true);
    // Erro sozinho NÃO resolve a tentativa nem conta: quem resolve é o
    // publish (ou o timeout).
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.guard.isInFlight()).toBe(true);
    expect(w.publish(gen, t0 + 5_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.guard.isInFlight()).toBe(false);
    expect(w.lastSnapshotAt).toBeNull();
    // Publish degradado repetido em estado estacionário não conta de novo.
    expect(w.publish(gen, t0 + 6_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
  });

  it('fallback erra em ciclos repetidos (resolução por timeout) ⇒ o teto anda normalmente e o automático para', () => {
    const w = createFallbackWiring();
    const t0 = 4_000_000;
    let gen = w.subscribe(t0);
    let now = t0;
    for (let cycle = 0; cycle < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES; cycle += 1) {
      expect(w.queryError(gen, 'failed-precondition')).toBe('fallback-activated');
      expect(w.fallbackError(gen)).toBe(true);
      // Sem publish resolutivo, quem resolve é o timeout da tentativa.
      expect(w.guard.checkTimeout(now + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS)).toBe(true);
      expect(w.guard.getConsecutiveFailures()).toBe(cycle + 1);
      now += TICK + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS;
      if (cycle < MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES - 1) {
        expect(w.request(now)).toBe(true);
        gen = w.subscribe(now);
      }
    }
    expect(w.request(now + TICK)).toBe(false); // automático parou no teto
  });

  it('fallback assina mas fica silencioso ⇒ o timeout da tentativa (relógio ORIGINAL, sem reinício na substituição) resolve como 1 falha', () => {
    const w = createFallbackWiring();
    const t0 = 5_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition')).toBe('fallback-activated');
    expect(w.guard.getAttemptStartedAt()).toBe(t0);

    expect(w.guard.checkTimeout(t0 + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS - 1)).toBe(false);
    expect(w.guard.checkTimeout(t0 + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS)).toBe(true);
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.guard.isInFlight()).toBe(false);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('fallback silencioso em ciclos ⇒ churn limitado ao teto (≤3 reassunções em 10 min, automático para)', () => {
    const w = createFallbackWiring();
    const t0 = 6_000_000;
    let gen = w.subscribe(t0);
    w.queryError(gen, 'failed-precondition'); // fallback assina e silencia
    let reassumptions = 0;
    for (let t = t0 + TICK; t <= t0 + 10 * TICK; t += TICK) {
      if (w.request(t)) {
        reassumptions += 1;
        gen = w.subscribe(t);
        w.queryError(gen, 'failed-precondition'); // de novo: fallback silencia
      }
    }
    expect(reassumptions).toBeLessThanOrEqual(MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES);
    expect(w.guard.getConsecutiveFailures()).toBe(MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES);
    expect(w.request(t0 + 60 * TICK)).toBe(false);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('ambiente sem índice, ciclos repetidos com o fallback entregando: contador permanece 0, automático nunca morre, indicador avança a cada publish', () => {
    const w = createFallbackWiring();
    let now = 7_000_000;
    let gen = w.subscribe(now);
    for (let cycle = 0; cycle < 5; cycle += 1) {
      expect(w.queryError(gen, 'failed-precondition')).toBe('fallback-activated');
      expect(w.fallbackSnapshot(gen, now + 1_000)).toBe('complete');
      expect(w.lastSnapshotAt).toBe(now + 1_000);
      expect(w.guard.getConsecutiveFailures()).toBe(0);
      now += 122_000;
      if (cycle < 4) {
        expect(w.request(now)).toBe(true);
        gen = w.subscribe(now);
      }
    }
    expect(w.request(now)).toBe(true);
  });

  it('erro do próprio fallback (mesmo FP) NÃO ativa outra substituição nem ressuscita: primary selado em erro', () => {
    const w = createFallbackWiring();
    const t0 = 8_000_000;
    const gen = w.subscribe(t0);
    expect(w.queryError(gen, 'failed-precondition')).toBe('fallback-activated');
    expect(w.fallbackError(gen)).toBe(true);
    // Nenhuma substituição tardia pode desfazer o erro do substituto.
    expect(w.guard.recordSubstitution(gen)).toBe(false);
    expect(w.guard.isSubstitutionPending(gen)).toBe(false);
    expect(w.publish(gen, t0 + 1_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('recordSubstitution em geração morta é ignorado e não ressuscita tentativa', () => {
    const guard = createOrdersRefreshGuard();
    const t0 = 11_000_000;
    const deadGen = guard.beginAttempt(t0);
    guard.recordListenerError(deadGen);
    const liveGen = guard.supersedeAttempt(t0 + 1_000);
    expect(guard.recordSubstitution(deadGen)).toBe(false);
    expect(guard.isSubstitutionPending(deadGen)).toBe(false);
    expect(guard.isSubstitutionPending(liveGen)).toBe(false);
    // Erro sozinho nunca contou: a geração morta não deixou falha para trás.
    expect(guard.getConsecutiveFailures()).toBe(0);
    guard.recordServerConfirmation(liveGen, 'primary');
    expect(guard.recordPublish(liveGen)).toBe('complete');
    expect(guard.getConsecutiveFailures()).toBe(0);
  });

  it('erro comum (não FP) NÃO ganha substituição: publish degradado conta 1 falha', () => {
    const w = createFallbackWiring();
    const t0 = 12_000_000;
    const gen = w.subscribe(t0);
    expect(w.queryError(gen, 'permission-denied', 'primary')).toBe('failure');
    expect(w.fallbackActive).toBe(false);
    expect(w.guard.getConsecutiveFailures()).toBe(0); // erro sozinho não resolve
    expect(w.publish(gen, t0 + 1_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.lastSnapshotAt).toBeNull();
  });
});

describe('agendaRefresh — rodada 4: vetos N1/N1b/N2 (contabilidade por conjunto)', () => {
  it('N1 ordem atribuído→primário: erro de atribuído NÃO é apagado pela substituição do primário — publish do fallback sai degraded, 1 falha, timestamp parado', () => {
    const w = createFallbackWiring(true); // papel funcionario: tem conjunto assigned
    const t0 = 20_000_000;
    const gen = w.subscribe(t0);

    // (1) listener de atribuídos erra (unavailable): conjunto assigned em erro.
    expect(w.queryError(gen, 'unavailable', 'assigned')).toBe('failure');
    // (2) primário erra FP e ativa o fallback: a substituição cobre SÓ o primary.
    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    // (3) fallback entrega: assigned continua em erro ⇒ degraded.
    expect(w.fallbackSnapshot(gen, t0 + 2_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('N1 ordem primário→atribuído: desfecho IDÊNTICO ao da ordem inversa (degraded, 1 falha, timestamp parado)', () => {
    const w = createFallbackWiring(true);
    const t0 = 21_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    expect(w.queryError(gen, 'unavailable', 'assigned')).toBe('failure');
    expect(w.fallbackSnapshot(gen, t0 + 2_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('N1b: FP vindo SÓ de listener de atribuídos ativa o fallback (fiação pré-existente), mas a falha de atribuído NÃO é perdoada', () => {
    const w = createFallbackWiring(true);
    const t0 = 22_000_000;
    const gen = w.subscribe(t0);

    // A query histórica de atribuídos tem orderBy('createdAt'): candidata
    // real ao FP em ambiente sem índice. O fallback unificado NÃO substitui
    // atribuídos — publish sai degraded e a falha conta.
    expect(w.queryError(gen, 'failed-precondition', 'assigned')).toBe('fallback-activated');
    expect(w.fallbackActive).toBe(true);
    expect(w.fallbackSnapshot(gen, t0 + 2_000)).toBe('degraded');
    expect(w.guard.getConsecutiveFailures()).toBe(1);
    expect(w.lastSnapshotAt).toBeNull();
  });

  it('N2 chegada ANTES do 1º publish do fallback: erro FP tardio do 2º primário é absorvido, publishes seguem complete', () => {
    const w = createFallbackWiring();
    const t0 = 23_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    // Primário B erra depois da substituição, antes de o fallback entregar:
    // ele faz parte do conjunto substituído — absorvido.
    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('absorbed-by-substitution');
    expect(w.fallbackSnapshot(gen, t0 + 2_000)).toBe('complete');
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.lastSnapshotAt).toBe(t0 + 2_000);
  });

  it('N2 chegada DEPOIS do 1º publish complete do fallback: erro FP tardio do primário substituído é absorvido e NÃO re-envenena a geração', () => {
    const w = createFallbackWiring();
    const t0 = 24_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    expect(w.fallbackSnapshot(gen, t0 + 1_000)).toBe('complete');
    // Erro tardio do primário B, já substituído: absorvido por construção.
    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('absorbed-by-substitution');
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    // Publishes seguintes do fallback seguem complete; o indicador avança.
    expect(w.fallbackSnapshot(gen, t0 + 5_000)).toBe('complete');
    expect(w.lastSnapshotAt).toBe(t0 + 5_000);
    expect(w.guard.getConsecutiveFailures()).toBe(0);
  });

  it('N2 com erro comum tardio: primário substituído errando unavailable depois da substituição também não move o conjunto', () => {
    const w = createFallbackWiring();
    const t0 = 25_000_000;
    const gen = w.subscribe(t0);

    expect(w.queryError(gen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    expect(w.fallbackSnapshot(gen, t0 + 1_000)).toBe('complete');
    expect(w.queryError(gen, 'unavailable', 'primary')).toBe('absorbed-by-substitution');
    expect(w.fallbackSnapshot(gen, t0 + 4_000)).toBe('complete');
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.lastSnapshotAt).toBe(t0 + 4_000);
  });

  it('endurecimento (observação 1 do revisor, rodada 4): erro do fallback ANTES de qualquer substituição é selado — recordSubstitution tardio não o desfaz', () => {
    // Ordem inalcançável na fiação real (o listener do fallback só é
    // subscrito depois de recordSubstitution), mas a guarda não pode
    // depender da ordem: o selo vale por construção.
    const guard = createOrdersRefreshGuard();
    const t0 = 27_000_000;
    const gen = guard.beginAttempt(t0);
    expect(guard.recordListenerError(gen, 'fallback')).toBe(true);
    expect(guard.recordSubstitution(gen)).toBe(false);
    expect(guard.isSubstitutionPending(gen)).toBe(false);
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(1);
  });

  it('endurecimento (observação 2 do revisor, rodada 4): adoção via beginAttempt com hasAssigned divergente NÃO apaga erro de assigned já registrado', () => {
    const guard = createOrdersRefreshGuard();
    const t0 = 28_000_000;
    // Tentativa concedida com conjunto assigned ativo (papel funcionario)…
    expect(guard.tryRequest(t0, { lastSnapshotAt: null, isVisible: true, hasAssigned: true })).toBe(true);
    const gen = guard.getGeneration();
    expect(guard.recordListenerError(gen, 'assigned')).toBe(true);
    // …adoção com hasAssigned divergente não reconfigura os conjuntos.
    expect(guard.beginAttempt(t0 + 100, { hasAssigned: false })).toBe(gen);
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(1);
  });

  it('substituição × troca de geração: substituição da geração morta não vaza para a nova', () => {
    const w = createFallbackWiring();
    const t0 = 26_000_000;
    const deadGen = w.subscribe(t0);
    expect(w.queryError(deadGen, 'failed-precondition', 'primary')).toBe('fallback-activated');
    const liveGen = w.subscribe(t0 + 10_000); // remontagem: supersede
    expect(liveGen).toBe(deadGen + 1);
    expect(w.guard.isSubstitutionPending(liveGen)).toBe(false);
    expect(w.publish(liveGen, t0 + 11_000)).toBe('complete');
    expect(w.guard.getConsecutiveFailures()).toBe(0);
    expect(w.lastSnapshotAt).toBe(t0 + 11_000);
  });
});
