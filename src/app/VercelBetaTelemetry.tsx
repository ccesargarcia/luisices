import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { sanitizeTelemetryEvent } from './utils/telemetrySanitizer';

export default function VercelBetaTelemetry() {
  return (
    <>
      <SpeedInsights beforeSend={sanitizeTelemetryEvent} />
      <Analytics beforeSend={sanitizeTelemetryEvent} />
    </>
  );
}
