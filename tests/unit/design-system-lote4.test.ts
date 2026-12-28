import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

function read(relPath: string): string {
  return fs.readFileSync(path.resolve(relPath), 'utf8');
}

describe('Design System — Lote 4 (fail-first: copy do ateliê §6, anti-AI-look e z-index)', () => {
  it('ArtisanPricingPage usa "Início" em vez de "Dashboard" e remove emoji decorativo no toast', () => {
    const src = read('src/app/pages/ArtisanPricingPage.tsx');
    expect(src).not.toContain('registrado no Dashboard.');
    expect(src).not.toContain('registrar a venda no Dashboard.');
    expect(src).not.toContain('🎉 Venda lançada com sucesso!');
    expect(src).toContain('registrado no Início.');
    expect(src).toContain('registrar a venda no Início.');
  });

  it('TopHeader, ArchivedOrders e HeaderFooterCustomizationSection substituem "esteira" / "telas operacionais"', () => {
    expect(read('src/app/components/layout/TopHeader.tsx')).not.toContain('Cadastrar na esteira');
    expect(read('src/app/pages/ArchivedOrders.tsx')).not.toContain('esteira diária de produção');
    expect(read('src/app/components/settings/HeaderFooterCustomizationSection.tsx')).not.toContain('esteira de produção e telas operacionais');
  });

  it('StoreOperationsTab usa "Recursos da Lojinha" em vez de "feature flags"', () => {
    const src = read('src/app/components/store-customization/StoreOperationsTab.tsx');
    expect(src).not.toMatch(/Novas feature flags serão adicionadas/);
    expect(src).toContain('Novos recursos da lojinha serão adicionados');
  });

  it('Users e CustomerHistoryDialog removem "raio-x" / "lista operacional" da copy visível', () => {
    expect(read('src/app/pages/Users.tsx')).not.toContain('raio-x');
    expect(read('src/app/components/customers/CustomerHistoryDialog.tsx')).not.toContain('lista operacional');
  });

  it('navigation-menu.tsx não usa z-[1] arbitrário', () => {
    const src = read('src/app/components/ui/navigation-menu.tsx');
    expect(src).not.toContain('z-[1]');
  });
});
