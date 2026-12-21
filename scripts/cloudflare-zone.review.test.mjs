/**
 * scripts/cloudflare-zone.review.test.mjs — REVISÃO INDEPENDENTE (não faz parte
 * da suíte do implementador). Testes adversariais escritos para tentar refutar
 * scripts/cloudflare-zone.mjs. Rodar: node --test scripts/cloudflare-zone.review.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoneConfig } from '../cloudflare/zone/zone.config.mjs';
import {
  computePlan,
  createFixtureTransport,
  createHttpTransport,
  readLiveState,
  run,
} from './cloudflare-zone.mjs';

const ANTI_PROBE_REF = 'fe6fb544af8e41b4a96c9c742f20ddf9';
const BIC_REF = 'luisices_bic_skip_mcp_oauth';

function baseFixture() {
  let n = 0;
  return {
    zone: { id: 'zone-1', name: zoneConfig.zoneName },
    settings: Object.entries(zoneConfig.settings).map(([id, value]) => ({ id, value })),
    bot_management: { fight_mode: zoneConfig.botManagement.fight_mode },
    rulesets: zoneConfig.rulesets.map((rs) => ({
      id: `rs-${rs.phase}`,
      name: rs.rulesetName ?? `Luisices ${rs.phase}`,
      kind: 'zone',
      phase: rs.phase,
      rules: rs.rules.map((rule) => ({ id: `rule-${++n}`, ...structuredClone(rule) })),
    })),
  };
}
const rsOf = (fx, phase) => fx.rulesets.find((rs) => rs.phase === phase);
const silent = () => { const lines = []; return { lines, out: (l) => lines.push(l) }; };

// Stub mínimo de transporte para readLiveState com lista de zonas customizada.
function zoneStubTransport(zones) {
  const seen = [];
  return {
    seen,
    async request(method, path) {
      seen.push(path);
      if (path.startsWith('/zones?')) return zones;
      if (path.includes('/settings/bot_management')) return { fight_mode: false };
      if (/\/settings(\?|$)/.test(path)) return Object.entries(zoneConfig.settings).map(([id, value]) => ({ id, value }));
      if (/\/rulesets(\?|$)/.test(path)) return [];
      throw new Error(`stub: ${path}`);
    },
  };
}

test('R1a zona vazia → readLiveState falha fechado (sem fallback zones[0])', async () => {
  await assert.rejects(readLiveState(zoneStubTransport([]), zoneConfig), /não encontrada/);
});
test('R1b só zona com nome errado → falha fechado', async () => {
  await assert.rejects(readLiveState(zoneStubTransport([{ id: 'x', name: 'outra.com.br' }]), zoneConfig), /não encontrada/);
});
test('R1c múltiplas zonas → escolhe a de nome exato, não a primeira', async () => {
  const t = zoneStubTransport([{ id: 'errada', name: 'dev.luisices.com.br' }, { id: 'certa', name: 'luisices.com.br' }]);
  const live = await readLiveState(t, zoneConfig);
  assert.equal(live.zoneId, 'certa');
  assert.ok(t.seen.some((p) => p.includes('/zones/certa/settings')));
});

test('R2 ruleset da fase existe mas kind=managed → MISSING e apply zero escritas', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_ratelimit').kind = 'managed';
  const transport = createFixtureTransport(fx);
  const live = await readLiveState(transport, zoneConfig);
  const plan = computePlan(zoneConfig, live);
  assert.equal(plan.counts.missing, 1, plan.lines.join('\n'));
  await assert.rejects(run({ mode: 'apply', transport: createFixtureTransport(fx), out: silent().out }), /Apply abortado/);
});

test('R3 [ESPERADO FALHAR se defeito] regra duplicada com mesmo ref no vivo deve ser detectada pelo plano', async () => {
  const fx = baseFixture();
  const fw = rsOf(fx, 'http_request_firewall_custom');
  const bic = fw.rules.find((r) => r.ref === BIC_REF);
  fw.rules.push({ ...structuredClone(bic), id: 'rule-duplicada' });
  const transport = createFixtureTransport(fx);
  const live = await readLiveState(transport, zoneConfig);
  const plan = computePlan(zoneConfig, live);
  assert.ok(plan.totalDiffs > 0, `plano ignorou regra duplicada: ${plan.lines.join('\n')}`);
});

test('R4 firewall_custom vazio → apply cria BIC e anti-probe na ordem desejada', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_request_firewall_custom').rules = [];
  const transport = createFixtureTransport(fx);
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0, JSON.stringify(result.writes));
  const order = rsOf(transport.state, 'http_request_firewall_custom').rules.map((r) => r.ref);
  assert.deepEqual(order, [BIC_REF, ANTI_PROBE_REF]);
});

test('R5 falha no meio (settings PATCH ok, 1º POST falha) → rerun converge sem duplicar', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_request_firewall_custom').rules = rsOf(fx, 'http_request_firewall_custom').rules.filter((r) => r.ref !== BIC_REF);
  fx.settings.find((s) => s.id === 'security_level').value = 'high';
  let postAttempts = 0;
  const transport = createFixtureTransport(fx, {
    failOn: (method, path) => {
      if (method === 'POST' && path.endsWith('/rules')) { postAttempts += 1; if (postAttempts === 1) return { status: 500, message: 'falha transitória' }; }
      return null;
    },
  });
  await assert.rejects(run({ mode: 'apply', transport, out: silent().out }), /falha transitória/);
  // Estado parcial: setting já corrigido, BIC ainda ausente.
  assert.equal(transport.state.settings.find((s) => s.id === 'security_level').value, 'medium');
  const second = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(second.code, 0);
  const bics = rsOf(transport.state, 'http_request_firewall_custom').rules.filter((r) => r.ref === BIC_REF);
  assert.equal(bics.length, 1, 'BIC duplicado após rerun');
});

test('R6 erro na releitura pós-apply → run rejeita (não vira falso sucesso)', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_request_firewall_custom').rules = rsOf(fx, 'http_request_firewall_custom').rules.filter((r) => r.ref !== BIC_REF);
  const inner = createFixtureTransport(fx);
  let wrote = false;
  const transport = {
    writes: inner.writes,
    state: inner.state,
    async request(method, path, body) {
      if (method !== 'GET') wrote = true;
      if (wrote && method === 'GET' && /\/rulesets(\?|$)/.test(path)) throw new Error('releitura caiu');
      return inner.request(method, path, body);
    },
  };
  await assert.rejects(run({ mode: 'apply', transport, out: silent().out }), /releitura caiu/);
});

test('R7 ordem das regras de cache invertida → plano acusa e apply converge na ordem', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_request_cache_settings').rules.reverse();
  const transport = createFixtureTransport(fx);
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0);
  assert.ok(result.plan.counts.change > 0, result.plan.lines.join('\n'));
  const order = rsOf(transport.state, 'http_request_cache_settings').rules.map((r) => r.ref);
  assert.deepEqual(order, zoneConfig.rulesets.find((r) => r.phase === 'http_request_cache_settings').rules.map((r) => r.ref));
});

test('R8 HTTP 200 com success=false → createHttpTransport lança erro', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, statusText: 'OK', json: async () => ({ success: false, errors: [{ message: 'bad token scope' }], result: null }) });
  const t = createHttpTransport('token-teste', fakeFetch);
  await assert.rejects(t.request('GET', '/zones'), /bad token scope/);
});

test('R9 dois applies concorrentes no mesmo estado → duplicata ao final é ACUSADA e nenhum apply declara sucesso', async () => {
  // Adaptação (correção B1): sem lock distribuído, dois applies concorrentes
  // ainda podem CRIAR a duplicata — o que o pipeline garante agora é que ela
  // nunca passa despercebida: a verificação pós-apply a reporta como
  // DUPLICATE e nenhum apply sai com sucesso (code 0) com a duplicata
  // presente ao final. (No GitHub, o grupo de concorrência do job apply
  // serializa as execuções; isto testa a detecção, não a prevenção.)
  const fx = baseFixture();
  rsOf(fx, 'http_request_firewall_custom').rules = rsOf(fx, 'http_request_firewall_custom').rules.filter((r) => r.ref !== BIC_REF);
  const transport = createFixtureTransport(fx);
  const [a, b] = await Promise.allSettled([
    run({ mode: 'apply', transport, out: silent().out }),
    run({ mode: 'apply', transport, out: silent().out }),
  ]);
  const bics = rsOf(transport.state, 'http_request_firewall_custom').rules.filter((r) => r.ref === BIC_REF);
  assert.ok(bics.length > 1, `esperava duplicata criada pela corrida, BICs=${bics.length}`);
  const settled = [a, b];
  const successes = settled.filter((r) => r.status === 'fulfilled' && r.value.code === 0);
  assert.equal(successes.length, 0, `nenhum apply pode declarar sucesso com duplicata presente ao final; a=${a.status}/${a.value?.code} b=${b.status}/${b.value?.code}`);
  const accusers = settled.filter((r) => r.status === 'rejected'
    || (r.value.planAfter?.counts.duplicate ?? 0) > 0
    || r.value.code !== 0);
  assert.ok(accusers.length >= 1, 'ao menos um pós-apply deve acusar a duplicata');
});

test('R10 só anti-probe ausente (BIC presente) → apply adiciona anti-probe depois do BIC', async () => {
  const fx = baseFixture();
  const fw = rsOf(fx, 'http_request_firewall_custom');
  fw.rules = fw.rules.filter((r) => r.ref !== ANTI_PROBE_REF);
  const transport = createFixtureTransport(fx);
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0);
  assert.deepEqual(rsOf(transport.state, 'http_request_firewall_custom').rules.map((r) => r.ref), [BIC_REF, ANTI_PROBE_REF]);
});

test('R11 regra com description igual mas ref diferente → UNMANAGED, apply bloqueia (match é por ref, não description)', async () => {
  const fx = baseFixture();
  const fw = rsOf(fx, 'http_request_firewall_custom');
  fw.rules.find((r) => r.ref === BIC_REF).ref = 'outro_ref_qualquer';
  const transport = createFixtureTransport(fx);
  await assert.rejects(run({ mode: 'apply', transport, out: silent().out }), /Apply abortado/);
  assert.equal(transport.writes.length, 0);
});

test('R12 config com valor de setting inválido → apply aborta antes de qualquer escrita', async () => {
  const badConfig = structuredClone(zoneConfig);
  badConfig.settings.security_level = 'bogus';
  const fx = baseFixture();
  fx.settings.find((s) => s.id === 'security_level').value = 'high';
  const transport = createFixtureTransport(fx);
  await assert.rejects(run({ mode: 'apply', config: badConfig, transport, out: silent().out }), /Config inválida/);
  assert.equal(transport.writes.length, 0);
});

test('R13 UNMANAGED em outro ruleset (cache) bloqueia até o ADD do BIC (bloqueio é global, zero escritas)', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_request_firewall_custom').rules = rsOf(fx, 'http_request_firewall_custom').rules.filter((r) => r.ref !== BIC_REF);
  rsOf(fx, 'http_request_cache_settings').rules.push({ id: 'rule-x', ref: 'desconhecida', description: 'manual', expression: 'true', action: 'set_cache_settings', enabled: true });
  const transport = createFixtureTransport(fx);
  await assert.rejects(run({ mode: 'apply', transport, out: silent().out }), /Apply abortado/);
  assert.equal(transport.writes.length, 0);
});

test('R14 ensure-order-tracking usa ref DIFERENTE da config para a mesma regra (divergência legado × pipeline)', async () => {
  const { readFileSync } = await import('node:fs');
  const ensure = readFileSync(new URL('./ensure-order-tracking-rate-limit.mjs', import.meta.url), 'utf8');
  const cfgRef = zoneConfig.rulesets.find((r) => r.phase === 'http_ratelimit').rules[0].ref;
  const m = ensure.match(/desiredRules = \[\{\s*\n\s*ref: '([^']+)'/);
  assert.ok(m, 'ref do ensure não localizado');
  assert.equal(m[1], cfgRef, `ensure criaria ref '${m[1]}' mas a config gerencia '${cfgRef}' — se a regra estiver ausente, o ensure cria uma regra que o pipeline vê como UNMANAGED`);
});

test('R15 TOCTOU durante o apply: regra UNMANAGED inserida após o plano inicial → pós-apply acusa (code 1), mas a escrita já ocorreu', async () => {
  const fx = baseFixture();
  rsOf(fx, 'http_request_firewall_custom').rules = rsOf(fx, 'http_request_firewall_custom').rules.filter((r) => r.ref !== BIC_REF);
  const inner = createFixtureTransport(fx);
  let injected = false;
  const transport = {
    writes: inner.writes,
    state: inner.state,
    async request(method, path, body) {
      const result = await inner.request(method, path, body);
      if (!injected && method !== 'GET') {
        injected = true;
        rsOf(inner.state, 'http_request_cache_settings').rules.push({ id: 'rule-toctou', ref: 'injetada_no_meio', description: 'manual', expression: 'true', action: 'set_cache_settings', enabled: true });
      }
      return result;
    },
  };
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 1, 'pós-apply deveria acusar a regra injetada');
  assert.ok(result.writes.length > 0, 'a escrita do BIC já tinha ocorrido quando a injeção foi detectada (janela TOCTOU residual)');
});
