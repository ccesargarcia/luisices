#!/usr/bin/env node
/**
 * scripts/cloudflare-zone.mjs
 *
 * Pipeline declarativo da zona Cloudflare `luisices.com.br`.
 * O estado desejado vive em cloudflare/zone/zone.config.mjs (fonte da
 * verdade); este script compara (plan) e converge (apply) o estado vivo.
 *
 * Uso:
 *   node scripts/cloudflare-zone.mjs plan  [--fixture <arquivo.json>]
 *   node scripts/cloudflare-zone.mjs apply [--fixture <arquivo.json>]
 *
 * - Sem dependências externas (só Node builtins). O token é lido SOMENTE
 *   da variável de ambiente CLOUDFLARE_API_TOKEN (sem dotenv).
 * - Com --fixture, o "estado vivo" vem do JSON da fixture (mesmo formato
 *   da API) e as escritas são gravadas num log (memória + arquivo
 *   `<fixture>.writes.json`) em vez de chamadas reais à API.
 * - `plan` é só relatório: exit 0 se conseguiu ler tudo; exit != 0 se
 *   alguma leitura falhar (fail closed).
 * - `apply` falha fechado (exit != 0, zero escritas) se houver regra
 *   UNMANAGED, regra DUPLICATE (mesmo ref gerenciado mais de uma vez no
 *   vivo), ruleset gerenciado MISSING ou valor de setting inválido
 *   na config. Caso contrário aplica o mínimo (PATCH/POST/PUT pontuais),
 *   relê o estado e só declara sucesso com o plano pós-apply zerado.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zoneConfig } from '../cloudflare/zone/zone.config.mjs';

const API_BASE = 'https://api.cloudflare.com/client/v4';

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

export class CloudflareApiError extends Error {
  constructor(method, path, status, detail) {
    let message = `Cloudflare API ${method} ${path} falhou (HTTP ${status})${detail ? `: ${detail}` : ''}`;
    if (status === 403 || status === 401) {
      message += ' — verifique as permissões do token CLOUDFLARE_API_TOKEN (permissão insuficiente ou token inválido para este recurso).';
    }
    super(message);
    this.name = 'CloudflareApiError';
    this.status = status;
    this.endpoint = path;
  }
}

// ---------------------------------------------------------------------------
// Transportes (injetáveis, para testes)
// Transporte = { request(method, path, body?) -> Promise<result> }
// ---------------------------------------------------------------------------

export function createHttpTransport(token, fetchImpl = fetch) {
  return {
    async request(method, path, body) {
      const response = await fetchImpl(`${API_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        const detail = payload.errors?.map((e) => e.message).filter(Boolean).join('; ')
          || response.statusText;
        throw new CloudflareApiError(method, path, response.status, detail);
      }
      return payload.result;
    },
  };
}

/**
 * Transporte de fixture: mantém o estado em memória (clone da fixture),
 * responde aos GETs a partir dele e aplica as escritas nele, gravando
 * cada escrita em `writes`. `failOn(method, path, body)` pode retornar
 * `{ status, message }` para injetar uma falha de API.
 */
