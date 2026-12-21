/**
 * scripts/cloudflare-zone.test.mjs
 *
 * Testes do pipeline da zona Cloudflare (scripts/cloudflare-zone.mjs)
 * usando transporte de fixture — nenhuma chamada à API viva.
 * A fixture base é construída a partir da própria config desejada
 * (cloudflare/zone/zone.config.mjs), que reproduz o estado vivo
 * auditado em 2026-12-21 (settings + bot management + 4 rulesets).
 *
 * Rodar: node --test scripts/cloudflare-zone.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoneConfig } from '../cloudflare/zone/zone.config.mjs';
import {
  computePlan,
  createFixtureTransport,
  readLiveState,
  run,
} from './cloudflare-zone.mjs';

const ANTI_PROBE_REF = 'fe6fb544af8e41b4a96c9c742f20ddf9';
const BIC_REF = 'luisices_bic_skip_mcp_oauth';

function baseFixture() {
  let n = 0;
  return {
    zone: { id: 'f5ac91337b2a0b220e973d2a4910e816', name: zoneConfig.zoneName },
    settings: Object.entries(zoneConfig.settings).map(([id, value]) => ({ id, value })),
    bot_management: {
      fight_mode: zoneConfig.botManagement.fight_mode,
      ai_bots_protection: 'block',
      content_bots_protection: 'enabled',
    },
    rulesets: zoneConfig.rulesets.map((rs) => ({
      id: `rs-${rs.phase}`,
      name: rs.rulesetName ?? `Luisices ${rs.phase}`,
      kind: 'zone',
      phase: rs.phase,
      rules: rs.rules.map((rule) => ({ id: `rule-${++n}`, ...structuredClone(rule) })),
    })),
  };
}

function rulesetOf(fixture, phase) {
  return fixture.rulesets.find((rs) => rs.phase === phase);
}

function silent() {
  const lines = [];
  return { lines, out: (line) => lines.push(line) };
}

async function planOf(fixture, options) {
  const transport = createFixtureTransport(fixture, options);
  const live = await readLiveState(transport, zoneConfig);
  return { plan: computePlan(zoneConfig, live), transport };
}

test('(1) fixture igual ao vivo incluindo a regra do BIC → plano zero', async () => {
  const { plan } = await planOf(baseFixture());
  assert.equal(plan.totalDiffs, 0, plan.lines.join('\n'));
  assert.equal(plan.counts.add, 0);
  assert.equal(plan.counts.change, 0);
  assert.equal(plan.counts.unmanaged, 0);
  assert.equal(plan.counts.missing, 0);
});

test('(2) vivo sem a regra do BIC → plano com exatamente 1 ADD e 0 CHANGE; apply faz 1 POST com position before=<id da anti-probe> e pós-apply zero', async () => {
  const fixture = baseFixture();
  const fw = rulesetOf(fixture, 'http_request_firewall_custom');
  const antiProbeId = fw.rules.find((r) => r.ref === ANTI_PROBE_REF).id;
  fw.rules = fw.rules.filter((r) => r.ref !== BIC_REF);

  const { plan } = await planOf(fixture);
  assert.equal(plan.counts.add, 1, plan.lines.join('\n'));
  assert.equal(plan.counts.change, 0, plan.lines.join('\n'));
  assert.ok(plan.lines.some((l) => l.startsWith(`+ ADD ${BIC_REF}`)));

  const transport = createFixtureTransport(fixture);
  const { out } = silent();
  const result = await run({ mode: 'apply', transport, out });
  assert.equal(result.code, 0);
  const posts = result.writes.filter((w) => w.method === 'POST');
  assert.equal(posts.length, 1, JSON.stringify(result.writes, null, 2));
  assert.ok(posts[0].path.endsWith('/rules'));
  assert.equal(posts[0].body.ref, BIC_REF);
  assert.deepEqual(posts[0].body.position, { before: antiProbeId });
  assert.equal(result.planAfter.totalDiffs, 0);
});

test('(3) apply duas vezes → segunda vez zero escritas (idempotência)', async () => {
  const fixture = baseFixture();
  const fw = rulesetOf(fixture, 'http_request_firewall_custom');
  fw.rules = fw.rules.filter((r) => r.ref !== BIC_REF);

  const transport = createFixtureTransport(fixture);
  const first = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(first.code, 0);
  assert.ok(first.writes.length > 0);

  const second = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(second.code, 0);
  assert.equal(second.writes.length, 0, JSON.stringify(second.writes, null, 2));
  assert.equal(second.plan.totalDiffs, 0);
});

test('(4) regra extra não gerenciada no firewall_custom → plano marca UNMANAGED e apply aborta com zero escritas', async () => {
  const fixture = baseFixture();
  rulesetOf(fixture, 'http_request_firewall_custom').rules.push({
    id: 'rule-extra',
    ref: 'regra_desconhecida',
    description: 'Regra manual fora do pipeline',
    expression: 'http.host eq "exemplo.luisices.com.br"',
    action: 'block',
    enabled: true,
  });

  const { plan } = await planOf(fixture);
  assert.equal(plan.counts.unmanaged, 1);
  assert.ok(plan.lines.some((l) => l === '! UNMANAGED regra_desconhecida'));

  const transport = createFixtureTransport(fixture);
  await assert.rejects(
    run({ mode: 'apply', transport, out: silent().out }),
    /Apply abortado/,
  );
  assert.equal(transport.writes.length, 0);
});

test('(5) security_level divergente no vivo → plano CHANGE e apply PATCH só nesse setting', async () => {
  const fixture = baseFixture();
  fixture.settings.find((s) => s.id === 'security_level').value = 'high';

  const { plan } = await planOf(fixture);
  assert.equal(plan.counts.change, 1, plan.lines.join('\n'));
  assert.ok(plan.lines.some((l) => l.startsWith('~ CHANGE security_level')));
  assert.deepEqual(plan.settingChanges, [{ id: 'security_level', value: 'medium' }]);

  const transport = createFixtureTransport(fixture);
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0);
  assert.equal(result.writes.length, 1, JSON.stringify(result.writes, null, 2));
  assert.equal(result.writes[0].method, 'PATCH');
  assert.ok(result.writes[0].path.endsWith('/settings/security_level'));
  assert.deepEqual(result.writes[0].body, { value: 'medium' });
});

test('(6) regra do BIC presente mas depois da anti-probe → apply corrige a posição', async () => {
  const fixture = baseFixture();
  const fw = rulesetOf(fixture, 'http_request_firewall_custom');
  const antiProbeId = fw.rules.find((r) => r.ref === ANTI_PROBE_REF).id;
  fw.rules.reverse();
  assert.deepEqual(fw.rules.map((r) => r.ref), [ANTI_PROBE_REF, BIC_REF]);

  const transport = createFixtureTransport(fixture);
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0);
  assert.equal(result.planAfter.totalDiffs, 0);
  const move = result.writes.find(
    (w) => w.method === 'PATCH' && w.body?.position && w.body.ref === BIC_REF,
  );
  assert.ok(move, JSON.stringify(result.writes, null, 2));
  assert.deepEqual(move.body.position, { before: antiProbeId });
  const finalOrder = transport.state.rulesets
    .find((rs) => rs.phase === 'http_request_firewall_custom').rules.map((r) => r.ref);
  assert.deepEqual(finalOrder, [BIC_REF, ANTI_PROBE_REF]);
});

test('(7) diferenças só de whitespace na expression → plano zero', async () => {
  const fixture = baseFixture();
  const fw = rulesetOf(fixture, 'http_request_firewall_custom');
  const antiProbe = fw.rules.find((r) => r.ref === ANTI_PROBE_REF);
  antiProbe.expression = antiProbe.expression.replaceAll(') or (', ')  or\n   (');
  assert.notEqual(antiProbe.expression, zoneConfig.rulesets[0].rules[1].expression);

  const { plan } = await planOf(fixture);
  assert.equal(plan.totalDiffs, 0, plan.lines.join('\n'));
});

test('(8) GET rulesets retorna 403 → plano falha fechado com erro que menciona permissão, zero escritas', async () => {
  const transport = createFixtureTransport(baseFixture(), {
    failOn: (method, path) => (method === 'GET' && /\/rulesets(\?|$)/.test(path)
      ? { status: 403, message: 'Authentication error' }
      : null),
  });
  await assert.rejects(
    run({ mode: 'plan', transport, out: silent().out }),
    /permiss/,
  );
  assert.equal(transport.writes.length, 0);
});

test('(9) POST da regra falha no apply → exit != 0 e erro exposto', async () => {
  const fixture = baseFixture();
  const fw = rulesetOf(fixture, 'http_request_firewall_custom');
  fw.rules = fw.rules.filter((r) => r.ref !== BIC_REF);

  const transport = createFixtureTransport(fixture, {
    failOn: (method, path) => (method === 'POST' && path.endsWith('/rules')
      ? { status: 500, message: 'boom interno da API' }
      : null),
  });
  await assert.rejects(
    run({ mode: 'apply', transport, out: silent().out }),
    (error) => {
      assert.match(error.message, /boom interno da API/);
      assert.match(error.message, /\/rules/);
      return true;
    },
  );
});

test('(10) fight_mode=true no vivo → plano CHANGE e apply PUT em /zones/{id}/bot_management', async () => {
  const fixture = baseFixture();
  fixture.bot_management.fight_mode = true;

  const { plan } = await planOf(fixture);
  assert.equal(plan.counts.change, 1, plan.lines.join('\n'));
  assert.ok(plan.lines.some((l) => l.startsWith('~ CHANGE fight_mode')));

  const transport = createFixtureTransport(fixture);
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0);
  assert.equal(result.writes.length, 1, JSON.stringify(result.writes, null, 2));
  assert.equal(result.writes[0].method, 'PUT');
  assert.equal(result.writes[0].path, `/zones/${fixture.zone.id}/bot_management`);
  assert.deepEqual(result.writes[0].body, { fight_mode: false });
});

test('(11) ruleset de fase gerenciada ausente no vivo → apply aborta, plano reporta MISSING', async () => {
  const fixture = baseFixture();
  fixture.rulesets = fixture.rulesets.filter((rs) => rs.phase !== 'http_ratelimit');

  const { plan } = await planOf(fixture);
  assert.equal(plan.counts.missing, 1);
  assert.ok(plan.lines.some((l) => l === '! MISSING RULESET http_ratelimit'));

  const transport = createFixtureTransport(fixture);
  await assert.rejects(
    run({ mode: 'apply', transport, out: silent().out }),
    /Apply abortado/,
  );
  assert.equal(transport.writes.length, 0);
});

test('(13) regressão: bot management usa GET/PUT em /zones/{id}/bot_management (endpoint correto) e /settings/bot_management responde 404 na fixture', async () => {
  const fixture = baseFixture();
  const zid = fixture.zone.id;
  const wrongPath = `/zones/${zid}/settings/bot_management`;
  const rightPath = `/zones/${zid}/bot_management`;

  // Como na API real, o caminho antigo NÃO existe na fixture: 404 para
  // qualquer método (GET de leitura, PATCH do apply antigo e até PUT nele).
  const probe = createFixtureTransport(baseFixture());
  for (const method of ['GET', 'PATCH', 'PUT']) {
    await assert.rejects(
      probe.request(method, wrongPath, method === 'GET' ? undefined : { fight_mode: false }),
      (error) => error.status === 404,
      `${method} ${wrongPath} deveria responder 404`,
    );
  }

  // plan/apply leem com GET e aplicam com PUT no endpoint correto,
  // com corpo exato { fight_mode: false } e nenhuma chamada ao caminho antigo.
  fixture.bot_management.fight_mode = true;
  const inner = createFixtureTransport(fixture);
  const seen = [];
  const transport = {
    writes: inner.writes,
    state: inner.state,
    async request(method, path, body) {
      seen.push({ method, path, body: body === undefined ? undefined : structuredClone(body) });
      return inner.request(method, path, body);
    },
  };
  const result = await run({ mode: 'apply', transport, out: silent().out });
  assert.equal(result.code, 0);
  assert.ok(
    seen.some((c) => c.method === 'GET' && c.path === rightPath),
    `GET ${rightPath} não observado: ${JSON.stringify(seen)}`,
  );
  const puts = seen.filter((c) => c.method === 'PUT');
  assert.equal(puts.length, 1, JSON.stringify(seen, null, 2));
  assert.equal(puts[0].path, rightPath);
  assert.deepEqual(puts[0].body, { fight_mode: false });
  assert.ok(
    !seen.some((c) => c.path.includes('/settings/bot_management')),
    `caminho antigo usado: ${JSON.stringify(seen)}`,
  );
  assert.ok(!seen.some((c) => c.method === 'PATCH' && c.path.includes('bot_management')));
});

test('(12) description com espaço à esquerda no vivo → plano zero', async () => {
  const fixture = baseFixture();
  const cache = rulesetOf(fixture, 'http_request_cache_settings');
  const spa = cache.rules.find((r) => r.ref === '413e18f9c62f43979c08028fe269fcb9');
  spa.description = ` ${spa.description}`;
  assert.ok(spa.description.startsWith(' '));

  const { plan } = await planOf(fixture);
  assert.equal(plan.totalDiffs, 0, plan.lines.join('\n'));
});
