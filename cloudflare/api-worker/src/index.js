import { withSentry, captureException, getTraceData } from '@sentry/cloudflare';
import { tryHandleEdgePublicApi } from './edgePublicApi.js';
import { tryHandleEdgeTrackingAdmin } from './edgeTrackingAdmin.js';
import {
  getVercelGatewayRoute,
  isVercelDevCanaryOrigin,
  proxyVercelDevRequest,
  vercelDisabledResponse,
} from './vercelGateway.js';

/**
 * Cloudflare Worker: Reverse Proxy & API Gateway com Proteção de Origem
 *
 * Provê:
 * 1. Domínio customizado unificado para Cloud Functions (api.luisices.com.br / api.dev.luisices.com.br).
 * 2. Injeção segura do cabeçalho x-origin-secret (impossibilitando bypass direto às Cloud Functions).
 * 3. CORS Preflight abrangente e repasse transparente de streaming e payloads.
 */

const DEFAULT_ORIGINS = {
  prod: 'https://us-central1-papelaria-dashboard.cloudfunctions.net',
  dev: 'https://us-central1-luisices-dev.cloudfunctions.net',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Client-Version, X-Requested-With, sentry-trace, baggage',
  'Access-Control-Expose-Headers': 'X-MCP-Trace-Id, X-Edge-Origin-Ms, X-Edge-Elapsed-Ms, Server-Timing',
  'Access-Control-Max-Age': '86400',
};

