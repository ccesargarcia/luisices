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

  it('(PR493-1) eco tardio de sonda já em voo após o teto de 30s NÃO reverte "unconfirmed" para "confirmed"', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let resolveLateProbe!: (v: CatalogVersionToken | null) => void;
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLateProbe = resolve; }));

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(801),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    // Teto de 30s dispara enquanto a sonda ainda está em voo
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');

    // A sonda tardia finalmente resolve com a versão esperada 801
    resolveLateProbe(801);
    await Promise.resolve();
    await Promise.resolve();

    // Deve permanecer em "unconfirmed" — nunca reverter após o teto
    expect(controller.getEntries().p1.status).toBe('unconfirmed');
    controller.dispose();
  });

  it('(PR493-1b) prazos de 2s/30s são contados a partir de startedAt mesmo se readTargetVersion demorar', async () => {
    const { createCatalogPropagationController, SLOW_THRESHOLD_MS, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let resolveVersion!: (v: CatalogVersionToken | null) => void;
    const readTargetVersion = vi.fn<() => Promise<CatalogVersionToken | null>>()
      .mockImplementation(() => new Promise((resolve) => { resolveVersion = resolve; }));
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValue(810);

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    const trackPromise = controller.track('p1', { kind: 'single' });
    // Leitura de storeSettings/public leva 1,5s
    await vi.advanceTimersByTimeAsync(1500);
    resolveVersion(811);
    await trackPromise;

    // Faltam apenas 500ms para o teto de 2s desde startedAt
    await vi.advanceTimersByTimeAsync(SLOW_THRESHOLD_MS - 1500);
    expect(controller.getEntries().p1.status).toBe('slow');

    // Faltam 28s para o teto de 30s desde startedAt (não 30s inteiros após o read)
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - SLOW_THRESHOLD_MS);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');

    controller.dispose();
  });

  it('(PR493-2) nova tentativa (track) na mesma chave após erro reinicia startedAt e concede os 30s inteiros', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const readTargetVersion = vi.fn()
      .mockResolvedValueOnce(901)
      .mockResolvedValueOnce(902);
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockRejectedValue(new Error('network down'));

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    const firstStartedAt = controller.getEntries().p1.startedAt;
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');

    // 5s depois, nova gravação/track na mesma chave
    await vi.advanceTimersByTimeAsync(5_000);
    await controller.track('p1', { kind: 'single' });
    expect(controller.getEntries().p1.status).toBe('propagating');
    expect(controller.getEntries().p1.expectedVersion).toBe(902);
    expect(controller.getEntries().p1.startedAt).toBe(firstStartedAt + TIMEOUT_MS + 5_000);

    // Após 29s ainda deve estar em slow (não herdou o startedAt original)
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1_000);
    expect(controller.getEntries().p1.status).toBe('slow');

    // Aos 30s da NOVA tentativa vira unconfirmed
    await vi.advanceTimersByTimeAsync(1_000);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');
    controller.dispose();
  });

  it('(PR493-classe) eco tardio de track anterior ou retry antiga na mesma chave não afeta nova operação', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let resolveOldRetry!: (v: CatalogVersionToken | null) => void;
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValueOnce(1000) // track 1 sonda inicial
      .mockImplementation(() => Promise.resolve(1000));

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn()
        .mockResolvedValueOnce(1001)
        .mockResolvedValueOnce(1002),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(controller.getEntries().p1.status).toBe('unconfirmed');

    // Dispara retry manual que fica pendente
    probeEdgeVersion.mockImplementationOnce(() => new Promise((resolve) => { resolveOldRetry = resolve; }));
    const retryPromise = controller.retry('p1');

    // Antes da retry responder, nova operação começa na mesma chave (versão 1002)
    await controller.track('p1', { kind: 'single' });
    expect(controller.getEntries().p1.expectedVersion).toBe(1002);
    expect(controller.getEntries().p1.status).toBe('propagating');

    // Retry antiga resolve com 1001 -> NÃO pode confirmar a operação nova (1002)
    resolveOldRetry(1001);
    await retryPromise;
    expect(controller.getEntries().p1.status).toBe('propagating');
    expect(controller.getEntries().p1.expectedVersion).toBe(1002);

    controller.dispose();
  });

  it('(permanencia-a) confirmação rápida (0,5s) mantém selo confirmado por 6s completos pós-confirmação', async () => {
    const { createCatalogPropagationController, DISMISS_AFTER_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let resolveVersion!: (v: CatalogVersionToken | null) => void;
    let resolveProbe!: (v: CatalogVersionToken | null) => void;
    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn(() => new Promise<CatalogVersionToken | null>((resolve) => {
        resolveVersion = resolve;
      })),
      probeEdgeVersion: vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>(
        () => new Promise<CatalogVersionToken | null>((resolve) => {
          resolveProbe = resolve;
        }),
      ),
      onChange: () => {},
    });

    const trackPromise = controller.track('p1', { kind: 'single', label: 'Chinelo' });
    // Confirmação rápida total: 200ms read + 300ms probe = 500ms
    await vi.advanceTimersByTimeAsync(200);
    resolveVersion(1101);
    await trackPromise;
    await vi.advanceTimersByTimeAsync(300);
    resolveProbe(1101);
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getEntries().p1).toMatchObject({
      status: 'confirmed',
      elapsedMs: 500,
    });
    expect(DISMISS_AFTER_MS).toBeGreaterThanOrEqual(6_000);

    // Ainda presente aos 5,9s após a confirmação (NÃO pode sumir aos 2s nem aos 4s)
    await vi.advanceTimersByTimeAsync(5_900);
    expect(controller.getEntries().p1?.status).toBe('confirmed');

    // Removido somente após completar os 6s pós-confirmação
    await vi.advanceTimersByTimeAsync(100);
    expect(controller.getEntries().p1).toBeUndefined();

    controller.dispose();
  });

  it('(permanencia-b) confirmação lenta (5,9s) ainda mantém selo confirmado por 6s completos pós-confirmação', async () => {
    const { createCatalogPropagationController } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let echoed: CatalogVersionToken | null = 1200;
    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(1201),
      probeEdgeVersion: vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
        .mockImplementation(async () => echoed),
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    // Passa para slow aos 2s e segue stale até perto de 5,9s
    await vi.advanceTimersByTimeAsync(5_250);
    expect(controller.getEntries().p1?.status).toBe('slow');

    // Próxima sonda (em t=6000ms, ou ~5,9s+ de espera real) confirma
    echoed = 1201;
    await vi.advanceTimersByTimeAsync(750);
    expect(controller.getEntries().p1?.status).toBe('confirmed');
    const confirmElapsed = controller.getEntries().p1.elapsedMs;
    expect(confirmElapsed).toBeGreaterThanOrEqual(5_900);

    // 5,9s APÓS a confirmação (~11,9s desde startedAt): selo ainda visível
    await vi.advanceTimersByTimeAsync(5_900);
    expect(controller.getEntries().p1?.status).toBe('confirmed');

    // Completa os 6s pós-confirmação: removido
    await vi.advanceTimersByTimeAsync(100);
    expect(controller.getEntries().p1).toBeUndefined();

    controller.dispose();
  });

  it('(permanencia-c) confirmação via retry manual após teto de 30s também mantém 6s completos pós-confirmação', async () => {
    const { createCatalogPropagationController, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockResolvedValue(1300);

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(1301),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p1', { kind: 'single' });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(controller.getEntries().p1?.status).toBe('unconfirmed');

    probeEdgeVersion.mockResolvedValueOnce(1301);
    await controller.retry('p1');
    expect(controller.getEntries().p1?.status).toBe('confirmed');

    await vi.advanceTimersByTimeAsync(5_900);
    expect(controller.getEntries().p1?.status).toBe('confirmed');

    await vi.advanceTimersByTimeAsync(100);
    expect(controller.getEntries().p1).toBeUndefined();

    controller.dispose();
  });

  it('(9a) (P2 #499) leitura da versão falha no track: unconfirmed SEM versão se recupera no retry relendo a alvo', async () => {
    const { createCatalogPropagationController } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const readTargetVersion = vi.fn()
      .mockRejectedValueOnce(new Error('Firestore indisponível'))
      .mockResolvedValue(555);
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(async (v) => v);

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p9', { kind: 'single', label: 'Caneca' });
    expect(controller.getEntries().p9).toMatchObject({ status: 'unconfirmed', expectedVersion: null });

    await controller.retry('p9');
    expect(readTargetVersion).toHaveBeenCalledTimes(2);
    expect(probeEdgeVersion).toHaveBeenCalledWith(555);
    expect(controller.getEntries().p9).toMatchObject({ status: 'confirmed', expectedVersion: 555 });

    controller.dispose();
  });

  it('(9b) (P2 #499) releitura falha de novo no retry: segue unconfirmed recuperável, retrying resetado', async () => {
    const { createCatalogPropagationController } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const readTargetVersion = vi.fn()
      .mockRejectedValueOnce(new Error('falha 1'))
      .mockRejectedValueOnce(new Error('falha 2'))
      .mockResolvedValue(777);
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(async (v) => v);

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p10', { kind: 'single', label: 'Garrafa' });
    expect(controller.getEntries().p10).toMatchObject({ status: 'unconfirmed', expectedVersion: null });

    await controller.retry('p10');
    expect(controller.getEntries().p10).toMatchObject({
      status: 'unconfirmed',
      expectedVersion: null,
      retrying: false,
    });
    expect(probeEdgeVersion).not.toHaveBeenCalled();

    // E a recuperação continua disponível depois da falha repetida.
    await controller.retry('p10');
    expect(controller.getEntries().p10).toMatchObject({ status: 'confirmed', expectedVersion: 777 });

    controller.dispose();
  });

  it('(9c) (P2 #499) track com knownVersion explicitamente nulo cai no mesmo estado — e o retry também recupera', async () => {
    const { createCatalogPropagationController } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    const readTargetVersion = vi.fn().mockResolvedValue(888);
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(async (v) => v);

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p11', { kind: 'single', label: 'Mochila' }, null);
    expect(controller.getEntries().p11).toMatchObject({ status: 'unconfirmed', expectedVersion: null });

    await controller.retry('p11');
    expect(controller.getEntries().p11).toMatchObject({ status: 'confirmed', expectedVersion: 888 });

    controller.dispose();
  });

  it('(10) (Núcleo A item 19) track com leitura que NUNCA assenta cai em unconfirmed recuperável após o teto — e o retry posterior confirma', async () => {
    const { createCatalogPropagationController, READ_TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let readImpl: () => Promise<CatalogVersionToken | null> = () => new Promise(() => {});
    const readTargetVersion = vi.fn(() => readImpl());
    const probeEdgeVersion = vi.fn<(v: CatalogVersionToken) => Promise<CatalogVersionToken | null>>()
      .mockImplementation(async (v) => v);

    const controller = createCatalogPropagationController({
      readTargetVersion,
      probeEdgeVersion,
      onChange: () => {},
    });

    const trackPromise = controller.track('p12', { kind: 'single', label: 'Garrafa' });
    // Antes do teto: segue propagando, preso na leitura.
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
    expect(controller.getEntries().p12).toMatchObject({ status: 'propagating' });

    // No teto, a leitura é tratada como falhada: unconfirmed recuperável.
    await vi.advanceTimersByTimeAsync(1);
    await trackPromise;
    expect(controller.getEntries().p12).toMatchObject({
      status: 'unconfirmed',
      expectedVersion: null,
      retrying: false,
    });

    // Com a leitura saudável, o retry recupera a versão e confirma.
    readImpl = async () => 999;
    await controller.retry('p12');
    expect(controller.getEntries().p12).toMatchObject({ status: 'confirmed', expectedVersion: 999 });

    controller.dispose();
  });

  it('(11) (Núcleo A item 19) retry com sonda pendurada libera o botão após o teto (retrying volta a false)', async () => {
    const { createCatalogPropagationController, READ_TIMEOUT_MS, TIMEOUT_MS } = await import(
      '../../src/app/utils/catalogPropagationController'
    );

    let probeImpl: (v: CatalogVersionToken) => Promise<CatalogVersionToken | null> = async () => null;
    const probeEdgeVersion = vi.fn((v: CatalogVersionToken) => probeImpl(v));

    const controller = createCatalogPropagationController({
      readTargetVersion: vi.fn().mockResolvedValue(555),
      probeEdgeVersion,
      onChange: () => {},
    });

    await controller.track('p13', { kind: 'single', label: 'Botton' });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(controller.getEntries().p13).toMatchObject({ status: 'unconfirmed', retrying: false });

    // A sonda do retry nunca assenta (getDoc/fetch offline pendurado).
    probeImpl = () => new Promise(() => {});
    const retryPromise = controller.retry('p13');
    expect(controller.getEntries().p13).toMatchObject({ status: 'unconfirmed', retrying: true });

    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    await retryPromise;
    expect(controller.getEntries().p13).toMatchObject({ status: 'unconfirmed', retrying: false });

    controller.dispose();
  });
});
