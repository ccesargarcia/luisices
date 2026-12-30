#!/usr/bin/env node

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const EXPECTED_WORKER_VERSION = 'durable-object-v1';

export async function verifyStorefrontSitemapWorker({
  url,
  fetchImpl = fetch,
  timeoutMs = 30_000,
  intervalMs = 1_000,
  sleepImpl = (duration) => new Promise((resolveSleep) => setTimeout(resolveSleep, duration)),
}) {
  if (!url) throw new Error('URL de verificação do sitemap ausente.');
  const deadline = Date.now() + timeoutMs;
  let lastFailure = 'O Worker novo ainda não respondeu.';

  do {
    try {
      const response = await fetchImpl(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(Math.min(5_000, Math.max(1, deadline - Date.now()))),
      });
      const body = await response.text();
      if (response.status === 200
        && response.headers.get('x-sitemap-worker-version') === EXPECTED_WORKER_VERSION
        && response.headers.get('cache-control') === 'no-store'
        && body.includes('<urlset')) {
        return { status: response.status, workerVersion: EXPECTED_WORKER_VERSION };
      }
      lastFailure = `Resposta HTTP ${response.status}, versão=${response.headers.get('x-sitemap-worker-version') || 'ausente'}, cache=${response.headers.get('cache-control') || 'ausente'}.`;
    } catch (error) {
      lastFailure = error?.message || String(error);
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs > 0) await sleepImpl(Math.min(intervalMs, remainingMs));
  } while (Date.now() <= deadline);

  throw new Error(`Worker do sitemap não confirmou a versão ${EXPECTED_WORKER_VERSION}: ${lastFailure}`);
}

async function main() {
  const url = process.argv[2];
  const result = await verifyStorefrontSitemapWorker({ url });
  console.log(`Worker do sitemap confirmado: ${result.workerVersion} (${url})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`Verificação do sitemap falhou: ${error.message}`);
    process.exitCode = 1;
  });
}
