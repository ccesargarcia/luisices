/**
 * Feedback do Copiloto (Fase B do plano de aprendizado).
 *
 * O usuário marca a resposta como útil (👍) ou errada (👎 + motivo). O
 * feedback NÃO muda comportamento na hora: ele alimenta a fila de revisão
 * humana que promove rota/FAQ/teste via PR.
 *
 * Privacidade (inegociável):
 * - Sem opt-in explícito, gravamos só metadados (veredito, motivo, rota e
 *   intenção de allowlist, hash agrupável quando há salt).
 * - Com opt-in, gravamos SOMENTE a pergunta mascarada pelo backend —
 *   e-mail, telefone, CPF/CNPJ, valores e nomes próprios detectáveis são
 *   removidos aqui, nunca confiamos em máscara do cliente.
 * - A resposta do Copiloto nunca é gravada.
 * - Retenção: expiresAt = createdAt + 180 dias (TTL do Firestore).
 * - Escrita só via backend (Admin SDK); as Rules negam leitura/escrita do
 *   cliente na coleção.
 */

const { getCallerScope, validateAiAccess } = require('./authorization');
const { INPUT_LIMITS } = require('./config');
const {
  INTENT_DOMAINS,
  INTENT_KINDS,
  ROUTES_TAKEN,
  FALLBACK_REASONS,
  sanitizeChipId,
  questionHash,
} = require('./telemetryIntent');

const FEEDBACK_RATINGS = Object.freeze(['up', 'down']);
const FEEDBACK_REASONS = Object.freeze([
  'resposta_errada',
  'dado_desatualizado',
  'nao_entendeu',
  'lento',
  'outro',
]);
const FEEDBACK_COLLECTION = 'copilotFeedback';
const RATE_LIMIT_COLLECTION = 'copilotFeedbackRateLimits';
const FEEDBACK_TTL_DAYS = 180;
const RATE_LIMIT_PER_HOUR = 30;
const MAX_QUESTION_CHARS = 500;

// Rota determinística conhecida -> metadados de intenção (espelha
// ROUTE_INTENT da telemetria, sem expor texto). Fora da lista, a rota é
// tratada como Gemini e a intenção fica null em vez de palpite do cliente.
const DETERMINISTIC_ROUTE_INTENT = Object.freeze({
  alexa_help: { routeTaken: 'faq', intentDomain: 'ajuda', intentKind: 'ajuda', fallbackReason: null },
  store_help: { routeTaken: 'faq', intentDomain: 'lojinha', intentKind: 'ajuda', fallbackReason: null },
  team_help: { routeTaken: 'faq', intentDomain: 'equipe', intentKind: 'ajuda', fallbackReason: null },
  team_query: { routeTaken: 'planner', intentDomain: 'equipe', intentKind: 'lista', fallbackReason: null },
  daily_briefing: { routeTaken: 'planner', intentDomain: 'agenda', intentKind: 'consulta', fallbackReason: null },
  get_financial_summary: { routeTaken: 'planner', intentDomain: 'financeiro', intentKind: 'consulta', fallbackReason: null },
  financial_analysis: { routeTaken: 'planner', intentDomain: 'financeiro', intentKind: 'analise', fallbackReason: null },
  query_orders_view: { routeTaken: 'planner', intentDomain: 'agenda', intentKind: 'lista', fallbackReason: null },
  order_query: { routeTaken: 'planner', intentDomain: 'pedidos', intentKind: 'lista', fallbackReason: null },
  order_query_clarification: { routeTaken: 'esclarecimento', intentDomain: 'pedidos', intentKind: 'lista', fallbackReason: 'ambiguo' },
  context_disambiguation: { routeTaken: 'esclarecimento', intentDomain: 'outro', intentKind: 'consulta', fallbackReason: 'ambiguo' },
});

let FirestoreFieldValue = null;
let FirestoreTimestamp = null;
try {
  ({ FieldValue: FirestoreFieldValue, Timestamp: FirestoreTimestamp } = require('firebase-admin/firestore'));
} catch {
  // Ambiente de teste sem firebase-admin: o handler recebe os helpers por
  // injeção (deps.firestore) e os testes usam fakes equivalentes.
}

function toTimestamp(date, helpers) {
  const TimestampImpl = helpers?.Timestamp || FirestoreTimestamp;
  if (TimestampImpl && typeof TimestampImpl.fromDate === 'function') {
    return TimestampImpl.fromDate(date);
  }
  return date;
}

function serverTimestamp(helpers) {
  const FieldValueImpl = helpers?.FieldValue || FirestoreFieldValue;
  if (FieldValueImpl && typeof FieldValueImpl.serverTimestamp === 'function') {
    return FieldValueImpl.serverTimestamp();
  }
  return new Date();
}

