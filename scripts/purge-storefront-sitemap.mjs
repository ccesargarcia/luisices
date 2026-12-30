#!/usr/bin/env node

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.cloudflare.com/client/v4';
const ZONE_NAME = 'luisices.com.br';
const PRODUCTION_SITEMAP_URLS = [
  'https://luisices.com.br/sitemap.xml',
  'https://www.luisices.com.br/sitemap.xml',
];

export function getStorefrontSitemapPurgeUrls(targetEnvironment) {
  const environment = String(targetEnvironment || '').toLowerCase();
  if (!['prod', 'production'].includes(environment)) return [];
  return [...PRODUCTION_SITEMAP_URLS];
}

export async function purgeStorefrontSitemapCache({ token, fetchImpl = fetch }) {
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN ausente.');

  async function request(path, options = {}) {
    const response = await fetchImpl(`${API_BASE}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success) {
      const details = payload.errors?.map((error) => error.message).filter(Boolean).join('; ');
      throw new Error(`Cloudflare API ${path} falhou (HTTP ${response.status})${details ? `: ${details}` : '.'}`);
    }
    return payload.result;
  }

  const zones = await request(`/zones?name=${encodeURIComponent(ZONE_NAME)}&per_page=50`);
  const zone = zones.find((candidate) => candidate.name === ZONE_NAME);
  if (!zone) throw new Error(`Zona Cloudflare ${ZONE_NAME} não localizada.`);

  const urls = getStorefrontSitemapPurgeUrls('production');
  const result = await request(`/zones/${zone.id}/purge_cache`, {
    method: 'POST',
    body: JSON.stringify({ files: urls }),
  });
  return { result, urls };
}

async function main() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const targetEnvironment = process.argv[2];
  const urls = getStorefrontSitemapPurgeUrls(targetEnvironment);
  if (urls.length === 0) throw new Error('Purge cirúrgico do sitemap está habilitado somente para produção.');
  const { result } = await purgeStorefrontSitemapCache({ token });
  console.log(`Purge do sitemap concluído: ${result.id}`);
  urls.forEach((url) => console.log(`  ${url}`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`Purge do sitemap falhou: ${error.message}`);
    process.exitCode = 1;
  });
}
