import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const HARDCODED_HEX_CLASS = /(?:bg|text|border|ring|from|to|via|fill|stroke|accent)-\[#[0-9a-fA-F]{3,8}\]/g;

describe('Design System — Lote 3B (fail-first: PublicCatalog.tsx sem hex hardcoded)', () => {
  it('src/app/pages/PublicCatalog.tsx não contém classes Tailwind com hex hardcoded', () => {
    const src = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    const matches = src.match(HARDCODED_HEX_CLASS) || [];
    expect(matches).toEqual([]);
  });

  it('src/app/pages/PublicCatalog.tsx não contém pares redundantes bg-background dark:bg-background ou text-foreground dark:text-foreground', () => {
    const src = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect(src).not.toContain('bg-background dark:bg-background');
    expect(src).not.toContain('text-foreground dark:text-foreground');
    expect(src).not.toContain('text-muted-foreground dark:text-muted-foreground');
  });
});
