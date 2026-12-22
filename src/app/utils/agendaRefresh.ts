/**
 * agendaRefresh — rede de segurança da Agenda sobre os listeners em tempo
 * real do OrdersContext.
 *
 * NÃO é polling nem reload de página: os pedidos continuam chegando via
 * onSnapshot. Este módulo só concentra a lógica testável de:
 *  1. "hoje" local (YYYY-MM-DD) que só muda de valor na virada do dia;
 *  2. decisão de staleness para reassinar os listeners de pedidos quando o
 *     último snapshot ficou velho demais (ex.: listener morto em segundo
 *     plano no mobile);
 *  3. ciclo de vida da TENTATIVA de reassunção (ver abaixo);
 *  4. formatação do indicador "Atualizado às HH:MM" (pt-BR).
 *
 * ## Especificação da guarda — CONTABILIDADE POR CONJUNTO (rodada 4)
 *
 * Esta é a regra de decisão que o revisor interno julga; o código abaixo é
 * a transcrição direta dela. (Substitui o "perdão escalar" das rodadas
 * 1–3, vetado por N1/N1b/N2: contar falha 1× por geração num escalar e
 * perdoar por fonte apagava falhas de conjuntos não substituídos e
 * dependia da ordem de chegada dos erros.)
 *
 * CONJUNTOS (por geração): `primary` — os listeners primários
 * (operacional + histórico) OU o fallback unificado que os substitui; e
 * `assigned` — os listeners de atribuídos, ativo apenas quando o papel
 * tem esses listeners (funcionario). Estados de um conjunto:
 * `clean | error | substituting` (substituting só existe no primary).
 *
 * EVENTOS × TRANSIÇÕES:
 *  - Erro de listener marca APENAS o conjunto da fonte
 *    (recordListenerError com source 'primary' | 'fallback' | 'assigned'):
 *    primary → primary=error; fallback → primary=error; assigned →
 *    assigned=error. Erro sozinho NÃO resolve a tentativa nem conta falha.
 *  - SUBSTITUIÇÃO (recordSubstitution): o erro failed-precondition de um
 *    primário que ativa o fallback unificado move primary →
 *    `substituting`. NÃO é falha: o conjunto primário inteiro foi trocado.
 *    A substituição acontece no máximo 1× por geração e NÃO reinicia o
 *    relógio da tentativa. Depois dela, eventos 'primary' NÃO movem mais
 *    o conjunto — só o fallback move: entrega dele (recordDelivery
 *    'fallback') → primary=clean; erro dele → primary=error, SELADO
 *    (nenhuma substituição tardia desfaz o erro do substituto).
 *  - Atribuídos NUNCA são substituídos: qualquer erro 'assigned' marca
 *    assigned=error — inclusive o failed-precondition de atribuído que,
 *    pela fiação pré-existente do contexto, é quem ativa o fallback
 *    (a substituição cobre só o primary; o publish sai degradado).
 *
 * PUBLISH (recordPublish) é função pura dos estados dos conjuntos:
 *  - algum conjunto ativo em `error` ⇒ 'degraded';
 *  - primary em `substituting` (substituto ainda não entregou) ⇒
 *    'degraded' NÃO resolutivo (não avança timestamp, não resolve a
 *    tentativa — a entrega do substituto ainda pode completar);
 *  - todos os conjuntos ativos `clean` ⇒ 'complete' — o ÚNICO desfecho
 *    que avança lastOrdersSnapshotAt e zera o contador de falhas.
 *
 * CONFIRMAÇÃO DE SERVIDOR POR CONJUNTO/GERAÇÃO (INV-2, rodada do PR #411):
 * cada conjunto ativo (primary; assigned só em funcionario) tem um bit de
 * confirmação por geração, que liga na primeira entrega do conjunto com
 * `snapshot.metadata.fromCache === false` (hasPendingWrites é irrelevante;
 * um metadata-change com fromCache===false também confirma e pode
 * completar). O bit NUNCA regride dentro da geração (servidor→cache não
 * desconfirma). Erro de um conjunto domina a confirmação prévia dele
 * (confirmado-mas-em-erro ⇒ não-clean ⇒ publish degradado). A substituição
 * reancora SÓ a confirmação do primary (a do assigned é intocada, nos dois
 * sentidos). recordPublish só devolve 'complete' com todos os conjuntos
 * ativos clean E confirmados nesta geração; limpo-mas-não-confirmado ⇒
 * publish 'degraded' NÃO-resolutivo quanto a frescor/tentativa (não avança
 * timestamp, não resolve como sucesso, não conta falha, não zera — a
 * tentativa segue até confirmação, erro ou timeout). Publish tardio
 * pós-timeout NÃO confirma retroativamente. Resets: a abertura de uma
 * tentativa zera as confirmações; recordSubstitution zera só a do
 * primary; eventos de geração morta são descartados antes de tocar a
 * confirmação.
 *
 * RESOLUÇÃO DA TENTATIVA — exatamente 1×, no PRIMEIRO evento terminal
 * (EMENDA INV-2-A: terceiro ponto de resolução):
 *  (a) publish resolutivo: 'complete' ⇒ sucesso (zera falhas);
 *      'degraded' por conjunto em erro ⇒ falha (+1);
 *  (b) timeout de ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS sem publish
 *      resolutivo ⇒ falha (+1) — cobre o listener silencioso e o cenário
 *      todos-erram sem publish. EXCEÇÃO EXPRESSA: geração resolvida por
 *      timeout permanece sob generationTimedOut — publish tardio dela é
 *      SEMPRE 'degraded' (sem avançar, sem zerar, sem contar); ou
 *  (c) erro resolutivo: recordResolutiveError(gen) ⇒ falha (+1) e
 *      tentativa encerrada; o no-op é chaveado pela TENTATIVA
 *      (attempt?.generation !== gen ou tentativa já resolvida ⇒ no-op),
 *      não só pela geração. Erro NÃO-resolutivo sozinho continua sem
 *      resolver nem contar. A frase de estado estacionário abaixo
 *      ('complete' tardio avança e zera) vale APENAS para geração
 *      resolvida por (c), onde 'complete' é inalcançável na própria
 *      geração (conjunto em erro selado).
 * Publicações em estado estacionário (sem tentativa aberta) só controlam
 * o timestamp ('complete' avança e zera o contador; 'degraded' não avança
 * e NÃO conta para o teto).
 *
 * Enquanto houver tentativa não resolvida, NENHUM gatilho (automático ou
 * manual) abre outra — essa é a invariante anti-duplicação (a coalescência
 * de 5s continua como camada extra para gatilhos simultâneos). Após
 * MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES falhas consecutivas, os gatilhos
 * automáticos param; o manual continua disponível (sem tentativa em voo)
 * e um sucesso completo — inclusive manual — reabilita os automáticos.
 *
 * Eventos (erro/snapshot/substituição) carimbados com geração diferente
 * da atual são de subscrições já desmontadas e são DESCARTADOS: não movem
 * conjunto nem resolvem a tentativa da geração nova.
 */

