---
name: luisices-cloudflare
description: >-
  Use this skill to audit, diagnose, configure, or deploy Cloudflare Workers
  (API Worker and CDN Worker), DNS records, SSL/TLS certificates, rate limiting,
  and routing for the Luisices platform.
---

# Luisices Cloudflare Runbook

This skill outlines the architecture, deployment rules, and diagnosis procedures for Cloudflare resources in Luisices.

---

## 🏛️ Architecture Overview

Luisices uses Cloudflare for edge routing, caching, and rate limiting:

1. **API Workers (`cloudflare/api-worker/` e `cloudflare/api-beta-worker/`)**:
   * **Dev Route:** `api.dev.luisices.com.br/*` ➔ Worker `functions-dev`, que encaminha as rotas `/api/*` permitidas e o gateway MCP/OAuth público (`VERCEL_MCP_LIMITER` `6634920189`, 120/min por hash SHA-256 do Bearer ou IP anônimo) para a Vercel Dev (`https://luisices-dev.vercel.app`) com `x-vercel-edge-secret` quando `VERCEL_API_ROUTING_ENABLED === 'true'`, mantendo fallback e rollback imediato para `https://us-central1-luisices-dev.cloudfunctions.net`.
   * **Beta Custom Domain:** `api.beta.luisices.com.br` ➔ Worker isolado `functions-beta` (`cloudflare/api-beta-worker/`), publicado por `deploy-cloudflare-beta.yml`. Sua allowlist encaminha as APIs Beta e o gateway MCP/OAuth público para `https://beta.luisices.com.br` com `BETA_VERCEL_ORIGIN_SECRET` (30/min para `/api/*`, 240/min para `/api/gallery-media` e 120/min por hash SHA-256 do Bearer ou IP anônimo para MCP/OAuth, com rollback para GCP via `VERCEL_API_ROUTING_ENABLED=false`).
   * **Prod Route:** `api.luisices.com.br/*` ➔ Worker `functions-prod` (`cloudflare/api-worker/`), que atende as rotas Edge-Native (`GET|HEAD /api/health`, `/api/public-catalog-products`, `/api/public-order-tracking` com `PUBLIC_ORDER_TRACKING_LIMITER`, `/api/gallery-media` via `FIREBASE_SERVICE_ACCOUNT_JSON` e `POST /api/tracking-admin` via `edgeTrackingAdmin.js` + `ORDER_TRACKING_ENCRYPTION_KEY`) e encaminha as demais rotas/callables para `https://us-central1-papelaria-dashboard.cloudfunctions.net` (com fallback transparente no frontend caso a borda retorne `503`/`404`).
   * **Rate Limiter:** `PUBLIC_ORDER_TRACKING_LIMITER` (30 req / 60s) to protect tracking endpoints from abuse.
   * **Edge-Native Public, Media & Tracking Admin API (`edgePublicApi.js` & `edgeTrackingAdmin.js`):** `api-worker` (Prod & Dev) and `api-beta-worker` (Beta) handle `GET|HEAD /api/health` directly at the edge, and when `FIREBASE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_SERVICE_ACCOUNT_JSON`) is configured as a Worker secret, handle `GET|HEAD /api/public-catalog-products` (60s edge cache), `GET|HEAD /api/public-order-tracking` (20s edge cache), `GET|HEAD /api/gallery-media` (Firebase ID Token verification via JWKS + RBAC + GCS stream with `private, no-store`), and `POST /api/tracking-admin` (when `ORDER_TRACKING_ENCRYPTION_KEY` is also configured, AES-256-GCM Web Crypto + Firestore REST transactions), transparently falling back to Vercel/GCP upstream otherwise.
   * Beta uses the Dev limiter namespace and a route/IP key for `POST /api/public-catalog-order`, `GET|HEAD /api/public-order-tracking`, and `POST /api/order-tracking`.

2. **CDN Worker (`cloudflare/cdn-worker/`)**:
   * **Dev Route:** `cdn-dev.luisices.com.br/*` ➔ proxies to `luisices-dev.firebasestorage.app` (TTL: 300s)
   * **Prod Route:** `cdn.luisices.com.br/*` ➔ proxies to `papelaria-dashboard.firebasestorage.app` (TTL: 1 year / 31536000s)

