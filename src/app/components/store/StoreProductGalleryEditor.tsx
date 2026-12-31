import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/button';
import { SafeImg } from '../SafeMedia';
import { GalleryImageLightbox } from '../catalog/GalleryImageLightbox';
import { secureRandomId } from '../../utils/random';

export interface StoreProductGalleryDraftImage {
  key: string;
  id?: string;
  url: string;
  storagePath?: string | null;
  file?: File;
}

interface StoreProductGalleryEditorProps {
  images: StoreProductGalleryDraftImage[];
  disabled?: boolean;
  canClose?: () => boolean;
  onChange: (images: StoreProductGalleryDraftImage[]) => void;
  onCoverChange?: (newCover: StoreProductGalleryDraftImage) => void;
}

const MAX_IMAGES = 6;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const ACCEPTED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp',
  'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence',
]);
const ACCEPTED_EXTENSIONS = /\.(jpe?g|png|webp|heic|heif)$/i;

export function StoreProductGalleryEditor({
  images,
  disabled = false,
  canClose,
  onChange,
  onCoverChange,
}: StoreProductGalleryEditorProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef(new Set<string>());
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  useEffect(() => {
    if (lightboxIndex === null) return;
    if (images.length === 0) setLightboxIndex(null);
    else if (lightboxIndex >= images.length) setLightboxIndex(images.length - 1);
  }, [images.length, lightboxIndex]);

  useEffect(() => () => {
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current.clear();
  }, []);

  function addFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files || []);
    event.target.value = '';
    const next = [...images];
    for (const file of selected) {
      if (next.length >= MAX_IMAGES) {
        toast.error('Cada produto pode ter até seis fotos.');
        break;
      }
      if (!ACCEPTED_TYPES.has(file.type) && !(file.type === '' && ACCEPTED_EXTENSIONS.test(file.name))) {
        toast.error(`${file.name}: use uma imagem JPG, PNG, WebP, HEIC ou HEIF.`);
        continue;
      }
      if (file.size > MAX_SOURCE_BYTES) {
        toast.error(`${file.name}: a imagem original deve ter até 8 MB.`);
        continue;
      }
      const url = URL.createObjectURL(file);
      objectUrlsRef.current.add(url);
      next.push({ key: `draft-${secureRandomId(24)}`, url, storagePath: null, file });
    }
    if (next.length !== images.length) onChange(next);
  }

  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
    if ((index === 0 || target === 0) && next[0]) {
      onCoverChange?.(next[0]);
    }
  }

  function remove(index: number) {
    const removed = images[index];
    if (removed.file && objectUrlsRef.current.has(removed.url)) {
      URL.revokeObjectURL(removed.url);
      objectUrlsRef.current.delete(removed.url);
    }
    onChange(images.filter((_, currentIndex) => currentIndex !== index));
  }

  return (
    <section aria-labelledby="store-product-gallery-title" className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 id="store-product-gallery-title" className="text-xs font-semibold text-foreground">Fotos do produto</h3>
          <p className="text-[11px] text-muted-foreground">A primeira foto será a capa da lojinha.</p>
        </div>
        <span className="shrink-0 rounded-full border border-glass-border bg-muted px-2.5 py-1 text-xs font-semibold text-foreground" aria-live="polite">
          {images.length} de {MAX_IMAGES}
        </span>
      </div>

      {images.length > 0 && (
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Ordem das fotos do produto">
          {images.map((image, index) => (
            <li key={image.key} className="min-w-0 overflow-hidden rounded-xl border border-glass-border bg-card">
              <div className="relative aspect-square bg-muted">
                <button
                  type="button"
                  onClick={() => setLightboxIndex(index)}
                  aria-label={`Ampliar foto ${index + 1} de ${images.length}`}
                  className="block size-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <SafeImg src={image.url} alt={`${index === 0 ? 'Capa' : 'Foto'} do produto, posição ${index + 1}`} className="size-full object-cover" />
                </button>
                <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-background/90 px-2 py-1 text-[10px] font-semibold text-foreground shadow-sm">
                  {index === 0 ? 'Capa' : `Foto ${index + 1}`}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 p-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11 min-h-11 min-w-11"
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                  aria-label={`Mover foto ${index + 1} para antes${index === 1 ? ' e definir como capa' : ''}`}
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11 min-h-11 min-w-11"
                  disabled={disabled || index === images.length - 1}
                  onClick={() => move(index, 1)}
                  aria-label={`Mover foto ${index + 1} para depois`}
                >
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11 min-h-11 min-w-11 text-destructive hover:text-destructive"
                  disabled={disabled}
                  onClick={() => remove(index)}
                  aria-label={`Remover foto ${index + 1}${index === 0 && images.length > 1 ? ' e usar a próxima como capa' : ''}`}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif"
        multiple
        onChange={addFiles}
        disabled={disabled || images.length >= MAX_IMAGES}
        className="sr-only"
        aria-label="Escolher fotos do produto"
      />
      <Button
        type="button"
        variant="outline"
        className="min-h-11 w-full justify-center gap-2 border-dashed"
        disabled={disabled || images.length >= MAX_IMAGES}
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlus className="size-4" aria-hidden="true" />
        {images.length ? `Adicionar fotos (${MAX_IMAGES - images.length} restantes)` : 'Adicionar fotos'}
      </Button>
      <p className="text-[11px] text-muted-foreground">JPG, PNG, WebP, HEIC ou HEIF; até 8 MB por foto antes da otimização.</p>

      <GalleryImageLightbox
        open={lightboxIndex !== null}
        initialIndex={lightboxIndex ?? 0}
        canClose={canClose}
        onOpenChange={(nextOpen) => { if (!nextOpen) setLightboxIndex(null); }}
        title="Fotos do produto"
        images={images.map((image, index) => ({
          id: image.key,
          url: image.url,
          alt: `${index === 0 ? 'Capa' : 'Foto'} do produto, posição ${index + 1}`,
        }))}
      />
    </section>
  );
}
