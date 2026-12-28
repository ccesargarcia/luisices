import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

function read(relPath: string): string {
  return fs.readFileSync(path.resolve(relPath), 'utf8');
}

describe('Design System — Lote 2 (fail-first: foco visível, aria-label, aria-pressed e alvo de toque)', () => {
  it('EditFolderDialog: swatches de cor têm focus-visible ring, aria-label, aria-pressed e não usam focus:outline-none nu', () => {
    const src = read('src/app/components/gallery/EditFolderDialog.tsx');
    expect(src).toContain('aria-label={fc.label}');
    expect(src).toContain('aria-pressed={color === fc.value}');
    expect(src).toContain('focus-visible:ring-2');
    expect(src).not.toMatch(/focus:outline-none(?!\s+focus-visible:ring)/);
  });

  it('NewFolderDialog: swatches de cor têm focus-visible ring, aria-label, aria-pressed e não usam focus:outline-none nu', () => {
    const src = read('src/app/components/gallery/NewFolderDialog.tsx');
    expect(src).toContain('aria-label={fc.label}');
    expect(src).toContain('aria-pressed={color === fc.value}');
    expect(src).toContain('focus-visible:ring-2');
    expect(src).not.toMatch(/focus:outline-none(?!\s+focus-visible:ring)/);
  });

  it('AiCopilotSheet: botões de remover anexo e anexar foto têm aria-label e alvo de toque >= 44px no mobile', () => {
    const src = read('src/app/components/AiCopilotSheet.tsx');
    expect(src).toContain('aria-label="Remover anexo"');
    expect(src).toContain('aria-label="Anexar foto ou referência para a IA analisar"');
    expect(src).toMatch(/min-h-\[44px\]\s+min-w-\[44px\]|h-11\s+w-11/);
    expect(src).toContain('h-11 w-11 sm:h-[40px] sm:w-[40px]');
  });

  it('AiCopilotSheet: prévia de anexo não usa text-[10px] com emoji decorativo', () => {
    const src = read('src/app/components/AiCopilotSheet.tsx');
    expect(src).not.toContain('Pronta para análise multimodal com IA ✨');
    expect(src).toContain('text-[11px] text-amber-600 dark:text-amber-400 font-medium block');
  });
});
