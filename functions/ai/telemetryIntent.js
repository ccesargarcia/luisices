/**
 * Telemetria de intenção do Copiloto (Fase A do plano de aprendizado).
 *
 * Classifica domínio/tipo da pergunta e o motivo de fallback SEM guardar
 * texto, nome, telefone, e-mail ou id de cliente/pedido. O objetivo é o
 * relatório semanal de gaps: o que cai no Gemini, com que frequência e por
 * quê — para promover rota/FAQ com evidência, não por screenshot.
 *
 * questionHash: HMAC-SHA256 com salt secreto dedicado
 * (COPILOT_TELEMETRY_SALT, mesmo valor no Firebase e na Vercel). Sem salt
 * configurado o hash é null — hash fraco de pergunta curta seria
 * reconstruível por dicionário, então preferimos não agrupar a agrupar mal.
 * O agrupamento por intenção/chip/rota funciona sem hash.
 */

const crypto = require('node:crypto');
const { normalizeMessage } = require('./deterministicRoutes');

const INTENT_DOMAINS = Object.freeze([
  'pedidos', 'clientes', 'financeiro', 'agenda', 'catalogo', 'lojinha',
  'ajuda', 'precificacao', 'galeria', 'equipe', 'outro',
]);
const INTENT_KINDS = Object.freeze([
  'consulta', 'lista', 'detalhe', 'analise', 'ajuda', 'escrita', 'criativo',
]);
const ROUTES_TAKEN = Object.freeze([
  'faq', 'planner', 'esclarecimento', 'cache', 'gemini', 'erro',
]);
const FALLBACK_REASONS = Object.freeze([
  'sem_rota', 'ambiguo', 'filtro_nao_suportado', 'permissao', 'imagem',
  'erro_modelo',
]);

// Chips conhecidos: o cliente só pode declarar um destes ids; qualquer
// outro valor vira null. Espelha src/app/utils/copilotSuggestions.ts.
const KNOWN_CHIP_IDS = Object.freeze([
  'resumo_dia',
  'alexa_criar_pedidos',
  'lojinha_fotos_lote',
  'pedidos_equipe',
  'mensagem_cobranca',
  'precificacao_camisetas',
  'galeria_camisetas',
  'pedidos_risco_atraso',
]);

function sanitizeChipId(value) {
  return typeof value === 'string' && KNOWN_CHIP_IDS.includes(value) ? value : null;
}

const ROUTE_INTENT = Object.freeze({
  alexa_help: { intentDomain: 'ajuda', intentKind: 'ajuda', routeTaken: 'faq' },
  store_help: { intentDomain: 'lojinha', intentKind: 'ajuda', routeTaken: 'faq' },
  team_help: { intentDomain: 'equipe', intentKind: 'ajuda', routeTaken: 'faq' },
  daily_briefing: { intentDomain: 'agenda', intentKind: 'consulta', routeTaken: 'planner' },
  get_financial_summary: { intentDomain: 'financeiro', intentKind: 'consulta', routeTaken: 'planner' },
  financial_analysis: { intentDomain: 'financeiro', intentKind: 'analise', routeTaken: 'planner' },
  query_orders_view: { intentDomain: 'agenda', intentKind: 'lista', routeTaken: 'planner' },
  order_query: { intentDomain: 'pedidos', intentKind: 'lista', routeTaken: 'planner' },
  order_query_clarification: {
    intentDomain: 'pedidos', intentKind: 'lista', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo',
  },
  customer_query: { intentDomain: 'clientes', intentKind: 'consulta', routeTaken: 'planner' },
  customer_query_clarification: {
    intentDomain: 'clientes', intentKind: 'consulta', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo',
  },
  catalog_query: { intentDomain: 'catalogo', intentKind: 'consulta', routeTaken: 'planner' },
  team_query: { intentDomain: 'equipe', intentKind: 'lista', routeTaken: 'planner' },
  catalog_query_clarification: {
    intentDomain: 'catalogo', intentKind: 'consulta', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo',
  },
  store_query: { intentDomain: 'lojinha', intentKind: 'consulta', routeTaken: 'planner' },
  store_query_clarification: {
    intentDomain: 'lojinha', intentKind: 'consulta', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo',
  },
  context_disambiguation: {
    intentDomain: 'outro', intentKind: 'consulta', routeTaken: 'esclarecimento', fallbackReason: 'ambiguo',
  },
});

