/**
 * Módulo de Autenticação OAuth 2.1 com Authorization Code + PKCE (S256)
 * e Descoberta de Metadados de Recursos Protegidos para MCP / ChatGPT.
 */

const crypto = require('crypto');
const { COLLECTIONS, MCP_SCOPES } = require('./constants');
const { getCallerScope } = require('../ai/authorization');
const { moduleAllowsMcpScope } = require('./profilePermissions');
const { getTrustedClientIp } = require('../originProtection');
const NOOP_MCP_SPAN = {
  setAttribute: () => {},
  setAttributes: () => {},
  setStatus: () => {},
};
let traceMcpStep = (_phase, work) => work(NOOP_MCP_SPAN);
try {
  ({ traceMcpStep } = require('./tracing'));
} catch {
  // Ambiente sem @sentry/node (ex.: Vercel Functions) executa sem span do Sentry.
}

const APP_ORIGIN = (req) => req?.mcpOAuthOrigin === 'https://api.beta.luisices.com.br'
  ? 'https://beta.luisices.com.br'
  : process.env.VERCEL_MCP_APP_ORIGIN
  ? process.env.VERCEL_MCP_APP_ORIGIN
  : process.env.VERCEL_MCP_ORIGIN
    ? process.env.VERCEL_MCP_ORIGIN
  : (process.env.GCLOUD_PROJECT === 'papelaria-dashboard' || process.env.GCP_PROJECT === 'papelaria-dashboard'
    ? 'https://luisices.com.br' : 'https://dev.luisices.com.br');
const OAUTH_ORIGIN = (req) => req?.mcpOAuthOrigin || (process.env.VERCEL_MCP_ORIGIN
  ? process.env.VERCEL_MCP_ORIGIN
  : (process.env.GCLOUD_PROJECT === 'papelaria-dashboard' || process.env.GCP_PROJECT === 'papelaria-dashboard'
    ? 'https://api.luisices.com.br' : 'https://api.dev.luisices.com.br'));
const ALL_SCOPE_IDS = Object.values(MCP_SCOPES).map((scope) => scope.id);
const ALLOWED_SCOPES = new Set(ALL_SCOPE_IDS);
const INTERNAL_OAUTH_CLIENT = Object.freeze({
  clientId: 'chatgpt-mcp',
  clientName: 'ChatGPT MCP (cliente interno legado)',
  redirectUris: ['https://chatgpt.com/aip/g-mcp/oauth/callback'],
  enabled: true,
  tokenEndpointAuthMethod: 'none',
  grantTypes: ['authorization_code', 'refresh_token'],
  responseTypes: ['code'],
});

function isOAuthClientId(value) {
  return value === INTERNAL_OAUTH_CLIENT.clientId || (typeof value === 'string' && /^client_[a-f0-9]{24}$/.test(value));
}

