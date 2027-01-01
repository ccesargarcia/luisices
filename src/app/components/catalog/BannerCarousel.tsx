import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';

export interface CatalogBannerItem {
  id: string;
  imageUrl: string;
  mobileImageUrl?: string;
  title?: string;
  linkUrl?: string;
}

/**
 * Sanitiza URLs de banners para prevenir injeção de scripts (ex: javascript:)
 */
function sanitizeBannerLink(url?: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  return null;
}

interface BannerCarouselProps {
  banners: CatalogBannerItem[];
  intervalSeconds?: number;
  autoPlay?: boolean;
  aspectRatioClass?: string;
  roundedClass?: string;
  className?: string;
  showControls?: boolean;
  storeName?: string;
  /** Preenche letterbox com a própria arte sem expô-la ao fundo da página ou cortá-la. */
  fillLetterbox?: boolean;
}

function BannerImage({
  banner,
  alt,
  fillLetterbox,
  loading,
  fetchPriority,
  onImageLoad,
  onImageError,
}: {
  banner: CatalogBannerItem;
  alt: string;
  fillLetterbox: boolean;
  loading: 'eager' | 'lazy';
  fetchPriority: 'high' | 'low';
  onImageLoad: () => void;
  onImageError: () => void;
}) {
  return (
    <>
      {fillLetterbox && (
        <div data-slot="banner-backdrop" className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <picture className="block h-full w-full">
            {banner.mobileImageUrl && <source media="(max-width: 639px)" srcSet={banner.mobileImageUrl} />}
            <img
              src={banner.imageUrl}
              alt=""
              className="h-full w-full scale-[1.08] object-cover blur-md opacity-40"
              decoding="async"
              loading={loading}
              onLoad={onImageLoad}
              onError={onImageError}
              {...({ fetchpriority: 'low' } as any)}
            />
          </picture>
        </div>
      )}
      <picture className="relative z-10 block h-full w-full">
        {banner.mobileImageUrl && <source media="(max-width: 639px)" srcSet={banner.mobileImageUrl} />}
        <img
          src={banner.imageUrl}
          alt={alt}
          className="h-full w-full object-contain"
          decoding="async"
          loading={loading}
          onLoad={onImageLoad}
          onError={onImageError}
          {...({ fetchpriority: fetchPriority } as any)}
        />
      </picture>
    </>
  );
}

