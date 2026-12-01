import { describe, expect, it } from 'vitest';
import {
  aggregateVercelMetrics,
  evaluateThresholdAlerts,
  getCurrentMonthUtcRange,
  parseFocusJsonl,
} from '../../scripts/check-vercel-usage.mjs';

describe('check-vercel-usage', () => {
  it('computes current month UTC range starting on day 1', () => {
    const now = new Date('2026-12-15T14:30:00.000Z');
    const range = getCurrentMonthUtcRange(now);
    expect(range.from).toBe('2026-12-01T00:00:00.000Z');
    expect(range.to).toBe('2026-12-15T14:30:00.000Z');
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
});