function tokenDocumentId(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// ─── Renovação OAuth: graça de 90s, replay do predecessor e reuso ─────────
// Rotação continua estrita (refresh de uso único), mas há duas janelas
// distintas para o par imediatamente anterior:
// - access anterior: válido só por 90s após a rotação (graça curta);
// - refresh predecessor imediato: reapresentado em até 7 dias devolve o
//   MESMO par vigente (replay idempotente), sem cunhar par novo e sem
//   estender a janela. Evidência de produção (15/12/2026): o surrogate do
//   Muse reapresentou o predecessor 6h após a rotação (réplica/cache
//   dessincronizado ou retry tardio) e a revogação por reuso derrubou a
//   sessão inteira — pior que o invalid_grant anterior à graça. Tradeoff
//   explícito: por até 7 dias (ou até a próxima rotação, o que vier antes,
//   pois aí ele deixa de ser o predecessor imediato) o predecessor vale
//   como credencial equivalente ao vigente para quem já o detém, sempre
//   com vínculos cliente/usuário/recurso/perfil/teto revalidados. É o
//   preço de tolerar cliente com réplicas dessincronizadas; o ganho é não
//   derrubar a sessão legítima. Reuso de refresh MAIS ANTIGO que o
//   predecessor imediato, ou do predecessor após os 7 dias, continua
//   revogando a sessão/família com evento de segurança (RFC 9700): esse é
//   o sinal que resta de roubo/replay fora do padrão observado.
const REFRESH_GRACE_MS = 90 * 1000;
const PREVIOUS_REFRESH_REPLAY_MS = 7 * 24 * 3600 * 1000;
const REFRESH_KNOWN_PARAMS = ['grant_type', 'refresh_token', 'client_id', 'resource', 'scope'];
// Parâmetros de autenticação/confusão nunca são "desconhecidos inofensivos":
// cliente é público (none); client_secret/Basic já são recusados antes.
const REFRESH_REJECTED_PARAMS = ['client_assertion', 'client_assertion_type', 'assertion', 'password'];

// Par derivado deterministicamente na rotação, sem guardar token em claro e
// sem segredo de ambiente novo: HMAC-SHA256 chaveado pelo refresh apresentado
// (256 bits, só quem o detém pode chavear), com mensagem de domínio
// (versão + sessionId + geração + tipo + nonce de graça da geração).
// Por que isso não adiciona risco além do replay de graça em si:
// - Quem só tem o refresh anterior NÃO deriva o par offline: falta o nonce
//   aleatório de 256 bits da geração, que só existe no documento da sessão,
//   nunca é enviado ao cliente nem registrado em log. O único caminho para
//   esse detentor é apresentar o token ao servidor dentro da graça, com
//   vínculos (cliente/usuário/recurso/perfil/teto) revalidados — exatamente
//   o replay de graça aprovado, que devolve o mesmo par e nada novo cunha.
// - Quem só tem o banco (hashes + nonce + sessionId) não deriva nada: falta
//   a chave, que é o refresh em claro, nunca persistido.
// - Vazamento combinado (refresh anterior em claro + snapshot do banco)
//   deriva no máximo o par daquela geração: a geração seguinte usa nonce
//   novo ainda inexistente no snapshot, e usar o par derivado depois da
//   próxima rotação cai nas regras de graça/reuso (fora da janela, revoga).
//   Sem o nonce, sessionId+geração permitiriam derivar a cadeia inteira.
// O nonce é apagado na revogação por reuso e substituído a cada rotação.
function deriveRefreshPair(presentedRefreshToken, sessionId, generation, graceNonce) {
  const derive = (type) => crypto
    .createHmac('sha256', String(presentedRefreshToken))
    .update(['luisices-oauth-refresh-v1', String(sessionId), String(generation), type, String(graceNonce)].join('\0'))
    .digest('hex');
  return {
    accessToken: `lui_oauth_at_${derive('access')}`,
    refreshToken: `lui_oauth_rt_${derive('refresh')}`,
  };
}

function refreshLogContext(body, extra = {}) {
  const unknownParams = Object.keys(body || {})
    .filter((key) => !REFRESH_KNOWN_PARAMS.includes(key))
    .slice(0, 10)
    .map((key) => String(key).slice(0, 64));
  return {
    ...(typeof body?.client_id === 'string' ? { clientId: body.client_id.slice(0, 128) } : {}),
    ...(typeof body?.refresh_token === 'string' && /^lui_oauth_rt_[a-f0-9]{64}$/.test(body.refresh_token)
      ? { refreshTokenHashPrefix: tokenDocumentId(body.refresh_token).slice(0, 12) } : {}),
    ...(unknownParams.length ? { unknownParams } : {}),
    ...extra,
  };
}

// Log estruturado de desfecho do refresh: motivo interno sempre, token em
// claro nunca (só prefixo do hash), nonce de graça nunca, valor de parâmetro
// desconhecido/segredo nunca (só nomes). sessionId é identificador, não
// segredo — a derivação também exige o nonce, que não é logado.
function logOAuthRefresh(outcome, reason, context = {}) {
  const entry = {
    event: 'oauth_refresh',
    outcome,
    reason,
    timestamp: new Date().toISOString(),
    ...context,
  };
  const line = JSON.stringify(entry);
  if (outcome === 'reuse_detected') console.warn(line);
  else console.info(line);
}

function refreshFailure(oauthError, reason, context = {}) {
  const err = new Error(reason);
  err.oauthError = oauthError;
  err.reason = reason;
  err.logContext = context;
  return err;
}

function storedScopes(doc) {
  if (!doc) return null;
  if (typeof doc.scope === 'string' && doc.scope) return parseScopes(doc.scope);
  if (Array.isArray(doc.scopes) && doc.scopes.length
      && doc.scopes.every((scope) => typeof scope === 'string' && ALLOWED_SCOPES.has(scope))) {
    return [...new Set(doc.scopes)];
  }
  return null;
}

function normalizeOAuthResource(value, req) {
  const expectedResource = OAUTH_ORIGIN(req);
  if (value === undefined || value === null || value === '') return expectedResource;
  if (typeof value !== 'string' || value.length > 2048) return null;
  if (value === expectedResource) return expectedResource;
  if (value === `${expectedResource}/mcp` || value === `${expectedResource}/chatGptToolsEndpoint`) {
    return expectedResource;
  }
  return null;
}

async function getOAuthClient(db, clientId, transaction) {
  if (clientId === INTERNAL_OAUTH_CLIENT.clientId) return INTERNAL_OAUTH_CLIENT;
  const ref = db.collection('oauthClients').doc(clientId);
  const snap = transaction ? await transaction.get(ref) : await ref.get();
  return snap.exists ? snap.data() : null;
}

function validRedirectUri(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const uri = new URL(value);
    if (uri.username || uri.password || uri.hash || value.includes('#') || /^(?:https?):\/\/[^/?#]*@/i.test(value) || uri.href !== value) return false;
    if (uri.protocol === 'https:') return true;
    return uri.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname) && Boolean(uri.port);
  } catch (_err) {
    return false;
  }
}

// Metadados informativos RFC 7591 (client_uri, logo_uri, tos_uri, policy_uri):
// somente HTTPS, sem credenciais nem fragmento. Não são persistidos.
function validClientMetadataUri(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const uri = new URL(value);
    // Sem exigir serialização canônica: "https://example.com" e porta padrão
    // explícita são URIs válidas, embora href as normalize.
    return uri.protocol === 'https:' && !uri.username && !uri.password && !uri.hash
      && !value.includes('#') && !/\s/.test(value) && !/^https?:\/\/[^/?#]*@/i.test(value);
  } catch (_err) {
    return false;
  }
}

function parseScopes(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const scopes = [...new Set(value.trim().split(/\s+/).filter(Boolean))];
  if (!scopes.length || scopes.some((scope) => !ALLOWED_SCOPES.has(scope))) return null;
  return scopes;
}

function getEffectiveUserScopes(requestedScopes, userProfile) {
  if (!Array.isArray(requestedScopes) || requestedScopes.length === 0) {
    return [];
  }

  const serverSupportedScopeIds = Object.values(MCP_SCOPES).map((s) => s.id);
  const validRequested = requestedScopes.filter((s) => serverSupportedScopeIds.includes(s));
  if (validRequested.length === 0) {
    return [];
  }

  const isAdmin = Boolean(userProfile && userProfile.role === 'admin');

  // Escopos permitidos pelo papel (role)
  const roleAllowedScopeIds = Object.values(MCP_SCOPES)
    .filter((s) => isAdmin || !s.requiresAdmin)
    .map((s) => s.id);

  // Checa escopos granulares configurados no perfil (permissions.mcpScopes > mcpScopes)
  let configuredScopes = null;
  if (userProfile?.permissions && Object.prototype.hasOwnProperty.call(userProfile.permissions, 'mcpScopes')) {
    configuredScopes = userProfile.permissions.mcpScopes;
    if (!Array.isArray(configuredScopes)) return [];
  } else if (userProfile && Object.prototype.hasOwnProperty.call(userProfile, 'mcpScopes')) {
    configuredScopes = userProfile.mcpScopes;
    if (!Array.isArray(configuredScopes)) return [];
  }

  let allowedForUser;
  if (Array.isArray(configuredScopes)) {
    if (configuredScopes.some((scope) => typeof scope !== 'string' || !serverSupportedScopeIds.includes(scope))) return [];
    // A lista salva no perfil é explícita: não amplie escopos durante a autorização.
    allowedForUser = configuredScopes.filter((s) => roleAllowedScopeIds.includes(s));
  } else {
    // Para perfis sem configuração granular, comece pelos padrões de menor privilégio.
    allowedForUser = Object.values(MCP_SCOPES)
      .filter((scope) => scope.defaultGranted && roleAllowedScopeIds.includes(scope.id))
      .map((scope) => scope.id);
  }

  // Interseção estrita com os escopos solicitados. Nunca adiciona escopos extras!
  return validRequested.filter((s) => allowedForUser.includes(s) && moduleAllowsMcpScope(s, userProfile));
}


// ─── Autosserviço de integrações OAuth (clientes manuais e vínculo) ─────────
// Spec: specs/features/mcp-oauth-self-service-integrations/spec.md
const MANUAL_CLIENT_LIMIT = 5;
const MANUAL_CLIENT_UNUSED_TTL_MS = 30 * 24 * 3600 * 1000;
const MANUAL_CLIENT_CREATE_RATE_LIMIT_PER_HOUR = 10;

function oauthClientError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Tenant do perfil no modelo atual: funcionário pertence ao tenant do
// administrador que o cadastrou/convidou (createdBy/invitedBy, mesma regra
// de employeeHasTenantPerm nas Firestore Rules); os demais são o próprio
// tenant. Sem vínculo válido, o funcionário é o próprio tenant.
function resolveOwnerTenantId(uid, profile) {
  if (profile?.role === 'funcionario') {
    const tenantId = profile.createdBy || profile.invitedBy;
    if (typeof tenantId === 'string' && tenantId.trim()) return tenantId.trim();
  }
  return uid;
}

function assertOAuthClientProfile(uid, profile) {
  if (!uid || typeof uid !== 'string') {
    throw oauthClientError('unauthenticated', 'Requer autenticação.');
  }
  if (!profile || profile.active === false || ['paused', 'inactive', 'disabled'].includes(profile.status)) {
    throw oauthClientError('permission-denied', 'Sua conta está inativa ou suspensa.');
  }
  // Mesma trava do consentimento: vale também para admin.
  if (profile.permissions?.mcpAccess === false) {
    throw oauthClientError('permission-denied', 'Você não possui permissão para acessar as integrações de MCP/ChatGPT. Solicite liberação ao administrador.');
  }
}

// Teto de escopos gravado no cliente (RF-15). Cliente legado sem `scope`
// não tem teto (null); `scope` gravado inválido falha fechado (teto vazio).
function getClientScopeCeiling(client) {
  if (!client || client.scope === undefined || client.scope === null || client.scope === '') return null;
  return parseScopes(client.scope) || [];
}

// Escopos pedidos quando o authorize omite `scope` (RFC 6749 §3.3: o
// servidor define o padrão). O padrão é o teto gravado no cliente — manual
// somente leitura continua somente leitura. Cliente dinâmico legado sem
// `scope` gravado não tem teto (RF-15), então pede todos os suportados e o
// consentimento + perfil decidem o efetivo. O cliente interno legado mantém
// o padrão histórico mínimo.
function getDefaultRequestedScopes(client) {
  const ceiling = getClientScopeCeiling(client);
  if (ceiling !== null) return ceiling;
  if (client?.clientId === INTERNAL_OAUTH_CLIENT.clientId) return ['orders:read'];
  return [...ALL_SCOPE_IDS];
}

// Efetivos = solicitados ∩ teto do cliente ∩ perfil (RF-15).
function getEffectiveClientScopes(requestedScopes, client, userProfile) {
  const ceiling = getClientScopeCeiling(client);
  const withinCeiling = ceiling === null
    ? requestedScopes
    : (Array.isArray(requestedScopes) ? requestedScopes.filter((scope) => ceiling.includes(scope)) : []);
  return getEffectiveUserScopes(withinCeiling, userProfile);
}

function clientWasUsed(client) {
  return Boolean(client?.lastAuthorizedAt || client?.usedAt);
}

// Expiração só para cliente manual nunca usado. Dinâmicos (expiresAt 0 ou
// qualquer valor legado) e manuais já usados nunca expiram por esta regra.
function isExpiredUnusedManualClient(client, now = Date.now()) {
  return client?.origin === 'manual'
    && !clientWasUsed(client)
    && Number.isFinite(client.expiresAt)
    && client.expiresAt > 0
    && client.expiresAt <= now;
}

function getOAuthClientState(client, now = Date.now()) {
  if (client?.enabled === false) return 'disabled';
  if (isExpiredUnusedManualClient(client, now)) return 'expired';
  return 'active';
}

function serializeOAuthClient(client, now = Date.now()) {
  return {
    clientId: client.clientId,
    clientName: client.clientName || 'Cliente MCP',
    redirectUris: Array.isArray(client.redirectUris) ? [...client.redirectUris] : [],
    scopes: parseScopes(client.scope) || [],
    origin: client.origin === 'manual' ? 'manual' : 'dynamic',
    enabled: client.enabled !== false,
    createdAt: client.createdAt || null,
    expiresAt: Number.isFinite(client.expiresAt) ? client.expiresAt : 0,
    state: getOAuthClientState(client, now),
  };
}

// Criação compartilhada entre registro dinâmico (RFC 7591) e autosserviço
// manual, para as regras de formato do documento não divergirem (RF-12).
function buildOAuthClientData({ clientId, clientName, redirectUris, grantTypes, responseTypes, scope, origin, extra = {} }) {
  return {
    clientId,
    clientName,
    redirectUris,
    createdAt: new Date().toISOString(),
    expiresAt: 0,
    enabled: true,
    tokenEndpointAuthMethod: 'none',
    grantTypes,
    responseTypes,
    origin,
    ...(scope ? { scope } : {}),
    ...extra,
  };
}

async function createOAuthClientDocument(db, fields) {
  const clientId = `client_${crypto.randomBytes(12).toString('hex')}`;
  const clientData = buildOAuthClientData({ ...fields, clientId });
  await db.collection('oauthClients').doc(clientId).set(clientData);
  return clientData;
}

// Auditoria no mecanismo existente (mcpAuditLogs), sem tokens. Falha de
// auditoria não desfaz a operação já concluída (mesmo padrão do endpoint).
async function recordOAuthClientAudit(db, { event, uid, profile, client }) {
  try {
    let timestamp = new Date().toISOString();
    try {
      const { FieldValue } = require('firebase-admin/firestore');
      if (FieldValue?.serverTimestamp) timestamp = FieldValue.serverTimestamp();
    } catch { /* ambiente sem firebase-admin: usa ISO */ }
    await db.collection('mcpAuditLogs').add({
      toolName: event,
      keyId: client.clientId,
      callerUid: uid,
      callerName: String(profile?.displayName || profile?.email || '').slice(0, 200),
      clientProtocol: client.origin === 'manual' ? 'oauth-manual' : 'oauth-dynamic',
      executionTimeMs: 0,
      success: true,
      errorMessage: null,
      orderNumber: null,
      event,
      clientId: client.clientId,
      origin: client.origin === 'manual' ? 'manual' : 'dynamic',
      scopes: parseScopes(client.scope) || [],
      ownerTenantId: client.ownerTenantId || null,
      timestamp,
    });
  } catch (err) {
    console.warn('[OAuth] Falha não-bloqueante ao registrar auditoria de cliente:', err.message);
  }
}

/**
 * Cria cliente manual vinculado ao usuário (autosserviço). Escopo pedido
 * fora do perfil é recusado por inteiro (CA-3), nunca reduzido em silêncio.
 */
async function createManualOAuthClient(db, { uid, profile, clientName, redirectUri, scopes, now = Date.now() } = {}) {
  assertOAuthClientProfile(uid, profile);
  if (typeof clientName !== 'string' || !clientName.trim() || clientName.trim().length > 120) {
    throw oauthClientError('invalid-argument', 'O nome do cliente deve conter de 1 a 120 caracteres.');
  }
  if (!validRedirectUri(redirectUri)) {
    throw oauthClientError('invalid-argument', 'Callback inválido; HTTPS é obrigatório, com HTTP permitido somente em loopback local com porta, sem credenciais nem fragmento.');
  }
  const validScopeIds = Object.values(MCP_SCOPES).map((scope) => scope.id);
  if (!Array.isArray(scopes) || scopes.length === 0 || new Set(scopes).size !== scopes.length
      || scopes.some((scope) => typeof scope !== 'string' || !validScopeIds.includes(scope))) {
    throw oauthClientError('invalid-argument', 'Selecione uma lista não vazia de escopos MCP válidos, sem duplicatas.');
  }
  const effectiveScopes = getEffectiveUserScopes(scopes, profile);
  if (effectiveScopes.length !== scopes.length) {
    const denied = scopes.filter((scope) => !effectiveScopes.includes(scope));
    throw oauthClientError('permission-denied', `Um ou mais escopos não estão permitidos pelas permissões do seu perfil: ${denied.join(', ')}.`);
  }
  if (!await consumeSharedRateLimit(db, `mcp-management:${uid}:create-oauth-client`, MANUAL_CLIENT_CREATE_RATE_LIMIT_PER_HOUR)) {
    throw oauthClientError('resource-exhausted', 'Limite de criação de clientes de integração excedido. Tente novamente mais tarde.');
  }

  const clientId = `client_${crypto.randomBytes(12).toString('hex')}`;
  const clientData = buildOAuthClientData({
    clientId,
    clientName: clientName.trim(),
    redirectUris: [redirectUri],
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    scope: effectiveScopes.join(' '),
    origin: 'manual',
    extra: {
      ownerUserId: uid,
      ownerTenantId: resolveOwnerTenantId(uid, profile),
      createdBy: uid,
      // Manual nunca usado expira em 30 dias; o primeiro consentimento
      // limpa a expiração (expiresAt: 0) e marca lastAuthorizedAt.
      expiresAt: now + MANUAL_CLIENT_UNUSED_TTL_MS,
    },
  });

  // Teto de 5 manuais ativos (enabled e não expirados) checado na mesma
  // transação da criação, para criações concorrentes não furarem o limite.
  await db.runTransaction(async (tx) => {
    const ownedSnap = await tx.get(db.collection('oauthClients').where('ownerUserId', '==', uid));
    const activeManual = ownedSnap.docs
      .map((doc) => doc.data())
      .filter((client) => client.origin === 'manual' && getOAuthClientState(client, now) === 'active');
    if (activeManual.length >= MANUAL_CLIENT_LIMIT) {
      throw oauthClientError('resource-exhausted', `Você já tem ${MANUAL_CLIENT_LIMIT} clientes manuais ativos. Desative um cliente antigo antes de gerar outro (a desativação é irreversível).`);
    }
    tx.create(db.collection('oauthClients').doc(clientId), clientData);
  });

  await recordOAuthClientAudit(db, { event: 'oauth_client_create', uid, profile, client: clientData });
  return serializeOAuthClient(clientData, now);
}

async function listOAuthClientsForUser(db, { uid, profile, now = Date.now() } = {}) {
  assertOAuthClientProfile(uid, profile);
  const snap = await db.collection('oauthClients').where('ownerUserId', '==', uid).get();
  return snap.docs
    .map((doc) => serializeOAuthClient({ clientId: doc.id, ...doc.data() }, now))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function revokeOAuthClientGrants(db, clientId, uid) {
  const revokedAt = new Date().toISOString();
  const affectedUserIds = new Set();
  const plans = [
    ['oauthAccessTokens', { revoked: true, revokedAt }],
    ['oauthRefreshTokens', { revoked: true, revokedAt }],
    ['oauthSessions', { active: false, revoked: true, revokedAt, revokedBy: uid, revocationReason: 'client_disabled' }],
    // Códigos ainda não trocados também morrem com o cliente.
    ['oauthAuthCodes', { used: true, revoked: true, revokedAt }],
  ];
  for (const [collectionName, update] of plans) {
    const snap = await db.collection(collectionName).where('clientId', '==', clientId).get();
    snap.docs.forEach((doc) => { if (doc.data().userId) affectedUserIds.add(doc.data().userId); });
    for (let offset = 0; offset < snap.docs.length; offset += 400) {
      const batch = db.batch();
      snap.docs.slice(offset, offset + 400).forEach((doc) => batch.set(doc.ref, update, { merge: true }));
      await batch.commit();
    }
  }
  // mcpSessionActive do perfil reflete se restou alguma sessão ativa.
  for (const userId of affectedUserIds) {
    try {
      const remaining = await db.collection('oauthSessions')
        .where('userId', '==', userId)
        .where('active', '==', true)
        .limit(1)
        .get();
      if (remaining.empty) {
        await db.collection(COLLECTIONS.USERS).doc(userId).set({ mcpSessionActive: false }, { merge: true });
      }
    } catch { /* melhor esforço, como na revogação de sessão existente */ }
  }
}

/**
 * Desativa (irreversível) um cliente do próprio usuário e revoga tokens,
 * sessões e códigos associados. Cliente de outro usuário é not-found,
 * sem vazar existência. Idempotente para o dono.
 */
async function disableOAuthClient(db, { uid, profile, clientId } = {}) {
  assertOAuthClientProfile(uid, profile);
  if (typeof clientId !== 'string' || !/^client_[a-f0-9]{24}$/.test(clientId)) {
    throw oauthClientError('invalid-argument', 'Identificador do cliente inválido.');
  }
  const clientRef = db.collection('oauthClients').doc(clientId);
  const snap = await clientRef.get();
  const client = snap.exists ? snap.data() : null;
  if (!client || client.ownerUserId !== uid) {
    throw oauthClientError('not-found', 'Cliente de integração não localizado.');
  }
  const alreadyDisabled = client.enabled === false;
  if (!alreadyDisabled) {
    await clientRef.update({
      enabled: false,
      disabledAt: new Date().toISOString(),
      disabledBy: uid,
    });
  }
  // Revoga mesmo se já estava desativado: uma tentativa anterior pode ter
  // falhado no meio e a repetição completa a revogação.
  await revokeOAuthClientGrants(db, clientId, uid);
  if (!alreadyDisabled) {
    await recordOAuthClientAudit(db, { event: 'oauth_client_disable', uid, profile, client: { clientId, ...client } });
  }
  return { clientId };
}

function authError(res, status, error, description) {
  return res.status(status).json({ error, error_description: description });
}

const RATE_LIMIT_LEASE_BATCH = 10;
const RATE_LIMIT_LEASE_MIN_REMAINING = 20;
let rateLimitStateByDb = new WeakMap();

function getRateLimitMapForDb(db) {
  let map = rateLimitStateByDb.get(db);
  if (!map) {
    map = new Map();
    rateLimitStateByDb.set(db, map);
  }
  return map;
}

function getRateLimitEntry(map, bucketKey, windowStart) {
  let entry = map.get(bucketKey);
  if (!entry || entry.windowStart !== windowStart) {
    entry = {
      windowStart,
      leaseRemaining: 0,
      reservedUpTo: 0,
      acquiredLimit: 0,
      syncPromise: null,
    };
    if (map.size >= 2048) map.clear();
    map.set(bucketKey, entry);
  }
  return entry;
}

function canUseLocalLease(entry, limit) {
  return entry.leaseRemaining > 0 && entry.acquiredLimit <= limit && entry.reservedUpTo <= limit;
}

function clearOAuthCaches() {
  rateLimitStateByDb = new WeakMap();
}

function calculateRateLimitReserve(remaining, limit) {
  if (remaining <= 0) return 0;
  if (limit < RATE_LIMIT_LEASE_MIN_REMAINING || remaining < RATE_LIMIT_LEASE_MIN_REMAINING) {
    return 1;
  }
  return Math.min(RATE_LIMIT_LEASE_BATCH, remaining);
}

async function acquireRateLimitLeasesTransaction(db, buckets, windowStart, windowMs = 3600 * 1000, stateMap = null) {
  const needsFetch = buckets.map(({ entry, limit }) => !canUseLocalLease(entry, limit));
  const fetchIndices = [];
  for (let i = 0; i < buckets.length; i += 1) {
    if (needsFetch[i]) fetchIndices.push(i);
  }

  const txResult = await db.runTransaction(async (tx) => {
    const attemptNow = Date.now();
    const attemptWindowStart = Math.floor(attemptNow / windowMs) * windowMs;
    if (attemptWindowStart !== windowStart) {
      return { windowRolledOver: true, nextNow: attemptNow };
    }

    const snapshots = await Promise.all(fetchIndices.map((i) => tx.get(buckets[i].ref)));
    const countsByIndex = new Array(buckets.length).fill(0);
    fetchIndices.forEach((bucketIndex, snapIdx) => {
      const snap = snapshots[snapIdx];
      const stored = snap.exists ? snap.data() : {};
      countsByIndex[bucketIndex] = stored.windowStart === windowStart ? Number(stored.count) || 0 : 0;
    });

    const exceededIndex = buckets.findIndex((bucket, i) => {
      if (!needsFetch[i]) return false;
      return countsByIndex[i] >= bucket.limit;
    });

    // Mantém a contabilização sequencial anterior: se o limite do usuário
    // exceder, a chamada ainda consome o bucket da chave; se a chave exceder,
    // o bucket do usuário não é incrementado.
    const writes = exceededIndex === -1 ? buckets.length : exceededIndex;
    const reservedByIndex = new Array(buckets.length).fill(0);
    const reservedUpToByIndex = new Array(buckets.length).fill(0);
    for (let i = 0; i < writes; i += 1) {
      if (needsFetch[i]) {
        const currentCount = countsByIndex[i];
        const remaining = buckets[i].limit - currentCount;
        const reserve = calculateRateLimitReserve(remaining, buckets[i].limit);
        const nextCount = currentCount + reserve;
        tx.set(buckets[i].ref, {
          count: nextCount,
          windowStart,
          updatedAt: attemptNow,
        });
        reservedByIndex[i] = reserve;
        reservedUpToByIndex[i] = nextCount;
      }
    }

    return {
      windowRolledOver: false,
      allowed: exceededIndex === -1,
      exceededIndex,
      reservedByIndex,
      reservedUpToByIndex,
      writes,
    };
  });

  if (txResult?.windowRolledOver) {
    if (stateMap) {
      for (const { bucketKey, entry } of buckets) {
        if (stateMap.get(bucketKey) === entry) {
          stateMap.delete(bucketKey);
        }
      }
    }
    return txResult;
  }

  for (let i = 0; i < buckets.length; i += 1) {
    const { bucketKey, entry, limit } = buckets[i];
    if (entry.windowStart !== windowStart || (stateMap && stateMap.get(bucketKey) !== entry)) {
      continue;
    }
    if (i < txResult.writes) {
      if (needsFetch[i]) {
        entry.leaseRemaining = Math.max(0, txResult.reservedByIndex[i] - 1);
        entry.reservedUpTo = txResult.reservedUpToByIndex[i];
        entry.acquiredLimit = limit;
      } else {
        entry.leaseRemaining = Math.max(0, entry.leaseRemaining - 1);
      }
    } else if (i === txResult.exceededIndex) {
      entry.leaseRemaining = 0;
      entry.reservedUpTo = 0;
      entry.acquiredLimit = 0;
    }
    entry.windowStart = windowStart;
  }

  return { allowed: txResult.allowed, exceededIndex: txResult.exceededIndex };
}

async function consumeSharedRateLimits(db, limits, windowSeconds = 3600) {
  if (!db || typeof db.runTransaction !== 'function' || !Array.isArray(limits) || limits.length === 0) {
    return { allowed: false, exceededIndex: 0 };
  }

  const stateMap = getRateLimitMapForDb(db);
  const windowMs = windowSeconds * 1000;
  let currentNow = Date.now();

  while (true) {
    const windowStart = Math.floor(currentNow / windowMs) * windowMs;
    const buckets = limits.map(({ key, limit }) => {
      const keyHash = crypto.createHash('sha256').update(String(key)).digest('hex');
      const bucketKey = `${windowSeconds}:${keyHash}`;
      return {
        bucketKey,
        limit,
        ref: db.collection('oauthRateLimits').doc(keyHash),
        entry: getRateLimitEntry(stateMap, bucketKey, windowStart),
      };
    });

    const pendingSyncs = [...new Set(buckets.map(({ entry }) => entry.syncPromise).filter(Boolean))];
    if (pendingSyncs.length > 0) {
      await Promise.all(pendingSyncs.map((p) => p.catch(() => {})));
      currentNow = Date.now();
      continue;
    }

    if (buckets.every(({ entry, limit }) => canUseLocalLease(entry, limit))) {
      for (const { entry } of buckets) {
        entry.leaseRemaining -= 1;
      }
      return { allowed: true, exceededIndex: -1 };
    }

    const txPromise = acquireRateLimitLeasesTransaction(db, buckets, windowStart, windowMs, stateMap);
    for (const { entry } of buckets) {
      entry.syncPromise = txPromise;
    }
    try {
      const result = await txPromise;
      if (result?.windowRolledOver) {
        currentNow = result.nextNow;
        continue;
      }
      return result;
    } finally {
      for (const { entry } of buckets) {
        if (entry.syncPromise === txPromise) {
          entry.syncPromise = null;
        }
      }
    }
  }
}

async function consumeSharedRateLimit(db, key, limit, windowSeconds = 3600) {
  const result = await consumeSharedRateLimits(db, [{ key, limit }], windowSeconds);
  return result.allowed;
}

async function applyEndpointRateLimit(req, res, db, bucket, limit) {
  const address = getTrustedClientIp(req);
  if (await consumeSharedRateLimit(db, `${bucket}:${address}`, limit)) return true;
  const secondsIntoWindow = Math.floor(Date.now() / 1000) % 3600;
  res.setHeader('Retry-After', String(3600 - secondsIntoWindow));
  authError(res, 429, 'slow_down', 'Limite de requisições OAuth excedido. Tente novamente mais tarde.');
  return false;
}

function isInternalGoogleHost(hostname) {
  const normalized = String(hostname || '').toLowerCase();
  return (
    normalized === 'cloudfunctions.net' ||
    normalized.endsWith('.cloudfunctions.net') ||
    normalized === 'run.app' ||
    normalized.endsWith('.run.app')
  );
}

/**
 * Metadata do Recurso Protegido (RFC 9728)
 */
function getOauthProtectedResourceMetadata(baseUrl, options = {}) {
  const isProd = process.env.GCLOUD_PROJECT === 'papelaria-dashboard' || process.env.GCP_PROJECT === 'papelaria-dashboard';
  const defaultDomain = isProd ? 'https://api.luisices.com.br' : 'https://api.dev.luisices.com.br';
  let origin = defaultDomain;
  try {
    if (baseUrl && (baseUrl.startsWith('http://') || baseUrl.startsWith('https://'))) {
      const parsed = new URL(baseUrl);
      if (!isInternalGoogleHost(parsed.hostname)) {
        origin = parsed.origin;
      }
    }
  } catch (_e) {
    // fallback para defaultDomain
  }

  const allScopes = Object.values(MCP_SCOPES).map((s) => s.id);
  const resource = options.includeMcpPath && !process.env.VERCEL_MCP_ORIGIN ? `${origin}/mcp` : origin;

  return {
    resource,
    authorization_servers: [origin],
    scopes_supported: allScopes,
    bearer_methods_supported: ['header'],
    resource_documentation: process.env.VERCEL_MCP_DOCUMENTATION_URL
      || `${origin}/chatGptToolsEndpoint/openapi.json`,
  };
}

/**
 * Metadata do Servidor de Autorização OAuth 2.1 / OIDC (RFC 8414)
 */
function getOauthAuthorizationServerMetadata(baseUrl) {
  const isProd = process.env.GCLOUD_PROJECT === 'papelaria-dashboard' || process.env.GCP_PROJECT === 'papelaria-dashboard';
  const defaultDomain = isProd ? 'https://api.luisices.com.br' : 'https://api.dev.luisices.com.br';
  let origin = defaultDomain;
  try {
    if (baseUrl && (baseUrl.startsWith('http://') || baseUrl.startsWith('https://'))) {
      const parsed = new URL(baseUrl);
      if (!isInternalGoogleHost(parsed.hostname)) {
        origin = parsed.origin;
      }
    }
  } catch (_e) {
    // fallback para defaultDomain
  }

  const allScopes = Object.values(MCP_SCOPES).map((s) => s.id);

  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: allScopes,
    service_documentation: `${origin}/chatGptToolsEndpoint`,
  };
}

/**
 * Calcula o challenge S256 para validação de PKCE.
 * BASE64URL( SHA256( ASCII(code_verifier) ) )
 */
function calculateS256Challenge(codeVerifier) {
  return crypto
    .createHash('sha256')
    .update(String(codeVerifier || ''), 'utf8')
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Endpoint de Registro Dinâmico de Cliente OAuth (RFC 7591)
 */
async function handleOAuthRegister(req, res, db) {
  try {
    if (req.method !== 'POST') return res.setHeader('Allow', 'POST').status(405).json({ error: 'method_not_allowed' });
    const body = req.body || {};
    // Campos padrão RFC 7591 enviados por clientes OAuth/MCP genéricos.
    // Metadados informativos são validados e descartados (não persistidos);
    // somente scope é gravado no cliente e devolvido na resposta.
    const allowedFields = [
      'redirect_uris', 'client_name', 'token_endpoint_auth_method', 'grant_types', 'response_types',
      'scope', 'client_uri', 'logo_uri', 'contacts', 'tos_uri', 'policy_uri',
      'software_id', 'software_version', 'application_type',
    ];
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !allowedFields.includes(key))) {
      return authError(res, 400, 'invalid_client_metadata', 'Metadados de cliente inválidos.');
    }
    if (body.client_name !== undefined && (typeof body.client_name !== 'string' || body.client_name.trim().length > 120)) {
      return authError(res, 400, 'invalid_client_metadata', 'client_name deve conter no máximo 120 caracteres.');
    }
    if (!db || !Array.isArray(body.redirect_uris) || body.redirect_uris.length < 1 || body.redirect_uris.length > 10) {
      return authError(res, 400, 'invalid_client_metadata', 'Informe entre 1 e 10 redirect_uris válidos.');
    }
    if (body.redirect_uris.some((uri) => !validRedirectUri(uri)) || new Set(body.redirect_uris).size !== body.redirect_uris.length) {
      return authError(res, 400, 'invalid_redirect_uri', 'Callback inválido; HTTPS é obrigatório, com HTTP permitido somente em loopback local.');
    }
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') {
      return authError(res, 400, 'invalid_client_metadata', 'O servidor aceita somente clientes públicos com autenticação none.');
    }
    if (body.grant_types !== undefined && (!Array.isArray(body.grant_types) || body.grant_types.some((grant) => !['authorization_code', 'refresh_token'].includes(grant)) || !body.grant_types.includes('authorization_code'))) {
      return authError(res, 400, 'invalid_client_metadata', 'O servidor aceita somente authorization_code e refresh_token.');
    }
    if (body.response_types !== undefined && (!Array.isArray(body.response_types) || body.response_types.some((type) => type !== 'code') || !body.response_types.includes('code'))) {
      return authError(res, 400, 'invalid_client_metadata', 'O servidor aceita somente response_type=code.');
    }
    // RFC 7591: `scope` é opcional no registro. Quando ausente, o servidor
    // atribui todos os escopos suportados como teto do cliente e devolve o
    // valor na resposta — ferramentas que registram sem scope e autorizam sem
    // scope (caso Muse) não ficam presas ao mínimo. Isso não concede
    // nada por si só: consentimento e perfil continuam limitando o efetivo
    // (RF-15), e quem quer teto menor registra o scope explicitamente.
    let registeredScope = ALL_SCOPE_IDS.join(' ');
    if (body.scope !== undefined) {
      const scopes = parseScopes(body.scope);
      if (!scopes) {
        return authError(res, 400, 'invalid_client_metadata', 'scope contém escopo não suportado.');
      }
      registeredScope = scopes.join(' ');
    }
    for (const field of ['client_uri', 'logo_uri', 'tos_uri', 'policy_uri']) {
      if (body[field] !== undefined && !validClientMetadataUri(body[field])) {
        return authError(res, 400, 'invalid_client_metadata', `${field} deve ser uma URI HTTPS válida, sem credenciais nem fragmento.`);
      }
    }
    if (body.contacts !== undefined && (!Array.isArray(body.contacts) || body.contacts.length > 5
      || body.contacts.some((contact) => typeof contact !== 'string' || contact.length > 254))) {
      return authError(res, 400, 'invalid_client_metadata', 'contacts deve ser uma lista de até 5 strings de até 254 caracteres.');
    }
    for (const field of ['software_id', 'software_version']) {
      if (body[field] !== undefined && (typeof body[field] !== 'string' || body[field].length > 128)) {
        return authError(res, 400, 'invalid_client_metadata', `${field} deve ser uma string de até 128 caracteres.`);
      }
    }
    if (body.application_type !== undefined && !['web', 'native'].includes(body.application_type)) {
      return authError(res, 400, 'invalid_client_metadata', "application_type deve ser 'web' ou 'native'.");
    }
    if (!await applyEndpointRateLimit(req, res, db, 'register', 60)) return undefined;
    const clientName = String(body.client_name || 'ChatGPT MCP Client').slice(0, 120);
    const redirectUris = body.redirect_uris;
    const grantTypes = body.grant_types || ['authorization_code', 'refresh_token'];
    const responseTypes = body.response_types || ['code'];

    const clientData = await createOAuthClientDocument(db, {
      clientName,
      redirectUris,
      grantTypes,
      responseTypes,
      scope: registeredScope,
      origin: 'dynamic',
    });
    const clientId = clientData.clientId;

    return res.status(201).json({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: 'none',
      scope: registeredScope,
    });
  } catch (err) {
    console.error('[OAuth] Erro no registro de cliente:', err.message);
    return res.status(500).json({ error: 'server_error', error_description: 'Erro interno ao registrar cliente OAuth.' });
  }
}

