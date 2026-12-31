import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogVersionToken } from '../../src/app/utils/publicCatalogApi';

describe('catalogPropagationController (Fase 3 — fail-first)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T18:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('(1) eco em ~1s resolve para "confirmed" com tempo real decorrido e se despede após alguns segundos', async () => {
    const { createCatalogPropagationController, DISMISS_AFTER_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const snapshots: Array<Record<string, any>> = [];
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValueOnce(100) // 1ª sonda (imediata): ainda versão antiga
      .mockResolvedValueOnce(101); // 2ª sonda (~750ms): eco confirmado!

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(101),
      probeEdgeVersion,
      onChange: (entries) => snapshots.push({ ...entries }),
    });

    await controller.track('p1', { kind: 'single', label: 'Caderno' });
    expect(controller.getEntries().p1).toMatchObject({
      status: 'propagating',
      expectedVersion: 101,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getEntries().p1).toMatchObject({
      status: 'confirmed',
      expectedVersion: 101,
    });
    expect(controller.getEntries().p1.elapsedMs).toBeGreaterThanOrEqual(750);
    expect(controller.getEntries().p1.elapsedMs).toBeLessThan(2000);

    // Após o tempo de despedida, o selo é removido sozinho
    await vi.advanceTimersByTimeAsync(DISMISS_AFTER_MS + 50);
    expect(controller.getEntries().p1).toBeUndefined();

    controller.dispose();
  });

  it('(2) eco em ~3s passa por "slow" aos 2s e depois resolve para "confirmed" com tempo real', async () => {
    const { createCatalogPropagationController, SLOW_THRESHOLD_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let echoed: CatalogVersionToken | null = 200;
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(async () => echoed);

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(201),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    expect(controller.getEntries().p1.status).toBe('propagating');

    await vi.advanceTimersByTimeAsync(SLOW_THRESHOLD_MS);
    expect(controller.getEntries().p1.status).toBe('slow');

    // Eco chega perto de 3s
    await vi.advanceTimersByTimeAsync(900);
    echoed = 201;
    await vi.advanceTimersByTimeAsync(750);

    expect(controller.getEntries().p1.status).toBe('confirmed');
    expect(controller.getEntries().p1.elapsedMs).toBeGreaterThanOrEqual(3000);
    expect(controller.getEntries().p1.elapsedMs).toBeLessThan(4000);

    controller.dispose();
  });

  it('(3) sem eco em 30s transita para "unconfirmed" e interrompe o polling', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValue(300);

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(301),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(controller.getEntries().p1.status).toBe('unconfirmed');
    const callsAtTimeout = probeEdgeVersion.mock.calls.length;

    // Não deve continuar fazendo polling depois dos 30s
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probeEdgeVersion).toHaveBeenCalledTimes(callsAtTimeout);

    controller.dispose();
  });

  it('(4) "verificar de novo" relê uma vez: com eco resolve para "confirmed"; sem eco permanece em "unconfirmed"', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const readTargetVersion = vi.fn().mockResolvedValue(401);
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValue(400);

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');
    const callsBeforeRetry = probeEdgeVersion.mock.calls.length;

    // Primeira tentativa manual: ainda não ecoou -> permanece em unconfirmed
    probeEdgeVersion.mockResolvedValueOnce(400);
    await controller.retry('p1');
    expect(probeEdgeVersion).toHaveBeenCalledTimes(callsBeforeRetry + 1);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');
    expect(readTargetVersion).toHaveBeenCalledTimes(1); // nunca relê/regrava na retry

    // Segunda tentativa manual: eco presente -> resolve para confirmed com tempo real
    await vi.advanceTimersByTimeAsync(2000);
    probeEdgeVersion.mockResolvedValueOnce(401);
    await controller.retry('p1');
    expect(probeEdgeVersion).toHaveBeenCalledTimes(callsBeforeRetry + 2);
    expect(controller.getEntries().p1.status).toBe('confirmed');
    expect(controller.getEntries().p1.elapsedMs).toBeGreaterThanOrEqual(TIMEOUT_MS + 2000);

    controller.dispose();
  });

  it('(5) token diferente de V (inclusive maior) não confirma — igualdade estrita com V', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValue(502); // diferente de 501 (nunca comparar magnitude)

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(501),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(controller.getEntries().p1.status).toBe('unconfirmed');
    controller.dispose();
  });

  it('(6) duas operações concorrentes em produtos diferentes não se confirmam entre si', async () => {
    const { createCatalogPropagationController } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const readTargetVersion = vi.fn()
      .mockResolvedValueOnce(601)
      .mockResolvedValueOnce(602);
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(async (version) => {
        // Apenas 601 já propagou; 602 ainda não
        return version === 601 ? 601 : 601;
      });

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single', label: 'A' });
    await controller.track('p2', { kind: 'single', label: 'B' });

    await vi.advanceTimersByTimeAsync(500);
    expect(controller.getEntries().p1.status).toBe('confirmed');
    expect(controller.getEntries().p2.status).toBe('propagating');

    await vi.advanceTimersByTimeAsync(2000);
    expect(controller.getEntries().p2.status).toBe('slow');

    // Quando 602 ecoar, apenas p2 resolve
    probeEdgeVersion.mockImplementation(async () => 602);
    await vi.advanceTimersByTimeAsync(750);
    expect(controller.getEntries().p2.status).toBe('confirmed');

    controller.dispose();
  });

  it('(7) cancelar ou desmontar não deixa timer vazando nem dispara onChange depois', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const onChange = vi.fn();
    let resolveProbe!: (v: CatalogVersionToken | null) => void;
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(() => new Promise((resolve) => { resolveProbe = resolve; }));

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(701),
      probeEdgeVersion,
      onChange,
    });

    await controller.track('p1', { kind: 'single' });
    const callsBeforeDispose = onChange.mock.calls.length;

    controller.dispose();
    resolveProbe(701);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 10_000);

    expect(onChange).toHaveBeenCalledTimes(callsBeforeDispose);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('(8) formatPropagationElapsed formata tempo real em segundos com vírgula pt-BR', async () => {
    const { formatPropagationElapsed } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    expect(formatPropagationElapsed(1234)).toBe('1,2s');
    expect(formatPropagationElapsed(800)).toBe('0,8s');
    expect(formatPropagationElapsed(3049)).toBe('3,0s');
    expect(formatPropagationElapsed(0)).toBe('0,0s');
  });
});