export function createFixtureTransport(fixture, { failOn } = {}) {
  const state = structuredClone(fixture);
  const writes = [];
  let counter = 0;

  function insertRule(rules, rule, position) {
    if (position?.before) {
      const idx = rules.findIndex((r) => r.ref === position.before || r.id === position.before);
      if (idx >= 0) { rules.splice(idx, 0, rule); return; }
    }
    if (position?.after) {
      const idx = rules.findIndex((r) => r.ref === position.after || r.id === position.after);
      if (idx >= 0) { rules.splice(idx + 1, 0, rule); return; }
    }
    rules.push(rule);
  }

  async function request(method, path, body) {
    if (method !== 'GET') {
      writes.push({ method, path, body: body === undefined ? undefined : structuredClone(body) });
    }
    if (failOn) {
      const failure = failOn(method, path, body);
      if (failure) {
        throw new CloudflareApiError(method, path, failure.status ?? 500, failure.message ?? 'erro injetado pela fixture');
      }
    }

    let m;
    if ((m = path.match(/^\/zones\?/))) {
      if (method !== 'GET') throw new CloudflareApiError(method, path, 405, 'método não suportado na fixture');
      return [structuredClone(state.zone)];
    }
    // Bot Management NÃO é um setting: na API real ele vive em
    // /zones/{id}/bot_management (GET/PUT). O caminho antigo
    // /settings/bot_management não existe — 404 como na API real,
    // para qualquer método (não cair no PATCH genérico de settings).
    if ((m = path.match(/^\/zones\/[^/]+\/settings\/bot_management$/))) {
      throw new CloudflareApiError(method, path, 404, 'endpoint não suportado pelo transporte de fixture: bot management não fica em /settings (use /zones/{id}/bot_management)');
    }
    if ((m = path.match(/^\/zones\/[^/]+\/bot_management$/))) {
      if (method === 'GET') return structuredClone(state.bot_management);
      if (method === 'PUT') { Object.assign(state.bot_management, structuredClone(body)); return structuredClone(state.bot_management); }
    }
    if ((m = path.match(/^\/zones\/[^/]+\/settings\/([^/]+)$/))) {
      const id = m[1];
      if (method === 'PATCH') {
        let entry = state.settings.find((s) => s.id === id);
        if (!entry) { entry = { id, value: undefined }; state.settings.push(entry); }
        entry.value = body.value;
        return structuredClone(entry);
      }
    }
    if ((m = path.match(/^\/zones\/[^/]+\/settings(?:\?.*)?$/))) {
      if (method === 'GET') return structuredClone(state.settings);
    }
    if ((m = path.match(/^\/zones\/[^/]+\/rulesets\/([^/]+)\/rules\/([^/]+)$/))) {
      const [, rsid, ruleId] = m;
      const rs = state.rulesets.find((r) => r.id === rsid);
      if (!rs) throw new CloudflareApiError(method, path, 404, 'ruleset não encontrado na fixture');
      if (method === 'PATCH') {
        const rule = rs.rules.find((r) => r.id === ruleId);
        if (!rule) throw new CloudflareApiError(method, path, 404, 'regra não encontrada na fixture');
        const { position, ...fields } = body ?? {};
        Object.assign(rule, structuredClone(fields));
        if (position) {
          rs.rules.splice(rs.rules.indexOf(rule), 1);
          insertRule(rs.rules, rule, position);
        }
        return structuredClone(rule);
      }
    }
    if ((m = path.match(/^\/zones\/[^/]+\/rulesets\/([^/]+)\/rules$/))) {
      const [, rsid] = m;
      const rs = state.rulesets.find((r) => r.id === rsid);
      if (!rs) throw new CloudflareApiError(method, path, 404, 'ruleset não encontrado na fixture');
      if (method === 'POST') {
        const { position, ...fields } = body ?? {};
        const rule = { id: `fixture-rule-${++counter}`, ...structuredClone(fields) };
        insertRule(rs.rules, rule, position);
        return structuredClone(rule);
      }
    }
    if ((m = path.match(/^\/zones\/[^/]+\/rulesets\/([^/]+)$/))) {
      const [, rsid] = m;
      const rs = state.rulesets.find((r) => r.id === rsid);
      if (!rs) throw new CloudflareApiError(method, path, 404, 'ruleset não encontrado na fixture');
      if (method === 'GET') return structuredClone(rs);
    }
    if ((m = path.match(/^\/zones\/[^/]+\/rulesets(?:\?.*)?$/))) {
      if (method === 'GET') {
        // Como na API real, a listagem traz resumos sem as regras.
        return state.rulesets.map(({ rules, ...summary }) => structuredClone(summary));
      }
    }
    throw new CloudflareApiError(method, path, 404, `endpoint não suportado pelo transporte de fixture: ${path}`);
  }

  return { request, writes, state };
}

// ---------------------------------------------------------------------------
// Leitura do estado vivo
// ---------------------------------------------------------------------------

