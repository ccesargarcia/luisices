#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const HOBBY_METRIC_LIMITS = [
  {
    key: 'fastDataTransferGb',
    label: 'Fast Data Transfer',
    unit: 'GB',
    limit: 100,
    matchers: [/fast\s*data\s*transfer/i, /bandwidth/i],
  },
  {
    key: 'fastOriginTransferGb',
    label: 'Fast Origin Transfer',
    unit: 'GB',
    limit: 10,
    matchers: [/fast\s*origin\s*transfer/i, /origin\s*transfer/i],
  },
  {
    key: 'functionInvocations',
    label: 'Function Invocations',
    unit: 'invocations',
    limit: 1_000_000,
    matchers: [/function\s*invocation/i, /serverless.*invocation/i, /edge.*invocation/i],
  },
  {
    key: 'cdnRequests',
    label: 'CDN Requests',
    unit: 'requests',
    limit: 1_000_000,
    matchers: [/edge\s*request/i, /cdn\s*request/i],
  },
  {
    key: 'sandboxCpuHours',
    label: 'Sandbox Active CPU',
    unit: 'CPU-hours',
    limit: 5,
    matchers: [/sandbox.*active\s*cpu/i, /sandbox.*cpu/i],
  },
  {
    key: 'sandboxMemoryGbHours',
    label: 'Sandbox Provisioned Memory',
    unit: 'GB-hours',
    limit: 420,
    matchers: [/sandbox.*provisioned\s*memory/i, /sandbox.*memory/i],
  },
  {
    key: 'activeCpuHours',
    label: 'Active CPU Time (Functions)',
    unit: 'CPU-hours',
    limit: 4,
    matchers: [/active\s*cpu/i, /function\s*cpu/i],
    excludeMatchers: [/sandbox/i],
  },
  {
    key: 'provisionedMemoryGbHours',
    label: 'Provisioned Memory Time (Functions)',
    unit: 'GB-hours',
    limit: 360,
    matchers: [/provisioned\s*memory/i, /gb-?hours/i],
    excludeMatchers: [/sandbox/i],
  },
];

const REQUEST_TIMEOUT_MS = 10_000;
const ROLLING_WINDOW_DAYS = 30;

export function getRolling30DaysUtcRange(now = new Date()) {
  const from = new Date(now.getTime() - ROLLING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return {
    from: from.toISOString(),
    to: now.toISOString(),
  };
}

export function parseFocusJsonl(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const records = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      // Ignore malformed trailing lines
    }
  }
  return records;
}

function normalizeQuantityToMetricUnit(quantity, consumedUnit, targetUnit) {
  const value = Number(quantity) || 0;
  if (value === 0) return 0;
  const u = String(consumedUnit || '').toLowerCase();

  if (targetUnit === 'GB') {
    if (u === 'bytes' || u === 'b') return value / 1e9;
    if (u === 'kb' || u === 'kilobytes') return value / 1e6;
    if (u === 'mb' || u === 'megabytes') return value / 1e3;
    if (u === 'tb' || u === 'terabytes') return value * 1e3;
    return value;
  }

  if (targetUnit === 'CPU-hours' || targetUnit === 'GB-hours') {
    if (u.includes('second') || u === 's' || u === 'gb-seconds') return value / 3600;
    if (u.includes('minute') || u === 'm') return value / 60;
    return value;
  }

  return value;
}

export function aggregateVercelMetrics(records) {
  const totals = Object.fromEntries(HOBBY_METRIC_LIMITS.map((m) => [m.key, 0]));

  for (const rec of records) {
    const descriptor = [
      rec?.ServiceName,
      rec?.ChargeDescription,
      rec?.ResourceType,
      rec?.SkuId,
      rec?.PricingCategory,
    ]
      .filter(Boolean)
      .join(' ');

    const qty = rec?.ConsumedQuantity ?? rec?.PricingQuantity ?? 0;
    const unit = rec?.ConsumedUnit ?? rec?.PricingUnit ?? '';

    for (const metric of HOBBY_METRIC_LIMITS) {
      if (metric.excludeMatchers?.some((rx) => rx.test(descriptor))) {
        continue;
      }
      if (metric.matchers.some((rx) => rx.test(descriptor))) {
        totals[metric.key] += normalizeQuantityToMetricUnit(qty, unit, metric.unit);
        break;
      }
    }
  }

  return HOBBY_METRIC_LIMITS.map((metric) => {
    const used = Number(totals[metric.key].toFixed(2));
    const percent = Number(((used / metric.limit) * 100).toFixed(1));
    return {
      ...metric,
      used,
      percent,
    };
  });
}

export function evaluateThresholdAlerts(metrics, thresholdPercent = 80) {
  return metrics.filter((m) => m.percent >= thresholdPercent);
}

