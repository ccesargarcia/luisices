import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';

export interface CatalogBannerItem {
  id: string;
  imageUrl: string;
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
}: BannerCarouselProps) {
  const validBanners = banners.filter((b) => Boolean(b && b.imageUrl));
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [mountedSlideIndices, setMountedSlideIndices] = useState<Set<number>>(() => new Set([0]));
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

  if (validBanners.length === 0) {
    return null;
  }

  // Caso tenha apenas 1 banner: exibição estática limpa
  if (validBanners.length === 1) {
    const single = validBanners[0];
    const content = (
      <div className={`relative w-full ${aspectRatioClass} ${roundedClass} overflow-hidden shadow-sm [background-image:var(--banner-fallback-gradient-light)] dark:[background-image:var(--banner-fallback-gradient-dark)] ${className}`}>
        <img
          src={single.imageUrl}
          alt={single.title || `Banner de capa de ${storeName}`}
          className="w-full h-full object-cover"
          decoding="async"
          {...({ fetchpriority: 'high' } as any)}
        />
        {single.title && (
          <div className="absolute bottom-2 left-3 bg-black/50 backdrop-blur-xs text-white text-[11px] px-2.5 py-1 rounded-lg">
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

  // Múltiplos banners: Carrossel com transição suave e controles
  return (
    <div
      className={`relative w-full select-none group ${className}`}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      aria-roledescription="carousel"
      aria-label={`Banners em destaque de ${storeName}`}
    >
      <div
        className={`relative w-full ${aspectRatioClass} ${roundedClass} overflow-hidden shadow-sm [background-image:var(--banner-fallback-gradient-light)] dark:[background-image:var(--banner-fallback-gradient-dark)]`}
      >
        {validBanners.map((banner, idx) => {
          const isActive = idx === currentIndex;
          const shouldRenderImage = isActive || mountedSlideIndices.has(idx);
          const safeBannerLink = sanitizeBannerLink(banner.linkUrl);
          const innerContent = (
            <>
              {shouldRenderImage && (
                <img
                  src={banner.imageUrl}
                  alt={banner.title || `Banner ${idx + 1} de ${storeName}`}
                  className="w-full h-full object-cover object-center"
                  decoding="async"
                  loading={idx === 0 ? 'eager' : 'lazy'}
                  {...({ fetchpriority: idx === 0 ? 'high' : 'low' } as any)}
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
            className="absolute left-2 sm:left-3.5 top-1/2 -translate-y-1/2 z-20 p-1.5 sm:p-2 rounded-full bg-black/35 hover:bg-black/60 text-white backdrop-blur-md opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-all duration-200 cursor-pointer shadow-md hover:scale-105 active:scale-95"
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
            className="absolute right-2 sm:right-3.5 top-1/2 -translate-y-1/2 z-20 p-1.5 sm:p-2 rounded-full bg-black/35 hover:bg-black/60 text-white backdrop-blur-md opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-all duration-200 cursor-pointer shadow-md hover:scale-105 active:scale-95"
            aria-label="Próximo banner"
          >
            <ChevronRight size={18} />
          </button>
        )}

        {/* Indicadores de posição (Dots / Pílulas animadas na base) */}
        {showControls && validBanners.length > 1 && (
          <div className="absolute bottom-2.5 sm:bottom-3.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/30 backdrop-blur-md">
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
                  className="flex min-h-6 min-w-6 items-center justify-center rounded-full cursor-pointer"
                  aria-label={`Ir para o banner ${dotIdx + 1}`}
                  aria-current={isActive ? 'true' : 'false'}
                >
                  <span
                    aria-hidden="true"
                    className={`block rounded-full transition-all duration-300 ${
                      isActive
                        ? 'w-5 sm:w-6 h-1.5 sm:h-2 bg-white shadow-xs'
                        : 'w-1.5 sm:w-2 h-1.5 sm:h-2 bg-white/45 group-hover:bg-white/80'
                    }`}
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
