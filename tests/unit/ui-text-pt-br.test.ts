import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

/**
 * Regressão: nenhum texto visível ao usuário pode voltar em inglês.
 * O app inteiro é pt-BR; os componentes base (shadcn) chegaram com
 * rótulos padrão em inglês e este teste trava a tradução deles.
 */

const root = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

const ENGLISH_RESIDUES: Array<[string, string]> = [
  // [arquivo, texto em inglês que não pode voltar]
  ['src/app/components/ui/breadcrumb.tsx', '>More<'],
  ['src/app/components/ui/breadcrumb.tsx', 'aria-label="breadcrumb"'],
  ['src/app/components/ui/carousel.tsx', 'Previous slide'],
  ['src/app/components/ui/carousel.tsx', 'Next slide'],
  ['src/app/components/ui/command.tsx', 'Command Palette'],
  ['src/app/components/ui/command.tsx', 'Search for a command to run...'],
  ['src/app/components/ui/pagination.tsx', 'Go to previous page'],
  ['src/app/components/ui/pagination.tsx', 'Go to next page'],
  ['src/app/components/ui/pagination.tsx', '>Previous<'],
  ['src/app/components/ui/pagination.tsx', '>Next<'],
  ['src/app/components/ui/pagination.tsx', 'More pages'],
  ['src/app/components/ui/pagination.tsx', 'aria-label="pagination"'],
  ['src/app/components/ui/sidebar.tsx', 'Toggle Sidebar'],
  ['src/app/components/ui/sidebar.tsx', 'Displays the mobile sidebar.'],
  ['src/app/components/ui/sidebar.tsx', '<SheetTitle>Sidebar</SheetTitle>'],
  ['src/app/components/ErrorBoundary.tsx', 'Oops!'],
  ['src/app/components/ErrorBoundary.tsx', '{error.statusText}'],
  ['src/app/components/customers/CustomerGalleryUploadDialog.tsx', 'alt="preview"'],
  ['src/app/components/gallery/GalleryUploadDialog.tsx', 'alt="preview"'],
  ['src/app/components/orders/OrderGallerySection.tsx', 'alt="preview"'],
  ['src/app/pages/Products.tsx', 'alt="preview"'],
  ['src/app/utils/exportData.ts', "'N/A'"],
  ['api/gallery-media.ts', 'Unable to initialize gallery media handler'],
];

describe('Textos da interface em pt-BR', () => {
  it.each(ENGLISH_RESIDUES)('%s não contém "%s"', (file, residue) => {
    expect(read(file)).not.toContain(residue);
  });

  it('paginação usa rótulos em português', () => {
    const pagination = read('src/app/components/ui/pagination.tsx');
    expect(pagination).toContain('Ir para a página anterior');
    expect(pagination).toContain('Ir para a próxima página');
    expect(pagination).toContain('>Anterior<');
    expect(pagination).toContain('>Próxima<');
    expect(pagination).toContain('Mais páginas');
  });

  it('calendário (DayPicker) renderiza meses e dias da semana em pt-BR', () => {
    const calendar = read('src/app/components/ui/calendar.tsx');
    expect(calendar).toContain('ptBR');
    expect(calendar).toContain('locale');
  });

  it('tooltip do gráfico formata números com locale pt-BR', () => {
    const chart = read('src/app/components/ui/chart.tsx');
    expect(chart).toContain("toLocaleString('pt-BR')");
    expect(chart).not.toContain('toLocaleString()');
  });

  it('ErrorBoundary traduz o título e não exibe statusText em inglês', () => {
    const boundary = read('src/app/components/ErrorBoundary.tsx');
    expect(boundary).toContain('Ops!');
    expect(boundary).toContain('Página não encontrada');
  });
});
