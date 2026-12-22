// INV-2 (PR #411) — confirmação de servidor por conjunto/geração
// (C2.1–C2.6) + terceiro ponto de resolução (EMENDA INV-2-A).
// Mapeamento teste→cláusula no título de cada teste.
import { describe, expect, it } from 'vitest';
import {
  ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS,
  createOrdersRefreshGuard,
} from '../../src/app/utils/agendaRefresh';

const T0 = 1_000_000;

describe('INV-2 — confirmação de servidor por conjunto/geração', () => {
  it('INV-2.1 (C2.1): entrega com fromCache===false confirma o conjunto e o publish completa', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    expect(guard.recordDelivery(gen, 'primary', { fromCache: false })).toBe(true);
    expect(guard.recordPublish(gen)).toBe('complete');
    expect(guard.isInFlight()).toBe(false);
    expect(guard.getConsecutiveFailures()).toBe(0);
  });

  it('INV-2.2 (C2.1/C2.5): entrega só de cache NÃO confirma — publish degradado não-resolutivo, tentativa segue viva', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    guard.recordDelivery(gen, 'primary', { fromCache: true });
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.isInFlight()).toBe(true);
    expect(guard.getConsecutiveFailures()).toBe(0);
    // A confirmação tardia (servidor) completa a MESMA tentativa.
    guard.recordDelivery(gen, 'primary', { fromCache: false });
    expect(guard.recordPublish(gen)).toBe('complete');
    expect(guard.isInFlight()).toBe(false);
  });

  it('INV-2.3 (C2.2): confirmação nunca regride na geração — servidor→cache não desconfirma', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    guard.recordDelivery(gen, 'primary', { fromCache: false });
    guard.recordDelivery(gen, 'primary', { fromCache: true });
    expect(guard.recordPublish(gen)).toBe('complete');
  });

  it('INV-2.4 (C2.3): erro domina confirmação prévia do conjunto — confirmado-mas-em-erro ⇒ degraded resolutivo (+1)', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    guard.recordServerConfirmation(gen, 'primary');
    guard.recordListenerError(gen, 'primary');
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(1);
    expect(guard.isInFlight()).toBe(false);
  });

  it('INV-2.5 (C2.4): substituição reancora SÓ a confirmação do primary — a do assigned sobrevive', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0, { hasAssigned: true });
    guard.recordServerConfirmation(gen, 'primary');
    guard.recordServerConfirmation(gen, 'assigned');
    expect(guard.recordSubstitution(gen)).toBe(true);
    // Fallback entrega do CACHE: primary limpo, mas NÃO confirmado.
    guard.recordDelivery(gen, 'fallback', { fromCache: true });
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.isInFlight()).toBe(true);
    // Fallback entrega do SERVIDOR: completa sem re-confirmar o assigned
    // (a confirmação dele foi intocada pela substituição).
    guard.recordDelivery(gen, 'fallback', { fromCache: false });
    expect(guard.recordPublish(gen)).toBe('complete');
    expect(guard.getConsecutiveFailures()).toBe(0);
  });

  it('INV-2.6 (C2.4, sentido inverso): assigned não-confirmado NÃO é confirmado pela substituição nem pela entrega do fallback', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0, { hasAssigned: true });
    guard.recordServerConfirmation(gen, 'primary');
    guard.recordSubstitution(gen);
    guard.recordDelivery(gen, 'fallback', { fromCache: false });
    // Primary confirmado pelo substituto, assigned segue pendente.
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.isInFlight()).toBe(true);
    guard.recordDelivery(gen, 'assigned', { fromCache: false });
    expect(guard.recordPublish(gen)).toBe('complete');
  });

  it('INV-2.7 (C2.5): limpo-mas-não-confirmado não conta, não zera e não resolve — quem resolve é o timeout (+1)', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(0);
    expect(guard.isInFlight()).toBe(true);
    expect(guard.checkTimeout(T0 + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS)).toBe(true);
    expect(guard.getConsecutiveFailures()).toBe(1);
    expect(guard.isInFlight()).toBe(false);
  });

  it('INV-2.8 (C2.6): publish tardio pós-timeout NÃO confirma retroativamente — segue degraded, sem zerar', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    expect(guard.checkTimeout(T0 + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS)).toBe(true);
    expect(guard.getConsecutiveFailures()).toBe(1);
    guard.recordDelivery(gen, 'primary', { fromCache: false });
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(1);
  });

  it('INV-2.9 (INV-2-A(c)): recordResolutiveError resolve a tentativa 1× como falha; no-op chaveado pela tentativa', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    guard.recordListenerError(gen, 'primary');
    // Geração errada: no-op.
    expect(guard.recordResolutiveError(gen + 99)).toBe(false);
    expect(guard.isInFlight()).toBe(true);
    expect(guard.recordResolutiveError(gen)).toBe(true);
    expect(guard.getConsecutiveFailures()).toBe(1);
    expect(guard.isInFlight()).toBe(false);
    // Tentativa já resolvida: no-op mesmo na geração corrente.
    expect(guard.recordResolutiveError(gen)).toBe(false);
    expect(guard.getConsecutiveFailures()).toBe(1);
  });

  it('INV-2.10 (INV-2-A(c)): após resolução por erro resolutivo, publish degradado em estado estacionário NÃO conta de novo', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    guard.recordListenerError(gen, 'primary');
    expect(guard.recordResolutiveError(gen)).toBe(true);
    // O conjunto segue em erro (selado): 'complete' é inalcançável na
    // geração; o publish estacionário é degraded e não reconta.
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(1);
  });

  it('INV-2.11 (INV-2-A(b), exceção expressa): geração resolvida por TIMEOUT fica sob generationTimedOut — publish confirmado e limpo segue degraded', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0);
    guard.recordServerConfirmation(gen, 'primary');
    expect(guard.checkTimeout(T0 + ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS)).toBe(true);
    expect(guard.recordPublish(gen)).toBe('degraded');
    expect(guard.getConsecutiveFailures()).toBe(1);
  });

  it('INV-2.12 (T-N2): metadata-change com fromCache===false confirma e pode completar — inclusive o conjunto assigned (funcionario)', () => {
    const guard = createOrdersRefreshGuard();
    const gen = guard.beginAttempt(T0, { hasAssigned: true });
    // Primeira leva: tudo de cache.
    guard.recordDelivery(gen, 'primary', { fromCache: true });
    guard.recordDelivery(gen, 'assigned', { fromCache: true });
    expect(guard.recordPublish(gen)).toBe('degraded');
    // Metadata-changes do servidor (mesmos docs, só o metadata mudou):
    guard.recordDelivery(gen, 'primary', { fromCache: false });
    expect(guard.recordPublish(gen)).toBe('degraded'); // assigned pendente
    guard.recordDelivery(gen, 'assigned', { fromCache: false });
    expect(guard.recordPublish(gen)).toBe('complete');
    expect(guard.getConsecutiveFailures()).toBe(0);
  });
});
