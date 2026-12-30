import { describe, expect, it, vi } from 'vitest';
import {
  getStorefrontSitemapPurgeUrls,
  purgeStorefrontSitemapCache,
} from '../../scripts/purge-storefront-sitemap.mjs';

describe('purge-storefront-sitemap', () => {
  it('purges the exact production sitemap URLs only', () => {
    expect(getStorefrontSitemapPurgeUrls('production')).toEqual([
      'https://luisices.com.br/sitemap.xml',
      'https://www.luisices.com.br/sitemap.xml',
    ]);
    expect(getStorefrontSitemapPurgeUrls('dev')).toEqual([]);
    expect(getStorefrontSitemapPurgeUrls('beta')).toEqual([]);
  });

  it('does not report success when zone lookup or cache purge fails', async () => {
    const failedZoneLookup = vi.fn(async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'denied' }] }), { status: 403 }));
    await expect(purgeStorefrontSitemapCache({ token: 'test-token', fetchImpl: failedZoneLookup }))
      .rejects.toThrow('HTTP 403');

    const successfulZoneLookup = vi.fn(async (url: string) => url.includes('/zones?')
      ? new Response(JSON.stringify({ success: true, result: [{ id: 'zone-id', name: 'luisices.com.br' }] }), { status: 200 })
      : new Response(JSON.stringify({ success: false, errors: [{ message: 'purge denied' }] }), { status: 500 }));
    await expect(purgeStorefrontSitemapCache({ token: 'test-token', fetchImpl: successfulZoneLookup }))
      .rejects.toThrow('purge denied');
    expect(successfulZoneLookup).toHaveBeenCalledTimes(2);
  });

  it('purges only after resolving the production zone', async () => {
    const fetchImpl = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.includes('/zones?')) {
        return new Response(JSON.stringify({ success: true, result: [{ id: 'zone-id', name: 'luisices.com.br' }] }), { status: 200 });
      }
      expect(url).toContain('/zones/zone-id/purge_cache');
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toEqual({
        files: [
          'https://luisices.com.br/sitemap.xml',
          'https://www.luisices.com.br/sitemap.xml',
        ],
      });
      return new Response(JSON.stringify({ success: true, result: { id: 'purge-id' } }), { status: 200 });
    });

    await expect(purgeStorefrontSitemapCache({ token: 'test-token', fetchImpl }))
      .resolves.toMatchObject({ result: { id: 'purge-id' } });
  });
});