/**
 * Handling do fluxo de Autorização OAuth 2.1 (GET renderiza formulário, POST processa login)
 */
async function handleOAuthAuthorize(req, res, db, getAuth) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  let params = req.method === 'GET' ? req.query || {} : req.body || {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) return authError(res, 400, 'invalid_request', 'Parâmetros OAuth inválidos.');
  const requestId = req.method === 'POST' ? params.request_id : null;
  if (req.method === 'POST' && requestId && db) {
    if (typeof requestId !== 'string' || !/^req_[a-f0-9]{48}$/.test(requestId)) return authError(res, 400, 'invalid_request', 'Solicitação OAuth inválida.');
    const pendingSnap = await db.collection('oauthAuthorizationRequests').doc(String(requestId)).get();
    if (!pendingSnap.exists || pendingSnap.data().used || pendingSnap.data().expiresAt <= Date.now()) return authError(res, 400, 'invalid_request', 'Solicitação OAuth expirada ou já utilizada.');
    const pending = pendingSnap.data();
    params = { ...pending, response_type: 'code', client_id: pending.clientId, redirect_uri: pending.redirectUri, resource: pending.resource, scope: pending.scope, code_challenge: pending.codeChallenge, code_challenge_method: pending.codeChallengeMethod, request_id: requestId };
  }
  const clientId = params.client_id;
  const redirectUri = params.redirect_uri;
  // `scope` ausente não é erro: o padrão depende do cliente registrado e é
  // resolvido no GET, depois de carregar o cliente. Scope presente continua
  // validado e nunca é expandido.
  const scopes = params.scope === undefined || params.scope === null || params.scope === ''
    ? undefined
    : parseScopes(params.scope);
  const state = String(params.state || '');
  const challenge = params.code_challenge;
  const resource = normalizeOAuthResource(params.resource, req);
  if (!db || !isOAuthClientId(clientId) || params.response_type !== 'code' || !validRedirectUri(redirectUri)
      || scopes === null || !resource || state.length > 1024 || !/^[A-Za-z0-9_-]{43,128}$/.test(String(challenge || ''))
      || params.code_challenge_method !== 'S256') {
    return authError(res, 400, 'invalid_request', 'Solicitação OAuth inválida; PKCE S256 é obrigatório.');
  }

  if (req.method === 'GET') {
    if (!await applyEndpointRateLimit(req, res, db, 'authorize', 30)) return undefined;
    const client = await getOAuthClient(db, clientId);
    if (!client || client.enabled === false) return authError(res, 400, 'invalid_client', 'Cliente OAuth desconhecido ou desativado.');
    if (isExpiredUnusedManualClient(client)) return authError(res, 400, 'invalid_client', 'Cliente OAuth expirado por nunca ter sido usado. Gere um novo client_id nas integrações.');
    if (client.tokenEndpointAuthMethod && client.tokenEndpointAuthMethod !== 'none') return authError(res, 400, 'invalid_client', 'Método de autenticação do cliente não suportado.');
    if (client.grantTypes && !client.grantTypes.includes('authorization_code')) return authError(res, 400, 'unauthorized_client', 'Cliente não registrado para authorization_code.');
    if (client.responseTypes && !client.responseTypes.includes('code')) return authError(res, 400, 'unauthorized_client', 'Cliente não registrado para response_type=code.');
    if (!Array.isArray(client.redirectUris) || !client.redirectUris.includes(redirectUri)) return authError(res, 400, 'invalid_redirect_uri', 'Callback não cadastrado para este cliente.');
    const requestedScopes = scopes === undefined ? getDefaultRequestedScopes(client) : scopes;
    if (!requestedScopes.length) return authError(res, 400, 'invalid_scope', 'Cliente sem escopos registrados.');
    const requestId = `req_${crypto.randomBytes(24).toString('hex')}`;
    await db.collection('oauthAuthorizationRequests').doc(requestId).set({
      requestId, clientId, redirectUri, resource, scope: requestedScopes.join(' '), state, codeChallenge: challenge,
      codeChallengeMethod: 'S256', used: false, expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const consentUrl = new URL('/oauth-consent', APP_ORIGIN(req));
    consentUrl.searchParams.set('request_id', requestId);
    return res.redirect(303, consentUrl.toString());
  }

  if (req.method !== 'POST') return res.status(405).send('Método não permitido.');
  if (!await applyEndpointRateLimit(req, res, db, 'consent', 30)) return undefined;
  const consentRequestId = req.body?.request_id;
  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken || typeof consentRequestId !== 'string' || !/^req_[a-f0-9]{48}$/.test(consentRequestId) || typeof getAuth !== 'function') return authError(res, 401, 'login_required', 'Entre na conta Luisices para autorizar a integração.');

  let decoded;
  try {
    decoded = await getAuth().verifyIdToken(idToken, true);
  } catch (_err) {
    return authError(res, 401, 'login_required', 'A sessão Firebase é inválida, expirada ou revogada. Entre novamente.');
  }
  if (!decoded?.uid) return authError(res, 401, 'login_required', 'A sessão Firebase não contém uma identidade válida.');
  const profileRef = db.collection(COLLECTIONS.USERS).doc(decoded.uid);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) return authError(res, 403, 'access_denied', 'Perfil de usuário não localizado.');
  const profile = profileSnap.data();
  if (!Number.isFinite(decoded.auth_time) || profile.active === false || ['paused', 'inactive', 'disabled'].includes(profile.status) || profile.permissions?.mcpAccess === false
      || (profile.tokensValidAfterTime && decoded.auth_time <= profile.tokensValidAfterTime)) {
    return authError(res, 403, 'access_denied', 'Conta inativa, sem permissão MCP ou com sessão revogada.');
  }

  const requestRef = db.collection('oauthAuthorizationRequests').doc(String(consentRequestId));
  const code = `lui_code_${crypto.randomBytes(24).toString('hex')}`;
  try {
    await db.runTransaction(async (tx) => {
      const requestSnap = await tx.get(requestRef);
      if (!requestSnap.exists) throw new Error('invalid_authorization_request');
      const stored = requestSnap.data();
      if (stored.used || !Number.isFinite(stored.expiresAt) || stored.expiresAt <= Date.now()) throw new Error('invalid_authorization_request');
      const [currentClient, currentProfileSnap] = await Promise.all([getOAuthClient(db, stored.clientId, tx), tx.get(profileRef)]);
      if (!currentClient || currentClient.enabled === false || !currentProfileSnap.exists || !currentClient.redirectUris?.includes(stored.redirectUri)) throw new Error('invalid_authorization_request');
      if (isExpiredUnusedManualClient(currentClient)) throw new Error('client_expired');
      const currentProfile = currentProfileSnap.data();
      if (currentProfile.active === false || ['paused', 'inactive', 'disabled'].includes(currentProfile.status)
          || currentProfile.permissions?.mcpAccess === false || (currentProfile.tokensValidAfterTime && (!Number.isFinite(decoded.auth_time) || decoded.auth_time <= currentProfile.tokensValidAfterTime))) throw new Error('invalid_authorization_request');
      const requestedScopes = parseScopes(stored.scope);
      if (!requestedScopes) throw new Error('invalid_scope');
      const effectiveScopes = getEffectiveClientScopes(requestedScopes, currentClient, currentProfile);
      if (!effectiveScopes || effectiveScopes.length === 0) {
        throw new Error('access_denied_no_scopes');
      }
      // RF-16 + uso: na mesma transação, vincula cliente ainda sem dono a
      // quem autorizou (nunca sobrescreve dono existente), marca o uso e
      // limpa a expiração de manual usado. Cliente interno legado não tem
      // documento em oauthClients.
      if (stored.clientId !== INTERNAL_OAUTH_CLIENT.clientId) {
        const nowMs = Date.now();
        const clientUpdate = { lastAuthorizedAt: nowMs, usedAt: nowMs };
        if (currentClient.origin === 'manual') clientUpdate.expiresAt = 0;
        if (!currentClient.ownerUserId) {
          clientUpdate.ownerUserId = decoded.uid;
          clientUpdate.ownerTenantId = resolveOwnerTenantId(decoded.uid, currentProfile);
          if (!currentClient.origin) clientUpdate.origin = 'dynamic';
        }
        tx.update(db.collection('oauthClients').doc(stored.clientId), clientUpdate);
      }
      tx.update(requestRef, { used: true, usedAt: Date.now(), userId: decoded.uid });
      tx.set(db.collection('oauthAuthCodes').doc(code), {
        code, clientId: stored.clientId, redirectUri: stored.redirectUri, resource: normalizeOAuthResource(stored.resource, req), userId: decoded.uid, authTime: decoded.auth_time,
        userEmail: currentProfile.email || decoded.email || '', scope: effectiveScopes.join(' '), codeChallenge: stored.codeChallenge,
        codeChallengeMethod: 'S256', used: false, expiresAt: Date.now() + 5 * 60 * 1000,
        createdAt: new Date().toISOString(), issuer: OAUTH_ORIGIN(req),
      });
    });
  } catch (err) {
    if (err.message === 'client_expired') return authError(res, 400, 'invalid_client', 'Cliente OAuth expirado por nunca ter sido usado. Gere um novo client_id nas integrações.');
    if (err.message === 'invalid_scope') return authError(res, 400, 'invalid_scope', 'Escopos de autorização inválidos.');
    if (err.message === 'access_denied_no_scopes') {
      return authError(res, 403, 'access_denied', 'O perfil atual não permite um ou mais escopos administrativos solicitados.');
    }
    return authError(res, 400, 'invalid_request', 'Solicitação de consentimento expirada ou já utilizada. Inicie novamente a conexão.');
  }
  const requestSnap = await requestRef.get();
  const stored = requestSnap.data();
  const callback = new URL(stored.redirectUri);
  callback.searchParams.set('code', code);
  if (stored.state) callback.searchParams.set('state', stored.state);
  return res.status(200).json({ redirect_uri: callback.toString() });
}