const handler = {
  async fetch(request, env, ctx) {
    const workerStartedAt = performance.now();
    const url = new URL(request.url);
    const isDev = url.hostname === 'api.dev.luisices.com.br' || env.ENVIRONMENT === 'dev';
    const vercelRoute = isDev ? getVercelGatewayRoute(url.pathname) : null;
    const shouldProxyVercelDev = Boolean(
      vercelRoute
      && env.VERCEL_API_ROUTING_ENABLED === 'true'
      && (
        (vercelRoute.kind === 'mcp' && env.VERCEL_MCP_ROUTING_ENABLED !== 'false')
        || isVercelDevCanaryOrigin(request, env.VERCEL_API_ROUTING_ORIGINS)
      ),
    );
    if (shouldProxyVercelDev) {
      return proxyVercelDevRequest(request, env, vercelRoute, ctx);
    }
    if (vercelRoute && vercelRoute.kind === 'api') {
      if (
        ['GET', 'HEAD'].includes(request.method)
        && ['/api/health', '/api/public-catalog-products', '/api/public-order-tracking'].includes(url.pathname)
      ) {
        if (url.pathname === '/api/public-order-tracking' && (env.PUBLIC_ORDER_TRACKING_LIMITER || env.VERCEL_API_LIMITER)) {
          const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
          const limiter = env.PUBLIC_ORDER_TRACKING_LIMITER || env.VERCEL_API_LIMITER;
          const { success } = await limiter.limit({ key: clientIp });
          if (!success) {
            return new Response(JSON.stringify({
              error: {
                status: 'RESOURCE_EXHAUSTED',
                message: 'Muitas consultas em sequência. Aguarde um pouco e tente novamente.',
              },
            }), {
              status: 429,
              headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
            });
          }
        }
        const edgePublicResponse = await tryHandleEdgePublicApi(request, env, ctx, CORS_HEADERS);
        if (edgePublicResponse) {
          return edgePublicResponse;
        }
      }
      return vercelDisabledResponse(request, vercelRoute);
    }

    // 1. Tratamento imediato de CORS Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
      });
    }

    // Protege a consulta pública do pedido antes de encaminhar ao Firebase ou Edge handler.
    // Limite de 30 chamadas por minuto por IP, separado por ambiente.
    const isTrackingRateLimitedRoute =
      (url.pathname === '/getPublicOrderTracking' && request.method === 'POST') ||
      (url.pathname === '/api/public-order-tracking' && (request.method === 'GET' || request.method === 'HEAD'));
    if (isTrackingRateLimitedRoute && env.PUBLIC_ORDER_TRACKING_LIMITER) {
      const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
      const { success } = await env.PUBLIC_ORDER_TRACKING_LIMITER.limit({ key: clientIp });
      if (!success) {
        console.warn('rate_limit_triggered', { route: url.pathname, environment: env.ENVIRONMENT || 'unknown' });
        return new Response(JSON.stringify({
          error: {
            status: 'RESOURCE_EXHAUSTED',
            message: 'Muitas consultas em sequência. Aguarde um pouco e tente novamente.',
          },
        }), {
          status: 429,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
    }

    // Handlers Edge-Native (Produção & Dev): /api/health, /api/public-catalog-products,
    // /api/public-order-tracking e /api/gallery-media com fallback transparente para GCP.
    const edgePublicResponse = await tryHandleEdgePublicApi(request, env, ctx, CORS_HEADERS);
    if (edgePublicResponse) {
      return edgePublicResponse;
    }
    const edgeTrackingResponse = await tryHandleEdgeTrackingAdmin(request, env, CORS_HEADERS);
    if (edgeTrackingResponse) {
      return edgeTrackingResponse;
    }
    if (
      !isDev
      && (
        (url.pathname.startsWith('/api/') && (request.method === 'GET' || request.method === 'HEAD'))
        || (url.pathname === '/api/tracking-admin' && request.method === 'POST')
      )
    ) {
      return new Response(JSON.stringify({
        error: {
          status: 'UNAVAILABLE',
          message: 'Edge API fallback required.',
        },
      }), {
        status: 503,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    // Healthcheck do Gateway (apenas para GET e HEAD)
    if ((url.pathname === '/' || url.pathname === '') && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response('Luisices API Gateway Online', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    // Favicon Ícone
    if (url.pathname === '/favicon.ico') {
      const isDev = url.hostname.includes('dev') || env.ENVIRONMENT === 'dev';
      const appHost = isDev ? 'dev.luisices.com.br' : 'luisices.com.br';
      return Response.redirect(`https://${appHost}/favicon.ico`, 302);
    }

    // Manifesto de Plugin OpenAI (/.well-known/ai-plugin.json, /ai-plugin.json, /plugin.json)
    if (
      url.pathname === '/.well-known/ai-plugin.json' ||
      url.pathname === '/ai-plugin.json' ||
      url.pathname === '/.well-known/plugin.json' ||
      url.pathname === '/plugin.json'
    ) {
      const isAuthRequest = request.headers.has('Authorization');
      const cache = !isAuthRequest && typeof caches !== 'undefined' && caches?.default ? caches.default : null;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      if (cache) {
        try {
          const cachedResponse = await cache.match(cacheKey);
          if (cachedResponse) {
            const cachedHeaders = new Headers(cachedResponse.headers);
            cachedHeaders.set('X-Edge-Cache', 'HIT');
            return new Response(cachedResponse.body, {
              status: cachedResponse.status,
              statusText: cachedResponse.statusText,
              headers: cachedHeaders,
            });
          }
        } catch (_err) {
          // Fallback silencioso
        }
      }

      const isDev = url.hostname.includes('dev') || env.ENVIRONMENT === 'dev';
      const openApiUrl = `https://${url.hostname}/chatGptToolsEndpoint/openapi.json`;
      const manifest = {
        schema_version: 'v1',
        name_for_human: isDev ? 'Luisices Dev' : 'Luisices Ateliê',
        name_for_model: 'luisices',
        description_for_human: 'Consulta pedidos, fila de produção, clientes e orçamentos do Ateliê Luisices.',
        description_for_model: 'Ferramentas do sistema Luisices para consultar pedidos por status/data, detalhes de clientes, resumo operacional e calcular precificação.',
        auth: {
          type: 'oauth',
          client_url: `https://${url.hostname}/oauth/authorize`,
          scope: 'orders:read orders:draft orders:create orders:update customers:read customers:create customers:update payments:read payments:write financial:read team:read pricing:estimate whatsapp:compose gallery:read',
          authorization_url: `https://${url.hostname}/oauth/token`,
          authorization_content_type: 'application/x-www-form-urlencoded',
          verification_tokens: {},
        },
        api: {
          type: 'openapi',
          url: openApiUrl,
          is_user_authenticated: false,
        },
        logo_url: `https://${url.hostname}/favicon.ico`,
        contact_email: 'contato@luisices.com.br',
        legal_info_url: 'https://luisices.com.br',
      };
      const manifestHeaders = {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': isAuthRequest ? 'no-store' : 'public, s-maxage=86400, max-age=60',
        ...(isAuthRequest ? {} : { 'X-Edge-Cache': 'MISS' }),
      };
      const response = new Response(JSON.stringify(manifest, null, 2), {
        status: 200,
        headers: manifestHeaders,
      });
      if (!isAuthRequest && cache && ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
      }
      return response;
    }

    // 2. Determinar backend de destino (Dev vs Prod)
    const backendBase = env.BACKEND_ORIGIN || (isDev ? DEFAULT_ORIGINS.dev : DEFAULT_ORIGINS.prod);

    // 3. Montar URL de encaminhamento preservando path e query params com proteção contra SSRF
    let targetPath = url.pathname;
    if (
      targetPath.startsWith('//') ||
      targetPath.includes('\\') ||
      /(?:^|\/)\.\.(?:\/|$)/.test(targetPath)
    ) {
      return new Response(JSON.stringify({
        error: 'INVALID_PATH',
        message: 'Caminho de requisição inválido.',
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    const galleryMediaMatch = targetPath.match(/^\/media\/gallery\/([A-Za-z0-9_-]{1,150})$/);
    if (galleryMediaMatch || targetPath === '/media/gallery') {
      targetPath = '/galleryMedia';
      if (galleryMediaMatch) url.searchParams.set('itemId', galleryMediaMatch[1]);
    } else
    if (
      targetPath === '/openapi.json' ||
      targetPath === '/openapi.yaml' ||
      targetPath === '/schema' ||
      targetPath === '/docs' ||
      targetPath === '/swagger' ||
      targetPath === '/api-docs' ||
      targetPath.startsWith('/tools/') ||
      targetPath === '/health' ||
      targetPath === '/mcp' ||
      targetPath === '/rpc' ||
      targetPath === '/sse' ||
      targetPath === '/.well-known/oauth-protected-resource' ||
      targetPath === '/.well-known/oauth-authorization-server' ||
      targetPath === '/.well-known/openid-configuration' ||
      targetPath.startsWith('/oauth/') ||
      targetPath === '/authorize' ||
      targetPath === '/token' ||
      targetPath === '/register' ||
      (request.method === 'POST' && (targetPath === '/' || targetPath === ''))
    ) {
      if (targetPath === '/mcp' || targetPath === '/rpc' || targetPath === '/sse' || targetPath === '/' || targetPath === '') {
        targetPath = '/chatGptToolsEndpoint';
      } else {
        targetPath = `/chatGptToolsEndpoint${targetPath}`;
      }
    }
    const backendOriginUrl = new URL(backendBase);
    const targetUrl = new URL(targetPath + url.search, backendOriginUrl);
    if (targetUrl.origin !== backendOriginUrl.origin) {
      return new Response(JSON.stringify({
        error: 'INVALID_ORIGIN',
        message: 'Destino de encaminhamento não permitido.',
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    // 4. Clonar e enriquecer cabeçalhos para a origem
    const forwardHeaders = new Headers(request.headers);

    // Nunca confiar em headers internos de proteção de origem enviados pelo cliente
    forwardHeaders.delete('x-origin-secret');
    forwardHeaders.delete('x-cf-origin-token');
    forwardHeaders.delete('x-luisices-mcp-origin');

    // Assegurar User-Agent válido caso o cliente MCP envie sem User-Agent
    if (!forwardHeaders.has('User-Agent') || !forwardHeaders.get('User-Agent')) {
      forwardHeaders.set('User-Agent', 'Luisices-Api-Gateway/1.0 (Cloudflare Worker; MCP Client)');
    }

    // Injeção do segredo de proteção de origem (validado por functions/originProtection.js)
    const originSecret = env.ORIGIN_SECRET ? env.ORIGIN_SECRET.trim() : '';
    if (originSecret) {
      forwardHeaders.set('x-origin-secret', originSecret);
      forwardHeaders.set('x-cf-origin-token', originSecret);
    }

    // Informações de proxy confiável
    forwardHeaders.set('x-forwarded-host', url.hostname);
    forwardHeaders.set('x-forwarded-proto', 'https');
    const clientIp = request.headers.get('cf-connecting-ip');
    if (clientIp) {
      forwardHeaders.set('x-forwarded-for', clientIp);
    }

    // Remover headers que a Cloudflare sobrescreve ou que causam descompasso
    forwardHeaders.delete('host');

    // 5. Encaminhar requisição para o Google Cloud Functions
    try {
      // Lê o corpo da requisição em ArrayBuffer para evitar o erro "one-time-use body"
      // em caso de retransmissão por redirecionamento no backend Cloud Functions.
      let requestBody = undefined;
      if (!['GET', 'HEAD'].includes(request.method)) {
        requestBody = await request.arrayBuffer();
      }

      const isCacheableMetadata =
        request.method === 'GET' &&
        (
          url.pathname === '/openapi.json' ||
          url.pathname === '/openapi.yaml' ||
          url.pathname === '/schema' ||
          url.pathname === '/.well-known/oauth-protected-resource' ||
          url.pathname === '/.well-known/oauth-authorization-server' ||
          url.pathname === '/.well-known/openid-configuration'
        ) &&
        !request.headers.has('Authorization');

      // 5.1 Se for rota de metadado cacheável, tenta servir do cache da borda da Cloudflare
      const cache = typeof caches !== 'undefined' && caches?.default ? caches.default : null;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      if (isCacheableMetadata && cache) {
        try {
          const cachedResponse = await cache.match(cacheKey);
          if (cachedResponse) {
            const cachedHeaders = new Headers(cachedResponse.headers);
            cachedHeaders.set('X-Edge-Cache', 'HIT');
            return new Response(cachedResponse.body, {
              status: cachedResponse.status,
              statusText: cachedResponse.statusText,
              headers: cachedHeaders,
            });
          }
        } catch (_err) {
          // Fallback silencioso se o cache não estiver disponível
        }
      }

      // Une o trace da borda aos spans MCP nas Functions, sem encaminhar
      // identidade, conteúdo da chamada ou credenciais para a telemetria.
      const traceData = getTraceData();
      if (traceData['sentry-trace']) forwardHeaders.set('sentry-trace', traceData['sentry-trace']);
      if (traceData.baggage) forwardHeaders.set('baggage', traceData.baggage);
      const originStartedAt = performance.now();
      const originResponse = await fetch(targetUrl.toString(), {
        method: request.method,
        headers: forwardHeaders,
        body: requestBody,
        redirect: 'manual',
      });
      const originDurationMs = performance.now() - originStartedAt;

      // 6. Retornar resposta ao cliente garantindo cabeçalhos CORS sem sobrescrever restrições da origem
      const responseHeaders = new Headers(originResponse.headers);
      if (!responseHeaders.has('Access-Control-Allow-Origin')) {
        responseHeaders.set('Access-Control-Allow-Origin', '*');
      }
      responseHeaders.set('Access-Control-Expose-Headers', 'X-MCP-Trace-Id, X-Edge-Origin-Ms, X-Edge-Elapsed-Ms, Server-Timing');
      responseHeaders.set('X-Proxy-Gateway', 'Luisices-Cloudflare-Worker');
      const elapsedMs = performance.now() - workerStartedAt;
      responseHeaders.set('X-Edge-Origin-Ms', String(Math.round(originDurationMs)));
      responseHeaders.set('X-Edge-Elapsed-Ms', String(Math.round(elapsedMs)));
      responseHeaders.set('Server-Timing', `origin;dur=${originDurationMs.toFixed(1)}, edge;dur=${elapsedMs.toFixed(1)}`);

      // Se a resposta for um redirecionamento HTTP (ex: 302, 303 no fluxo OAuth)
      // reescreve domínios internos para o domínio público da API caso necessário,
      // preservando destinos externos (ex: callback do ChatGPT).
      if (responseHeaders.has('location')) {
        const loc = responseHeaders.get('location');
        try {
          const locUrl = new URL(loc);
          const isInternalOrigin =
            locUrl.hostname === 'cloudfunctions.net' ||
            locUrl.hostname.endsWith('.cloudfunctions.net') ||
            locUrl.hostname === 'run.app' ||
            locUrl.hostname.endsWith('.run.app');
          if (isInternalOrigin) {
            const rewrittenPath = locUrl.pathname.replace(/^\/chatGptToolsEndpoint(?=\/|$)/, '') || '/';
            responseHeaders.set('location', `https://${url.hostname}${rewrittenPath}${locUrl.search}${locUrl.hash}`);
          }
        } catch {
          // Location relativo ou inválido: preserva como recebido
        }
      }

      // 5.2 Se for rota de metadado cacheável e origin retornou 200, armazena no cache da borda
      if (isCacheableMetadata && originResponse.status === 200) {
        responseHeaders.set('Cache-Control', 'public, s-maxage=86400, max-age=60');
        responseHeaders.set('X-Edge-Cache', 'MISS');
        const edgeCachedResponse = new Response(originResponse.body, {
          status: originResponse.status,
          statusText: originResponse.statusText,
          headers: responseHeaders,
        });
        if (cache && ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(cache.put(cacheKey, edgeCachedResponse.clone()).catch(() => {}));
        }
        return edgeCachedResponse;
      }

      return new Response(originResponse.body, {
        status: originResponse.status,
        statusText: originResponse.statusText,
        headers: responseHeaders,
      });
    } catch (err) {
      if (env?.SENTRY_DSN) {
        captureException(err, {
          tags: {
            gateway: 'api-worker',
            environment: env.ENVIRONMENT || 'dev',
            targetHost: url.hostname,
          },
          extra: {
            pathname: url.pathname,
            method: request.method,
          },
        });
      }
      const elapsedMs = performance.now() - workerStartedAt;
      return new Response(
        JSON.stringify({
          error: 'Gateway Timeout / Falha ao comunicar com backend',
          message: err.message,
        }),
        {
          status: 502,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'X-Edge-Elapsed-Ms': String(Math.round(elapsedMs)),
            'Server-Timing': `edge;dur=${elapsedMs.toFixed(1)}`,
          },
        }
      );
    }
  },
};

export default withSentry(
  (env) => ({
    dsn: env?.SENTRY_DSN,
    environment: env?.ENVIRONMENT === 'production' ? 'production' : 'development',
    tracesSampleRate: 0.05,
    sendDefaultPii: false,
    beforeSend(event) {
      if (event.request?.headers) {
        delete event.request.headers['x-origin-secret'];
        delete event.request.headers['authorization'];
        delete event.request.headers['cookie'];
      }
      return event;
    },
  }),
  handler
);
