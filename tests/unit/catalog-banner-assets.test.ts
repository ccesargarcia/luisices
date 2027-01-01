import { describe, expect, it, vi } from 'vitest';
import { deleteCatalogBannerImages, getCatalogBannerImageUrls, getCatalogBannersImageUrls } from '../../src/app/utils/catalogBannerAssets';

describe('catálogo de arquivos de banners responsivos', () => {
  it('agenda e exclui imagem original e variante mobile exatamente uma vez', async () => {
    const banner = {
      imageUrl: 'https://cdn.example/catalog-banner-original.webp',
      mobileImageUrl: 'https://cdn.example/catalog-banner-mobile.webp',
    };
    const deleteImage = vi.fn(async () => {});

    const urls = getCatalogBannerImageUrls(banner);
    await deleteCatalogBannerImages([...urls, banner.mobileImageUrl], deleteImage);

    expect(urls).toEqual([banner.imageUrl, banner.mobileImageUrl]);
    expect(deleteImage.mock.calls.map(([url]) => url)).toEqual([banner.imageUrl, banner.mobileImageUrl]);
  });

  it('mantém compatibilidade com banners legados e não agenda a mesma URL duas vezes', () => {
    expect(getCatalogBannerImageUrls({ imageUrl: 'https://cdn.example/legacy.webp' }))
      .toEqual(['https://cdn.example/legacy.webp']);
    expect(getCatalogBannerImageUrls({
      imageUrl: 'https://cdn.example/same.webp',
      mobileImageUrl: 'https://cdn.example/same.webp',
    })).toEqual(['https://cdn.example/same.webp']);
  });

  it('coleta originais e variantes mobile ao restaurar as configurações da loja', () => {
    expect(getCatalogBannersImageUrls([
      { imageUrl: 'https://cdn.example/desktop.webp', mobileImageUrl: 'https://cdn.example/mobile.webp' },
      { imageUrl: 'https://cdn.example/legacy.webp' },
    ])).toEqual([
      'https://cdn.example/desktop.webp',
      'https://cdn.example/mobile.webp',
      'https://cdn.example/legacy.webp',
    ]);
  });
});
