/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CatalogProductImage } from '../../src/app/components/catalog/CatalogProductImage';

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
});

describe('imagem de produto sem fallback de outro item', () => {
  it('usa uma marca neutra para foto ausente, URL quebrada e cache legado Unsplash', () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    act(() => root.render(<CatalogProductImage src={undefined} alt="Caderno floral" />));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Imagem indisponível: Caderno floral');

    act(() => root.render(<CatalogProductImage src="https://images.unsplash.com/photo-legacy" alt="Caderno floral" />));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Imagem indisponível: Caderno floral');

    act(() => root.render(<CatalogProductImage src="https://images.unsplash.com./photo-legacy" alt="Caderno floral" />));
    expect(container.querySelector('img')).toBeNull();
    act(() => root.render(<CatalogProductImage src="https://source.unsplash.com./random/800x800" alt="Caderno floral" />));
    expect(container.querySelector('img')).toBeNull();

    act(() => root.render(<CatalogProductImage src="https://cdn.example/inexistente.webp" alt="Caderno floral" />));
    const image = container.querySelector('img')!;
    act(() => image.dispatchEvent(new Event('error')));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Imagem indisponível: Caderno floral');
  });

  it.each([
    'src/app/pages/PublicCatalog.tsx',
    'src/app/components/catalog/CatalogProductPreviewModal.tsx',
    'src/app/components/catalog/CatalogCartDrawer.tsx',
    'src/app/pages/StoreProducts.tsx',
  ])('%s não substitui imagem ausente ou quebrada por uma foto de estoque', (path) => {
    const source = readFileSync(resolve(process.cwd(), path), 'utf8');
    expect(source).not.toContain('images.unsplash.com');
    expect(source).toContain('CatalogProductImage');
  });
});