export async function readLiveState(transport, config = zoneConfig) {
  const zones = await transport.request('GET', `/zones?name=${encodeURIComponent(config.zoneName)}&per_page=50`);
  const zone = (zones ?? []).find((z) => z.name === config.zoneName);
  if (!zone) {
    throw new Error(`Zona ${config.zoneName} não encontrada — verifique as permissões do token CLOUDFLARE_API_TOKEN.`);
  }
  const zid = zone.id;

  const settingsArray = await transport.request('GET', `/zones/${zid}/settings?per_page=100`);
  const settings = {};
  for (const entry of settingsArray ?? []) settings[entry.id] = entry.value;

  const botManagement = await transport.request('GET', `/zones/${zid}/bot_management`);

  const summaries = await transport.request('GET', `/zones/${zid}/rulesets?per_page=100`);
  const rulesetsByPhase = {};
  for (const rsConfig of config.rulesets) {
    const summary = (summaries ?? []).find((s) => s.phase === rsConfig.phase && s.kind === 'zone');
    if (!summary) {
      rulesetsByPhase[rsConfig.phase] = null;
      continue;
    }
    rulesetsByPhase[rsConfig.phase] = await transport.request('GET', `/zones/${zid}/rulesets/${summary.id}`);
  }

  return { zoneId: zid, settings, botManagement: botManagement ?? {}, rulesetsByPhase };
}

// ---------------------------------------------------------------------------
// Normalização e comparação
// ---------------------------------------------------------------------------

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortDeep(value[k])]));
  }
  return value;
}

const stable = (value) => JSON.stringify(sortDeep(value ?? null));

export const normalizeExpression = (expression) => String(expression ?? '').replace(/\s+/g, ' ').trim();

function normalizeRatelimit(ratelimit) {
  if (!ratelimit) return null;
  const copy = { ...ratelimit };
  if (Array.isArray(copy.characteristics)) copy.characteristics = [...copy.characteristics].sort();
  return sortDeep(copy);
}

function comparableRuleFields(rule) {
  return {
    description: String(rule.description ?? '').trim(),
    expression: normalizeExpression(rule.expression),
    action: rule.action ?? null,
    action_parameters: rule.action_parameters ? sortDeep(rule.action_parameters) : null,
    ratelimit: normalizeRatelimit(rule.ratelimit),
    enabled: rule.enabled === undefined ? true : Boolean(rule.enabled),
  };
}

function diffRuleFields(desired, live) {
  const d = comparableRuleFields(desired);
  const l = comparableRuleFields(live);
  const diffs = [];
  for (const field of ['description', 'expression', 'action', 'enabled']) {
    if (d[field] !== l[field]) diffs.push(field);
  }
  if (stable(d.action_parameters) !== stable(l.action_parameters)) diffs.push('action_parameters');
  if (stable(d.ratelimit) !== stable(l.ratelimit)) diffs.push('ratelimit');
  return diffs;
}

// ---------------------------------------------------------------------------
// Plano
// ---------------------------------------------------------------------------

