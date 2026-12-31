import React, { useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, ImageOff, X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from '../ui/dialog';
import { SafeImg } from '../SafeMedia';

export interface GalleryLightboxImage {
  id: string;
  url: string;
  alt?: string;
}

export interface GalleryImageLightboxProps {
  images: GalleryLightboxImage[];
  open: boolean;
  initialIndex?: number;
  title?: string;
  canClose?: () => boolean;
  onOpenChange: (open: boolean) => void;
}

export function GalleryImageLightbox({
  images,
  open,
  initialIndex = 0,
  title = 'Fotos do produto',
  canClose,
  onOpenChange,
}: GalleryImageLightboxProps) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [failedIds, setFailedIds] = useState<Set<string>>(() => new Set());
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const clamped = Math.max(0, Math.min(initialIndex, Math.max(0, images.length - 1)));
    setCurrentIndex(clamped);
    setFailedIds(new Set());
  }, [open, initialIndex, images.length]);

  const safeIndex = Math.max(0, Math.min(currentIndex, Math.max(0, images.length - 1)));
  const currentImage = images[safeIndex];

  if (!open || images.length === 0) return null;

  function goTo(index: number) {
    if (index < 0 || index >= images.length) return;
    setCurrentIndex(index);
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch || images.length < 2) return;
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    if (Math.abs(deltaX) < 40 || Math.abs(deltaX) < Math.abs(deltaY) * 1.2) return;
    goTo(safeIndex + (deltaX < 0 ? 1 : -1));
  }

  return (
    <Dialog open={open} canClose={canClose} onOpenChange={onOpenChange} manageHistory>
      <DialogPortal data-slot="dialog-portal">
        <DialogOverlay
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              event.stopPropagation();
              onOpenChange(false);
            }
          }}
        />
        <DialogPrimitive.Content
          data-slot="dialog-content"
          className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-modal grid min-w-0 w-[calc(100vw-1rem)] max-w-[min(96vw,56rem)] max-h-[calc(100dvh-1.5rem)] translate-x-[-50%] translate-y-[-50%] overflow-hidden rounded-2xl border border-glass-border bg-background/95 p-0 shadow-2xl duration-200 focus-visible:outline-none"
        >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">
          Visualizador ampliado em carrossel. Use as setas, deslize para o lado, pressione Escape, clique fora ou volte para fechar.
        </DialogDescription>

        <div
          className="relative flex min-h-[16rem] max-h-[calc(100dvh-1.5rem)] w-full flex-col items-center justify-center bg-muted/60 touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          role="region"
          aria-roledescription="carrossel"
          aria-label={title}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget && (event.target as HTMLElement).closest('button, a')) return;
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              goTo(safeIndex - 1);
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              goTo(safeIndex + 1);
            }
          }}
          onTouchStart={(event) => {
            if ((event.target as HTMLElement).closest('button, a')) {
              touchStartRef.current = null;
              return;
            }
            const touch = event.touches[0];
            if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          }}
          onTouchEnd={handleTouchEnd}
        >
          <div className="flex w-full items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              {safeIndex === 0 && (
                <span className="shrink-0 rounded-full bg-primary/15 px-2.5 py-1 text-[11px] font-semibold text-primary">
                  Capa
                </span>
              )}
              <span
                className="rounded-full bg-background/90 px-2.5 py-1 text-xs font-semibold text-foreground shadow-sm"
                aria-live="polite"
                aria-atomic="true"
              >
                {safeIndex + 1} de {images.length}
              </span>
            </div>

            <DialogClose asChild>
              <button
                type="button"
                className="flex size-11 shrink-0 items-center justify-center rounded-full border border-glass-border bg-background/90 text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                aria-label="Fechar visualização"
              >
                <X className="size-5" aria-hidden="true" />
              </button>
            </DialogClose>
          </div>

          <div className="relative flex w-full flex-1 items-center justify-center overflow-hidden px-2 pb-4 sm:px-14">
            {currentImage && !failedIds.has(currentImage.id) ? (
              <SafeImg
                src={currentImage.url}
                alt={currentImage.alt || `${title}, foto ${safeIndex + 1} de ${images.length}`}
                onError={() => setFailedIds((prev) => new Set(prev).add(currentImage.id))}
                className="max-h-[calc(100dvh-8.5rem)] w-auto max-w-full rounded-xl object-contain"
                decoding="async"
              />
            ) : (
              <div
                className="flex h-64 w-full flex-col items-center justify-center gap-2 text-center text-muted-foreground"
                role="img"
                aria-label={`Não foi possível carregar a foto ${safeIndex + 1} de ${images.length}`}
              >
                <ImageOff className="size-8" aria-hidden="true" />
                <span className="text-sm font-medium">Não foi possível carregar esta foto.</span>
              </div>
            )}

            {images.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => goTo(safeIndex - 1)}
                  disabled={safeIndex === 0}
                  className="absolute left-2 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-glass-border bg-background/90 text-foreground shadow-sm transition-colors hover:bg-muted disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  aria-label="Ver foto anterior"
                >
                  <ChevronLeft className="size-5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => goTo(safeIndex + 1)}
                  disabled={safeIndex === images.length - 1}
                  className="absolute right-2 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-glass-border bg-background/90 text-foreground shadow-sm transition-colors hover:bg-muted disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  aria-label="Ver próxima foto"
                >
                  <ChevronRight className="size-5" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}
