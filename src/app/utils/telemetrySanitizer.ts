const SENSITIVE_QUERY_PARAMS = ['token', 'oobCode', 'apiKey', 'code', 'state', 'invite', 'password', 'email'];

export function sanitizeTelemetryUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, 'https://luisices.com.br');
    if (parsed.pathname.startsWith('/acompanhar/')) {
      parsed.pathname = '/acompanhar/[redacted]';
    }
    for (const param of SENSITIVE_QUERY_PARAMS) {
      if (parsed.searchParams.has(param)) {
        parsed.searchParams.set(param, '[redacted]');
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/\/acompanhar\/[^/?#]+/g, '/acompanhar/[redacted]');
  }
}

export function sanitizeTelemetryEvent<T extends { url: string }>(event: T): T {
  return {
    ...event,
    url: sanitizeTelemetryUrl(event.url),
  };
}
