import { describe, expect, it, vi } from 'vitest';
import { verifyStorefrontSitemapWorker } from '../../scripts/verify-storefront-sitemap-worker.mjs';

describe('verify-storefront-sitemap-worker', () => {
  it('aguarda até o Worker novo responder o marcador durável e no-store', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('<urlset>old</urlset>', {
        status: 200,
        headers: { 'cache-control': 'public, max-age=300' },
      }))
      .mockResolvedValueOnce(new Response('<urlset>new</urlset>', {
        status: 200,
        headers: {
          'cache-control': 'no-store',
          'x-sitemap-worker-version': 'durable-object-v1',
        },
      }));
    const sleepImpl = vi.fn(async () => {});

    await expect(verifyStorefrontSitemapWorker({
      url: 'https://luisices.com.br/sitemap.xml?worker_probe=test',
      fetchImpl,
      timeoutMs: 100,
      intervalMs: 1,
      sleepImpl,
    })).resolves.toMatchObject({ workerVersion: 'durable-object-v1' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledOnce();
  });

  it('falha quando não consegue confirmar o Worker depois do limite', async () => {
    const fetchImpl = vi.fn(async () => new Response('<urlset>old</urlset>', {
      status: 200,
      headers: { 'cache-control': 'no-store' },
    }));
    await expect(verifyStorefrontSitemapWorker({
      url: 'https://luisices.com.br/sitemap.xml?worker_probe=test',
      fetchImpl,
      timeoutMs: 0,
    })).rejects.toThrow('não confirmou a versão durable-object-v1');
  });
});