/**
 * Mascaramento de PII aplicado no backend sobre a pergunta, antes de gravar.
 * Ordem importa: e-mail/documento/telefone/valor primeiro (formatos fortes),
 * nome próprio por último (heurística de palavras capitalizadas em sequência).
 */
function maskQuestion(input = '') {
  let text = String(input || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // E-mail
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
  // CNPJ formatado 00.000.000/0000-00
  text = text.replace(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '[documento]');
  // CPF formatado 000.000.000-00
  text = text.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '[documento]');
  // Sequências longas de dígitos sem formatação (CPF/CNPJ/telefone crus)
  // vêm antes do padrão de telefone para não sobrar prefixo de 1 dígito.
  text = text.replace(/\b\d{11,14}\b/g, '[documento]');
  // Telefone formatado: +55 (11) 98765-4321, (11) 98765-4321, 11 98765-4321
  text = text.replace(/(\+?55[\s-]?)?\(?\d{2}\)?[\s-]?9?\d{4}[\s-]?\d{4}\b/g, '[telefone]');
  // Telefone local sem DDD: 98765-4321, 8765-4321, 98765 4321 e celular
  // cru de 9 dígitos começando em 9.
  text = text.replace(/(?<!\d)9?\d{4}[\s-]\d{4}(?!\d)/g, '[telefone]');
  text = text.replace(/\b9\d{8}\b/g, '[telefone]');
  // Valores monetários: uma única passagem casa o valor completo,
  // agrupado (R$ 1.234,56) ou não (R$ 1250,00 / R$ 12345,67 / R$ 250).
  text = text.replace(/R\$\s?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{2})?/g, '[valor]');
  // Nomes próprios: os padrões usam classes Unicode (\p{Lu}/\p{Ll}) e
  // lookarounds de letra em vez de \b — o \b do JavaScript não reconhece
  // letras acentuadas como caractere de palavra e deixava passar nomes
  // como "Ângela Souza".
  // Caixa alta: ANA SILVA, MARIA DA SILVA.
  text = text.replace(
    /(?<!\p{L})\p{Lu}{2,}(?:\s+(?:DA|DE|DO|DAS|DOS)\s+|\s+)\p{Lu}{2,}(?:\s+(?:DA|DE|DO|DAS|DOS)\s+\p{Lu}{2,}|\s+\p{Lu}{2,})*(?!\p{L})/gu,
    '[nome]',
  );
  // Capitalizado: 2+ palavras em sequência, com ou sem conector
  // (da/de/do/das/dos). Heurística conservadora: uma palavra capitalizada
  // sozinha (início de frase) não é mascarada.
  text = text.replace(
    /(?<!\p{L})\p{Lu}\p{Ll}{1,}(?:\s+(?:da|de|do|das|dos)\s+|\s+)\p{Lu}\p{Ll}{1,}(?:\s+(?:da|de|do|das|dos)\s+\p{Lu}\p{Ll}{1,}|\s+\p{Lu}\p{Ll}{1,})*(?!\p{L})/gu,
    '[nome]',
  );

  return text.slice(0, MAX_QUESTION_CHARS);
}

function invalidArgument(message) {
  const err = new Error(message);
  err.code = 'invalid-argument';
  return err;
}

function enumOrNull(value, allowed) {
  return typeof value === 'string' && allowed.includes(value) ? value : null;
}

/**
 * Valida o payload de feedback contra o schema fechado. Campos de telemetria
 * fora da allowlist viram null (mesma filosofia da Fase A: cliente não
 * injeta classificação); veredito/motivo inválidos são erro de argumento.
 */
function validateCopilotFeedback(data = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw invalidArgument('Payload de feedback inválido.');
  }
  const rating = data.rating;
  if (!FEEDBACK_RATINGS.includes(rating)) {
    throw invalidArgument('Veredito de feedback inválido.');
  }

  let reason = null;
  if (rating === 'down') {
    if (!FEEDBACK_REASONS.includes(data.reason)) {
      throw invalidArgument('Motivo de feedback inválido.');
    }
    reason = data.reason;
  }

  // Opt-in é desligado por padrão: só o booleano true explícito autoriza
  // incluir a pergunta (mascarada) para revisão.
  const includeQuestion = data.includeQuestion === true;
  const question = typeof data.question === 'string' ? data.question.trim() : '';
  if (includeQuestion && !question) {
    throw invalidArgument('Pergunta é obrigatória quando o envio para revisão é autorizado.');
  }
  // Entrada aceita até o mesmo limite do chat; o teto de 500 caracteres
  // vale só para o texto mascarado que será persistido (maskQuestion).
  if (question.length > INPUT_LIMITS.MAX_MESSAGE_CHARS) {
    throw invalidArgument('Pergunta excede o tamanho máximo permitido.');
  }

  const deterministicRoute = typeof data.deterministicRoute === 'string'
    && /^[a-z0-9_]{1,60}$/.test(data.deterministicRoute)
    ? data.deterministicRoute
    : null;
  const knownRoute = deterministicRoute ? DETERMINISTIC_ROUTE_INTENT[deterministicRoute] : null;

  return {
    rating,
    reason,
    includeQuestion,
    question,
    deterministicRoute,
    routeTaken: knownRoute?.routeTaken || enumOrNull(data.routeTaken, ROUTES_TAKEN) || (deterministicRoute ? 'planner' : 'gemini'),
    intentDomain: knownRoute?.intentDomain || enumOrNull(data.intentDomain, INTENT_DOMAINS),
    intentKind: knownRoute?.intentKind || enumOrNull(data.intentKind, INTENT_KINDS),
    fallbackReason: knownRoute?.fallbackReason ?? enumOrNull(data.fallbackReason, FALLBACK_REASONS),
    chipId: sanitizeChipId(data.chipId),
  };
}

