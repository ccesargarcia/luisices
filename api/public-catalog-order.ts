import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Timestamp } from 'firebase-admin/firestore';
import { assertVercelEdgeRequest, getFirebaseAdmin, mapCoreErrorToHttp } from './_firebaseAdmin.js';

const require = createRequire(import.meta.url);
const { handleSubmitPublicCatalogOrderCore } = require('../functions/orders/publicCatalogOrderCore.js');
const { consumeSharedRateLimits } = require('../functions/mcp/oauth.js');

const CHECKOUT_RATE_LIMIT = 10;
const CHECKOUT_WINDOW_SECONDS = 900;

function resolveCheckoutIpKey(headers?: Record<string, string | string[] | undefined>): string {
  const forwarded = headers?.['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const firstIp = typeof rawForwarded === 'string' ? rawForwarded.split(',')[0].trim() : '';
  const realIp = Array.isArray(headers?.['x-real-ip']) ? headers?.['x-real-ip'][0] : headers?.['x-real-ip'];
  const ip = firstIp || (typeof realIp === 'string' ? realIp.trim() : '') || 'unknown';
  const digest = createHash('sha256').update(ip).digest('hex');
  return `public_checkout_ip:${digest}`;
}

export default async function handler(
  req: {
    method?: string;
    headers?: Record<string, string | string[] | undefined>;
    body?: unknown;
  },
  res: {
    setHeader: (name: string, value: string) => void;
    status: (code: number) => {
      json: (body: unknown) => void;
      send: (body: string) => void;
    };
  },
) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }
  if (req.method !== 'POST') {
    return res.status(405).send('Method Not Allowed');
  }

  try {
    assertVercelEdgeRequest(req.headers);
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { firestore } = getFirebaseAdmin();
    const rateResult = await consumeSharedRateLimits(
      firestore,
      [{ key: resolveCheckoutIpKey(req.headers), limit: CHECKOUT_RATE_LIMIT }],
      CHECKOUT_WINDOW_SECONDS,
    );
    if (!rateResult?.allowed) {
      return res.status(429).json({
        error: {
          code: 'resource-exhausted',
          message: 'Muitas tentativas de pedido em sequência. Por favor, aguarde alguns minutos antes de tentar novamente.',
        },
      });
    }
    const result = await handleSubmitPublicCatalogOrderCore(body, {
      getFirestore: () => firestore,
      nowFn: () => Timestamp.now(),
    });
    return res.status(200).json(result);
  } catch (err) {
    const { status, code, message, details } = mapCoreErrorToHttp(
      err,
      'Não foi possível registrar o pedido na loja.',
    );
    return res.status(status).json({ error: { code, message, ...(details !== undefined ? { details } : {}) } });
  }
}