export function buildWhatsAppAlertMessage({ alerts, thresholdPercent, from, to }) {
  const lines = [
    `🚨 *Alerta Vercel (>= ${thresholdPercent}%)*`,
    `Período UTC: ${from.slice(0, 10)} → ${to.slice(0, 10)}`,
    '',
    ...alerts.map(
      (a) => `• *${a.env.toUpperCase()}* — ${a.label}: *${a.percent}%* (${a.used}/${a.limit} ${a.unit})`,
    ),
    '',
    'Verifique o painel da Vercel para evitar pausa de recursos.',
  ];
  return lines.join('\n');
}

export async function sendWhatsAppAlert({
  apiUrl,
  instance,
  apiKey,
  recipients,
  text,
  fetchImpl = fetch,
}) {
  if (!apiUrl || !instance || !apiKey || !recipients) {
    return { sent: 0, skipped: true };
  }

  const numbers = String(recipients)
    .split(',')
    .map((n) => n.replace(/\D/g, ''))
    .filter((n) => n.length >= 10);

  if (numbers.length === 0) {
    return { sent: 0, skipped: true };
  }

  const baseUrl = String(apiUrl).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/message/sendText/${encodeURIComponent(instance)}`;
  let sent = 0;

  for (const number of numbers) {
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          apikey: apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ number, text }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(`Falha ao enviar alerta WhatsApp via Evolution (HTTP ${res.status}).`);
      } else {
        sent += 1;
      }
    } catch (err) {
      console.warn(`Erro ao enviar alerta WhatsApp via Evolution: ${err?.message || err}`);
    }
  }

  return { sent, skipped: false };
}

async function fetchVercelBillingCharges({ token, teamId, from, to }) {
  const url = new URL('https://api.vercel.com/v1/billing/charges');
  url.searchParams.set('from', from);
  url.searchParams.set('to', to);
  if (teamId) url.searchParams.set('teamId', teamId);

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/x-ndjson, application/json',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await res.text();
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text);
      message = parsed?.error?.message || parsed?.message || message;
    } catch {
      if (text) message = `${message}: ${text.slice(0, 180)}`;
    }
    return { ok: false, status: res.status, message, records: [] };
  }

  return { ok: true, status: res.status, records: parseFocusJsonl(text) };
}

async function notifyUptimeKuma(pushUrl, status, msg) {
  if (!pushUrl) return;
  const url = new URL(pushUrl);
  url.searchParams.set('status', status);
  url.searchParams.set('msg', msg.slice(0, 200));
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) {
    console.warn(`Uptime Kuma recusou o heartbeat (HTTP ${res.status}).`);
  }
}

export async function findOpenIssueByTitle({ repo, token, title, fetchImpl = fetch }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  let page = 1;
  while (true) {
    const listRes = await fetchImpl(
      `https://api.github.com/repos/${repo}/issues?state=open&per_page=100&page=${page}`,
      { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    if (!listRes.ok) {
      console.warn(`Não foi possível listar issues do repositório (HTTP ${listRes.status}).`);
      return { ok: false, issue: null };
    }

    const issues = await listRes.json();
    if (!Array.isArray(issues) || issues.length === 0) {
      return { ok: true, issue: null };
    }

    const existing = issues.find((issue) => !issue.pull_request && issue.title === title);
    if (existing) {
      return { ok: true, issue: existing };
    }

    if (issues.length < 100) {
      return { ok: true, issue: null };
    }
    page += 1;
  }
}