3. **Frontend Static Assets Worker (`cloudflare/frontend-worker/`)**:
   * **Prod Routes (`-e production`):** `luisices.com.br/*` and `www.luisices.com.br/*` ➔ Worker `luisices-frontend-prod` serving `dist/` with `not_found_handling = "single-page-application"` and `public/_headers`.
   * **Dev preview:** `luisices-frontend-dev-preview` em `workers.dev`, publicado automaticamente de `develop` pelo workflow `deploy-storefront-worker-previews.yml`.
   * **Beta preview:** `luisices-frontend-beta-preview` em `workers.dev`, publicado manualmente pelo mesmo workflow somente para SHA com deploy Dev bem-sucedido.
   * Os previews não têm rotas customizadas e enviam `X-Robots-Tag: noindex, nofollow, noarchive`. O deploy base também fica desativado (`workers_dev = false`).
   * `/sitemap.xml` usa um Durable Object SQLite isolado por ambiente como estado global do último XML dinâmico válido. A Cache API local por PoP não é fonte do LKG. As respostas usam `Cache-Control: no-store`; erro de Durable Object/storage ou fila cheia (16 aguardando além da ativa) retorna `503` com `Retry-After: 5`. O XML estático só entra quando storage confirma que não há LKG com até 24 horas.

---

## 🔍 1. Audit and Diagnosis (Always Run First)

Before making any changes to DNS, Workers, or SSL, audit the current state:

```bash
npm run cloudflare:status
```

*Requires `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in `.env.local`.*

### Resolving Route & Domain Discrepancies
If the audit reports route or custom domain mismatches, execute the automated repair:

```bash
npm run cloudflare:fix
```

### Edge Logic & Worker Unit Testing (Offline / Fast)
Before deploying, validate reverse proxy routing, CORS preflights, and Firebase Storage fallback logic:

```bash
CI=true ./node_modules/.bin/vitest run tests/unit/cloudflare-workers.test.ts
```

---

## 🚀 2. Deployment Procedures

Always deploy to **Dev** first and verify before deploying to **Production**.

For the storefront Worker, use `.github/workflows/deploy-storefront-worker-previews.yml`: a push to `develop` publishes the Dev preview; manual Beta promotion requires the exact same SHA to have a successful Dev preview run first. Do not deploy the base Wrangler config without an explicit environment.

Production storefront release deploys `cloudflare/frontend-worker/wrangler.toml -e production`, probes `/sitemap.xml` with `scripts/verify-storefront-sitemap-worker.mjs` for `X-Sitemap-Worker-Version: durable-object-v1` and `Cache-Control: no-store`, then purges the exact production sitemap URLs with `scripts/purge-storefront-sitemap.mjs production`. The purge must run only after the probe proves the new Worker is active; either probe or purge failure keeps the release failed. Dev/Beta workers.dev previews run the same sitemap probe after deploy.

### Development Deploy:
```bash
# Deploy both CDN and API Workers to Dev:
npm run cloudflare:deploy:dev

# Or deploy individually:
npm run cloudflare:deploy:api:dev
npm run cloudflare:deploy:cdn:dev
```

### Production Deploy (High Caution):
```bash
# Deploy both CDN and API Workers to Production:
npm run cloudflare:deploy:prod

# Or deploy individually:
npm run cloudflare:deploy:api:prod
npm run cloudflare:deploy:cdn:prod
```

---

## ⚠️ Critical Invariants (Never Break These)

1. **Never run raw `wrangler deploy` without `-c` and `-e`**:
   Always use the `package.json` scripts. Running bare `wrangler deploy` inside subfolders risks deploying dev configs into production.
2. **Rate Limiting Namespace IDs**:
   The rate limiters in `api-worker/wrangler.toml` rely on specific Cloudflare KV/Rate-Limit namespaces (`6634920187` for prod, `6634920188` for dev). Do not alter these IDs without auditing Cloudflare first.
3. **Cache Invalidation**:
   When changing static assets in Firebase Storage, remember that production CDN has a 1-year cache TTL (`31536000`). Use cache busting or purge via Cloudflare API if immediate freshness is required.
4. **Mandatory Dev ↔ Beta Parity**:
   Any route, CORS, edge secret header, payload cap, or rate-limit change applied in `cloudflare/api-worker/` (Dev) **must be verified and applied together in `cloudflare/api-beta-worker/` (Beta)** if not already present there (and vice-versa), keeping Worker domains, bindings, and deploy workflows isolated.
