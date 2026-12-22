// Cenários de regressão dos VETOS A e B do revisor independente (rodada de
// correção da rede de segurança da Agenda), absorvidos para a suíte
// definitiva. Simulam, no nível da guarda (createOrdersRefreshGuard), a
// fiação do OrdersContext:
//  - publish() chama recordSuccess() e zera refreshAttemptPendingRef;
//  - noteRefreshFailure() só conta falha se refreshAttemptPendingRef estiver
//    true, e o consome na primeira chamada;
//  - handler de erro de um listener marca seu flag *Loaded = true, mas NÃO
//    chama publish() — quem chama publish() é o handler de snapshot dos
//    OUTROS listeners.
import { describe, expect, it } from 'vitest';
import { createOrdersRefreshGuard } from '../../src/app/utils/agendaRefresh';

const TICK = 60_000;

describe('REVISOR — portão de especificação', () => {
  it('VETO-A: listener silencioso (nunca entrega, nunca erra) => reassunções automáticas deveriam ter teto em 10 min', () => {
    // publish() nunca roda (um listener não entrega) e nenhum erro ocorre:
    // lastSnapshotAt congela, recordFailure/recordSuccess nunca são chamados.
    const guard = createOrdersRefreshGuard();
    const t0 = 1_000_000;
    let reassumptions = 0;
    // ticks do provedor a cada 60s durante 10 minutos
    for (let t = t0 + TICK; t <= t0 + 10 * TICK; t += TICK) {
      if (guard.tryRequest(t, { lastSnapshotAt: t0, isVisible: true })) {
        reassumptions += 1;
      }
    }
    // Comportamento seguro esperado: algum teto/backoff sem sinal de erro.
    // REALIDADE (mecanismo): a guarda só para por erro; sem erro e sem
    // publish, TODO tick após os 120s de staleness reassina — para sempre.
    expect(reassumptions).toBeLessThanOrEqual(3);
  });

  it('VETO-B: permission-denied permanente em UM listener + demais entregando => automático deveria parar após 3 falhas', () => {
    // Fiação real por ciclo de reassunção (papel admin/proprietário):
    //  1. listener operacional erra: operationalLoaded=true (handler de erro),
    //     noteRefreshFailure() consome o pendente => recordFailure() (+1);
    //  2. listener de histórico entrega snapshot => publish() roda (todos os
    //     flags loaded) com operationalOrders=[] => recordSuccess() (zera!),
    //     e lastSnapshotAt avança.
    const guard = createOrdersRefreshGuard();
    let lastSnapshotAt = 0;
    let now = 1_000_000;
    let cycles = 0;
    // 10 minutos de ticks; a cada reassunção aceita, roda o ciclo acima.
    for (let t = now; t <= now + 10 * TICK; t += TICK) {
      const allowed = guard.tryRequest(t, { lastSnapshotAt, isVisible: true });
      if (allowed) {
        cycles += 1;
        guard.recordFailure(); // erro do listener operacional (pendente consumido)
        guard.recordSuccess(); // publish() do snapshot do histórico zera o contador
        lastSnapshotAt = t; // publish() avança o timestamp — com dados parciais
      }
    }
    // Esperado pela regra anunciada ("3 falhas consecutivas param o automático"):
    // após 3 ciclos com erro, tryRequest automático deveria bloquear.
    expect(guard.getConsecutiveFailures()).toBe(3);
    expect(cycles).toBeLessThanOrEqual(3);
  });
});
