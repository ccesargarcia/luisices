import { describe, expect, it, vi, afterEach } from 'vitest';

const {
  maskQuestion,
  validateCopilotFeedback,
  createCopilotFeedbackHandler,
  FEEDBACK_TTL_DAYS,
} = require('../../../functions/ai/feedback');
const { questionHash } = require('../../../functions/ai/telemetryIntent');

// ─── Mascaramento de PII (backend) ──────────────────────────────────────────

describe('maskQuestion', () => {
  it('remove e-mail', () => {
    expect(maskQuestion('manda para maria@exemplo.com o resumo'))
      .toBe('manda para [email] o resumo');
  });

  it('remove telefone formatado com DDD e +55', () => {
    expect(maskQuestion('liga no +55 (11) 98765-4321 hoje')).toContain('[telefone]');
    expect(maskQuestion('liga no +55 (11) 98765-4321 hoje')).not.toContain('98765');
    expect(maskQuestion('whats (21) 97654-3210')).toContain('[telefone]');
  });

  it('remove CPF e CNPJ formatados', () => {
    expect(maskQuestion('cpf 123.456.789-09 da cliente')).toContain('[documento]');
    expect(maskQuestion('cnpj 12.345.678/0001-90 da loja')).toContain('[documento]');
  });

  it('remove sequência longa de dígitos (documento sem formatação)', () => {
    expect(maskQuestion('documento 12345678909 registrado')).toContain('[documento]');
  });

  it('remove valores monetários', () => {
    expect(maskQuestion('pedido de R$ 1.234,56 atrasado')).toContain('[valor]');
    expect(maskQuestion('pedido de R$ 1.234,56 atrasado')).not.toContain('1.234');
    expect(maskQuestion('sinal de R$ 250 pendente')).toContain('[valor]');
  });

  it('remove nome próprio detectável em sequência capitalizada', () => {
    const masked = maskQuestion('qual o histórico da Maria Silva?');
    expect(masked).toContain('[nome]');
    expect(masked).not.toContain('Maria');
    expect(masked).not.toContain('Silva');
  });

  it('remove nome próprio em caixa alta (regressão Codex)', () => {
    const masked = maskQuestion('qual o histórico da ANA SILVA?');
    expect(masked).toContain('[nome]');
    expect(masked).not.toContain('ANA');
    expect(masked).not.toContain('SILVA');
    expect(maskQuestion('pedido da MARIA DA SILVA atrasou')).toContain('[nome]');
  });

  it('remove valor monetário sem separador de milhar por completo (regressão Codex)', () => {
    expect(maskQuestion('pedido de R$ 1250,00 atrasado')).toBe('pedido de [valor] atrasado');
    expect(maskQuestion('sinal de R$ 12345,67 pendente')).toBe('sinal de [valor] pendente');
  });

  it('remove nome começando com letra acentuada (regressão Codex)', () => {
    const masked = maskQuestion('qual o histórico da Ângela Souza?');
    expect(masked).toContain('[nome]');
    expect(masked).not.toContain('Ângela');
    expect(masked).not.toContain('Souza');
    expect(maskQuestion('resumo da Érica Prado, por favor')).toContain('[nome]');
  });

  it('remove telefone local sem DDD (regressão Codex)', () => {
    expect(maskQuestion('liga no 98765-4321 hoje')).toContain('[telefone]');
    expect(maskQuestion('liga no 98765-4321 hoje')).not.toContain('98765');
    expect(maskQuestion('fixo 3456-7890 da loja')).toContain('[telefone]');
  });

  it('não mascara pergunta comum sem PII', () => {
    expect(maskQuestion('quais pedidos estão atrasados?'))
      .toBe('quais pedidos estão atrasados?');
  });

  it('limita o tamanho da pergunta mascarada', () => {
    const masked = maskQuestion(`pergunta ${'x'.repeat(900)}`);
    expect(masked.length).toBeLessThanOrEqual(500);
  });
});

// ─── Schema fechado ─────────────────────────────────────────────────────────