async function handleOAuthConsentInfo(req, res, db, getAuth) {
  const requestId = req.query?.request_id;
  if (typeof requestId !== 'string' || !/^req_[a-f0-9]{48}$/.test(requestId)) return authError(res, 400, 'invalid_request', 'request_id inválido.');
  const requestSnap = await db.collection('oauthAuthorizationRequests').doc(requestId).get();
  if (!requestSnap.exists || requestSnap.data().used || requestSnap.data().expiresAt <= Date.now()) return authError(res, 400, 'invalid_request', 'Solicitação expirada ou já utilizada.');
  const request = requestSnap.data();
  const client = await getOAuthClient(db, request.clientId);
  if (!client || client.enabled === false) return authError(res, 400, 'invalid_client', 'Cliente OAuth desativado.');
  if (isExpiredUnusedManualClient(client)) return authError(res, 400, 'invalid_client', 'Cliente OAuth expirado por nunca ter sido usado. Gere um novo client_id nas integrações.');
  if (client.grantTypes && !client.grantTypes.includes('authorization_code')) return authError(res, 400, 'unauthorized_client', 'Cliente não registrado para authorization_code.');
  const requestedScopes = parseScopes(request.scope);
  if (!requestedScopes) return authError(res, 400, 'invalid_scope', 'Escopos de autorização inválidos.');

  const authorization = req.headers.authorization || req.headers.Authorization || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match || typeof getAuth !== 'function') {
    return res.status(200).json({ client_name: client.clientName || 'Cliente MCP', scopes: [], requires_login: true });
  }

  let decoded;
  try {
    decoded = await getAuth().verifyIdToken(match[1].trim(), true);
  } catch (_err) {
    return authError(res, 401, 'login_required', 'Entre novamente na sua conta Luisices para consultar as permissões.');
  }
  if (!decoded?.uid || !Number.isFinite(decoded.auth_time)) return authError(res, 401, 'login_required', 'A sessão Firebase não contém uma identidade válida.');

  const profileSnap = await db.collection(COLLECTIONS.USERS).doc(decoded.uid).get();
  if (!profileSnap.exists) return authError(res, 403, 'access_denied', 'Perfil de usuário não localizado.');
  const profile = profileSnap.data();
  if (profile.active === false || ['paused', 'inactive', 'disabled'].includes(profile.status)
      || profile.permissions?.mcpAccess === false
      || (profile.tokensValidAfterTime && decoded.auth_time <= profile.tokensValidAfterTime)) {
    return authError(res, 403, 'access_denied', 'Conta inativa, sem permissão MCP ou com sessão revogada.');
  }

  const effectiveScopes = getEffectiveClientScopes(requestedScopes, client, profile);
  return res.status(200).json({
    client_name: client.clientName || 'Cliente MCP',
    scopes: effectiveScopes,
    requires_login: false,
  });
}

