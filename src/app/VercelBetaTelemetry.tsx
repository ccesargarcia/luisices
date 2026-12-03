import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { isVercelFrontendHost } from './utils/betaHost';
import { sanitizeTelemetryEvent } from './utils/telemetrySanitizer';

export default function VercelBetaTelemetry() {
  if (!isVercelFrontendHost()) return null;

  return (
    <>
      <SpeedInsights beforeSend={sanitizeTelemetryEvent} />
      <Analytics beforeSend={sanitizeTelemetryEvent} />
    </>
  );
}

export { VercelBetaTelemetry };
