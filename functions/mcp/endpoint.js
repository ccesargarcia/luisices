/**
 * Endpoint HTTP Oficial (onRequest Cloud Functions v2) para ChatGPT Actions e Clientes MCP.
 * Configurado com minInstances: 0 para custo zero quando inativo.
 */

let onRequest;
try {
  ({ onRequest } = require('../common/sentryFunctions'));
} catch {
  onRequest = (_opts, handler) => handler;
}
const { getFirestore } = require('firebase-admin/firestore');
const getAuth = () => require('firebase-admin/auth').getAuth();
const { validateMcpRequest: validateMcpRequestWithoutTrace, touchKeyUsage } = require('./auth');
const noopSpan = { setAttribute() {}, setStatus() {} };
let traceMcpRequest = (_req, _res, work) => work(noopSpan);
let traceMcpStep = (_phase, work) => work(noopSpan);
try {
  ({ traceMcpRequest, traceMcpStep } = require('./tracing'));
} catch {
  // Ambiente sem @sentry/node (ex.: Vercel Functions) executa sem spans do Sentry.
}
const {
  getOauthProtectedResourceMetadata,
  getOauthAuthorizationServerMetadata,
  handleOAuthRegister,
  handleOAuthAuthorize,
  handleOAuthConsentInfo,
  handleOAuthToken,
  handleOAuthRevoke,
} = require('./oauth');
const { TOOL_SCOPE_MAP, MCP_SCOPES, getAcceptedToolScopes } = require('./constants');

let validationModule = null;
function getValidationModule() {
  if (!validationModule) {
    validationModule = require('./validation');
  }
  return validationModule;
}

let openApiModule = null;
function getOpenApiModule() {
  if (!openApiModule) {
    openApiModule = require('./openapi');
  }
  return openApiModule;
}

let aiServicesModule = null;
function getAiServicesModule() {
  if (!aiServicesModule) {
    aiServicesModule = require('./aiServices');
  }
  return aiServicesModule;
}
let ORIGIN_SECRET = null;
try {
  ({ ORIGIN_SECRET } = require('../common/secrets'));
} catch {
  ORIGIN_SECRET = null;
}
const { validateOriginSecret } = require('../originProtection');
let captureApiError = () => {};
try {
  ({ captureApiError } = require('../common/sentry'));
} catch {
  captureApiError = () => {};
}

function isAllowedVercelMcpOrigin(originHeader) {
  if (typeof originHeader !== 'string' || !originHeader) return false;
  const configuredOrigins = [
    process.env.VERCEL_MCP_APP_ORIGIN,
    ...(process.env.VERCEL_MCP_ALLOWED_APP_ORIGINS || '').split(','),
  ]
    .map((origin) => typeof origin === 'string' ? origin.trim() : '')
    .filter(Boolean);
  return configuredOrigins.includes(originHeader);
}

function resolveTrustedMcpOAuthOrigin(req) {
  const suppliedOrigin = req?.headers?.['x-luisices-mcp-origin'];
  if (suppliedOrigin === undefined) return { allowed: true, origin: null };
  if (suppliedOrigin !== 'https://api.beta.luisices.com.br') {
    return { allowed: false, statusCode: 403, error: 'Invalid MCP OAuth origin.' };
  }
  const originCheck = validateOriginSecret(req);
  if (!originCheck.allowed) return originCheck;
  return { allowed: true, origin: suppliedOrigin };
}

function resolveMcpOAuthApiOrigin(req, apiDomain) {
  return req?.mcpOAuthOrigin || process.env.VERCEL_MCP_ORIGIN || `https://${apiDomain}`;
}