export function computePlan(config, live) {
  const lines = [];
  const counts = { ok: 0, add: 0, change: 0, unmanaged: 0, missing: 0, duplicate: 0 };
  const settingChanges = [];
  let botChange = false;
  const rulesetPlans = [];

  lines.push('SETTINGS');
  for (const [id, desired] of Object.entries(config.settings)) {
    const current = live.settings[id];
    if (stable(current) === stable(desired)) {
      lines.push(`= OK ${id} = ${JSON.stringify(desired)}`);
      counts.ok += 1;
    } else {
      lines.push(`~ CHANGE ${id}: ${JSON.stringify(current ?? null)} -> ${JSON.stringify(desired)}`);
      counts.change += 1;
      settingChanges.push({ id, value: desired });
    }
  }

  lines.push('BOT MANAGEMENT');
  const currentFightMode = live.botManagement?.fight_mode;
  if (currentFightMode === config.botManagement.fight_mode) {
    lines.push(`= OK fight_mode = ${JSON.stringify(config.botManagement.fight_mode)}`);
    counts.ok += 1;
  } else {
    lines.push(`~ CHANGE fight_mode: ${JSON.stringify(currentFightMode ?? null)} -> ${JSON.stringify(config.botManagement.fight_mode)}`);
    counts.change += 1;
    botChange = true;
  }

  for (const rsConfig of config.rulesets) {
    lines.push(`RULESET ${rsConfig.phase}`);
    const liveRuleset = live.rulesetsByPhase[rsConfig.phase];
    const rp = { phase: rsConfig.phase, rulesetId: liveRuleset?.id ?? null, adds: [], updates: [], positionIssues: false };
    rulesetPlans.push(rp);

    if (!liveRuleset) {
      lines.push(`! MISSING RULESET ${rsConfig.phase}`);
      counts.missing += 1;
      continue;
    }

    const liveRules = liveRuleset.rules ?? [];
    const desiredRefs = new Set(rsConfig.rules.map((r) => r.ref));
    for (const liveRule of liveRules) {
      if (!desiredRefs.has(liveRule.ref)) {
        lines.push(`! UNMANAGED ${liveRule.ref ?? liveRule.id}`);
        counts.unmanaged += 1;
      }
    }

    // Regra duplicada com ref gerenciado: agrupar o vivo por ref. Uma 2ª
    // cópia com ref gerenciado NÃO é UNMANAGED (o ref está na config),
    // mas torna o estado ambíguo (qual cópia vale?) — é divergência
    // bloqueante dedicada, nunca ignorada pelo casamento find(ref).
    const liveByRef = new Map();
    for (const liveRule of liveRules) {
      if (!liveRule.ref) continue;
      const group = liveByRef.get(liveRule.ref) ?? [];
      group.push(liveRule);
      liveByRef.set(liveRule.ref, group);
    }
    for (const [ref, group] of liveByRef) {
      if (desiredRefs.has(ref) && group.length > 1) {
        lines.push(`! DUPLICATE ${ref} (${group.length} ocorrências)`);
        counts.duplicate += 1;
      }
    }

    // Posição é comparada pela ordem relativa entre as regras gerenciadas
    // que já existem no vivo (uma regra ainda ausente não desloca ninguém).
    const existingDesired = rsConfig.rules.filter((r) => liveRules.some((l) => l.ref === r.ref));
    const liveManagedOrder = liveRules.filter((l) => desiredRefs.has(l.ref)).map((l) => l.ref);

    for (const [index, desired] of rsConfig.rules.entries()) {
      const liveRule = liveRules.find((l) => l.ref === desired.ref);
      if (!liveRule) {
        lines.push(`+ ADD ${desired.ref} (posição ${index + 1})`);
        counts.add += 1;
        rp.adds.push({ rule: desired, index });
        continue;
      }
      let ruleDiffs = 0;
      const fieldDiffs = diffRuleFields(desired, liveRule);
      for (const field of fieldDiffs) {
        lines.push(`~ CHANGE ${desired.ref} ${field}`);
        counts.change += 1;
        ruleDiffs += 1;
      }
      if (fieldDiffs.length) {
        rp.updates.push({ ref: desired.ref, liveId: liveRule.id, liveRef: liveRule.ref, fields: fieldDiffs });
      }
      const desiredRank = existingDesired.findIndex((r) => r.ref === desired.ref);
      const liveRank = liveManagedOrder.indexOf(desired.ref);
      if (desiredRank !== liveRank) {
        lines.push(`~ CHANGE ${desired.ref} position: ${liveRank + 1} -> ${desiredRank + 1} (entre as regras gerenciadas existentes)`);
        counts.change += 1;
        ruleDiffs += 1;
        rp.positionIssues = true;
      }
      if (ruleDiffs === 0) {
        lines.push(`= OK ${desired.ref}`);
        counts.ok += 1;
      }
    }
  }

  const totalDiffs = counts.add + counts.change + counts.unmanaged + counts.missing + counts.duplicate;
  return {
    lines,
    counts,
    settingChanges,
    botChange,
    rulesetPlans,
    totalDiffs,
    blocking: counts.unmanaged > 0 || counts.missing > 0 || counts.duplicate > 0,
  };
}

export const planSummaryLine = (plan) =>
  `RESUMO: OK=${plan.counts.ok} ADD=${plan.counts.add} CHANGE=${plan.counts.change} UNMANAGED=${plan.counts.unmanaged} MISSING=${plan.counts.missing} DUPLICATE=${plan.counts.duplicate ?? 0}`;

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

const ALLOWED_SETTING_VALUES = {
  security_level: ['essentially_off', 'low', 'medium', 'high', 'under_attack'],
  browser_check: ['on', 'off'],
  ssl: ['off', 'flexible', 'full', 'strict'],
  min_tls_version: ['1.0', '1.1', '1.2', '1.3'],
};

