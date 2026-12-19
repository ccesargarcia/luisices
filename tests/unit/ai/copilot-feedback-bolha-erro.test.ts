import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildErrorFeedbackContext,
  feedbackFallbackReasonForErrorCode,
} from '../../../src/app/utils/copilotFeedback';

const {
  validateCopilotFeedback,
  createCopilotFeedbackHandler,
} = require('../../../functions/ai/feedback');

// ─── Regressão do bug relatado em 19/12/2026 ────────────────────────────────
// A bolha de erro/indisponibilidade do Copiloto ("O Copiloto não conseguiu
// responder agora — o serviço de IA está lento ou indisponível...") não
// mostrava os botões de feedback da Fase B: a renderização excluía as
// mensagens `assistant-err-` e a bolha nem carregava feedbackContext. Era
// justamente o caso do motivo "lento" — e a pergunta de teste com PII
// fictícia do usuário caiu nesse erro e ficou sem como votar com opt-in.

describe('buildErrorFeedbackContext', () => {
  it('carrega a pergunta da troca, rota erro e chip de origem', () => {
    const ctx = buildErrorFeedbackContext({
      question: 'qual o histórico da Ana Teste?',
      chipId: 'pedidos_risco_atraso',
      errorCode: 'deadline-exceeded',
    });
    expect(ctx.question).toBe('qual o histórico da Ana Teste?');
    expect(ctx.routeTaken).toBe('erro');
    expect(ctx.deterministicRoute).toBeNull();
    expect(ctx.chipId).toBe('pedidos_risco_atraso');
    expect(ctx.fallbackReason).toBe('erro_modelo');
  });

  it('mapeia códigos de indisponibilidade/cota do modelo para erro_modelo', () => {
    expect(feedbackFallbackReasonForErrorCode('deadline-exceeded')).toBe('erro_modelo');
    expect(feedbackFallbackReasonForErrorCode('unavailable')).toBe('erro_modelo');
    expect(feedbackFallbackReasonForErrorCode('resource-exhausted')).toBe('erro_modelo');
  });

  it('mapeia permission-denied para permissao (espelha a telemetria)', () => {
    expect(feedbackFallbackReasonForErrorCode('permission-denied')).toBe('permissao');
  });

  it('normaliza códigos com prefixo functions/ do callable GCP (achado Codex)', () => {
    expect(feedbackFallbackReasonForErrorCode('functions/deadline-exceeded')).toBe('erro_modelo');
    expect(feedbackFallbackReasonForErrorCode('functions/unavailable')).toBe('erro_modelo');
    expect(feedbackFallbackReasonForErrorCode('functions/resource-exhausted')).toBe('erro_modelo');
    expect(feedbackFallbackReasonForErrorCode('functions/permission-denied')).toBe('permissao');
    expect(feedbackFallbackReasonForErrorCode('functions/internal')).toBeNull();
    const ctx = buildErrorFeedbackContext({
      question: 'pergunta livre',
      errorCode: 'functions/deadline-exceeded',
    });
    expect(ctx.fallbackReason).toBe('erro_modelo');
  });

  it('código desconhecido ou ausente vira null honesto, sem inventar motivo', () => {
    expect(feedbackFallbackReasonForErrorCode('invalid-argument')).toBeNull();
    expect(feedbackFallbackReasonForErrorCode('unauthenticated')).toBeNull();
    expect(feedbackFallbackReasonForErrorCode('internal')).toBeNull();
    expect(feedbackFallbackReasonForErrorCode(null)).toBeNull();
    expect(feedbackFallbackReasonForErrorCode(undefined)).toBeNull();
    const ctx = buildErrorFeedbackContext({ question: 'oi', errorCode: null });
    expect(ctx.fallbackReason).toBeNull();
    expect(ctx.chipId).toBeNull();
  });
});