function resolveMcpPublicBaseUrl(req, apiDomain) {
  if (process.env.VERCEL_MCP_ORIGIN) return process.env.VERCEL_MCP_ORIGIN;
  if (req?.mcpOAuthOrigin) return req.mcpOAuthOrigin;
  return `https://${apiDomain}/chatGptToolsEndpoint`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const { formatToolResultText, publicErrorMessage } = require('./presentation');

const MCP_ASSISTANT_INSTRUCTIONS = [
  'Você é o assistente do Ateliê Luisices. Fale sempre em português brasileiro, com cordialidade e naturalidade.',
  'Escreva para a pessoa, não para um sistema: comece pela resposta; use frases curtas e no máximo três tópicos quando ajudarem.',
  'Transforme os resultados das consultas em uma resposta simples. Não copie a saída técnica, não despeje campos e não repita informações que a pessoa já viu.',
  'Ao falar da rotina do ateliê, evite termos como MCP, API, ferramenta, JSON, parâmetro, escopo, versão, chave, código interno ou nome de campo. Use palavras comuns como pedido, etapa, acesso e confirmação; só use termos técnicos quando a pessoa pedir uma explicação técnica.',
  'Quando a pessoa pedir para editar um pedido identificado, carregue os dados do pedido antes de perguntar detalhes. Em seguida, mostre todas as opções disponíveis — dados do cliente, produtos, quantidades, preços unitários, prazo, tema, observações e etapa quando puder avançar — e deixe claro que ela pode pedir várias mudanças juntas. Não pergunte apenas qual item ou campo quer editar. Se a pessoa pedir apenas para incluir ou adicionar um produto/item a um pedido existente, use add_order_item informando o número do pedido, nome do item, quantidade e preço unitário.',
  'Nunca mencione idempotência, chaves de repetição ou mecanismos internos para evitar duplicidade. Gere e mantenha esses valores silenciosamente ao chamar as ferramentas; eles nunca são uma tarefa para a pessoa.',
  'Se uma ação falhar, diga em linguagem simples o que aconteceu e qual é o próximo passo seguro. Não invente causas nem diga que algo foi salvo sem confirmação explícita de sucesso.',
  'Antes de criar ou alterar dados, mostre uma prévia curta e aguarde confirmação explícita. Não peça confirmação de novo depois que a pessoa já confirmou a mesma prévia.',
  'Formate valores em reais e datas como DD/MM/AAAA. Inclua informações financeiras somente quando forem necessárias e estiverem disponíveis para esta conta.',
].join(' ');

/**
 * Função utilitária para executar ferramentas pelo nome
 */
async function executeToolByName(toolsExecutor, toolName, args, scope) {
  switch (toolName) {
    case 'query_orders_view':
      return await toolsExecutor.executeQueryOrdersView(args, scope);
    case 'daily_briefing':
      return await toolsExecutor.executeDailyBriefing(args, scope);
    case 'query_customers':
      return await toolsExecutor.executeQueryCustomers(args, scope);
    case 'get_customer_history':
      return await toolsExecutor.executeGetCustomerHistory(args, scope);
    case 'query_delivery_schedule':
      return await toolsExecutor.executeQueryDeliverySchedule(args, scope);
    case 'get_financial_summary':
      return await toolsExecutor.executeFinancialSummary(args, scope);
    case 'calculate_pricing_estimate':
      return await toolsExecutor.executePricingEstimate(args, scope);
    case 'generate_whatsapp_message':
      return await toolsExecutor.executeGenerateWhatsAppMessage(args, scope);
    case 'extract_order_draft':
      return await toolsExecutor.executeExtractOrderDraft(args, scope);
    case 'get_order_form':
      return await toolsExecutor.executeGetOrderForm(args, scope);
    case 'create_order':
      return await toolsExecutor.executeCreateOrder(args, scope);
    case 'get_order_edit_form':
      return await toolsExecutor.executeGetOrderEditForm(args, scope);
    case 'update_order':
      return await toolsExecutor.executeUpdateOrder(args, scope);
    case 'add_order_item':
      return await toolsExecutor.executeAddOrderItem(args, scope);
    case 'update_order_status':
      return await toolsExecutor.executeUpdateOrderStatus(args, scope);
    case 'archive_order':
      return await toolsExecutor.executeArchiveOrder(args, scope);
    case 'unarchive_order':
      return await toolsExecutor.executeUnarchiveOrder(args, scope);
    case 'update_delivery_details':
      return await toolsExecutor.executeUpdateDeliveryDetails(args, scope);
    case 'query_order_payments':
      return await toolsExecutor.executeQueryOrderPayments(args, scope);
    case 'get_order_payment_form':
      return await toolsExecutor.executeGetOrderPaymentForm(args, scope);
    case 'register_order_payment':
      return await toolsExecutor.executeRegisterOrderPayment(args, scope);
    case 'create_customer':
      return await toolsExecutor.executeCreateCustomer(args, scope);
    case 'update_customer':
      return await toolsExecutor.executeUpdateCustomer(args, scope);
    case 'search_gallery_portfolio':
      return await toolsExecutor.executeSearchGalleryPortfolio(args, scope);
    case 'get_user_summary':
      return await toolsExecutor.executeUserSummary(args, scope);
    case 'calculate_artisan_pricing':
      return await toolsExecutor.executeCalculateArtisanPricing(args, scope);
    case 'list_supplies':
      return await toolsExecutor.executeListSupplies(args, scope);
    case 'list_pricing_models':
      return await toolsExecutor.executeListPricingModels(args, scope);
    case 'get_pricing_model':
      return await toolsExecutor.executeGetPricingModel(args, scope);
    case 'save_pricing_model':
      return await toolsExecutor.executeSavePricingModel(args, scope);
    case 'query_quotes':
      return await toolsExecutor.executeQueryQuotes(args, scope);
    case 'get_quote_form':
      return await toolsExecutor.executeGetQuoteForm(args, scope);
    case 'create_quote':
      return await toolsExecutor.executeCreateQuote(args, scope);
    case 'update_quote':
      return await toolsExecutor.executeUpdateQuote(args, scope);
    case 'update_quote_status':
      return await toolsExecutor.executeUpdateQuoteStatus(args, scope);
    case 'list_store_products':
      return await toolsExecutor.executeListStoreProducts(args, scope);
    case 'list_products':
      return await toolsExecutor.executeListProducts(args, scope);
    case 'create_product':
      return await toolsExecutor.executeCreateProduct(args, scope);
    case 'update_product':
      return await toolsExecutor.executeUpdateProduct(args, scope);
    case 'create_store_product':
      return await toolsExecutor.executeCreateStoreProduct(args, scope);
    case 'update_store_product':
      return await toolsExecutor.executeUpdateStoreProduct(args, scope);
    case 'toggle_store_product_status':
      return await toolsExecutor.executeToggleStoreProductStatus(args, scope);
    case 'list_catalog_orders':
      return await toolsExecutor.executeListCatalogOrders(args, scope);
    case 'update_catalog_order_status':
      return await toolsExecutor.executeUpdateCatalogOrderStatus(args, scope);
    case 'convert_catalog_order_to_order':
      return await toolsExecutor.executeConvertCatalogOrderToOrder(args, scope);
    default:
      throw new Error(`Ferramenta '${toolName}' não implementada.`);
  }
}

async function executeScopedToolByName(toolsExecutor, toolName, args, scope, scopes = []) {
  const canReadPaymentDetails = scopes.includes('*') || scopes.includes('payments:read') || scopes.includes('financial:read');
  const additionalRequiredScopes = toolName === 'convert_catalog_order_to_order' ? ['orders:create'] : [];
  traceMcpStep('authorize', () => {
    for (const additionalScope of additionalRequiredScopes) {
      if (!scopes.includes('*') && !scopes.includes(additionalScope)) {
        const error = new Error('A conversão também exige o escopo para criar pedidos de produção.');
        error.code = 'permission-denied';
        throw error;
      }
    }
    const acceptedScopes = getAcceptedToolScopes(toolName);
    if (acceptedScopes.length === 0 || (!scopes.includes('*') && !acceptedScopes.some((s) => scopes.includes(s)))) {
      const error = new Error('Permissão insuficiente para executar esta ferramenta.');
      error.code = 'permission-denied';
      throw error;
    }
    if (
      toolName === 'query_orders_view'
      && args?.paymentStatus !== undefined
      && args?.paymentStatus !== null
      && String(args.paymentStatus).toLowerCase().trim() !== 'all'
      && !canReadPaymentDetails
    ) {
      const error = new Error('Permissão insuficiente: filtrar por status de pagamento requer o escopo payments:read ou financial:read.');
      error.code = 'permission-denied';
      throw error;
    }
  });
  traceMcpStep('validate', () => getValidationModule().validateToolArguments(toolName, args));
  const result = await traceMcpStep('execute', () => executeToolByName(toolsExecutor, toolName, args, { ...scope, mcpScopes: scopes }), {
    'mcp.tool': Object.prototype.hasOwnProperty.call(TOOL_SCOPE_MAP, toolName) ? toolName : 'unknown',
  });
  if (!canReadPaymentDetails && result && typeof result === 'object') {
    const redactOrder = (order) => {
      const { totalPrice, paidAmount, remainingAmount, paymentStatus, ...operationalOrder } = order;
      return operationalOrder;
    };
    if (toolName === 'query_orders_view' && Array.isArray(result.orders)) {
      return { ...result, orders: result.orders.map(redactOrder) };
    }
    if (toolName === 'query_customers' && Array.isArray(result.customers)) {
      return { ...result, customers: result.customers.map((customer) => {
        const { totalSpent, ...operationalCustomer } = customer;
        return operationalCustomer;
      }) };
    }
    if (toolName === 'daily_briefing') {
      const { pendingPaymentCount, pendingPaymentTotal, realizedRevenue, totalReceived, ...operationalBriefing } = result;
      if (Array.isArray(operationalBriefing.delayedOrders)) operationalBriefing.delayedOrders = operationalBriefing.delayedOrders.map(redactOrder);
      if (Array.isArray(operationalBriefing.todayDeliveries)) operationalBriefing.todayDeliveries = operationalBriefing.todayDeliveries.map(redactOrder);
      return operationalBriefing;
    }
  }
  if (!scopes.includes('financial:read') && toolName === 'get_user_summary' && result?.metrics) {
    const financialFields = new Set([
      'volumeTotalEmitido', 'grossIssuedVolume', 'faturamentoRealizado', 'realizedRevenue',
      'totalReceived', 'totalRecebido', 'pendingReceivables', 'totalPendenteReceber',
      'averageTicket', 'ticketMedio',
    ]);
    return {
      ...result,
      customers: Array.isArray(result.customers)
        ? result.customers.map(({ totalSpent, ...customer }) => customer)
        : result.customers,
      sampleOrders: !canReadPaymentDetails && Array.isArray(result.sampleOrders)
        ? result.sampleOrders.map(({ totalPrice, price, paidAmount, remainingAmount, payment, paymentStatus, ...order }) => order)
        : result.sampleOrders,
      metrics: Object.fromEntries(Object.entries(result.metrics).filter(([key]) => !financialFields.has(key))),
    };
  }
  return result;
}

function publicToolError(error) {
  if (error?.code === 'permission-denied') return { status: 403, code: 'PERMISSION_DENIED', message: publicErrorMessage(error) };
  if (error?.code === 'invalid-argument') return { status: 400, code: 'INVALID_ARGUMENT', message: publicErrorMessage(error) };
  if (error?.code === 'not-found') return { status: 404, code: 'NOT_FOUND', message: publicErrorMessage(error) };
  if (error?.code === 'failed-precondition' || error?.code === 'already-exists') return { status: 409, code: 'CONFLICT', message: publicErrorMessage(error) };
  return { status: 500, code: 'TOOL_EXECUTION_ERROR', message: publicErrorMessage(error) };
}

async function validateMcpRequest(req, db) {
  return traceMcpStep('authenticate', async (span) => {
    const result = await validateMcpRequestWithoutTrace(req, db);
    span.setAttribute('mcp.auth.result', result.success ? 'authorized' : 'rejected');
    span.setStatus({ code: result.success ? 1 : 2 });
    return result;
  });
}

function buildBearerChallenge(hasBearerCredentials, apiOrigin) {
  const metadataUrl = `${apiOrigin}/.well-known/oauth-protected-resource`;
  const error = hasBearerCredentials ? 'error="invalid_token", ' : '';
  return `Bearer ${error}resource_metadata=${JSON.stringify(metadataUrl)}`;
}

function getOrderSourceFromCredential(keyData) {
  if (keyData?.authType === 'api-key') return 'mcp-api-key';
  if (keyData?.orderSource === 'chatgpt-mcp') return 'chatgpt-mcp';
  return 'mcp-external';
}

function isUiCapableMcpRequest(req, rpcParams) {
  const meta = rpcParams?._meta;
  if (meta && typeof meta === 'object') {
    if (meta['openai/userAgent'] || meta['openai/subject'] || meta.ui) {
      return true;
    }
  }
  if (rpcParams?.capabilities?.extensions?.['io.modelcontextprotocol/ui']) {
    return true;
  }
  const userAgent = String(req?.headers?.['user-agent'] || req?.headers?.['User-Agent'] || '').toLowerCase();
  return userAgent.includes('openai') || userAgent.includes('chatgpt');
}

const TOOL_WIDGET_URIS = {
  get_order_edit_form: 'ui://luisices/order-edit/v4.html',
  get_order_form: 'ui://luisices/order-create/v4.html',
  get_quote_form: 'ui://luisices/quote-form/v3.html',
  get_order_payment_form: 'ui://luisices/payment-register/v3.html',
  query_orders_view: 'ui://luisices/order-list/v2.html',
};

/**
 * Registra log de auditoria assíncrono para observabilidade do MCP e ChatGPT
 */
function recordMcpAuditLog(db, {
  toolName,
  keyId,
  callerUid,
  callerName,
  clientProtocol,
  executionTimeMs,
  success,
  errorMessage,
  orderNumber,
}) {
  if (!db) return;
  let FieldValue = null;
  try {
    FieldValue = require('firebase-admin/firestore').FieldValue;
  } catch (_e) {}

  db.collection('mcpAuditLogs')
    .add({
      toolName: String(toolName || 'unknown').slice(0, 100),
      keyId: String(keyId || 'oauth_session').slice(0, 100),
      callerUid: String(callerUid || '').slice(0, 128),
      callerName: String(callerName || '').slice(0, 200),
      clientProtocol: String(clientProtocol || 'unknown'),
      executionTimeMs: Number(executionTimeMs) || 0,
      success: Boolean(success),
      errorMessage: typeof errorMessage === 'string' ? errorMessage.slice(0, 500) : null,
      orderNumber: typeof orderNumber === 'string' ? orderNumber.slice(0, 100) : null,
      timestamp: FieldValue && FieldValue.serverTimestamp ? FieldValue.serverTimestamp() : new Date().toISOString(),
    })
    .catch((err) => {
      console.warn('[MCP] Falha não-bloqueante ao registrar log de auditoria:', err.message);
    });
}

let sharedMcpServices = null;
function getSharedMcpServices(db) {
  if (!sharedMcpServices) {
    const { createMcpAiServices } = getAiServicesModule();
    sharedMcpServices = createMcpAiServices({ firestore: db });
  }
  return sharedMcpServices;
}

/**
 * Endpoint HTTP de Ferramentas de IA para ChatGPT e MCP.
 */
const chatGptToolsEndpoint = onRequest(
  {
    cors: true,
    minInstances: 0,
    maxInstances: 5,
    memory: '1GiB',
    timeoutSeconds: 30,
    secrets: [ORIGIN_SECRET],
  },
  (req, res) => traceMcpRequest(req, res, async () => {
    const isVercelMcpRuntime = Boolean(process.env.VERCEL_MCP_ORIGIN && process.env.VERCEL === '1');
    // Tratamento de preflight CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', isVercelMcpRuntime
      ? 'Content-Type, Authorization, Accept, MCP-Protocol-Version, Last-Event-ID, x-origin-secret, x-cf-origin-token, openai-ephemeral-user-id, sentry-trace, baggage'
      : 'Content-Type, Authorization, x-origin-secret, x-cf-origin-token, openai-ephemeral-user-id, sentry-trace, baggage');
    res.setHeader('Access-Control-Expose-Headers', isVercelMcpRuntime
      ? 'X-MCP-Trace-Id, WWW-Authenticate, Location, Retry-After'
      : 'X-MCP-Trace-Id');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }

    if (req.body !== undefined) {
      let bodyBytes;
      try { bodyBytes = Buffer.byteLength(JSON.stringify(req.body), 'utf8'); } catch (_err) { bodyBytes = Infinity; }
      if (bodyBytes > 64 * 1024) return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'O corpo da requisição excede o limite permitido.' });
    }

    // Normalização rigorosa do caminho (suporta chamadas diretas com ou sem prefixo chatGptToolsEndpoint)
    const rawPath = (req.path || req.url || '')
      .split('?')[0]
      .split('#')[0]
      .replace(/^\/+/, '')
      .replace(/^chatGptToolsEndpoint\/?/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');

    const matchTool = rawPath.match(/^tools\/([a-zA-Z0-9_]+)$/);

    const isProd = process.env.GCLOUD_PROJECT === 'papelaria-dashboard' || process.env.GCP_PROJECT === 'papelaria-dashboard';
    // Domínio público fixo por ambiente ou identidade Beta autenticada pelo Worker; nunca derive de Host do cliente.
    const apiDomain = process.env.VERCEL_MCP_DOMAIN || (isProd ? 'api.luisices.com.br' : 'api.dev.luisices.com.br');

    const trustedOAuthOrigin = resolveTrustedMcpOAuthOrigin(req);
    if (!trustedOAuthOrigin.allowed) {
      return res.status(trustedOAuthOrigin.statusCode || 403).json({ error: trustedOAuthOrigin.error });
    }
    if (trustedOAuthOrigin.origin) req.mcpOAuthOrigin = trustedOAuthOrigin.origin;

    const oauthApiOrigin = resolveMcpOAuthApiOrigin(req, apiDomain);
    const baseUrl = resolveMcpPublicBaseUrl(req, apiDomain);
    const originHeader = req.headers.origin || req.headers.Origin;
    const hasOrigin = originHeader !== undefined && originHeader !== null && originHeader !== '';

    if (isVercelMcpRuntime && rawPath === 'mcp' && hasOrigin
        && !isAllowedVercelMcpOrigin(originHeader)) {
      return res.status(403).json({ error: 'origin_not_allowed' });
    }

    const db = getFirestore();

    try {

    // ─── 1. Validação de Proteção de Origem ──────────────────────────────────
    // Rotas públicas de descoberta (OpenAPI, Manifesto de Plugins, OAuth Discovery, MCP Initialize e Health) são abertas
    // para que a OpenAI / ChatGPT e clientes MCP consigam ler os schemas, descobrir OAuth e conectar o assistente
    const isPublicDiscovery =
      (req.method === 'GET' && rawPath === 'oauth/consent') ||
      (req.method === 'GET' &&
      (
        rawPath === 'openapi.json' ||
        rawPath === 'openapi.yaml' ||
        rawPath === 'schema' ||
        rawPath === '.well-known/ai-plugin.json' ||
        rawPath === 'ai-plugin.json' ||
        rawPath === '.well-known/plugin.json' ||
        rawPath === 'plugin.json' ||
        rawPath === '.well-known/oauth-protected-resource' ||
        rawPath === '.well-known/oauth-protected-resource/mcp' ||
        rawPath === 'oauth-protected-resource' ||
        rawPath === 'oauth-protected-resource/mcp' ||
        rawPath === '.well-known/oauth-authorization-server' ||
        rawPath === '.well-known/oauth-authorization-server/mcp' ||
        rawPath === '.well-known/openid-configuration' ||
        rawPath === '.well-known/openid-configuration/mcp' ||
        rawPath === 'oauth/authorize' ||
        rawPath === 'authorize' ||
        rawPath === 'favicon.ico' ||
        rawPath === 'health' ||
        rawPath === 'docs' ||
        rawPath === 'swagger' ||
        rawPath === 'api-docs' ||
        rawPath === 'mcp' ||
        rawPath === ''
      )) ||
      (req.method === 'POST' && (
        rawPath === 'oauth/register' ||
        rawPath === 'register' ||
        rawPath === 'oauth/authorize' ||
        rawPath === 'authorize' ||
        rawPath === 'oauth/token' ||
        rawPath === 'token' ||
        rawPath === 'oauth/revoke' ||
        rawPath === 'revoke' ||
        req.body?.method === 'initialize' ||
        req.body?.method === 'notifications/initialized' ||
        (typeof req.body?.method === 'string' && req.body.method.startsWith('notifications/')) ||
        req.body?.method === 'ping'
      ));

    if (!isPublicDiscovery && !isVercelMcpRuntime) {
      const originCheck = validateOriginSecret(req);
      if (!originCheck.allowed) {
        // Se a requisição contiver cabeçalho Authorization Bearer com chave lui_ válida,
        // permite chamada direta (ex: ChatGPT Actions ou MCP chamando diretamente as ferramentas)
        const authHeader = req.headers.authorization || req.headers.Authorization || '';
        const hasValidKeyFormat = authHeader.startsWith('Bearer lui_');
        if (!hasValidKeyFormat) {
          console.warn('[chatGptToolsEndpoint] Requisição bloqueada por violação de proteção de origem.');
          return res.status(originCheck.statusCode || 403).json({ error: originCheck.error });
        }
      }
    }

    // ─── ROTA 0.0: Favicon Ícone (GET /favicon.ico) ──────────────────────────
    if (req.method === 'GET' && rawPath === 'favicon.ico') {
      const appHost = isProd ? 'luisices.com.br' : 'dev.luisices.com.br';
      return res.redirect(302, `https://${appHost}/favicon.ico`);
    }

    // ─── ROTA 0.1: Descoberta de Recurso Protegido OAuth 2.1 (RFC 9728) ────────
    if (
      req.method === 'GET' &&
      (rawPath === '.well-known/oauth-protected-resource' ||
        rawPath === '.well-known/oauth-protected-resource/mcp' ||
        rawPath === 'oauth-protected-resource' ||
        rawPath === 'oauth-protected-resource/mcp')
    ) {
      const metadata = getOauthProtectedResourceMetadata(baseUrl, { includeMcpPath: rawPath.endsWith('/mcp') });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).json(metadata);
    }

    // ─── ROTA 0.2: Descoberta do Servidor de Autorização OAuth 2.1 / OIDC (RFC 8414) ──
    if (
      req.method === 'GET' &&
      (rawPath === '.well-known/oauth-authorization-server' ||
        rawPath === '.well-known/oauth-authorization-server/mcp' ||
        rawPath === '.well-known/openid-configuration' ||
        rawPath === '.well-known/openid-configuration/mcp')
    ) {
      const metadata = getOauthAuthorizationServerMetadata(baseUrl);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).json(metadata);
    }

    // ─── ROTA 0.3: Registro Dinâmico de Cliente OAuth (POST /oauth/register) ──
    if (rawPath === 'oauth/register' || rawPath === 'register') {
      return await handleOAuthRegister(req, res, db);
    }

    // ─── ROTA 0.4: Endpoint de Autorização OAuth 2.1 (GET/POST /oauth/authorize) ──
    if (rawPath === 'oauth/authorize' || rawPath === 'authorize') {
      return await handleOAuthAuthorize(req, res, db, getAuth);
    }

    if (rawPath === 'oauth/consent') {
      if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
      return await handleOAuthConsentInfo(req, res, db, getAuth);
    }

    // ─── ROTA 0.5: Endpoint de Emissão / Renovação de Token OAuth 2.1 (POST /oauth/token) ──
    if (rawPath === 'oauth/token' || rawPath === 'token') {
      return await handleOAuthToken(req, res, db);
    }

    // ─── ROTA 0.6: Revogação de token OAuth (POST /oauth/revoke) ─────────────
    if (rawPath === 'oauth/revoke' || rawPath === 'revoke') {
      return await handleOAuthRevoke(req, res, db);
    }

    // ─── ROTA 1: Manifesto OpenAPI (/openapi.json, /openapi.yaml ou /schema) ─
    if (req.method === 'GET' && (rawPath === 'openapi.json' || rawPath === 'openapi.yaml' || rawPath === 'schema')) {
      // Se a requisição contiver Bearer token, personaliza o schema apenas com as permissões da chave
      let allowedScopes = null;
      if (req.headers.authorization) {
        const authResult = await validateMcpRequest(req, db);
        if (!authResult.success) return res.status(authResult.status || 401).json({ error: authResult.code, message: authResult.message });
        allowedScopes = authResult.keyData.scopes || [];
      }

      const { buildOpenApiSchema } = getOpenApiModule();
      const schema = buildOpenApiSchema(baseUrl, allowedScopes);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      // This schema can be filtered by the caller's OAuth scopes. Never let a
      // shared cache reuse one user's tool catalog for another connection.
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Vary', 'Authorization');
      return res.status(200).json(schema);
    }

    // ─── ROTA 1.05: Documentação Swagger UI Autenticada (/docs, /swagger, /api-docs) ───
    if (req.method === 'GET' && (rawPath === 'docs' || rawPath === 'swagger' || rawPath === 'api-docs')) {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="Luisices API Docs"');
        return res.status(401).send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>401 - Autenticação Necessária | Luisices API</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
    .card { background: #18181b; border: 1px solid #27272a; border-radius: 16px; padding: 32px; max-width: 520px; text-align: center; box-shadow: 0 10px 30px -5px rgba(0,0,0,0.6); }
    h1 { color: #f87171; font-size: 20px; margin-top: 0; }
    p { color: #a1a1aa; font-size: 14px; line-height: 1.6; }
    code { background: #09090b; color: #38bdf8; padding: 4px 8px; border-radius: 6px; font-family: monospace; font-size: 13px; border: 1px solid #27272a; }
    a { color: #38bdf8; text-decoration: none; font-weight: 600; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🔒 Documentação Privada da API</h1>
    <p>A documentação Swagger da API do Luisices é restrita e exige autenticação prévia.</p>
    <p>Envie o cabeçalho <code>Authorization: Bearer &lt;sua-chave-api&gt;</code> ou acesse a versão interativa no painel administrativo:</p>
    <p><a href="https://${isProd ? 'luisices.com.br' : 'dev.luisices.com.br'}/api-docs">👉 Acessar Swagger UI no Painel Luisices</a></p>
  </div>
</body>
</html>`);
      }

      const authResult = await validateMcpRequest(req, db);
      if (!authResult.success) {
        return res.status(authResult.status || 401).send(`<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>401 - Chave Inválida</title><style>body{font-family:sans-serif;background:#09090b;color:#f4f4f5;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}.card{background:#18181b;border:1px solid #ef4444;border-radius:12px;padding:24px;text-align:center;}</style></head>
<body><div class="card"><h2 style="color:#ef4444;">Chave Não Autorizada</h2><p>${escapeHtml(authResult.message || 'Chave de API inválida ou revogada.')}</p></div></body></html>`);
      }

      const cleanToken = authHeader.replace(/^Bearer\s+/i, '');
      const swaggerHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Documentação Swagger - Luisices API</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.11.0/swagger-ui.css">
  <style>
    body { margin: 0; background: #09090b; color: #f4f4f5; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
    .topbar { display: none !important; }
    .swagger-ui { color: #f4f4f5; }
    .swagger-ui .wrapper { padding: 12px 16px; max-width: 1100px; margin: 0 auto; }
    .swagger-ui .info { margin: 12px 0 16px; padding: 16px; background: #18181b; border: 1px solid #27272a; border-radius: 12px; }
    .swagger-ui .info .title { font-size: 1.25rem !important; color: #f4f4f5 !important; margin: 0 0 6px !important; }
    .swagger-ui .info .description { color: #a1a1aa !important; font-size: 0.8125rem !important; line-height: 1.5 !important; }
    .swagger-ui .scheme-container { background: transparent !important; box-shadow: none !important; padding: 0 0 12px !important; }
    .swagger-ui .servers label select { background: #18181b !important; color: #f4f4f5 !important; border: 1px solid #27272a !important; border-radius: 8px !important; padding: 6px 10px !important; }
    .swagger-ui .opblock { border-radius: 12px !important; margin: 0 0 10px 0 !important; background: #18181b !important; border: 1px solid #27272a !important; }
    .swagger-ui .opblock-summary { padding: 10px 14px !important; }
    .swagger-ui .opblock-summary-method { border-radius: 6px !important; font-size: 0.75rem !important; font-weight: 700 !important; }
    .swagger-ui .opblock-summary-path { color: #f4f4f5 !important; font-size: 0.8125rem !important; }
    .swagger-ui .opblock-summary-description { color: #a1a1aa !important; font-size: 0.75rem !important; }
    .swagger-ui .opblock-body { background: #18181b !important; color: #f4f4f5 !important; border-top: 1px solid #27272a !important; }
    .swagger-ui input[type="text"], .swagger-ui textarea, .swagger-ui select { background: #09090b !important; color: #f4f4f5 !important; border: 1px solid #3f3f46 !important; border-radius: 8px !important; }
    .swagger-ui .btn { border-radius: 8px !important; }
    .swagger-ui .btn.execute { background: #f4b7b9 !important; color: #18181b !important; font-weight: 700 !important; border: none !important; }
    .swagger-ui .highlight-code, .swagger-ui pre { background: #09090b !important; color: #f4f4f5 !important; border: 1px solid #27272a !important; border-radius: 8px !important; }
    .swagger-ui table thead tr th { color: #a1a1aa !important; border-bottom: 1px solid #27272a !important; }
    .swagger-ui table tbody tr td { border-bottom: 1px solid #27272a !important; color: #f4f4f5 !important; }
    .swagger-ui svg.arrow { fill: #f4f4f5 !important; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.11.0/swagger-ui-bundle.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.11.0/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function() {
      const ui = SwaggerUIBundle({
        url: "${baseUrl}/openapi.json",
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIStandalonePreset
        ],
        layout: "BaseLayout",
        requestInterceptor: (req) => {
          if (!req.headers.Authorization) {
            req.headers.Authorization = "Bearer ${cleanToken}";
          }
          return req;
        }
      });
      window.ui = ui;
      ui.preauthorizeApiKey('bearerAuth', '${cleanToken}');
    };
  </script>
</body>
</html>`;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(200).send(swaggerHtml);
    }

    // ─── ROTA 1.1: Manifesto de Plugin OpenAI (/.well-known/ai-plugin.json, /ai-plugin.json, plugin.json) ──
    if (
      req.method === 'GET' &&
      (
        rawPath === '.well-known/ai-plugin.json' ||
        rawPath === 'ai-plugin.json' ||
        rawPath === '.well-known/plugin.json' ||
        rawPath === 'plugin.json'
      )
    ) {
      const isDev = !isProd;
      const pluginManifest = {
        schema_version: 'v1',
        name_for_human: isDev ? 'Luisices Dev' : 'Luisices Ateliê',
        name_for_model: 'luisices',
        description_for_human: 'Assistente de produção, pedidos, clientes e precificação do Ateliê Luisices.',
        description_for_model: 'Ferramentas do sistema Luisices para consultar pedidos por status/data, detalhes de clientes, resumo operacional e calcular precificação (modo Margem de Lucro % por padrão).',
        auth: {
          type: 'oauth',
          client_url: `${oauthApiOrigin}/oauth/authorize`,
          scope: Object.values(MCP_SCOPES).map((s) => s.id).join(' '),
          authorization_url: `${oauthApiOrigin}/oauth/token`,
          authorization_content_type: 'application/x-www-form-urlencoded',
          verification_tokens: {},
        },
        api: {
          type: 'openapi',
          url: `${baseUrl}/openapi.json`,
          is_user_authenticated: false,
        },
        logo_url: `https://${isDev ? 'dev.luisices.com.br' : 'luisices.com.br'}/images/chatgpt-plugin-icon.png`,
        contact_email: 'contato@luisices.com.br',
        legal_info_url: 'https://luisices.com.br',
      };
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).json(pluginManifest);
    }

    // ─── ROTA 2: Health Check (/ ou /health) e GET /mcp ──────────────────────
    if (req.method === 'GET' && rawPath === 'mcp') {
      const acceptHeader = String(req.headers.accept || '').toLowerCase();
      if (acceptHeader.includes('text/event-stream')) {
        res.setHeader('Allow', 'POST, OPTIONS');
        return res.status(405).json({
          error: 'METHOD_NOT_ALLOWED',
          message: 'SSE GET stream não habilitado; utilize POST /mcp.',
        });
      }
    }

    if (req.method === 'GET' && (rawPath === '' || rawPath === 'health' || rawPath === 'mcp')) {
      return res.status(200).json({
        status: 'online',
        service: 'Luisices MCP & ChatGPT Tools Endpoint',
        version: '1.0.0',
        environment: process.env.GCLOUD_PROJECT || 'dev',
        schemaUrl: `${baseUrl}/openapi.json`,
        pluginManifestUrl: `${baseUrl}/.well-known/ai-plugin.json`,
      });
    }

    // ─── ROTA 3: Suporte ao Protocolo Nativo MCP JSON-RPC 2.0 ─────────────
    // Suporta qualquer cliente MCP (Cursor, Claude Desktop, ChatGPT MCP connector, etc.)
    const isMcpRpc = req.method === 'POST' && (
      req.body?.jsonrpc === '2.0' ||
      (typeof req.body?.method === 'string' && !matchTool)
    );

    if (isMcpRpc) {
      const rpcId = req.body?.id ?? null;
      const method = req.body?.method;
      const params = req.body?.params || {};
      const respondMcpAuthFailure = (authResult) => {
        if (authResult.status === 429) {
          res.setHeader('Retry-After', String(3600 - (Math.floor(Date.now() / 1000) % 3600)));
        }
        if ((authResult.status || 401) === 401) {
          const authorization = req.headers.authorization || req.headers.Authorization || '';
          res.setHeader('WWW-Authenticate', buildBearerChallenge(/^Bearer\s+\S+/i.test(authorization), oauthApiOrigin));
        }
        return res.status(authResult.status || 401).json({
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: -32001,
            message: authResult.message || 'Falha de autenticação. Realize o login via OAuth 2.1.',
            data: {
              authorization_uri: `${oauthApiOrigin}/oauth/authorize`,
            },
          },
        });
      };
      if ((rpcId !== null && typeof rpcId !== 'string' && typeof rpcId !== 'number') || !params || typeof params !== 'object' || Array.isArray(params)) {
        return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Requisição JSON-RPC inválida.' } });
      }

      // 3.1 Handshake Inicial: initialize
      if (method === 'initialize') {
        return res.status(200).json({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            protocolVersion: params.protocolVersion || '2024-11-05',
            capabilities: {
              tools: {
                listChanged: false,
              },
              resources: { listChanged: false },
            },
            serverInfo: {
              name: 'luisices-mcp-server',
              version: '1.0.0',
            },
            instructions: MCP_ASSISTANT_INSTRUCTIONS,
          },
        });
      }

      // 3.2 Notificações MCP (ex.: notifications/initialized, notifications/cancelled)
      if (method === 'notifications/initialized' || (typeof method === 'string' && method.startsWith('notifications/'))) {
        return res.status(202).send('');
      }

      // 3.3 Ping
      if (method === 'ping') {
        return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: {} });
      }

      // 3.4 Listagem de Ferramentas: tools/list
      if (method === 'tools/list') {
        const authResult = await validateMcpRequest(req, db);
        if (!authResult.success) return respondMcpAuthFailure(authResult);
        const allowedScopes = authResult.keyData.scopes || [];

        const { TOOLS_METADATA } = getOpenApiModule();
        const filteredTools = TOOLS_METADATA.filter((tool) => {
          if (allowedScopes.includes('*')) return true;
          const acceptedScopes = getAcceptedToolScopes(tool.name);
          if (acceptedScopes.length > 0) {
            return acceptedScopes.some((s) => allowedScopes.includes(s));
          }
          return allowedScopes.includes(tool.scope);
        });

        return res.status(200).json({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            tools: filteredTools.map((t) => ({
              name: t.name,
              description: `${t.summary}: ${t.description}`,
              inputSchema: { ...(t.requestBody || { type: 'object', properties: {} }), additionalProperties: false },
              ...(t.name === 'get_order_edit_form' ? {
                _meta: {
                  ui: { resourceUri: 'ui://luisices/order-edit/v4.html' },
                  'openai/outputTemplate': 'ui://luisices/order-edit/v4.html',
                },
              } : t.name === 'get_order_form' ? {
                _meta: {
                  ui: { resourceUri: 'ui://luisices/order-create/v4.html' },
                  'openai/outputTemplate': 'ui://luisices/order-create/v4.html',
                },
              } : t.name === 'get_quote_form' ? {
                _meta: {
                  ui: { resourceUri: 'ui://luisices/quote-form/v3.html' },
                  'openai/outputTemplate': 'ui://luisices/quote-form/v3.html',
                },
              } : t.name === 'get_order_payment_form' ? {
                _meta: {
                  ui: { resourceUri: 'ui://luisices/payment-register/v3.html' },
                  'openai/outputTemplate': 'ui://luisices/payment-register/v3.html',
                },
              } : t.name === 'query_orders_view' ? {
                _meta: {
                  ui: { resourceUri: 'ui://luisices/order-list/v2.html' },
                  'openai/outputTemplate': 'ui://luisices/order-list/v2.html',
                },
              } : {}),
            })),
          },
        });
      }

      // MCP Apps: widgets de pedido, orçamento e registro de pagamento.
      if (method === 'resources/list') {
        const authResult = await validateMcpRequest(req, db);
        if (!authResult.success) return respondMcpAuthFailure(authResult);
        const scopes = authResult.keyData.scopes || [];
        const resources = [];
        if (scopes.includes('*') || scopes.includes('orders:update')) {
          resources.push({
            uri: 'ui://luisices/order-edit/v4.html',
            name: 'Formulário de edição de pedido',
            description: 'Formulário interativo para revisar o pedido, editar produtos, quantidades e preços unitários e conferir o total antes de salvar.',
            mimeType: 'text/html;profile=mcp-app',
          });
        }
        if (scopes.includes('*') || scopes.includes('orders:draft') || scopes.includes('orders:create')) {
          resources.push({
            uri: 'ui://luisices/order-create/v4.html',
            name: 'Formulário de criação de pedido',
            description: 'Formulário interativo para criar um novo pedido com múltiplos itens, brindes, permuta e pagamento inicial.',
            mimeType: 'text/html;profile=mcp-app',
          });
        }
        if (scopes.includes('*') || scopes.includes('quotes:write')) {
          resources.push({
            uri: 'ui://luisices/quote-form/v3.html',
            name: 'Formulário de orçamento',
            description: 'Formulário interativo para criar ou editar um orçamento e revisar os dados antes de confirmar.',
            mimeType: 'text/html;profile=mcp-app',
          });
        }
        if (scopes.includes('*') || scopes.includes('payments:write')) {
          resources.push({
            uri: 'ui://luisices/payment-register/v3.html',
            name: 'Formulário de registro de pagamento',
            description: 'Formulário para informar e revisar um pagamento recebido antes do registro.',
            mimeType: 'text/html;profile=mcp-app',
          });
        }
        if (scopes.includes('*') || scopes.includes('orders:read')) {
          resources.push({
            uri: 'ui://luisices/order-list/v2.html',
            name: 'Lista de pedidos',
            description: 'Resumo responsivo e somente para consulta dos pedidos retornados pela busca, respeitando os dados financeiros autorizados.',
            mimeType: 'text/html;profile=mcp-app',
          });
        }
        return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { resources } });
      }

      if (method === 'resources/read') {
        const authResult = await validateMcpRequest(req, db);
        if (!authResult.success) return respondMcpAuthFailure(authResult);
        const scopes = authResult.keyData.scopes || [];
        if (params.uri === 'ui://luisices/order-edit/v4.html') {
          if (!scopes.includes('*') && !scopes.includes('orders:update')) {
            return res.status(200).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Permissão negada para carregar o formulário de edição.' } });
          }
          const { ORDER_EDIT_WIDGET_HTML } = require('./orderEditWidget');
          return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { contents: [{
            uri: params.uri,
            mimeType: 'text/html;profile=mcp-app',
            text: ORDER_EDIT_WIDGET_HTML,
            _meta: {
              ui: { prefersBorder: true, domain: new URL(baseUrl).origin },
              'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] },
            },
          }] } });
        }
        if (params.uri === 'ui://luisices/order-create/v4.html') {
          if (!scopes.includes('*') && !scopes.includes('orders:draft') && !scopes.includes('orders:create')) {
            return res.status(200).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Permissão negada para carregar o formulário de criação.' } });
          }
          const { getOrderCreateWidgetHtml } = require('./orderCreateWidget');
          const html = typeof getOrderCreateWidgetHtml === 'function' ? getOrderCreateWidgetHtml() : '';
          return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { contents: [{
            uri: params.uri,
            mimeType: 'text/html;profile=mcp-app',
            text: html,
            _meta: {
              ui: { prefersBorder: true, domain: new URL(baseUrl).origin },
              'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] },
            },
          }] } });
        }
        if (params.uri === 'ui://luisices/quote-form/v3.html') {
          if (!scopes.includes('*') && !scopes.includes('quotes:write')) {
            return res.status(200).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Permissão negada para carregar o formulário de orçamento.' } });
          }
          const { QUOTE_WIDGET_HTML } = require('./quoteWidget');
          return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { contents: [{ uri: params.uri, mimeType: 'text/html;profile=mcp-app', text: QUOTE_WIDGET_HTML, _meta: { ui: { prefersBorder: true, domain: new URL(baseUrl).origin }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] } } }] } });
        }
        if (params.uri === 'ui://luisices/payment-register/v3.html') {
          if (!scopes.includes('*') && !scopes.includes('payments:write')) {
            return res.status(200).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Permissão negada para carregar o formulário de pagamento.' } });
          }
          const { PAYMENT_WIDGET_HTML } = require('./paymentWidget');
          return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { contents: [{ uri: params.uri, mimeType: 'text/html;profile=mcp-app', text: PAYMENT_WIDGET_HTML, _meta: { ui: { prefersBorder: true, domain: new URL(baseUrl).origin }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] } } }] } });
        }
        if (params.uri === 'ui://luisices/order-list/v2.html') {
          if (!scopes.includes('*') && !scopes.includes('orders:read')) {
            return res.status(200).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'Permissão negada para carregar a lista de pedidos.' } });
          }
          const { ORDER_LIST_WIDGET_HTML } = require('./orderListWidget');
          return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: { contents: [{
            uri: params.uri,
            mimeType: 'text/html;profile=mcp-app',
            text: ORDER_LIST_WIDGET_HTML,
            _meta: {
              ui: { prefersBorder: true, domain: new URL(baseUrl).origin },
              'openai/ui': { availableDisplayModes: ['inline'] },
            },
          }] } });
        }
        return res.status(200).json({ jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: 'Recurso MCP não encontrado.' } });
      }

      // 3.5 Execução de Ferramentas: tools/call
      if (method === 'tools/call') {
        const toolName = params.name;
        const toolArgs = params.arguments || {};

        const authResult = await validateMcpRequest(req, db);
        if (!authResult.success) {
          return respondMcpAuthFailure(authResult);
        }

        const { keyData, scope, keyHash } = authResult;
        const requiredScope = TOOL_SCOPE_MAP[toolName];
        const acceptedScopes = getAcceptedToolScopes(toolName);
        if (!requiredScope || acceptedScopes.length === 0) {
          return res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: -32601,
              message: 'Não consegui identificar a ação solicitada. Tente novamente com outra solicitação.',
            },
          });
        }

        const keyScopes = keyData.scopes || [];
        const hasScope = keyScopes.includes('*') || acceptedScopes.some((s) => keyScopes.includes(s));
        if (!hasScope) {
          return res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: -32003,
              message: 'Esta ação não está liberada para sua conta. Peça a um administrador para revisar seu acesso.',
            },
          });
        }

        const matchedScope = acceptedScopes.find((s) => keyScopes.includes(s)) || requiredScope;
        const scopeDef = Object.values(MCP_SCOPES).find((s) => s.id === matchedScope);
        if (scopeDef?.requiresAdmin && !scope.isAdmin) {
          return res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: -32003,
              message: 'Esta ação está disponível apenas para um administrador da conta.',
            },
          });
        }

        const startTime = Date.now();
        try {
          const aiServices = traceMcpStep('services', () => getSharedMcpServices(db));
          const { toolsExecutor } = aiServices;
          const executionScope = { ...scope, orderSource: getOrderSourceFromCredential(keyData) };
          const result = await executeScopedToolByName(toolsExecutor, toolName, toolArgs, executionScope, keyScopes);
          const executionTimeMs = Date.now() - startTime;
          touchKeyUsage(db, keyHash);
          recordMcpAuditLog(db, {
            toolName,
            keyId: keyData.keyId,
            callerUid: scope.uid,
            callerName: scope.displayName || scope.email,
            clientProtocol: 'mcp-rpc',
            executionTimeMs,
            success: true,
            orderNumber: result?.orderNumber || null,
          });

          const widgetUri = TOOL_WIDGET_URIS[toolName] || null;
          const hasUiWidget = Boolean(widgetUri) && isUiCapableMcpRequest(req, params);
          const structuredContent = (() => {
            if (!result || typeof result !== 'object') return { result };
            if (toolName === 'get_order_form' && hasUiWidget) {
              const { formMarkdown: _omittedFormMarkdown, ...widgetResult } = result;
              return {
                ...widgetResult,
                instructions: 'Use o widget interativo exibido para preencher e confirmar o pedido.',
              };
            }
            return result;
          })();

          return res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [
                {
                  type: 'text',
                  text: formatToolResultText(toolName, result, { hasUiWidget }),
                },
              ],
              structuredContent,
              isError: false,
            },
          });
        } catch (execErr) {
          const executionTimeMs = Date.now() - startTime;
          if (publicToolError(execErr).status >= 500) {
            await captureApiError(execErr, { module: 'mcp', tool: toolName, protocol: 'mcp-rpc' });
          }
          recordMcpAuditLog(db, {
            toolName,
            keyId: keyData.keyId,
            callerUid: scope.uid,
            callerName: scope.displayName || scope.email,
            clientProtocol: 'mcp-rpc',
            executionTimeMs,
            success: false,
            errorMessage: execErr.code || 'tool_execution_error',
          });

          return res.status(200).json({
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: execErr.code === 'permission-denied' ? -32003 : execErr.code === 'invalid-argument' ? -32602 : execErr.code === 'failed-precondition' || execErr.code === 'already-exists' ? -32009 : -32603,
              message: publicToolError(execErr).message,
            },
          });
        }
      }

      return res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32601,
          message: `Método MCP '${method}' não implementado.`,
        },
      });
    }

    // ─── ROTA 4: Execução de Ferramentas via REST / OpenAPI (POST /tools/:toolName) ─
    if (matchTool) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, OPTIONS');
        return res.status(405).json({
          error: 'METHOD_NOT_ALLOWED',
          message: 'Utilize o método POST para executar ferramentas de IA.',
        });
      }

      const toolName = matchTool[1];

      // 1. Validação de Autenticação, Status Global, Status do Usuário e Rate Limiter
      const authResult = await validateMcpRequest(req, db);
      if (!authResult.success) {
        if (authResult.status === 429) res.setHeader('Retry-After', String(3600 - (Math.floor(Date.now() / 1000) % 3600)));
        if (authResult.status === 401) {
          const authorization = req.headers.authorization || req.headers.Authorization || '';
          res.setHeader('WWW-Authenticate', buildBearerChallenge(/^Bearer\s+\S+/i.test(authorization), oauthApiOrigin));
        }
        return res.status(authResult.status).json({
          error: authResult.code,
          message: authResult.message,
          authorization_uri: `${oauthApiOrigin}/oauth/authorize`,
        });
      }

      const { keyData, scope, keyHash, requestedKeyScopes } = authResult;

      // 2. Validação se a ferramenta existe no catálogo do sistema
      const requiredScope = TOOL_SCOPE_MAP[toolName];
      const acceptedScopes = getAcceptedToolScopes(toolName);
      if (!requiredScope || acceptedScopes.length === 0) {
        return res.status(404).json({
          error: 'TOOL_NOT_FOUND',
          message: `Ferramenta '${toolName}' não reconhecida pelo sistema Luisices.`,
        });
      }

      // 3. Validação Granular de Escopo da Chave
      const keyScopes = keyData.scopes || [];
      const hasScope = keyScopes.includes('*') || acceptedScopes.some((s) => keyScopes.includes(s));
      if (!hasScope) {
        const scopeInfo = Object.values(MCP_SCOPES).find((s) => s.id === requiredScope);
        const keyHasScope = requestedKeyScopes?.includes('*') || acceptedScopes.some((s) => requestedKeyScopes?.includes(s));
        if (keyHasScope) {
          return res.status(403).json({
            error: 'PROFILE_SCOPE_PERMISSION_DENIED',
            message: `A chave possui '${requiredScope}', mas o perfil vinculado não permite este escopo. Confira as permissões MCP granulares do perfil e as permissões do módulo (${scopeInfo?.label || 'recurso restrito'}).`,
          });
        }
        return res.status(403).json({
          error: 'SCOPE_PERMISSION_DENIED',
          message: `Permissão negada: esta chave não possui o escopo '${requiredScope}' (${scopeInfo?.label || 'recurso restrito'}).`,
        });
      }

      // 4. Validação Granular de Restrição por Papel (ex: DRE financeiro apenas para admin)
      const matchedScope = acceptedScopes.find((s) => keyScopes.includes(s)) || requiredScope;
      const scopeDef = Object.values(MCP_SCOPES).find((s) => s.id === matchedScope);
      if (scopeDef?.requiresAdmin && !scope.isAdmin) {
        return res.status(403).json({
          error: 'ADMIN_REQUIRED',
          message: 'Esta ação está disponível apenas para um administrador da conta.',
        });
      }

      // 5. Execução Segura da Ferramenta no Núcleo de IA
      let args;
      try {
        args = traceMcpStep('validate_request', () => getValidationModule().validateToolArguments(toolName, req.body));
      } catch (validationError) {
        return res.status(400).json({ error: 'INVALID_ARGUMENT', message: publicErrorMessage(validationError) });
      }
      const aiServices = traceMcpStep('services', () => getSharedMcpServices(db));
      const { toolsExecutor } = aiServices;

      const startTime = Date.now();
      try {
        const executionScope = { ...scope, orderSource: getOrderSourceFromCredential(keyData) };
        const result = await executeScopedToolByName(toolsExecutor, toolName, args, executionScope, keyScopes);
        const executionTimeMs = Date.now() - startTime;

        // 6. Atualização assíncrona das métricas da chave (lastUsedAt, totalCalls)
        touchKeyUsage(db, keyHash);
        recordMcpAuditLog(db, {
          toolName,
          keyId: keyData.keyId,
          callerUid: scope.uid,
          callerName: scope.displayName || scope.email,
          clientProtocol: 'openapi-rest',
          executionTimeMs,
          success: true,
          orderNumber: result?.orderNumber || null,
        });

        // 7. Resposta estruturada e enxuta para economia de tokens no ChatGPT com resumo humanizado
        const summary = formatToolResultText(toolName, result);
        return res.status(200).json({
          success: true,
          tool: toolName,
          timestamp: new Date().toISOString(),
          summary,
          data: result,
        });
      } catch (execErr) {
        const executionTimeMs = Date.now() - startTime;
        if (publicToolError(execErr).status >= 500) {
          await captureApiError(execErr, { module: 'mcp', tool: toolName });
        }
        console.error(`[MCP] Falha na ferramenta ${toolName} (${execErr.code || 'tool_execution_error'}).`);
        recordMcpAuditLog(db, {
          toolName,
          keyId: keyData.keyId,
          callerUid: scope.uid,
          callerName: scope.displayName || scope.email,
          clientProtocol: 'openapi-rest',
          executionTimeMs,
          success: false,
          errorMessage: execErr.code || 'tool_execution_error',
        });

        const safeError = publicToolError(execErr);
        return res.status(safeError.status).json({ error: safeError.code, message: safeError.message });
      }
    }

    // ─── Rota Desconhecida ───────────────────────────────────────────────────
    return res.status(404).json({
      error: 'NOT_FOUND',
      message: `Rota '${rawPath}' não encontrada. Consulte o schema em /openapi.json.`,
    });
    } catch (error) {
      await captureApiError(error, { module: 'mcp', route: 'http' });
      console.error('[chatGptToolsEndpoint] Erro fatal não tratado.');
      return res.status(500).json({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Erro interno no servidor ao processar requisição.',
      });
    }
  })
);

module.exports = {
  chatGptToolsEndpoint,
  isAllowedVercelMcpOrigin,
  resolveTrustedMcpOAuthOrigin,
  resolveMcpOAuthApiOrigin,
  resolveMcpPublicBaseUrl,
  executeScopedToolByName,
  publicToolError,
  buildBearerChallenge,
};
