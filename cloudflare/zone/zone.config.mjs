/**
 * cloudflare/zone/zone.config.mjs
 *
 * Estado desejado (fonte da verdade) das configurações da zona
 * `luisices.com.br` gerenciadas pelo pipeline `cloudflare-zone.yml`
 * (scripts/cloudflare-zone.mjs). Reflete o estado vivo auditado em
 * 2026-12-21, mais a regra nova de exceção do BIC para clientes
 * MCP/OAuth (posição 1 do ruleset http_request_firewall_custom).
 *
 * Para mudar uma regra: edite este arquivo, abra PR, confira a saída
 * do job `plan` e aplique via workflow_dispatch com confirm=APLICAR.
 * Ver cloudflare/zone/README.md.
 */

export const zoneConfig = {
  zoneName: 'luisices.com.br',

  settings: {
    security_level: 'medium',
    browser_check: 'on',
    min_tls_version: '1.2',
    ssl: 'strict',
  },

  // Bot Fight Mode permanece DESLIGADO por decisão deliberada
  // (risco de bloquear webhooks/monitores legítimos).
  botManagement: {
    fight_mode: false,
  },

  rulesets: [
    {
      phase: 'http_request_firewall_custom',
      rules: [
        {
          ref: 'luisices_bic_skip_mcp_oauth',
          description: 'Luisices: exceção BIC para clientes MCP/OAuth (máquina)',
          action: 'skip',
          action_parameters: { products: ['bic'] },
          enabled: true,
          expression:
            '(http.host eq "api.luisices.com.br" or http.host eq "api.dev.luisices.com.br") and (http.request.uri.path eq "/mcp" or starts_with(http.request.uri.path, "/oauth/") or starts_with(http.request.uri.path, "/.well-known/oauth-") or starts_with(http.request.uri.path, "/.well-known/openid-configuration"))',
        },
        {
          ref: 'fe6fb544af8e41b4a96c9c742f20ddf9',
          description:
            'Luisices: bloqueia varredura de vulnerabilidades (probes .env/.git/wp/php/actuator)',
          action: 'block',
          enabled: true,
          expression:
            '(lower(http.request.uri.path) contains "/.env") or (lower(http.request.uri.path) contains "/.git/") or (lower(http.request.uri.path) contains "/.aws/") or (lower(http.request.uri.path) contains "wp-login") or (lower(http.request.uri.path) contains "wp-admin") or (lower(http.request.uri.path) contains "xmlrpc") or (lower(http.request.uri.path) contains "phpinfo") or (lower(http.request.uri.path) contains "/actuator/") or (lower(http.request.uri.path) contains "docker-compose") or (lower(http.request.uri.path) contains "appsettings.json") or (lower(http.request.uri.path) contains "/_profiler") or (lower(http.request.uri.path) contains "boaform") or (lower(http.request.uri.path) contains "hnap1") or (ends_with(lower(http.request.uri.path), ".php"))',
        },
      ],
    },
    {
      phase: 'http_ratelimit',
      rulesetName: 'Luisices public order tracking rate limits',
      rules: [
        {
          ref: 'luisices_public_tracking_rate_limit',
          description:
            'Luisices: limite de requisições públicas de acompanhamento e loja (30 por 10 segundos)',
          action: 'block',
          enabled: true,
          expression:
            'http.request.uri.path in {"/getPublicOrderTracking" "/getPublicCatalogProducts" "/submitPublicCatalogOrder"}',
          ratelimit: {
            characteristics: ['cf.colo.id', 'ip.src'],
            period: 10,
            requests_per_period: 30,
            mitigation_timeout: 10,
          },
        },
      ],
    },
    {
      phase: 'http_request_cache_settings',
      rules: [
        {
          ref: '413e18f9c62f43979c08028fe269fcb9',
          // No estado vivo a description tem um espaço à esquerda;
          // a comparação do pipeline normaliza com trim.
          description: 'SPA HTML & Dynamic Routes - Bypass Cache',
          action: 'set_cache_settings',
          action_parameters: { cache: false },
          enabled: true,
          expression:
            '(http.host in {"luisices.com.br" "www.luisices.com.br" "dev.luisices.com.br" } and (http.request.uri.path eq "/" or http.request.uri.path eq "/index.html" or http.request.uri.path eq "/404.html" or not http.request.uri.path contains "."))',
        },
        {
          ref: '5ebd0421206c4686ae22378020970520',
          description: 'Vite Static Assets - 1 Month Cache',
          action: 'set_cache_settings',
          action_parameters: {
            browser_ttl: { default: 2678400, mode: 'override_origin' },
            cache: true,
            edge_ttl: { default: 2678400, mode: 'override_origin' },
          },
          enabled: true,
          expression:
            '(http.host in {"luisices.com.br" "www.luisices.com.br" "dev.luisices.com.br"} and starts_with(http.request.uri.path, "/assets/"))',
        },
        {
          ref: '3b8cc57389f5446db7c4dc7c25c7529e',
          description: 'Storage CDN - Aggressive Image Cache',
          action: 'set_cache_settings',
          action_parameters: {
            browser_ttl: { default: 2678400, mode: 'override_origin' },
            cache: true,
            cache_key: { custom_key: { query_string: { exclude: { all: true } } } },
            edge_ttl: { default: 2678400, mode: 'override_origin' },
          },
          enabled: true,
          expression:
            'http.host eq "cdn.luisices.com.br" or http.host eq "cdn-dev.luisices.com.br"',
        },
        {
          ref: 'luisices_mcp_api_cache_bypass',
          description:
            'Luisices API and MCP: bypass edge cache except metadata and public catalog',
          action: 'set_cache_settings',
          action_parameters: { cache: false },
          enabled: true,
          // Deve coincidir byte a byte com RULE_EXPRESSION de
          // scripts/ensure-mcp-cache-bypass.mjs.
          expression:
            '(http.host in {"api.dev.luisices.com.br" "api.luisices.com.br"} and not http.request.uri.path in {"/openapi.json" "/openapi.yaml" "/schema" "/.well-known/ai-plugin.json" "/ai-plugin.json" "/.well-known/plugin.json" "/plugin.json" "/.well-known/oauth-protected-resource" "/.well-known/oauth-authorization-server" "/.well-known/openid-configuration" "/api/public-catalog-products" "/api/public-order-tracking"})',
        },
      ],
    },
    {
      phase: 'http_request_dynamic_redirect',
      rules: [
        {
          ref: '24d8edc9849b409697645d87d2585568',
          description: 'Redirecionar luisices para loja',
          action: 'redirect',
          action_parameters: {
            from_value: {
              preserve_query_string: true,
              status_code: 301,
              target_url: {
                expression: 'concat("https://luisices.com.br/loja", http.request.uri.path)',
              },
            },
          },
          enabled: true,
          expression:
            '(http.host in {"loja.luisices.com.br" "catalogo.luisices.com.br" "lojinha.luisices.com.br"})',
        },
      ],
    },
  ],
};

export default zoneConfig;