/** Intervalo do tick que verifica virada do dia / staleness. */
export const AGENDA_TICK_MS = 60_000;

/** Snapshot mais velho que isto (ms) é considerado velho (stale). */
export const ORDERS_STALE_THRESHOLD_MS = 120_000;

/**
 * Janela de coalescência (ms): camada extra anti-duplicação — um novo
 * force-refresh é ignorado se o último ocorreu há menos de 5s (faz
 * visibilitychange + focus + online no mesmo instante resultarem em UMA
 * reassunção). A invariante principal é a tentativa em voo, não isto.
 */
export const ORDERS_REFRESH_COALESCE_MS = 5_000;

/**
 * Timeout da tentativa (ms): se nenhum publish resolutivo resolver a
 * tentativa em até 30s da abertura, ela resolve como FALHA. 30s é folga
 * ampla para o onSnapshot inicial do Firestore (tipicamente < 5s mesmo em
 * rede móvel) e curta o bastante para o teto de 3 falhas parar o churn em
 * ~3,5 min no cenário silencioso (tentativa de 30s + tick de 60s entre
 * reassunções).
 */
export const ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS = 30_000;

/** Após este número de falhas consecutivas de reassunção, os gatilhos automáticos param. */
export const MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES = 3;

/** Converte Date para string "YYYY-MM-DD" local (evita bug de shift UTC à noite no Brasil). */
export function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Próximo valor de "hoje" a partir do valor anterior: devolve a MESMA string
 * enquanto o relógio estiver no mesmo dia (sem mudança de referência/sem
 * re-render) e a nova string quando o dia vira.
 */
