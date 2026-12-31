import React, { useEffect, useId, useRef, useState } from 'react';
import { X, Tag, Clock, ShoppingBag, MessageCircle, Share2, ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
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
import { GalleryImageLightbox } from './GalleryImageLightbox';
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
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [failedImageIds, setFailedImageIds] = useState<Set<string>>(() => new Set());
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const didSwipeRef = useRef(false);
  const images = product?.images?.length
    ? product.images
    : product?.imageUrl ? [{ id: 'cover', url: product.imageUrl }] : [];
  const currentIndex = Math.min(currentImageIndex, Math.max(0, images.length - 1));
  const currentImage = images[currentIndex];

  useEffect(() => {
    setCurrentImageIndex(0);
    setFailedImageIds(new Set());
    setLightboxOpen(false);
  }, [product?.id]);

  if (!product) return null;

  function goToImage(index: number) {
    if (index < 0 || index >= images.length) return;
    setCurrentImageIndex(index);
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch || images.length < 2) return;
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    if (Math.abs(deltaX) < 40 || Math.abs(deltaX) < Math.abs(deltaY) * 1.2) return;
    didSwipeRef.current = true;
    goToImage(currentIndex + (deltaX < 0 ? 1 : -1));
  }

  return (
    <>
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
        <div
          className="relative h-[clamp(12rem,38dvh,24rem)] md:h-auto md:min-h-[32rem] md:w-1/2 bg-muted overflow-hidden shrink-0 touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          role="region"
          aria-roledescription="carrossel"
          aria-label={`Fotos de ${product.name}`}
          tabIndex={0}
          onKeyDown={(event) => {
            const interactiveTarget = (event.target as HTMLElement).closest('button, a');
            if (event.target !== event.currentTarget
              && interactiveTarget
              && interactiveTarget.getAttribute('data-carousel-expand') !== 'true') return;
            if (event.key === 'ArrowLeft') { event.preventDefault(); goToImage(currentIndex - 1); }
            if (event.key === 'ArrowRight') { event.preventDefault(); goToImage(currentIndex + 1); }
          }}
          onTouchStart={(event) => {
            didSwipeRef.current = false;
            const interactiveTarget = (event.target as HTMLElement).closest('button, a');
            if (interactiveTarget && interactiveTarget.getAttribute('data-carousel-expand') !== 'true') {
              touchStartRef.current = null;
              return;
            }
            const touch = event.touches[0];
            if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          }}
          onTouchEnd={handleTouchEnd}
        >
          {currentImage && !failedImageIds.has(currentImage.id) ? (
            <button
              type="button"
              data-carousel-expand="true"
              onClick={() => {
                if (didSwipeRef.current) {
                  didSwipeRef.current = false;
                  return;
                }
                setLightboxOpen(true);
              }}
              aria-label={`Ampliar foto ${currentIndex + 1} de ${images.length} de ${product.name}`}
              className="block size-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <img
                src={currentImage.url}
                alt={`${product.name}, foto ${currentIndex + 1} de ${images.length}`}
                onError={() => setFailedImageIds((previous) => new Set(previous).add(currentImage.id))}
                className="size-full object-cover"
                decoding="async"
                fetchPriority="high"
              />
            </button>
          ) : currentImage ? (
            <div className="flex size-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground" role="img" aria-label={`Não foi possível carregar a foto ${currentIndex + 1} de ${images.length}`}>
              <ImageOff className="size-8" aria-hidden="true" />
              <span className="text-sm font-medium">Não foi possível carregar esta foto.</span>
            </div>
          ) : (
            <div className="flex size-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground" role="img" aria-label="Este produto ainda não tem fotos">
              <ImageOff className="size-8" aria-hidden="true" />
              <span className="text-sm font-medium">Este produto ainda não tem fotos.</span>
            </div>
          )}
          {images.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => goToImage(currentIndex - 1)}
                disabled={currentIndex === 0}
                className="absolute left-3 top-1/2 z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-glass-border bg-background/90 text-foreground shadow-sm backdrop-blur-sm disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Ver foto anterior"
              ><ChevronLeft size={20} aria-hidden="true" /></button>
              <button
                type="button"
                onClick={() => goToImage(currentIndex + 1)}
                disabled={currentIndex === images.length - 1}
                className="absolute right-3 top-1/2 z-10 flex size-11 items-center justify-center rounded-full border border-glass-border bg-background/90 text-foreground shadow-sm backdrop-blur-sm disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Ver próxima foto"
              ><ChevronRight size={20} aria-hidden="true" /></button>
              <span className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-foreground/80 px-3 py-1.5 text-xs font-semibold text-background backdrop-blur-sm" aria-live="polite" aria-atomic="true">
                {currentIndex + 1} de {images.length}
              </span>
            </>
          )}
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
    <GalleryImageLightbox
      open={lightboxOpen}
      initialIndex={currentIndex}
      onOpenChange={setLightboxOpen}
      title={`Fotos de ${product.name}`}
      images={images.map((image, index) => ({
        id: image.id,
        url: image.url,
        alt: `${product.name}, foto ${index + 1} de ${images.length}`,
      }))}
    />
  </>
  );
}
