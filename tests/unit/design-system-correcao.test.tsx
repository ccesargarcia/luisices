import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CatalogCartDrawer } from '../../src/app/components/catalog/CatalogCartDrawer';
import { CatalogOrderSuccessModal } from '../../src/app/components/catalog/CatalogOrderSuccessModal';
import { CatalogFloatingWhatsApp } from '../../src/app/components/catalog/CatalogFloatingWhatsApp';

const sampleCartItem = {
  id: 'cart-1',
  product: {
    id: 'prod-1',
    name: 'Caderno Artesanal Flor',
    price: 45,
    imageUrl: 'https://example.com/caderno.jpg',
    description: 'Capa dura em linho.',
    category: 'Cadernos',
    leadTimeDays: 3,
    isCustomizable: true,
    active: true,
  },
  quantity: 2,
  customName: 'Maria',
};

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

describe('Design System — Pacote de correção + Emenda do Caio (equivalência visual exata)', () => {
  it('Item 1: --catalog-dark-panel é escuro em :root e .dark e os painéis de filtro de PublicCatalog o utilizam', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const darkBlock = css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const rootVal = rootBlock.match(/--catalog-dark-panel:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const darkVal = darkBlock.match(/--catalog-dark-panel:\s*(#[0-9a-fA-F]{6})/)?.[1];

    expect(rootVal).toBe('#1e1a1c');
    expect(darkVal).toBe('#1a1618');
    expect(relativeLuminance(rootVal!)).toBeLessThan(0.05);
    expect(relativeLuminance(darkVal!)).toBeLessThan(0.05);

    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect(catalogSrc).not.toContain('bg-popover/95');
    expect(catalogSrc).toContain('bg-catalog-dark-panel/95');
    expect(catalogSrc).toContain('[background-image:var(--catalog-bg-gradient)]');
  });

  it('Item 5 e 6 (Emenda): tokens dedicados preservam cores, alphas e gradientes exatos em light e dark', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const darkBlock = css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    expect(rootBlock).toContain('--catalog-dark-border-tint: #ebcdcd;');
    expect(rootBlock).toContain('--catalog-orb-blush: #f7d6d0;');
    expect(darkBlock).toContain('--catalog-orb-blush: #5b3234;');
    expect(rootBlock).toContain('--catalog-orb-lavender: #d1c4e9;');
    expect(darkBlock).toContain('--catalog-orb-lavender: #28192d;');
    expect(rootBlock).toContain('--catalog-orb-blue: #bbdefb;');
    expect(darkBlock).toContain('--catalog-orb-blue: #121c20;');
    expect(rootBlock).toContain('--catalog-dusty-rose: #d4a0a2;');
    expect(rootBlock).toContain('--catalog-panel-accent: #d39a9c;');
    expect(rootBlock).toContain('--catalog-panel-accent-hover: #c4898b;');
    expect(rootBlock).toContain('--catalog-panel-cta-text: #161214;');
    expect(darkBlock).not.toContain('--catalog-panel-cta-text:');
    expect(rootBlock).toContain('--catalog-panel-ink: #1e1a1c;');
    expect(darkBlock).not.toContain('--catalog-panel-ink:');
    expect(rootBlock).toContain('--pricing-accent: #8c3570;');
    expect(darkBlock).not.toContain('--pricing-accent:');
    expect(rootBlock).toContain('--pricing-accent-dark-badge: #a64386;');
    expect(rootBlock).toContain('--pricing-accent-surface: #fdf2f7;');
    expect(rootBlock).toContain('--banner-fallback-gradient: linear-gradient(to right, #fceee9, #f7d6d0, #ede7f6);');
    expect(darkBlock).toContain('--banner-fallback-gradient: linear-gradient(to right, #2a1a1f, #3d2429, #1d1624);');
    expect(rootBlock).toContain('--banner-fallback-gradient-light: linear-gradient(to right, #fceee9, #f7d6d0, #ede7f6);');
    expect(darkBlock).not.toContain('--banner-fallback-gradient-light:');

    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect(catalogSrc).not.toContain('dark:border-glass-border/15');
    expect(catalogSrc).not.toContain('dark:border-glass-border/20');
    expect((catalogSrc.match(/dark:border-catalog-dark-border-tint\/15/g) ?? []).length).toBe(12);
    expect((catalogSrc.match(/dark:border-catalog-dark-border-tint\/20/g) ?? []).length).toBe(4);
    expect(catalogSrc).toContain('bg-catalog-orb-blush');
    expect(catalogSrc).toContain('dark:text-catalog-dusty-rose');
    expect(catalogSrc).toContain('text-catalog-panel-accent');
    expect(catalogSrc).not.toContain('text-catalog-dark-panel');
    expect((catalogSrc.match(/text-catalog-panel-ink/g) ?? []).length).toBe(4);
    expect(catalogSrc).toContain('bg-catalog-panel-accent text-catalog-panel-cta-text');

    const pricingSrc = fs.readFileSync(path.resolve('src/app/pages/ArtisanPricingPage.tsx'), 'utf8');
    expect((pricingSrc.match(/dark:bg-pricing-accent-dark-badge/g) ?? []).length).toBe(1);
    expect(pricingSrc).toContain('bg-pricing-accent dark:bg-pricing-accent-dark-badge text-white');
    expect(pricingSrc).toContain('bg-pricing-accent-surface');

    const bannerSrc = fs.readFileSync(path.resolve('src/app/components/catalog/BannerCarousel.tsx'), 'utf8');
    expect(bannerSrc).not.toContain('[background-image:var(--banner-fallback-gradient-light)]');
    expect(bannerSrc).not.toContain('[background-image:var(--banner-fallback-gradient-dark)]');

    const customSrc = fs.readFileSync(path.resolve('src/app/pages/StoreCustomization.tsx'), 'utf8');
    expect(customSrc).toContain('[background-image:var(--banner-fallback-gradient-light)]');
  });

  it('Item 2 / Rodada 2 Item 4: CartDrawer e SuccessModal usam --store-primary; PreviewModal usa --primary puro', () => {
    const cartHtml = renderToStaticMarkup(
      <CatalogCartDrawer
        isOpen={true}
        onClose={vi.fn()}
        cart={[sampleCartItem as any]}
        onUpdateQuantity={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearCart={vi.fn()}
        onUpdateCustomName={vi.fn()}
        customerNotes=""
        onUpdateCustomerNotes={vi.fn()}
        businessInfo={{ pixDiscountText: '5% no PIX', minOrderAmount: 50 }}
        subtotal={90}
        submittingOrder={false}
        onSendToWhatsApp={vi.fn()}
      />,
    );
    const successHtml = renderToStaticMarkup(
      <CatalogOrderSuccessModal
        orderInfo={{ orderCode: 'LUI-123', whatsappUrl: 'https://wa.me/5511999990000' }}
        onClose={vi.fn()}
        onClearAndFinish={vi.fn()}
      />,
    );
    const previewSource = fs.readFileSync(
      path.resolve('src/app/components/catalog/CatalogProductPreviewModal.tsx'),
      'utf8',
    );
    const catalogSource = fs.readFileSync(
      path.resolve('src/app/pages/PublicCatalog.tsx'),
      'utf8',
    );

    expect(cartHtml).toContain('var(--store-primary,#613d3e)');
    expect(successHtml).toContain('var(--store-primary,#613d3e)');
    expect(previewSource).not.toContain('text-[var(--store-primary');
    expect(previewSource).toContain('bg-primary/10 text-primary border border-primary/20');
    expect(catalogSource).toContain('...getButtonVars(),');
    expect(catalogSource).toContain('style={catalogButtonStyle}');
    expect(catalogSource).toContain('buttonStyle={catalogButtonStyle}');
  });

  it('Item 3: botão X do CatalogCartDrawer fica desabilitado e protegido durante submittingOrder', () => {
    const submittingHtml = renderToStaticMarkup(
      <CatalogCartDrawer
        isOpen={true}
        onClose={vi.fn()}
        cart={[sampleCartItem as any]}
        onUpdateQuantity={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearCart={vi.fn()}
        onUpdateCustomName={vi.fn()}
        customerNotes=""
        onUpdateCustomerNotes={vi.fn()}
        businessInfo={{}}
        subtotal={90}
        submittingOrder={true}
        onSendToWhatsApp={vi.fn()}
      />,
    );
    const idleHtml = renderToStaticMarkup(
      <CatalogCartDrawer
        isOpen={true}
        onClose={vi.fn()}
        cart={[sampleCartItem as any]}
        onUpdateQuantity={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearCart={vi.fn()}
        onUpdateCustomName={vi.fn()}
        customerNotes=""
        onUpdateCustomerNotes={vi.fn()}
        businessInfo={{}}
        subtotal={90}
        submittingOrder={false}
        onSendToWhatsApp={vi.fn()}
      />,
    );

    const submittingCloseBtn = submittingHtml.match(/<button[^>]*aria-label="Fechar sacola"[^>]*>/)?.[0] ?? '';
    const idleCloseBtn = idleHtml.match(/<button[^>]*aria-label="Fechar sacola"[^>]*>/)?.[0] ?? '';

    expect(submittingCloseBtn).toContain('disabled=""');
    expect(idleCloseBtn).not.toContain('disabled=""');

    const src = fs.readFileSync(
      path.resolve('src/app/components/catalog/CatalogCartDrawer.tsx'),
      'utf8',
    );
    expect(src).toMatch(/disabled=\{submittingOrder\}[\s\S]{0,120}if\s*\(!submittingOrder\)\s*onClose\(\)/);
  });

  it('Rodada 3: residuais dos lotes 3/3b preservam hex exatos e invariância light/dark', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const darkBlock = css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    const invariantTokens: Array<[string, string]> = [
      ['--store-preview-bg', '#fff8f7'],
      ['--store-preview-fg', '#221a1a'],
      ['--store-preview-primary', '#613d3e'],
      ['--store-orders-cta-bg', '#613d3e'],
      ['--store-orders-cta-hover', '#4a2e2f'],
      ['--pricing-deposit-badge-bg', '#fef3c7'],
      ['--pricing-deposit-badge-fg', '#92400e'],
      ['--brand-instagram', '#E1306C'],
      ['--catalog-whatsapp-bg', '#10B981'],
      ['--catalog-whatsapp-hover', '#059669'],
      ['--catalog-dark-surface-alt', '#261f22'],
    ];
    for (const [token, val] of invariantTokens) {
      expect(rootBlock).toContain(`${token}: ${val};`);
      expect(darkBlock).not.toContain(`${token}:`);
    }

    const customSrc = fs.readFileSync(path.resolve('src/app/pages/StoreCustomization.tsx'), 'utf8');
    expect(customSrc).toContain('bg-store-preview-bg text-store-preview-fg');
    expect((customSrc.match(/store-preview-primary/g) ?? []).length).toBe(7);

    const ordersSrc = fs.readFileSync(path.resolve('src/app/pages/StoreOrders.tsx'), 'utf8');
    expect((ordersSrc.match(/bg-store-orders-cta-bg hover:bg-store-orders-cta-hover text-white/g) ?? []).length).toBe(4);
    // Linha 984 já usava bg-primary na base develop (9d19df3f).
    expect((ordersSrc.match(/bg-primary hover:bg-primary\/90 text-primary-foreground/g) ?? []).length).toBe(1);

    const pricingSrc = fs.readFileSync(path.resolve('src/app/pages/ArtisanPricingPage.tsx'), 'utf8');
    expect(pricingSrc).toContain('bg-pricing-deposit-badge-bg text-pricing-deposit-badge-fg');
    // Linhas 1347 e 1423 já usavam bg-amber-100 text-amber-800 na base develop (9d19df3f).
    expect((pricingSrc.match(/bg-amber-100 text-amber-800/g) ?? []).length).toBe(2);

    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect(catalogSrc).not.toContain('pink-600');
    expect(catalogSrc).not.toContain('pink-400');
    expect((catalogSrc.match(/brand-instagram/g) ?? []).length).toBe(7);
    expect((catalogSrc.match(/bg-catalog-whatsapp-bg/g) ?? []).length).toBe(3);
    expect((catalogSrc.match(/hover:bg-catalog-whatsapp-hover/g) ?? []).length).toBe(2);
    expect((catalogSrc.match(/dark:bg-catalog-dark-surface-alt\/80/g) ?? []).length).toBe(4);
  });

  it('Rodada 4: TW4/OKLCH, alphas empilhados (--card/--muted) e tokens invariantes em todos os componentes', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const darkBlock = css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    const round4Invariant: Array<[string, string]> = [
      ['--catalog-floating-whatsapp-bg', '#25D366'],
      ['--catalog-floating-whatsapp-hover', '#1EBE5D'],
      ['--catalog-card-solid', '#1f191b'],
      ['--catalog-chip-bg', '#2b2225'],
      ['--catalog-chip-hover', '#34292d'],
      ['--catalog-chip-ink', '#e8e0e3'],
      ['--catalog-sun-icon', '#fbbf24'],
    ];
    for (const [token, val] of round4Invariant) {
      expect(rootBlock).toContain(`${token}: ${val};`);
      expect(darkBlock).not.toContain(`${token}:`);
    }

    const cartSrc = fs.readFileSync(path.resolve('src/app/components/catalog/CatalogCartDrawer.tsx'), 'utf8');
    expect(cartSrc).toContain('bg-catalog-whatsapp-bg hover:bg-catalog-whatsapp-hover');
    expect(cartSrc).not.toContain('bg-emerald-600 hover:bg-emerald-700');

    const successSrc = fs.readFileSync(path.resolve('src/app/components/catalog/CatalogOrderSuccessModal.tsx'), 'utf8');
    expect(successSrc).toContain('bg-catalog-whatsapp-bg hover:bg-catalog-whatsapp-hover');
    expect(successSrc).not.toContain('bg-emerald-600 hover:bg-emerald-700');

    const floatingSrc = fs.readFileSync(path.resolve('src/app/components/catalog/CatalogFloatingWhatsApp.tsx'), 'utf8');
    expect(floatingSrc).toContain('bg-catalog-floating-whatsapp-bg hover:bg-catalog-floating-whatsapp-hover');
    expect(floatingSrc).toContain('ring-white/60 dark:ring-catalog-dark-inset-bg/60');
    expect(floatingSrc).toContain('border-white dark:border-catalog-dark-inset-bg');
    expect(floatingSrc).not.toContain('bg-emerald-600');

    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect((catalogSrc.match(/dark:bg-catalog-card-solid\/(?:50|70|80|85|90)/g) ?? []).length).toBe(13);
    expect(catalogSrc).not.toMatch(/dark:bg-card\/(?:50|70|80|85|90)/);
    expect((catalogSrc.match(/dark:bg-catalog-chip-bg\/80/g) ?? []).length).toBe(3);
    expect((catalogSrc.match(/dark:hover:bg-catalog-chip-hover/g) ?? []).length).toBe(3);
    expect(catalogSrc).toContain('dark:hover:bg-catalog-chip-bg');
    expect(catalogSrc).toContain('text-catalog-muted-ink-light dark:text-catalog-chip-ink');
    expect(catalogSrc).not.toContain('dark:bg-muted/80');
    expect(catalogSrc).not.toContain('dark:hover:bg-muted');
    expect(catalogSrc).toContain('text-catalog-sun-icon');
    // Linhas 1306, 1436, 1617 e 2416 já usavam dark:text-amber-400 na base develop (9d19df3f).
    expect((catalogSrc.match(/text-amber-400/g) ?? []).length).toBe(4);

    const contactSrc = fs.readFileSync(path.resolve('src/app/components/store-customization/StoreContactTab.tsx'), 'utf8');
    expect(contactSrc).toContain('text-brand-instagram');
    expect(contactSrc).not.toContain('pink-600');

    const identitySrc = fs.readFileSync(path.resolve('src/app/components/store-customization/StoreIdentityTab.tsx'), 'utf8');
    expect(identitySrc).toContain('bg-store-preview-primary text-white');
    // Linha 147 já usava bg-primary text-primary-foreground na base develop (9d19df3f).
    expect((identitySrc.match(/bg-primary text-primary-foreground/g) ?? []).length).toBe(1);

    const productsSrc = fs.readFileSync(path.resolve('src/app/pages/StoreProducts.tsx'), 'utf8');
    expect((productsSrc.match(/bg-store-preview-primary text-white/g) ?? []).length).toBe(2);
    // Linhas 370, 769 e 908 já usavam bg-primary text-primary-foreground na base develop (9d19df3f).
    expect((productsSrc.match(/bg-primary text-primary-foreground/g) ?? []).length).toBe(3);
  });

  it('Rodada 5: restaura classes exatas da base no botão Concluir e no rodapé do CartDrawer', () => {
    const successHtml = renderToStaticMarkup(
      <CatalogOrderSuccessModal
        orderInfo={{ orderCode: 'LUI-123', whatsappUrl: 'https://wa.me/5511999990000' }}
        onClose={vi.fn()}
        onClearAndFinish={vi.fn()}
      />,
    );
    expect(successHtml).toContain(
      'bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200',
    );
    expect(successHtml).not.toContain('bg-muted hover:bg-muted/80');

    const cartHtml = renderToStaticMarkup(
      <CatalogCartDrawer
        isOpen={true}
        onClose={vi.fn()}
        cart={[sampleCartItem as any]}
        onUpdateQuantity={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearCart={vi.fn()}
        onUpdateCustomName={vi.fn()}
        customerNotes=""
        onUpdateCustomerNotes={vi.fn()}
        businessInfo={{}}
        subtotal={90}
        submittingOrder={false}
        onSendToWhatsApp={vi.fn()}
      />,
    );
    expect(cartHtml).toContain(
      'bg-white/95 dark:bg-catalog-dark-inset-bg/95 border-t border-stone-200/80 dark:border-stone-800',
    );
    expect(cartHtml).not.toContain('bg-background/95 border-t border-glass-border');
  });

  it('Rodada 6 (Codex P2 PR #442): preserva cores, alphas e bordas exatas das superfícies de CartDrawer e SuccessModal', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const darkBlock = css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    const round6Invariant: Array<[string, string]> = [
      ['--catalog-drawer-bg', '#fff8f7'],
      ['--catalog-dark-inset-bg', '#161214'],
    ];
    for (const [token, val] of round6Invariant) {
      expect(rootBlock).toContain(`${token}: ${val};`);
      expect(darkBlock).not.toContain(`${token}:`);
      expect(css).toContain(`--color-${token.slice(2)}: var(${token});`);
    }

    // Tokens já existentes reutilizados (prova de valor invariante)
    expect(rootBlock).toContain('--catalog-card-solid: #1f191b;');
    expect(darkBlock).not.toContain('--catalog-card-solid:');
    expect(rootBlock).toContain('--catalog-dark-surface-alt: #261f22;');
    expect(darkBlock).not.toContain('--catalog-dark-surface-alt:');
    expect(rootBlock).toContain('--catalog-dark-border-tint: #ebcdcd;');
    expect(darkBlock).not.toContain('--catalog-dark-border-tint:');

    const cartHtml = renderToStaticMarkup(
      <CatalogCartDrawer
        isOpen={true}
        onClose={vi.fn()}
        cart={[sampleCartItem as any]}
        onUpdateQuantity={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearCart={vi.fn()}
        onUpdateCustomName={vi.fn()}
        customerNotes=""
        onUpdateCustomerNotes={vi.fn()}
        businessInfo={{ pixDiscountText: '5% no PIX', minOrderAmount: 50 }}
        subtotal={90}
        submittingOrder={false}
        onSendToWhatsApp={vi.fn()}
      />,
    );

    // Casca do drawer: #fff8f7 light / #1f191b dark + bordas originais
    expect(cartHtml).toContain(
      'bg-catalog-drawer-bg dark:bg-catalog-card-solid border-t sm:border-t-0 sm:border-l border-stone-200/80 dark:border-stone-800',
    );
    // Header
    expect(cartHtml).toContain('border-b border-stone-200/60 dark:border-catalog-dark-border-tint/10');
    // Card de item do carrinho: branco 80% light / #261f22 sólido dark
    expect(cartHtml).toContain(
      'bg-white/80 dark:bg-catalog-dark-surface-alt border border-stone-200/70 dark:border-catalog-dark-border-tint/10',
    );
    expect(cartHtml).not.toContain('bg-card border border-glass-border');
    // Miniatura, botão remover e controle de quantidade
    expect(cartHtml).toContain('border border-white/60 shrink-0');
    expect(cartHtml).toContain(
      'text-red-500 hover:text-red-700 p-1.5 hover:bg-red-50 dark:hover:bg-red-950/30',
    );
    expect(cartHtml).toContain(
      'bg-stone-100 dark:bg-catalog-dark-inset-bg rounded-lg p-0.5 border border-stone-200 dark:border-stone-700',
    );
    // Campo de personalização: branco sólido light / #161214 sólido dark + focus ring original
    expect(cartHtml).toContain(
      'bg-white dark:bg-catalog-dark-inset-bg border border-stone-200 dark:border-stone-700 text-catalog-ink-light dark:text-catalog-ink-dark focus:outline-none focus:ring-1 focus:ring-[var(--store-primary,#613d3e)]',
    );
    // Textarea de observações: branco sólido light / #261f22 sólido dark + focus ring original
    expect(cartHtml).toContain(
      'bg-white dark:bg-catalog-dark-surface-alt border border-stone-200 dark:border-stone-700 text-catalog-ink-light dark:text-catalog-ink-dark focus:outline-none focus:ring-1 focus:ring-[var(--store-primary,#613d3e)]',
    );
    expect(cartHtml).not.toContain('bg-input-background');
    // Textos e botões de fechar/quantidade
    expect(cartHtml).toContain('hover:bg-stone-200 dark:hover:bg-stone-800 text-stone-500');
    expect(cartHtml).toContain('text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-800');

    const emptyCartHtml = renderToStaticMarkup(
      <CatalogCartDrawer
        isOpen={true}
        onClose={vi.fn()}
        cart={[]}
        onUpdateQuantity={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearCart={vi.fn()}
        onUpdateCustomName={vi.fn()}
        customerNotes=""
        onUpdateCustomerNotes={vi.fn()}
        businessInfo={{}}
        subtotal={0}
        submittingOrder={false}
        onSendToWhatsApp={vi.fn()}
      />,
    );
    expect(emptyCartHtml).toContain('text-stone-400 space-y-2');
    expect(emptyCartHtml).toContain('text-sm font-semibold text-stone-600 dark:text-stone-300');

    // Superfície irmã: CatalogOrderSuccessModal
    const successHtml = renderToStaticMarkup(
      <CatalogOrderSuccessModal
        orderInfo={{ orderCode: 'LUI-123', whatsappUrl: 'https://wa.me/5511999990000' }}
        onClose={vi.fn()}
        onClearAndFinish={vi.fn()}
      />,
    );
    expect(successHtml).toContain(
      'bg-white dark:bg-catalog-card-solid rounded-3xl max-w-md w-full p-6 shadow-2xl border border-stone-200/80 dark:border-catalog-dark-border-tint/20',
    );
    expect(successHtml).toContain(
      'text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800',
    );
    expect(successHtml).toContain('text-xl font-black text-stone-900 dark:text-stone-100');
    expect(successHtml).toContain(
      'bg-stone-50 dark:bg-stone-900/50 border border-stone-200/60 dark:border-stone-800 text-left space-y-1.5 text-xs text-stone-600 dark:text-stone-300',
    );
    expect(successHtml).toContain('font-semibold text-stone-800 dark:text-stone-200');
    expect(successHtml).toContain('text-stone-400 hover:text-stone-600 dark:hover:text-stone-300');
    expect(successHtml).not.toContain('border-glass-border');
  });

  it('Rodada 7 (Codex P1 PR #442 + varredura exaustiva): tooltip WhatsApp, rings de PublicCatalog e fallback de StoreCustomization', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const darkBlock = css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    expect(rootBlock).toContain('--catalog-card-solid: #1f191b;');
    expect(darkBlock).not.toContain('--catalog-card-solid:');
    expect(rootBlock).toContain('--catalog-dark-border-tint: #ebcdcd;');
    expect(darkBlock).not.toContain('--catalog-dark-border-tint:');
    expect(darkBlock).toContain('--primary: #f4b7b9;');
    expect(darkBlock).toContain('--ring: #d8bfd1;');

    // Achado 1 (P1): tooltip do botão flutuante de WhatsApp
    const floatingHtml = renderToStaticMarkup(
      <CatalogFloatingWhatsApp
        businessInfo={{
          showFloatingWhatsApp: true,
          whatsapp: '11999990000',
          name: 'Luisices',
          floatingWhatsAppText: 'Fale conosco agora',
        }}
      />,
    );
    expect(floatingHtml).toContain(
      'bg-white dark:bg-catalog-card-solid border border-stone-200/80 dark:border-catalog-dark-border-tint/20 shadow-lg text-xs font-semibold text-stone-800 dark:text-stone-200',
    );
    expect(floatingHtml).not.toContain('bg-card border border-glass-border');

    // Achado 2 (P1): ring no dark em PublicCatalog (:1504 e :1793) — invariante em temas customizados (R8)
    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect(catalogSrc).toContain('dark:focus:ring-catalog-accent-dark/30');
    expect(catalogSrc).toContain('dark:ring-catalog-accent-dark/30');
    expect(catalogSrc).not.toContain('dark:focus:ring-ring/30');
    expect(catalogSrc).not.toContain('dark:ring-ring/30');

    // Achado irmão da varredura exaustiva: StoreCustomization.tsx:2069
    const customSrc = fs.readFileSync(path.resolve('src/app/pages/StoreCustomization.tsx'), 'utf8');
    expect(customSrc).toContain(
      '[background-image:var(--banner-fallback-gradient-light)] overflow-hidden flex items-center justify-center text-stone-400',
    );
    expect(customSrc).not.toContain(
      '[background-image:var(--banner-fallback-gradient-light)] overflow-hidden flex items-center justify-center text-muted-foreground',
    );
  });

  it('Rodada 8 (Codex P1 PR #442): tokens invariantes preservam acentos #613d3e/#f4b7b9 em todos os blocos de tema', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    const themeBlocks = [
      css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
      css.match(/\.rose-atelier,\s*\[data-theme="rose-atelier"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
      css.match(/\.deep-ocean,\s*\[data-theme="deep-ocean"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
      css.match(/\.forest-glow,\s*\[data-theme="forest-glow"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
      css.match(/\.sunset-amber,\s*\[data-theme="sunset-amber"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
    ];

    const invariantAccentTokens: Array<[string, string]> = [
      ['--catalog-accent-light', '#613d3e'],
      ['--catalog-accent-dark', '#f4b7b9'],
    ];

    for (const [token, val] of invariantAccentTokens) {
      expect(rootBlock).toContain(`${token}: ${val};`);
      expect(css).toContain(`--color-${token.slice(2)}: var(${token});`);
      for (const block of themeBlocks) {
        expect(block).not.toContain(`${token}:`);
      }
    }

    const ordersSrc = fs.readFileSync(path.resolve('src/app/pages/StoreOrders.tsx'), 'utf8');
    expect(
      (ordersSrc.match(/text-catalog-accent-light dark:text-catalog-accent-dark/g) ?? []).length,
    ).toBe(6);
    expect(ordersSrc).not.toContain('text-primary ');
    // Linha 927 já usava text-primary na base develop (9d19df3f) e deve permanecer intacta.
    expect((ordersSrc.match(/text-primary(?![a-z-])/g) ?? []).length).toBe(1);
    // Linha 984 já usava bg-primary na base develop (9d19df3f) e deve permanecer intacta.
    expect((ordersSrc.match(/bg-primary hover:bg-primary\/90 text-primary-foreground/g) ?? []).length).toBe(1);

    const productDialogSrc = fs.readFileSync(
      path.resolve('src/app/components/store/StoreProductDialog.tsx'),
      'utf8',
    );
    expect(productDialogSrc).toContain(
      '<Sparkles size={13} className="text-catalog-accent-light dark:text-catalog-accent-dark" />',
    );
    expect(productDialogSrc).not.toContain('<Sparkles size={13} className="text-primary" />');
    expect(productDialogSrc).toContain('<fieldset disabled={saving}');
    expect(productDialogSrc).toContain('disabled={saving} onClick={() => onOpenChange(false)}>Cancelar</Button>');
    expect(productDialogSrc).toContain('const canManageStorePhotos =');
    expect(productDialogSrc).toContain('disabled={saving || !canManageStorePhotos}');

    const cartSrc = fs.readFileSync(
      path.resolve('src/app/components/catalog/CatalogCartDrawer.tsx'),
      'utf8',
    );
    expect(cartSrc).not.toContain('dark:text-primary');
    expect(cartSrc).not.toContain('dark:bg-primary/15');
    expect((cartSrc.match(/dark:text-catalog-accent-dark/g) ?? []).length).toBe(3);
    expect(cartSrc).toContain('dark:bg-catalog-accent-dark/15');

    const successSrc = fs.readFileSync(
      path.resolve('src/app/components/catalog/CatalogOrderSuccessModal.tsx'),
      'utf8',
    );
    expect(successSrc).not.toContain('dark:text-primary');
    expect(successSrc).not.toContain('dark:bg-primary/15');
    expect(successSrc).toContain('dark:bg-catalog-accent-dark/15');
    expect(successSrc).toContain('dark:text-catalog-accent-dark');
  });

  it('Rodada 9 (Famílias A–D): resolve todos os tokens invariantes em todos os 6 blocos de tema sem override', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

    const allAltThemeBlocks = [
      ['.dark', css.match(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''],
      ['.rose-atelier', css.match(/\.rose-atelier,\s*\[data-theme="rose-atelier"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''],
      ['.deep-ocean', css.match(/\.deep-ocean,\s*\[data-theme="deep-ocean"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''],
      ['.forest-glow', css.match(/\.forest-glow,\s*\[data-theme="forest-glow"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''],
      ['.sunset-amber', css.match(/\.sunset-amber,\s*\[data-theme="sunset-amber"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''],
    ] as const;

    const r9InvariantTokens: Array<[string, string, boolean]> = [
      ['--catalog-accent-light', '#613d3e', true],
      ['--catalog-accent-dark', '#f4b7b9', true],
      ['--catalog-accent-dark-foreground', '#4c2527', true],
      ['--catalog-drawer-bg', '#fff8f7', true],
      ['--catalog-dark-inset-bg', '#161214', true],
      ['--catalog-ink-light', '#221a1a', true],
      ['--catalog-ink-dark', '#e8e0e3', true],
      ['--catalog-muted-ink-light', '#504444', true],
      ['--catalog-muted-ink-dark', '#c9c0b8', true],
      ['--catalog-orb-blush-dark', '#5b3234', true],
      ['--catalog-orb-lavender-dark', '#28192d', true],
      ['--catalog-orb-blue-dark', '#121c20', true],
      ['--catalog-dark-panel-dark', '#1a1618', true],
      ['--banner-fallback-gradient-light', 'linear-gradient(to right, #fceee9, #f7d6d0, #ede7f6)', false],
      ['--banner-fallback-gradient-dark', 'linear-gradient(to right, #2a1a1f, #3d2429, #1d1624)', false],
    ];

    for (const [token, expectedValue, needsThemeMap] of r9InvariantTokens) {
      expect(rootBlock).toContain(`${token}: ${expectedValue};`);
      if (needsThemeMap) {
        expect(css).toContain(`--color-${token.slice(2)}: var(${token});`);
      }
      for (const [themeName, block] of allAltThemeBlocks) {
        expect(block, `${token} não deve ser sobrescrito em ${themeName}`).not.toContain(`${token}:`);
      }
    }

    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    // Família A: zero dark:*-primary / dark:text-primary-foreground remanescente
    expect(catalogSrc).not.toMatch(/dark:(?:text|bg|border|ring|focus:ring|hover:bg|group-hover:text)-primary(?:-foreground)?/);
    // Família B: zero dark:bg-background / dark:from-background remanescente e pares light/dark preservados
    expect(catalogSrc).not.toMatch(/dark:(?:bg|from)-background/);
    expect(catalogSrc).not.toContain('bg-background"');
    expect((catalogSrc.match(/bg-catalog-drawer-bg dark:bg-catalog-dark-inset-bg/g) ?? []).length).toBe(2);
    expect((catalogSrc.match(/from-catalog-drawer-bg dark:from-catalog-dark-inset-bg/g) ?? []).length).toBe(1);
    // Família C: zero text-foreground / text-muted-foreground nos usos que tinham hex fixo
    expect(catalogSrc).toContain('text-catalog-ink-light dark:text-catalog-ink-dark');
    expect(catalogSrc).toContain('text-catalog-muted-ink-light dark:text-catalog-muted-ink-dark');
    // Família D: orbes e painéis com variante dark invariante (sem conflito em :2716)
    expect((catalogSrc.match(/bg-catalog-orb-blush dark:bg-catalog-orb-blush-dark/g) ?? []).length).toBe(2);
    expect((catalogSrc.match(/bg-catalog-orb-lavender dark:bg-catalog-orb-lavender-dark/g) ?? []).length).toBe(2);
    expect((catalogSrc.match(/bg-catalog-orb-blue dark:bg-catalog-orb-blue-dark/g) ?? []).length).toBe(2);
    expect((catalogSrc.match(/bg-catalog-dark-panel\/95 dark:bg-catalog-dark-panel-dark\/95/g) ?? []).length).toBe(1);
    expect((catalogSrc.match(/bg-catalog-dark-panel\/95 dark:bg-catalog-dark-inset-bg\/98/g) ?? []).length).toBe(1);
    expect(catalogSrc).not.toContain('dark:bg-catalog-dark-panel-dark/95 dark:bg-catalog-dark-inset-bg/98');

    const cartSrc = fs.readFileSync(path.resolve('src/app/components/catalog/CatalogCartDrawer.tsx'), 'utf8');
    expect(cartSrc).not.toContain('dark:bg-background/95');
    expect(cartSrc).not.toContain('text-foreground');

    const floatingSrc = fs.readFileSync(path.resolve('src/app/components/catalog/CatalogFloatingWhatsApp.tsx'), 'utf8');
    expect(floatingSrc).not.toContain('dark:ring-background/60');
    expect(floatingSrc).not.toContain('dark:border-background');

    const bannerSrc = fs.readFileSync(path.resolve('src/app/components/catalog/BannerCarousel.tsx'), 'utf8');
    expect(
      (bannerSrc.match(/\[background-image:var\(--banner-fallback-gradient-light\)\] dark:\[background-image:var\(--banner-fallback-gradient-dark\)\]/g) ?? []).length,
    ).toBe(0);
  });
});