/**
 * Troca do Authorization Code + PKCE pelo Token de Acesso (POST /oauth/token)
 */
async function handleOAuthToken(req, res, db) {
  const body = req.body || {};
  if (req.method !== 'POST') return res.setHeader('Allow', 'POST').status(405).json({ error: 'method_not_allowed' });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return authError(res, 400, 'invalid_request', 'Parâmetros OAuth inválidos.');
  const grantType = body.grant_type;
  const issuer = OAUTH_ORIGIN(req);
  const resource = normalizeOAuthResource(body.resource, req);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  if (!db || !await applyEndpointRateLimit(req, res, db, 'token', 120)) {
    if (grantType === 'refresh_token') logOAuthRefresh('rejected', db ? 'rate_limited' : 'db_unavailable', refreshLogContext(body));
    return undefined;
  }
  const tokenAuthorization = req.headers?.authorization || req.headers?.Authorization || '';
  if (body.client_secret !== undefined || /^Basic\s/i.test(tokenAuthorization)) {
    if (grantType === 'refresh_token') {
      logOAuthRefresh('rejected', body.client_secret !== undefined ? 'client_secret_not_allowed' : 'basic_auth_not_allowed', refreshLogContext(body));
    }
    return authError(res, 401, 'invalid_client', 'O servidor aceita somente clientes públicos sem segredo.');
  }

  if (grantType === 'authorization_code') {
    if (Object.keys(body).some((key) => !['grant_type', 'code', 'redirect_uri', 'client_id', 'code_verifier', 'resource'].includes(key)) || !resource) return authError(res, 400, 'invalid_request', 'Parâmetros inválidos para authorization_code.');
    const { code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier } = body;
    if (typeof code !== 'string' || !/^lui_code_[a-f0-9]{48}$/.test(code) || !isOAuthClientId(clientId)
        || typeof redirectUri !== 'string' || redirectUri.length > 2048 || typeof verifier !== 'string') return authError(res, 400, 'invalid_request', 'code, client_id, redirect_uri e code_verifier válidos são obrigatórios.');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(String(verifier))) return authError(res, 400, 'invalid_grant', 'PKCE code_verifier inválido.');
    const codeRef = db.collection('oauthAuthCodes').doc(code);
    const registeredClient = await getOAuthClient(db, clientId);
    if (!registeredClient || registeredClient.enabled === false || isExpiredUnusedManualClient(registeredClient) || (registeredClient.tokenEndpointAuthMethod || 'none') !== 'none'
        || registeredClient.grantTypes && !registeredClient.grantTypes.includes('authorization_code')) return authError(res, 400, 'invalid_client', 'Cliente OAuth desconhecido, desativado, expirado ou não suportado.');
    if (!Array.isArray(registeredClient.redirectUris) || !registeredClient.redirectUris.includes(redirectUri)) return authError(res, 400, 'invalid_grant', 'redirect_uri não cadastrado para o cliente.');

    const accessToken = `lui_oauth_at_${crypto.randomBytes(32).toString('hex')}`;
    const refreshToken = `lui_oauth_rt_${crypto.randomBytes(32).toString('hex')}`;
    const sessionId = `sess_${crypto.randomBytes(16).toString('hex')}`;
    const now = Date.now();
    const expiresInSeconds = 3600;
    let resultScope = '';
    try {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(codeRef);
        if (!snap.exists) throw new Error('invalid_grant');
        const data = snap.data();
        const userRef = db.collection(COLLECTIONS.USERS).doc(data.userId);
        const currentClient = await getOAuthClient(db, clientId, tx);
        const userSnap = await tx.get(userRef);
        if (!currentClient || !userSnap.exists) throw new Error('invalid_grant');
        const profile = userSnap.data();
        if (data.used || !Number.isFinite(data.expiresAt) || data.expiresAt <= now || data.issuer !== issuer || data.clientId !== clientId || data.redirectUri !== redirectUri || normalizeOAuthResource(data.resource, req) !== resource
            || currentClient.enabled === false || isExpiredUnusedManualClient(currentClient, now) || (currentClient.tokenEndpointAuthMethod || 'none') !== 'none'
            || currentClient.grantTypes && !currentClient.grantTypes.includes('authorization_code')
            || !currentClient.redirectUris?.includes(redirectUri) || profile.active === false || ['paused', 'inactive', 'disabled'].includes(profile.status)
            || profile.permissions?.mcpAccess === false || (profile.tokensValidAfterTime && (!Number.isFinite(data.authTime) || data.authTime <= profile.tokensValidAfterTime))) throw new Error('invalid_grant');
        if (data.codeChallengeMethod !== 'S256' || calculateS256Challenge(verifier) !== data.codeChallenge) throw new Error('invalid_grant');
        const requestedScopes = parseScopes(data.scope);
        if (!requestedScopes) throw new Error('invalid_scope');
        const scopes = getEffectiveClientScopes(requestedScopes, currentClient, profile);
        if (scopes.length === 0) throw new Error('invalid_scope');
        resultScope = scopes.join(' ');
        const expiresAt = now + expiresInSeconds * 1000;
        const refreshExpiresAt = now + 30 * 24 * 3600 * 1000;
        const accessTokenHash = tokenDocumentId(accessToken);
        const refreshTokenHash = tokenDocumentId(refreshToken);
        const tokenDoc = { accessTokenHash, refreshTokenHash, sessionId, clientId, resource, userId: data.userId, authTime: data.authTime, userEmail: profile.email || '', userName: profile.displayName || profile.email || 'Usuário', scope: resultScope, scopes, iss: issuer, aud: resource, createdAt: new Date().toISOString(), expiresAt, generation: 0 };
        const sessionDoc = { sessionId, accessTokenHash, refreshTokenHash, clientId, resource, clientName: registeredClient.clientName || 'Cliente MCP', userId: data.userId, userEmail: tokenDoc.userEmail, userName: tokenDoc.userName, userRole: profile.role || 'user', scope: resultScope, scopes, active: true, revoked: false, iss: issuer, aud: resource, createdAt: new Date().toISOString(), expiresAt: refreshExpiresAt, lastUsedAt: new Date().toISOString(), totalCalls: 0, generation: 0, previousAccessTokenHash: null, previousRefreshTokenHash: null, graceUntil: null, previousRefreshReplayUntil: null, graceDerivationNonce: null };
        const refreshDoc = { refreshTokenHash, accessTokenHash, sessionId, clientId, resource, userId: data.userId, authTime: data.authTime, userEmail: tokenDoc.userEmail, scope: resultScope, scopes, iss: issuer, aud: resource, createdAt: new Date().toISOString(), expiresAt: refreshExpiresAt, revoked: false, generation: 0 };
        tx.update(codeRef, { used: true, usedAt: now });
        tx.create(db.collection('oauthAccessTokens').doc(accessTokenHash), tokenDoc);
        tx.create(db.collection('oauthRefreshTokens').doc(refreshTokenHash), refreshDoc);
        tx.set(db.collection('oauthSessions').doc(sessionId), sessionDoc);
      });
    } catch (err) {
      const invalidScope = err.message === 'invalid_scope';
      return authError(res, invalidScope ? 400 : 400, invalidScope ? 'invalid_scope' : 'invalid_grant', invalidScope ? 'Escopo inválido ou reservado a administradores.' : 'Código expirado, utilizado, vinculado a outro cliente/callback ou PKCE inválido.');
    }
    return res.status(200).json({ access_token: accessToken, token_type: 'Bearer', expires_in: expiresInSeconds, refresh_token: refreshToken, scope: resultScope });
  }

  if (grantType === 'refresh_token') {
    const baseLogContext = refreshLogContext(body);
    // `scope` opcional (RFC 6749 §6) só estreita; parâmetro desconhecido
    // inofensivo é ignorado e logado pelo nome, para cliente conforme não
    // quebrar por falar o protocolo completo. Autenticação/confusão, não.
    const rejectedParam = Object.keys(body).find((key) => REFRESH_REJECTED_PARAMS.includes(key));
    if (rejectedParam || !resource) {
      logOAuthRefresh('rejected', rejectedParam ? `rejected_param:${rejectedParam}` : 'resource_invalid', baseLogContext);
      return authError(res, 400, 'invalid_request', 'Parâmetros inválidos para refresh_token.');
    }
    const { refresh_token: oldRefreshToken, client_id: clientId } = body;
    if (typeof oldRefreshToken !== 'string' || !/^lui_oauth_rt_[a-f0-9]{64}$/.test(oldRefreshToken) || !isOAuthClientId(clientId)) {
      logOAuthRefresh('rejected', 'refresh_or_client_id_invalid', baseLogContext);
      return authError(res, 400, 'invalid_request', 'refresh_token e client_id válidos são obrigatórios.');
    }
    const requestedScopes = body.scope === undefined ? null : parseScopes(body.scope);
    if (body.scope !== undefined && !requestedScopes) {
      logOAuthRefresh('rejected', 'scope_invalid', baseLogContext);
      return authError(res, 400, 'invalid_scope', 'Escopo solicitado inválido ou não suportado.');
    }
    const presentedHash = tokenDocumentId(oldRefreshToken);
    const oldRef = db.collection('oauthRefreshTokens').doc(presentedHash);
    const legacyOldRef = db.collection('oauthRefreshTokens').doc(oldRefreshToken);
    let outcome;
    try {
      outcome = await db.runTransaction(async (tx) => {
        // `now` dentro da transação: em retry por contenção, a janela de
        // graça e as expirações são avaliadas no instante da tentativa.
        const now = Date.now();
        let oldTokenRef = oldRef;
        let snap = await tx.get(oldRef);
        if (!snap.exists) {
          // Legado: documento indexado pelo token em claro.
          oldTokenRef = legacyOldRef;
          snap = await tx.get(legacyOldRef);
        }
        if (!snap.exists) throw refreshFailure('invalid_grant', 'refresh_not_found');
        const refresh = snap.data();
        if (typeof refresh.sessionId !== 'string' || !refresh.sessionId
            || typeof refresh.userId !== 'string' || !refresh.userId) {
          throw refreshFailure('invalid_grant', 'refresh_binding_missing');
        }
        const sessionRef = db.collection('oauthSessions').doc(refresh.sessionId);
        const userRef = db.collection(COLLECTIONS.USERS).doc(refresh.userId);
        const [sessionSnap, userSnap, client] = await Promise.all([tx.get(sessionRef), tx.get(userRef), getOAuthClient(db, clientId, tx)]);
        if (!sessionSnap.exists) throw refreshFailure('invalid_grant', 'session_not_found', { sessionId: refresh.sessionId });
        const session = sessionSnap.data();
        const profile = userSnap.exists ? userSnap.data() : null;
        const generation = Number.isFinite(session.generation) ? session.generation : 0;
        const context = { sessionId: refresh.sessionId, userId: refresh.userId, generation };
        const fail = (oauthError, reason) => { throw refreshFailure(oauthError, reason, context); };

        // Vínculos de atribuição primeiro: sem eles, nem replay de graça nem
        // revogação por reuso acontecem (token vazado sem o cliente/recurso
        // corretos não derruba a sessão nem recebe par).
        if (refresh.clientId !== clientId || session.clientId !== clientId) fail('invalid_grant', 'client_mismatch');
        if (session.userId !== refresh.userId) fail('invalid_grant', 'user_mismatch');
        if (refresh.iss !== issuer || refresh.aud !== issuer || session.iss !== issuer || session.aud !== issuer) {
          fail('invalid_grant', 'issuer_audience_mismatch');
        }
        if (normalizeOAuthResource(refresh.resource, req) !== resource
            || (session.resource !== undefined && session.resource !== null
              && normalizeOAuthResource(session.resource, req) !== resource)) {
          fail('invalid_grant', 'resource_mismatch');
        }
        if (session.revoked || session.active === false) fail('invalid_grant', 'session_revoked');
        if (!Number.isFinite(refresh.expiresAt) || refresh.expiresAt <= now
            || !Number.isFinite(session.expiresAt) || session.expiresAt <= now) {
          fail('invalid_grant', 'expired');
        }

        const isCurrent = session.refreshTokenHash
          ? session.refreshTokenHash === presentedHash
          : session.refreshToken === oldRefreshToken;
        const isPrevious = Boolean(session.previousRefreshTokenHash)
          && session.previousRefreshTokenHash === presentedHash;
        const graceUntil = Number.isFinite(session.graceUntil) ? session.graceUntil : null;
        const replacedAt = Number.isFinite(refresh.replacedAt) ? refresh.replacedAt : null;
        // Janela de replay do predecessor: campo novo gravado na rotação;
        // sessões rotacionadas antes desta correção derivam de replacedAt,
        // para também serem toleradas sem migração.
        const previousReplayUntil = Number.isFinite(session.previousRefreshReplayUntil)
          ? session.previousRefreshReplayUntil
          : (replacedAt !== null ? Math.min(replacedAt + PREVIOUS_REFRESH_REPLAY_MS, session.expiresAt) : null);
        const withinGrace = isPrevious && previousReplayUntil !== null && now <= previousReplayUntil;
        const latePredecessorReplay = withinGrace && (graceUntil === null || now > graceUntil);
        const superseded = !isCurrent && (Boolean(refresh.revoked) || replacedAt !== null
          || (Number.isFinite(refresh.generation) && refresh.generation < generation));

        // Reuso fora da janela de replay (predecessor após 7 dias, ou token
        // mais antigo que o predecessor): revoga sessão/família e registra
        // evento de segurança. Token substituído há menos de 90s mas que não é o
        // imediatamente anterior (ex.: rotação anterior ao deploy desta
        // correção, sem material de replay, ou cadeia de rotações rápidas)
        // é recusado sem revogar: pode ser corrida legítima e quem já tem o
        // par vigente não pode ser derrubado por um retry atrasado. Depois
        // da janela, a mesma apresentação revoga.
        const reuseDetected = (isPrevious && !withinGrace)
          || (isCurrent && Boolean(refresh.revoked))
          || (superseded && !isPrevious && (replacedAt === null || now - replacedAt > REFRESH_GRACE_MS));
        if (reuseDetected) {
          const currentAccessRef = session.accessTokenHash
            ? db.collection('oauthAccessTokens').doc(session.accessTokenHash) : null;
          const currentRefreshRef = session.refreshTokenHash
            ? db.collection('oauthRefreshTokens').doc(session.refreshTokenHash) : null;
          const previousAccessRef = session.previousAccessTokenHash
              && session.previousAccessTokenHash !== session.accessTokenHash
            ? db.collection('oauthAccessTokens').doc(session.previousAccessTokenHash) : null;
          const [currentAccessSnap, currentRefreshSnap, previousAccessSnap] = await Promise.all([
            currentAccessRef ? tx.get(currentAccessRef) : Promise.resolve(null),
            currentRefreshRef ? tx.get(currentRefreshRef) : Promise.resolve(null),
            previousAccessRef ? tx.get(previousAccessRef) : Promise.resolve(null),
          ]);
          const revokedAt = new Date(now).toISOString();
          tx.update(sessionRef, {
            active: false, revoked: true, revokedAt, revokedBy: 'oauth_reuse_detection',
            revocationReason: 'refresh_token_reuse', graceUntil: null, previousRefreshReplayUntil: null, graceDerivationNonce: null,
            accessToken: null, refreshToken: null,
          });
          // Sessão revogada é a trava autoritativa de validateOAuthAccessToken
          // para qualquer geração; marcar vigente/anterior é consistência
          // administrativa sem varrer a família inteira (limite da transação).
          if (currentAccessSnap?.exists) tx.update(currentAccessRef, { revoked: true, revokedAt });
          if (currentRefreshSnap?.exists) tx.update(currentRefreshRef, { revoked: true, revokedAt });
          if (previousAccessSnap?.exists) tx.update(previousAccessRef, { revoked: true, revokedAt });
          if (!isCurrent) tx.update(oldTokenRef, { revoked: true, revokedAt, reuseDetectedAt: now });
          const auditId = `oauth_refresh_reuse_${String(refresh.sessionId).replace(/[^A-Za-z0-9_-]/g, '_')}_${generation}_${presentedHash.slice(0, 12)}`;
          tx.set(db.collection('mcpAuditLogs').doc(auditId), {
            toolName: 'oauth_refresh_reuse_detected',
            keyId: clientId,
            callerUid: refresh.userId,
            callerName: String(profile?.displayName || profile?.email || '').slice(0, 200),
            clientProtocol: 'oauth',
            executionTimeMs: 0,
            success: false,
            errorMessage: 'refresh_token_reuse',
            orderNumber: null,
            event: 'oauth_refresh_reuse_detected',
            clientId,
            sessionId: refresh.sessionId,
            generation,
            refreshTokenHashPrefix: presentedHash.slice(0, 12),
            scopes: storedScopes(session) || [],
            timestamp: revokedAt,
          });
          return { kind: 'reuse_detected', context, userId: refresh.userId };
        }
        if (superseded && !withinGrace) fail('invalid_grant', 'superseded_within_grace_not_previous');
        if (!isCurrent && !withinGrace) fail('invalid_grant', 'session_hash_mismatch');

        // Revalidação completa vale para rotação normal E replay de graça:
        // cliente habilitado com o grant, perfil ativo com acesso MCP e
        // authTime ainda válido. Teto/perfil entram no escopo efetivo abaixo.
        if (!client) fail('invalid_grant', 'client_not_found');
        if (client.enabled === false) fail('invalid_grant', 'client_disabled');
        if ((client.tokenEndpointAuthMethod || 'none') !== 'none') fail('invalid_grant', 'client_auth_method_not_allowed');
        if (client.grantTypes && !client.grantTypes.includes('refresh_token')) fail('invalid_grant', 'client_grant_not_allowed');
        if (!profile) fail('invalid_grant', 'user_not_found');
        if (profile.active === false || ['paused', 'inactive', 'disabled'].includes(profile.status)
            || profile.permissions?.mcpAccess === false) fail('invalid_grant', 'profile_inactive_or_mcp_denied');
        if (profile.tokensValidAfterTime
            && (!Number.isFinite(refresh.authTime) || refresh.authTime <= profile.tokensValidAfterTime)) {
          fail('invalid_grant', 'auth_time_revoked');
        }

        // Escopo: solicitado ⊆ concedido (senão expansão = invalid_scope);
        // efetivo = base ∩ teto do cliente (RF-15) ∩ perfil. Nunca expande.
        const effectiveScopesFor = (grantedScopes) => {
          if (!grantedScopes) fail('invalid_grant', 'granted_scope_invalid');
          if (requestedScopes && requestedScopes.some((scope) => !grantedScopes.includes(scope))) {
            fail('invalid_scope', 'scope_expansion');
          }
          const scopes = getEffectiveClientScopes(requestedScopes || grantedScopes, client, profile);
          if (!scopes || scopes.length === 0) {
            if (requestedScopes) fail('invalid_scope', 'scope_empty_after_intersection');
            fail('invalid_grant', 'scope_no_longer_allowed');
          }
          return scopes;
        };

        if (withinGrace) {
          // Replay idempotente: recalcula o mesmo par, sem cunhar novo e sem
          // estender a janela. Escopo é o do par já emitido; pedido mais
          // estreito (ou teto/perfil mais estreitos) só reduz o armazenado,
          // monotonicamente — nunca reexpande em replay seguinte.
          if (!session.graceDerivationNonce || typeof session.graceDerivationNonce !== 'string'
              || !session.accessTokenHash || !session.refreshTokenHash) {
            fail('invalid_grant', 'grace_replay_unavailable');
          }
          const pair = deriveRefreshPair(oldRefreshToken, refresh.sessionId, generation, session.graceDerivationNonce);
          if (tokenDocumentId(pair.accessToken) !== session.accessTokenHash
              || tokenDocumentId(pair.refreshToken) !== session.refreshTokenHash) {
            fail('invalid_grant', 'grace_replay_unavailable');
          }
          const currentAccessRef = db.collection('oauthAccessTokens').doc(session.accessTokenHash);
          const currentRefreshRef = db.collection('oauthRefreshTokens').doc(session.refreshTokenHash);
          const [currentAccessSnap, currentRefreshSnap] = await Promise.all([
            tx.get(currentAccessRef), tx.get(currentRefreshRef),
          ]);
          if (!currentAccessSnap.exists || !currentRefreshSnap.exists) fail('invalid_grant', 'current_pair_missing');
          const currentAccess = currentAccessSnap.data();
          const currentRefresh = currentRefreshSnap.data();
          if (currentAccess.revoked || currentRefresh.revoked
              || currentAccess.sessionId !== refresh.sessionId || currentRefresh.sessionId !== refresh.sessionId
              || currentAccess.clientId !== clientId || currentRefresh.clientId !== clientId
              || currentAccess.userId !== refresh.userId || currentRefresh.userId !== refresh.userId
              || !Number.isFinite(currentAccess.expiresAt)
              || !Number.isFinite(currentRefresh.expiresAt) || currentRefresh.expiresAt <= now) {
            fail('invalid_grant', 'current_pair_invalid');
          }
          const issuedScopes = storedScopes(currentRefresh) || storedScopes(session);
          const scopes = effectiveScopesFor(issuedScopes);
          const resultScope = scopes.join(' ');
          // Replay tardio (horas depois) normalmente chega porque o access
          // vigente já expirou: devolver o mesmo par com expires_in 0 pode
          // fazer o cliente descartar a credencial. Como os vínculos foram
          // revalidados nesta transação, prorroga-se a expiração do MESMO
          // access vigente por 1h (teto: expiração da sessão), sem cunhar
          // token novo nem rotacionar o refresh — o predecessor continua
          // predecessor e a outra réplica converge para o mesmo par.
          const accessExpiresAt = currentAccess.expiresAt - now > 60 * 1000
            ? currentAccess.expiresAt
            : Math.min(now + 3600 * 1000, session.expiresAt, currentRefresh.expiresAt);
          const accessUpdate = {};
          if (accessExpiresAt !== currentAccess.expiresAt) accessUpdate.expiresAt = accessExpiresAt;
          if (resultScope !== (issuedScopes || []).join(' ')) {
            accessUpdate.scope = resultScope; accessUpdate.scopes = scopes;
            tx.update(currentRefreshRef, { scope: resultScope, scopes });
            tx.update(sessionRef, { scope: resultScope, scopes });
          }
          if (Object.keys(accessUpdate).length) tx.update(currentAccessRef, accessUpdate);
          if (latePredecessorReplay) {
            // Visibilidade sem derrubar: replay tardio fica auditável.
            const auditId = `oauth_refresh_predecessor_replay_${String(refresh.sessionId).replace(/[^A-Za-z0-9_-]/g, '_')}_${generation}_${now}`;
            tx.set(db.collection('mcpAuditLogs').doc(auditId), {
              toolName: 'oauth_refresh_predecessor_replay',
              keyId: clientId,
              callerUid: refresh.userId,
              callerName: String(profile?.displayName || profile?.email || '').slice(0, 200),
              clientProtocol: 'oauth',
              executionTimeMs: 0,
              success: true,
              errorMessage: null,
              orderNumber: null,
              event: 'oauth_refresh_predecessor_replay',
              clientId,
              sessionId: refresh.sessionId,
              generation,
              refreshTokenHashPrefix: presentedHash.slice(0, 12),
              replacedAgoMs: replacedAt !== null ? now - replacedAt : null,
              scopes,
              timestamp: new Date(now).toISOString(),
            });
          }
          return {
            kind: 'grace_replay',
            latePredecessorReplay,
            context,
            accessToken: pair.accessToken,
            refreshToken: pair.refreshToken,
            expiresInSeconds: Math.max(0, Math.min(3600, Math.ceil((accessExpiresAt - now) / 1000))),
            resultScope,
          };
        }

        // Rotação normal: par novo já nasce derivado do refresh apresentado
        // (ver deriveRefreshPair), para o replay de graça recalcular o mesmo.
        const previousScopes = storedScopes(refresh);
        const scopes = effectiveScopesFor(previousScopes);
        const resultScope = scopes.join(' ');
        const expiresInSeconds = 3600;
        const expiresAt = now + expiresInSeconds * 1000;
        // Teto absoluto: nunca além da expiração do refresh apresentado
        // (30 dias da concessão original); a expiração da sessão não muda.
        const refreshExpiresAt = Math.min(refresh.expiresAt, now + 30 * 24 * 3600 * 1000);
        const newGeneration = generation + 1;
        const graceNonce = crypto.randomBytes(32).toString('hex');
        const pair = deriveRefreshPair(oldRefreshToken, refresh.sessionId, newGeneration, graceNonce);
        const accessTokenHash = tokenDocumentId(pair.accessToken);
        const refreshTokenHash = tokenDocumentId(pair.refreshToken);
        const previousAccessTokenHash = session.accessTokenHash
          || (typeof session.accessToken === 'string' && session.accessToken ? tokenDocumentId(session.accessToken) : null)
          || refresh.accessTokenHash
          || (typeof refresh.accessToken === 'string' && refresh.accessToken ? tokenDocumentId(refresh.accessToken) : null);
        const newGraceUntil = Math.min(now + REFRESH_GRACE_MS, refreshExpiresAt, session.expiresAt);
        const newPreviousReplayUntil = Math.min(now + PREVIOUS_REFRESH_REPLAY_MS, refreshExpiresAt, session.expiresAt);
        tx.update(oldTokenRef, {
          revoked: true, replacedAt: now, replacedByGeneration: newGeneration,
          ...(Number.isFinite(refresh.generation) ? {} : { generation }),
        });
        tx.create(db.collection('oauthAccessTokens').doc(accessTokenHash), { accessTokenHash, refreshTokenHash, sessionId: refresh.sessionId, clientId, resource, userId: refresh.userId, authTime: refresh.authTime, userEmail: profile.email || '', userName: profile.displayName || profile.email || 'Usuário', scope: resultScope, scopes, iss: issuer, aud: resource, createdAt: new Date(now).toISOString(), expiresAt, generation: newGeneration });
        tx.create(db.collection('oauthRefreshTokens').doc(refreshTokenHash), { refreshTokenHash, accessTokenHash, sessionId: refresh.sessionId, clientId, resource, userId: refresh.userId, authTime: refresh.authTime, userEmail: profile.email || '', scope: resultScope, scopes, iss: issuer, aud: resource, createdAt: new Date(now).toISOString(), expiresAt: refreshExpiresAt, revoked: false, generation: newGeneration });
        tx.update(sessionRef, {
          accessTokenHash, refreshTokenHash, resource, aud: resource, scope: resultScope, scopes,
          lastUsedAt: new Date(now).toISOString(), generation: newGeneration,
          previousAccessTokenHash, previousRefreshTokenHash: presentedHash,
          graceUntil: newGraceUntil, previousRefreshReplayUntil: newPreviousReplayUntil, graceDerivationNonce: graceNonce,
          // Limpa legado em claro da sessão; hashes passam a ser a referência.
          accessToken: null, refreshToken: null,
        });
        return {
          kind: 'rotated',
          context: { ...context, generation: newGeneration },
          accessToken: pair.accessToken,
          refreshToken: pair.refreshToken,
          expiresInSeconds,
          resultScope,
        };
      });
    } catch (err) {
      const oauthError = err.oauthError === 'invalid_scope' ? 'invalid_scope' : 'invalid_grant';
      // Nunca logar err.message: pode conter caminho de documento legado
      // indexado pelo token em claro.
      logOAuthRefresh('rejected', err.reason || 'internal_error', {
        ...baseLogContext, ...(err.logContext || {}),
      });
      return authError(res, 400, oauthError, oauthError === 'invalid_scope'
        ? 'Escopo solicitado inválido, não suportado ou além do concedido.'
        : 'Refresh token expirado, já utilizado, revogado ou vinculado a outro cliente/ambiente.');
    }
    if (outcome.kind === 'reuse_detected') {
      logOAuthRefresh('reuse_detected', 'refresh_token_reuse', { ...baseLogContext, ...outcome.context });
      // Reflete a revogação no perfil se não restou sessão ativa (melhor
      // esforço, mesmo padrão da revogação pelo cliente).
      try {
        const remaining = await db.collection('oauthSessions')
          .where('userId', '==', outcome.userId)
          .where('active', '==', true)
          .limit(1)
          .get();
        if (remaining.empty) {
          await db.collection(COLLECTIONS.USERS).doc(outcome.userId).set({ mcpSessionActive: false }, { merge: true });
        }
      } catch { /* sessão já revogada; flag do perfil é cosmética */ }
      return authError(res, 400, 'invalid_grant', 'Refresh token expirado, já utilizado, revogado ou vinculado a outro cliente/ambiente.');
    }
    logOAuthRefresh(outcome.kind, outcome.kind === 'grace_replay'
      ? (outcome.latePredecessorReplay ? 'refresh_predecessor_replay_late' : 'refresh_grace_replay')
      : 'refresh_rotated', {
      ...baseLogContext, ...outcome.context, scope: outcome.resultScope,
    });
    return res.status(200).json({
      access_token: outcome.accessToken,
      token_type: 'Bearer',
      expires_in: outcome.expiresInSeconds,
      refresh_token: outcome.refreshToken,
      scope: outcome.resultScope,
    });
  }
  return authError(res, 400, 'unsupported_grant_type', 'Utilize authorization_code ou refresh_token.');
}

