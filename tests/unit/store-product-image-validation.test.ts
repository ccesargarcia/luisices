import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMocks = vi.hoisted(() => ({
  ref: vi.fn((_storage: unknown, path: string) => ({ fullPath: path })),
  uploadBytes: vi.fn(),
  uploadBytesResumable: vi.fn(),
  getDownloadURL: vi.fn(),
  deleteObject: vi.fn(),
}));
const optimizerMocks = vi.hoisted(() => ({ optimizeImageToWebP: vi.fn() }));

vi.mock('firebase/storage', () => storageMocks);
vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser: { uid: 'user-1' } },
  storage: { __mockStorage: true },
}));
vi.mock('../../src/app/utils/imageOptimizer', () => optimizerMocks);

import { firebaseStorageService, validateFileSignature } from '../../src/services/firebaseStorageService';

function makeHeifFile(brand: string, mime: string, size = 24, majorBrand = brand, compatibleBrand = brand): File {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 20, false);
  bytes.set(new TextEncoder().encode('ftyp'), 4);
  bytes.set(new TextEncoder().encode(majorBrand), 8);
  view.setUint32(12, 0, false);
  bytes.set(new TextEncoder().encode(compatibleBrand), 16);
  return new File([bytes], 'foto-iphone.heic', { type: mime });
}

function makeWebPFile(size = 32): File {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('RIFF'), 0);
  view.setUint32(4, bytes.length - 8, true);
  bytes.set(new TextEncoder().encode('WEBPVP8 '), 8);
  return new File([bytes], 'foto-iphone.webp', { type: 'image/webp' });
}