describe('validateCopilotFeedback', () => {
  it('aceita 👍 simples sem motivo', () => {
    const v = validateCopilotFeedback({ rating: 'up' });
    expect(v.rating).toBe('up');
    expect(v.reason).toBeNull();
    expect(v.includeQuestion).toBe(false);
  });

  it('opt-in é desligado por padrão e só liga com true explícito', () => {
    expect(validateCopilotFeedback({ rating: 'up' }).includeQuestion).toBe(false);
    expect(validateCopilotFeedback({ rating: 'up', includeQuestion: 'true' }).includeQuestion).toBe(false);
    expect(validateCopilotFeedback({ rating: 'down', reason: 'outro', includeQuestion: true, question: 'oi' }).includeQuestion).toBe(true);
  });

  it('rejeita veredito fora da allowlist', () => {
    expect(() => validateCopilotFeedback({ rating: 'meh' })).toThrowError(/Veredito/);
    expect(() => validateCopilotFeedback({})).toThrowError(/Veredito/);
  });

  it('👎 exige motivo da allowlist', () => {
    expect(() => validateCopilotFeedback({ rating: 'down' })).toThrowError(/Motivo/);
    expect(() => validateCopilotFeedback({ rating: 'down', reason: 'foi mal' })).toThrowError(/Motivo/);
    expect(validateCopilotFeedback({ rating: 'down', reason: 'lento' }).reason).toBe('lento');
  });

  it('aceita pergunta até o limite do chat (4000) e persiste mascarada em até 500 (regressão Codex)', async () => {
    const longQuestion = `quais pedidos estão atrasados? ${'detalhe '.repeat(400)}`;
    expect(longQuestion.length).toBeGreaterThan(2000);
    expect(longQuestion.length).toBeLessThanOrEqual(4000);
    const v = validateCopilotFeedback({
      rating: 'down', reason: 'outro', includeQuestion: true, question: longQuestion,
    });
    expect(v.includeQuestion).toBe(true);

    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    await handler(adminRequest({
      rating: 'down', reason: 'outro', includeQuestion: true, question: longQuestion,
    }));
    expect(added[0].questionMasked.length).toBeLessThanOrEqual(500);
  });

  it('opt-in sem pergunta é rejeitado', () => {
    expect(() => validateCopilotFeedback({ rating: 'down', reason: 'outro', includeQuestion: true }))
      .toThrowError(/Pergunta/);
  });

  it('metadados forjados fora da allowlist viram null, sem injetar classificação', () => {
    const v = validateCopilotFeedback({
      rating: 'up',
      routeTaken: 'rota-inventada',
      intentDomain: 'dominio-inventado',
      chipId: 'chip-inventado',
    });
    expect(v.routeTaken).toBe('gemini');
    expect(v.intentDomain).toBeNull();
    expect(v.chipId).toBeNull();
  });

  it('rota determinística conhecida deriva rota/intenção no backend', () => {
    const v = validateCopilotFeedback({ rating: 'up', deterministicRoute: 'alexa_help' });
    expect(v.routeTaken).toBe('faq');
    expect(v.intentDomain).toBe('ajuda');
  });
});

// ─── Handler com Firestore fake ─────────────────────────────────────────────

function makeFakeDb() {
  const added: any[] = [];
  const rateDocs = new Map<string, any>();
  const db = {
    doc: vi.fn((path: string) => ({ __path: path })),
    collection: vi.fn((_name: string) => ({
      add: vi.fn(async (doc: any) => {
        added.push(doc);
        return { id: `fb-${added.length}` };
      }),
    })),
    runTransaction: vi.fn(async (fn: any) => {
      const tx = {
        get: vi.fn(async (ref: any) => ({
          exists: rateDocs.has(ref.__path),
          data: () => rateDocs.get(ref.__path),
        })),
        set: vi.fn((ref: any, data: any) => {
          rateDocs.set(ref.__path, data);
        }),
      };
      return fn(tx);
    }),
  };
  return { db, added, rateDocs };
}

const firestoreFake = {
  FieldValue: { serverTimestamp: () => 'SERVER_TS' },
  Timestamp: { fromDate: (d: Date) => ({ __fromDate: d }) },
};

const adminRequest = (data: any) => ({
  auth: { uid: 'admin-1' },
  authProfile: { role: 'admin', active: true },
  data,
});