/** Revoga o grant OAuth vinculado ao token apresentado (RFC 7009). */
async function handleOAuthRevoke(req, res, db) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  if (req.method !== 'POST') return res.setHeader('Allow', 'POST').status(405).json({ error: 'method_not_allowed' });
  const body = req.body || {};
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some((key) => !['token', 'token_type_hint', 'client_id', 'resource'].includes(key))) {
    return authError(res, 400, 'invalid_request', 'Parâmetros inválidos para revogação OAuth.');
  }
  if (!db || !await applyEndpointRateLimit(req, res, db, 'revoke', 120)) return undefined;
  const authorization = req.headers?.authorization || req.headers?.Authorization || '';
  if (body.client_secret !== undefined || /^Basic\s/i.test(authorization)) {
    return authError(res, 401, 'invalid_client', 'O servidor aceita somente clientes públicos sem segredo.');
  }
  const { token, client_id: clientId, token_type_hint: tokenTypeHint } = body;
  if (typeof token !== 'string' || token.length > 256 || !isOAuthClientId(clientId)
      || (tokenTypeHint !== undefined && !['access_token', 'refresh_token'].includes(tokenTypeHint))
      || (body.resource !== undefined && normalizeOAuthResource(body.resource, req) !== body.resource)) {
    return authError(res, 400, 'invalid_request', 'token, client_id e token_type_hint válidos são obrigatórios.');
  }

  const inferredType = token.startsWith('lui_oauth_at_') ? 'access_token'
    : token.startsWith('lui_oauth_rt_') ? 'refresh_token' : null;
  const tokenType = tokenTypeHint || inferredType;
  const collectionName = tokenType === 'access_token' ? 'oauthAccessTokens'
    : tokenType === 'refresh_token' ? 'oauthRefreshTokens' : null;
  if (!collectionName || (tokenType === 'access_token' && !/^lui_oauth_at_[a-f0-9]{64}$/.test(token))
      || (tokenType === 'refresh_token' && !/^lui_oauth_rt_[a-f0-9]{64}$/.test(token))) {
    return res.status(200).send('');
  }

  const tokenRef = db.collection(collectionName).doc(tokenDocumentId(token));
  const tokenSnap = await tokenRef.get();
  // RFC 7009: unknown tokens and tokens belonging to another client are silently ignored.
  if (!tokenSnap.exists) return res.status(200).send('');
  const tokenData = tokenSnap.data();
  if (tokenData.clientId !== clientId || (body.resource && tokenData.resource !== body.resource)) {
    return res.status(200).send('');
  }

  const sessionId = tokenData.sessionId;
  if (typeof sessionId === 'string' && /^sess_[A-Za-z0-9_-]{16,64}$/.test(sessionId)) {
    const sessionRef = db.collection('oauthSessions').doc(sessionId);
    const sessionRevoked = await db.runTransaction(async (tx) => {
      const sessionSnap = await tx.get(sessionRef);
      if (sessionSnap.exists && sessionSnap.data().clientId === clientId) {
        tx.update(sessionRef, {
          active: false,
          revoked: true,
          revokedAt: new Date().toISOString(),
          revokedBy: 'oauth_client',
          revocationReason: 'client_request',
        });
        tx.set(tokenRef, { revoked: true, revokedAt: new Date().toISOString() }, { merge: true });
        return true;
      }
      tx.set(tokenRef, { revoked: true, revokedAt: new Date().toISOString() }, { merge: true });
      return false;
    });

    // Mark rotated access/refresh tokens too, so the session is consistently visible in administration.
    for (const name of sessionRevoked ? ['oauthAccessTokens', 'oauthRefreshTokens'] : []) {
      const snapshot = await db.collection(name).where('sessionId', '==', sessionId).get();
      for (let offset = 0; offset < snapshot.docs.length; offset += 400) {
        const batch = db.batch();
        snapshot.docs.slice(offset, offset + 400).forEach((doc) => batch.set(doc.ref, {
          revoked: true,
          revokedAt: new Date().toISOString(),
        }, { merge: true }));
        await batch.commit();
      }
    }
    if (sessionRevoked && tokenData.userId) {
      const activeSessions = await db.collection('oauthSessions')
        .where('userId', '==', tokenData.userId)
        .where('active', '==', true)
        .get();
      if (activeSessions.empty) {
        await db.collection(COLLECTIONS.USERS).doc(tokenData.userId)
          .set({ mcpSessionActive: false }, { merge: true });
      }
    }
  } else {
    await tokenRef.set({ revoked: true, revokedAt: new Date().toISOString() }, { merge: true });
  }
  return res.status(200).send('');
}