export function nextTodayStr(previous: string, now: Date): string {
  const current = toLocalDateStr(now);
  return current === previous ? previous : current;
}

export interface OrdersRefreshDecisionInput {
  /** Timestamp atual (ms). */
  now: number;
  /** Timestamp do último snapshot de pedidos publicado (null = nunca houve). */
  lastSnapshotAt: number | null;
  /** A aba está visível? Gatilhos automáticos exigem visibilidade. */
  isVisible: boolean;
  /** Falhas consecutivas de reassunção até agora. */
  consecutiveFailures: number;
  /** Timestamp da última reassunção aceita (null = nenhuma). */
  lastRefreshAt: number | null;
  /** true apenas para o botão manual: ignora staleness/visibilidade/teto, nunca a coalescência nem a tentativa em voo. */
  manual?: boolean;
  /** Há uma tentativa de reassunção ainda não resolvida? Bloqueia qualquer gatilho. */
  attemptInFlight?: boolean;
}

/**
 * Decide se uma reassunção dos listeners de pedidos deve acontecer.
 * Tentativa em voo bloqueia tudo. Automática: só quando o snapshot está
 * velho (> 120s), a aba está visível e a guarda de erro não estourou.
 * Manual: ignora staleness, visibilidade e o teto de falhas.
 * Coalescência (< 5s desde a última reassunção) bloqueia qualquer gatilho.
 */
export function shouldRequestOrdersRefresh(input: OrdersRefreshDecisionInput): boolean {
  if (input.attemptInFlight) {
    return false;
  }
  if (input.lastRefreshAt !== null && input.now - input.lastRefreshAt < ORDERS_REFRESH_COALESCE_MS) {
    return false;
  }
  if (input.manual) {
    return true;
  }
  if (!input.isVisible) {
    return false;
  }
  if (input.consecutiveFailures >= MAX_CONSECUTIVE_AUTO_REFRESH_FAILURES) {
    return false;
  }
  if (input.lastSnapshotAt === null) {
    return true;
  }
  return input.now - input.lastSnapshotAt > ORDERS_STALE_THRESHOLD_MS;
}

/** Resultado de um publish() para a guarda: completo, degradado ou de geração morta. */
export type OrdersPublishOutcome = 'complete' | 'degraded' | 'ignored';

/** Fonte de um evento de listener: primários, o fallback substituto ou os atribuídos. */
export type OrdersListenerSource = 'primary' | 'fallback' | 'assigned';

export interface OrdersAttemptOptions {
  /** A subscrição tem listeners de atribuídos (papel funcionario)? Ativa o conjunto `assigned`. */
  hasAssigned?: boolean;
}