export function validateConfig(config) {
  for (const [id, allowed] of Object.entries(ALLOWED_SETTING_VALUES)) {
    if (id in config.settings && !allowed.includes(config.settings[id])) {
      throw new Error(`Config inválida: setting ${id} = ${JSON.stringify(config.settings[id])} fora dos valores esperados (${allowed.join(', ')}). Apply abortado, nenhuma escrita feita.`);
    }
  }
  if (typeof config.botManagement.fight_mode !== 'boolean') {
    throw new Error('Config inválida: botManagement.fight_mode deve ser booleano. Apply abortado, nenhuma escrita feita.');
  }
}

function ruleBody(rule) {
  const body = {
    ref: rule.ref,
    description: rule.description,
    expression: rule.expression,
    action: rule.action,
    enabled: rule.enabled,
  };
  if (rule.action_parameters) body.action_parameters = rule.action_parameters;
  if (rule.ratelimit) body.ratelimit = rule.ratelimit;
  return body;
}

// `position` referencia a regra viva pelo seu `id` quando disponível
// (precedente do repo: scripts/ensure-mcp-cache-bypass.mjs usa `.id`),
// caindo para o `ref` só quando a regra viva não tem `id`.
const positionTarget = (rule) => rule?.id ?? rule?.ref;

function computeAddPosition(rsConfig, index, currentRules) {
  for (let j = index + 1; j < rsConfig.rules.length; j += 1) {
    const target = currentRules.find((r) => r.ref === rsConfig.rules[j].ref);
    if (target) return { before: positionTarget(target) };
  }
  for (let j = index - 1; j >= 0; j -= 1) {
    const target = currentRules.find((r) => r.ref === rsConfig.rules[j].ref);
    if (target) return { after: positionTarget(target) };
  }
  return null;
}

async function fixPositions(transport, zid, rsid, rsConfig, out) {
  const current = await transport.request('GET', `/zones/${zid}/rulesets/${rsid}`);
  const currentRules = current.rules ?? [];
  const order = currentRules.map((r) => r.ref);
  const desiredOrder = rsConfig.rules.map((r) => r.ref).filter((ref) => order.includes(ref));
  for (let i = 0; i < desiredOrder.length; i += 1) {
    if (order[i] === desiredOrder[i]) continue;
    const ref = desiredOrder[i];
    const liveRule = currentRules.find((r) => r.ref === ref);
    const desired = rsConfig.rules.find((r) => r.ref === ref);
    // Alvo da posição pelo `id` da regra viva (regras criadas neste mesmo
    // apply já voltam com `id` na releitura); `ref` só como fallback.
    const targetRule = currentRules.find((r) => r.ref === (i === 0 ? order[0] : order[i - 1]));
    const position = i === 0
      ? { before: positionTarget(targetRule) ?? order[0] }
      : { after: positionTarget(targetRule) ?? order[i - 1] };
    await transport.request('PATCH', `/zones/${zid}/rulesets/${rsid}/rules/${liveRule.id}`, {
      ...ruleBody(desired),
      ref: liveRule.ref,
      position,
    });
    out(`PATCH posição de ${ref} em ${rsConfig.phase} (${JSON.stringify(position)})`);
    order.splice(order.indexOf(ref), 1);
    order.splice(i, 0, ref);
  }
}