/**
 * Validação de Token de Acesso OAuth 2.1
 */
async function validateOAuthAccessToken(accessToken, db, mcpOAuthOrigin = null) {
  if (typeof accessToken !== 'string' || !/^lui_oauth_at_[a-f0-9]{64}$/.test(accessToken) || !db) {
    return {
      success: false,
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Token de acesso não fornecido.',
    };
  }

  const accessTokenHash = tokenDocumentId(accessToken);
  const tokenSnap = await traceMcpStep('firestore.oauth_token', async () => {
    let snapshot = await db.collection('oauthAccessTokens').doc(accessTokenHash).get();
    if (!snapshot.exists) snapshot = await db.collection('oauthAccessTokens').doc(accessToken).get();
    return snapshot;
  }, { 'db.system': 'firestore' });
  if (!tokenSnap.exists) {
    return {
      success: false,
      status: 401,
      code: 'INVALID_TOKEN',
      message: 'Token de acesso OAuth 2.1 não encontrado ou revogado.',
    };
  }

  const tokenData = tokenSnap.data();
  if (tokenData.accessTokenHash && tokenData.accessTokenHash !== accessTokenHash) {
    return { success: false, status: 401, code: 'INVALID_TOKEN', message: 'Token de acesso OAuth inválido.' };
  }

  // Checa se o token foi explicitamente revogado
  if (tokenData.revoked) {
    return {
      success: false,
      status: 401,
      code: 'TOKEN_REVOKED',
      message: 'Sessão MCP revogada pelo usuário ou administrador.',
    };
  }

  if (!Number.isFinite(tokenData.expiresAt) || tokenData.expiresAt <= Date.now()) {
    return { success: false, status: 401, code: 'TOKEN_EXPIRED', message: 'Token de acesso OAuth 2.1 expirado. Utilize o refresh token para renovar.' };
  }

  const expectedIssuer = OAUTH_ORIGIN({ mcpOAuthOrigin });
  if (tokenData.iss !== expectedIssuer) {
    return { success: false, status: 401, code: 'INVALID_ISSUER', message: 'Emissor (issuer) do token OAuth não confere com o ambiente.' };
  }
  if (tokenData.aud !== expectedIssuer) {
    return { success: false, status: 401, code: 'INVALID_AUDIENCE', message: 'Público (audience) do token OAuth é inválido.' };
  }

  if (!tokenData.sessionId) return { success: false, status: 401, code: 'SESSION_REQUIRED', message: 'Token OAuth sem sessão vinculada.' };
  const [sessionSnap, userSnap] = await Promise.all([
    traceMcpStep('firestore.oauth_session', () =>
      db.collection('oauthSessions').doc(tokenData.sessionId).get(),
    { 'db.system': 'firestore' }),
    traceMcpStep('firestore.oauth_user', () =>
      db.collection(COLLECTIONS.USERS).doc(tokenData.userId).get(),
    { 'db.system': 'firestore' }),
  ]);
  if (!sessionSnap.exists) return { success: false, status: 401, code: 'SESSION_NOT_FOUND', message: 'Sessão OAuth vinculada não encontrada.' };
  const sessionData = sessionSnap.data();
  // Access imediatamente anterior só vale dentro da graça de 90s da rotação
  // (e até a própria expiração, checada acima); fora dela, substituído.
  const isPreviousAccess = Boolean(sessionData.accessTokenHash)
    && sessionData.accessTokenHash !== accessTokenHash
    && sessionData.previousAccessTokenHash === accessTokenHash
    && Number.isFinite(sessionData.graceUntil)
    && Date.now() <= sessionData.graceUntil;
  if (sessionData.accessTokenHash && sessionData.accessTokenHash !== accessTokenHash && !isPreviousAccess) {
    return { success: false, status: 401, code: 'SESSION_REVOKED', message: 'Token de acesso substituído ou revogado.' };
  }
  if (sessionData.iss !== expectedIssuer) return { success: false, status: 401, code: 'INVALID_SESSION_ISSUER', message: 'Emissor (issuer) da sessão OAuth não confere com o ambiente.' };
  if (sessionData.aud !== expectedIssuer) return { success: false, status: 401, code: 'INVALID_SESSION_AUDIENCE', message: 'Público (audience) da sessão OAuth não confere com o ambiente.' };
  if (sessionData.active === false || sessionData.revoked || sessionData.userId !== tokenData.userId || sessionData.clientId !== tokenData.clientId
      || !Number.isFinite(sessionData.expiresAt) || sessionData.expiresAt <= Date.now()) {
    return { success: false, status: 401, code: 'SESSION_REVOKED', message: 'Sessão MCP revogada, expirada ou vinculada a outro cliente/ambiente.' };
  }
  if (!isOAuthClientId(tokenData.clientId)) return { success: false, status: 401, code: 'INVALID_CLIENT', message: 'Token OAuth sem cliente vinculado.' };
  const client = await getOAuthClient(db, tokenData.clientId);
  if (!client || client.enabled === false) return { success: false, status: 401, code: 'INVALID_CLIENT', message: 'Cliente OAuth desativado ou removido.' };

  if (!userSnap.exists) {
    return {
      success: false,
      status: 403,
      code: 'USER_NOT_FOUND',
      message: 'Usuário proprietário do token OAuth não encontrado no sistema.',
    };
  }

  const userProfile = userSnap.data();
  if (userProfile.active === false || userProfile.status === 'paused' || userProfile.status === 'disabled' || userProfile.status === 'inactive') {
    return {
      success: false,
      status: 403,
      code: 'USER_INACTIVE',
      message: 'A conta do usuário vinculado está inativa ou pausada no Luisices.',
    };
  }

  if (userProfile.permissions && userProfile.permissions.mcpAccess === false) {
    return {
      success: false,
      status: 403,
      code: 'MCP_PERMISSION_DENIED',
      message: 'Este usuário não possui permissão para utilizar integrações MCP / ChatGPT.',
    };
  }

  if (userProfile.tokensValidAfterTime && (!Number.isFinite(tokenData.authTime) || tokenData.authTime <= userProfile.tokensValidAfterTime)) {
    return { success: false, status: 401, code: 'SESSION_REVOKED', message: 'A autenticação Firebase desta sessão foi revogada.' };
  }

  const scope = getCallerScope(tokenData.userId, userProfile);
  let tokenScopes;
  if (Array.isArray(tokenData.scopes)) tokenScopes = [...new Set(tokenData.scopes)];
  else if (tokenData.scope === undefined || tokenData.scope === null || tokenData.scope === '') tokenScopes = [];
  else {
    tokenScopes = parseScopes(tokenData.scope);
    if (!tokenScopes) return { success: false, status: 401, code: 'INVALID_SCOPE', message: 'Token OAuth contém escopos desconhecidos.' };
  }
  if (tokenScopes.some((value) => !ALLOWED_SCOPES.has(value))) return { success: false, status: 401, code: 'INVALID_SCOPE', message: 'Token OAuth contém escopos desconhecidos.' };

  // Na graça, o access anterior não pode ser mais amplo que o par vigente:
  // se a rotação estreitou (pedido, teto ou perfil), o anterior estreita junto.
  const hadTokenScopes = tokenScopes.length > 0;
  if (isPreviousAccess && Array.isArray(sessionData.scopes)) {
    tokenScopes = tokenScopes.filter((value) => sessionData.scopes.includes(value));
  }

  const currentEffectiveScopes = getEffectiveUserScopes(tokenScopes, userProfile);
  if (hadTokenScopes && currentEffectiveScopes.length === 0) {
    return {
      success: false,
      status: 403,
      code: 'SCOPE_PERMISSION_DENIED',
      message: 'As permissões MCP do perfil foram alteradas e nenhum escopo do token é mais permitido.',
    };
  }

  const allowed = await traceMcpStep('rate_limits', () =>
    consumeSharedRateLimit(db, `mcp-user:${tokenData.userId}`, 120),
  { 'mcp.rate_limit.bucket_count': 1 });
  if (!allowed) {
    return { success: false, status: 429, code: 'RATE_LIMIT_EXCEEDED', message: 'Limite de 120 chamadas MCP por hora excedido para esta conta.' };
  }

  return {
    success: true,
    keyData: {
      userId: tokenData.userId,
      scopes: currentEffectiveScopes,
      keyId: `oauth_${tokenData.userId}`,
      rateLimitPerHour: 120,
      authType: 'oauth',
      clientId: tokenData.clientId,
      orderSource: tokenData.clientId === INTERNAL_OAUTH_CLIENT.clientId
        || (Array.isArray(client.redirectUris) && client.redirectUris.includes(INTERNAL_OAUTH_CLIENT.redirectUris[0]))
        ? 'chatgpt-mcp'
        : 'mcp-external',
    },
    userProfile,
    scope,
    keyHash: accessToken,
  };
}

module.exports = {
  getOauthProtectedResourceMetadata,
  getOauthAuthorizationServerMetadata,
  consumeSharedRateLimit,
  consumeSharedRateLimits,
  calculateS256Challenge,
  handleOAuthRegister,
  handleOAuthAuthorize,
  handleOAuthConsentInfo,
  handleOAuthToken,
  handleOAuthRevoke,
  validateOAuthAccessToken,
  getEffectiveUserScopes,
  getEffectiveClientScopes,
  getClientScopeCeiling,
  getDefaultRequestedScopes,
  isExpiredUnusedManualClient,
  resolveOwnerTenantId,
  createManualOAuthClient,
  listOAuthClientsForUser,
  disableOAuthClient,
  validRedirectUri,
  parseScopes,
  clearOAuthCaches,
};
