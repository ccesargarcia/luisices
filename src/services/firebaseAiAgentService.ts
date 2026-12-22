import { httpsCallable } from 'firebase/functions';
import { auth, functions } from '../lib/firebase';
import { AiOrderDraft, AiWhatsAppDraft, AiPricingEstimate, AiCopilotReference } from '../app/types';
import type { AiCopilotClientContext } from '../app/utils/copilotContext';
import { executeWithGcpFallback, VercelInfraError } from './backendRoutingService';
import { getVercelApiUrl } from '../app/utils/betaHost';

export interface AiAgentChatResponse {
  success: boolean;
  reply: string;
  orderDraft?: AiOrderDraft | null;
  whatsappDraft?: AiWhatsAppDraft | null;
  pricingEstimate?: AiPricingEstimate | null;
  galleryItems?: Array<{
    id: string;
    title: string;
    description?: string;
    imageUrl: string;
    productType?: string;
    customerName?: string;
    orderNumber?: string;
    tags?: string[];
    aiTags?: string[];
  }> | null;
  references?: AiCopilotReference[] | null;
  synthesisUsed?: boolean;
  contextApplied?: boolean;
  deterministicRoute?: string | null;
  modelUsed?: string | null;
  catalogLoaded?: boolean;
}

export type CopilotFeedbackReason =
  | 'resposta_errada'
  | 'dado_desatualizado'
  | 'nao_entendeu'
  | 'lento'
  | 'outro';

export interface CopilotFeedbackPayload {
  rating: 'up' | 'down';
  reason?: CopilotFeedbackReason | null;
  // Opt-in desligado por padrão: a pergunta só é enviada quando o usuário
  // marca explicitamente o envio para revisão (backend mascara antes de
  // gravar; sem opt-in, nenhum texto de pergunta sai neste payload).
  includeQuestion?: boolean;
  question?: string | null;
  deterministicRoute?: string | null;
  chipId?: string | null;
  // Contexto de erro (bolha de indisponibilidade): o backend valida
  // contra as allowlists de telemetria; fora delas, vira null.
  routeTaken?: string | null;
  fallbackReason?: string | null;
}

