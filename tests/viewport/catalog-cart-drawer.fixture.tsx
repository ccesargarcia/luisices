import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CatalogCartDrawer } from '../../src/app/components/catalog/CatalogCartDrawer';
import { CatalogOrderSuccessModal } from '../../src/app/components/catalog/CatalogOrderSuccessModal';
import '../../src/styles/index.css';

function CartDrawerFixture() {
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [isOpen, setIsOpen] = useState(true);
  const [customerNotes, setCustomerNotes] = useState('');
  const [orderInfo, setOrderInfo] = useState<{ orderCode: string; whatsappUrl: string } | null>(null);

  React.useEffect(() => {
    const finishOrder = () => setSubmittingOrder(false);
    const showSuccess = () => setOrderInfo({ orderCode: 'LZ-TEST-1', whatsappUrl: 'https://wa.me/5511999999999' });
    window.addEventListener('fixture:finish-order', finishOrder);
    window.addEventListener('fixture:show-success', showSuccess);
    return () => {
      window.removeEventListener('fixture:finish-order', finishOrder);
      window.removeEventListener('fixture:show-success', showSuccess);
    };
  }, []);

  return (
    <>
      <CatalogCartDrawer
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        cart={[{
          id: 'fixture-cart-item',
          quantity: 1,
          product: {
            id: 'fixture-product',
            name: 'Produto de teste',
            category: 'Papelaria artesanal',
            price: 84.5,
            leadTimeDays: 5,
            isCustomizable: false,
          },
        }] as any}
        onUpdateQuantity={() => {}}
        onRemoveItem={() => {}}
        onClearCart={() => {}}
        onUpdateCustomName={() => {}}
        customerNotes={customerNotes}
        onUpdateCustomerNotes={setCustomerNotes}
        businessInfo={{}}
        subtotal={84.5}
        submittingOrder={submittingOrder}
        onSendToWhatsApp={() => setSubmittingOrder(true)}
      />
      <CatalogOrderSuccessModal
        orderInfo={orderInfo}
        onClose={() => setOrderInfo(null)}
        onClearAndFinish={() => {
          setOrderInfo(null);
          setIsOpen(false);
        }}
      />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<CartDrawerFixture />);
