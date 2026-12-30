import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CatalogCartDrawer } from '../../src/app/components/catalog/CatalogCartDrawer';
import '../../src/styles/index.css';

function CartDrawerFixture() {
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [isOpen, setIsOpen] = useState(true);
  const [customerNotes, setCustomerNotes] = useState('');

  React.useEffect(() => {
    const finishOrder = () => setSubmittingOrder(false);
    window.addEventListener('fixture:finish-order', finishOrder);
    return () => window.removeEventListener('fixture:finish-order', finishOrder);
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
    </>
  );
}

createRoot(document.getElementById('root')!).render(<CartDrawerFixture />);
