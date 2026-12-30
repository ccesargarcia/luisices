import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { CatalogProductPreviewModal } from '../../src/app/components/catalog/CatalogProductPreviewModal';
import type { CatalogProduct } from '../../src/app/pages/PublicCatalog';
import '../../src/styles/index.css';

const PRODUCT: CatalogProduct = {
  id: 'preview-long-product',
  name: 'Caderno artesanal personalizado com descrição extensa',
  category: 'Papelaria artesanal',
  price: 84.5,
  imageUrl: 'https://example.com/caderno.jpg',
  description: Array.from({ length: 18 }, (_, index) =>
    `Parágrafo ${index + 1}: encadernação artesanal, papéis selecionados e acabamento cuidadoso para a sua encomenda.`,
  ).join('\n\n'),
  leadTimeDays: 12,
  isCustomizable: true,
  active: true,
};

const OTHER_PRODUCT: CatalogProduct = {
  ...PRODUCT,
  id: 'preview-other-product',
  name: 'Produto atualizado da lojinha',
  description: 'Descrição curta do produto atualizado.',
};

const BASIC_PRODUCT: CatalogProduct = {
  ...OTHER_PRODUCT,
  id: 'preview-basic-product',
  name: 'Produto sem personalização',
  isCustomizable: false,
};

declare global {
  interface Window {
    __previewClipboardValue?: string;
    __previewRejectClipboard?: boolean;
  }
}

Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async (value: string) => {
      if (window.__previewRejectClipboard) throw new Error('clipboard denied');
      window.__previewClipboardValue = value;
    },
  },
});

function Fixture() {
  const [selectedProduct, setSelectedProduct] = useState<CatalogProduct | null>(null);
  const [customName, setCustomName] = useState('Nome inicial');
  const [closeCount, setCloseCount] = useState(0);
  const [added, setAdded] = useState('');
  const [styleRevision, setStyleRevision] = useState(0);
  const [onlineOrdersEnabled, setOnlineOrdersEnabled] = useState(true);

  useEffect(() => {
    const changeProduct = () => setSelectedProduct(OTHER_PRODUCT);
    const changeBasicProduct = () => setSelectedProduct(BASIC_PRODUCT);
    const disableOnlineOrders = () => setOnlineOrdersEnabled(false);
    const changeStyle = () => setStyleRevision((value) => value + 1);
    window.addEventListener('preview:change-product', changeProduct);
    window.addEventListener('preview:change-basic-product', changeBasicProduct);
    window.addEventListener('preview:disable-online-orders', disableOnlineOrders);
    window.addEventListener('preview:change-style', changeStyle);
    return () => {
      window.removeEventListener('preview:change-product', changeProduct);
      window.removeEventListener('preview:change-basic-product', changeBasicProduct);
      window.removeEventListener('preview:disable-online-orders', disableOnlineOrders);
      window.removeEventListener('preview:change-style', changeStyle);
    };
  }, []);

  const buttonStyle = {
    '--store-primary': styleRevision === 0 ? 'rgb(18, 52, 86)' : 'rgb(124, 58, 237)',
    '--btn-bg': 'var(--store-primary)',
    '--btn-text': 'rgb(255, 255, 255)',
    '--btn-border': styleRevision === 0 ? 'rgb(18, 52, 86)' : 'rgb(124, 58, 237)',
    '--btn-radius': styleRevision === 0 ? '24px' : '8px',
  } as React.CSSProperties;

  return (
    <>
    <main className="min-h-screen p-4">
      <button type="button" onClick={() => setSelectedProduct(PRODUCT)}>Abrir prévia</button>
      <output data-testid="fixture-state">{`close:${closeCount};added:${added}`}</output>
      <CatalogProductPreviewModal
        product={selectedProduct}
        onClose={() => {
          setCloseCount((count) => count + 1);
          setSelectedProduct(null);
        }}
        previewCustomName={customName}
        setPreviewCustomName={setCustomName}
        businessInfo={{ name: 'Luisices', whatsapp: '11999990000' }}
        enableOnlineOrders={onlineOrdersEnabled}
        buttonStyle={buttonStyle}
        onAddToCart={(product, name) => {
          setAdded(`${product.id}:${name ?? ''}`);
          setSelectedProduct(null);
        }}
      />
    </main>
    <Toaster />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