export function BannerCarousel({
  banners,
  intervalSeconds = 5,
  autoPlay = true,
  aspectRatioClass = 'aspect-[3.2/1] sm:aspect-[4/1] md:aspect-[4.5/1]',
  roundedClass = 'rounded-2xl sm:rounded-3xl',
  className = '',
  showControls = true,
  storeName = 'Ateliê',
  fillLetterbox = false,
}: BannerCarouselProps) {
  const validBanners = banners.filter((b) => Boolean(b && b.imageUrl));
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [mountedSlideIndices, setMountedSlideIndices] = useState<Set<number>>(() => new Set([0]));
  const [failedBannerKeys, setFailedBannerKeys] = useState<Set<string>>(() => new Set());
  const touchStartXRef = useRef<number | null>(null);
  const touchEndXRef = useRef<number | null>(null);

  const markSlideMounted = useCallback((index: number) => {
    if (validBanners.length === 0) return;
    const normalized = ((index % validBanners.length) + validBanners.length) % validBanners.length;
    setMountedSlideIndices((prev) => {
      if (prev.has(normalized)) return prev;
      const next = new Set(prev);
      next.add(normalized);
      return next;
    });
  }, [validBanners.length]);

  // Garantir índice válido se a lista de banners mudar
  useEffect(() => {
    if (currentIndex >= validBanners.length) {
      setCurrentIndex(0);
    }
  }, [validBanners.length, currentIndex]);

  // Garante montagem do slide atual e pré-carrega o próximo apenas após load/ocioso para não disputar banda no LCP
  useEffect(() => {
    if (validBanners.length <= 1) return;
    markSlideMounted(currentIndex);

    const nextIndex = (currentIndex + 1) % validBanners.length;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;

    const scheduleNextMount = () => {
      if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
        idleId = (window as any).requestIdleCallback(() => markSlideMounted(nextIndex), { timeout: 2000 });
      } else {
        timeoutId = setTimeout(() => markSlideMounted(nextIndex), 1200);
      }
    };

    if (typeof document !== 'undefined' && document.readyState !== 'complete' && typeof window !== 'undefined') {
      const onLoad = () => scheduleNextMount();
      window.addEventListener('load', onLoad, { once: true });
      return () => {
        window.removeEventListener('load', onLoad);
        if (timeoutId !== null) clearTimeout(timeoutId);
        if (idleId !== null && typeof (window as any).cancelIdleCallback === 'function') {
          (window as any).cancelIdleCallback(idleId);
        }
      };
    }

    scheduleNextMount();
    return () => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (idleId !== null && typeof window !== 'undefined' && typeof (window as any).cancelIdleCallback === 'function') {
        (window as any).cancelIdleCallback(idleId);
      }
    };
  }, [currentIndex, validBanners.length, markSlideMounted]);

  const goToNext = useCallback(() => {
    if (validBanners.length <= 1) return;
    setCurrentIndex((prev) => {
      const next = (prev + 1) % validBanners.length;
      markSlideMounted(next);
      return next;
    });
  }, [validBanners.length, markSlideMounted]);

  const goToPrev = useCallback(() => {
    if (validBanners.length <= 1) return;
    setCurrentIndex((prev) => {
      const target = (prev - 1 + validBanners.length) % validBanners.length;
      markSlideMounted(target);
      return target;
    });
  }, [validBanners.length, markSlideMounted]);

  // Transição automática estilo propaganda (autoplay com pausa ao interagir)
  useEffect(() => {
    if (!autoPlay || isPaused || validBanners.length <= 1) return;

    const intervalMs = Math.max(2, intervalSeconds) * 1000;
    const timer = setInterval(() => {
      goToNext();
    }, intervalMs);

    return () => clearInterval(timer);
  }, [autoPlay, isPaused, validBanners.length, intervalSeconds, goToNext]);

  // Gestos de toque (swipe) em dispositivos móveis
  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartXRef.current = e.targetTouches[0].clientX;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    touchEndXRef.current = e.targetTouches[0].clientX;
  };

  const handleTouchEnd = () => {
    if (!touchStartXRef.current || !touchEndXRef.current) return;
    const distance = touchStartXRef.current - touchEndXRef.current;
    if (distance > 45) {
      goToNext(); // Swipe esquerda -> próximo
    } else if (distance < -45) {
      goToPrev(); // Swipe direita -> anterior
    }
    touchStartXRef.current = null;
    touchEndXRef.current = null;
  };

  const bannerKey = (banner: CatalogBannerItem) => `${banner.id}:${banner.imageUrl}:${banner.mobileImageUrl || ''}`;
  const markBannerLoaded = (banner: CatalogBannerItem) => {
    const key = bannerKey(banner);
    setFailedBannerKeys((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  };
  const markBannerFailed = (banner: CatalogBannerItem) => {
    const key = bannerKey(banner);
    setFailedBannerKeys((previous) => previous.has(key) ? previous : new Set(previous).add(key));
  };

  if (validBanners.length === 0) {
    return null;
  }

  // Caso tenha apenas 1 banner: exibição estática limpa
  if (validBanners.length === 1) {
    const single = validBanners[0];
    const content = (
      <div
        data-slot="banner-media"
        className={`relative w-full ${aspectRatioClass} ${roundedClass} overflow-hidden shadow-sm ${className} ${fillLetterbox && failedBannerKeys.has(bannerKey(single)) ? 'bg-muted' : ''}`}
      >
        <BannerImage
          banner={single}
          alt={single.title || `Banner de capa de ${storeName}`}
          fillLetterbox={fillLetterbox}
          loading="eager"
          fetchPriority="high"
          onImageLoad={() => markBannerLoaded(single)}
          onImageError={() => markBannerFailed(single)}
        />
        {single.title && (
          <div data-slot="banner-title" className="absolute bottom-2 left-3 z-20 bg-black/50 backdrop-blur-xs text-white text-[11px] px-2.5 py-1 rounded-lg">
            {single.title}
          </div>
        )}
      </div>
    );

    const safeSingleLink = sanitizeBannerLink(single.linkUrl);
    if (safeSingleLink) {
      return (
        <a
          href={safeSingleLink}
          target={safeSingleLink.startsWith('http') ? '_blank' : '_self'}
          rel="noopener noreferrer"
          className="block group cursor-pointer transition-transform duration-200 active:scale-[0.99]"
        >
          {content}
        </a>
      );
    }
    return content;
  }

  const activeBanner = validBanners[currentIndex] ?? validBanners[0];

  // Múltiplos banners: Carrossel com transição suave e controles
  return (
    <div
      className={`relative w-full select-none group ${className}`}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      role="group"
      aria-roledescription="carousel"
      aria-label={`Banners em destaque de ${storeName}`}
    >
      <div
        data-slot="banner-media"
        className={`relative w-full ${aspectRatioClass} ${roundedClass} overflow-hidden shadow-sm ${fillLetterbox && failedBannerKeys.has(bannerKey(activeBanner)) ? 'bg-muted' : ''}`}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {validBanners.map((banner, idx) => {
          const isActive = idx === currentIndex;
          const shouldRenderImage = isActive || mountedSlideIndices.has(idx);
          const safeBannerLink = sanitizeBannerLink(banner.linkUrl);
          const innerContent = (
            <>
              {shouldRenderImage && (
                <BannerImage
                  banner={banner}
                  alt={banner.title || `Banner ${idx + 1} de ${storeName}`}
                  fillLetterbox={fillLetterbox}
                  loading={idx === 0 ? 'eager' : 'lazy'}
                  fetchPriority={idx === 0 ? 'high' : 'low'}
                  onImageLoad={() => markBannerLoaded(banner)}
                  onImageError={() => markBannerFailed(banner)}
                />
              )}

              {/* Título ou Link indicador */}
              {(banner.title || safeBannerLink) && (
                <div className="absolute bottom-3 left-3 sm:bottom-4 sm:left-4 z-20 flex items-center gap-2">
                  {banner.title && (
                    <span className="px-2.5 py-1 rounded-lg bg-black/60 backdrop-blur-md text-white text-[10px] sm:text-xs font-semibold shadow-xs">
                      {banner.title}
                    </span>
                  )}
                  {safeBannerLink && (
                    <span className="p-1 rounded-lg bg-white/85 text-stone-900 shadow-xs hidden sm:inline-flex items-center">
                      <ExternalLink size={12} />
                    </span>
                  )}
                </div>
              )}
            </>
          );

          const slideClasses = `absolute inset-0 transition-opacity duration-700 ease-in-out ${
            isActive ? 'opacity-100 z-10 pointer-events-auto' : 'opacity-0 z-0 pointer-events-none'
          }`;

          if (safeBannerLink) {
            return (
              <a
                key={banner.id || `banner-${idx}`}
                href={safeBannerLink}
                target={safeBannerLink.startsWith('http') ? '_blank' : '_self'}
                rel="noopener noreferrer"
                className={slideClasses}
                tabIndex={isActive ? 0 : -1}
                aria-hidden={!isActive}
              >
                {innerContent}
              </a>
            );
          }

          return (
            <div
              key={banner.id || `banner-${idx}`}
              className={slideClasses}
              aria-hidden={!isActive}
            >
              {innerContent}
            </div>
          );
        })}

        {/* Botão Anterior */}
        {showControls && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              goToPrev();
            }}
            className="absolute left-2 md:left-3.5 top-1/2 -translate-y-1/2 z-20 hidden size-11 items-center justify-center rounded-full bg-black/55 text-white shadow-md backdrop-blur-md transition-all duration-200 hover:scale-105 hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white active:scale-95 md:pointer-events-none md:flex md:opacity-0 md:group-hover:pointer-events-auto md:group-hover:opacity-100 md:group-focus-within:pointer-events-auto md:group-focus-within:opacity-100"
            aria-label="Banner anterior"
          >
            <ChevronLeft size={18} />
          </button>
        )}

        {/* Botão Próximo */}
        {showControls && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              goToNext();
            }}
            className="absolute right-2 md:right-3.5 top-1/2 -translate-y-1/2 z-20 hidden size-11 items-center justify-center rounded-full bg-black/55 text-white shadow-md backdrop-blur-md transition-all duration-200 hover:scale-105 hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white active:scale-95 md:pointer-events-none md:flex md:opacity-0 md:group-hover:pointer-events-auto md:group-hover:opacity-100 md:group-focus-within:pointer-events-auto md:group-focus-within:opacity-100"
            aria-label="Próximo banner"
          >
            <ChevronRight size={18} />
          </button>
        )}

      </div>
      {/* Indicadores fora da arte para preservar a leitura do banner em telas estreitas. */}
      {showControls && validBanners.length > 1 && (
        <div
          data-slot="banner-indicators"
          role="group"
          aria-label="Selecionar banner"
          className="flex w-full max-w-full items-center gap-0 overflow-x-auto overflow-y-hidden [justify-content:safe_center] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {validBanners.map((_, dotIdx) => {
            const isActive = dotIdx === currentIndex;
            return (
              <button
                key={`dot-${dotIdx}`}
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCurrentIndex(dotIdx);
                }}
                className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Ir para o banner ${dotIdx + 1}`}
                aria-current={isActive ? 'true' : 'false'}
              >
                <span
                  aria-hidden="true"
                  className={`block rounded-full transition-all duration-300 ${
                    isActive
                      ? 'w-5 sm:w-6 h-1.5 sm:h-2 bg-foreground shadow-xs'
                      : 'w-1.5 sm:w-2 h-1.5 sm:h-2 bg-foreground/45 group-hover:bg-foreground/80'
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
