/**
 * Contexto de feedback (Fase B) para a bolha de erro do Copiloto.
 *
 * A bolha de erro/indisponibilidade também recebe os botões 👍/👎: é
 * justamente quando o serviço de IA falha que o feedback "lento" mais
 * importa — e sem ele o usuário não conseguia votar com opt-in na
 * pergunta que caiu no erro. O contexto segue o mesmo contrato da
 * telemetria de intenção (functions/ai/telemetryIntent.js): erro vira
 * routeTaken 'erro' e o código do erro é traduzido para o fallbackReason
 * da allowlist do backend. Código desconhecido/ausente vira null honesto
 * — o cliente não inventa classificação; o backend revalida tudo contra
 * as allowlists antes de gravar.
 */

export type CopilotErrorFallbackReason = 'erro_modelo' | 'permissao';

export interface CopilotErrorFeedbackContext {
  question: string;
  deterministicRoute: string | null;
  chipId: string | null;
  routeTaken: 'erro';
  fallbackReason: CopilotErrorFallbackReason | null;
}

/**
 * Espelha classifyIntent (status 'error') da telemetria: deadline,
 * indisponibilidade e cota do modelo são 'erro_modelo'; permissão negada
 * é 'permissao'. Qualquer outro código (validação, autenticação, erro de
 * infraestrutura sem código) não tem motivo de fallback honesto → null.
 */
export function feedbackFallbackReasonForErrorCode(
  errorCode?: string | null,
): CopilotErrorFallbackReason | null {
  // Erros do callable GCP chegam com o prefixo do Firebase
  // ('functions/deadline-exceeded'); os da Vercel vêm sem prefixo.
  // Normaliza antes de comparar, como em aiOperations.ts.
  const code = typeof errorCode === 'string' ? errorCode.replace(/^functions\//, '') : '';
  if (code === 'permission-denied') return 'permissao';
  if (code === 'deadline-exceeded' || code === 'unavailable' || code === 'resource-exhausted') {
    return 'erro_modelo';
  }
  return null;
}

export function buildErrorFeedbackContext({
  question,
  chipId,
  errorCode,
}: {
  question: string;
  chipId?: string | null;
  errorCode?: string | null;
}): CopilotErrorFeedbackContext {
  return {
    question,
    deterministicRoute: null,
    chipId: chipId || null,
    routeTaken: 'erro',
    fallbackReason: feedbackFallbackReasonForErrorCode(errorCode),
  };
}
