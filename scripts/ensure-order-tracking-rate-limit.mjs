#!/usr/bin/env node
/**
 * Creates or updates the Cloudflare zone WAF rate limit for public tracking and catalog callables.
 * The current zone plan allows one rule in the http_ratelimit phase, so the public endpoints
 * share a limit. Checkout has a stricter IP-based limit in the backend.
 */
import dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });
dotenv.config();

const apiToken = process.env.CLOUDFLARE_API_TOKEN;
const baseUrl = 'https://api.cloudflare.com/client/v4';
// Ref desejada alinhada com cloudflare/zone/zone.config.mjs (pipeline da
// zona): é a ref viva gerenciada. Criar com outra ref nasceria UNMANAGED
// para o pipeline e bloquearia todo apply futuro.
const desiredRules = [{
  ref: 'luisices_public_tracking_rate_limit',
  description: 'Luisices: limite de requisições públicas de acompanhamento e loja (30 por 10 segundos)',
  expression: 'http.request.uri.path in {"/getPublicOrderTracking" "/getPublicCatalogProducts" "/submitPublicCatalogOrder"}',
  action: 'block',
  ratelimit: {
    characteristics: ['cf.colo.id', 'ip.src'],
    // The Cloudflare zone plan only supports a 10 second period for this phase.
    period: 10,
    requests_per_period: 30,
    mitigation_timeout: 10,
  },
  enabled: true,
}];

if (!apiToken) {
  console.error('CLOUDFLARE_API_TOKEN não está configurado.');
  process.exit(1);
}

async function request(endpoint, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    const detail = data.errors?.map((error) => error.message).filter(Boolean).join('; ')
      || `HTTP ${response.status}: ${response.statusText}`;
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return data.result;
}

async function getZone() {
  const zones = await request('/zones?name=luisices.com.br');
  const zone = zones.find((item) => item.name === 'luisices.com.br');
  if (!zone) throw new Error('Zona luisices.com.br não encontrada ou sem permissão de leitura.');
  return zone;
}

async function ensureZoneRules(zone) {
  let entrypoint;
  try {
    entrypoint = await request(`/zones/${zone.id}/rulesets/phases/http_ratelimit/entrypoint`);
  } catch (error) {
    if (error.status !== 404) throw error;
  }

  if (!entrypoint) {
    await request(`/zones/${zone.id}/rulesets`, {
      method: 'POST',
      body: {
        name: 'Luisices public order tracking rate limits',
        description: 'Rate limiting de consultas públicas do Luisices',
        kind: 'zone',
        phase: 'http_ratelimit',
        rules: desiredRules,
      },
    });
    console.log('Regras WAF para acompanhamento e loja pública criadas no ruleset de zona.');
    return;
  }

  for (const desiredRule of desiredRules) {
    const legacyRefs = [
      // Todas as refs antigas já usadas para esta regra: o ensure continua
      // encontrando e preservando (via PATCH com ref: current.ref) uma
      // regra já existente com qualquer uma delas.
      'luisices_public_endpoints_rate_limit',
      'luisices_public_tracking_rate_limit',
      'luisices_public_catalog_read_rate_limit',
      'luisices_public_catalog_checkout_rate_limit',
    ];
    const current = entrypoint.rules.find((rule) => rule.ref === desiredRule.ref
      || legacyRefs.includes(rule.ref)
      || rule.expression === desiredRule.expression);
    if (!current) {
      await request(`/zones/${zone.id}/rulesets/${entrypoint.id}/rules`, {
        method: 'POST',
        body: desiredRule,
      });
      console.log(`Regra WAF adicionada: ${desiredRule.ref}`);
      continue;
    }

    const sameConfig = current.enabled === true
      && current.action === desiredRule.action
      && current.description === desiredRule.description
      && current.expression === desiredRule.expression
      && current.ratelimit?.period === desiredRule.ratelimit.period
      && current.ratelimit?.requests_per_period === desiredRule.ratelimit.requests_per_period
      && current.ratelimit?.mitigation_timeout === desiredRule.ratelimit.mitigation_timeout
      && current.ratelimit?.characteristics?.includes('ip.src')
      && current.ratelimit?.characteristics?.includes('cf.colo.id');
    if (sameConfig) {
      console.log(`Regra WAF ativa e atualizada: ${current.id}`);
      continue;
    }

    await request(`/zones/${zone.id}/rulesets/${entrypoint.id}/rules/${current.id}`, {
      method: 'PATCH',
      // Cloudflare treats `ref` as the rule's stable identifier after creation.
      body: { ...desiredRule, ref: current.ref },
    });
    console.log(`Regra WAF ajustada: ${desiredRule.ref}`);
  }
}

try {
  const zone = await getZone();
  await ensureZoneRules(zone);
} catch (error) {
  console.error(`Não foi possível configurar o rate limit WAF: ${error.message}`);
  process.exitCode = 1;
}
