import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CatalogCartDrawer } from '../../src/app/components/catalog/CatalogCartDrawer';
import { CatalogOrderSuccessModal } from '../../src/app/components/catalog/CatalogOrderSuccessModal';
import { CatalogProductPreviewModal } from '../../src/app/components/catalog/CatalogProductPreviewModal';

const HARDCODED_HEX_CLASS = /(?:bg|text|border|ring|from|to|via|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]/;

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

describe('Design System — Lote 1 (fail-first: contraste dark, diálogos acessíveis e tokens)', () => {
  it('theme.css não sobrescreve .text-foreground/.text-card-foreground/.text-muted-foreground com hex fixo em html.dark', () => {
    const css = fs.readFileSync(path.resolve('src/styles/theme.css'), 'utf8');
    expect(css).not.toMatch(/html\.dark\s+\.text-foreground/);
    expect(css).not.toMatch(/html\.dark\s+\.text-card-foreground/);
    expect(css).not.toMatch(/html\.dark\s+\.text-muted-foreground/);
  });

  it('CatalogCartDrawer expõe role=dialog, aria-modal, aria-labelledby válido, aria-label no remover e sem hex/rounded-none', () => {
    const html = renderToStaticMarkup(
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

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const labelledByMatch = html.match(/aria-labelledby="([^"]+)"/);
    expect(labelledByMatch).not.toBeNull();
    expect(html).toContain(`id="${labelledByMatch![1]}"`);
    expect(html).toContain('aria-label="Remover item"');
    expect(html).not.toMatch(HARDCODED_HEX_CLASS);
    expect(html).not.toContain('rounded-none');
    expect(html).toContain('env(safe-area-inset-bottom)');
  });

  it('CatalogOrderSuccessModal expõe role=dialog, aria-modal, aria-labelledby válido, aria-label no fechar e sem hex', () => {
    const html = renderToStaticMarkup(
      <CatalogOrderSuccessModal
        orderInfo={{ orderCode: 'LUI-123', whatsappUrl: 'https://wa.me/5511999990000' }}
        onClose={vi.fn()}
        onClearAndFinish={vi.fn()}
      />,
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const labelledByMatch = html.match(/aria-labelledby="([^"]+)"/);
    expect(labelledByMatch).not.toBeNull();
    expect(html).toContain(`id="${labelledByMatch![1]}"`);
    expect(html).toContain('aria-label="Fechar"');
    expect(html).not.toMatch(HARDCODED_HEX_CLASS);
  });

  it('CatalogProductPreviewModal expõe role=dialog, aria-modal e aria-labelledby válido', () => {
    const html = renderToStaticMarkup(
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

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const labelledByMatch = html.match(/aria-labelledby="([^"]+)"/);
    expect(labelledByMatch).not.toBeNull();
    expect(html).toContain(`id="${labelledByMatch![1]}"`);
  });

  it('CatalogCartDrawer bloqueia fechamento por Escape quando confirmação de limpeza ou envio estão ativos', () => {
    const src = fs.readFileSync(
      path.resolve('src/app/components/catalog/CatalogCartDrawer.tsx'),
      'utf8',
    );
    expect(src).toContain('useCatalogDialogA11y');
    expect(src).toMatch(/!isClearConfirmationOpen\s*&&\s*!submittingOrder/);
  });
});
