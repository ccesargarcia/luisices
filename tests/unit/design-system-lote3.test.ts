import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const HARDCODED_HEX_CLASS = /(?:bg|text|border|ring|from|to|via|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]/g;

const TARGET_FILES = [
  'src/app/components/catalog/BannerCarousel.tsx',
  'src/app/pages/StoreCustomization.tsx',
  'src/app/pages/StoreOrders.tsx',
  'src/app/pages/ArtisanPricingPage.tsx',
];

describe('Design System — Lote 3 (fail-first: zero hex hardcoded em tokens Tailwind)', () => {
  for (const relPath of TARGET_FILES) {
    it(`${relPath} não contém classes Tailwind com hex hardcoded`, () => {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      const matches = src.match(HARDCODED_HEX_CLASS) || [];
      expect(matches).toEqual([]);
    });
  }
});