async function upsertAlertIssue({ repo, token, title, body }) {
  if (!repo || !token) return;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  const lookup = await findOpenIssueByTitle({ repo, token, title });
  if (!lookup.ok) return;

  if (lookup.issue) {
    await fetch(`https://api.github.com/repos/${repo}/issues/${lookup.issue.number}/comments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return;
  }

  await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title, body }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

export async function dispatchAlertChannels(tasks) {
  const results = await Promise.allSettled(tasks.map((task) => task.run()));
  results.forEach((res, idx) => {
    if (res.status === 'rejected') {
      console.warn(`Falha no canal de alerta "${tasks[idx].name}": ${res.reason?.message || res.reason}`);
    }
  });
}

function writeStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(summaryPath, `${markdown}\n`);
  }
}

async function main() {
  const thresholdPercent = Number(process.env.ALERT_THRESHOLD_PERCENT || '80');
  const { from, to } = getRolling30DaysUtcRange();

  const targets = [
    { name: 'beta', token: process.env.VERCEL_TOKEN, teamId: process.env.VERCEL_BETA_TEAM_ID },
    { name: 'dev', token: process.env.VERCEL_DEV_TOKEN, teamId: process.env.VERCEL_DEV_TEAM_ID },
  ].filter((t) => Boolean(t.token));

  if (targets.length === 0) {
    throw new Error('Nenhum token Vercel configurado (VERCEL_TOKEN / VERCEL_DEV_TOKEN).');
  }

  const allAlerts = [];
  const restrictedTargets = [];
  const summaryLines = [
    `## Monitoramento Vercel — Janela Móvel 30 dias (${from.slice(0, 10)} → ${to.slice(0, 10)} UTC)`,
    `Limite de alerta configurado: **${thresholdPercent}%**\n`,
  ];

  for (const target of targets) {
    if (!target.teamId) {
      const msg = 'teamId explícito não configurado para este ambiente.';
      summaryLines.push(`### Ambiente \`${target.name}\``);
      summaryLines.push(`- Coleta inválida: **${msg}**`);
      restrictedTargets.push({ name: target.name, status: 'CONFIG_ERROR', message: msg });
      continue;
    }

    let result;
    try {
      result = await fetchVercelBillingCharges({
        token: target.token,
        teamId: target.teamId,
        from,
        to,
      });
    } catch (err) {
      const msg = err?.message || String(err);
      summaryLines.push(`### Ambiente \`${target.name}\``);
      summaryLines.push(`- Falha de rede/timeout ao consultar \`/v1/billing/charges\`: **${msg}**.`);
      restrictedTargets.push({ name: target.name, status: 'NETWORK_ERROR', message: msg });
      continue;
    }

    if (!result.ok) {
      summaryLines.push(`### Ambiente \`${target.name}\``);
      summaryLines.push(`- Consulta \`/v1/billing/charges\` indisponível: **${result.message}** (HTTP ${result.status}).`);
      if (result.status === 402 || result.status === 403) {
        summaryLines.push(
          '- Nota: a API FOCUS `/v1/billing/charges` da Vercel costuma exigir plano Pro/Enterprise ou permissão de billing no token.',
        );
      }
      restrictedTargets.push({ name: target.name, status: result.status, message: result.message });
      continue;
    }

    const metrics = aggregateVercelMetrics(result.records);
    const alerts = evaluateThresholdAlerts(metrics, thresholdPercent);
    summaryLines.push(`### Ambiente \`${target.name}\` (${result.records.length} registros FOCUS)`);
    summaryLines.push('| Recurso | Uso | Limite Hobby | % | Status |');
    summaryLines.push('|---|---:|---:|---:|---|');
    for (const m of metrics) {
      const icon = m.percent >= thresholdPercent ? '🚨 ALERTA' : '✅ OK';
      summaryLines.push(`| ${m.label} | ${m.used} ${m.unit} | ${m.limit} ${m.unit} | ${m.percent}% | ${icon} |`);
    }
    summaryLines.push('');

    for (const a of alerts) {
      allAlerts.push({ env: target.name, ...a });
    }
  }

  const markdown = summaryLines.join('\n');
  console.log(markdown);
  writeStepSummary(markdown);

  const pushUrl = process.env.UPTIME_KUMA_VERCEL_USAGE_PUSH_URL;
  if (allAlerts.length > 0 || restrictedTargets.length > 0) {
    const parts = [];
    if (allAlerts.length > 0) {
      parts.push(
        `Vercel >=${thresholdPercent}%: ${allAlerts.map((a) => `${a.env}:${a.label}=${a.percent}%`).join(', ')}`,
      );
    }
    if (restrictedTargets.length > 0) {
      parts.push(
        `Coleta incompleta (${restrictedTargets.map((t) => `${t.name}:${t.status}`).join(', ')})`,
      );
    }
    const statusMsg = parts.join(' | ');

    const alertChannels = [
      {
        name: 'uptime-kuma',
        run: () => notifyUptimeKuma(pushUrl, 'down', statusMsg),
      },
      {
        name: 'github-issue',
        run: () =>
          upsertAlertIssue({
            repo: process.env.GITHUB_REPOSITORY,
            token: process.env.GITHUB_TOKEN,
            title:
              allAlerts.length > 0
                ? `🚨 Alerta de uso Vercel >= ${thresholdPercent}%`
                : '⚠️ Monitoramento Vercel com coleta incompleta',
            body: markdown,
          }),
      },
    ];

    if (allAlerts.length > 0) {
      alertChannels.push({
        name: 'whatsapp-evolution',
        run: () =>
          sendWhatsAppAlert({
            apiUrl: process.env.EVOLUTION_API_URL,
            instance: process.env.EVOLUTION_INSTANCE,
            apiKey: process.env.EVOLUTION_API_KEY,
            recipients: process.env.VERCEL_ALERT_WHATSAPP_TO,
            text: buildWhatsAppAlertMessage({ alerts: allAlerts, thresholdPercent, from, to }),
          }),
      });
    }

    await dispatchAlertChannels(alertChannels);
    throw new Error(statusMsg);
  }

  await dispatchAlertChannels([
    {
      name: 'uptime-kuma',
      run: () => notifyUptimeKuma(pushUrl, 'up', `Vercel uso abaixo de ${thresholdPercent}%`),
    },
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
