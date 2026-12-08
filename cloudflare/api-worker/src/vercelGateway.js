import { tryHandleEdgePublicApi } from './edgePublicApi.js';
import { tryHandleEdgeTrackingAdmin } from './edgeTrackingAdmin.js';

const VERCEL_API_METHODS = new Map([
  ['/api/health', new Set(['GET', 'HEAD'])],
  ['/api/tracking-admin', new Set(['POST'])],
  ['/api/gallery-media', new Set(['GET', 'HEAD'])],
  ['/api/alexa', new Set(['POST'])],
  ['/api/ai-chat', new Set(['POST'])],
  ['/api/mcp-admin', new Set(['POST'])],
  ['/api/communications-admin', new Set(['POST'])],
  ['/api/users-admin', new Set(['POST'])],
  ['/api/public-catalog-products', new Set(['GET', 'HEAD'])],
  ['/api/public-catalog-order', new Set(['POST'])],
  ['/api/public-order-tracking', new Set(['GET', 'HEAD'])],
  ['/api/order-tracking', new Set(['POST'])],
]);

const MCP_METHODS = new Map([
  ['/.well-known/oauth-protected-resource', new Set(['GET'])],
  ['/.well-known/oauth-protected-resource/mcp', new Set(['GET'])],
  ['/.well-known/oauth-authorization-server', new Set(['GET'])],
  ['/.well-known/oauth-authorization-server/mcp', new Set(['GET'])],
  ['/.well-known/openid-configuration', new Set(['GET'])],
  ['/.well-known/openid-configuration/mcp', new Set(['GET'])],
  ['/.well-known/ai-plugin.json', new Set(['GET'])],
  ['/.well-known/plugin.json', new Set(['GET'])],
  ['/ai-plugin.json', new Set(['GET'])],
  ['/plugin.json', new Set(['GET'])],
  ['/openapi.json', new Set(['GET'])],
  ['/openapi.yaml', new Set(['GET'])],
  ['/mcp', new Set(['GET', 'POST'])],
  ['/oauth/authorize', new Set(['GET', 'POST'])],
  ['/oauth/consent', new Set(['GET'])],
  ['/oauth/register', new Set(['POST'])],
  ['/oauth/token', new Set(['POST'])],
  ['/oauth/revoke', new Set(['POST'])],
]);

const ALLOWED_ORIGINS = new Set([
  'https://dev.luisices.com.br',
  'https://loja.dev.luisices.com.br',
  'https://catalogo.dev.luisices.com.br',
  'https://lojinha.dev.luisices.com.br',
  'https://luisices-dev.vercel.app',
  'https://luisices-frontend-dev-preview.caiogarcia.workers.dev',
]);
const MCP_HOST_ORIGINS = new Set(['https://chatgpt.com']);
const MCP_BODY_LIMIT = 64 * 1024;
const AI_BODY_LIMIT = 4 * 1024 * 1024;

function routeFor(pathname) {
  if (VERCEL_API_METHODS.has(pathname)) {
    return { kind: 'api', methods: VERCEL_API_METHODS.get(pathname) };
  }
  const mcpMethods = MCP_METHODS.get(pathname)
    || (/^\/tools\/[a-zA-Z0-9_]+$/.test(pathname) ? new Set(['POST']) : null);
  if (mcpMethods) return { kind: 'mcp', methods: mcpMethods };
  return null;
}

export function getVercelGatewayRoute(pathname) {
  return routeFor(pathname);
}

export function isVercelDevCanaryOrigin(request, configuredOrigins) {
  const origin = request.headers.get('origin');
  if (!origin || typeof configuredOrigins !== 'string') return false;

  let parsedOrigin;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:' || parsed.origin !== origin) return false;
    parsedOrigin = parsed.origin;
  } catch {
    return false;
  }

  return configuredOrigins.split(',').some((value) => {
    const candidate = value.trim();
    if (!candidate) return false;
    try {
      const parsed = new URL(candidate);
      return parsed.protocol === 'https:' && parsed.origin === candidate && parsed.origin === parsedOrigin;
    } catch {
      return false;
    }
  });
}

function corsHeaders(request, route) {
  const origin = request.headers.get('origin');
  const isAllowedOrigin = !origin || ALLOWED_ORIGINS.has(origin)
    || (route.kind === 'mcp' && MCP_HOST_ORIGINS.has(origin));
  return {
    allowed: isAllowedOrigin,
    headers: {
      ...(origin && isAllowedOrigin ? { 'Access-Control-Allow-Origin': origin } : {}),
      'Access-Control-Allow-Methods': [...new Set([...route.methods, 'OPTIONS'])].join(', '),
      'Access-Control-Allow-Headers': route.kind === 'mcp'
        ? 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Last-Event-ID, openai-ephemeral-user-id, sentry-trace, baggage'
        : 'Authorization, Content-Type, Accept, X-Requested-With, sentry-trace, baggage',
      'Access-Control-Expose-Headers': route.kind === 'mcp'
        ? 'WWW-Authenticate, Location, Retry-After, X-MCP-Trace-Id'
        : 'X-Request-Id',
      'Access-Control-Max-Age': '86400',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    },
  };
}

