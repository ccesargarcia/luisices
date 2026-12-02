import { describe, expect, it } from 'vitest';
import { sanitizeTelemetryEvent, sanitizeTelemetryUrl } from '../../src/app/utils/telemetrySanitizer';

describe('PR #215 Codex & Copilot review fixes', () => {
  it('redacts tracking tokens and sensitive query params from Vercel telemetry URLs', () => {
    expect(
      sanitizeTelemetryUrl('https://beta.luisices.com.br/acompanhar/AbCdEf1234567890SecretToken'),
    ).toBe('https://beta.luisices.com.br/acompanhar/[redacted]');

    const sanitized = sanitizeTelemetryEvent({
      type: 'pageview',
      url: 'https://beta.luisices.com.br/login?invite=inv-secret&oobCode=oob-123&email=user@example.com&tab=1',
    });
    expect(sanitized.url).not.toContain('inv-secret');
    expect(sanitized.url).not.toContain('oob-123');
    expect(sanitized.url).not.toContain('user@example.com');
    expect(sanitized.url).toContain('tab=1');
  });

  it('exposes Sentry.init no-op fallback in functions/common/sentry.js', async () => {
    const sentryModule = await import('../../functions/common/sentry.js');
    const sdk = sentryModule.Sentry || sentryModule.default?.Sentry;
    expect(typeof sdk?.init).toBe('function');
  });
});
