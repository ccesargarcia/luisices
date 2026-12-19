import { describe, expect, it, vi } from 'vitest';

// @ts-ignore - script .mjs sem tipos, núcleo puro do relatório
import {
  parseFeedbacks,
  sanitizeFeedback,
  buildReviewQueue,
  summarizeFeedbacks,
  formatReviewReport,
  validateDecision,
  applyDecision,
  suggestProposal,
} from '../../../scripts/copilot-review-report.mjs';

const events = [
  { event: 'copilot_chat', routeTaken: 'faq', intentDomain: 'ajuda', intentKind: 'ajuda', fallbackReason: null, chipId: 'alexa_criar_pedidos', status: 'success' },
  { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: 'pedidos_risco_atraso', questionHash: 'abc123abc123abcd', status: 'success' },
  { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: 'pedidos_risco_atraso', questionHash: 'abc123abc123abcd', status: 'success' },
  { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: null, questionHash: 'abc123abc123abcd', status: 'success' },
  { event: 'copilot_chat', routeTaken: 'erro', intentDomain: 'financeiro', intentKind: 'analise', fallbackReason: 'erro_modelo', chipId: null, status: 'error', errorCode: 'deadline-exceeded' },
  { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'sem_rota', chipId: null, questionHash: 'def456def456defa', status: 'success' },
];