function classifyByKeywords(normalized) {
  const has = (pattern) => pattern.test(normalized);
  let intentDomain = 'outro';
  if (has(/\b(lojinha|vitrine|loja)\b/)) intentDomain = 'lojinha';
  else if (has(/\b(alexa|whatsapp|e-?mail|permissao|permissoes|configurar|configuracao|como funciona|manual|ajuda)\b/)) intentDomain = 'ajuda';
  else if (has(/\b(financeiro|faturamento|recebido|receber|saldo|caixa|vendas|ticket|inadimplen\w*|devedor\w*|pagamentos?)\b/)) intentDomain = 'financeiro';
  else if (has(/\b(clientes?|aniversariant\w*|historico da|historico do)\b/)) intentDomain = 'clientes';
  else if (has(/\b(entregas?|agenda|amanha|semana)\b/) && !has(/\bpedidos?\b/)) intentDomain = 'agenda';
  else if (has(/\b(quanto cobrar|precificacao|precos?|margem|custo|orcamento|simula\w*)\b/)) intentDomain = 'precificacao';
  else if (has(/\b(galeria|fotos?|modelos?|artes?)\b/)) intentDomain = 'galeria';
  else if (has(/\b(equipe|colaborador\w*|funcionari\w*|responsavel|atribuid\w*)\b/)) intentDomain = 'equipe';
  else if (has(/\b(produtos?|insumos?|estoque|catalogo|materiais)\b/)) intentDomain = 'catalogo';
  else if (has(/\b(pedidos?|encomendas?|atrasad\w*|producao|sinal)\b/)) intentDomain = 'pedidos';

  let intentKind = 'consulta';
  if (has(/^(como|onde|qual|quais sao os passos|me ensina|me explica como)\b/) && intentDomain !== 'pedidos') intentKind = 'ajuda';
  else if (has(/\b(gerar|gera|escreve|escrever|redige|redigir|cria um texto|mensagem de cobranca|legenda)\b/)) intentKind = 'criativo';
  else if (has(/\b(criar|cria|cadastrar|cadastra|registrar|registra|cancelar|cancela|excluir|exclui|apagar|apaga|enviar|envia|publicar|publica|alterar|altera|mudar|muda|atualizar|atualiza)\b/)) intentKind = 'escrita';
  else if (has(/\b(por que|porque|compara\w*|analisa\w*|risco|prioriza\w*|recomenda\w*|previsao|tendencia|o que mudou)\b/)) intentKind = 'analise';
  else if (has(/\b(quais|lista|listar|mostra|mostrar|quantos|quantas|top \d+)\b/)) intentKind = 'lista';
  else if (has(/\b(quanto falta|qual o status|quando entrega|detalhe\w*)\b/)) intentKind = 'detalhe';

  return { intentDomain, intentKind };
}

function fallbackReasonForGemini(normalized, { hasImage = false } = {}) {
  if (hasImage) return 'imagem';
  // Filtros que o planner de pedidos ainda não cobre: sinal direto de gap
  // promovível, diferente de pergunta aberta sem rota conhecida.
  if (/\b(equipe|responsavel|atribuid\w*|tema|cor|nao atrasad\w*|sem atraso|cliente especific\w*)\b/.test(normalized)
    && /\b(pedidos?|entregas?)\b/.test(normalized)) {
    return 'filtro_nao_suportado';
  }
  return 'sem_rota';
}

/**
 * Classifica a intenção para telemetria. Rota determinística conhecida
 * manda; o resto é regra por palavra-chave sobre a frase normalizada.
 * Nunca retorna texto da pergunta.
 */
function classifyIntent(message = '', { deterministicRoute = null, route = null, hasImage = false, status = 'success', errorCode = null } = {}) {
  const normalized = normalizeMessage(message);
  const known = deterministicRoute ? ROUTE_INTENT[deterministicRoute] : null;
  const base = known
    ? { intentDomain: known.intentDomain, intentKind: known.intentKind }
    : classifyByKeywords(normalized);

  let routeTaken = known ? known.routeTaken : null;
  if (!routeTaken) {
    if (route === 'cache') routeTaken = 'cache';
    else if (route === 'deterministic') routeTaken = 'planner';
    else routeTaken = 'gemini';
  }

  let fallbackReason = known?.fallbackReason || null;
  if (status === 'error') {
    routeTaken = 'erro';
    if (errorCode === 'permission-denied') fallbackReason = 'permissao';
    else if (['deadline-exceeded', 'unavailable', 'resource-exhausted'].includes(errorCode)) fallbackReason = 'erro_modelo';
    else if (!fallbackReason) fallbackReason = fallbackReasonForGemini(normalized, { hasImage });
  } else if (routeTaken === 'gemini') {
    fallbackReason = fallbackReasonForGemini(normalized, { hasImage });
  }

  return { ...base, routeTaken, fallbackReason };
}

/**
 * Hash agrupável da pergunta normalizada, com HMAC e salt secreto.
 * Retorna null sem salt forte configurado: agrupar por intenção continua
 * funcionando, e nenhuma pergunta curta vira alvo de dicionário.
 */
function questionHash(message = '', { salt = null, tenantScope = '' } = {}) {
  if (typeof salt !== 'string' || salt.length < 16) return null;
  const normalized = normalizeMessage(message);
  if (!normalized) return null;
  return crypto
    .createHmac('sha256', salt)
    .update(`${String(tenantScope || '')}\n${normalized}`)
    .digest('hex')
    .slice(0, 16);
}

module.exports = {
  INTENT_DOMAINS,
  INTENT_KINDS,
  ROUTES_TAKEN,
  FALLBACK_REASONS,
  KNOWN_CHIP_IDS,
  sanitizeChipId,
  classifyIntent,
  questionHash,
};
