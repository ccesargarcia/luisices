import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Garante WebCrypto com subtle também em ambientes de teste sem ele global.
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}
// validateFileSignature decodifica a imagem raster: stub do decoder nativo.
(globalThis as any).createImageBitmap = vi.fn(async () => ({ width: 8, height: 8, close: vi.fn() }));

const storageMocks = vi.hoisted(() => ({
  ref: vi.fn((_storage: unknown, path: string) => ({ fullPath: path })),
  uploadBytes: vi.fn(),
  uploadBytesResumable: vi.fn(),
  getDownloadURL: vi.fn(),
  deleteObject: vi.fn(),
}));
vi.mock('firebase/storage', () => storageMocks);

vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser: { uid: 'user-1' } },
  storage: { __mockStorage: true },
}));

const optimizerMocks = vi.hoisted(() => ({
  optimizeImageToWebP: vi.fn(),
}));
vi.mock('../../src/app/utils/imageOptimizer', () => optimizerMocks);

import { firebaseStorageService } from '../../src/services/firebaseStorageService';

/** PNG mínimo aceito pela validação de assinatura (cabeçalho IHDR). */
function makePngFile(): File {
  const bytes = new Uint8Array(40);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  return new File([bytes], 'foto.png', { type: 'image/png' });
}

/** WebP mínimo aceito pela validação (RIFF com tamanho consistente + VP8). */
function makeWebPFile(): File {
  const bytes = new Uint8Array(32);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, bytes.length - 8, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x20], 12); // 'VP8 '
  return new File([bytes], 'foto.webp', { type: 'image/webp' });
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await webcrypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

const DOWNLOAD_URL =
  'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fuser-1%2Fwhatsapp-notices%2Fx.webp?alt=media&token=t';

describe('FirebaseStorageService.uploadNoticeCustomImage', () => {
  let objectExists: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    objectExists = false;
    optimizerMocks.optimizeImageToWebP.mockImplementation(async () => makeWebPFile());
    storageMocks.getDownloadURL.mockImplementation(async () => {
      if (!objectExists) {
        throw Object.assign(new Error('object not found'), { code: 'storage/object-not-found' });
      }
      return DOWNLOAD_URL;
    });
    storageMocks.uploadBytes.mockImplementation(async () => {
      objectExists = true;
    });
  });

  it('sobe a imagem otimizada nomeada pelo SHA-256 dos bytes quando o objeto ainda não existe', async () => {
    const expectedHash = await sha256Hex(makeWebPFile());

    const result = await firebaseStorageService.uploadNoticeCustomImage(makePngFile(), 'user-1');

    expect(result.hash).toBe(expectedHash);
    expect(result.deduplicated).toBe(false);
    expect(result.storagePath).toBe(`users/user-1/whatsapp-notices/${expectedHash}.webp`);
    expect(result.url).toBe(DOWNLOAD_URL);
    expect(storageMocks.ref).toHaveBeenCalledWith(expect.anything(), result.storagePath);
    expect(storageMocks.uploadBytes).toHaveBeenCalledTimes(1);
    const uploadedRef = storageMocks.uploadBytes.mock.calls[0][0] as { fullPath: string };
    expect(uploadedRef.fullPath).toBe(result.storagePath);
    // Otimização no padrão da casa para avisos: 1200px, qualidade 0,85, sem
    // fallback silencioso — e forceResize SEMPRE: sem ele, um WebP de
    // entrada maior que 1200px voltaria no tamanho original pelo fallback
    // do otimizador, furando o teto de dimensão (regressão Codex #397).
    expect(optimizerMocks.optimizeImageToWebP).toHaveBeenCalledWith(
      expect.anything(),
      { maxDimension: 1200, quality: 0.85, fallbackOnError: false, forceResize: true },
    );
  });

  it('reaproveita a URL sem subir nada quando o objeto do hash já existe (dedupe)', async () => {
    objectExists = true;

    const result = await firebaseStorageService.uploadNoticeCustomImage(makePngFile(), 'user-1');

    expect(result.deduplicated).toBe(true);
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
    expect(result.url).toBe(DOWNLOAD_URL);
  });

  it('hash é estável: a mesma imagem enviada duas vezes gera o mesmo hash e a segunda deduplica', async () => {
    const first = await firebaseStorageService.uploadNoticeCustomImage(makePngFile(), 'user-1');
    const second = await firebaseStorageService.uploadNoticeCustomImage(makePngFile(), 'user-1');

    expect(second.hash).toBe(first.hash);
    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(storageMocks.uploadBytes).toHaveBeenCalledTimes(1);
  });

  it('rejeita formato inválido antes de otimizar ou subir qualquer coisa', async () => {
    const textFile = new File(['isto não é uma imagem de verdade'], 'nota.png', { type: 'image/png' });

    await expect(firebaseStorageService.uploadNoticeCustomImage(textFile, 'user-1')).rejects.toThrow();
    expect(optimizerMocks.optimizeImageToWebP).not.toHaveBeenCalled();
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
  });

  it('propaga erros de leitura diferentes de "objeto não encontrado" sem tentar subir', async () => {
    storageMocks.getDownloadURL.mockRejectedValue(
      Object.assign(new Error('unauthorized'), { code: 'storage/unauthorized' }),
    );

    await expect(firebaseStorageService.uploadNoticeCustomImage(makePngFile(), 'user-1')).rejects.toThrow('unauthorized');
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
  });

  it('exige o userId do tenant para montar o caminho', async () => {
    await expect(firebaseStorageService.uploadNoticeCustomImage(makePngFile(), '')).rejects.toThrow();
    expect(storageMocks.uploadBytes).not.toHaveBeenCalled();
  });
});

describe('FirebaseStorageService.noticeTemplateImageExists', () => {
  // A sonda da REVALIDAÇÃO PÓS-CRIAÇÃO dos modelos salvos (PR #402):
  // depois que o documento do modelo nasce apontando para a cópia dele,
  // o salvamento confere se o objeto ainda está no bucket.
  let objectExists: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    objectExists = false;
    storageMocks.getDownloadURL.mockImplementation(async () => {
      if (!objectExists) {
        throw Object.assign(new Error('object not found'), { code: 'storage/object-not-found' });
      }
      return DOWNLOAD_URL;
    });
  });

  it('devolve true quando o objeto existe no caminho', async () => {
    objectExists = true;

    await expect(
      firebaseStorageService.noticeTemplateImageExists('users/user-1/whatsapp-notices/templates/natal.webp'),
    ).resolves.toBe(true);
    expect(storageMocks.ref).toHaveBeenCalledWith(
      expect.anything(),
      'users/user-1/whatsapp-notices/templates/natal.webp',
    );
  });

  it('devolve false quando o objeto não existe (storage/object-not-found)', async () => {
    await expect(
      firebaseStorageService.noticeTemplateImageExists('users/user-1/whatsapp-notices/templates/natal.webp'),
    ).resolves.toBe(false);
  });

  it('propaga erros diferentes de "objeto não encontrado" — "não deu para conferir" não é "não existe"', async () => {
    storageMocks.getDownloadURL.mockRejectedValue(
      Object.assign(new Error('unauthorized'), { code: 'storage/unauthorized' }),
    );

    await expect(
      firebaseStorageService.noticeTemplateImageExists('users/user-1/whatsapp-notices/templates/natal.webp'),
    ).rejects.toThrow('unauthorized');
  });

  it('caminho vazio devolve false sem consultar o Storage', async () => {
    await expect(firebaseStorageService.noticeTemplateImageExists('')).resolves.toBe(false);
    expect(storageMocks.getDownloadURL).not.toHaveBeenCalled();
  });
});