describe('uploadStoreProductPhoto: formatos nativos e limites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 120, height: 120, close: vi.fn() }));
    optimizerMocks.optimizeImageToWebP.mockResolvedValue(makeWebPFile());
  });

  it.each([
    ['heic', 'image/heic'], ['heix', 'image/heic'], ['heim', 'image/heic'], ['heis', 'image/heic'],
    ['mif1', 'image/heif'],
    ['hevc', 'image/heic-sequence'], ['hevx', 'image/heic-sequence'],
    ['hevm', 'image/heic-sequence'], ['hevs', 'image/heic-sequence'],
    ['msf1', 'image/heif-sequence'],
  ] as const)('detecta a brand HEIF %s como %s mesmo com extensão divergente', async (brand, mime) => {
    const file = makeHeifFile(brand, mime);
    Object.defineProperty(file, 'name', { value: 'foto-com-extensao-errada.jpg' });

    const result = await validateFileSignature(file, [mime]);

    expect(result).toEqual({ valid: true, detectedMime: mime });
  });

  it.each([
    ['heic', 'image/heic'], ['heix', 'image/heic'], ['heim', 'image/heic'], ['heis', 'image/heic'],
    ['mif1', 'image/heif'], ['hevc', 'image/heic-sequence'], ['hevx', 'image/heic-sequence'],
    ['hevm', 'image/heic-sequence'], ['hevs', 'image/heic-sequence'], ['msf1', 'image/heif-sequence'],
  ] as const)('detecta %s quando aparece apenas como major brand', async (brand, mime) => {
    const result = await validateFileSignature(makeHeifFile(brand, mime, 24, brand, 'zzzz'), [mime]);
    expect(result).toEqual({ valid: true, detectedMime: mime });
  });

  it.each([
    ['heic', 'image/heic'], ['heix', 'image/heic'], ['heim', 'image/heic'], ['heis', 'image/heic'],
    ['mif1', 'image/heif'], ['hevc', 'image/heic-sequence'], ['hevx', 'image/heic-sequence'],
    ['hevm', 'image/heic-sequence'], ['hevs', 'image/heic-sequence'], ['msf1', 'image/heif-sequence'],
  ] as const)('detecta %s quando aparece apenas como compatible brand', async (brand, mime) => {
    const major = brand === 'mif1' ? 'zzzz' : 'mif1';
    const result = await validateFileSignature(makeHeifFile(brand, mime, 24, major, brand), [mime]);
    expect(result).toEqual({ valid: true, detectedMime: mime });
  });

  it('aceita MIME vazio por assinatura e rejeita MIME HEIF de outra família', async () => {
    const noDeclaredMime = await validateFileSignature(makeHeifFile('heic', ''));
    expect(noDeclaredMime).toEqual({ valid: true, detectedMime: 'image/heic' });

    const wrongFamily = await validateFileSignature(makeHeifFile('mif1', 'image/heic'));
    expect(wrongFamily.valid).toBe(false);
    expect(wrongFamily.error).toMatch(/não corresponde/i);
  });

  it('normaliza MIME vazio pela assinatura antes da conversão para WebP', async () => {
    const source = makeHeifFile('heic', '');

    await firebaseStorageService.uploadStoreProductPhoto(source, 'store-product-1');

    expect(optimizerMocks.optimizeImageToWebP).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'image/heic' }),
      expect.objectContaining({ forceResize: true }),
    );
    expect(storageMocks.uploadBytes.mock.calls.at(-1)?.[1].type).toBe('image/webp');
  });

  it.each([
    ['JPEG', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 2, ...new Uint8Array(14)])], 'empty-mime.jpg', { type: '' }), 'image/jpeg'],
    ['PNG', new File([(() => { const bytes = new Uint8Array(33); bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8); return bytes; })()], 'empty-mime.png', { type: '' }), 'image/png'],
    ['WebP', new File([makeWebPFile()], 'empty-mime.webp', { type: '' }), 'image/webp'],
  ])('normaliza MIME vazio de %s para o tipo detectado antes da conversão', async (_label, source, detectedMime) => {
    await firebaseStorageService.uploadStoreProductPhoto(source, 'store-product-1');
    expect(optimizerMocks.optimizeImageToWebP).toHaveBeenCalledWith(
      expect.objectContaining({ type: detectedMime }),
      expect.objectContaining({ forceResize: true }),
    );
    expect(storageMocks.uploadBytes.mock.calls.at(-1)?.[1].type).toBe('image/webp');
  });

  it('aceita exatamente 40 MP e rejeita imagem que excede o limite de pixels', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 8000, height: 5000, close: vi.fn() }));
    expect((await validateFileSignature(makeHeifFile('heic', 'image/heic'))).valid).toBe(true);

    vi.stubGlobal('createImageBitmap', async () => ({ width: 8001, height: 5000, close: vi.fn() }));
    const result = await validateFileSignature(makeHeifFile('heic', 'image/heic'));
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/corrompida|decodificada/i);
  });

  it('rejeita conversão que falha e WebP de saída acima de 5 MiB', async () => {
    optimizerMocks.optimizeImageToWebP.mockRejectedValueOnce(new Error('canvas failed'));
    await expect(firebaseStorageService.uploadStoreProductPhoto(makeHeifFile('heic', 'image/heic'), 'id'))
      .rejects.toThrow('canvas failed');
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();

    optimizerMocks.optimizeImageToWebP.mockResolvedValueOnce(makeWebPFile(5 * 1024 * 1024 + 1));
    await expect(firebaseStorageService.uploadStoreProductPhoto(makeHeifFile('heic', 'image/heic'), 'id'))
      .rejects.toThrow(/5 MiB/i);
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
  });

  it('envia banner original e variante proporcional mobile de até 800px', async () => {
    const source = makeWebPFile();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 533, close: vi.fn() }));

    const result = await firebaseStorageService.uploadResponsiveCatalogBanner(source, 'user-1');

    expect(optimizerMocks.optimizeImageToWebP).toHaveBeenCalledWith(source, expect.objectContaining({
      maxDimension: 800,
      quality: 0.82,
      fallbackOnError: false,
      forceResize: true,
    }));
    expect(storageMocks.uploadBytes).toHaveBeenCalledTimes(2);
    expect(storageMocks.ref.mock.calls.map(([, path]) => path)).toEqual(expect.arrayContaining([
      expect.stringMatching(/^store\/catalog-banner\/catalog-banner_\d+_[a-f0-9]{12}\.webp$/),
      expect.stringMatching(/^store\/catalog-banner\/catalog-banner_mobile_\d+_[a-f0-9]{12}\.webp$/),
    ]));
    expect(result.imageUrl).toContain('catalog-banner_');
    expect(result.mobileImageUrl).toContain('catalog-banner_mobile_');
  });

  it('rejeita banners fora de 3:1 antes de gravar qualquer variante no Storage', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 400, close: vi.fn() }));

    await expect(firebaseStorageService.uploadResponsiveCatalogBanner(makeWebPFile(), 'user-1'))
      .rejects.toThrow(/3:1|1600 × 533/i);

    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
    expect(optimizerMocks.optimizeImageToWebP).not.toHaveBeenCalled();
  });

  it('usa caminhos distintos em uploads de banner concorrentes no mesmo milissegundo', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 533, close: vi.fn() }));

    try {
      await Promise.all([
        firebaseStorageService.uploadResponsiveCatalogBanner(makeWebPFile(), 'user-1'),
        firebaseStorageService.uploadResponsiveCatalogBanner(makeWebPFile(), 'user-2'),
      ]);

      const paths = storageMocks.ref.mock.calls.map(([, path]) => path);
      expect(paths).toHaveLength(4);
      expect(new Set(paths).size).toBe(4);
      expect(paths.every((path) => path.includes('_1800000000000_'))).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('remove o original do Storage se o upload da variante mobile falhar', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 533, close: vi.fn() }));
    storageMocks.uploadBytes.mockImplementationOnce(async () => undefined).mockRejectedValueOnce(new Error('mobile upload failed'));

    await expect(firebaseStorageService.uploadResponsiveCatalogBanner(makeWebPFile(), 'user-1'))
      .rejects.toThrow('mobile upload failed');

    expect(storageMocks.uploadBytes).toHaveBeenCalledTimes(2);
    expect(storageMocks.deleteObject).toHaveBeenCalledTimes(1);
  });

  it('preserva o erro original de upload mesmo quando a limpeza do original também falha', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 533, close: vi.fn() }));
    storageMocks.uploadBytes.mockImplementationOnce(async () => undefined).mockRejectedValueOnce(new Error('mobile upload failed'));
    storageMocks.deleteObject.mockRejectedValueOnce(new Error('cleanup failed'));

    await expect(firebaseStorageService.uploadResponsiveCatalogBanner(makeWebPFile(), 'user-1'))
      .rejects.toThrow('mobile upload failed');
    expect(storageMocks.deleteObject).toHaveBeenCalledTimes(1);
  });

  it('rejeita WebP de saída com assinatura inválida ou decoder indisponível', async () => {
    optimizerMocks.optimizeImageToWebP.mockResolvedValueOnce(new File([new Uint8Array(32)], 'bad.webp', { type: 'image/webp' }));
    await expect(firebaseStorageService.uploadStoreProductPhoto(makeHeifFile('heic', 'image/heic'), 'id'))
      .rejects.toThrow(/WebP|incompleta|assinatura/i);

    optimizerMocks.optimizeImageToWebP.mockResolvedValueOnce(makeWebPFile());
    let decodeCount = 0;
    vi.stubGlobal('createImageBitmap', async () => {
      decodeCount += 1;
      if (decodeCount === 2) throw new Error('WebP output cannot decode');
      return { width: 10, height: 10, close: vi.fn() };
    });
    await expect(firebaseStorageService.uploadStoreProductPhoto(makeHeifFile('heic', 'image/heic'), 'id'))
      .rejects.toThrow(/decodificada|decodificar/i);
  });

  it('falha fechado para caixa ftyp truncada ou decoder HEIF indisponível', async () => {
    const truncated = new File([new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70])], 'cortado.heic', { type: 'image/heic' });
    expect((await validateFileSignature(truncated)).valid).toBe(false);

    vi.stubGlobal('createImageBitmap', async () => { throw new Error('HEIF decoder unavailable'); });
    const undecodable = await validateFileSignature(makeHeifFile('heic', 'image/heic'));
    expect(undecodable.valid).toBe(false);
    expect(undecodable.error).toMatch(/decodificada/i);
  });

  it('converte HEIC do iPhone para WebP e só envia a imagem normalizada', async () => {
    const source = makeHeifFile('heic', 'image/heic');

    const url = await firebaseStorageService.uploadStoreProductPhoto(source, 'store-product-1');

    expect(optimizerMocks.optimizeImageToWebP).toHaveBeenCalledWith(source, {
      maxDimension: 1000,
      quality: 0.82,
      fallbackOnError: false,
      forceResize: true,
    });
    expect(storageMocks.uploadBytes).toHaveBeenCalledTimes(1);
    expect(storageMocks.uploadBytes.mock.calls[0][1].type).toBe('image/webp');
    expect(decodeURIComponent(url)).toContain('store/products/store_product_store-product-1_');
  });

  it('rejeita imagem de origem acima de 8 MiB antes de converter ou enviar', async () => {
    const source = new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'grande.heic', { type: 'image/heic' });

    await expect(firebaseStorageService.uploadStoreProductPhoto(source, 'store-product-1'))
      .rejects.toThrow(/8 ?MiB|8 ?MB/i);
    expect(optimizerMocks.optimizeImageToWebP).not.toHaveBeenCalled();
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
  });

  it('rejeita HEIC declarado com bytes de brand incompatível antes de upload', async () => {
    const source = makeHeifFile('mif1', 'image/heic');

    await expect(firebaseStorageService.uploadStoreProductPhoto(source, 'store-product-1'))
      .rejects.toThrow(/mime|tipo informado|não corresponde/i);
    expect(optimizerMocks.optimizeImageToWebP).not.toHaveBeenCalled();
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
  });
});