const feedbacks = [
  {
    id: 'fb-1', rating: 'down', reason: 'nao_respondeu', routeTaken: 'gemini',
    intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: 'pedidos_risco_atraso',
    questionMasked: 'quais pedidos da cliente [nome] correm risco?', questionHash: 'abc123abc123abcd',
    status: 'new', resolutionPr: null, uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    id: 'fb-2', rating: 'down', reason: 'lento', routeTaken: 'gemini',
    intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', chipId: null,
    questionMasked: null, questionHash: null, status: 'new', resolutionPr: null,
    uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    id: 'fb-3', rating: 'down', reason: 'resposta_errada', routeTaken: 'gemini',
    intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'sem_rota', chipId: null,
    questionMasked: 'histórico da cliente [nome]', questionHash: 'def456def456defa',
    status: 'triaged', resolutionPr: null, uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
  {
    id: 'fb-4', rating: 'up', reason: null, routeTaken: 'erro',
    intentDomain: 'financeiro', intentKind: 'analise', fallbackReason: 'erro_modelo', chipId: null,
    questionMasked: null, questionHash: null, status: 'promoted', resolutionPr: 366,
    uid: 'segredo-uid', tenantId: 'segredo-tenant',
  },
];

describe('Fase C: fila de revisão do Copiloto', () => {
  it('parseia feedbacks de NDJSON/array e remove uid/tenantId de qualquer saída', () => {
    const parsed = parseFeedbacks(JSON.stringify(feedbacks));
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).not.toHaveProperty('uid');
    expect(parsed[0]).not.toHaveProperty('tenantId');
    const ndjson = parseFeedbacks(feedbacks.map((f) => JSON.stringify(f)).join('\n'));
    expect(ndjson).toHaveLength(4);
    expect(sanitizeFeedback({ rating: 'down' })).toBeNull(); // sem id, sem documento
    const report = formatReviewReport({ events, feedbacks: parsed });
    expect(report).not.toContain('segredo-uid');
    expect(report).not.toContain('segredo-tenant');
  });

  it('agrupa gaps e feedbacks e ordena por feedback negativo × frequência', () => {
    const queue = buildReviewQueue(events, feedbacks.map(sanitizeFeedback));
    // pedidos/analise: 3 ocorrências × 2 negativos = prioridade 8 (2×(3+1))
    expect(queue[0]).toMatchObject({
      intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota',
      occurrences: 3, negativeFeedbacks: 2, geminiPct: 100, errorPct: 0,
      chipId: 'pedidos_risco_atraso',
    });
    expect(queue[0].examples).toEqual([
      { id: 'fb-1', questionMasked: 'quais pedidos da cliente [nome] correm risco?' },
    ]);
    const erro = queue.find((g) => g.fallbackReason === 'erro_modelo');
    expect(erro).toMatchObject({ occurrences: 1, errorPct: 100, geminiPct: 0, positiveFeedbacks: 1 });
    const clientes = queue.find((g) => g.intentDomain === 'clientes');
    expect(clientes).toMatchObject({ occurrences: 1, negativeFeedbacks: 1 });
    expect(clientes.examples[0].questionMasked).toContain('[nome]');
  });

  it('proposta segue os limiares da seção 6 e o formato 3.8 sai completo', () => {
    expect(suggestProposal({ intentDomain: 'pedidos', intentKind: 'lista', fallbackReason: 'sem_rota', occurrences: 5, negativeFeedbacks: 0, chipId: null })).toContain('Planner');
    expect(suggestProposal({ intentDomain: 'lojinha', intentKind: 'ajuda', fallbackReason: 'sem_rota', occurrences: 3, negativeFeedbacks: 0, chipId: null })).toContain('FAQ versionada');
    expect(suggestProposal({ intentDomain: 'pedidos', intentKind: 'analise', fallbackReason: 'sem_rota', occurrences: 2, negativeFeedbacks: 0, chipId: null })).toContain('Continuar no Gemini');
    expect(suggestProposal({ intentDomain: 'financeiro', intentKind: 'analise', fallbackReason: 'erro_modelo', occurrences: 9, negativeFeedbacks: 3, chipId: null })).toContain('monitorar o erro do provedor');

    const report = formatReviewReport({ events, feedbacks: feedbacks.map(sanitizeFeedback) });
    expect(report).toContain('Gap: pedidos/analise — sem_rota (chip: pedidos_risco_atraso)');
    expect(report).toContain('Feedbacks negativos: **2**');
    expect(report).toContain('quais pedidos da cliente [nome] correm risco?');
    expect(report).toContain('Decisão: [ ] promover [ ] adiar [ ] descartar');
    expect(report).toContain('| new | 2 |');
    expect(report).toContain('| triaged | 1 |');
    expect(report).toContain('| promoted | 1 |');
    expect(report).toContain('gemini + nao_respondeu + pedidos');
  });

  it('feedback real do Gemini (intenção null) correlaciona pelo questionHash/chip, não cai no grupo genérico', () => {
    // Regressão do review do PR #370: functions/ai/feedback.js grava
    // intentDomain/intentKind/fallbackReason null no caminho Gemini.
    const geminiFeedback = {
      id: 'fb-real', rating: 'down', reason: 'lento', routeTaken: 'gemini',
      intentDomain: null, intentKind: null, fallbackReason: null, chipId: null,
      questionMasked: 'quais pedidos correm risco?', questionHash: 'abc123abc123abcd',
      status: 'new', resolutionPr: null,
    };
    const queue = buildReviewQueue(events, [sanitizeFeedback(geminiFeedback)]);
    const pedidos = queue.find((g: any) => g.intentDomain === 'pedidos');
    expect(pedidos.negativeFeedbacks).toBe(1);
    expect(pedidos.examples[0]).toMatchObject({ id: 'fb-real' });
    expect(queue.find((g: any) => g.intentDomain === 'outro')).toBeUndefined();

    const chipFeedback = { ...geminiFeedback, id: 'fb-chip', questionHash: null, chipId: 'pedidos_risco_atraso' };
    const queue2 = buildReviewQueue(events, [sanitizeFeedback(chipFeedback)]);
    expect(queue2.find((g: any) => g.intentDomain === 'pedidos').negativeFeedbacks).toBe(1);
  });

  it('correlação preserva o fallbackReason conhecido do feedback (erro não vira sem_rota)', () => {
    // Regressão do 2º review do PR #370: mesma pergunta com sucesso no
    // Gemini e erro do provedor — o feedback da bolha de erro carrega
    // fallbackReason erro_modelo e não pode ser reclassificado.
    const mixedEvents = [
      { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'sem_rota', chipId: null, questionHash: 'hash-misto', status: 'success' },
      { event: 'copilot_chat', routeTaken: 'erro', intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'erro_modelo', chipId: null, questionHash: 'hash-misto', status: 'error', errorCode: 'deadline-exceeded' },
    ];
    const errorFeedback = {
      id: 'fb-erro', rating: 'down', reason: 'lento', routeTaken: 'erro',
      intentDomain: null, intentKind: null, fallbackReason: 'erro_modelo', chipId: null,
      questionMasked: 'histórico da cliente [nome]', questionHash: 'hash-misto',
      status: 'new', resolutionPr: null,
    };
    const queue = buildReviewQueue(mixedEvents, [sanitizeFeedback(errorFeedback)]);
    const erroGroup = queue.find((g: any) => g.fallbackReason === 'erro_modelo');
    expect(erroGroup.negativeFeedbacks).toBe(1);
    expect(erroGroup.examples[0]).toMatchObject({ id: 'fb-erro' });
    const geminiGroup = queue.find((g: any) => g.fallbackReason === 'sem_rota');
    expect(geminiGroup.negativeFeedbacks).toBe(0);
  });

  it('correlação respeita a rota conhecida: voto em resposta do Gemini não cai no grupo de erro', () => {
    // Regressão do 3º review do PR #370: erro primeiro nos logs não pode
    // capturar o feedback da resposta bem-sucedida da mesma pergunta.
    const errorFirst = [
      { event: 'copilot_chat', routeTaken: 'erro', intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'erro_modelo', chipId: null, questionHash: 'hash-misto', status: 'error', errorCode: 'deadline-exceeded' },
      { event: 'copilot_chat', routeTaken: 'gemini', intentDomain: 'clientes', intentKind: 'consulta', fallbackReason: 'sem_rota', chipId: null, questionHash: 'hash-misto', status: 'success' },
    ];
    const answerFeedback = {
      id: 'fb-resposta', rating: 'down', reason: 'resposta_errada', routeTaken: 'gemini',
      intentDomain: null, intentKind: null, fallbackReason: null, chipId: null,
      questionMasked: null, questionHash: 'hash-misto', status: 'new', resolutionPr: null,
    };
    const queue = buildReviewQueue(errorFirst, [sanitizeFeedback(answerFeedback)]);
    expect(queue.find((g: any) => g.fallbackReason === 'sem_rota').negativeFeedbacks).toBe(1);
    expect(queue.find((g: any) => g.fallbackReason === 'erro_modelo').negativeFeedbacks).toBe(0);
  });

  it('decodifica documento no formato REST do Firestore antes da allowlist', () => {
    // Regressão do 3º review do PR #370: fields tipados não podem virar null.
    const restDoc = {
      name: 'projects/luisices-dev/databases/(default)/documents/copilotFeedback/rest-id-1',
      fields: {
        rating: { stringValue: 'down' },
        reason: { stringValue: 'lento' },
        routeTaken: { stringValue: 'erro' },
        intentDomain: { stringValue: 'clientes' },
        intentKind: { stringValue: 'consulta' },
        fallbackReason: { stringValue: 'erro_modelo' },
        questionMasked: { stringValue: 'histórico da cliente [nome]' },
        questionHash: { nullValue: null },
        status: { stringValue: 'triaged' },
        resolutionPr: { integerValue: '370' },
        uid: { stringValue: 'segredo-uid' },
      },
    };
    const clean = sanitizeFeedback(restDoc);
    expect(clean).toMatchObject({
      id: 'rest-id-1', rating: 'down', reason: 'lento', routeTaken: 'erro',
      intentDomain: 'clientes', status: 'triaged', resolutionPr: 370,
    });
    expect(clean).not.toHaveProperty('uid');
    const parsed = parseFeedbacks(JSON.stringify({ documents: [restDoc] }));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 'rest-id-1', rating: 'down', status: 'triaged' });
  });

  it('relatório imprime os ids de feedback do grupo mesmo sem opt-in (fluxo --decide)', () => {
    const report = formatReviewReport({ events, feedbacks: feedbacks.map(sanitizeFeedback) });
    // fb-2 é 👎 sem opt-in (sem exemplo mascarado) e mesmo assim o id sai.
    expect(report).toContain('Feedbacks do grupo (ids para `--decide`): `fb-1`, `fb-2`');
    expect(report).toContain('`fb-3`');
  });

  it('resumo de feedback conta por status e por rota+motivo+domínio', () => {
    const summary = summarizeFeedbacks(feedbacks.map(sanitizeFeedback));
    expect(summary.total).toBe(4);
    expect(summary.byStatus).toMatchObject({ new: 2, triaged: 1, promoted: 1, discarded: 0 });
    expect(summary.byRouteReasonDomain[0]).toMatchObject({ count: 1 });
  });

  it('modo decisão: valida status por allowlist e resolutionPr é opcional', () => {
    expect(validateDecision({ feedbackId: 'fb-1', status: 'triaged' })).toEqual({
      feedbackId: 'fb-1', status: 'triaged', resolutionPr: null,
    });
    expect(validateDecision({ feedbackId: 'fb-1', status: 'promoted', pr: '370' })).toEqual({
      feedbackId: 'fb-1', status: 'promoted', resolutionPr: 370,
    });
    expect(() => validateDecision({ feedbackId: 'fb-1', status: 'new' })).toThrow(/--status inválido/);
    expect(() => validateDecision({ feedbackId: 'fb-1', status: 'apagado' })).toThrow(/--status inválido/);
    expect(() => validateDecision({ feedbackId: 'fb-1', status: 'promoted', pr: 'abc' })).toThrow(/--pr inválido/);
    expect(() => validateDecision({ feedbackId: '', status: 'triaged' })).toThrow(/--decide exige/);
  });

  it('modo decisão escreve SOMENTE status e resolutionPr; modo relatório não escreve nada', async () => {
    const update = vi.fn(async () => {});
    const fakeDb = {
      collection: vi.fn((name: string) => ({
        doc: (id: string) => ({ update, __name: name, __id: id }),
      })),
    };
    const result = await applyDecision(fakeDb as any, { feedbackId: 'fb-9', status: 'discarded', pr: null });
    expect(result).toEqual({ feedbackId: 'fb-9', status: 'discarded', resolutionPr: null });
    expect(fakeDb.collection).toHaveBeenCalledWith('copilotFeedback');
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ status: 'discarded', resolutionPr: null });
    expect(Object.keys(update.mock.calls[0][0])).toEqual(['status', 'resolutionPr']);

    // Relatório é puro: gerar a fila não recebe db nem chama escrita alguma.
    const writesBefore = update.mock.calls.length;
    formatReviewReport({ events, feedbacks: feedbacks.map(sanitizeFeedback) });
    buildReviewQueue(events, feedbacks.map(sanitizeFeedback));
    expect(update.mock.calls.length).toBe(writesBefore);
  });
});