describe('createCopilotFeedbackHandler', () => {
  afterEach(() => {
    delete process.env.COPILOT_TELEMETRY_SALT;
  });

  it('👍 grava só metadados, com TTL de 180 dias e sem pergunta', async () => {
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({
      db,
      firestore: firestoreFake,
      now: () => new Date('2026-12-19T15:00:00.000Z'),
    });
    const result = await handler(adminRequest({ rating: 'up', deterministicRoute: 'daily_briefing' }));
    expect(result.success).toBe(true);
    expect(added).toHaveLength(1);
    const doc = added[0];
    expect(doc.rating).toBe('up');
    expect(doc.questionMasked).toBeNull();
    expect(doc.questionHash).toBeNull();
    expect(doc.routeTaken).toBe('planner');
    const expires = (doc.expiresAt as any).__fromDate as Date;
    expect(expires.getTime() - new Date('2026-12-19T15:00:00.000Z').getTime())
      .toBe(FEEDBACK_TTL_DAYS * 24 * 60 * 60 * 1000);
    expect(JSON.stringify(doc)).not.toContain('reply');
  });

  it('👎 sem opt-in não grava pergunta mesmo se o cliente enviar texto', async () => {
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    await handler(adminRequest({
      rating: 'down',
      reason: 'resposta_errada',
      question: 'qual o histórico da Maria Silva?',
    }));
    expect(added[0].questionMasked).toBeNull();
    expect(JSON.stringify(added[0])).not.toContain('Maria');
  });

  it('👎 com opt-in grava somente a pergunta mascarada pelo backend', async () => {
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    await handler(adminRequest({
      rating: 'down',
      reason: 'nao_entendeu',
      includeQuestion: true,
      question: 'qual o histórico da Maria Silva? tel (11) 98765-4321 valor R$ 250,00',
    }));
    const masked = added[0].questionMasked as string;
    expect(masked).toContain('[nome]');
    expect(masked).toContain('[telefone]');
    expect(masked).toContain('[valor]');
    expect(masked).not.toContain('Maria');
    expect(masked).not.toContain('98765');
    expect(masked).not.toContain('250');
  });

  it('👎 com opt-in e nome em caixa alta grava mascarado (regressão Codex)', async () => {
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    await handler(adminRequest({
      rating: 'down',
      reason: 'resposta_errada',
      includeQuestion: true,
      question: 'qual o histórico da ANA SILVA?',
    }));
    expect(added[0].questionMasked).toContain('[nome]');
    expect(added[0].questionMasked).not.toContain('ANA');
    expect(added[0].questionMasked).not.toContain('SILVA');
  });

  it('👎 com opt-in grava mascarado nome acentuado e telefone sem DDD (regressão Codex)', async () => {
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    await handler(adminRequest({
      rating: 'down',
      reason: 'nao_entendeu',
      includeQuestion: true,
      question: 'qual o histórico da Ângela Souza? liga no 98765-4321',
    }));
    expect(added[0].questionMasked).toContain('[nome]');
    expect(added[0].questionMasked).toContain('[telefone]');
    expect(added[0].questionMasked).not.toContain('Ângela');
    expect(added[0].questionMasked).not.toContain('98765');
  });

  it('questionHash aparece com salt configurado e some sem salt', async () => {
    process.env.COPILOT_TELEMETRY_SALT = 'salt-de-teste-com-mais-de-16-chars';
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    const question = 'quais pedidos estão atrasados?';
    await handler(adminRequest({
      rating: 'down', reason: 'outro', includeQuestion: true, question,
    }));
    expect(added[0].questionHash).toBe(
      questionHash(question, { salt: process.env.COPILOT_TELEMETRY_SALT, tenantScope: 'admin-1' }),
    );

    delete process.env.COPILOT_TELEMETRY_SALT;
    const second = makeFakeDb();
    const handler2 = createCopilotFeedbackHandler({ db: second.db, firestore: firestoreFake });
    await handler2(adminRequest({
      rating: 'down', reason: 'outro', includeQuestion: true, question,
    }));
    expect(second.added[0].questionHash).toBeNull();
  });

  it('rate limit bloqueia após 30 feedbacks na mesma hora', async () => {
    const { db, added } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({
      db,
      firestore: firestoreFake,
      now: () => new Date('2026-12-19T15:30:00.000Z'),
    });
    for (let i = 0; i < 30; i += 1) {
      await handler(adminRequest({ rating: 'up' }));
    }
    expect(added).toHaveLength(30);
    await expect(handler(adminRequest({ rating: 'up' })))
      .rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  it('sem autenticação rejeita', async () => {
    const { db } = makeFakeDb();
    const handler = createCopilotFeedbackHandler({ db, firestore: firestoreFake });
    await expect(handler({ auth: null, data: { rating: 'up' } }))
      .rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