describe('payload do feedback da bolha de erro no backend (allowlist da Fase B)', () => {
  it('👎 lento com contexto de erro preserva routeTaken erro e fallbackReason erro_modelo', () => {
    const v = validateCopilotFeedback({
      rating: 'down',
      reason: 'lento',
      routeTaken: 'erro',
      fallbackReason: 'erro_modelo',
    });
    expect(v.routeTaken).toBe('erro');
    expect(v.fallbackReason).toBe('erro_modelo');
    expect(v.reason).toBe('lento');
  });

  it('fallbackReason fora da allowlist (ex.: unavailable cru) vira null no backend', () => {
    const v = validateCopilotFeedback({
      rating: 'down',
      reason: 'lento',
      routeTaken: 'erro',
      fallbackReason: 'unavailable',
    });
    expect(v.routeTaken).toBe('erro');
    expect(v.fallbackReason).toBeNull();
  });

  it('👎 com opt-in na bolha de erro grava só a pergunta mascarada, com rota erro', async () => {
    const added: any[] = [];
    const db = {
      doc: (path: string) => ({ __path: path }),
      collection: (_name: string) => ({
        add: async (doc: any) => {
          added.push(doc);
          return { id: 'fb-erro-1' };
        },
      }),
      runTransaction: async (fn: any) => fn({
        get: async () => ({ exists: false, data: () => null }),
        set: () => {},
      }),
    };
    const handler = createCopilotFeedbackHandler({
      db,
      firestore: {
        FieldValue: { serverTimestamp: () => 'SERVER_TS' },
        Timestamp: { fromDate: (d: Date) => ({ __fromDate: d }) },
      },
    });
    const result = await handler({
      auth: { uid: 'admin-1' },
      authProfile: { role: 'admin', active: true },
      data: {
        rating: 'down',
        reason: 'lento',
        includeQuestion: true,
        question: 'A cliente Ana Teste, do telefone 11 98888-7777, pediu um orçamento de R$ 350,00. O que falta para concluir o pedido dela?',
        routeTaken: 'erro',
        fallbackReason: 'erro_modelo',
      },
    });
    expect(result.success).toBe(true);
    expect(added).toHaveLength(1);
    const doc = added[0];
    expect(doc.rating).toBe('down');
    expect(doc.reason).toBe('lento');
    expect(doc.routeTaken).toBe('erro');
    expect(doc.fallbackReason).toBe('erro_modelo');
    expect(doc.questionMasked).toContain('[telefone]');
    expect(doc.questionMasked).toContain('[valor]');
    expect(doc.questionMasked).not.toContain('98888');
    expect(doc.questionMasked).not.toContain('350');
    expect(doc.questionMasked).not.toContain('Ana Teste');
  });
});

describe('AiCopilotSheet: feedback presente na bolha de erro', () => {
  const source = readFileSync(
    new URL('../../../src/app/components/AiCopilotSheet.tsx', import.meta.url),
    'utf8',
  );

  it('a renderização do feedback não exclui mais as mensagens assistant-err-', () => {
    expect(source).not.toContain("!msg.id.startsWith('assistant-err-') && msg.feedbackContext");
    expect(source).toContain("msg.id !== 'init-1' && msg.feedbackContext");
  });

  it('a bolha de erro nasce com feedbackContext da pergunta que falhou', () => {
    expect(source).toContain('buildErrorFeedbackContext({');
    expect(source).toContain('question: finalMessageText');
  });

  it('o envio do feedback carrega routeTaken/fallbackReason do contexto', () => {
    expect(source).toContain('routeTaken: msg.feedbackContext?.routeTaken || null');
    expect(source).toContain('fallbackReason: msg.feedbackContext?.fallbackReason || null');
  });

  it('retry e chips da bolha de erro continuam intactos', () => {
    expect(source).toContain('Tentar de novo');
    expect(source).toContain('COPILOT_DETERMINISTIC_SUGGESTIONS.map');
    expect(source).toContain('lastFailure && msg.id === lastFailure.errorId');
  });
});
