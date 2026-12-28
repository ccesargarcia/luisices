import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

/**
 * Guardrail: zero hex literal em classes utilitárias e propriedades arbitrárias Tailwind em `src/app`.
 *
 * Cobre:
 * - Utilitários com valor arbitrário contendo hex (ex.: `bg-[#123456]`, `shadow-[0_4px_12px_#123456]`,
 *   `bg-[radial-gradient(#fff_1px,transparent_1px)]`);
 * - Propriedades arbitrárias CSS contendo hex (ex.: `[background-image:linear-gradient(90deg,#123456,#654321)]`).
 *
 * Exclusões conscientes (fora do escopo deste guardrail — ~396 hex legítimos no repositório):
 * - Dados/paletas de cor em arrays/objetos (ex.: `FolderCard.tsx`, `GalleryLightbox.tsx`,
 *   `GalleryUploadDialog.tsx`, `OrderEditForm.tsx`, `store-customization/types.ts`, `Dashboard.tsx`,
 *   `Reports.tsx`, `StoreCustomization.tsx`, `colorThemes.ts`, `tagColors.ts`, `themePresets.ts`);
 * - Seletores de atributo CSS do Recharts em `src/app/components/ui/chart.tsx` (ex.: `[stroke='#ccc']`);
 * - Templates de e-mail e inline styles (`style={{ ... }}`);
 * - Fallbacks de CSS custom property (`var(--store-primary,#613d3e)`).
 */
const HARDCODED_HEX_UTILITY_OR_ARBITRARY =
  /(?:(?<![a-zA-Z0-9-])(?:bg|text|border|ring|from|to|via|fill|stroke|accent|shadow|drop-shadow|inset-shadow|inset-ring|outline|decoration|caret|divide|placeholder)(?:-[a-z0-9]+)*-\[[^\]]*#[0-9a-fA-F]{3,8}[^\]]*\]|\[[a-zA-Z-]+:[^\]]*#[0-9a-fA-F]{3,8}[^\]]*\])/g;

const VAR_FALLBACK_ONLY = /^[^\[]*\[var\(--[a-zA-Z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)\]$/;

export function findHexOffenders(src: string): string[] {
  const matches = src.match(HARDCODED_HEX_UTILITY_OR_ARBITRARY) ?? [];
  return matches.filter((m) => !VAR_FALLBACK_ONLY.test(m));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('Design System — Zero hex em classes utilitárias e arbitrárias em src/app', () => {
  it('reprova sondas de propriedades arbitrárias e utilitários com hex literal', () => {
    expect(findHexOffenders('[background-image:linear-gradient(90deg,#123456,#654321)]')).toEqual([
      '[background-image:linear-gradient(90deg,#123456,#654321)]',
    ]);
    expect(findHexOffenders('shadow-[0_4px_12px_#123456]')).toEqual([
      'shadow-[0_4px_12px_#123456]',
    ]);
    expect(findHexOffenders('bg-[#123456]')).toEqual(['bg-[#123456]']);
    expect(findHexOffenders('bg-[radial-gradient(#fff_1px,transparent_1px)]')).toEqual([
      'bg-[radial-gradient(#fff_1px,transparent_1px)]',
    ]);
    expect(findHexOffenders('ring-offset-[#123456]')).toEqual(['ring-offset-[#123456]']);
    expect(findHexOffenders('border-x-[#123456]')).toEqual(['border-x-[#123456]']);
    expect(findHexOffenders('divide-x-[#123456]')).toEqual(['divide-x-[#123456]']);
    expect(findHexOffenders('drop-shadow-[#123456]')).toEqual(['drop-shadow-[#123456]']);
    expect(findHexOffenders('inset-shadow-[#123456]')).toEqual(['inset-shadow-[#123456]']);
    expect(findHexOffenders('inset-ring-[#123456]')).toEqual(['inset-ring-[#123456]']);
    expect(findHexOffenders('text-[var(--store-primary,#613d3e)]')).toEqual([]);
  });

  it('nenhum arquivo .ts/.tsx em src/app usa classe utilitária ou propriedade arbitrária com hex literal', () => {
    const root = path.resolve('src/app');
    const offenders: string[] = [];
    for (const file of walk(root)) {
      const src = fs.readFileSync(file, 'utf8');
      const matches = findHexOffenders(src);
      if (matches.length > 0) {
        const rel = path.relative(process.cwd(), file);
        offenders.push(`${rel}: ${matches.join(', ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
