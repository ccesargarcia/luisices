import React, { useEffect, useId, useRef } from 'react';
import { X, Tag, Clock, ShoppingBag, MessageCircle, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatCurrency } from '../../utils/currency';
import { buildProductStoreUrl, buildWhatsAppProductShareUrl } from '../../utils/productSharing';
import { FormattedDescription } from '../FormattedDescription';
import {
  normalizePhoneForWhatsApp,
  generateProductInquiryWhatsAppMessage,
} from '../../utils/whatsapp';
import type { CatalogProduct } from '../../pages/PublicCatalog';
import { CatalogProductImage } from './CatalogProductImage';
import {
  ResponsiveDialog,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
} from '../ui/responsive-dialog';

export interface CatalogProductPreviewModalProps {
  product: CatalogProduct | null;
  onClose: () => void;
  previewCustomName: string;
  setPreviewCustomName: (name: string) => void;
  businessInfo: {
    name: string;
    whatsapp?: string;
    [key: string]: any;
  };
  enableOnlineOrders: boolean;
  buttonStyle: React.CSSProperties;
  manageHistory?: boolean;
  returnFocusTo?: HTMLElement | null;
  onAddToCart: (product: CatalogProduct, customName?: string) => void;
}

export function CatalogProductPreviewModal({
  product,
  onClose,
  previewCustomName,
  setPreviewCustomName,
  businessInfo,
  enableOnlineOrders,
  buttonStyle,
  manageHistory = true,
  returnFocusTo,
  onAddToCart,
}: CatalogProductPreviewModalProps) {
  const titleId = useId();
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const dialogElementRef = useRef<HTMLElement | null>(null);
  const triggerKindRef = useRef<string | undefined>(returnFocusTo?.dataset.catalogProductTriggerKind);
  const productIdRef = useRef(product?.id);
  const shouldPreserveExternalFocus = () => {
    const activeElement = document.activeElement;
    return activeElement instanceof HTMLElement
      && activeElement !== document.body
      && activeElement !== document.documentElement
      && !dialogElementRef.current?.contains(activeElement);
  };
  productIdRef.current = product?.id;
  triggerKindRef.current = returnFocusTo?.dataset.catalogProductTriggerKind ?? triggerKindRef.current;
  const findProductTrigger = () => Array.from(document.querySelectorAll<HTMLElement>('[data-catalog-product-trigger]'))
    .find((element) => element.dataset.catalogProductTrigger === productIdRef.current
      && (!triggerKindRef.current || element.dataset.catalogProductTriggerKind === triggerKindRef.current));
  useEffect(() => {
    return () => {
      requestAnimationFrame(() => {
        // Opening the cart can happen in the same update that removes this
        // preview. In that case the cart owns focus and the preview must not
        // move it back to the product trigger.
        if (shouldPreserveExternalFocus()) {
          previousFocusRef.current = null;
          return;
        }
        const previous = previousFocusRef.current;
        const trigger = findProductTrigger();
        previousFocusRef.current = null;
        const target = previous?.isConnected ? previous : trigger;
        if (target?.isConnected) target.focus({ preventScroll: true });
      });
    };
  }, []);
  if (!product) return null;

  return (
    <ResponsiveDialog
      open={Boolean(product)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      manageHistory={manageHistory}
    >
      <ResponsiveDialogContent
        hideClose
        noPadding
        size="3xl"
        aria-modal="true"
        aria-labelledby={titleId}
        onOpenAutoFocus={(event) => {
          dialogElementRef.current = event.currentTarget as HTMLElement;
          previousFocusRef.current = returnFocusTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (shouldPreserveExternalFocus()) {
            previousFocusRef.current = null;
            return;
          }
          const previous = previousFocusRef.current;
          const trigger = findProductTrigger();
          previousFocusRef.current = null;
          const target = previous?.isConnected ? previous : trigger;
          if (target?.isConnected) target.focus({ preventScroll: true });
        }}
        style={buttonStyle}
        className="h-auto max-h-[90dvh] md:max-h-[85vh] md:flex md:flex-col md:overflow-hidden rounded-3xl bg-background backdrop-blur-none shadow-2xl p-0"
      >
        <div className="flex w-full flex-col md:flex-1 md:min-h-0 md:flex-row">

        {/* Coluna Esquerda (Desktop): Imagem */}
        <div className="relative h-40 md:h-auto md:w-1/2 bg-muted overflow-hidden shrink-0">
          <CatalogProductImage
            src={product.imageUrl}
            alt={product.name}
            className="w-full h-full object-cover"
          />
          <div className="absolute top-3 left-3 right-14 z-10 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const url = buildProductStoreUrl(product.id, product.name);
                try {
                  await navigator.clipboard.writeText(url);
                  toast.success('Link do produto copiado!');
                } catch {
                  toast.error('Não foi possível copiar o link.');
                }
              }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-foreground/80 px-3 py-1.5 text-xs font-semibold text-background backdrop-blur-xs transition-colors hover:bg-foreground cursor-pointer"
              aria-label="Copiar link do produto"
              title="Copiar link do produto"
            >
              <Share2 size={14} />
              <span>Copiar link</span>
            </button>
            <a
              href={buildWhatsAppProductShareUrl(product.id, product.name)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700"
              aria-label={`Compartilhar ${product.name} no WhatsApp`}
              title="Compartilhar no WhatsApp"
            >
              <MessageCircle size={14} />
              <span>WhatsApp</span>
            </a>
          </div>
          <ResponsiveDialogClose asChild>
            <button
              type="button"
              className="absolute top-3 right-3 z-10 flex size-11 items-center justify-center rounded-full bg-foreground/70 text-background backdrop-blur-xs transition-colors hover:bg-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              aria-label="Fechar prévia"
            >
              <X size={18} />
            </button>
          </ResponsiveDialogClose>
          {product.badge && (
            <span className="absolute bottom-3 left-3 px-3 py-1 rounded-md text-xs font-bold bg-primary/90 text-primary-foreground backdrop-blur-sm">
              {product.badge}
            </span>
          )}
        </div>

        {/* Coluna Direita (Desktop): Detalhes, Customização e Adição */}
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 sm:p-6 md:min-h-0 md:justify-between md:gap-0 md:overflow-hidden">
          <div
            data-testid="catalog-preview-details"
            className="space-y-3 md:flex-1 md:min-h-0 md:overflow-y-auto md:pr-1 md:overscroll-contain"
          >
            <div className="flex justify-between items-start gap-2">
              <div>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-primary/10 text-primary border border-primary/20 mb-1">
                  <Tag size={11} className="shrink-0" />
                  <span>{product.category || 'Geral'}</span>
                </span>
                <h3 id={titleId} className="text-base sm:text-xl font-extrabold text-foreground leading-snug">
                  {product.name}
                </h3>
              </div>
              <span className="text-base sm:text-xl font-extrabold text-primary tabular-nums shrink-0">
                {formatCurrency(product.price)}
              </span>
            </div>

            <div className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
              <FormattedDescription text={product.description} />
            </div>

            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-300 text-xs">
              <Clock size={14} className="shrink-0" />
              <span>Prazo de confecção: <strong>{product.leadTimeDays > 0 ? `até ${product.leadTimeDays} dias úteis` : 'Pronta entrega'}</strong></span>
            </div>

            {/* Campo de Personalização */}
            {product.isCustomizable && (
              <div className="space-y-1.5 pt-1">
                <label htmlFor={`${titleId}-custom-name`} className="block text-xs font-semibold text-foreground">
                  Nome ou tema para personalização:
                </label>
                <input
                  type="text"
                  id={`${titleId}-custom-name`}
                  placeholder="Ex: Nome da criança, idade ou tema desejado"
                  value={previewCustomName}
                  onChange={(e) => setPreviewCustomName(e.target.value)}
                  className="w-full px-3.5 py-2 text-base sm:text-xs rounded-xl bg-card border border-glass-border text-foreground focus:outline-none focus:ring-2 focus:ring-ring/30"
                />
                <p className="text-[10px] text-muted-foreground">
                  Você também poderá combinar mais detalhes da arte depois no WhatsApp.
                </p>
              </div>
            )}
          </div>

          {/* Ação de Adicionar ou Consulta direta via WhatsApp */}
          <div className="pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-0 border-t border-glass-border shrink-0 bg-background space-y-2">
            {enableOnlineOrders ? (
              <>
                <button
                  onClick={() => onAddToCart(product, previewCustomName)}
                  className="w-full py-3.5 px-4 rounded-[var(--btn-radius)] font-bold text-xs sm:text-sm flex items-center justify-center gap-2 bg-[var(--btn-bg)] text-[var(--btn-text)] border border-[var(--btn-border)] hover:opacity-95 active:scale-[0.98] transition-all shadow-md cursor-pointer"
                >
                  <ShoppingBag size={16} />
                  <span>Adicionar à Sacola</span>
                </button>

                {businessInfo.whatsapp && (
                  <a
                    href={`https://wa.me/${normalizePhoneForWhatsApp(businessInfo.whatsapp)}?text=${encodeURIComponent(
                      generateProductInquiryWhatsAppMessage({
                        businessName: businessInfo.name,
                        productName: product.name,
                        price: product.price,
                        category: product.category,
                        leadTimeDays: product.leadTimeDays,
                        customName: previewCustomName,
                      })
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2.5 px-3 rounded-xl font-semibold text-xs flex items-center justify-center gap-1.5 border border-emerald-600/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 active:scale-98 transition-all cursor-pointer"
                  >
                    <MessageCircle size={15} />
                    <span>Tirar dúvidas deste item no WhatsApp</span>
                  </a>
                )}
              </>
            ) : (
              <a
                href={`https://wa.me/${normalizePhoneForWhatsApp(businessInfo.whatsapp || '')}?text=${encodeURIComponent(
                  generateProductInquiryWhatsAppMessage({
                    businessName: businessInfo.name,
                    productName: product.name,
                    price: product.price,
                    category: product.category,
                    leadTimeDays: product.leadTimeDays,
                    customName: previewCustomName,
                  })
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3.5 px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white transition-all shadow-md cursor-pointer"
              >
                <MessageCircle size={16} />
                <span>Consultar no WhatsApp</span>
              </a>
            )}
          </div>
        </div>

        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
