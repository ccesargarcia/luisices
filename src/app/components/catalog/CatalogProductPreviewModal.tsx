import React from 'react';
import { Clock, Maximize2, MessageCircle, ShoppingBag, Tag, X } from 'lucide-react';
import { formatCurrency } from '../../utils/currency';
import { buildWhatsAppProductShareUrl } from '../../utils/productSharing';
import { FormattedDescription } from '../FormattedDescription';
import {
  normalizePhoneForWhatsApp,
  generateProductInquiryWhatsAppMessage,
} from '../../utils/whatsapp';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogTitle,
} from '../ui/responsive-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/dialog';
import type { CatalogProduct } from '../../pages/PublicCatalog';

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
  buttonStyleVars: React.CSSProperties;
  isImageExpanded: boolean;
  setIsImageExpanded: (expanded: boolean) => void;
  onAddToCart: (product: CatalogProduct, customName?: string) => void;
}

export function CatalogProductPreviewModal({
  product,
  onClose,
  previewCustomName,
  setPreviewCustomName,
  businessInfo,
  enableOnlineOrders,
  buttonStyleVars,
  isImageExpanded,
  setIsImageExpanded,
  onAddToCart,
}: CatalogProductPreviewModalProps) {
  if (!product) return null;

  const productInquiryUrl = `https://wa.me/${normalizePhoneForWhatsApp(businessInfo.whatsapp || '')}?text=${encodeURIComponent(
    generateProductInquiryWhatsAppMessage({
      businessName: businessInfo.name,
      productName: product.name,
      price: product.price,
      category: product.category,
      leadTimeDays: product.leadTimeDays,
      customName: previewCustomName,
    })
  )}`;

  return (
    <>
      <ResponsiveDialog
        open={Boolean(product)}
        onOpenChange={(open) => {
          if (!open) {
            setIsImageExpanded(false);
            onClose();
          }
        }}
      >
        <ResponsiveDialogContent
          hideClose
          noPadding
          style={buttonStyleVars}
          className="h-[calc(100dvh-0.5rem)] max-h-[calc(100dvh-0.5rem)] w-full max-w-[calc(100vw-0.5rem)] rounded-t-3xl border border-glass-border bg-background sm:h-[88dvh] sm:max-h-[88dvh] sm:max-w-4xl sm:rounded-3xl"
        >
          <div className="flex min-h-full flex-col md:min-h-0 md:flex-row">
            <ResponsiveDialogTitle className="sr-only">
              Detalhes de {product.name}
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription className="sr-only">
              Foto, informações e opções para este produto.
            </ResponsiveDialogDescription>

            <section className="relative mx-4 mt-2 flex h-[min(42dvh,24rem)] min-h-56 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-glass-border bg-muted/60 p-2 md:mx-0 md:mt-0 md:h-auto md:min-h-[24rem] md:w-1/2 md:rounded-none md:border-0 md:border-r md:p-6">
              <img
                src={product.imageUrl}
                alt={product.name}
                onError={(event) => {
                  event.currentTarget.src = 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=800&q=80';
                }}
                className="h-full w-full object-contain"
                decoding="async"
              />

              <a
                href={buildWhatsAppProductShareUrl(product.id, product.name)}
                target="_blank"
                rel="noopener noreferrer"
                className="absolute left-3 top-3 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-emerald-600 text-white shadow-md transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                aria-label={`Compartilhar ${product.name} no WhatsApp`}
                title="Compartilhar no WhatsApp"
              >
                <MessageCircle size={20} aria-hidden="true" />
              </a>

              <button
                type="button"
                onClick={() => setIsImageExpanded(true)}
                className="absolute bottom-3 right-3 inline-flex min-h-11 items-center gap-2 rounded-full border border-glass-border bg-card/90 px-4 text-sm font-semibold text-foreground shadow-sm backdrop-blur-md transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                aria-label={`Ampliar foto de ${product.name}`}
              >
                <Maximize2 size={16} aria-hidden="true" />
                <span>Ampliar</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="absolute right-3 top-3 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-card/90 text-foreground shadow-sm backdrop-blur-md transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                aria-label="Fechar prévia"
              >
                <X size={20} aria-hidden="true" />
              </button>

              {product.badge && (
                <span className="absolute bottom-3 left-3 rounded-md bg-primary px-3 py-1 text-xs font-bold text-primary-foreground">
                  {product.badge}
                </span>
              )}
            </section>

            <div className="flex min-h-0 flex-1 flex-col md:w-1/2">
              <div className="flex-1 space-y-4 px-4 pb-4 pt-5 sm:px-6 md:min-h-0 md:overflow-y-auto md:overscroll-contain">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <span className="inline-flex items-center gap-1 rounded-md border border-primary/20 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                      <Tag size={13} className="shrink-0" aria-hidden="true" />
                      <span>{product.category || 'Geral'}</span>
                    </span>
                    <h2 className="text-lg font-extrabold leading-snug text-foreground sm:text-xl">
                      {product.name}
                    </h2>
                  </div>
                  <span className="shrink-0 pt-1 text-lg font-extrabold tabular-nums text-primary sm:text-xl">
                    {formatCurrency(product.price)}
                  </span>
                </div>

                <div className="text-sm leading-relaxed text-muted-foreground">
                  <FormattedDescription text={product.description} />
                </div>

                <div className="flex items-center gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
                  <Clock size={16} className="shrink-0" aria-hidden="true" />
                  <span>
                    Prazo de confecção:{' '}
                    <strong>
                      {product.leadTimeDays > 0
                        ? `até ${product.leadTimeDays} dias úteis`
                        : 'Pronta entrega'}
                    </strong>
                  </span>
                </div>

                {product.isCustomizable && (
                  <div className="space-y-2">
                    <label htmlFor="preview-custom-name" className="block text-sm font-semibold text-foreground">
                      Nome ou tema para personalização:
                    </label>
                    <input
                      id="preview-custom-name"
                      type="text"
                      placeholder="Ex: Nome da criança, idade ou tema desejado"
                      value={previewCustomName}
                      onChange={(event) => setPreviewCustomName(event.target.value)}
                      className="min-h-11 w-full rounded-xl border border-input bg-background px-3.5 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
                    />
                    <p className="text-xs text-muted-foreground">
                      Você também poderá combinar mais detalhes da arte depois no WhatsApp.
                    </p>
                  </div>
                )}
              </div>

              <div className="sticky bottom-0 shrink-0 border-t border-glass-border bg-background/95 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-md sm:px-6 md:static">
                {enableOnlineOrders ? (
                  <button
                    type="button"
                    onClick={() => onAddToCart(product, previewCustomName)}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[var(--btn-radius)] border border-[var(--btn-border)] bg-[var(--btn-bg)] px-4 py-3.5 text-sm font-bold text-[var(--btn-text)] shadow-md transition-all hover:opacity-95 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <ShoppingBag size={18} aria-hidden="true" />
                    <span>Adicionar à Sacola</span>
                  </button>
                ) : (
                  <a
                    href={productInquiryUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3.5 text-sm font-bold text-white shadow-md transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <MessageCircle size={18} aria-hidden="true" />
                    <span>Consultar no WhatsApp</span>
                  </a>
                )}
              </div>
            </div>
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <Dialog open={isImageExpanded} onOpenChange={setIsImageExpanded}>
        <DialogContent
          size="full"
          className="flex min-h-[80dvh] items-center justify-center bg-background/95 p-4 sm:min-h-[90dvh]"
        >
          <DialogTitle className="sr-only">Foto de {product.name}</DialogTitle>
          <DialogDescription className="sr-only">
            Foto ampliada do produto. Feche esta janela para voltar aos detalhes.
          </DialogDescription>
          <img
            src={product.imageUrl}
            alt={product.name}
            className="max-h-[78dvh] w-full object-contain sm:max-h-[86dvh]"
            decoding="async"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