export class FirebaseAiAgentService {
  /**
   * Executa chamada POST autenticada para uma Vercel Function com mapeamento padronizado de erro/fallback.
   */
  private async postVercelJson<T>(
    path: string,
    body: Record<string, unknown>,
    errorLabel: string,
    options: { signal?: AbortSignal; fallbackOnPayloadTooLarge?: boolean } = {},
  ): Promise<T> {
    const user = auth.currentUser;
    if (!user) throw new Error('Sessão necessária para utilizar este recurso.');
    const idToken = await user.getIdToken();
    const response = await fetch(getVercelApiUrl(path), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      cache: 'no-store',
      body: JSON.stringify(body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      if (
        options.fallbackOnPayloadTooLarge
        && response.status === 413
        && payload?.error?.code === 'vercel-payload-too-large'
      ) {
        throw new VercelInfraError('A solicitação excede 4 MiB no gateway. Reduza a imagem ou habilite o fallback GCP.', 413);
      }
      if (response.status === 504 && payload?.error?.code === 'deadline-exceeded') {
        const err = new Error(payload?.error?.message || `Tempo limite excedido no ${errorLabel}.`);
        Object.assign(err, { code: 'deadline-exceeded', status: response.status });
        throw err;
      }
      if (response.status === 503 && payload?.error?.code === 'unavailable') {
        const err = new Error(payload?.error?.message || `O ${errorLabel} está temporariamente indisponível.`);
        Object.assign(err, { code: 'unavailable', status: response.status });
        throw err;
      }
      if (response.status >= 500) {
        throw new VercelInfraError(`Erro no ${errorLabel} (${response.status}).`, response.status);
      }
      const err = new Error(payload?.error?.message || `Erro no ${errorLabel} (${response.status}).`);
      if (payload?.error?.code) Object.assign(err, { code: payload.error.code });
      Object.assign(err, { status: response.status });
      throw err;
    }
    return payload as T;
  }

  /**
   * Envia uma mensagem para o Copiloto de IA Interno (Cloud Function segura)
   * Suporta texto e envio multimodal de imagem (base64)
   */
  async sendMessage(
    message: string,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>,
    image?: { base64: string; mimeType: string } | null,
    context?: AiCopilotClientContext | null,
    chipId?: string | null
  ): Promise<AiAgentChatResponse> {
    return executeWithGcpFallback(
      'aiChat',
      () => this.postVercelJson<AiAgentChatResponse>(
        '/api/ai-chat',
        { message, history, image, context, chipId: chipId || null },
        'Copiloto',
        { signal: AbortSignal.timeout(65000), fallbackOnPayloadTooLarge: true },
      ),
      async () => {
        const callable = httpsCallable<
          {
            message: string;
            history?: Array<{ role: 'user' | 'assistant'; text: string }>;
            image?: { base64: string; mimeType: string } | null;
            context?: AiCopilotClientContext | null;
            chipId?: string | null;
          },
          AiAgentChatResponse
        >(functions, 'aiAgentChat', { timeout: 120000 });

        const result = await callable({ message, history, image, context, chipId: chipId || null });
        return result.data;
      },
    );
  }

  /**
   * Envia o feedback (👍/👎) de uma resposta do Copiloto — Fase B do
   * aprendizado. O backend valida o schema fechado, aplica rate limit e
   * mascara a pergunta quando o envio para revisão foi autorizado.
   */
  async submitCopilotFeedback(
    payload: CopilotFeedbackPayload,
  ): Promise<{ success: boolean; feedbackId?: string | null }> {
    const body: Record<string, unknown> = {
      rating: payload.rating,
      reason: payload.reason || null,
      includeQuestion: payload.includeQuestion === true,
      deterministicRoute: payload.deterministicRoute || null,
      chipId: payload.chipId || null,
      routeTaken: payload.routeTaken || null,
      fallbackReason: payload.fallbackReason || null,
    };
    if (body.includeQuestion && payload.question) {
      body.question = payload.question;
    }
    return executeWithGcpFallback(
      'aiChat',
      () => this.postVercelJson<{ success: boolean; feedbackId?: string | null }>(
        '/api/ai-chat',
        { action: 'feedback', ...body },
        'feedback do Copiloto',
      ),
      async () => {
        const callable = httpsCallable<
          Record<string, unknown>,
          { success: boolean; feedbackId?: string | null }
        >(functions, 'aiCopilotFeedback', { timeout: 30000 });
        const result = await callable(body);
        return result.data;
      },
      'submitCopilotFeedback',
    );
  }

  /**
   * @deprecated A sincronização manual não é mais necessária: o Copiloto agora opera com projeção em memória segura e em tempo real diretamente da coleção `orders`.
   */
  async syncAllOrders(): Promise<{ success: boolean; count: number; message: string }> {
    return {
      success: true,
      count: 0,
      message: 'A sincronização agora é nativa e em tempo real em memória.',
    };
  }

  /**
   * Dispara uma mensagem WhatsApp diretamente para o cliente
   */
  async sendWhatsAppDirectMessage(
    phone: string,
    text: string,
    requestId: string = crypto.randomUUID()
  ): Promise<{ success: boolean; message: string }> {
    const data = await executeWithGcpFallback<{ success: boolean; message: string }>(
      'communicationsAdmin',
      () => this.postVercelJson<{ success: boolean; message: string }>(
        '/api/communications-admin',
        {
          action: 'sendWhatsAppDirectMessage',
          phone,
          text,
          requestId,
        },
        'envio via WhatsApp',
      ),
      async () => {
        const callable = httpsCallable<
          { phone: string; text: string; requestId: string },
          { success: boolean; message: string }
        >(functions, 'sendWhatsAppDirectMessage');

        const result = await callable({ phone, text, requestId });
        return result.data;
      },
      'sendWhatsAppDirectMessage',
    );

    if (data?.success !== true) {
      const error = new Error('Envio não confirmado pelo backend. Confira o Atendimento antes de tentar novamente.');
      Object.assign(error, { code: 'unconfirmed' });
      throw error;
    }
    return data;
  }

}

export const firebaseAiAgentService = new FirebaseAiAgentService();
