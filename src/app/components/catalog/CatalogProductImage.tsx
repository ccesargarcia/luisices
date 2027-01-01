import { useEffect, useState } from 'react';
import { ImageIcon } from 'lucide-react';
import { cn } from '../ui/utils';

export function normalizeCatalogProductImageUrl(src?: string | null): string | undefined {
  if (typeof src !== 'string' || !src.trim()) return undefined;
  try {
    const url = new URL(src, typeof window === 'undefined' ? 'https://catalog.invalid' : window.location.origin);
    const hostname = url.hostname.toLowerCase().replace(/\.+$/, '');
    if (['images.unsplash.com', 'source.unsplash.com'].includes(hostname)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

interface CatalogProductImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  iconClassName?: string;
  loading?: 'eager' | 'lazy';
  fetchPriority?: 'high' | 'low' | 'auto';
}

/** Mostra a foto do próprio produto ou um espaço neutro, sem imagens de substituição. */
export function CatalogProductImage({ src, alt, className, iconClassName, loading, fetchPriority }: CatalogProductImageProps) {
  const normalizedSrc = normalizeCatalogProductImageUrl(src);
  const [failedSrc, setFailedSrc] = useState<string>();

  useEffect(() => {
    setFailedSrc(undefined);
  }, [normalizedSrc]);

  if (!normalizedSrc || failedSrc === normalizedSrc) {
    return (
      <div
        role="img"
        aria-label={`Imagem indisponível: ${alt}`}
        className={cn('flex h-full w-full items-center justify-center bg-muted text-muted-foreground', className)}
      >
        <ImageIcon aria-hidden="true" className={cn('size-6 opacity-50', iconClassName)} />
      </div>
    );
  }

  return (
    <img
      src={normalizedSrc}
      alt={alt}
      onError={() => setFailedSrc(normalizedSrc)}
      ref={(image) => {
        if (image && fetchPriority) image.setAttribute('fetchpriority', fetchPriority);
      }}
      className={className}
      loading={loading}
      decoding="async"
    />
  );
}