function jsonError(status, code, message, headers = {}) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function readBoundedBody(request, limit) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel('Request body exceeds the configured gateway limit.');
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function getMcpRateLimitKey(request, clientIp) {
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization) return `mcp:dev:ip:${clientIp}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(authorization));
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `mcp:dev:credential:${fingerprint}`;
}

export async function proxyVercelDevRequest(request, env, route, ctx) {
  const { headers: responseCors, allowed } = corsHeaders(request, route);
  if (!allowed) return jsonError(403, 'origin-not-allowed', 'Origem não permitida.', responseCors);
  if (request.method === 'OPTIONS') {
    if (route.kind === 'mcp') {
      const requestedMethod = request.headers.get('access-control-request-method')?.toUpperCase();
      if (requestedMethod && !route.methods.has(requestedMethod)) {
        return jsonError(405, 'method-not-allowed', 'Método não permitido.', responseCors);
      }
    }
    return new Response(null, { status: 204, headers: responseCors });
  }
  if (!route.methods.has(request.method)) {
    return jsonError(405, 'method-not-allowed', 'Método não permitido.', responseCors);
  }

  const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
  const pathname = new URL(request.url).pathname;
  const limiter = route.kind === 'mcp'
    ? env.VERCEL_MCP_LIMITER
    : pathname === '/api/gallery-media' ? env.VERCEL_GALLERY_LIMITER : env.VERCEL_API_LIMITER;
  if (route.kind === 'mcp' && !limiter) {
    return jsonError(503, 'unavailable', 'Proteção de tráfego MCP indisponível.', responseCors);
  }
  if (limiter) {
    const key = route.kind === 'mcp'
      ? await getMcpRateLimitKey(request, clientIp)
      : `dev:${pathname}:${clientIp}`;
    const { success } = await limiter.limit({ key });
    if (!success) return jsonError(429, 'resource-exhausted', 'Muitas requisições. Aguarde um pouco e tente novamente.', responseCors);
  }

  if (route.kind === 'api') {
    const edgeResponse = await tryHandleEdgePublicApi(request, env, ctx, responseCors);
    if (edgeResponse) return edgeResponse;
    const edgeTrackingResponse = await tryHandleEdgeTrackingAdmin(request, env, responseCors);
    if (edgeTrackingResponse) return edgeTrackingResponse;
    if (pathname === '/api/tracking-admin') {
      return new Response(JSON.stringify({
        error: {
          status: 'UNAVAILABLE',
          message: 'Edge tracking fallback required.',
        },
      }), {
        status: 503,
        headers: {
          ...responseCors,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
  }

  const originSecret = typeof env.ORIGIN_SECRET === 'string' ? env.ORIGIN_SECRET.trim() : '';
  if (!originSecret) {
    return jsonError(503, 'unavailable', 'Proteção de origem indisponível.', responseCors);
  }

  const origin = env.VERCEL_API_ORIGIN || 'https://luisices-dev.vercel.app';
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return jsonError(503, 'unavailable', 'Origem Vercel inválida.', responseCors);
  }
  if (parsedOrigin.protocol !== 'https:' || parsedOrigin.hostname !== 'luisices-dev.vercel.app') {
    return jsonError(503, 'unavailable', 'Origem Vercel não autorizada.', responseCors);
  }

  let body;
  if (!['GET', 'HEAD'].includes(request.method)) {
    const bodyLimit = route.kind === 'mcp' ? MCP_BODY_LIMIT : pathname === '/api/ai-chat' ? AI_BODY_LIMIT : undefined;
    const declaredLength = Number(request.headers.get('content-length'));
    if (bodyLimit && Number.isFinite(declaredLength) && declaredLength > bodyLimit) {
      const isAiChat = pathname === '/api/ai-chat';
      return jsonError(
        413,
        isAiChat ? 'vercel-payload-too-large' : 'payload-too-large',
        isAiChat ? 'A solicitação excede o limite de 4 MiB do gateway Vercel.' : 'O corpo da solicitação excede o limite do gateway.',
        responseCors,
      );
    }
    body = bodyLimit ? await readBoundedBody(request, bodyLimit) : await request.arrayBuffer();
    if (body === null) {
      const isAiChat = pathname === '/api/ai-chat';
      return jsonError(
        413,
        isAiChat ? 'vercel-payload-too-large' : 'payload-too-large',
        isAiChat ? 'A solicitação excede o limite de 4 MiB do gateway Vercel.' : 'O corpo da solicitação excede o limite do gateway.',
        responseCors,
      );
    }
  }

  const url = new URL(request.url);
  const upstreamUrl = new URL(`${url.pathname}${url.search}`, parsedOrigin);
  const headers = new Headers(request.headers);
  for (const name of ['host', 'x-beta-edge-secret', 'x-vercel-edge-secret', 'x-origin-secret', 'x-cf-origin-token', 'x-luisices-mcp-origin']) {
    headers.delete(name);
  }
  headers.set('x-vercel-edge-secret', originSecret);
  headers.set('x-forwarded-host', url.hostname);
  headers.set('x-forwarded-proto', 'https');
  if (clientIp !== 'unknown') headers.set('x-forwarded-for', clientIp);

  try {
    const upstream = await fetch(upstreamUrl, { method: request.method, headers, body, redirect: 'manual' });
    const responseHeaders = new Headers(upstream.headers);
    for (const [name, value] of Object.entries(responseCors)) responseHeaders.set(name, value);
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch {
    return jsonError(502, 'vercel-upstream-unavailable', 'Não foi possível acessar as Vercel Functions.', responseCors);
  }
}

export function vercelDisabledResponse(request, route) {
  if (route.kind !== 'api') return null;
  const { headers, allowed } = corsHeaders(request, route);
  if (!allowed) return jsonError(403, 'origin-not-allowed', 'Origem não permitida.', headers);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  return jsonError(503, 'vercel-disabled', 'O backend Vercel está desativado; use o fallback GCP.', headers);
}