function createCopilotFeedbackHandler(deps = {}) {
  const { db, firestore: firestoreHelpers = null, now = () => new Date() } = deps;

  return async function handleCopilotFeedback(request) {
    const callerUid = request?.auth?.uid;
    if (!callerUid) {
      const err = new Error('É necessário estar autenticado.');
      err.code = 'unauthenticated';
      throw err;
    }
    if (!db) {
      const err = new Error('Serviço de feedback indisponível.');
      err.code = 'unavailable';
      throw err;
    }

    const callerProfile = request?.authProfile
      || (await db.doc(`userProfiles/${callerUid}`).get().then((d) => (d.exists ? d.data() : null)));
    const scope = getCallerScope(callerUid, callerProfile);
    validateAiAccess(scope);

    const validated = validateCopilotFeedback(request.data || {});
    const createdAtDate = now();
    const expiresAtDate = new Date(createdAtDate.getTime() + FEEDBACK_TTL_DAYS * 24 * 60 * 60 * 1000);

    // Rate limit simples por usuário: bucket horário em documento próprio,
    // incrementado em transação (padrão dos buckets da Alexa).
    const hourBucket = createdAtDate.toISOString().slice(0, 13);
    const rateRef = db.doc(`${RATE_LIMIT_COLLECTION}/${callerUid}_${hourBucket}`);
    await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(rateRef);
      const count = snap.exists ? Number(snap.data()?.count || 0) : 0;
      if (count >= RATE_LIMIT_PER_HOUR) {
        const err = new Error('Muitos feedbacks enviados. Tente novamente em instantes.');
        err.code = 'resource-exhausted';
        throw err;
      }
      transaction.set(rateRef, {
        uid: callerUid,
        count: count + 1,
        expiresAt: toTimestamp(new Date(createdAtDate.getTime() + 2 * 60 * 60 * 1000), firestoreHelpers),
        updatedAt: serverTimestamp(firestoreHelpers),
      }, { merge: true });
    });

    const tenantScope = scope.tenantId || scope.ownerId || scope.uid;
    const doc = {
      tenantId: tenantScope,
      uid: callerUid,
      rating: validated.rating,
      reason: validated.reason,
      routeTaken: validated.routeTaken,
      deterministicRoute: validated.deterministicRoute,
      intentDomain: validated.intentDomain,
      intentKind: validated.intentKind,
      fallbackReason: validated.fallbackReason,
      chipId: validated.chipId,
      // Hash agrupável só quando há pergunta no payload (o cliente só a
      // envia com opt-in) e salt configurado; sem salt, null por desenho.
      questionHash: validated.question
        ? questionHash(validated.question, {
          salt: process.env.COPILOT_TELEMETRY_SALT || null,
          tenantScope,
        })
        : null,
      questionMasked: validated.includeQuestion ? maskQuestion(validated.question) : null,
      copilotVersion: typeof process.env.COPILOT_VERSION === 'string' && process.env.COPILOT_VERSION
        ? process.env.COPILOT_VERSION
        : 'fase-b',
      status: 'new',
      resolutionPr: null,
      createdAt: serverTimestamp(firestoreHelpers),
      expiresAt: toTimestamp(expiresAtDate, firestoreHelpers),
    };

    const ref = await db.collection(FEEDBACK_COLLECTION).add(doc);
    return { success: true, feedbackId: ref?.id || null };
  };
}

module.exports = {
  FEEDBACK_RATINGS,
  FEEDBACK_REASONS,
  FEEDBACK_COLLECTION,
  RATE_LIMIT_COLLECTION,
  FEEDBACK_TTL_DAYS,
  RATE_LIMIT_PER_HOUR,
  MAX_QUESTION_CHARS,
  DETERMINISTIC_ROUTE_INTENT,
  maskQuestion,
  validateCopilotFeedback,
  createCopilotFeedbackHandler,
};