export interface OrdersRefreshGuard {
  /**
   * Tenta registrar uma reassunção; true = pode reassinar agora (fica
   * registrado e ABRE uma tentativa nova, com geração incrementada).
   * Se a tentativa anterior estourou o timeout, este chamado a resolve como
   * falha e devolve false (a próxima tentativa só abre num gatilho seguinte).
   */
  tryRequest: (now: number, input: Omit<OrdersRefreshDecisionInput, 'now' | 'consecutiveFailures' | 'lastRefreshAt' | 'attemptInFlight'> & OrdersAttemptOptions) => boolean;
  /**
   * Abre a tentativa da subscrição inicial (ou adota a tentativa já concedida
   * por tryRequest e ainda em voo). Retorna a geração da tentativa.
   */
  beginAttempt: (now: number, options?: OrdersAttemptOptions) => number;
  /**
   * Subscrições foram substituídas por motivo alheio à guarda (ex.: troca de
   * usuário/papel remontou os listeners): abandona a tentativa em voo SEM
   * contar falha e abre uma nova, com geração incrementada.
   */
  supersedeAttempt: (now: number, options?: OrdersAttemptOptions) => number;
  /**
   * Publish() rodou para a geração informada (default: geração atual).
   * 'complete' = todos os conjuntos ativos limpos E confirmados pelo
   * servidor nesta geração: sucesso, zera falhas, e o chamador avança o
   * timestamp de frescor.
   * 'degraded' = algum conjunto em erro (conta como falha se resolve a
   * tentativa), primary ainda substituindo (não resolutivo) ou conjunto
   * limpo mas ainda NÃO confirmado pelo servidor (não resolutivo: não
   * avança, não resolve, não conta, não zera); o chamador NÃO deve
   * avançar o timestamp.
   * 'ignored' = geração morta: não altera nada.
   */
  recordPublish: (generation?: number) => OrdersPublishOutcome;
  /** Atalho de recordPublish para publish completo/degradado conforme os conjuntos da geração. */
  recordSuccess: (generation?: number) => OrdersPublishOutcome;
  /**
   * Um listener da geração informada (default: atual) errou: marca APENAS
   * o conjunto da fonte como em erro. NÃO resolve a tentativa nem conta
   * falha sozinho (a resolução é do publish resolutivo, do timeout ou do
   * erro resolutivo — recordResolutiveError). Eventos 'primary'
   * depois da substituição são ignorados (o conjunto pertence ao
   * fallback). Retorna false se a geração é morta, se o conjunto já está
   * em erro ou se o evento foi absorvido pela substituição.
   */
  recordListenerError: (generation?: number, source?: OrdersListenerSource) => boolean;
  /**
   * Terceiro ponto de resolução da tentativa (EMENDA INV-2-A): o contexto
   * julga um erro RESOLUTIVO (todos os conjuntos responderam e nenhuma
   * subscrição pode produzir a primeira resolução) e o expõe como desfecho
   * terminal sem publish precedente — este chamado resolve a tentativa
   * como FALHA (+1), exatamente 1×. No-op chaveado pela TENTATIVA:
   * attempt?.generation !== gen ou tentativa já resolvida ⇒ false.
   */
  recordResolutiveError: (generation?: number) => boolean;
  /**
   * Confirmação de servidor de um conjunto: liga o bit de confirmação da
   * geração quando a entrega veio do servidor (fromCache === false).
   * Irmão explícito de recordDelivery — a confirmação dos primários NÃO é
   * carona de recordDelivery, cujo contrato histórico só move o conjunto
   * primary em substituição (entrega do fallback). Retorna true se ligou
   * o bit nesta chamada. Geração morta, conjunto inativo ou fonte
   * absorvida pela substituição ⇒ false.
   */
  recordServerConfirmation: (generation?: number, source?: OrdersListenerSource) => boolean;
  /** Alias de recordListenerError (nome histórico da guarda). */
  recordFailure: (generation?: number, source?: OrdersListenerSource) => boolean;
  /**
   * Registra a substituição do conjunto primary pelo fallback unificado:
   * primary → 'substituting', sem contar falha e SEM reiniciar o relógio
   * da tentativa. A partir daí só o fallback move o conjunto (entrega →
   * limpo; erro → erro selado). Também zera SÓ o bit de confirmação de
   * servidor do primary (a do assigned é intocada). Retorna false para
   * geração morta ou quando a substituição desta geração já aconteceu.
   */
  recordSubstitution: (generation?: number) => boolean;
  /**
   * Entrega (snapshot) de um listener. Só move ESTADO DE CONJUNTO para o
   * substituto: recordDelivery(gen, 'fallback') com primary em
   * 'substituting' move primary → 'clean' (o publish seguinte decide o
   * desfecho). Entregas dos primários substituídos são ignoradas.
   * CONTRATO DE CONFIRMAÇÃO (INV-2): quando a entrega traz
   * `options.fromCache === false`, ela TAMBÉM liga o bit de confirmação
   * de servidor do conjunto da fonte (ver recordServerConfirmation);
   * fromCache === true ou ausente não confirma. Retorna se moveu estado
   * (transição de conjunto ou confirmação).
   */
  recordDelivery: (generation?: number, source?: OrdersListenerSource, options?: { fromCache?: boolean }) => boolean;
  /** Há substituição registrada e ainda pendente (substituto não entregou nem errou) nesta geração? */
  isSubstitutionPending: (generation?: number) => boolean;
  /**
   * Verifica o timeout da tentativa em voo no instante `now`: estourou
   * (>= ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS sem publish resolutivo) →
   * resolve como FALHA e retorna true.
   */
  checkTimeout: (now: number) => boolean;
  /** Há tentativa não resolvida? (Não resolve timeout — use checkTimeout.) */
  isInFlight: () => boolean;
  /** Geração atual (da tentativa mais recente). */
  getGeneration: () => number;
  /** A geração informada é a atual? Eventos de geração morta devem ser descartados. */
  isGenerationCurrent: (generation: number) => boolean;
  /** Início (ms) da tentativa em voo; null se nenhuma. */
  getAttemptStartedAt: () => number | null;
  getConsecutiveFailures: () => number;
  getLastRefreshAt: () => number | null;
}

