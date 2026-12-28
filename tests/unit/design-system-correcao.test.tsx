import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CatalogCartDrawer } from '../../src/app/components/catalog/CatalogCartDrawer';
import { CatalogOrderSuccessModal } from '../../src/app/components/catalog/CatalogOrderSuccessModal';
import { CatalogProductPreviewModal } from '../../src/app/components/catalog/CatalogProductPreviewModal';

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
    expect(bannerSrc).toContain('[background-image:var(--banner-fallback-gradient)]');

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
    const previewHtml = renderToStaticMarkup(
      <CatalogProductPreviewModal
        product={sampleCartItem.product as any}
        onClose={vi.fn()}
        previewCustomName=""
        setPreviewCustomName={vi.fn()}
        businessInfo={{ name: 'Luisices', whatsapp: '11999990000' }}
        enableOnlineOrders={true}
        onAddToCart={vi.fn()}
      />,
    );

    expect(cartHtml).toContain('var(--store-primary,#613d3e)');
    expect(successHtml).toContain('var(--store-primary,#613d3e)');
    expect(previewHtml).not.toContain('var(--store-primary');
    expect(previewHtml).toContain('bg-primary/10 text-primary border border-primary/20');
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
    expect(floatingSrc).toContain('ring-white/60 dark:ring-background/60');
    expect(floatingSrc).toContain('border-white dark:border-background');
    expect(floatingSrc).not.toContain('bg-emerald-600');

    const catalogSrc = fs.readFileSync(path.resolve('src/app/pages/PublicCatalog.tsx'), 'utf8');
    expect((catalogSrc.match(/dark:bg-catalog-card-solid\/(?:50|70|80|85|90)/g) ?? []).length).toBe(13);
    expect(catalogSrc).not.toMatch(/dark:bg-card\/(?:50|70|80|85|90)/);
    expect((catalogSrc.match(/dark:bg-catalog-chip-bg\/80/g) ?? []).length).toBe(3);
    expect((catalogSrc.match(/dark:hover:bg-catalog-chip-hover/g) ?? []).length).toBe(3);
    expect(catalogSrc).toContain('dark:hover:bg-catalog-chip-bg');
    expect(catalogSrc).toContain('text-muted-foreground dark:text-catalog-chip-ink');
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
      'bg-white/95 dark:bg-background/95 border-t border-stone-200/80 dark:border-stone-800',
    );
    expect(cartHtml).not.toContain('bg-background/95 border-t border-glass-border');
  });
});
