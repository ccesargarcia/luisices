import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('indexação dos hosts Vercel de Dev e Beta', () => {
  it('envia X-Robots-Tag noindex para todos os hosts não produtivos', () => {
    const config = JSON.parse(readFileSync(resolve(process.cwd(), 'vercel.json'), 'utf8')) as {
      headers: Array<{
        source: string;
        has?: Array<{ type: string; value?: string }>;
        headers: Array<{ key: string; value: string }>;
      }>;
    };
    const expectedPreviewHosts = [
      'dev.luisices.com.br',
      'loja.dev.luisices.com.br',
      'catalogo.dev.luisices.com.br',
      'lojinha.dev.luisices.com.br',
      'luisices-dev.vercel.app',
      'beta.luisices.com.br',
      'loja.beta.luisices.com.br',
      'luisices.vercel.app',
    ];

    for (const host of expectedPreviewHosts) {
      const rule = config.headers.find((candidate) => candidate.has?.some(
        (condition) => condition.type === 'host' && condition.value === host,
      ));
      expect(rule, `falta regra para ${host}`).toBeDefined();
      expect(rule?.source).toBe('/(.*)');
      expect(rule?.headers).toContainEqual({
        key: 'X-Robots-Tag',
        value: 'noindex, nofollow, noarchive',
      });
    }

    for (const productionHost of ['luisices.com.br', 'www.luisices.com.br']) {
      expect(config.headers.some((rule) => rule.has?.some(
        (condition) => condition.type === 'host' && condition.value === productionHost,
      ))).toBe(false);
    }
  });
});