async function applyPlan(transport, config, live, plan, out) {
  const zid = live.zoneId;

  for (const change of plan.settingChanges) {
    await transport.request('PATCH', `/zones/${zid}/settings/${change.id}`, { value: change.value });
    out(`PATCH setting ${change.id} -> ${JSON.stringify(change.value)}`);
  }

  if (plan.botChange) {
    await transport.request('PUT', `/zones/${zid}/bot_management`, {
      fight_mode: config.botManagement.fight_mode,
    });
    out(`PUT bot_management fight_mode -> ${JSON.stringify(config.botManagement.fight_mode)}`);
  }

  for (const rp of plan.rulesetPlans) {
    if (!rp.adds.length && !rp.updates.length && !rp.positionIssues) continue;
    const rsConfig = config.rulesets.find((r) => r.phase === rp.phase);
    const rsid = rp.rulesetId;

    for (const add of rp.adds) {
      const current = await transport.request('GET', `/zones/${zid}/rulesets/${rsid}`);
      const position = computeAddPosition(rsConfig, add.index, current.rules ?? []);
      const body = ruleBody(add.rule);
      if (position) body.position = position;
      await transport.request('POST', `/zones/${zid}/rulesets/${rsid}/rules`, body);
      out(`POST regra ${add.rule.ref} em ${rp.phase}${position ? ` (position ${JSON.stringify(position)})` : ''}`);
    }

    for (const update of rp.updates) {
      const desired = rsConfig.rules.find((r) => r.ref === update.ref);
      await transport.request('PATCH', `/zones/${zid}/rulesets/${rsid}/rules/${update.liveId}`, {
        ...ruleBody(desired),
        ref: update.liveRef,
      });
      out(`PATCH regra ${update.ref} em ${rp.phase} (${update.fields.join(', ')})`);
    }

    if (rp.positionIssues || rp.adds.length) {
      await fixPositions(transport, zid, rsid, rsConfig, out);
    }
  }
}

// ---------------------------------------------------------------------------
// run(): orquestra plan/apply sobre um transporte injetado
// ---------------------------------------------------------------------------

export async function run({ mode, config = zoneConfig, transport, out = (line) => console.log(line) }) {
  if (!transport) throw new Error('Transporte não configurado (fixture ou API).');
  if (!['plan', 'apply'].includes(mode)) throw new Error(`Modo inválido: ${mode}. Use plan ou apply.`);

  const writes = [];
  const countingTransport = {
    request: async (method, path, body) => {
      if (method !== 'GET') writes.push({ method, path, body });
      return transport.request(method, path, body);
    },
  };

  const live = await readLiveState(countingTransport, config);
  const plan = computePlan(config, live);
  out(`PLANO — zona ${config.zoneName} (modo ${mode})`);
  for (const line of plan.lines) out(line);
  out(planSummaryLine(plan));

  if (mode === 'plan') return { code: 0, plan, writes };

  // apply: fail closed antes de qualquer escrita.
  validateConfig(config);
  if (plan.blocking) {
    throw new Error(
      `Apply abortado (fail closed): ${plan.counts.unmanaged} regra(s) UNMANAGED, ${plan.counts.duplicate ?? 0} ref(s) DUPLICATE e ${plan.counts.missing} ruleset(s) MISSING. Nenhuma escrita foi feita.`,
    );
  }

  await applyPlan(countingTransport, config, live, plan, out);

  const liveAfter = await readLiveState(countingTransport, config);
  const planAfter = computePlan(config, liveAfter);
  if (planAfter.totalDiffs === 0) {
    out('APPLY OK — plano pós-apply: 0 diferenças');
    return { code: 0, plan, planAfter, writes };
  }
  out('APPLY INCOMPLETO — resíduo do plano pós-apply:');
  for (const line of planAfter.lines) out(line);
  out(planSummaryLine(planAfter));
  return { code: 1, plan, planAfter, writes };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main(argv) {
  const [mode, ...rest] = argv;
  if (!['plan', 'apply'].includes(mode)) {
    console.error('Uso: node scripts/cloudflare-zone.mjs plan|apply [--fixture <arquivo.json>]');
    return 1;
  }

  let fixturePath = null;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--fixture') fixturePath = rest[i + 1] ?? null;
  }

  let transport;
  if (fixturePath) {
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
    transport = createFixtureTransport(fixture);
  } else {
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (!token) {
      console.error('Erro: CLOUDFLARE_API_TOKEN não configurado e nenhuma --fixture informada. Defina o token no ambiente ou use --fixture <arquivo.json>.');
      return 1;
    }
    transport = createHttpTransport(token);
  }

  const result = await run({ mode, transport });

  if (fixturePath) {
    const logPath = `${fixturePath}.writes.json`;
    writeFileSync(logPath, `${JSON.stringify(result.writes, null, 2)}\n`);
    console.log(`ESCRITAS (fixture): ${result.writes.length} — log gravado em ${logPath}`);
  }
  return result.code;
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntrypoint) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      console.error(`Erro: ${error.message}`);
      process.exitCode = 1;
    });
}
