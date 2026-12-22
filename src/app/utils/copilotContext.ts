/**
 * Contexto estruturado enviado ao Copiloto (PR 2).
 *
 * O cliente envia somente uma chave de tela (allowlist), o ID da entidade em
 * foco quando há fonte confiável na UI e referências recentes enxutas
 * (ids/período, sem telefone/e-mail/texto). O backend revalida tudo contra
 * tenant/papel/permissões antes de usar; nada aqui é tratado como verdade.
 */

export type AiCopilotScreen =
  | 'dashboard' | 'orders' | 'archived_orders' | 'agenda' | 'customers'
  | 'whatsapp' | 'reports' | 'quotes' | 'products' | 'pricing' | 'supplies'
  | 'gallery' | 'storefront' | 'settings' | 'users' | 'emails' | 'help';

export interface AiCopilotEntityRef {
  kind: 'customer' | 'order' | 'quote';
  id: string;
}

export interface AiCopilotReference {
  kind: 'customer' | 'order' | 'quote' | 'draft' | 'period' | 'order_query' | 'customer_query' | 'catalog_query' | 'team_query';
  id?: string;
  period?: string;
  query?: Record<string, unknown> | null;
  capturedAt: string;
}

export interface AiCopilotClientContext {
  screen?: AiCopilotScreen;
  focusedEntity?: AiCopilotEntityRef;
  references?: AiCopilotReference[];
}

const SCREEN_BY_PATH: Record<string, AiCopilotScreen> = {
  '/dashboard': 'dashboard',
  '/pedidos': 'orders',
  '/pedidos-arquivados': 'archived_orders',
  '/arquivados': 'archived_orders',
  '/agenda': 'agenda',
  '/clientes': 'customers',
  '/whatsapp': 'whatsapp',
  '/chat-whatsapp': 'whatsapp',
  '/relatorios': 'reports',
  '/orcamentos': 'quotes',
  '/produtos': 'products',
  '/precificacao': 'pricing',
  '/calculadora-insumos': 'pricing',
  '/calculadora-precos': 'pricing',
  '/estoque-insumos': 'supplies',
  '/galeria': 'gallery',
  '/personalizar-lojinha': 'storefront',
  '/produtos-lojinha': 'storefront',
  '/pedidos-lojinha': 'storefront',
  '/configuracoes': 'settings',
  '/settings': 'settings',
  '/usuarios': 'users',
  '/emails': 'emails',
  '/ajuda': 'help',
};

/** Mapeia a rota atual para uma chave de tela da allowlist (ou undefined). */
export function copilotScreenForPath(pathname: string): AiCopilotScreen | undefined {
  const clean = String(pathname || '').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (SCREEN_BY_PATH[clean]) return SCREEN_BY_PATH[clean];
  if (clean.startsWith('/lojinha/')) return 'storefront';
  return undefined;
}

const REFERENCE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_REFERENCES = 8;

/** Mantém só referências recentes, únicas e dentro do TTL. */
export function pruneCopilotReferences(
  references: AiCopilotReference[] = [],
  now: Date = new Date(),
): AiCopilotReference[] {
  const seen = new Set<string>();
  const kept: AiCopilotReference[] = [];
  for (const reference of references) {
    if (!reference || typeof reference !== 'object') continue;
    const capturedAtMs = Date.parse(reference.capturedAt || '');
    if (!Number.isFinite(capturedAtMs)) continue;
    if (now.getTime() - capturedAtMs > REFERENCE_TTL_MS) continue;
    const key = `${reference.kind}:${reference.id || reference.period || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(reference);
    if (kept.length >= MAX_REFERENCES) break;
  }
  return kept;
}

interface MessageWithCards {
  references?: AiCopilotReference[] | null;
  orderDraft?: unknown;
  whatsappDraft?: { orderDetails?: { orderId?: string } | null } | null;
  timestamp?: string;
}

/**
 * Coleta referências recentes das mensagens: as devolvidas pelo backend e,
 * como complemento, o pedido do card de WhatsApp e a presença de rascunho.
 */
export function collectCopilotReferences(
  messages: MessageWithCards[] = [],
  now: Date = new Date(),
): AiCopilotReference[] {
  const collected: AiCopilotReference[] = [];
  for (const message of [...messages].reverse()) {
    if (Array.isArray(message.references)) collected.push(...message.references);
    const orderId = message.whatsappDraft?.orderDetails?.orderId;
    if (orderId) {
      collected.push({
        kind: 'order',
        id: String(orderId),
        capturedAt: message.timestamp || now.toISOString(),
      });
    }
    if (message.orderDraft) {
      collected.push({ kind: 'draft', capturedAt: message.timestamp || now.toISOString() });
    }
    if (collected.length >= MAX_REFERENCES * 2) break;
  }
  return pruneCopilotReferences(collected, now);
}

export function buildCopilotClientContext({
  pathname,
  focusedOrderId,
  messages,
  now = new Date(),
}: {
  pathname: string;
  focusedOrderId?: string | null;
  messages: MessageWithCards[];
  now?: Date;
}): AiCopilotClientContext {
  const screen = copilotScreenForPath(pathname);
  const references = collectCopilotReferences(messages, now);
  return {
    ...(screen ? { screen } : {}),
    ...(focusedOrderId ? { focusedEntity: { kind: 'order' as const, id: String(focusedOrderId) } } : {}),
    ...(references.length ? { references } : {}),
  };
}
