import { describe, expect, it } from 'vitest';
import {
  buildProductSlug,
  extractProductIdFromSlug,
  findProductBySlug,
  slugifyProductName,
} from '../../src/app/utils/productSlug';
import * as edgeSlug from '../../cloudflare/frontend-worker/src/productSlug.js';

describe('productSlug — paridade Frontend <-> Cloudflare Worker', () => {
  it('gera slugs determinísticos idênticos com acentos e caracteres especiais', () => {
    const cases = [
      { id: 'OmtaiSpXqeuDc3weE4Ff', name: 'Chaveiro Teacher!' },
      { id: 'prod-123-abc', name: 'Planner Anual Personalizado (A5) — 2027' },
      { id: 'id_sem_nome', name: '   ' },
    ];

    for (const item of cases) {
      expect(slugifyProductName(item.name)).toBe(edgeSlug.slugifyProductName(item.name));
      const tsSlug = buildProductSlug(item.id, item.name);
      const jsSlug = edgeSlug.buildProductSlug(item.id, item.name);
      expect(tsSlug).toBe(jsSlug);
      expect(extractProductIdFromSlug(tsSlug)).toBe(item.id);
      expect(edgeSlug.extractProductIdFromSlug(jsSlug)).toBe(item.id);
    }
  });

  it('localiza produto tanto por slug completo quanto por ID direto', () => {
    const products = [
      { id: 'abc-123', name: 'Caderno A5' },
      { id: 'xyz789', name: 'Marcador de Página' },
    ];
    expect(findProductBySlug(products, 'caderno-a5--abc-123')?.id).toBe('abc-123');
    expect(findProductBySlug(products, 'xyz789')?.id).toBe('xyz789');
    expect(edgeSlug.findProductBySlug(products, 'marcador-de-pagina--xyz789')?.id).toBe('xyz789');
    expect(findProductBySlug(products, 'inexistente')).toBeNull();
  });
});
