import { describe, expect, it, vi } from 'vitest';
import {
  aggregateVercelMetrics,
  buildWhatsAppAlertMessage,
  dispatchAlertChannels,
  evaluateThresholdAlerts,
  findOpenIssueByTitle,
  getRolling30DaysUtcRange,
  parseFocusJsonl,
  sendWhatsAppAlert,
} from '../../scripts/check-vercel-usage.mjs';

describe('check-vercel-usage', () => {
  it('computes a rolling 30-day UTC window for Hobby quota', () => {
    const now = new Date('2026-12-01T14:30:00.000Z');
    const range = getRolling30DaysUtcRange(now);
    expect(range.from).toBe('2026-11-01T14:30:00.000Z');
    expect(range.to).toBe('2026-12-01T14:30:00.000Z');
  });

  it('parses FOCUS JSONL and flags metrics at or above 80%', () => {
    const jsonl = [
      JSON.stringify({
        ServiceName: 'Fast Data Transfer',
        ConsumedQuantity: 85_000_000_000,
        ConsumedUnit: 'bytes',
      }),
      JSON.stringify({
        ServiceName: 'Function Invocations',
        ConsumedQuantity: 450_000,
        ConsumedUnit: 'invocations',
      }),
      JSON.stringify({
        ServiceName: 'Active CPU Time',
        ConsumedQuantity: 11_520,
        ConsumedUnit: 'seconds',
      }),
    ].join('\n');

    const records = parseFocusJsonl(jsonl);
    expect(records).toHaveLength(3);

    const metrics = aggregateVercelMetrics(records);
    const fdt = metrics.find((m) => m.key === 'fastDataTransferGb');
    const cpu = metrics.find((m) => m.key === 'activeCpuHours');
    const inv = metrics.find((m) => m.key === 'functionInvocations');

    expect(fdt?.used).toBe(85);
    expect(fdt?.percent).toBe(85);
    expect(cpu?.used).toBe(3.2);
    expect(cpu?.percent).toBe(80);
    expect(inv?.percent).toBe(45);

    const alerts = evaluateThresholdAlerts(metrics, 80);
    expect(alerts.map((a) => a.key)).toEqual(['fastDataTransferGb', 'activeCpuHours']);
  });

  it('builds and sends WhatsApp alert via Evolution API when configured', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const text = buildWhatsAppAlertMessage({
      alerts: [
        { env: 'beta', label: 'Fast Data Transfer', percent: 85, used: 85, limit: 100, unit: 'GB' },
      ],
      thresholdPercent: 80,
      from: '2026-11-01T14:30:00.000Z',
      to: '2026-12-01T14:30:00.000Z',
    });

    expect(text).toContain('Alerta Vercel (>= 80%)');
    expect(text).toContain('BETA');
    expect(text).toContain('Fast Data Transfer');

    const result = await sendWhatsAppAlert({
      apiUrl: 'https://evo.example.com/',
      instance: 'luisices-main',
      apiKey: 'secret-key',
      recipients: '+55 (11) 99999-0000',
      text,
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({ sent: 1, skipped: false });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://evo.example.com/message/sendText/luisices-main',
      expect.objectContaining({
        method: 'POST',
        headers: { apikey: 'secret-key', 'Content-Type': 'application/json' },
      }),
    );
  });

  it('isolates alert channel failures so subsequent channels still execute', async () => {
    const secondChannel = vi.fn().mockResolvedValue(undefined);
    const thirdChannel = vi.fn().mockResolvedValue(undefined);

    await dispatchAlertChannels([
      { name: 'uptime-kuma', run: () => Promise.reject(new Error('Kuma timeout')) },
      { name: 'whatsapp-evolution', run: secondChannel },
      { name: 'github-issue', run: thirdChannel },
    ]);

    expect(secondChannel).toHaveBeenCalledTimes(1);
    expect(thirdChannel).toHaveBeenCalledTimes(1);
  });

  it('paginates open issues lookup before creating duplicate alert issues', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      number: i + 1,
      title: `PR/Issue #${i + 1}`,
      pull_request: i % 2 === 0 ? {} : undefined,
    }));
    const page2 = [
      { number: 105, title: '🚨 Alerta de uso Vercel >= 80%' },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => page1 })
      .mockResolvedValueOnce({ ok: true, json: async () => page2 });

    const res = await findOpenIssueByTitle({
      repo: 'ccesargarcia/luisices',
      token: 'gh-token',
      title: '🚨 Alerta de uso Vercel >= 80%',
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ ok: true, issue: { number: 105, title: '🚨 Alerta de uso Vercel >= 80%' } });
  });

  it('tracks Sandbox CPU/Memory separately from Functions quotas', () => {
    const records = [
      {
        ServiceName: 'Sandbox Active CPU',
        ConsumedQuantity: 3.5,
        ConsumedUnit: 'CPU-hours',
      },
      {
        ServiceName: 'Sandbox Provisioned Memory',
        ConsumedQuantity: 210,
        ConsumedUnit: 'GB-hours',
      },
    ];

    const metrics = aggregateVercelMetrics(records);
    const fnCpu = metrics.find((m) => m.key === 'activeCpuHours');
    const fnMem = metrics.find((m) => m.key === 'provisionedMemoryGbHours');
    const sbCpu = metrics.find((m) => m.key === 'sandboxCpuHours');
    const sbMem = metrics.find((m) => m.key === 'sandboxMemoryGbHours');

    expect(fnCpu?.used).toBe(0);
    expect(fnMem?.used).toBe(0);
    expect(sbCpu?.used).toBe(3.5);
    expect(sbCpu?.percent).toBe(70);
    expect(sbMem?.used).toBe(210);
    expect(sbMem?.percent).toBe(50);
    expect(evaluateThresholdAlerts(metrics, 80)).toEqual([]);
  });
});