interface RefreshAttempt {
  generation: number;
  startedAt: number;
  manual: boolean;
}

type OrdersSetState = 'clean' | 'error' | 'substituting';

/** Guarda com estado (tentativa + geração + coalescência + falhas) para as reassunções de pedidos. */
export function createOrdersRefreshGuard(): OrdersRefreshGuard {
  let lastRefreshAt: number | null = null;
  let consecutiveFailures = 0;
  let generation = 0;
  let attempt: RefreshAttempt | null = null;
  // Contabilidade por conjunto da geração atual (eventos de geração morta
  // são descartados antes de tocar qualquer estado).
  let primaryState: OrdersSetState = 'clean';
  let assignedActive = false;
  let assignedState: OrdersSetState = 'clean';
  let primarySubstituted = false;
  // Bits de confirmação de servidor por conjunto/geração (INV-2): ligam
  // na primeira entrega com fromCache === false e nunca regridem na
  // geração. Abertura de tentativa zera ambos; recordSubstitution zera
  // SÓ o do primary.
  let primaryConfirmed = false;
  let assignedConfirmed = false;
  // O conjunto primary está em erro por erro do PRÓPRIO fallback: selado
  // por construção — recordSubstitution não pode desfazê-lo, mesmo se o
  // erro do substituto preceder o registro da substituição nesta geração
  // (ordem que a fiação real não produz, mas a guarda não depende dela).
  let primaryErrorFromFallback = false;
  // A geração atual já resolveu uma tentativa por timeout: publishes
  // tardios dela são 'degraded' sem contar nem zerar de novo.
  let generationTimedOut = false;

  const openAttempt = (now: number, manual: boolean, hasAssigned: boolean): number => {
    generation += 1;
    attempt = { generation, startedAt: now, manual };
    primaryState = 'clean';
    assignedState = 'clean';
    assignedActive = hasAssigned;
    primarySubstituted = false;
    primaryErrorFromFallback = false;
    generationTimedOut = false;
    primaryConfirmed = false;
    assignedConfirmed = false;
    lastRefreshAt = now;
    return generation;
  };

  /** Resolve a tentativa da geração `gen` como FALHA por timeout (1×). */
  const failByTimeout = (gen: number) => {
    if (attempt?.generation !== gen) return;
    attempt = null;
    consecutiveFailures += 1;
    generationTimedOut = true;
  };

  const recordPublishImpl = (gen?: number): OrdersPublishOutcome => {
    const target = gen ?? attempt?.generation ?? generation;
    if (target !== generation) {
      return 'ignored';
    }
    if (generationTimedOut) {
      return 'degraded';
    }
    const hasErroredSet = primaryState === 'error' || (assignedActive && assignedState === 'error');
    if (hasErroredSet) {
      // Publish resolutivo degradado: resolve a tentativa como falha, 1×.
      // Em estado estacionário (sem tentativa), não conta para o teto.
      if (attempt?.generation === target) {
        attempt = null;
        consecutiveFailures += 1;
      }
      return 'degraded';
    }
    if (primaryState === 'substituting') {
      // O substituto ainda não entregou: publish NÃO resolutivo — não
      // avança timestamp, não resolve a tentativa, não conta falha.
      return 'degraded';
    }
    if (!primaryConfirmed || (assignedActive && !assignedConfirmed)) {
      // Limpo mas NÃO confirmado pelo servidor nesta geração (INV-2,
      // C2.5): publish degradado NÃO-resolutivo quanto a
      // frescor/tentativa — não avança timestamp, não resolve como
      // sucesso, não conta falha, não zera; a tentativa segue até
      // confirmação, erro ou timeout.
      return 'degraded';
    }
    if (attempt?.generation === target) {
      attempt = null;
    }
    consecutiveFailures = 0;
    return 'complete';
  };

  const recordResolutiveErrorImpl = (gen?: number): boolean => {
    // No-op chaveado pela TENTATIVA (INV-2-A): geração sem tentativa em
    // voo (já resolvida por publish/timeout/erro resolutivo) não conta
    // de novo, mesmo sendo a geração corrente em estado estacionário.
    const target = gen ?? attempt?.generation;
    if (!attempt || target === undefined || attempt.generation !== target) {
      return false;
    }
    attempt = null;
    consecutiveFailures += 1;
    return true;
  };

  const recordServerConfirmationImpl = (gen?: number, source: OrdersListenerSource = 'primary'): boolean => {
    const target = gen ?? attempt?.generation ?? generation;
    if (target !== generation) {
      return false;
    }
    if (source === 'assigned') {
      if (!assignedActive || assignedConfirmed) return false;
      assignedConfirmed = true;
      return true;
    }
    if (source === 'primary' && primarySubstituted) {
      // Primário substituído não confirma: quem confirma o conjunto é o
      // fallback.
      return false;
    }
    // 'primary' (não substituído) e 'fallback' confirmam o conjunto primary.
    if (primaryConfirmed) return false;
    primaryConfirmed = true;
    return true;
  };

  const recordListenerErrorImpl = (gen?: number, source: OrdersListenerSource = 'primary'): boolean => {
    const target = gen ?? attempt?.generation ?? generation;
    if (target !== generation) {
      return false;
    }
    if (source === 'assigned') {
      if (!assignedActive || assignedState === 'error') return false;
      assignedState = 'error';
      return true;
    }
    if (source === 'fallback') {
      // O substituto move o conjunto primary mesmo em 'substituting' —
      // e o erro dele é selado: primaryErrorFromFallback bloqueia
      // qualquer recordSubstitution posterior nesta geração.
      if (primaryState === 'error') return false;
      primaryState = 'error';
      primaryErrorFromFallback = true;
      return true;
    }
    // source 'primary': depois da substituição, os primários substituídos
    // não movem mais o conjunto (absorvidos por construção — veto N2).
    if (primarySubstituted) {
      return false;
    }
    if (primaryState !== 'clean') {
      return false;
    }
    primaryState = 'error';
    return true;
  };

  const recordSubstitutionImpl = (gen?: number): boolean => {
    const target = gen ?? attempt?.generation ?? generation;
    if (target !== generation) {
      return false;
    }
    if (primarySubstituted || primaryErrorFromFallback) {
      return false;
    }
    primarySubstituted = true;
    primaryState = 'substituting';
    // A substituição reancora SÓ a confirmação do primary (INV-2, C2.4):
    // a confirmação pré-substituição era dos primários substituídos; a
    // do assigned é intocada, nos dois sentidos.
    primaryConfirmed = false;
    return true;
  };

  const recordDeliveryImpl = (gen?: number, source: OrdersListenerSource = 'primary', options?: { fromCache?: boolean }): boolean => {
    const target = gen ?? attempt?.generation ?? generation;
    if (target !== generation) {
      return false;
    }
    let moved = false;
    if (source === 'fallback' && primarySubstituted && primaryState === 'substituting') {
      primaryState = 'clean';
      moved = true;
    }
    if (options?.fromCache === false) {
      // Entrega vinda do servidor confirma o conjunto da fonte nesta
      // geração (metadata-change com fromCache===false inclusive).
      if (recordServerConfirmationImpl(target, source)) {
        moved = true;
      }
    }
    return moved;
  };

  return {
    tryRequest(now, input) {
      // Timeout da tentativa anterior: resolve como falha NESTE chamado e
      // não abre outra no mesmo gatilho — o teto anda um passo por tick.
      if (attempt && now - attempt.startedAt >= ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS) {
        failByTimeout(attempt.generation);
        return false;
      }
      const allowed = shouldRequestOrdersRefresh({
        ...input,
        now,
        consecutiveFailures,
        lastRefreshAt,
        attemptInFlight: attempt !== null,
      });
      if (!allowed) {
        return false;
      }
      openAttempt(now, Boolean(input.manual), input.hasAssigned ?? assignedActive);
      return true;
    },
    beginAttempt(now, options) {
      if (attempt) {
        // Adoção da tentativa concedida: NÃO reconfigura os conjuntos —
        // quem abriu a tentativa (tryRequest) já declarou hasAssigned, e
        // trocar a configuração no meio apagaria estado já registrado
        // (ex.: erro de assigned sumiria se a adoção dissesse false).
        return attempt.generation;
      }
      return openAttempt(now, false, options?.hasAssigned ?? false);
    },
    supersedeAttempt(now, options) {
      attempt = null;
      return openAttempt(now, false, options?.hasAssigned ?? false);
    },
    recordPublish: recordPublishImpl,
    recordSuccess: recordPublishImpl,
    recordListenerError: recordListenerErrorImpl,
    recordFailure: recordListenerErrorImpl,
    recordResolutiveError: recordResolutiveErrorImpl,
    recordServerConfirmation: recordServerConfirmationImpl,
    recordSubstitution: recordSubstitutionImpl,
    recordDelivery: recordDeliveryImpl,
    isSubstitutionPending(gen) {
      const target = gen ?? generation;
      return target === generation && primaryState === 'substituting';
    },
    checkTimeout(now) {
      if (attempt && now - attempt.startedAt >= ORDERS_REFRESH_ATTEMPT_TIMEOUT_MS) {
        failByTimeout(attempt.generation);
        return true;
      }
      return false;
    },
    isInFlight() {
      return attempt !== null;
    },
    getGeneration() {
      return generation;
    },
    isGenerationCurrent(gen) {
      return gen === generation;
    },
    getAttemptStartedAt() {
      return attempt?.startedAt ?? null;
    },
    getConsecutiveFailures() {
      return consecutiveFailures;
    },
    getLastRefreshAt() {
      return lastRefreshAt;
    },
  };
}

/**
 * Texto do indicador de frescor da Agenda: a hora (HH:MM, pt-BR, com
 * zero-padding) do último snapshot COMPLETO de pedidos — nunca uma hora
 * inventada. Sem snapshot completo algum, o estado honesto é "Atualizando…".
 */
export function formatLastUpdatedLabel(lastSnapshotAt: number | null): string {
  if (lastSnapshotAt === null) {
    return 'Atualizando…';
  }
  const d = new Date(lastSnapshotAt);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `Atualizado às ${hh}:${mm}`;
}
